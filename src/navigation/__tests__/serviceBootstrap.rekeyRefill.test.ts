// The app boot starts the rekey refill on a wallet device, and its teardown
// stops it. A signer device reads no network, so it never starts.

import { initializeServices } from '../serviceBootstrap';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const mockStopRefill = jest.fn();
const mockStartRefill = jest.fn(() => mockStopRefill);
jest.mock('@/store/rekeyRefill', () => ({
  startRekeyRefill: () => mockStartRefill(),
}));

jest.mock('@/services/network/retiredPrefs', () => ({
  removeRetiredNetworkPrefs: jest.fn(async () => {}),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      initialize: jest.fn(async () => {}),
      refresh: jest.fn(async () => {}),
      wallet: null,
    }),
  },
}));
let mockAppMode = 'user';
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: {
    getState: () => ({ initialize: jest.fn(async () => {}) }),
  },
  getAppModeEarly: jest.fn(async () => mockAppMode),
}));
jest.mock('@/services/wallet/pendingUpgrades', () => ({
  reconcilePendingUpgrades: jest.fn(async () => 0),
}));
jest.mock('@/services/wallet/postQuantumRescan', () => ({
  startSaltRescanAfterUnlock: jest.fn(() => () => {}),
}));
jest.mock('@/services/secure/falcon/falconReadyTriggers', () => ({
  startFalconSelfTestIfHeld: jest.fn(),
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: jest.fn(() => ({
      initialize: jest.fn(async () => {}),
      on: jest.fn(),
      off: jest.fn(),
    })),
  },
}));
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: {
    getInstance: jest.fn(() => ({
      setNavigationRef: jest.fn(),
      initialize: jest.fn(async () => {}),
      cleanup: jest.fn(),
    })),
  },
}));
jest.mock('@/services/deeplink/extensionHandler', () => ({
  extensionDeepLinkHandler: { initialize: jest.fn(), cleanup: jest.fn() },
}));
jest.mock('@/services/walletconnect/utils', () => ({
  isWalletConnectUri: jest.fn(() => false),
}));
jest.mock('@/services/notifications', () => ({
  notificationService: {
    initialize: jest.fn(async () => {}),
    registerPushToken: jest.fn(async () => null),
    cleanup: jest.fn(),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getCurrentWallet: jest.fn(async () => null) },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    initializeIfPersistedDevices: jest.fn(async () => false),
  },
}));
jest.mock('@/services/walletconnect/legacyQueueMigration', () => ({
  settleLegacyQueue: jest.fn(async () => {}),
}));
jest.mock('@/platform/detection', () => ({
  detectPlatform: jest.fn(() => 'mobile'),
}));

async function boot() {
  const cleanupRef = { current: undefined as (() => void) | undefined };
  await initializeServices({
    navigationRef: { current: null },
    initializeNetwork: jest.fn(async () => {}),
    cleanupRef,
  });
  return cleanupRef;
}

beforeEach(() => {
  mockAppMode = 'user';
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('starts the refill once, and the teardown stops it', async () => {
  const cleanupRef = await boot();
  expect(mockStartRefill).toHaveBeenCalledTimes(1);
  expect(mockStopRefill).not.toHaveBeenCalled();
  cleanupRef.current?.();
  expect(mockStopRefill).toHaveBeenCalledTimes(1);
});

it('a signer device never starts it', async () => {
  mockAppMode = 'signer';
  const cleanupRef = await boot();
  cleanupRef.current?.();
  expect(mockStartRefill).not.toHaveBeenCalled();
  expect(mockStopRefill).not.toHaveBeenCalled();
});
