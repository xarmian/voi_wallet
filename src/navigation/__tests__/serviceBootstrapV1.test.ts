/**
 * Entry-point behavior of the service boot for v1 WalletConnect sessions: they
 * can live without v2, so what the app does when one ends is attached before
 * the v2 start and stays attached when that fails.
 */

import { initializeServices } from '../serviceBootstrap';

const mockOrder: string[] = [];
const mockListeners: Record<string, ((event: any) => void)[]> = {};
const mockWcService = {
  initialize: jest.fn(async () => {
    mockOrder.push('initialize');
  }),
  on: jest.fn((event: string, listener: (event: any) => void) => {
    (mockListeners[event] ||= []).push(listener);
  }),
  off: jest.fn((event: string, listener: (event: any) => void) => {
    mockListeners[event] = (mockListeners[event] ?? []).filter(
      (other) => other !== listener
    );
  }),
};
const mockOnSessionEnded = jest.fn(async (_topic: string) => {});
const mockDeepLinkService = {
  setNavigationRef: jest.fn(),
  initialize: jest.fn(async () => {}),
  listenToV1: jest.fn(() => {
    mockOrder.push('listenToV1');
  }),
  cleanup: jest.fn(),
};

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: {
    getState: () => ({ initialize: jest.fn(async () => {}) }),
  },
  getAppModeEarly: jest.fn(async () => 'user'),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({ initialize: jest.fn(async () => {}) }),
  },
}));
jest.mock('@/services/walletconnect', () => ({
  get WalletConnectService() {
    return { getInstance: () => mockWcService };
  },
}));
jest.mock('@/services/walletconnect/requestCoordinator', () => ({
  RequestCoordinator: {
    getInstance: () => ({
      setTransport: jest.fn(),
      setEntryGuard: jest.fn(),
      settle: jest.fn(),
      onSessionEnded: (topic: string) => mockOnSessionEnded(topic),
    }),
  },
}));
jest.mock('@/services/walletconnect/coordinatorTransport', () => ({
  createCoordinatorTransport: () => ({}),
}));
jest.mock('@/services/deeplink', () => ({
  get DeepLinkService() {
    return { getInstance: () => mockDeepLinkService };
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
    subscribeAllAccounts: jest.fn(async () => {}),
    cleanup: jest.fn(),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: jest.fn(async () => null),
    hasKeyBearingAccountStrict: jest.fn(async () => false),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    initializeIfPersistedDevices: jest.fn(async () => false),
  },
}));
jest.mock('@/platform/detection', () => ({
  detectPlatform: jest.fn(() => 'mobile'),
  isMobile: jest.fn(() => true),
}));

const ENDINGS = ['session_deleted', 'session_expired', 'session_disconnected'];

beforeEach(() => {
  mockOrder.length = 0;
  for (const event of Object.keys(mockListeners)) delete mockListeners[event];
  mockOnSessionEnded.mockClear();
  for (const level of ['log', 'warn', 'error'] as const) {
    jest.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => jest.restoreAllMocks());

const boot = async () => {
  const cleanupRef: { current: (() => void) | undefined } = {
    current: undefined,
  };
  await initializeServices({
    navigationRef: { current: null },
    initializeNetwork: async () => {},
    cleanupRef,
  });
  return cleanupRef;
};

it('closes what an ended session has open when v2 did not start, and detaches at the end', async () => {
  mockWcService.initialize.mockImplementationOnce(async () => {
    mockOrder.push('initialize');
    throw new Error('No relay');
  });
  const cleanupRef = await boot();
  expect(mockOrder).toEqual(['listenToV1', 'initialize']);
  expect(ENDINGS.map((event) => mockListeners[event]?.length)).toEqual([
    1, 1, 1,
  ]);
  mockListeners.session_deleted[0]({ topic: 'topic-a' });
  mockListeners.session_disconnected[0]('topic-b');
  expect(mockOnSessionEnded.mock.calls).toEqual([['topic-a'], ['topic-b']]);

  cleanupRef.current?.();
  expect(ENDINGS.map((event) => mockListeners[event]?.length)).toEqual([
    0, 0, 0,
  ]);
});

it('attaches each listener once when v2 starts', async () => {
  await boot();
  expect(ENDINGS.map((event) => mockListeners[event]?.length)).toEqual([
    1, 1, 1,
  ]);
});
