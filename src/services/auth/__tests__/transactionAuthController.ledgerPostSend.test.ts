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
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { NETWORK_FEE_RAISED } from '@/services/transactions/reviewedFee';
import { TransactionAuthController } from '../transactionAuthController';

const signer = UnifiedTransactionSigner.getInstance()
  .signTransaction as jest.Mock;
const transport = ledgerTransportService as unknown as Record<
  string,
  jest.Mock
>;
const DEVICE = { id: 'device', connected: true, type: 'ble', name: 'Nano' };

const request = (): UnifiedTransactionRequest => ({
  type: 'voi_transfer',
  account: {
    address: 'ADDR',
    type: AccountType.LEDGER,
  } as UnifiedTransactionRequest['account'],
  networkId: NetworkId.VOI_MAINNET,
  transferParams: {
    from: 'ADDR',
    to: 'ADDR',
    amount: 1,
    networkId: NetworkId.VOI_MAINNET,
  } as UnifiedTransactionRequest['transferParams'],
});

const flush = async () => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};

type LedgerEvent =
  'connected' | 'disconnected' | 'deviceDiscovered' | 'deviceUpdated';

/** Invokes the transport handler the controller registered for `event`. */
const fire = async (event: LedgerEvent, payload?: unknown) => {
  const call = transport.on.mock.calls.find(([name]) => name === event);
  expect(call).toBeDefined();
  await (call![1] as (arg?: unknown) => unknown)(payload);
  await flush();
};

let release: (() => void) | null;
let captured: UnifiedSigningCallbacks | null;
let controllers: TransactionAuthController[] = [];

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
  transport.connect.mockReset().mockResolvedValue(undefined);
  transport.getDevices.mockReturnValue([DEVICE]);
  transport.getConnectedDevice.mockReturnValue(DEVICE);
  transport.startDiscovery.mockReset().mockResolvedValue(() => {});
  (ledgerAlgorandService.verifyApp as jest.Mock).mockResolvedValue(undefined);
  (
    LedgerAlgorandService.isCurrentlySigningTransaction as jest.Mock
  ).mockReturnValue(false);
  release = null;
  captured = null;
  // The device signs, the send is issued, and the network has not answered.
  signer.mockReset().mockImplementation(
    (_req: UnifiedTransactionRequest, callbacks: UnifiedSigningCallbacks) =>
      new Promise<void>((resolve) => {
        captured = callbacks;
        callbacks.onLedgerPrompt?.({ index: 1, total: 1 });
        callbacks.onLedgerSigned?.({ index: 1, total: 1 });
        callbacks.onNetworkSubmit?.();
        release = resolve;
      })
  );
});
afterEach(() => {
  controllers.forEach((controller) => controller.cleanup());
  controllers = [];
  AppLockSignal.setUnlocked(false);
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** A Ledger flow whose transaction is sent; the network has not answered. */
async function sent() {
  const controller = new TransactionAuthController();
  controllers.push(controller);
  // Not awaited: the flow resolves only when the signer does.
  void controller.initializeSigningFlow(request());
  await flush();
  expect(signer).toHaveBeenCalledTimes(1);
  expect(controller.getState().state).toBe('processing');
  const emitted: string[] = [];
  controller.subscribe((state) => emitted.push(state.state));
  return { controller, emitted, before: controller.getState() };
}

it('a fee above the reviewed one ends the Ledger flow instead of offering the device again', async () => {
  const error = new Error(`Transaction failed: ${NETWORK_FEE_RAISED}`);
  signer.mockImplementation(
    async (
      _req: UnifiedTransactionRequest,
      callbacks: UnifiedSigningCallbacks
    ) => {
      callbacks.onError?.(error);
      callbacks.onComplete?.({ success: false, error });
    }
  );
  const controller = new TransactionAuthController();
  controllers.push(controller);
  void controller.initializeSigningFlow(request());
  await flush();

  expect(signer).toHaveBeenCalledTimes(1);
  expect(controller.getState()).toMatchObject({
    state: 'error',
    error,
    ledgerError: null,
  });
});

describe('after the send, Ledger events change nothing', () => {
  it('a disconnect keeps processing and the Ledger status as it was', async () => {
    const { controller, emitted, before } = await sent();

    await fire('disconnected');

    expect(controller.getState()).toEqual(before);
    expect(controller.getState().ledgerStatus).toBe(before.ledgerStatus);
    expect(controller.getState().ledgerError).toBe(before.ledgerError);
    expect(emitted).toEqual([]);
  });

  it('a disconnect is followed by the success path, not a cancel', async () => {
    const { controller } = await sent();

    await fire('disconnected');
    const result = { success: true, transactionId: 'TXID', confirmed: true };
    captured?.onNetworkConfirmed?.('TXID', true);
    captured?.onComplete?.(result);
    release?.();
    await flush();

    expect(controller.getState().state).toBe('completed');
    expect(controller.getState().result?.success).toBe(true);
    expect(controller.getState().ledgerError).not.toBe(
      'Ledger device disconnected'
    );
  });

  it('retryLedgerConnection changes no state and never searches', async () => {
    const { controller, emitted, before } = await sent();
    transport.startDiscovery.mockClear();
    transport.connect.mockClear();

    await controller.retryLedgerConnection();
    await flush();

    expect(controller.getState()).toEqual(before);
    expect(emitted).toEqual([]);
    expect(transport.startDiscovery).not.toHaveBeenCalled();
    expect(transport.connect).not.toHaveBeenCalled();
    expect(signer).toHaveBeenCalledTimes(1);
  });

  it('retryLedgerConnection after a disconnect changes no state', async () => {
    const { controller, emitted, before } = await sent();
    await fire('disconnected');
    transport.startDiscovery.mockClear();
    transport.connect.mockClear();

    await controller.retryLedgerConnection();
    await flush();

    expect(controller.getState()).toEqual(before);
    expect(emitted).not.toContain('authenticating');
    expect(transport.startDiscovery).not.toHaveBeenCalled();
    expect(transport.connect).not.toHaveBeenCalled();
  });

  it.each(['connected', 'deviceDiscovered', 'deviceUpdated'] as const)(
    '%s for the signing device changes no state',
    async (event) => {
      const { controller, emitted, before } = await sent();
      transport.connect.mockClear();

      await fire(event, DEVICE);

      expect(controller.getState()).toEqual(before);
      expect(emitted).toEqual([]);
      expect(transport.connect).not.toHaveBeenCalled();
    }
  );

  it('deviceUpdated after a disconnect changes no state', async () => {
    const { controller, emitted, before } = await sent();

    await fire('disconnected');
    await fire('deviceUpdated', DEVICE);

    expect(controller.getState()).toEqual(before);
    expect(emitted).toEqual([]);
  });
});

it('a disconnect while signing, before the send, still reports it', async () => {
  // The device prompt is up; nothing has been sent.
  signer.mockReset().mockImplementation(
    (_req: UnifiedTransactionRequest, callbacks: UnifiedSigningCallbacks) =>
      new Promise<void>((resolve) => {
        captured = callbacks;
        callbacks.onLedgerPrompt?.({ index: 1, total: 1 });
        release = resolve;
      })
  );
  const controller = new TransactionAuthController();
  controllers.push(controller);
  void controller.initializeSigningFlow(request());
  await flush();
  expect(signer).toHaveBeenCalledTimes(1);
  expect(controller.getState().state).toBe('signing');

  await fire('disconnected');

  expect(controller.getState()).toMatchObject({
    state: 'signing',
    ledgerStatus: 'connecting',
    ledgerError: 'Ledger device disconnected',
  });
  release?.();
  await flush();
});
