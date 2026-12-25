jest.mock('@/services/messaging/keyDerivation', () => ({
  clearMessagingKeyCache: jest.fn(),
}));

jest.mock('expo-local-authentication', () => ({
  __esModule: true,
  hasHardwareAsync: jest.fn(),
  isEnrolledAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    hasPin: jest.fn(),
    isBiometricEnabled: jest.fn(),
    verifyPin: jest.fn(),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
    getBiometricSecret: jest.fn(),
    clearPrivateKeyCache: jest.fn(),
  },
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getPrivateKey: jest.fn(),
    getSigningInfo: jest.fn(),
    getLedgerSigningInfo: jest.fn(),
  },
}));
jest.mock('@/services/transactions/unifiedSigner', () => {
  const signTransaction = jest.fn();
  return {
    signsSequentially: (request: unknown) =>
      jest
        .requireActual('@/services/transactions/unifiedSigner')
        .signsSequentially(request),
    UnifiedTransactionSigner: {
      getInstance: () => ({ signTransaction }),
    },
  };
});
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: jest.fn(),
    getCurrentWallet: jest.fn(),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    startDiscovery: jest.fn(async () => () => {}),
    on: jest.fn(),
    off: jest.fn(),
    getConnectedDevice: jest.fn(),
    getDevices: jest.fn(),
    connect: jest.fn(),
  },
  LedgerDeviceInfo: class {},
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: { verifyApp: jest.fn() },
  LedgerAlgorandService: { isCurrentlySigningTransaction: jest.fn() },
}));
jest.mock('@/store/walletStore', () => ({ getRekeyStateStrict: jest.fn() }));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: jest.fn(() => ({
      getCurrentNetworkId: () => 'voi-mainnet',
    })),
  },
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({ getApprovedAccountsForChain: () => [] }),
  },
}));
jest.mock('@/services/transactions', () => ({
  TransactionService: { buildTransaction: jest.fn() },
}));

import { AppState } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  UnifiedTransactionSigner,
  UnifiedTransactionRequest,
  UnifiedSigningCallbacks,
} from '@/services/transactions/unifiedSigner';
import { MultiAccountWalletService } from '@/services/wallet';
import { ledgerTransportService } from '@/services/ledger/transport';
import {
  ledgerAlgorandService,
  LedgerAlgorandService,
} from '@/services/ledger/algorand';
import { AppLockSignal } from '@/services/secure/appLockState';
import { AccountType, LedgerUserRejectedError } from '@/types/wallet';
import { NetworkId, TransactionRejectedError } from '@/types/network';
import {
  TransactionAuthController,
  TransactionAuthState_Interface,
} from '../transactionAuthController';

const signer = UnifiedTransactionSigner.getInstance()
  .signTransaction as jest.Mock;
const transport = ledgerTransportService as unknown as Record<
  string,
  jest.Mock
>;
const DEVICE = { id: 'device', connected: true, type: 'ble', name: 'Nano' };

// The rekey custody check's error, as sendRekeyTransaction wraps it.
const CUSTODY_ERROR =
  'Rekey transaction failed: The account receiving signing authority has no key in this wallet. Rekey cancelled.';
const CANCELLED_BY_USER = 'Transaction cancelled by user';

