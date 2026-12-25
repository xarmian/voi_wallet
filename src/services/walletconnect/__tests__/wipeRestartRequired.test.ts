/** Fresh service modules model process restarts; storage survives them. */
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
const mockDisconnect = jest.fn(async (): Promise<void> => {});
const mockSessionDelete = jest.fn(async () => {});
let mockSessionTopics: string[] = [];
const mockCore = {
  heartbeat: { stop: mockHeartbeatStop },
  pairing: { pairings: mockStore() },
  crypto: { keychain: { keychain: new Map(), del: jest.fn() } },
  expirer: { keys: [] },
  history: { values: [] },
  relayer: {
    connected: false,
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
          session: {
            keys: mockSessionTopics,
            getAll: () => [],
            delete: mockSessionDelete,
          },
          disconnect: mockDisconnect,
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
// The native notifications module is absent here; its reset is tested in
// wipeAllLocalData.test.ts.
jest.mock('@/services/notifications', () => ({
  notificationService: { registerForWipe: () => {} },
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

const MARKER = 'voi_wc_wipe_sweep_pending';
const URI = 'wc:topic@2?relay-protocol=irn&symKey=00';
const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const load = () => {
  const module: typeof import('../index') = require('../index');
  return {
    service: module.WalletConnectService.getInstance(),
    RestartError: module.WalletConnectRestartRequiredError,
  };
};
const storage = () =>
  require('@react-native-async-storage/async-storage')
    .default as typeof import('@react-native-async-storage/async-storage').default;
beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  mockStorage.clear();
  mockInitialized = false;
  mockSessionTopics = [];
  mockCore.relayer.connected = false;
  mockDisconnect.mockReset().mockResolvedValue(undefined);
  delete (globalThis as Record<string, unknown>)._walletConnectCore_;
  mockInitialize.mockImplementation(async () => {
    (globalThis as Record<string, unknown>)._walletConnectCore_ = mockCore;
    mockInitialized = true;
  });
  mockClose.mockReset().mockResolvedValue(undefined);
  mockHeartbeatStop.mockReset();
  mockPair.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>)._walletConnectCore_;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('rejected start after Core construction is never retried after a purge', async () => {
  mockInitialize.mockImplementationOnce(async () => {
    (globalThis as Record<string, unknown>)._walletConnectCore_ = mockCore;
    throw new Error('provider failed');
  });
  const { service, RestartError } = load();
  await expect(service.initialize()).rejects.toThrow('provider failed');
  await service.purgeLocalForWipe();
  await expect(service.initialize()).rejects.toBeInstanceOf(RestartError);
  expect(mockInitialize).toHaveBeenCalledTimes(1);
  expect(mockStorage.get(MARKER)).toBe('1');
});
test('a live Core refuses pair and approve after purge', async () => {
  const { service, RestartError } = load();
  await service.initialize();
  await service.purgeLocalForWipe();
  await expect(service.pair(URI)).rejects.toBeInstanceOf(RestartError);
  await expect(service.approveSession({} as never)).rejects.toBeInstanceOf(
    RestartError
  );
  expect(mockPair).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});
test('a pair settling after purge closes the relay it reopened, is refused, and leaves a marker', async () => {
  const { service, RestartError } = load();
  await service.initialize();
  const order: string[] = [];
  mockClose.mockImplementation(async () => {
    order.push('close');
  });
  let finish!: () => void;
  mockPair.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          // The SDK's subscribe reconnects the relay and persists the pairing.
          order.push('reopen');
          mockStorage.set('wc@2:core:late-pair', 'secret');
          resolve();
        };
      })
  );
  const pairing = service.pair(URI);
  await flush();
  await service.purgeLocalForWipe();
  finish();
  await expect(pairing).rejects.toBeInstanceOf(RestartError);
  expect(order).toEqual(['close', 'reopen', 'close']);
  expect(mockStorage.get(MARKER)).toBe('1');
  await expect(service.pair(URI)).rejects.toBeInstanceOf(RestartError);
  expect(mockPair).toHaveBeenCalledTimes(1);
});
test('no Core at purge time leaves initialize and pair usable', async () => {
  const { service } = load();
  await service.purgeLocalForWipe();
  expect(mockStorage.has(MARKER)).toBe(false);
  expect(storage().setItem).not.toHaveBeenCalled();
  await service.initialize();
  await service.pair(URI);
  expect(mockInitialize).toHaveBeenCalledTimes(1);
  expect(mockPair).toHaveBeenCalledTimes(1);
});
test('Core built during a waited start is marked and tainted', async () => {
  let finish!: () => void;
  mockInitialize.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          (globalThis as Record<string, unknown>)._walletConnectCore_ =
            mockCore;
          mockInitialized = true;
          resolve();
        };
      })
  );
  const { service, RestartError } = load();
  const starting = service.initialize();
  await flush();
  const purging = service.purgeLocalForWipe();
  finish();
  await starting;
  await purging;
  expect(mockStorage.get(MARKER)).toBe('1');
  await expect(service.pair(URI)).rejects.toBeInstanceOf(RestartError);
  expect(mockClose).toHaveBeenCalledTimes(1);
});
test('a Core already global mid-start is closed at the purge and again after the start settles', async () => {
  // The SDK's Core constructor puts the Core on globalThis before its relayer
  // init connects, so a wipe during a start sees the Core before the start
  // settles, and the start's connect reopens what the first close shut.
  const order: string[] = [];
  mockClose.mockImplementation(async () => {
    order.push('close');
  });
  let finish!: () => void;
  mockInitialize.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        (globalThis as Record<string, unknown>)._walletConnectCore_ = mockCore;
        finish = () => {
          order.push('reopen');
          mockInitialized = true;
          resolve();
        };
      })
  );
  const { service, RestartError } = load();
  const starting = service.initialize();
  await flush();
  expect(mockInitialize).toHaveBeenCalledTimes(1);
  const purging = service.purgeLocalForWipe();
  expect(order).toEqual(['close']);
  expect(mockHeartbeatStop).toHaveBeenCalledTimes(1);
  finish();
  await starting;
  await purging;
  expect(order).toEqual(['close', 'reopen', 'close']);
  // The settled start may have restarted the heartbeat: stopped again.
  expect(mockHeartbeatStop).toHaveBeenCalledTimes(2);
  expect(mockStorage.get(MARKER)).toBe('1');
  await expect(service.pair(URI)).rejects.toBeInstanceOf(RestartError);
});
test('the purge stops the heartbeat that drives publisher retries, and a throwing stop still closes the relay', async () => {
  const { service } = load();
  await service.initialize();
  await service.purgeLocalForWipe();
  expect(mockHeartbeatStop).toHaveBeenCalledTimes(1);
  expect(mockClose).toHaveBeenCalledTimes(1);

  jest.resetModules();
  mockClose.mockClear();
  mockHeartbeatStop.mockImplementationOnce(() => {
    throw new Error('heartbeat');
  });
  const again = load().service;
  await expect(again.purgeLocalForWipe()).resolves.toBeUndefined();
  expect(mockHeartbeatStop).toHaveBeenCalledTimes(2);
  expect(mockClose).toHaveBeenCalledTimes(1);
});
test('marker write failure rejects purge and still refuses later pairing', async () => {
  (globalThis as Record<string, unknown>)._walletConnectCore_ = mockCore;
  const { service, RestartError } = load();
  jest
    .spyOn(storage(), 'setItem')
    .mockRejectedValueOnce(new Error('marker failed'));
  await expect(service.purgeLocalForWipe()).rejects.toThrow('marker failed');
  await expect(service.pair(URI)).rejects.toBeInstanceOf(RestartError);
});
test.each(['resolve', 'reject', 'hang', 'throw', 'non-function'] as const)(
  'uninitialized global Core transport close: %s never blocks reset',
  async (mode) => {
    jest.useFakeTimers();
    if (mode === 'reject')
      mockClose.mockRejectedValueOnce(new Error('offline'));
    if (mode === 'hang')
      mockClose.mockImplementationOnce(() => new Promise(() => {}));
    if (mode === 'throw')
      mockClose.mockImplementationOnce(() => {
        throw new Error('offline');
      });
    (globalThis as Record<string, unknown>)._walletConnectCore_ = {
      relayer: { transportClose: mode === 'non-function' ? true : mockClose },
    };
    const { service } = load();
    await expect(service.purgeLocalForWipe()).resolves.toBeUndefined();
    expect(mockClose).toHaveBeenCalledTimes(mode === 'non-function' ? 0 : 1);
    expect(mockStorage.get(MARKER)).toBe('1');
    await jest.advanceTimersByTimeAsync(5001);
    expect(jest.getTimerCount()).toBe(0);
  }
);
test('events from a Core that lived through a wipe never reach the app', async () => {
  const { service } = load();
  await service.initialize();
  const handlers = new Map<string, (event: unknown) => void>(
    mockOn.mock.calls.map(([name, handler]) => [name, handler])
  );
  expect([...handlers.keys()].sort()).toEqual([
    'session_delete',
    'session_expire',
    'session_proposal',
    'session_request',
    'session_update',
  ]);
  const proposal = {
    id: 1,
    params: {
      pairingTopic: 'p',
      proposer: { publicKey: 'k', metadata: {} },
      requiredNamespaces: {},
    },
  };
  const seen = jest.fn();
  service.on('session_proposal', seen);
  handlers.get('session_proposal')!(proposal);
  expect(seen).toHaveBeenCalledTimes(1);

  await service.purgeLocalForWipe();
  const emit = jest.spyOn(service, 'emit');
  for (const handler of handlers.values()) handler(proposal);
  expect(seen).toHaveBeenCalledTimes(1);
  expect(emit).not.toHaveBeenCalled();
  expect(mockClose).toHaveBeenCalledTimes(1);
});
const ACCOUNT = { id: 'a1', address: 'ADDR' } as never;
const approvable = () =>
  ({
    id: 7,
    pairingTopic: 'p',
    proposer: { publicKey: 'k', metadata: { name: 'd' } },
    requiredNamespaces: {
      algorand: {
        chains: [VOI_CHAIN_DATA.chainId],
        methods: [],
        events: [],
      },
    },
  }) as never;
