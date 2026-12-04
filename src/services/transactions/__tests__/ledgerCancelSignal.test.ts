/**
 * Cancel during a Ledger signing must stop the send before it reaches the
 * network: the recovery loop, its backoff, a group's next entry and the final
 * submit all honour the signal. Once the send is issued, it is not stopped.
 */

import { errorKind } from '@/utils/logRedaction';
import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import { LedgerDeviceNotConnectedError } from '@/types/wallet';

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
const TXN_2 = paymentTxn(ACCOUNT.addr, { amount: 2 });
const BLOB = TXN.signTxn(ACCOUNT.sk);
const TX_ID = TXN.txID();
const UNSIGNED = { txn: TXN, txnBytes: TXN.toByte() };
const ACCT = { address: ACCOUNT.addr, type: 'ledger' } as any;
const PARAMS = { from: ACCOUNT.addr, to: ACCOUNT.addr, amount: 1 } as any;

const deviceSign = SecureKeyManager.signTransaction as jest.Mock;
const recordTransaction = TransactionTracker.recordTransaction as jest.Mock;
const svc = TransactionService as any;

let submit: jest.SpyInstance;
let delay: jest.SpyInstance;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
async function until(predicate: () => boolean) {
  for (let i = 0; i < 50 && !predicate(); i += 1) await flush();
  expect(predicate()).toBe(true);
}

const callbacks = () => ({
  onLedgerPrompt: jest.fn(),
  onLedgerSigned: jest.fn(),
  onLedgerRejected: jest.fn(),
  onNetworkSubmit: jest.fn(),
  onNetworkConfirmed: jest.fn(),
});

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
  delay = jest.spyOn(svc, 'delay').mockResolvedValue(undefined);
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

it('cancelDuringRecoveryRetryStopsBroadcast', async () => {
  const controller = new AbortController();
  const second = deferred<Uint8Array>();
  deviceSign
    .mockRejectedValueOnce(new LedgerDeviceNotConnectedError())
    .mockReturnValueOnce(second.promise);
  const cb = callbacks();
  const send = TransactionService.sendTransaction(PARAMS, ACCT, undefined, cb, {
    signal: controller.signal,
  });
  await until(() => deviceSign.mock.calls.length === 2);
  controller.abort();
  second.resolve(BLOB);
  await expect(send).rejects.toThrow(/^Signing cancelled$/);
  expect(submit).not.toHaveBeenCalled();
  expect(cb.onNetworkSubmit).not.toHaveBeenCalled();
  expect(recordTransaction).not.toHaveBeenCalled();
});

it('abortedAttemptFailureIsNotRetried', async () => {
  const controller = new AbortController();
  const second = deferred<Uint8Array>();
  deviceSign
    .mockRejectedValueOnce(new LedgerDeviceNotConnectedError())
    .mockReturnValueOnce(second.promise);
  const send = TransactionService.sendTransaction(
    PARAMS,
    ACCT,
    undefined,
    callbacks(),
    { signal: controller.signal }
  );
  await until(() => deviceSign.mock.calls.length === 2);
  controller.abort();
  const failure = new LedgerDeviceNotConnectedError();
  second.reject(failure);
  // Neither retried nor relabelled as a retryable Ledger error.
  await expect(send).rejects.toBe(failure);
  expect(deviceSign).toHaveBeenCalledTimes(2);
  expect(submit).not.toHaveBeenCalled();
});

it('abortDuringBackoffStartsNoNextAttempt', async () => {
  const controller = new AbortController();
  const backoff = deferred<void>();
  delay.mockReturnValueOnce(backoff.promise);
  deviceSign.mockRejectedValueOnce(new LedgerDeviceNotConnectedError());
  const cb = callbacks();
  const send = TransactionService.sendTransaction(PARAMS, ACCT, undefined, cb, {
    signal: controller.signal,
  });
  await until(() => delay.mock.calls.length === 1);
  controller.abort();
  backoff.resolve();
  await expect(send).rejects.toThrow(/^Signing cancelled$/);
  expect(deviceSign).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
  expect(cb.onNetworkSubmit).not.toHaveBeenCalled();
});