const request = (accountType: AccountType): UnifiedTransactionRequest => ({
  type: 'appl',
  account: {
    address: 'ADDR',
    type: accountType,
  } as UnifiedTransactionRequest['account'],
  networkId: NetworkId.VOI_MAINNET,
  applParams: { senderAddress: 'ADDR', appId: 123 },
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    writable: true,
    value: 'active',
  });
  jest
    .spyOn(AppState, 'addEventListener')
    .mockReturnValue({ remove: jest.fn() });
  AppLockSignal.setUnlocked(true);
  (AccountSecureStorage.hasPin as jest.Mock).mockResolvedValue(true);
  (AccountSecureStorage.isBiometricEnabled as jest.Mock).mockResolvedValue(
    false
  );
  (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(false);
  (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(false);
  (SecureKeyManager.getSigningInfo as jest.Mock).mockResolvedValue({
    signingAddress: 'ADDR',
    canSign: true,
  });
  transport.on.mockReset();
  transport.getDevices.mockReturnValue([DEVICE]);
  transport.getConnectedDevice.mockReturnValue(DEVICE);
  transport.startDiscovery.mockResolvedValue(() => {});
  (ledgerAlgorandService.verifyApp as jest.Mock).mockResolvedValue(undefined);
  (
    LedgerAlgorandService.isCurrentlySigningTransaction as jest.Mock
  ).mockReturnValue(false);
  (AccountSecureStorage.verifyPin as jest.Mock).mockResolvedValue(true);
  signer.mockReset();
});
afterEach(() => {
  controllers.forEach((controller) => controller.cleanup());
  controllers = [];
  AppLockSignal.setUnlocked(false);
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

let controllers: TransactionAuthController[] = [];

function newController(): {
  controller: TransactionAuthController;
  errorMessages: string[];
} {
  const controller = new TransactionAuthController();
  controllers.push(controller);
  const errorMessages: string[] = [];
  controller.subscribe((state) => {
    if (state.error?.message) errorMessages.push(state.error.message);
  });
  return { controller, errorMessages };
}

async function runFlow(
  accountType: AccountType,
  controller: TransactionAuthController
) {
  (SecureKeyManager.getLedgerSigningInfo as jest.Mock).mockResolvedValue(
    accountType === AccountType.LEDGER
      ? { deviceId: 'device', derivationPath: [1] }
      : null
  );
  (MultiAccountWalletService.getAllAccounts as jest.Mock).mockResolvedValue([
    { address: 'ADDR', type: accountType },
  ]);
  await controller.initializeSigningFlow(request(accountType));
  if (accountType === AccountType.STANDARD) {
    await controller.authenticateWithPin('123456');
  }
  // Ledger readiness starts signing asynchronously.
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
  expect(signer).toHaveBeenCalledTimes(1);
}

/**
 * The real signer reports a failure through onError, then onComplete. Returns
 * a getter for the controller state captured between the two.
 */
function signerReportsError(
  controller: TransactionAuthController,
  error: Error,
  submitted = false
): () => TransactionAuthState_Interface | null {
  let afterOnError: TransactionAuthState_Interface | null = null;
  signer.mockImplementationOnce(
    async (
      _request: UnifiedTransactionRequest,
      callbacks: UnifiedSigningCallbacks
    ) => {
      if (submitted) callbacks.onNetworkSubmit?.();
      callbacks.onError?.(error);
      afterOnError = { ...controller.getState() };
      callbacks.onComplete?.({ success: false, error });
      return { success: false, error };
    }
  );
  return () => afterOnError;
}

/** The outer catch: reached when signTransaction itself rejects. */
function signerThrows(error: Error): void {
  signer.mockImplementationOnce(async () => {
    throw error;
  });
}

describe('a pre-send build or custody error is not a user rejection', () => {
  it('software, onError: the custody error surfaces, not a cancel', async () => {
    const { controller, errorMessages } = newController();
    const afterOnError = signerReportsError(
      controller,
      new Error(CUSTODY_ERROR)
    );

    await runFlow(AccountType.STANDARD, controller);

    expect(afterOnError()?.state).toBe('error');
    expect(afterOnError()?.error?.message).toBe(CUSTODY_ERROR);
    expect(controller.getState().error?.message).toContain(
      'no key in this wallet'
    );
    expect(errorMessages).not.toContain(CANCELLED_BY_USER);
    expect(controller.wasUserCancelled).toBe(false);
  });

  it('software, thrown: the custody error surfaces as an error', async () => {
    const { controller, errorMessages } = newController();
    signerThrows(new Error(CUSTODY_ERROR));

    await runFlow(AccountType.STANDARD, controller);

    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error?.message).toBe(CUSTODY_ERROR);
    expect(errorMessages).not.toContain(CANCELLED_BY_USER);
  });

  it('Ledger, onError: the custody error is not "cancelled by user"', async () => {
    const { controller, errorMessages } = newController();
    const afterOnError = signerReportsError(
      controller,
      new Error(CUSTODY_ERROR)
    );

    await runFlow(AccountType.LEDGER, controller);

    expect(afterOnError()?.error?.message).not.toBe(CANCELLED_BY_USER);
    expect(afterOnError()?.ledgerError).toBe(CUSTODY_ERROR);
    expect(controller.getState().error?.message).not.toBe(CANCELLED_BY_USER);
    expect(controller.getState().ledgerError).toContain(
      'no key in this wallet'
    );
    expect(errorMessages).not.toContain(CANCELLED_BY_USER);
    expect(controller.wasUserCancelled).toBe(false);
  });

  it('Ledger, thrown: the custody error is not a cancel back to authenticating', async () => {
    const { controller, errorMessages } = newController();
    signerThrows(new Error(CUSTODY_ERROR));

    await runFlow(AccountType.LEDGER, controller);

    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error?.message).toBe(CUSTODY_ERROR);
    expect(errorMessages).not.toContain(CANCELLED_BY_USER);
  });

  it.each([
    ['software', AccountType.STANDARD, 'Simulation rejected: logic eval error'],
    ['Ledger', AccountType.LEDGER, 'Request denied by node'],
  ] as const)(
    '%s (%s), onError: other bare words are not a rejection: %s',
    async (_label, accountType, message) => {
      const { controller, errorMessages } = newController();
      const afterOnError = signerReportsError(controller, new Error(message));

      await runFlow(accountType, controller);

      if (accountType === AccountType.STANDARD) {
        expect(afterOnError()?.state).toBe('error');
        expect(afterOnError()?.error?.message).toBe(message);
      } else {
        expect(afterOnError()?.ledgerError).toBe(message);
      }
      expect(errorMessages).not.toContain(CANCELLED_BY_USER);
    }
  );

  it.each([
    ['software', AccountType.STANDARD, 'Request refused by node'],
    ['Ledger', AccountType.LEDGER, 'Request denied by node'],
  ] as const)(
    '%s (%s), thrown: other bare words are not a rejection: %s',
    async (_label, accountType, message) => {
      const { controller, errorMessages } = newController();
      signerThrows(new Error(message));

      await runFlow(accountType, controller);

      expect(controller.getState().state).toBe('error');
      expect(controller.getState().error?.message).toBe(message);
      expect(errorMessages).not.toContain(CANCELLED_BY_USER);
    }
  );

  it('Ledger, onLedgerRejected: a custody error is not a full stop', async () => {
    const { controller, errorMessages } = newController();
    const error = new Error(CUSTODY_ERROR);
    let afterRejected: TransactionAuthState_Interface | null = null;
    signer.mockImplementationOnce(
      async (
        _request: UnifiedTransactionRequest,
        callbacks: UnifiedSigningCallbacks
      ) => {
        callbacks.onLedgerRejected?.({ index: 1, total: 1, error });
        afterRejected = { ...controller.getState() };
        callbacks.onError?.(error);
        callbacks.onComplete?.({ success: false, error });
        return { success: false, error };
      }
    );

    await runFlow(AccountType.LEDGER, controller);

    const state = afterRejected as TransactionAuthState_Interface | null;
    expect(state?.state).toBe('authenticating');
    expect(state?.ledgerError).toContain('no key in this wallet');
    expect(errorMessages).not.toContain(CANCELLED_BY_USER);
  });
});

