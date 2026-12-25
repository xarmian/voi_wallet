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
import { errorKind } from '@/utils/logRedaction';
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
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { TransactionAuthController } from '../transactionAuthController';

const signer = UnifiedTransactionSigner.getInstance()
  .signTransaction as jest.Mock;
const transport = ledgerTransportService as unknown as Record<
  string,
  jest.Mock
>;
const DEVICE = { id: 'device', connected: true, type: 'ble', name: 'Nano' };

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
  (SecureKeyManager.getLedgerSigningInfo as jest.Mock).mockResolvedValue({
    deviceId: 'device',
    derivationPath: [1],
  });
  (MultiAccountWalletService.getAllAccounts as jest.Mock).mockResolvedValue([
    { address: 'ADDR', type: AccountType.LEDGER },
  ]);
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

const accounts = [
  ['software', AccountType.STANDARD],
  ['Ledger', AccountType.LEDGER],
] as const;

it.each([
  [
    'software',
    AccountType.STANDARD,
    'transaction ABC: logic eval error: ... rejected by ApprovalProgram',
  ],
  ['Ledger', AccountType.LEDGER, 'request cancelled by node'],
  ['Ledger', AccountType.LEDGER, 'request denied by node'],
  ['software', AccountType.STANDARD, 'request refused by node'],
] as const)(
  '%s preserves post-submit node error: %s / %s',
  async (_label, accountType, message) => {
    const controller = new TransactionAuthController();
    controllers.push(controller);
    const error = new Error(message);
    const statesAfterSubmit: string[] = [];
    let submitted = false;
    controller.subscribe((state) => {
      if (submitted) statesAfterSubmit.push(state.state);
    });
    signer.mockImplementationOnce(
      async (
        _request: UnifiedTransactionRequest,
        callbacks: UnifiedSigningCallbacks
      ) => {
        submitted = true;
        callbacks.onNetworkSubmit?.();
        callbacks.onError?.(error);
        callbacks.onComplete?.({ success: false, error });
      }
    );

    await runFlow(accountType, controller);

    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error?.message).toBe(message);
    expect(controller.getState().error?.message).not.toBe(
      'Transaction cancelled by user'
    );
    expect(statesAfterSubmit).not.toContain('authenticating');
  }
);

it.each(accounts)(
  '%s retains the pre-submit user rejection outcome',
  async (_label, accountType) => {
    const controller = new TransactionAuthController();
    controllers.push(controller);
    const error = new Error('Transaction rejected on Ledger device');
    signer.mockImplementationOnce(
      async (
        _request: UnifiedTransactionRequest,
        callbacks: UnifiedSigningCallbacks
      ) => {
        callbacks.onError?.(error);
        callbacks.onComplete?.({ success: false, error });
      }
    );

    await runFlow(accountType, controller);

    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error?.message).toBe(
      'Transaction cancelled by user'
    );
  }
);

it.each(accounts)(
  '%s preserves a loose rejection phrase as a pre-submit failure',
  async (_label, accountType) => {
    const controller = new TransactionAuthController();
    controllers.push(controller);
    const error = new Error('Transaction rejected by user');
    signer.mockImplementationOnce(
      async (
        _request: UnifiedTransactionRequest,
        callbacks: UnifiedSigningCallbacks
      ) => {
        callbacks.onError?.(error);
        callbacks.onComplete?.({ success: false, error });
      }
    );

    await runFlow(accountType, controller);

    expect(controller.getState().state).toBe(
      accountType === AccountType.LEDGER ? 'authenticating' : 'error'
    );
    const message =
      accountType === AccountType.LEDGER
        ? controller.getState().ledgerError
        : controller.getState().error?.message;
    expect(message).toBe(error.message);
    expect(message).not.toBe('Transaction cancelled by user');
    expect(controller['isUserRejectedOutcome'](error)).toBe(false);
  }
);

/** A signer that fails before anything is sent, as the real one reports it. */
const failBeforeSubmit = (error?: Error) => {
  signer.mockImplementationOnce(
    async (
      _request: UnifiedTransactionRequest,
      callbacks: UnifiedSigningCallbacks
    ) => {
      if (error) callbacks.onError?.(error);
      callbacks.onComplete?.({ success: false, error });
    }
  );
};

it('software ends in error with the signer error when it fails before submit', async () => {
  const controller = new TransactionAuthController();
  controllers.push(controller);
  const error = new Error('fee is above the limit');
  failBeforeSubmit(error);

  await runFlow(AccountType.STANDARD, controller);

  const state = controller.getState();
  expect(state.state).toBe('error');
  expect(state.error).toBe(error);
  expect(state.result).toBeNull();
  expect(state.signingProgress).toBeNull();
  expect(state.ledgerStatus).toBe('idle');
  expect(state.ledgerError).toBeNull();
  expect(controller.hasEnteredSigner()).toBe(true);
});