describe.each([
  [
    'sendRekeyTransaction',
    { fromAddress: ACCOUNT.addr, rekeyToAddress: ACCOUNT.addr },
  ],
  ['sendRekeyReverseTransaction', { fromAddress: ACCOUNT.addr }],
] as const)('rekeyAndReverseStopBeforeSubmit: %s', (method, params) => {
  it('stops when aborted during the device signature', async () => {
    const controller = new AbortController();
    const sign = deferred<Uint8Array>();
    deviceSign.mockReturnValueOnce(sign.promise);
    const cb = callbacks();
    const send = svc[method](params, ACCT, undefined, cb, {
      signal: controller.signal,
    });
    await until(() => deviceSign.mock.calls.length === 1);
    controller.abort();
    sign.resolve(BLOB);
    await expect(send).rejects.toThrow(/^Signing cancelled$/);
    expect(submit).not.toHaveBeenCalled();
    expect(cb.onNetworkSubmit).not.toHaveBeenCalled();
    expect(recordTransaction).not.toHaveBeenCalled();
  });

  it('stops when aborted during assertSignsAfterRekey', async () => {
    const controller = new AbortController();
    svc.assertSignsAfterRekey.mockImplementation(async () => {
      controller.abort();
    });
    const cb = callbacks();
    await expect(
      svc[method](params, ACCT, undefined, cb, { signal: controller.signal })
    ).rejects.toThrow(/^Signing cancelled$/);
    expect(submit).not.toHaveBeenCalled();
    expect(cb.onNetworkSubmit).not.toHaveBeenCalled();
  });
});

it('groupAbortStopsNextEntryPrompt', async () => {
  const controller = new AbortController();
  svc.buildTransaction.mockResolvedValue({
    transactions: [TXN, TXN_2],
    txnBytes: [TXN.toByte(), TXN_2.toByte()],
  });
  deviceSign.mockImplementationOnce(async () => {
    controller.abort();
    return BLOB;
  });
  const cb = callbacks();
  await expect(
    TransactionService.sendTransaction(PARAMS, ACCT, undefined, cb, {
      signal: controller.signal,
    })
  ).rejects.toThrow(/^Signing cancelled$/);
  expect(cb.onLedgerPrompt).toHaveBeenCalledTimes(1);
  expect(cb.onLedgerPrompt).toHaveBeenCalledWith({ index: 1, total: 2 });
  expect(deviceSign).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
});

// Guard: an abort after the send is issued must not stop or relabel it.
it('abortAfterNetworkSubmitDoesNotStopSend', async () => {
  const controller = new AbortController();
  const network = deferred<{ txId: string; confirmed: boolean }>();
  submit.mockReturnValueOnce(network.promise);
  const cb = callbacks();
  cb.onNetworkSubmit.mockImplementation(() => controller.abort());
  const send = TransactionService.sendTransaction(PARAMS, ACCT, undefined, cb, {
    signal: controller.signal,
  });
  await until(() => submit.mock.calls.length === 1);
  network.resolve({ txId: TX_ID, confirmed: true });
  await expect(send).resolves.toEqual({ txId: TX_ID, confirmed: true });
  expect(cb.onNetworkConfirmed).toHaveBeenCalledWith(TX_ID, true);
  expect(recordTransaction).toHaveBeenCalledTimes(1);
});

it.each([
  ['sendTransaction', PARAMS],
  [
    'sendRekeyTransaction',
    { fromAddress: ACCOUNT.addr, rekeyToAddress: ACCOUNT.addr },
  ],
  ['sendRekeyReverseTransaction', { fromAddress: ACCOUNT.addr }],
] as const)(
  '%s preserves a sent transaction when onNetworkConfirmed throws',
  async (method, params) => {
    const error = new TypeError('private callback details');
    const cb = callbacks();
    cb.onNetworkConfirmed.mockImplementation(() => {
      throw error;
    });
    const clearCache = jest.spyOn(svc, 'clearCachedTransaction');

    await expect(svc[method](params, ACCT, undefined, cb)).resolves.toEqual({
      txId: TX_ID,
      confirmed: true,
    });

    expect(cb.onNetworkConfirmed).toHaveBeenCalledWith(TX_ID, true);
    expect(recordTransaction).toHaveBeenCalledTimes(1);
    expect(recordTransaction).toHaveBeenCalledWith(
      TX_ID,
      ACCOUNT.addr,
      ACCOUNT.addr,
      method === 'sendTransaction' ? '1' : '0',
      expect.any(Number)
    );
    expect(svc.notifyTransactionSuccess).toHaveBeenCalledWith(
      ACCOUNT.addr,
      ACCOUNT.addr
    );
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(svc.notifyTransactionFailure).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      '[TransactionService] onNetworkConfirmed callback failed',
      errorKind(error)
    );
  }
);