describe('a real user rejection still stops the flow', () => {
  it('Ledger, onError: LedgerUserRejectedError ends as "cancelled by user"', async () => {
    const { controller } = newController();
    signerReportsError(
      controller,
      new LedgerUserRejectedError('Transaction rejected on Ledger device')
    );

    await runFlow(AccountType.LEDGER, controller);

    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error?.message).toBe(CANCELLED_BY_USER);
  });

  it('Ledger, onLedgerRejected: LedgerUserRejectedError is a full stop', async () => {
    const { controller } = newController();
    const error = new LedgerUserRejectedError(
      'Transaction rejected on Ledger device'
    );
    signer.mockImplementationOnce(
      async (
        _request: UnifiedTransactionRequest,
        callbacks: UnifiedSigningCallbacks
      ) => {
        callbacks.onLedgerRejected?.({ index: 1, total: 1, error });
        callbacks.onError?.(error);
        callbacks.onComplete?.({ success: false, error });
        return { success: false, error };
      }
    );

    await runFlow(AccountType.LEDGER, controller);

    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error?.message).toBe(CANCELLED_BY_USER);
  });

  it('Ledger, onError: a plain Error carrying the rejection code is a rejection', async () => {
    const { controller } = newController();
    const error = Object.assign(new Error('Request refused by device'), {
      code: 'LEDGER_USER_REJECTED',
    });
    signerReportsError(controller, error);

    await runFlow(AccountType.LEDGER, controller);

    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error?.message).toBe(CANCELLED_BY_USER);
  });

  it('software, thrown: our own "Signing cancelled" abort returns to authenticating', async () => {
    const { controller } = newController();
    signerThrows(new Error('Signing cancelled'));

    await runFlow(AccountType.STANDARD, controller);

    expect(controller.getState().state).toBe('authenticating');
    expect(controller.getState().error).toBeNull();
  });
});

