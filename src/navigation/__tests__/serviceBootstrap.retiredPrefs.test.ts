// App start removes the retired combined view's storage before the wallet
// store loads, and a failure there never stops the boot.

import { initializeServices } from '../serviceBootstrap';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const mockRemoveRetired = jest.fn(async () => {});
jest.mock('@/services/network/retiredPrefs', () => ({
  removeRetiredNetworkPrefs: () => mockRemoveRetired(),
}));

const mockWalletInitialize = jest.fn(async () => {});
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      initialize: mockWalletInitialize,
      refresh: jest.fn(async () => {}),
      wallet: null,
    }),
  },
}));
// Signer mode skips the network services this test does not need.
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: {
    getState: () => ({ initialize: jest.fn(async () => {}) }),
  },
  getAppModeEarly: jest.fn(async () => 'signer'),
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
  WalletConnectService: { getInstance: jest.fn() },
}));
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: { getInstance: jest.fn() },
}));
jest.mock('@/services/deeplink/extensionHandler', () => ({
  extensionDeepLinkHandler: { initialize: jest.fn(), cleanup: jest.fn() },
}));
jest.mock('@/services/walletconnect/utils', () => ({
  isWalletConnectUri: jest.fn(() => false),
}));
jest.mock('@/services/notifications', () => ({
  notificationService: { cleanup: jest.fn() },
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

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function boot() {
  const cleanupRef = { current: undefined as (() => void) | undefined };
  const done = initializeServices({
    navigationRef: { current: null },
    initializeNetwork: jest.fn(async () => {}),
    cleanupRef,
  });
  return { cleanupRef, done };
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('removes the retired keys before the wallet store loads', async () => {
  let release!: () => void;
  mockRemoveRetired.mockImplementationOnce(
    () => new Promise<void>((resolve) => (release = resolve))
  );
  const { cleanupRef, done } = boot();
  while (!release) await flush();
  await flush();
  expect(mockWalletInitialize).not.toHaveBeenCalled();

  release();
  await done;
  expect(mockRemoveRetired).toHaveBeenCalledTimes(1);
  expect(mockWalletInitialize).toHaveBeenCalledTimes(1);
  cleanupRef.current?.();
});

it('a failed removal never stops the boot', async () => {
  mockRemoveRetired.mockRejectedValueOnce(new Error('storage busy'));
  const { cleanupRef, done } = boot();
  await done;
  expect(mockWalletInitialize).toHaveBeenCalledTimes(1);
  expect(cleanupRef.current).toBeDefined();
  cleanupRef.current?.();
});