const eligible = () => [
  {
    account: ACCOUNT,
    eligibleChains: [VOI_CHAIN_DATA.chainId],
    errorChains: [],
  },
];
test('a wipe during the eligibility read stops the approval before the SDK call', async () => {
  const { service, RestartError } = load();
  await service.initialize();
  let finish!: () => void;
  mockEligibility.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(eligible());
      })
  );
  const approving = service.approveSession(approvable(), [ACCOUNT]);
  await flush();
  expect(mockEligibility).toHaveBeenCalledTimes(1);
  await service.purgeLocalForWipe();
  finish();
  await expect(approving).rejects.toBeInstanceOf(RestartError);
  expect(mockApprove).not.toHaveBeenCalled();
});
test('an approval settling after the wipe is not cached or reported, and closes the relay again', async () => {
  const { service, RestartError } = load();
  await service.initialize();
  mockEligibility.mockResolvedValueOnce(eligible());
  const order: string[] = [];
  mockClose.mockImplementation(async () => {
    order.push('close');
  });
  let finish!: () => void;
  mockApprove.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => {
          order.push('reopen');
          resolve({ topic: 't' });
        };
      })
  );
  const approved = jest.fn();
  service.on('session_approved', approved);
  const approving = service.approveSession(approvable(), [ACCOUNT]);
  await flush();
  expect(mockApprove).toHaveBeenCalledTimes(1);
  await service.purgeLocalForWipe();
  finish();
  await expect(approving).rejects.toBeInstanceOf(RestartError);
  expect(order).toEqual(['close', 'reopen', 'close']);
  expect(approved).not.toHaveBeenCalled();
  expect(service.getActiveSessions()).toEqual([]);
});
test('after a purge no answer leaves the old Core', async () => {
  const { service, RestartError } = load();
  await service.initialize();
  await service.purgeLocalForWipe();
  await expect(service.respondToRequest('t', 1, 'sig')).rejects.toBeInstanceOf(
    RestartError
  );
  await expect(
    service.rejectRequest('t', 1, { code: 5000, message: 'no' })
  ).rejects.toBeInstanceOf(RestartError);
  await expect(service.rejectSession(approvable())).rejects.toBeInstanceOf(
    RestartError
  );
  await expect(
    service.rejectProposal(7, { code: 5000, message: 'no' })
  ).rejects.toBeInstanceOf(RestartError);
  await expect(service.disconnectSession('t')).rejects.toBeInstanceOf(
    RestartError
  );
  expect(mockRespond).not.toHaveBeenCalled();
  expect(mockReject).not.toHaveBeenCalled();
});
test('launch sweeps SDK keys and marker before constructing Core', async () => {
  mockStorage.set(MARKER, '1');
  mockStorage.set('wc@2:core:keychain', 'secret');
  mockInitialize.mockImplementationOnce(async () => {
    expect([...mockStorage.keys()]).toEqual([]);
  });
  await load().service.initialize();
  expect(mockInitialize).toHaveBeenCalledTimes(1);
});
test('failed launch sweep constructs no Core', async () => {
  mockStorage.set(MARKER, '1');
  mockStorage.set('wc@2:core:keychain', 'secret');
  jest
    .spyOn(storage(), 'multiRemove')
    .mockRejectedValueOnce(new Error('storage'));
  const { service, RestartError } = load();
  await expect(service.initialize()).rejects.toBeInstanceOf(RestartError);
  expect(mockInitialize).not.toHaveBeenCalled();
  expect(mockStorage.get(MARKER)).toBe('1');
});
test('kill before OK: real wipe preserves the marker, no reload; cold launch sweeps before Core', async () => {
  const { service } = load();
  await service.initialize();
  mockStorage.set('wc@2:core:keychain', 'secret');
  const { wipeAllLocalData } =
    require('@/services/wipe') as typeof import('@/services/wipe');
  const { reloadAppAsync } = require('expo');
  await wipeAllLocalData();
  expect(mockStorage.get(MARKER)).toBe('1');
  expect(mockStorage.has('wc@2:core:keychain')).toBe(false);
  expect(reloadAppAsync).not.toHaveBeenCalled();
  // A late write from the old Core, followed by the OS killing the process.
  mockStorage.set('wc@2:core:0.1//event-client', 'telemetry');
  mockStorage.set('WALLETCONNECT_LINK_MODE_APPS', 'apps');
  jest.resetModules();
  delete (globalThis as Record<string, unknown>)._walletConnectCore_;
  mockInitialized = false;
  mockInitialize.mockImplementationOnce(async () => {
    expect([...mockStorage.keys()]).toEqual([]);
  });
  await load().service.initialize();
  expect(mockInitialize).toHaveBeenCalledTimes(2);
  expect(reloadAppAsync).not.toHaveBeenCalled();
});