it('software ends in error with a fallback text when the signer gives no error', async () => {
  const controller = new TransactionAuthController();
  controllers.push(controller);
  failBeforeSubmit();

  await runFlow(AccountType.STANDARD, controller);

  expect(controller.getState().state).toBe('error');
  expect(controller.getState().error?.message).toBe(
    'Signing failed before submission'
  );
  expect(controller.hasEnteredSigner()).toBe(true);
});

it('software returns to PIN entry when the failure is a software-auth error', async () => {
  const controller = new TransactionAuthController();
  controllers.push(controller);
  // The transfer code wraps the key read's error in a plain Error.
  failBeforeSubmit(
    new Error(
      'Transaction signing failed: PIN or passphrase required to access private key'
    )
  );

  await runFlow(AccountType.STANDARD, controller);

  const state = controller.getState();
  expect(state.state).toBe('authenticating');
  expect(state.error?.message).toBe(
    'Enter your PIN to authorize this transaction.'
  );
  expect(state.ledgerStatus).toBe('idle');
  expect(state.ledgerError).toBeNull();
});

it.each([
  ['the signer error', new Error('device returned bad data')],
  ['a fallback text', undefined],
] as const)(
  'Ledger stays in authenticating with %s when it fails before submit',
  async (_label, error) => {
    const controller = new TransactionAuthController();
    controllers.push(controller);
    failBeforeSubmit(error);

    await runFlow(AccountType.LEDGER, controller);

    const state = controller.getState();
    expect(state.state).toBe('authenticating');
    expect(state.ledgerStatus).toBe('error');
    expect(state.ledgerError).toBe(
      error?.message ?? 'Signing failed before submission'
    );
    expect(state.error).toBeNull();
  }
);

// The outer catch is reached when onError itself throws: the real signer calls
// onError from its own catch, so a throw there escapes signTransaction.
it.each([
  ['software', AccountType.STANDARD, 'user cancelled'],
  ['software', AccountType.STANDARD, 'request denied'],
  ['software', AccountType.STANDARD, 'refused'],
  ['software', AccountType.STANDARD, 'Invalid PIN'],
  ['Ledger', AccountType.LEDGER, 'user cancelled'],
  ['Ledger', AccountType.LEDGER, 'action rejected'],
  ['Ledger', AccountType.LEDGER, 'refused'],
] as const)(
  '%s never reopens a prompt when onError throws after submit: %s / %s',
  async (_label, accountType, thrownMessage) => {
    const controller = new TransactionAuthController();
    controllers.push(controller);
    const nodeError = new Error('transaction ABC: overspend');
    const thrown = new Error(thrownMessage);
    const statesAfterSubmit: string[] = [];
    let submitted = false;
    let threw = false;
    controller.subscribe((state) => {
      if (submitted) statesAfterSubmit.push(state.state);
      if (submitted && state.state === 'error' && !threw) {
        threw = true;
        throw thrown;
      }
    });
    signer.mockImplementationOnce(
      async (
        _request: UnifiedTransactionRequest,
        callbacks: UnifiedSigningCallbacks
      ) => {
        try {
          submitted = true;
          callbacks.onNetworkSubmit?.();
          throw nodeError;
        } catch (error) {
          callbacks.onError?.(error as Error);
          callbacks.onComplete?.({ success: false, error: error as Error });
        }
      }
    );

    await runFlow(accountType, controller);

    expect(threw).toBe(true);
    expect(controller.getState().state).toBe('error');
    expect(statesAfterSubmit).not.toContain('authenticating');
    expect(signer).toHaveBeenCalledTimes(1);
  }
);

it('keeps a software send completed when a completed-state listener throws', async () => {
  const controller = new TransactionAuthController();
  controllers.push(controller);
  const error = new TypeError('private listener details');
  const states: string[] = [];
  controller.subscribe((state) => {
    states.push(state.state);
    if (state.state === 'completed') throw error;
  });
  const secondStates: string[] = [];
  controller.subscribe((state) => secondStates.push(state.state));
  const result = { success: true, transactionId: 'TXID_SENT', confirmed: true };
  signer.mockImplementationOnce(
    async (
      _request: UnifiedTransactionRequest,
      callbacks: UnifiedSigningCallbacks
    ) => {
      callbacks.onNetworkSubmit?.();
      callbacks.onNetworkConfirmed?.(result.transactionId, true);
      callbacks.onComplete?.(result);
      return result;
    }
  );

  await runFlow(AccountType.STANDARD, controller);

  expect(controller.getState().state).toBe('completed');
  expect(controller.getState().result).toEqual(result);
  expect(secondStates).toContain('completed');
  expect(states.slice(states.indexOf('completed') + 1)).not.toContain('error');
  expect(console.warn).toHaveBeenCalledWith(
    '[TransactionAuthController] listener failed',
    errorKind(error)
  );
});
