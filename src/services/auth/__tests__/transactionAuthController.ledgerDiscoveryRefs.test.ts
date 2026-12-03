/**
 * The controller's Ledger flow against the REAL transport service: ending a
 * flow ends the connects it started, so no retry loop outlives the flow.
 *
 * Only the BLE/HID transport leaves and AsyncStorage are mocked under the
 * transport; the device is a persisted BLE Ledger that never appears, so the
 * flow's connect sits in its discover-and-retry loop.
 */

// --- The two Ledger transport leaves, as in transport.test.ts. -------------
const mockBleTransport = {
  isSupported: jest.fn().mockResolvedValue(true),
  listen: jest.fn(),
  open: jest.fn(),
};
const mockHidTransport = {
  isSupported: jest.fn().mockResolvedValue(true),
  listen: jest.fn(),
  open: jest.fn(),
};
jest.mock('@ledgerhq/react-native-hw-transport-ble', () => ({
  __esModule: true,
  default: mockBleTransport,
}));
jest.mock('@ledgerhq/react-native-hid', () => ({
  __esModule: true,
  default: mockHidTransport,
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// The real transport, with a fresh service instance per test: the exported
// singleton is read through the class on every access.
jest.mock('@/services/ledger/transport', () => {
  const actual = jest.requireActual('@/services/ledger/transport');
  const mocked = { ...actual, __esModule: true };
  // Defined after the spread so the getter is kept, not read once.
  Object.defineProperty(mocked, 'ledgerTransportService', {
    enumerable: true,
    get: () => actual.LedgerTransportService.getInstance(),
  });
  return mocked;
});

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
} from '@/services/transactions/unifiedSigner';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  LedgerTransportService,
  ledgerTransportService,
} from '@/services/ledger/transport';
import { ledgerDeviceStorage } from '@/services/ledger/storage';
import type { PersistedLedgerDevice } from '@/services/ledger/storage';
import { LedgerAlgorandService } from '@/services/ledger/algorand';
import { AppLockSignal } from '@/services/secure/appLockState';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { TransactionAuthController } from '../transactionAuthController';

const signer = UnifiedTransactionSigner.getInstance()
  .signTransaction as jest.Mock;

const BLE_ID = 'ble-ledger-1';
const persistedBleDevice: PersistedLedgerDevice = {
  id: BLE_ID,
  name: 'Nano X',
  type: 'ble',
  lastSeen: new Date('2026-07-20T00:00:00.000Z').toISOString(),
};

const request = (reviewGrantKey?: string): UnifiedTransactionRequest => ({
  type: 'voi_transfer',
  reviewGrantKey,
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

/** The private connection-claim fields connect() sets and must clear. */
const claim = () => {
  const s = ledgerTransportService as unknown as {
    isConnecting: boolean;
    connectingDeviceId: string | null;
  };
  return {
    isConnecting: s.isConnecting,
    connectingDeviceId: s.connectingDeviceId,
  };
};
const RELEASED = { isConnecting: false, connectingDeviceId: null };

/** The private per-channel discovery holder counts. */
const discoveryCounts = () => {
  const s = ledgerTransportService as unknown as {
    bleDiscoveryRefCount: number;
    usbDiscoveryRefCount: number;
  };
  return { ble: s.bleDiscoveryRefCount, usb: s.usbDiscoveryRefCount };
};

/** Every discovery subscription the transport opened, per channel. */
let bleSubs: { unsubscribe: jest.Mock }[] = [];
let usbSubs: { unsubscribe: jest.Mock }[] = [];

beforeEach(async () => {
  jest.useFakeTimers();
  (LedgerTransportService as unknown as { instance?: unknown }).instance =
    undefined;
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
    deviceId: BLE_ID,
    derivationPath: [1],
  });
  (MultiAccountWalletService.getAllAccounts as jest.Mock).mockResolvedValue([
    { address: 'ADDR', type: AccountType.LEDGER },
  ]);
  (
    LedgerAlgorandService.isCurrentlySigningTransaction as jest.Mock
  ).mockReturnValue(false);
  signer.mockReset();

  // BLE discovery runs (permission granted) but the device never shows up.
  jest
    .spyOn(
      ledgerTransportService as unknown as {
        ensureBlePermissions: () => Promise<boolean>;
      },
      'ensureBlePermissions'
    )
    .mockResolvedValue(true);
  bleSubs = [];
  usbSubs = [];
  mockBleTransport.listen.mockReset().mockImplementation(() => {
    const sub = { unsubscribe: jest.fn() };
    bleSubs.push(sub);
    return sub;
  });
  mockHidTransport.listen.mockReset().mockImplementation(() => {
    const sub = { unsubscribe: jest.fn() };
    usbSubs.push(sub);
    return sub;
  });
  mockBleTransport.open.mockReset();
  mockHidTransport.open.mockReset();
  jest
    .spyOn(ledgerDeviceStorage, 'loadDevices')
    .mockResolvedValue([persistedBleDevice]);
  jest.spyOn(ledgerDeviceStorage, 'saveDevice').mockResolvedValue(undefined);
  jest
    .spyOn(ledgerDeviceStorage, 'updateLastConnected')
    .mockResolvedValue(undefined);
  await ledgerTransportService.initialize();
});

afterEach(() => {
  AppLockSignal.setUnlocked(false);
  ledgerTransportService.stopConnectionHealthMonitoring();
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** Start a flow whose connect is in the transport's discover-and-retry loop. */
async function flowInConnectLoop(reviewGrantKey?: string) {
  const controller = new TransactionAuthController();
  void controller.initializeSigningFlow(request(reviewGrantKey));
  await flush();
  expect(controller.getState()).toMatchObject({
    state: 'authenticating',
    ledgerStatus: 'connecting',
  });
  expect(claim()).toEqual({ isConnecting: true, connectingDeviceId: BLE_ID });
  return controller;
}

describe('ending a Ledger flow ends its connect', () => {
  it('resetAfterDismissStopsRetryLoop', async () => {
    const controller = await flowInConnectLoop();

    controller.resetAfterDismiss();
    await jest.advanceTimersByTimeAsync(60_000);

    expect(mockBleTransport.open).not.toHaveBeenCalled();
    expect(claim()).toEqual(RELEASED);
    controller.cleanup();
  });

  it('cleanupStopsRetryLoop', async () => {
    const controller = await flowInConnectLoop();

    controller.cleanup();
    await jest.advanceTimersByTimeAsync(60_000);

    expect(mockBleTransport.open).not.toHaveBeenCalled();
    expect(claim()).toEqual(RELEASED);
  });
});

describe('ending a Ledger flow releases only its own discovery', () => {
  it('signingCancelRestoresHolderCounts', async () => {
    // Another holder, such as the device list, keeps discovery running.
    const holder = await ledgerTransportService.startDiscovery({
      ble: true,
      usb: true,
    });
    expect(discoveryCounts()).toEqual({ ble: 1, usb: 1 });
    const controller = await flowInConnectLoop();

    controller.cancel({ byUser: true });
    controller.resetAfterDismiss();
    await jest.advanceTimersByTimeAsync(5_000);

    expect(claim()).toEqual(RELEASED);
    expect(discoveryCounts()).toEqual({ ble: 1, usb: 1 });
    expect(bleSubs).toHaveLength(1);
    expect(bleSubs[0].unsubscribe).not.toHaveBeenCalled();
    expect(usbSubs[0].unsubscribe).not.toHaveBeenCalled();

    holder();
    expect(discoveryCounts()).toEqual({ ble: 0, usb: 0 });
    expect(bleSubs[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(usbSubs[0].unsubscribe).toHaveBeenCalledTimes(1);
    controller.cleanup();
  });
});

describe('a review flow that ends ends its Ledger flow', () => {
  it('settledReviewStopsRetryLoopAndReleasesDiscovery', async () => {
    // Another holder, such as the device list, keeps discovery running.
    const holder = await ledgerTransportService.startDiscovery({
      ble: true,
      usb: true,
    });
    expect(discoveryCounts()).toEqual({ ble: 1, usb: 1 });
    const connect = jest.spyOn(ledgerTransportService, 'connect');
    const controller = await flowInConnectLoop('review-key');
    expect(discoveryCounts().ble).toBeGreaterThan(1);
    expect(connect).toHaveBeenCalledTimes(1);
    const { signal } = connect.mock.calls[0][1] as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);

    // The review key was never bound, so its use fails and settles the review.
    await expect(
      controller.authenticateWithReviewGrant('review-key')
    ).resolves.toBe(false);
    expect(controller.getState().state).toBe('error');
    expect(signal.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(60_000);

    expect(mockBleTransport.open).not.toHaveBeenCalled();
    expect(claim()).toEqual(RELEASED);
    expect(discoveryCounts()).toEqual({ ble: 1, usb: 1 });

    holder();
    controller.cleanup();
  });
});
