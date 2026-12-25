// A v1 dApp that ends its session is announced by the service the way a v2 one
// is: `session_deleted` closes what that dApp has open, `sessions_changed`
// updates the list. Core, storage and the v1 connections are stubbed.

import { EventEmitter } from 'events';

const mockV1 = Object.assign(new EventEmitter(), {
  start: jest.fn(),
});
jest.mock('@/services/walletconnect/v1', () => ({
  get WalletConnectV1Connections() {
    return { getInstance: () => mockV1 };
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

const endSession = () => {
  mockV1.emit('session_ended', { topic: 'topic-a' });
  mockV1.emit('changed');
};
const ANNOUNCED = [
  ['session_deleted', { topic: 'topic-a' }],
  ['sessions_changed'],
];

beforeEach(() => {
  mockV1.removeAllListeners();
  mockInitialize.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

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

it('starts the v1 connections before v2, whatever becomes of that', async () => {
  const { service } = launch();
  mockV1.start.mockClear();
  mockInitialize.mockImplementation(async () => {
    expect(mockV1.start).toHaveBeenCalledTimes(1);
    throw new Error('No relay');
  });
  await expect(service.initialize()).rejects.toThrow('No relay');
  expect(mockInitialize).toHaveBeenCalledTimes(1);
});
