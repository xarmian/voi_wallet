/**
 * A Ledger rejection keeps its type from the device up through the send, and
 * a device failure whose text merely contains 'cancelled' is retried rather
 * than read as the user's cancel. Runs the real SecureKeyManager Ledger route;
 * only the device service (ledgerAlgorandService), the transport and the
 * wallet/network reads under it are mocked.
 */

import { Buffer } from 'buffer';
import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import {
  AccountType,
  LedgerAccountError,
  LedgerUserRejectedError,
} from '@/types/wallet';

jest.mock('@/services/network', () => {
  const svc = {
    submitTransaction: jest.fn(),
    getCurrentNetworkId: () => 'voi-mainnet',
  };
  const instance = {
    ...svc,
    getAccountRekeyInfo: jest.fn(async () => ({ isRekeyed: false })),
  };
  return {
    __esModule: true,
    networkService: svc,
    NetworkService: { getInstance: () => instance },
  };
});
jest.mock('@/services/mimir', () => ({ __esModule: true, default: {} }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/walletStore', () => ({
  __esModule: true,
  useWalletStore: { getState: () => ({}) },
  getRekeyStateStrict: jest.fn(),
}));
jest.mock('@/services/ledger/transport', () => ({
  __esModule: true,
  ledgerTransportService: {
    getConnectedDevice: jest.fn(),
    getDevices: jest.fn(() => []),
    initialize: jest.fn(async () => {}),
    waitForDevice: jest.fn(async () => undefined),
    connect: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  __esModule: true,
  ledgerAlgorandService: { verifyApp: jest.fn(), signTransaction: jest.fn() },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: jest.fn(),
    updateLedgerAccountDevice: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {},
}));
jest.mock('@/services/security/transactionTracker', () => ({
  __esModule: true,
  TransactionTracker: { recordTransaction: jest.fn() },
}));
jest.mock('@/services/remoteSigner/signingRouter', () => ({
  checkRemoteSigningRequired: () => ({ needsRemoteSigning: false }),
}));

import { TransactionService } from '@/services/transactions';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { MultiAccountWalletService } from '@/services/wallet';
import { ledgerTransportService } from '@/services/ledger/transport';
import { ledgerAlgorandService } from '@/services/ledger/algorand';

const ACCOUNT = makeAccount('ledger-rejection-type:sender');
const TXN = paymentTxn(ACCOUNT.addr);
const BLOB = TXN.signTxn(ACCOUNT.sk);
const UNSIGNED = { txn: TXN, txnBytes: TXN.toByte() };
const ACCT = { address: ACCOUNT.addr, type: 'ledger' } as any;
const PARAMS = { from: ACCOUNT.addr, to: ACCOUNT.addr, amount: 1 } as any;
const LEDGER_ACCOUNT = {
  id: 'acc-ledger',
  address: ACCOUNT.addr,
  publicKey: Buffer.from(ACCOUNT.pk).toString('hex'),
  type: AccountType.LEDGER,
  deviceId: 'device',
  derivationIndex: 0,
  derivationPath: "44'/283'/0'/0/0",
  deviceName: 'Test Ledger',
  isHidden: false,
  createdAt: '2024-01-01T00:00:00.000Z',
  lastUsed: '2024-01-01T00:00:00.000Z',
};

const deviceSign = ledgerAlgorandService.signTransaction as jest.Mock;
const svc = TransactionService as any;
let submit: jest.SpyInstance;

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(svc, 'buildTransaction').mockResolvedValue(UNSIGNED);
  jest
    .spyOn(svc, 'ensureLedgerSigningReadiness')
    .mockResolvedValue({ deviceId: 'device' });
  jest.spyOn(svc, 'notifyTransactionSuccess').mockImplementation(() => {});
  jest.spyOn(svc, 'notifyTransactionFailure').mockImplementation(() => {});
  jest.spyOn(svc, 'delay').mockResolvedValue(undefined);
  submit = jest
    .spyOn(svc, 'submitWithRetries')
    .mockResolvedValue({ txId: TXN.txID(), confirmed: true });
  // The recovery loop's pre-retry reads; signing itself stays real.
  jest
    .spyOn(SecureKeyManager, 'getSigningInfo')
    .mockResolvedValue({ signingAddress: ACCOUNT.addr } as any);
  jest
    .spyOn(SecureKeyManager, 'getLedgerSigningInfo')
    .mockResolvedValue({ deviceId: 'device' } as any);
  (MultiAccountWalletService.getCurrentWallet as jest.Mock).mockResolvedValue({
    id: 'wallet-1',
    accounts: [LEDGER_ACCOUNT],
  });
  (ledgerTransportService.getConnectedDevice as jest.Mock).mockReturnValue({
    id: 'device',
  });
  (ledgerAlgorandService.verifyApp as jest.Mock).mockResolvedValue(undefined);
  deviceSign.mockReset().mockResolvedValue({ signedTransaction: BLOB });
});
afterEach(() => jest.restoreAllMocks());

describe('sendTransaction on a Ledger account', () => {
  it('signs through the real key manager route', async () => {
    await expect(
      TransactionService.sendTransaction(PARAMS, ACCT)
    ).resolves.toEqual({ txId: TXN.txID(), confirmed: true });
    expect(deviceSign).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['with rejection text', new LedgerUserRejectedError()],
    // The type decides, not the words.
    ['without rejection text', new LedgerUserRejectedError('Declined')],
  ])(
    'a device rejection %s ends as LedgerUserRejectedError, not retried',
    async (_label, rejection) => {
      deviceSign.mockRejectedValue(rejection);
      const error = await TransactionService.sendTransaction(
        PARAMS,
        ACCT
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(LedgerUserRejectedError);
      expect(deviceSign).toHaveBeenCalledTimes(1);
      expect(submit).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      'a coded transport LedgerAccountError',
      () =>
        new LedgerAccountError(
          'Connection cancelled',
          'LEDGER_TRANSPORT_ERROR'
        ),
    ],
    // keyManager wraps this as an uncoded LedgerAccountError.
    [
      'a plain Error from the device service',
      () => new Error('Connection cancelled'),
    ],
  ])(
    "'Connection cancelled' as %s is retried, not read as a rejection",
    async (_label, make) => {
      deviceSign.mockImplementation(async () => {
        throw make();
      });
      const error = await TransactionService.sendTransaction(
        PARAMS,
        ACCT
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(LedgerUserRejectedError);
      expect(deviceSign).toHaveBeenCalledTimes(3);
      expect(submit).not.toHaveBeenCalled();
    }
  );

  it("a 'Connection cancelled' failure then a signature sends", async () => {
    deviceSign
      .mockRejectedValueOnce(new Error('Connection cancelled'))
      .mockResolvedValueOnce({ signedTransaction: BLOB });
    await expect(
      TransactionService.sendTransaction(PARAMS, ACCT)
    ).resolves.toEqual({ txId: TXN.txID(), confirmed: true });
    expect(deviceSign).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe('TransactionService.signTransaction', () => {
  it('rethrows the device rejection unchanged', async () => {
    const rejection = new LedgerUserRejectedError('Declined');
    deviceSign.mockRejectedValue(rejection);
    await expect(
      TransactionService.signTransaction(UNSIGNED, ACCT)
    ).rejects.toBe(rejection);
  });

  it('still wraps an error outside the Ledger family', async () => {
    (MultiAccountWalletService.getCurrentWallet as jest.Mock).mockResolvedValue(
      null
    );
    await expect(
      TransactionService.signTransaction(UNSIGNED, ACCT)
    ).rejects.toThrow(/^Transaction signing failed: No wallet found$/);
  });
});