test('a dApp notice that never settles delays the real wipe 2 seconds at most, with the marker written first', async () => {
  jest.useFakeTimers();
  const { service } = load();
  await service.initialize();
  mockCore.relayer.connected = true;
  mockSessionTopics = ['t'];
  mockDisconnect.mockImplementation(() => new Promise<void>(() => {}));
  const { wipeAllLocalData } =
    require('@/services/wipe') as typeof import('@/services/wipe');
  let outcome: unknown = 'pending';
  wipeAllLocalData().then(
    () => (outcome = 'complete'),
    (error: unknown) => (outcome = error)
  );
  await jest.advanceTimersByTimeAsync(1999);
  expect(mockDisconnect).toHaveBeenCalledTimes(1);
  expect(mockStorage.get(MARKER)).toBe('1');
  expect(mockSessionDelete).not.toHaveBeenCalled();
  expect(outcome).toBe('pending');
  await jest.advanceTimersByTimeAsync(1);
  expect(outcome).toBe('complete');
  expect(mockSessionDelete).toHaveBeenCalledTimes(1);
  expect(mockStorage.get(MARKER)).toBe('1');
});
test('a marker write that fails while dApps are told is reported only once the purge has run', async () => {
  jest.useFakeTimers();
  const { service } = load();
  await service.initialize();
  mockCore.relayer.connected = true;
  mockSessionTopics = ['t'];
  mockDisconnect.mockImplementation(() => new Promise<void>(() => {}));
  jest
    .spyOn(storage(), 'setItem')
    .mockRejectedValueOnce(new Error('marker failed'));
  let outcome: unknown = 'pending';
  service.purgeLocalForWipe().then(
    () => (outcome = 'resolved'),
    (error: Error) => (outcome = error.message)
  );
  await jest.advanceTimersByTimeAsync(1999);
  expect(outcome).toBe('pending');
  await jest.advanceTimersByTimeAsync(1);
  expect(mockSessionDelete).toHaveBeenCalledTimes(1);
  expect(outcome).toBe('marker failed');
});
