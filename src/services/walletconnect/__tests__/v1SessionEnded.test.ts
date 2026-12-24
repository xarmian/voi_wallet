// A v1 dApp that ends its session is announced by the service the way a v2 one
// is: `session_deleted` closes what that dApp has open, `sessions_changed`
// updates the list. Core, storage and the v1 client are stubbed.

import { EventEmitter } from 'events';

const mockV1Client = Object.assign(new EventEmitter(), {
  getSessionData: () => null,
  resetForWipe: () => {},
});
jest.mock('@/services/walletconnect/v1', () => ({
  get WalletConnectV1Client() {
    return { getInstance: () => mockV1Client };
  },
}));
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
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../messagesRetention', () => ({
  sweepWalletConnectMessageStore: async () => ({}),
}));
jest.mock('../wipeResidue', () => ({
  sweepWipeResidue: async () => 'none',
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

const CORE = '_walletConnectCore_';
const target = globalThis as Record<string, unknown>;

/** The service of a new app launch, and what it announces. */
const launch = () => {
  let service!: import('../index').WalletConnectService;
  jest.isolateModules(() => {
    const module: typeof import('../index') = require('../index');
    service = module.WalletConnectService.getInstance();
  });
  const announced: unknown[][] = [];
  for (const event of ['session_deleted', 'sessions_changed']) {
    service.on(event, (...args) => announced.push([event, ...args]));
  }
  return { service, announced };
};

const endSession = () =>
  mockV1Client.emit('session_ended', { topic: 'topic-a' });
const ANNOUNCED = [
  ['session_deleted', { topic: 'topic-a' }],
  ['sessions_changed'],
];

beforeEach(() => {
  mockV1Client.removeAllListeners();
  mockInitialize.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  delete target[CORE];
  jest.restoreAllMocks();
});

it('announces it once, with no v1 session restored', async () => {
  const { service, announced } = launch();
  await service.initialize();
  await service.initialize();
  endSession();
  expect(announced).toEqual(ANNOUNCED);
});

it('announces it when v2 failed to start, and once after a retry', async () => {
  const { service, announced } = launch();
  mockInitialize.mockRejectedValueOnce(new Error('No relay'));
  await expect(service.initialize()).rejects.toThrow('No relay');
  endSession();
  expect(announced).toEqual(ANNOUNCED);
  await service.initialize();
  endSession();
  expect(announced).toEqual([...ANNOUNCED, ...ANNOUNCED]);
});

it('announces nothing after a wipe that needs a restart', async () => {
  const { service, announced } = launch();
  target[CORE] = {};
  await service.purgeLocalForWipe();
  announced.length = 0;
  endSession();
  expect(announced).toEqual([]);
});
