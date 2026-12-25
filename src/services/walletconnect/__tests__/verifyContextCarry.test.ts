/** The SDK's Verify context reaches the proposal and request the app emits. */
import { VOI_CHAIN_DATA } from './chainFixtures';

const mockStorage = new Map<string, string>();
const mockStore = () => ({
  keys: [],
  getAll: () => [],
  delete: jest.fn(async () => {}),
});
const mockPair = jest.fn(async (_args: { uri: string }) => {});
const mockApprove = jest.fn();
const mockOn = jest.fn();
const mockRespond = jest.fn(async () => {});
const mockReject = jest.fn(async () => {});
const mockEligibility = jest.fn();
const mockClose = jest.fn(async () => {});
const mockHeartbeatStop = jest.fn();
const mockCore = {
  heartbeat: { stop: mockHeartbeatStop },
  pairing: { pairings: mockStore() },
  crypto: { keychain: { keychain: new Map(), del: jest.fn() } },
  expirer: { keys: [] },
  history: { values: [] },
  relayer: {
    transportClose: mockClose,
    messages: { messages: new Map() },
    subscriber: {
      subscriptions: new Map(),
      topicMap: new Map(),
      pending: new Map(),
    },
  },
};
let mockInitialized = false;
const mockInitialize = jest.fn(async () => {
  (globalThis as Record<string, unknown>)._walletConnectCore_ = mockCore;
  mockInitialized = true;
});
jest.mock('../client', () => ({
  WalletConnectClient: {
    getInstance: () => ({
      initialize: () => mockInitialize(),
      isInitialized: () => mockInitialized,
      getCore: () => mockCore,
      getProvider: () => ({
        client: {
          session: mockStore(),
          proposal: mockStore(),
          pendingRequest: mockStore(),
          auth: {
            requests: mockStore(),
            pairingTopics: mockStore(),
            authKeys: mockStore(),
          },
          engine: {},
          on: mockOn,
          pair: mockPair,
          approve: mockApprove,
          respond: mockRespond,
          reject: mockReject,
        },
      }),
    }),
  },
}));
jest.mock('../messagesRetention', () => ({
  sweepWalletConnectMessageStore: jest.fn(async () => {}),
}));
jest.mock('@/platform/detection', () => ({
  detectPlatform: () => 'mobile',
  isMobile: () => true,
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockStorage.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStorage.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockStorage.delete(key);
    }),
    getAllKeys: jest.fn(async () => [...mockStorage.keys()]),
    multiRemove: jest.fn(async (keys: string[]) => {
      keys.forEach((key) => mockStorage.delete(key));
    }),
  },
}));
jest.mock('@walletconnect/utils', () => ({
  getSdkError: () => ({ code: 6000, message: 'disconnected' }),
  // Echo the wallet's namespaces: an approval with no accounts is refused
  // before the SDK call.
  buildApprovedNamespaces: ({
    supportedNamespaces,
  }: {
    supportedNamespaces: unknown;
  }) => supportedNamespaces,
}));
jest.mock('../utils', () => ({
  ...jest.requireActual('../utils'),
  resolveProposalEligibility: (...args: unknown[]) => mockEligibility(...args),
}));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: jest.fn(async () => []),
    clearAllWallets: jest.fn(async () => {}),
    hasWalletWithAccountsStrict: jest.fn(async () => false),
  },
}));
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({
      start: () => {},
      on: () => {},
      has: () => false,
      session: () => null,
      sessions: () => [],
    }),
  },
}));
// Real wipe orchestration, allow-list and sweeps; external storage and caches
// are deterministic. AsyncStorage and platform.storage share the same map.
jest.mock('@/platform', () => ({
  storage: require('@react-native-async-storage/async-storage').default,
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    beginWipe: jest.fn(async () => {
      mockStorage.set('voi_wipe_intent', '1');
    }),
    endWipe: jest.fn(async () => {
      mockStorage.delete('voi_wipe_intent');
    }),
    clearAll: jest.fn(async () => {}),
    deleteSecureKeyVerified: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/backup/files', () => ({
  BACKUP_FILE_EXTENSION: '.voi',
  backupDirectory: () => ({
    exists: false,
    parentDirectory: { exists: false },
  }),
  pickerCacheDirectory: () => ({ exists: false }),
  temporaryDirectory: () => ({ exists: false }),
}));
jest.mock('expo-image', () => ({
  Image: {
    clearDiskCache: async () => true,
    clearMemoryCache: async () => true,
  },
}));
jest.mock('react-native-image-colors', () => ({ cache: { clear: jest.fn() } }));
jest.mock('../../../../modules/voi-wipe-caches', () => ({
  clearHttpCache: async () => true,
  clearWebData: async () => true,
}));
jest.mock('expo', () => ({ reloadAppAsync: jest.fn(async () => {}) }));

const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const load = () => {
  const module: typeof import('../index') = require('../index');
  return { service: module.WalletConnectService.getInstance() };
};
beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  mockStorage.clear();
  mockInitialized = false;
  delete (globalThis as Record<string, unknown>)._walletConnectCore_;
  mockInitialize.mockImplementation(async () => {
    (globalThis as Record<string, unknown>)._walletConnectCore_ = mockCore;
    mockInitialized = true;
  });
  mockClose.mockReset().mockResolvedValue(undefined);
  mockHeartbeatStop.mockReset();
  mockPair.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'debug').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>)._walletConnectCore_;
  jest.restoreAllMocks();
});

