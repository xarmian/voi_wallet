import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import { LedgerUserRejectedError } from '@/types/wallet';
import { TransactionRejectedError } from '@/types/network';

jest.mock('@/services/network', () => {
  const svc = {
    submitTransaction: jest.fn(),
    getCurrentNetworkId: () => 'voi-mainnet',
  };
  return {
    __esModule: true,
    networkService: svc,
    NetworkService: { getInstance: () => svc },
  };
});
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
  ledgerTransportService: {
    getConnectedDevice: jest.fn(),
    getDevices: jest.fn(() => []),
    connect: jest.fn(),
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  __esModule: true,
  ledgerAlgorandService: { verifyApp: jest.fn() },
}));
jest.mock('@/services/secure/keyManager', () => ({
  __esModule: true,
  SecureKeyManager: {
    signTransaction: jest.fn(),
    getSigningInfo: jest.fn(),
    getLedgerSigningInfo: jest.fn(),
    // An ed25519 signer: the builders resolve the fee scheme from it.
    resolveSigningRoute: jest.fn(async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    })),
  },
}));
jest.mock('@/services/security/transactionTracker', () => ({
  __esModule: true,
  TransactionTracker: { recordTransaction: jest.fn() },
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {},
}));
jest.mock('@/services/remoteSigner/signingRouter', () => ({
  checkRemoteSigningRequired: () => ({ needsRemoteSigning: false }),
}));

import { TransactionService } from '@/services/transactions';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { TransactionTracker } from '@/services/security/transactionTracker';
import { ledgerTransportService } from '@/services/ledger/transport';
import { ledgerAlgorandService } from '@/services/ledger/algorand';

const ACCOUNT = makeAccount('ledger-cancel-signal:sender');
const TXN = paymentTxn(ACCOUNT.addr);
const BLOB = TXN.signTxn(ACCOUNT.sk);
const TX_ID = TXN.txID();
const UNSIGNED = { txn: TXN, txnBytes: TXN.toByte() };
const ACCT = { address: ACCOUNT.addr, type: 'ledger' } as any;
const PARAMS = { from: ACCOUNT.addr, to: ACCOUNT.addr, amount: 1 } as any;

const deviceSign = SecureKeyManager.signTransaction as jest.Mock;
const recordTransaction = TransactionTracker.recordTransaction as jest.Mock;
const svc = TransactionService as any;

let submit: jest.SpyInstance;

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(svc, 'buildTransaction').mockResolvedValue(UNSIGNED);
  jest.spyOn(svc, 'buildRekeyTransaction').mockResolvedValue(UNSIGNED);
  jest.spyOn(svc, 'buildRekeyReverseTransaction').mockResolvedValue(UNSIGNED);
  jest.spyOn(svc, 'assertSignsAfterRekey').mockResolvedValue(undefined);
  jest
    .spyOn(svc, 'ensureLedgerSigningReadiness')
    .mockResolvedValue({ deviceId: 'device' });
  jest.spyOn(svc, 'notifyTransactionSuccess').mockImplementation(() => {});
  jest.spyOn(svc, 'notifyTransactionFailure').mockImplementation(() => {});
  submit = jest
    .spyOn(svc, 'submitWithRetries')
    .mockResolvedValue({ txId: TX_ID, confirmed: true });
  jest.spyOn(svc, 'delay').mockResolvedValue(undefined);
  deviceSign.mockReset().mockResolvedValue(BLOB);
  recordTransaction.mockReset().mockResolvedValue(undefined);
  (SecureKeyManager.getSigningInfo as jest.Mock).mockResolvedValue({
    signingAddress: ACCOUNT.addr,
  });
  (SecureKeyManager.getLedgerSigningInfo as jest.Mock).mockResolvedValue({
    deviceId: 'device',
  });
  (ledgerTransportService.getConnectedDevice as jest.Mock).mockReturnValue({
    id: 'device',
  });
  (ledgerAlgorandService.verifyApp as jest.Mock).mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

describe.each([
  ['sendTransaction', PARAMS],
  [
    'sendRekeyTransaction',
    { fromAddress: ACCOUNT.addr, rekeyToAddress: ACCOUNT.addr },
  ],
  ['sendRekeyReverseTransaction', { fromAddress: ACCOUNT.addr }],
] as const)('%s rejection classification', (method, params) => {
  it.each([
    ['network error', new TransactionRejectedError('TXID', 'overspend')],
    [
      'network message without its type',
      new Error(new TransactionRejectedError('TXID', 'overspend').message),
    ],
    [
      'network reason containing rejection words',
      new TransactionRejectedError('TXID', 'user rejected: overspend'),
    ],
  ])(
    '%s preserves the node reason and notifies failure',
    async (_label, failure) => {
      submit.mockRejectedValueOnce(failure);

      const error = await svc[method](params, ACCT).catch((e: unknown) => e);

      expect(submit).toHaveBeenCalledTimes(1);
      expect(error).not.toBeInstanceOf(LedgerUserRejectedError);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain(failure.message);
      expect(error.message).not.toContain('Transaction cancelled by user');
      expect(svc.notifyTransactionFailure).toHaveBeenCalledTimes(1);
      expect(svc.notifyTransactionFailure).toHaveBeenCalledWith(
        ACCOUNT.addr,
        ACCOUNT.addr,
        failure.message
      );
      if (method === 'sendRekeyTransaction') {
        expect(error.cause).toBe(failure);
      }
    }
  );

  it.each([
    new Error('Transaction rejected by user'),
    new Error('action rejected'),
    new Error('user rejected'),
    new Error('user denied'),
    new Error('Build failed: user denied access to the asset'),
  ])('preserves a non-rejection and notifies failure: %s', async (failure) => {
    jest
      .spyOn(svc, 'signTransactionWithRecovery')
      .mockRejectedValueOnce(failure);

    const error = await svc[method](params, ACCT).catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(LedgerUserRejectedError);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain(failure.message);
    expect(error.message).not.toContain('Transaction cancelled by user');
    expect(svc.notifyTransactionFailure).toHaveBeenCalledTimes(1);
    expect(svc.notifyTransactionFailure).toHaveBeenCalledWith(
      ACCOUNT.addr,
      ACCOUNT.addr,
      failure.message
    );
    if (method === 'sendRekeyTransaction') {
      expect(error.cause).toBe(failure);
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    new LedgerUserRejectedError('Transaction rejected on Ledger device'),
    new Error('Transaction rejected on Ledger device'),
    new Error('Action rejected on Ledger device'),
    new Error('Ledger device rejected the request'),
    Object.assign(new Error('anything'), { code: 'LEDGER_USER_REJECTED' }),
  ])('preserves a Ledger rejection: %s', async (rejection) => {
    jest
      .spyOn(svc, 'signTransactionWithRecovery')
      .mockRejectedValueOnce(rejection);

    const error = await svc[method](params, ACCT).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LedgerUserRejectedError);
    if (rejection instanceof LedgerUserRejectedError) {
      expect(error).toBe(rejection);
    } else {
      expect(error.message).toBe('Transaction cancelled by user');
      if (method === 'sendRekeyTransaction') {
        expect(error.cause).toBe(rejection);
      }
    }
    expect(svc.notifyTransactionFailure).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });
});