describe('recovery retry after a cancel starts no device connect', () => {
  const connect = ledgerTransportService.connect as jest.Mock;
  const verifyApp = ledgerAlgorandService.verifyApp as jest.Mock;

  beforeEach(() => {
    connect.mockReset().mockResolvedValue(undefined);
    verifyApp.mockClear();
    (ledgerTransportService.getConnectedDevice as jest.Mock).mockReturnValue(
      null
    );
  });

  it('abortDuringLedgerSigningInfoNeverConnects', async () => {
    const controller = new AbortController();
    const info = deferred<{ deviceId: string }>();
    (SecureKeyManager.getLedgerSigningInfo as jest.Mock).mockReturnValueOnce(
      info.promise
    );
    deviceSign.mockRejectedValueOnce(new LedgerDeviceNotConnectedError());
    const send = TransactionService.sendTransaction(
      PARAMS,
      ACCT,
      undefined,
      callbacks(),
      { signal: controller.signal }
    ).catch((error: unknown) => error);
    await until(
      () =>
        (SecureKeyManager.getLedgerSigningInfo as jest.Mock).mock.calls
          .length === 1
    );
    controller.abort();
    info.resolve({ deviceId: 'device' });
    const error = await send;
    expect(connect).not.toHaveBeenCalled();
    expect(verifyApp).not.toHaveBeenCalled();
    expect(deviceSign).toHaveBeenCalledTimes(1);
    expect((error as Error).message).toBe('Signing cancelled');
    expect(submit).not.toHaveBeenCalled();
  });

  it('abortDuringRecoveryConnectSkipsVerifyAndRetry', async () => {
    const controller = new AbortController();
    const connecting = deferred<void>();
    connect.mockReturnValueOnce(connecting.promise);
    deviceSign.mockRejectedValueOnce(new LedgerDeviceNotConnectedError());
    const send = TransactionService.sendTransaction(
      PARAMS,
      ACCT,
      undefined,
      callbacks(),
      { signal: controller.signal }
    ).catch((error: unknown) => error);
    await until(() => connect.mock.calls.length === 1);
    controller.abort();
    connecting.resolve();
    const error = await send;
    expect(verifyApp).not.toHaveBeenCalled();
    expect(deviceSign).toHaveBeenCalledTimes(1);
    expect((error as Error).message).toBe('Signing cancelled');
    expect(submit).not.toHaveBeenCalled();
  });

  // The recovery connect runs on the send's own signal, so the abort ends it;
  // the transport's 'Connection cancelled' rejection still surfaces as the
  // cancel.
  it('abortDuringRecoveryConnectCancelsTheConnect', async () => {
    const controller = new AbortController();
    const connecting = deferred<void>();
    connect.mockReturnValueOnce(connecting.promise);
    deviceSign.mockRejectedValueOnce(new LedgerDeviceNotConnectedError());
    const send = TransactionService.sendTransaction(
      PARAMS,
      ACCT,
      undefined,
      callbacks(),
      { signal: controller.signal }
    ).catch((error: unknown) => error);
    await until(() => connect.mock.calls.length === 1);
    expect(connect).toHaveBeenCalledWith(
      'device',
      expect.objectContaining({ signal: controller.signal })
    );
    expect(controller.signal.aborted).toBe(false);
    controller.abort();
    connecting.reject(new Error('Connection cancelled'));
    const error = await send;
    expect(verifyApp).not.toHaveBeenCalled();
    expect(deviceSign).toHaveBeenCalledTimes(1);
    expect((error as Error).message).toBe('Signing cancelled');
    expect(submit).not.toHaveBeenCalled();
  });
});