const ORIGIN = 'https://verified-origin.example';
const verifyContext = {
  verified: {
    origin: ORIGIN,
    validation: 'INVALID',
    verifyUrl: 'https://verify.walletconnect.org',
    isScam: true,
  },
};
const proposalEvent = (extra: object) => ({
  id: 746,
  params: {
    id: 746,
    pairingTopic: 'pairing-746',
    expiryTimestamp: 2_000_000_000,
    proposer: {
      publicKey: 'pk',
      metadata: {
        name: 'dApp',
        description: 'A dApp',
        url: 'https://claimed.example',
        icons: [],
      },
    },
    requiredNamespaces: {
      algorand: { chains: [VOI_CHAIN_DATA.chainId], methods: [], events: [] },
    },
    optionalNamespaces: {},
  },
  ...extra,
});
const requestEvent = (extra: object) => ({
  id: 747,
  topic: 'session-topic',
  params: {
    request: { method: 'algo_signTxn', params: [] },
    chainId: VOI_CHAIN_DATA.chainId,
  },
  ...extra,
});

/** The service's handler the SDK calls for `event`. */
const sdkHandler = async (event: string) => {
  const { service } = load();
  await service.initialize();
  await flush();
  const call = mockOn.mock.calls.find(([name]) => name === event);
  if (!call) throw new Error(`no ${event} handler`);
  return { service, handler: call[1] as (payload: unknown) => void };
};
const consoleText = () =>
  (['log', 'info', 'debug', 'warn', 'error'] as const)
    .flatMap((level) =>
      jest.mocked(console[level]).mock.calls.map((args) => {
        try {
          return JSON.stringify(args);
        } catch {
          return String(args);
        }
      })
    )
    .join('\n');

test('carries the Verify context into the emitted proposal', async () => {
  const { service, handler } = await sdkHandler('session_proposal');
  const emitted = jest.fn();
  service.on('session_proposal', emitted);
  handler(proposalEvent({ verifyContext }));
  expect(emitted).toHaveBeenCalledTimes(1);
  expect(emitted.mock.calls[0][0].verify).toEqual({
    validation: 'INVALID',
    origin: ORIGIN,
    isScam: true,
  });
});

test('a proposal without a Verify context has no verify key', async () => {
  const { service, handler } = await sdkHandler('session_proposal');
  const emitted = jest.fn();
  service.on('session_proposal', emitted);
  handler(proposalEvent({}));
  expect(emitted).toHaveBeenCalledTimes(1);
  expect('verify' in emitted.mock.calls[0][0]).toBe(false);
});

test('a malformed Verify context neither throws nor reaches the proposal', async () => {
  const { service, handler } = await sdkHandler('session_proposal');
  const emitted = jest.fn();
  service.on('session_proposal', emitted);
  expect(() =>
    handler(proposalEvent({ verifyContext: { verified: { validation: 7 } } }))
  ).not.toThrow();
  expect(emitted).toHaveBeenCalledTimes(1);
  expect('verify' in emitted.mock.calls[0][0]).toBe(false);
});

test('carries the Verify context into the emitted session request', async () => {
  const { service, handler } = await sdkHandler('session_request');
  const emitted = jest.fn();
  service.on('session_request', emitted);
  handler(requestEvent({ verifyContext }));
  expect(emitted).toHaveBeenCalledTimes(1);
  expect(emitted.mock.calls[0][0].verify).toEqual({
    validation: 'INVALID',
    origin: ORIGIN,
    isScam: true,
  });
});

test('logs nothing containing the verified origin', async () => {
  const { service, handler } = await sdkHandler('session_proposal');
  service.on('session_proposal', () => {});
  service.on('session_request', () => {});
  handler(proposalEvent({ verifyContext }));
  const request = mockOn.mock.calls.find(
    ([name]) => name === 'session_request'
  )![1] as (payload: unknown) => void;
  request(requestEvent({ verifyContext }));
  await flush();
  expect(consoleText()).not.toContain('verified-origin');
});

test('a request reads its own Verify result, never the proposal', async () => {
  const { service, handler: propose } = await sdkHandler('session_proposal');
  const request = mockOn.mock.calls.find(
    ([name]) => name === 'session_request'
  )![1] as (payload: unknown) => void;
  service.on('session_proposal', () => {});
  const emitted = jest.fn();
  service.on('session_request', emitted);
  propose(
    proposalEvent({
      verifyContext: {
        verified: { origin: ORIGIN, validation: 'VALID', isScam: false },
      },
    })
  );
  request(
    requestEvent({
      verifyContext: {
        verified: {
          origin: 'https://other.example',
          validation: 'INVALID',
          isScam: false,
        },
      },
    })
  );
  expect(emitted).toHaveBeenCalledTimes(1);
  expect(emitted.mock.calls[0][0].verify).toEqual({
    validation: 'INVALID',
    origin: 'https://other.example',
    isScam: false,
  });
});

test('a request without a Verify context has no verify key', async () => {
  const { service, handler: propose } = await sdkHandler('session_proposal');
  const request = mockOn.mock.calls.find(
    ([name]) => name === 'session_request'
  )![1] as (payload: unknown) => void;
  service.on('session_proposal', () => {});
  const emitted = jest.fn();
  service.on('session_request', emitted);
  propose(proposalEvent({ verifyContext }));
  request(requestEvent({}));
  expect(emitted).toHaveBeenCalledTimes(1);
  expect('verify' in emitted.mock.calls[0][0]).toBe(false);
});
