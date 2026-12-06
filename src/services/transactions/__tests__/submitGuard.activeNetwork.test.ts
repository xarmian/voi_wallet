/**
 * A send is submitted only on the network that is active when it is submitted.
 * A switch after signing and before the submit aborts the send: nothing is
 * submitted, onNetworkSubmit is not called, and the error is the network
 * change's own text, so the send is never read as possibly sent.
 */
import algosdk from 'algosdk';
import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
import {
  NetworkChangedError,
  setActiveNetworkResolver,
} from '@/services/network/activeNetwork';

const mockSubmit = jest.fn();
const mockSuggestedParams = jest.fn();
jest.mock('@/services/network', () => {
  const svc = {
    submitTransaction: (...args: unknown[]) => mockSubmit(...args),
    getSuggestedParams: (...args: unknown[]) => mockSuggestedParams(...args),
  };
  return {
    __esModule: true,
    networkService: svc,
    NetworkService: { getInstance: () => svc },
  };
});
const mockKeySign = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  __esModule: true,
  SecureKeyManager: {
    signTransaction: (...args: unknown[]) => mockKeySign(...args),
    resolveSigningRoute: async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    }),
  },
}));
jest.mock('@/services/mimir', () => ({ __esModule: true, default: {} }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/walletStore', () => ({
  __esModule: true,
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/services/ledger/transport', () => ({
  __esModule: true,
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({
  __esModule: true,
  ledgerAlgorandService: {},
}));
jest.mock('@/services/security/transactionTracker', () => ({
  __esModule: true,
  TransactionTracker: { recordTransaction: jest.fn() },
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { clearPrivateKeyCache: jest.fn() },
}));
jest.mock('@/services/remoteSigner/signingRouter', () => ({
  checkRemoteSigningRequired: () => ({ needsRemoteSigning: false }),
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({}) },
}));

import { TransactionService } from '@/services/transactions';
import { UnifiedTransactionSigner } from '@/services/transactions/unifiedSigner';
import { AccountType } from '@/types/wallet';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const CHANGED = new NetworkChangedError(ALGO).message;
const SENDER = makeAccount('submit-guard:sender');
const TXN = paymentTxn(SENDER.addr);
const BLOB = TXN.signTxn(SENDER.sk);

let active: string;
const switchToAlgorand = () => {
  active = ALGO;
};
const service = TransactionService as any;

beforeEach(() => {
  active = VOI;
  setActiveNetworkResolver(() => active);
  mockSubmit.mockReset().mockResolvedValue({ txId: 'TX', confirmed: true });
  mockKeySign.mockReset();
  mockSuggestedParams.mockReset().mockResolvedValue({
    fee: 1000n,
    firstValid: 1n,
    lastValid: 1001n,
    genesisID: 'voi-test-v1',
    genesisHash: new Uint8Array(32),
    flatFee: true,
    minFee: 1000n,
  });
  jest.spyOn(service, 'transactionCacheKeyFor').mockResolvedValue('key');
  jest.spyOn(service, 'rekeyCacheKeyFor').mockResolvedValue('key');
  jest.spyOn(service, 'buildTransaction').mockResolvedValue({ txn: TXN });
  jest.spyOn(service, 'buildRekeyTransaction').mockResolvedValue({ txn: TXN });
  jest
    .spyOn(service, 'buildRekeyReverseTransaction')
    .mockResolvedValue({ txn: TXN });
  jest.spyOn(service, 'assertSignsAfterRekey').mockResolvedValue(undefined);
  // The switch lands while the key signs: after signing, before the submit.
  jest
    .spyOn(service, 'signTransactionWithRecovery')
    .mockImplementation(async () => {
      switchToAlgorand();
      return BLOB;
    });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const account = { address: SENDER.addr, type: AccountType.STANDARD };

describe.each([
  [
    'sendTransaction',
    (callbacks: object, networkId: string | undefined = VOI) =>
      TransactionService.sendTransaction(
        {
          from: SENDER.addr,
          to: SENDER.addr,
          amount: 0,
          assetType: 'voi',
          networkId,
        },
        account,
        '1234',
        callbacks
      ),
  ],
  [
    'sendRekeyTransaction',
    (callbacks: object, networkId: string | undefined = VOI) =>
      TransactionService.sendRekeyTransaction(
        { fromAddress: SENDER.addr, rekeyToAddress: SENDER.addr, networkId },
        account,
        '1234',
        callbacks
      ),
  ],
  [
    'sendRekeyReverseTransaction',
    (callbacks: object, networkId: string | undefined = VOI) =>
      TransactionService.sendRekeyReverseTransaction(
        { fromAddress: SENDER.addr, networkId },
        account,
        '1234',
        callbacks
      ),
  ],
])('%s', (_name, send) => {
  it('a switch after signing stops the submit with the network change text', async () => {
    const onNetworkSubmit = jest.fn();
    const error = await send({ onNetworkSubmit }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkChangedError);
    expect((error as Error).message).toBe(CHANGED);
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(onNetworkSubmit).not.toHaveBeenCalled();
  });

  it('a send with no network named is held to the network it started on', async () => {
    const onNetworkSubmit = jest.fn();
    await expect(send({ onNetworkSubmit }, undefined)).rejects.toThrow(CHANGED);
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(onNetworkSubmit).not.toHaveBeenCalled();
  });

  it('submits when the network did not change', async () => {
    service.signTransactionWithRecovery.mockResolvedValue(BLOB);
    await expect(send({})).resolves.toEqual({ txId: 'TX', confirmed: true });
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });
});

describe.each(['keyreg', 'appl'] as const)(
  'UnifiedTransactionSigner %s',
  (type) => {
    const request = () =>
      ({
        type,
        account: { address: SENDER.addr, type: AccountType.STANDARD },
        pin: '1234',
        networkId: VOI,
        keyregParams: { address: SENDER.addr, goOffline: true, networkId: VOI },
        applParams: { senderAddress: SENDER.addr, appId: 1, networkId: VOI },
      }) as never;

    it('a switch after signing stops the submit', async () => {
      mockKeySign.mockImplementation(async (txn: algosdk.Transaction) => {
        switchToAlgorand();
        return txn.signTxn(SENDER.sk);
      });
      const onNetworkSubmit = jest.fn();
      const onError = jest.fn();
      const result = await new UnifiedTransactionSigner().signTransaction(
        request(),
        { onNetworkSubmit, onError }
      );
      expect(result.success).toBe(false);
      expect(result.error).toBeInstanceOf(NetworkChangedError);
      expect(result.error?.message).toBe(CHANGED);
      expect(mockSubmit).not.toHaveBeenCalled();
      expect(onNetworkSubmit).not.toHaveBeenCalled();
    });

    it('submits when the network did not change', async () => {
      mockKeySign.mockImplementation(async (txn: algosdk.Transaction) =>
        txn.signTxn(SENDER.sk)
      );
      const result = await new UnifiedTransactionSigner().signTransaction(
        request(),
        {}
      );
      expect(result).toEqual({ success: true, transactionId: 'TX' });
      expect(mockSubmit).toHaveBeenCalledTimes(1);
    });
  }
);
