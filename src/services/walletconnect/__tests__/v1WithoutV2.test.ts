// The v1 connections are restored whatever becomes of the v2 start, and a retry
// of that start leaves them alone. The service and the v1 modules are the real
// ones, on a fake bridge; the v2 client, the stores and the sweep are stubbed.

jest.mock('@/platform', () => require('../v1/__tests__/fakeStorage').platform);
jest.mock(
  '@react-native-async-storage/async-storage',
  () => require('../v1/__tests__/fakeStorage').asyncStorage
);
const mockInitialize = jest.fn(async () => {});
jest.mock('../client', () => ({
  WalletConnectClient: {
    getInstance: () => ({
      initialize: () => mockInitialize(),
      isInitialized: () => false,
      getProvider: () => ({
        client: { session: { getAll: () => [] }, on: () => {} },
      }),
    }),
  },
}));
jest.mock('../messagesRetention', () => ({
  sweepWalletConnectMessageStore: async () => ({}),
}));
const mockSweep = jest.fn(async () => 'none');
jest.mock('../wipeResidue', () => ({
  sweepWipeResidue: () => mockSweep(),
  markWipeResidue: async () => {},
}));
jest.mock('@/platform/detection', () => ({
  detectPlatform: () => 'mobile',
  isMobile: () => true,
}));
jest.mock('@walletconnect/utils', () => ({
  getSdkError: (key: string) => ({ code: 5100, message: key }),
}));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: async () => [] },
}));
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: async (count: number) =>
    new Uint8Array(jest.requireActual('crypto').randomBytes(count)),
}));

type Harness = typeof import('../v1/__tests__/harness');
type BridgeModule = typeof import('../v1/__tests__/fakeBridge');
type Storage = typeof import('../v1/__tests__/fakeStorage');
type Service = typeof import('../index');

let harness: Harness;
let storage: Storage;
let fake: ReturnType<BridgeModule['installFakeBridge']>;
let service: import('../index').WalletConnectService;
let connections: import('../v1').WalletConnectV1Connections;

// Each test is a new app launch, so the modules are loaded anew.
beforeEach(() => {
  jest.resetModules();
  mockInitialize.mockReset().mockResolvedValue(undefined);
  mockSweep.mockReset().mockResolvedValue('none');
  for (const level of ['log', 'warn', 'error'] as const) {
    jest.spyOn(console, level).mockImplementation(() => {});
  }
  harness = require('../v1/__tests__/harness');
  storage = require('../v1/__tests__/fakeStorage');
  const bridgeModule: BridgeModule = require('../v1/__tests__/fakeBridge');
  fake = bridgeModule.installFakeBridge();
  harness.controlAppState('active');
  harness.store({
    'topic-a': harness.keyOf(1),
    'topic-b': harness.keyOf(2),
  });
  const module: Service = require('../index');
  service = module.WalletConnectService.getInstance();
  connections = require('../v1').WalletConnectV1Connections.getInstance();
});

afterEach(async () => {
  await connections.resetForWipe();
  storage.resetStorage();
  fake.bridge.sockets.forEach((socket) => socket.close());
  fake.restore();
  jest.restoreAllMocks();
});

const listed = () => service.getActiveSessions().map(({ topic }) => topic);

it('lists both v1 sessions when v2 fails to start, and announces one that its dApp ends', async () => {
  mockInitialize.mockRejectedValue(new Error('No relay'));
  await expect(service.initialize()).rejects.toThrow('No relay');
  await harness.settle();
  expect(listed()).toEqual(['topic-a', 'topic-b']);
  expect(service.getActiveSessions()[1]).toMatchObject({ connectedAt: 1 });

  const announced: unknown[][] = [];
  for (const event of ['session_deleted', 'sessions_changed']) {
    service.on(event, (...args) => announced.push([event, ...args]));
  }
  const { FakeDapp }: BridgeModule = require('../v1/__tests__/fakeBridge');
  const dapp = new FakeDapp('dapp-topic-a', harness.keyOf(1));
  await dapp.open();
  const end = await dapp.prepare('wallet-topic-a', {
    id: 5,
    jsonrpc: '2.0',
    method: 'wc_sessionUpdate',
    params: [
      { approved: false, chainId: null, networkId: null, accounts: null },
    ],
  });
  end();
  await harness.settle();
  expect(announced).toEqual([
    ['session_deleted', { topic: 'topic-a' }],
    ['sessions_changed'],
  ]);
  expect(listed()).toEqual(['topic-b']);
});

it('opens no second v1 socket when the v2 start is tried again', async () => {
  mockInitialize.mockRejectedValueOnce(new Error('No relay'));
  await expect(service.initialize()).rejects.toThrow('No relay');
  await harness.settle();
  expect(fake.bridge.sockets).toHaveLength(2);
  await service.initialize();
  await service.initialize();
  await harness.settle();
  expect(fake.bridge.sockets).toHaveLength(2);
});

it('restores the v1 sessions when the sweep of old v2 records failed', async () => {
  mockSweep.mockResolvedValue('failed');
  await expect(service.initialize()).rejects.toThrow('Restart the app');
  await harness.settle();
  expect(mockInitialize).not.toHaveBeenCalled();
  expect(listed()).toEqual(['topic-a', 'topic-b']);
});

it('disconnects the v1 session on the given topic and announces it', async () => {
  await service.initialize();
  await harness.settle();
  const announced: unknown[][] = [];
  for (const event of ['session_disconnected', 'sessions_changed']) {
    service.on(event, (...args) => announced.push([event, ...args]));
  }
  await service.disconnectSession('topic-a');
  expect(announced).toEqual([
    ['sessions_changed'],
    ['session_disconnected', 'topic-a'],
  ]);
  expect(listed()).toEqual(['topic-b']);
});