// An abort that is not the user's Cancel (a lapse) must not read as a device
// rejection: the callback is for a rejection on the device only.
describe('TransactionService.signTransaction reports no device rejection for an aborted signing', () => {
  const group = {
    transactions: [TXN, TXN_2],
    txnBytes: [TXN.toByte(), TXN_2.toByte()],
  } as any;

  it.each([
    ['single', UNSIGNED],
    ['group', group],
  ] as const)(
    'abortedEntryFailureSkipsOnLedgerRejected:%s',
    async (_shape, txn) => {
      const controller = new AbortController();
      const sign = deferred<Uint8Array>();
      deviceSign.mockReturnValueOnce(sign.promise);
      const cb = callbacks();
      const pending = TransactionService.signTransaction(
        txn,
        ACCT,
        undefined,
        cb,
        'voi-mainnet' as any,
        controller.signal
      ).catch((error: unknown) => error);
      await until(() => deviceSign.mock.calls.length === 1);
      controller.abort();
      const failure = new Error('Signing cancelled');
      sign.reject(failure);
      expect(await pending).toBe(failure);
      expect(cb.onLedgerRejected).not.toHaveBeenCalled();
    }
  );

  // The device's own rejection after an abort is still the user's reject.
  it.each([
    ['single', UNSIGNED],
    ['group', group],
  ] as const)(
    'deviceRejectionAfterAbortCallsOnLedgerRejected:%s',
    async (_shape, txn) => {
      const controller = new AbortController();
      const sign = deferred<Uint8Array>();
      deviceSign.mockReturnValueOnce(sign.promise);
      const cb = callbacks();
      const pending = TransactionService.signTransaction(
        txn,
        ACCT,
        undefined,
        cb,
        'voi-mainnet' as any,
        controller.signal
      ).catch((error: unknown) => error);
      await until(() => deviceSign.mock.calls.length === 1);
      controller.abort();
      const rejection = new Error('Transaction rejected on Ledger device');
      sign.reject(rejection);
      expect(await pending).toBe(rejection);
      expect(cb.onLedgerRejected).toHaveBeenCalledTimes(1);
      expect(cb.onLedgerRejected.mock.calls[0][0].error).toBe(rejection);
    }
  );

  it.each([
    ['single', UNSIGNED],
    ['group', group],
  ] as const)(
    'entryFailureWithoutAbortCallsOnLedgerRejected:%s',
    async (_shape, txn) => {
      const controller = new AbortController();
      const failure = new Error('Transaction rejected on Ledger device');
      deviceSign.mockRejectedValueOnce(failure);
      const cb = callbacks();
      await expect(
        TransactionService.signTransaction(
          txn,
          ACCT,
          undefined,
          cb,
          'voi-mainnet' as any,
          controller.signal
        )
      ).rejects.toThrow(/Transaction rejected on Ledger device/);
      expect(cb.onLedgerRejected).toHaveBeenCalledTimes(1);
      expect(cb.onLedgerRejected).toHaveBeenCalledWith({
        index: 1,
        total: txn === group ? 2 : 1,
        error: failure,
      });
    }
  );
});

describe('TransactionService.signTransaction hands the signal to the key manager', () => {
  it('single transaction', async () => {
    const controller = new AbortController();
    await TransactionService.signTransaction(
      UNSIGNED,
      ACCT,
      undefined,
      callbacks(),
      'voi-mainnet' as any,
      controller.signal
    );
    expect(deviceSign).toHaveBeenCalledTimes(1);
    expect(deviceSign.mock.calls[0][4]).toBe(controller.signal);
  });

  it('group', async () => {
    const controller = new AbortController();
    await TransactionService.signTransaction(
      {
        transactions: [TXN, TXN_2],
        txnBytes: [TXN.toByte(), TXN_2.toByte()],
      } as any,
      ACCT,
      undefined,
      callbacks(),
      'voi-mainnet' as any,
      controller.signal
    );
    expect(deviceSign).toHaveBeenCalledTimes(2);
    expect(deviceSign.mock.calls[0][4]).toBe(controller.signal);
    expect(deviceSign.mock.calls[1][4]).toBe(controller.signal);
  });
});
