// A payment or rekey sent by QR is not prepared again from the same bytes: the
// network takes each transaction id once, so a repeat would pay nobody. The
// transaction service, the request and the response checks are the real ones,
// with real keys; only the node, storage and native modules are mocked.

jest.mock('expo-local-authentication', () => ({
  __esModule: true,
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/messaging/keyDerivation', () => ({
  clearMessagingKeyCache: jest.fn(),
}));
jest.mock('@/services/mimir', () => ({ __esModule: true, default: {} }));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { clearPrivateKeyCache: jest.fn() },
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: { on: jest.fn(), off: jest.fn() },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {},
  LedgerAlgorandService: {},
}));
jest.mock('@/services/security/transactionTracker', () => ({
  TransactionTracker: { validateNewTransaction: async () => [] },
}));

/** How the sender signs, as the service reads it for the fee and cache key. */
let mockSchemeKind: 'software' | 'falcon' = 'software';
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: async () => ({
      signingAddress: mockRekeyInfo().authAddress,
    }),
    resolveSigningRoute: async (address: string) => ({
      kind: mockSchemeKind,
      signingAddress: address,
    }),
  },
}));
const mockAccounts = () => [
  { address: sender.addr, type: AccountType.REKEYED },
  { address: airgap.addr, type: AccountType.REMOTE_SIGNER },
  { address: nextAirgap.addr, type: AccountType.REMOTE_SIGNER },
];
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => mockAccounts(),
    getCurrentWallet: async () => ({ accounts: mockAccounts() }),
  },
}));
const mockRekeyInfo = () => ({ isRekeyed: true, authAddress: airgap.addr });
jest.mock('@/store/walletStore', () => ({
  getRekeyStateStrict: async () => mockRekeyInfo(),
  useWalletStore: { getState: () => ({}) },
}));
const mockSuggestedParams = jest.fn();
const mockSubmit = jest.fn();
jest.mock('@/services/network', () => {
  const service = {
    getAccountRekeyInfo: async () => mockRekeyInfo(),
    getSuggestedParams: () => mockSuggestedParams(),
    submitTransaction: (signed: Uint8Array) => mockSubmit(signed),
  };
  return {
    networkService: service,
    NetworkService: { getInstance: () => service },
  };
});

import algosdk from 'algosdk';
import { makeAccount, SUGGESTED_PARAMS } from '@/__tests__/fixtures/algorand';
import {
  DEFAULT_NETWORK_ID,
  NETWORK_CONFIGURATIONS,
} from '@/services/network/config';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { RemoteSignerService } from '@/services/remoteSigner';
import { TransactionService } from '@/services/transactions';
import { NetworkId } from '@/types/network';
import { AccountType } from '@/types/wallet';
import { TransactionAuthController } from '../transactionAuthController';

const NET = NetworkId.VOI_MAINNET;
const sender = makeAccount('remote-repeat-sender');
const airgap = makeAccount('remote-repeat-airgap');
const nextAirgap = makeAccount('remote-repeat-next-airgap');
const recipient = makeAccount('remote-repeat-recipient');

const PAYMENT = {
  type: 'voi_transfer',
  account: { address: sender.addr, type: AccountType.REKEYED },
  transferParams: {
    from: sender.addr,
    to: recipient.addr,
    amount: 1_000_000,
    assetType: 'voi',
    networkId: NET,
  },
};
const REKEY = {
  type: 'rekey',
  account: { address: sender.addr, type: AccountType.REKEYED },
  rekeyParams: {
    fromAddress: sender.addr,
    rekeyToAddress: nextAirgap.addr,
    networkId: NET,
  },
};

const idOf = (signed: Uint8Array) =>
  algosdk.decodeSignedTransaction(signed).txn.txID();
const accept = (confirmed: boolean) => async (signed: Uint8Array) => ({
  txId: idOf(signed),
  confirmed,
});

/** One whole QR flow; returns the unsigned bytes shown and the end state. */
async function sendByQr(request: typeof PAYMENT | typeof REKEY) {
  const controller = new TransactionAuthController();
  await controller.initializeSigningFlow(request as never);
  const shown = controller.getState().remoteSignerRequest!;
  const bytes = shown.txns[0].b;
  const signed = algosdk
    .decodeUnsignedTransaction(Buffer.from(bytes, 'base64'))
    .signTxn(airgap.sk);
  await controller.processRemoteSignerResponse(
    RemoteSignerService.createSuccessResponse(shown.id, [signed])
  );
  return { bytes, end: controller.getState() };
}

beforeEach(() => {
  TransactionService.resetForWipe();
  setActiveNetworkResolver(() => NET);
  mockSchemeKind = 'software';
  let round = 1000;
  mockSuggestedParams.mockImplementation(async () => {
    round += 10;
    return {
      ...SUGGESTED_PARAMS,
      firstValid: round,
      lastValid: round + 1000,
      genesisID: NETWORK_CONFIGURATIONS[NET].genesisId,
      genesisHash: new Uint8Array(
        Buffer.from(NETWORK_CONFIGURATIONS[NET].genesisHash, 'base64')
      ),
    };
  });
  mockSubmit.mockReset();
});

afterEach(() => setActiveNetworkResolver(() => DEFAULT_NETWORK_ID));

it.each([true, false])(
  'two identical payments are two transactions (confirmed: %s)',
  async (confirmed) => {
    mockSubmit.mockImplementation(accept(confirmed));
    const first = await sendByQr(PAYMENT);
    const second = await sendByQr(PAYMENT);

    for (const { end } of [first, second]) {
      expect(end.error).toBeNull();
      expect(end.result).toMatchObject({ success: true, confirmed });
    }
    expect(mockSubmit).toHaveBeenCalledTimes(2);
    const ids = mockSubmit.mock.calls.map(([signed]) => idOf(signed));
    expect(ids[1]).not.toBe(ids[0]);
  }
);

it('a payment whose submit failed is retried with the same bytes', async () => {
  // It may have reached the network: the same id cannot pay twice.
  mockSubmit.mockRejectedValueOnce(new Error('Request timed out'));
  mockSubmit.mockImplementation(accept(true));
  const first = await sendByQr(PAYMENT);
  expect(first.end.error?.message).toBe('Request timed out');

  const second = await sendByQr(PAYMENT);
  expect(second.end.result).toMatchObject({ success: true });
  expect(second.bytes).toBe(first.bytes);
});

it('the same rekey requested again is a new transaction', async () => {
  // Once it lands, the sender's signer has another scheme, so a cache key
  // rebuilt at that point would not match the entry.
  mockSubmit.mockImplementation(async (signed: Uint8Array) => {
    mockSchemeKind = 'falcon';
    return accept(true)(signed);
  });
  const first = await sendByQr(REKEY);
  expect(first.end.result).toMatchObject({ success: true });

  // The account was rekeyed back in the meantime.
  mockSchemeKind = 'software';
  const second = await sendByQr(REKEY);
  expect(second.end.result).toMatchObject({ success: true });
  expect(second.bytes).not.toBe(first.bytes);
});