describe.each([AccountType.STANDARD, AccountType.LEDGER])(
  '%s network rejection',
  (accountType) => {
    describe.each(['onError', 'thrown'] as const)('%s', (delivery) => {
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
        '%s ends as an error, not a user rejection',
        async (_label, failure) => {
          const { controller, errorMessages } = newController();
          if (delivery === 'onError') {
            signerReportsError(controller, failure, true);
          } else {
            signerThrows(failure);
          }

          await runFlow(accountType, controller);

          expect(controller.getState().state).toBe('error');
          expect(controller.getState().error?.message).toBe(failure.message);
          expect(errorMessages).not.toContain(CANCELLED_BY_USER);
          expect(controller.wasUserCancelled).toBe(false);
          expect(controller['isUserRejectedOutcome'](failure)).toBe(false);
        }
      );
    });
  }
);

it.each([
  'Transaction rejected on Ledger device',
  'Action rejected on Ledger device',
  'Ledger device rejected the request',
])('Ledger rejection text still cancels: %s', async (message) => {
  const { controller } = newController();
  signerReportsError(controller, new Error(message));

  await runFlow(AccountType.LEDGER, controller);

  expect(controller.getState().state).toBe('error');
  expect(controller.getState().error?.message).toBe(CANCELLED_BY_USER);
});

it.each([
  'action rejected',
  'user rejected',
  'user denied',
  'Transaction rejected by user',
])('loose rejection text remains an error: %s', async (message) => {
  const { controller, errorMessages } = newController();
  signerThrows(new Error(message));

  await runFlow(AccountType.LEDGER, controller);

  expect(controller.getState().state).toBe('error');
  expect(controller.getState().error?.message).toBe(message);
  expect(errorMessages).not.toContain(CANCELLED_BY_USER);
  expect(controller['isUserRejectedOutcome'](new Error(message))).toBe(false);
});

it.each([
  new LedgerUserRejectedError('Some custom text'),
  Object.assign(new Error('anything'), { code: 'LEDGER_USER_REJECTED' }),
])('sanitizes a typed or coded user rejection: %s', (error) => {
  const { controller } = newController();

  expect(controller['sanitizeLedgerError'](error)).toBe(CANCELLED_BY_USER);
});

it('preserves loose rejection text when sanitizing a Ledger error', () => {
  const { controller } = newController();

  expect(controller['sanitizeLedgerError'](new Error('user denied'))).toBe(
    'user denied'
  );
});

it('preserves a network rejection containing timeout when sanitizing', () => {
  const { controller } = newController();
  const error = new TransactionRejectedError('TXID', 'timeout');

  expect(controller['sanitizeLedgerError'](error)).toBe(error.message);
});
