/**
 * Where custom networks are kept: the list in general storage with no token
 * text, the node tokens in one secure record keyed by network id. A bad or
 * newer record never crashes launch, an unreadable token record never hides
 * the list, and a wipe leaves nothing behind.
 */
jest.mock(
  '@/platform',
  () => require('@/__tests__/fixtures/memoryPlatform').memoryPlatform
);
// The real network store, loaded by the tests that switch, saves the
// selected network here.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockCheck = jest.fn();
jest.mock('../nodeIdentity', () => ({
  ...jest.requireActual('../nodeIdentity'),
  checkNodeIdentity: (...args: unknown[]) => mockCheck(...args),
}));
let mockCurrentNetwork = 'voi-mainnet';
/** The real switch queue, for a test that runs a switch after a save. */
let mockSwitchQueue: (<T>(fn: () => Promise<T>) => Promise<T>) | null = null;
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({ currentNetwork: mockCurrentNetwork }),
  },
  withSwitchTurn: <T>(fn: () => Promise<T>) =>
    mockSwitchQueue ? mockSwitchQueue(fn) : fn(),
}));
jest.mock('../switchByPerson', () => ({ switchNetworkByPerson: jest.fn() }));

import { Buffer } from 'buffer';
import {
  memoryPlatform,
  memoryStores,
} from '@/__tests__/fixtures/memoryPlatform';
import {
  customEntry,
  FIXTURE_ALGOD_URL,
  FIXTURE_GENESIS_HASH,
  FIXTURE_GENESIS_ID,
  FIXTURE_INDEXER_URL,
} from '@/__tests__/fixtures/customNetwork';
import {
  __lateTokenWriteForTests,
  __resetCustomNetworksForTests,
  CUSTOM_NETWORKS_STORAGE_KEY,
  CUSTOM_NETWORK_TOKENS_KEY,
  CUSTOM_NETWORKS_WRITE_TIMEOUT_MS,
  customNetworkReady,
  customNetworkRefusal,
  discardIfWiped,
  ensureCustomNetworkTokens,
  getCustomNetworkLoadState,
  getStoredCustomNetworks,
  installCustomNetworks,
  isCustomNetworkStorageLocked,
  loadCustomNetworks,
  setCustomNetworkInstallTurn,
  subscribeCustomNetworkLoadState,
  type CustomNetworkInput,
  type StoredCustomNetwork,
} from '../customNetworks';
import {
  addCustomNetwork,
  deleteCustomNetwork,
  editCustomNetwork,
} from '../customNetworkActions';
import {
  getCustomNetworkTokens,
  setAllCustomNetworkTokens,
} from '../customNetworkTokens';
import { customNetworkId, findNetworkConfig } from '../config';
import { runWipeResets, wipeEpoch } from '@/services/wipe/gate';
import { NodeCheckError } from '../nodeIdentity';

const ALGOD_TOKEN = 'algod-secret-token-1234';
const INDEXER_TOKEN = 'indexer-secret-token-5678';
const ID = customNetworkId(FIXTURE_GENESIS_HASH);

const input = (over: Partial<CustomNetworkInput> = {}): CustomNetworkInput => ({
  name: 'Fixture',
  nativeToken: 'FIX',
  algodUrl: FIXTURE_ALGOD_URL,
  algodToken: ALGOD_TOKEN,
  indexerUrl: FIXTURE_INDEXER_URL,
  indexerToken: INDEXER_TOKEN,
  genesisId: FIXTURE_GENESIS_ID,
  genesisHash: FIXTURE_GENESIS_HASH,
  ...over,
});

const stored = (
  over: Partial<StoredCustomNetwork> = {}
): StoredCustomNetwork => ({
  ...customEntry(),
  algodTokenSet: false,
  indexerTokenSet: false,
  ...over,
});

const hashOf = (n: number) => Buffer.alloc(32, n).toString('base64');
const storedN = (n: number, tokens = false) =>
  stored({
    id: customNetworkId(hashOf(n)),
    name: `Net ${n}`,
    genesisHash: hashOf(n),
    algodTokenSet: tokens,
    indexerTokenSet: tokens,
  });

const secureRecord = () =>
  JSON.parse(memoryStores.secure.get(CUSTOM_NETWORK_TOKENS_KEY) ?? 'null');

beforeEach(async () => {
  memoryStores.reset();
  mockCurrentNetwork = 'voi-mainnet';
  mockCheck.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  // Start from an empty, unlocked, readable store.
  __resetCustomNetworksForTests();
  await loadCustomNetworks();
  installCustomNetworks([], {});
});
afterEach(() => jest.restoreAllMocks());

const saveList = (networks: unknown[], v = 1) =>
  memoryStores.plain.set(
    CUSTOM_NETWORKS_STORAGE_KEY,
    JSON.stringify({ v, networks })
  );

/** The next read of the saved list reads now and answers when released. */
function pauseNextListRead(): () => void {
  const getItem = memoryPlatform.storage.getItem;
  const read = getItem.getMockImplementation()!;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  getItem.mockImplementationOnce(async (key: string) => {
    const value = await read(key);
    await released;
    return value;
  });
  return release;
}

describe('saving', () => {
  it('keeps no token text in general storage', async () => {
    await addCustomNetwork(input());
    const saved = memoryStores.plain.get(CUSTOM_NETWORKS_STORAGE_KEY)!;
    expect(saved).not.toContain(ALGOD_TOKEN);
    expect(saved).not.toContain(INDEXER_TOKEN);
    expect(JSON.parse(saved)).toEqual({
      v: 1,
      networks: [stored({ algodTokenSet: true, indexerTokenSet: true })],
    });
  });

  it('keeps the tokens in one secure record keyed by id, pruning ids no longer listed', async () => {
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ 'custom-dead00000000dead': { algod: 'x', indexer: '' } })
    );
    await addCustomNetwork(input());
    expect(secureRecord()).toEqual({
      [ID]: { algod: ALGOD_TOKEN, indexer: INDEXER_TOKEN },
    });
    expect(getCustomNetworkTokens(ID)).toEqual({
      algod: ALGOD_TOKEN,
      indexer: INDEXER_TOKEN,
    });
  });

  it('writes no secure record for a network without tokens, and deletes the record when the last token goes', async () => {
    await addCustomNetwork(input({ algodToken: '', indexerToken: '' }));
    expect(memoryStores.secure.has(CUSTOM_NETWORK_TOKENS_KEY)).toBe(false);

    await addCustomNetwork(
      input({ name: 'Second', genesisHash: hashOf(9), genesisId: 'second-v1' })
    );
    expect(Object.keys(secureRecord())).toEqual([customNetworkId(hashOf(9))]);
    await deleteCustomNetwork(customNetworkId(hashOf(9)));
    expect(memoryStores.secure.has(CUSTOM_NETWORK_TOKENS_KEY)).toBe(false);
    expect(getStoredCustomNetworks().map((n) => n.id)).toEqual([ID]);
  });

  it('refuses tokens too long to store in one secure record', async () => {
    const long = '\\'.repeat(128);
    const four = [1, 2, 3, 4].map((n) => storedN(n, true));
    memoryStores.plain.set(
      CUSTOM_NETWORKS_STORAGE_KEY,
      JSON.stringify({ v: 1, networks: four })
    );
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify(
        Object.fromEntries(
          four.map((n) => [n.id, { algod: long, indexer: long }])
        )
      )
    );
    await loadCustomNetworks();
    expect(getStoredCustomNetworks()).toHaveLength(4);
    const before = memoryStores.secure.get(CUSTOM_NETWORK_TOKENS_KEY);

    await expect(
      addCustomNetwork(input({ algodToken: long, indexerToken: long }))
    ).rejects.toThrow('These tokens are too long to store.');
    expect(memoryStores.secure.get(CUSTOM_NETWORK_TOKENS_KEY)).toBe(before);
    expect(getStoredCustomNetworks()).toHaveLength(4);
  });

  it('refuses a token with a space before checking or writing anything', async () => {
    await expect(
      addCustomNetwork(input({ algodToken: 'has space' }))
    ).rejects.toThrow();
    expect(mockCheck).not.toHaveBeenCalled();
    expect(memoryStores.events).toEqual([]);
  });

  it('writes nothing when a wipe ran during the save', async () => {
    mockCheck.mockImplementation(async () => {
      runWipeResets();
    });
    await addCustomNetwork(input()).catch(() => undefined);
    expect(memoryStores.events).toEqual([]);
    expect(findNetworkConfig(ID)).toBeUndefined();
  });
});

describe('loading', () => {
  it('loads none from corrupt JSON, without throwing', async () => {
    memoryStores.plain.set(CUSTOM_NETWORKS_STORAGE_KEY, '{not json');
    await expect(loadCustomNetworks()).resolves.toBeUndefined();
    expect(getStoredCustomNetworks()).toEqual([]);
  });

  it('skips an invalid entry and loads the rest', async () => {
    memoryStores.plain.set(
      CUSTOM_NETWORKS_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        networks: [
          storedN(1),
          { ...storedN(2), algodUrl: 'http://plain.example' },
          storedN(3),
        ],
      })
    );
    await loadCustomNetworks();
    expect(getStoredCustomNetworks().map((n) => n.name)).toEqual([
      'Net 1',
      'Net 3',
    ]);
    expect(findNetworkConfig(storedN(3).id)?.kind).toBe('custom');
  });

  it('loads none from a newer version, and a save then refuses', async () => {
    memoryStores.plain.set(
      CUSTOM_NETWORKS_STORAGE_KEY,
      JSON.stringify({ v: 2, networks: [storedN(1)] })
    );
    await loadCustomNetworks();
    expect(getStoredCustomNetworks()).toEqual([]);
    await expect(addCustomNetwork(input())).rejects.toThrow(
      'Saved by a newer version of the app.'
    );
    expect(memoryStores.events).toEqual([]);
  });

  it('still loads the list when the token record is unreadable; a network needing a token is not ready', async () => {
    memoryStores.plain.set(
      CUSTOM_NETWORKS_STORAGE_KEY,
      JSON.stringify({ v: 1, networks: [storedN(1, true), storedN(2)] })
    );
    memoryStores.secureReadError = new Error('keystore desync');
    await loadCustomNetworks();
    expect(getStoredCustomNetworks()).toHaveLength(2);
    expect(customNetworkReady(storedN(1).id)).toBe(false);
    expect(customNetworkReady(storedN(2).id)).toBe(true);
    // A built-in is always ready.
    expect(customNetworkReady('voi-mainnet')).toBe(true);
  });

  it.each([
    ['unreadable JSON', '{not json', 'failed'],
    ['a malformed record', '{"v":1}', 'failed'],
    ['a missing key', null, 'loaded'],
    ['an empty list', '{"v":1,"networks":[]}', 'loaded'],
  ])('%s loads as %s', async (_what, raw, state) => {
    if (raw !== null) memoryStores.plain.set(CUSTOM_NETWORKS_STORAGE_KEY, raw);
    __resetCustomNetworksForTests();
    await loadCustomNetworks();
    expect(getCustomNetworkLoadState()).toBe(state);
  });

  it('a newer saved list still refuses a save when its load finishes late', async () => {
    saveList([storedN(1)], 2);
    __resetCustomNetworksForTests();
    const release = pauseNextListRead();
    const load = loadCustomNetworks();
    const adding = addCustomNetwork(input());
    release();
    await load;
    await expect(adding).rejects.toThrow(
      'Saved by a newer version of the app.'
    );
    expect(memoryStores.events).toEqual([]);
  });

  it('a load whose read began before a save installs nothing over it', async () => {
    saveList([storedN(1)]);
    await loadCustomNetworks();
    const release = pauseNextListRead();
    const reload = loadCustomNetworks();
    await addCustomNetwork(input());
    release();
    await reload;
    expect(getStoredCustomNetworks().map((n) => n.id)).toEqual([
      storedN(1).id,
      ID,
    ]);
    expect(findNetworkConfig(ID)).toBeDefined();
  });

  it('installs the saved tokens', async () => {
    memoryStores.plain.set(
      CUSTOM_NETWORKS_STORAGE_KEY,
      JSON.stringify({ v: 1, networks: [storedN(1, true)] })
    );
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [storedN(1).id]: { algod: 'a1', indexer: 'i1' } })
    );
    await loadCustomNetworks();
    expect(getCustomNetworkTokens(storedN(1).id)).toEqual({
      algod: 'a1',
      indexer: 'i1',
    });
    expect(customNetworkReady(storedN(1).id)).toBe(true);
  });
});

describe('a saved list from a newer version', () => {
  it('refuses managing with its own text, published to load-state listeners', async () => {
    saveList([storedN(1)]);
    await loadCustomNetworks();
    expect(
      customNetworkRefusal(
        getCustomNetworkLoadState(),
        isCustomNetworkStorageLocked()
      )
    ).toBeNull();
    const listener = jest.fn();
    const unsubscribe = subscribeCustomNetworkLoadState(listener);
    saveList([storedN(1)], 2);
    await loadCustomNetworks();
    unsubscribe();
    expect(getCustomNetworkLoadState()).toBe('loaded');
    expect(listener).toHaveBeenCalled();
    expect(
      customNetworkRefusal(
        getCustomNetworkLoadState(),
        isCustomNetworkStorageLocked()
      )
    ).toBe('Saved by a newer version of the app.');
  });
});

describe('a load whose storage never answers', () => {
  const LOAD_FAILED =
    "Saved networks couldn't be loaded. Restart the app and try again.";
  const hang = () => new Promise<never>(() => {});
  afterEach(() => {
    jest.useRealTimers();
    setCustomNetworkInstallTurn((fn) => fn());
  });

  it('a list read that hangs is failed within 5 seconds, and add rejects instead of hanging', async () => {
    jest.useFakeTimers();
    saveList([storedN(1)]);
    __resetCustomNetworksForTests();
    memoryPlatform.storage.getItem.mockImplementationOnce(hang);
    const adding = addCustomNetwork(input()).catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(getCustomNetworkLoadState()).toBe('failed');
    const settled = await Promise.race([adding, Promise.resolve('pending')]);
    expect(settled).toBeInstanceOf(Error);
    expect((settled as Error).message).toBe(LOAD_FAILED);
    expect(memoryStores.events).toEqual([]);
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it('a token read that hangs still loads the list, its tokens unreadable', async () => {
    jest.useFakeTimers();
    saveList([storedN(1, true), storedN(2)]);
    __resetCustomNetworksForTests();
    memoryPlatform.secureStorage.getItem.mockImplementationOnce(hang);
    const load = loadCustomNetworks();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(getCustomNetworkLoadState()).toBe('loaded');
    expect(getStoredCustomNetworks()).toHaveLength(2);
    expect(customNetworkReady(storedN(1).id)).toBe(false);
    expect(customNetworkReady(storedN(2).id)).toBe(true);
    await load;
  });

  it('add waits at most 6 seconds for a load that never settles, then refuses', async () => {
    jest.useFakeTimers();
    __resetCustomNetworksForTests();
    setCustomNetworkInstallTurn(hang);
    const adding = addCustomNetwork(input()).catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(6_000);
    const settled = await Promise.race([adding, Promise.resolve('pending')]);
    expect(settled).toBeInstanceOf(Error);
    expect((settled as Error).message).toBe(LOAD_FAILED);
    expect(memoryStores.events).toEqual([]);
  });
});

describe('a saved list that could not be loaded', () => {
  const LOAD_FAILED =
    "Saved networks couldn't be loaded. Restart the app and try again.";
  beforeEach(async () => {
    saveList([storedN(1, true)]);
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [storedN(1).id]: { algod: 'a1', indexer: 'i1' } })
    );
    memoryPlatform.storage.getItem.mockRejectedValueOnce(new Error('sqlite'));
    __resetCustomNetworksForTests();
    await loadCustomNetworks();
  });

  it('is failed, and add, edit and delete refuse with nothing written', async () => {
    expect(getCustomNetworkLoadState()).toBe('failed');
    const id = storedN(1).id;
    await expect(addCustomNetwork(input())).rejects.toThrow(LOAD_FAILED);
    await expect(
      editCustomNetwork(id, input({ name: 'Renamed' }))
    ).rejects.toThrow(LOAD_FAILED);
    await expect(deleteCustomNetwork(id)).rejects.toThrow(LOAD_FAILED);
    expect(memoryStores.events).toEqual([]);
    expect(mockCheck).not.toHaveBeenCalled();
  });
});

it('after a wipe reset nothing saved is held, and a save refuses until a restart', async () => {
  await addCustomNetwork(input());
  runWipeResets();
  expect(getStoredCustomNetworks()).toEqual([]);
  expect(getCustomNetworkLoadState()).toBe('wiped');
  memoryStores.events.length = 0;
  await expect(
    addCustomNetwork(
      input({ name: 'Second', genesisHash: hashOf(9), genesisId: 'second-v1' })
    )
  ).rejects.toThrow('Restart the app to manage custom networks.');
  expect(memoryStores.events).toEqual([]);
});

it('the wipe reset clears the tokens held in memory', () => {
  setAllCustomNetworkTokens({ [ID]: { algod: 'a', indexer: 'i' } });
  runWipeResets();
  expect(getCustomNetworkTokens(ID)).toEqual({ algod: '', indexer: '' });
});

describe('a token record read that hangs after launch', () => {
  const hang = () => new Promise<never>(() => {});
  afterEach(() => {
    jest.useRealTimers();
  });

  /** Launch with net 1 needing a token whose read failed. */
  const loadWithTokensUnreadable = async () => {
    saveList([storedN(1, true)]);
    __resetCustomNetworksForTests();
    memoryPlatform.secureStorage.getItem.mockRejectedValueOnce(
      new Error('keychain busy')
    );
    await loadCustomNetworks();
    expect(customNetworkReady(storedN(1).id)).toBe(false);
  };

  it('the re-read before a switch rejects within 5 seconds as tokens-unreadable', async () => {
    await loadWithTokensUnreadable();
    jest.useFakeTimers();
    memoryPlatform.secureStorage.getItem.mockImplementationOnce(hang);
    const reading = ensureCustomNetworkTokens(storedN(1).id).catch(
      (error: unknown) => error
    );
    await jest.advanceTimersByTimeAsync(5_000);
    const settled = await Promise.race([reading, Promise.resolve('pending')]);
    expect(settled).toBeInstanceOf(NodeCheckError);
    expect((settled as NodeCheckError).reason).toBe('tokens-unreadable');
  });

  it('add rejects instead of hanging when its token record read hangs', async () => {
    await loadWithTokensUnreadable();
    jest.useFakeTimers();
    memoryPlatform.secureStorage.getItem.mockImplementationOnce(hang);
    const adding = addCustomNetwork(input()).catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(5_000);
    const settled = await Promise.race([adding, Promise.resolve('pending')]);
    expect(settled).toBeInstanceOf(Error);
    expect((settled as Error).message).toBe(
      "Couldn't read saved node tokens. Try again."
    );
    expect(getStoredCustomNetworks()).toHaveLength(1);
  });

  it('a re-read that answers after a wipe puts no token back in memory', async () => {
    await loadWithTokensUnreadable();
    let answer!: (raw: string | null) => void;
    memoryPlatform.secureStorage.getItem.mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          answer = resolve;
        })
    );
    const reading = ensureCustomNetworkTokens(storedN(1).id);
    runWipeResets();
    answer(
      JSON.stringify({ [storedN(1).id]: { algod: 'pre-wipe', indexer: '' } })
    );
    await reading.catch(() => undefined);
    expect(getCustomNetworkTokens(storedN(1).id)).toEqual({
      algod: '',
      indexer: '',
    });
  });
});

describe('a token record write that times out', () => {
  const SAVE_FAILED = "Couldn't save node tokens. Try again.";
  const STILL_SAVING =
    'Node tokens are still being saved. Try again in a moment.';
  const hang = () => new Promise<never>(() => {});
  const recordNow = () => memoryStores.secure.get(CUSTOM_NETWORK_TOKENS_KEY);
  /**
   * The next secure setItem answers only when landed (writing then) or
   * failed (writing nothing).
   */
  const lateSet = () => {
    const late = {
      land: () => {},
      fail: (_error: Error) => {},
    };
    memoryPlatform.secureStorage.setItem.mockImplementationOnce(
      (key: string, value: string) =>
        new Promise<void>((resolve, reject) => {
          late.land = () => {
            memoryStores.secure.set(key, value);
            resolve();
          };
          late.fail = reject;
        })
    );
    return late;
  };
  /** The next secure deleteItem answers only when landed (deleting then). */
  const lateDelete = () => {
    const late = { land: () => {} };
    memoryPlatform.secureStorage.deleteItem.mockImplementationOnce(
      (key: string) =>
        new Promise<void>((resolve) => {
          late.land = () => {
            memoryStores.secure.delete(key);
            resolve();
          };
        })
    );
    return late;
  };
  /** Run `save` past the write bound; returns what it settled with. */
  const timedOut = async (save: Promise<unknown>) => {
    const caught = save.then(
      () => 'resolved',
      (error: Error) => error
    );
    await jest.advanceTimersByTimeAsync(CUSTOM_NETWORKS_WRITE_TIMEOUT_MS);
    return Promise.race([caught, Promise.resolve('pending')]);
  };
  const listNow = () => memoryStores.plain.get(CUSTOM_NETWORKS_STORAGE_KEY);
  type RealNetworkStore =
    (typeof import('@/store/networkStore'))['useNetworkStore'];
  /** The real store and its state before a test changed it. */
  let realStoreBefore: {
    store: RealNetworkStore;
    state: ReturnType<RealNetworkStore['getState']>;
  } | null = null;
  /** Run saves on the real switch queue; returns the real network store. */
  const onRealSwitchQueue = () => {
    const real = jest.requireActual<typeof import('@/store/networkStore')>(
      '@/store/networkStore'
    );
    realStoreBefore ??= {
      store: real.useNetworkStore,
      state: real.useNetworkStore.getState(),
    };
    mockSwitchQueue = real.withSwitchTurn;
    // The status probe after a switch would reach the network.
    real.useNetworkStore.setState({ refreshNetworkStatus: async () => {} });
    return real.useNetworkStore;
  };
  afterEach(() => {
    jest.useRealTimers();
    mockSwitchQueue = null;
    setCustomNetworkInstallTurn((fn) => fn());
    if (realStoreBefore) {
      realStoreBefore.store.setState(realStoreBefore.state, true);
      realStoreBefore = null;
    }
  });

  it('add rejects within the bound, writing no list, and a later switch runs', async () => {
    const store = onRealSwitchQueue();
    saveList([storedN(1)]);
    await loadCustomNetworks();
    const before = listNow();
    jest.useFakeTimers();
    memoryPlatform.secureStorage.setItem.mockImplementationOnce(hang);
    const adding = addCustomNetwork(input()).catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(CUSTOM_NETWORKS_WRITE_TIMEOUT_MS);
    const settled = await Promise.race([adding, Promise.resolve('pending')]);
    expect(settled).toBeInstanceOf(Error);
    expect((settled as Error).message).toBe(SAVE_FAILED);
    expect(listNow()).toBe(before);
    expect(store.getState().isSwitching).toBe(false);
    const target =
      store.getState().currentNetwork === 'algorand-mainnet'
        ? 'voi-mainnet'
        : 'algorand-mainnet';
    await expect(store.getState().switchNetwork(target)).resolves.toBe(
      undefined
    );
    expect(store.getState().currentNetwork).toBe(target);
  });

  it('edit rejects within the bound, leaving the saved list as it was', async () => {
    const net = storedN(1, true);
    saveList([net]);
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [net.id]: { algod: 'a1', indexer: 'i1' } })
    );
    await loadCustomNetworks();
    const before = listNow();
    jest.useFakeTimers();
    memoryPlatform.secureStorage.setItem.mockImplementationOnce(hang);
    const editing = editCustomNetwork(
      net.id,
      input({ name: 'Renamed', algodToken: '', indexerToken: '' })
    ).catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(CUSTOM_NETWORKS_WRITE_TIMEOUT_MS);
    const settled = await Promise.race([editing, Promise.resolve('pending')]);
    expect(settled).toBeInstanceOf(Error);
    expect((settled as Error).message).toBe(SAVE_FAILED);
    expect(listNow()).toBe(before);
    expect(getStoredCustomNetworks().map((n) => n.name)).toEqual(['Net 1']);
  });

  it('deleting the last network with tokens rejects within the bound, keeping it listed', async () => {
    const withTokens = storedN(1, true);
    saveList([withTokens, storedN(2)]);
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [withTokens.id]: { algod: 'a1', indexer: 'i1' } })
    );
    await loadCustomNetworks();
    const before = listNow();
    jest.useFakeTimers();
    memoryPlatform.secureStorage.deleteItem.mockImplementationOnce(hang);
    const deleting = deleteCustomNetwork(withTokens.id).catch(
      (error: Error) => error
    );
    await jest.advanceTimersByTimeAsync(CUSTOM_NETWORKS_WRITE_TIMEOUT_MS);
    const settled = await Promise.race([deleting, Promise.resolve('pending')]);
    expect(settled).toBeInstanceOf(Error);
    expect((settled as Error).message).toBe(
      "Couldn't delete this network's saved tokens. Try again."
    );
    expect(listNow()).toBe(before);
    expect(getStoredCustomNetworks().map((n) => n.id)).toContain(withTokens.id);
  });

  it("a rollback that hangs still rejects with the list write's error within the bound", async () => {
    const store = onRealSwitchQueue();
    const listError = new Error('list write failed');
    memoryPlatform.storage.setItem.mockRejectedValueOnce(listError);
    // No record before the save: the rollback deletes it.
    memoryPlatform.secureStorage.deleteItem.mockImplementationOnce(hang);
    jest.useFakeTimers();
    const adding = addCustomNetwork(input()).catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(CUSTOM_NETWORKS_WRITE_TIMEOUT_MS);
    const settled = await Promise.race([adding, Promise.resolve('pending')]);
    expect(settled).toBe(listError);
    expect(store.getState().isSwitching).toBe(false);
  });

  it('discarding after a wipe returns true within the bound when the delete hangs', async () => {
    const epoch = wipeEpoch();
    runWipeResets();
    jest.useFakeTimers();
    memoryPlatform.secureStorage.deleteItem.mockImplementationOnce(hang);
    const discarding = discardIfWiped(epoch);
    await jest.advanceTimersByTimeAsync(CUSTOM_NETWORKS_WRITE_TIMEOUT_MS);
    const settled = await Promise.race([
      discarding,
      Promise.resolve('pending'),
    ]);
    expect(settled).toBe(true);
  });

  it("an add's write that lands after the bound is undone", async () => {
    saveList([storedN(1)]);
    await loadCustomNetworks();
    const before = listNow();
    jest.useFakeTimers();
    const late = lateSet();
    const settled = await timedOut(addCustomNetwork(input()));
    expect((settled as Error).message).toBe(SAVE_FAILED);
    late.land();
    await __lateTokenWriteForTests();
    expect(recordNow()).toBeUndefined();
    expect(listNow()).toBe(before);
  });

  it("an edit's write that lands after the bound is undone", async () => {
    const net = storedN(1, true);
    saveList([net]);
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [net.id]: { algod: 'a1', indexer: 'i1' } })
    );
    await loadCustomNetworks();
    const before = recordNow();
    jest.useFakeTimers();
    const late = lateSet();
    const settled = await timedOut(
      editCustomNetwork(
        net.id,
        input({ algodToken: 'new-token', indexerToken: '' })
      )
    );
    expect((settled as Error).message).toBe(SAVE_FAILED);
    late.land();
    await __lateTokenWriteForTests();
    expect(recordNow()).toBe(before);
  });

  it("a delete's write that lands after the bound is undone, tokens back", async () => {
    const withTokens = storedN(1, true);
    saveList([withTokens, storedN(2)]);
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [withTokens.id]: { algod: 'a1', indexer: 'i1' } })
    );
    await loadCustomNetworks();
    const before = recordNow();
    jest.useFakeTimers();
    const late = lateDelete();
    const settled = await timedOut(deleteCustomNetwork(withTokens.id));
    expect((settled as Error).message).toBe(
      "Couldn't delete this network's saved tokens. Try again."
    );
    late.land();
    await __lateTokenWriteForTests();
    expect(recordNow()).toBe(before);
    expect(getStoredCustomNetworks().map((n) => n.id)).toContain(withTokens.id);
  });

  it('refuses saves until a timed-out write has settled, then saves', async () => {
    saveList([storedN(1)]);
    await loadCustomNetworks();
    jest.useFakeTimers();
    const late = lateSet();
    const settled = await timedOut(addCustomNetwork(input()));
    expect((settled as Error).message).toBe(SAVE_FAILED);
    const record = recordNow();
    const list = listNow();
    memoryStores.events.length = 0;
    await expect(addCustomNetwork(input())).rejects.toThrow(STILL_SAVING);
    await expect(
      editCustomNetwork(storedN(1).id, input({ name: 'Renamed' }))
    ).rejects.toThrow(STILL_SAVING);
    expect(memoryStores.events).toEqual([]);
    expect(recordNow()).toBe(record);
    expect(listNow()).toBe(list);

    late.land();
    await __lateTokenWriteForTests();
    await expect(addCustomNetwork(input())).resolves.toBe(ID);
    expect(secureRecord()).toEqual({
      [ID]: { algod: ALGOD_TOKEN, indexer: INDEXER_TOKEN },
    });
    expect(getStoredCustomNetworks().map((n) => n.id)).toContain(ID);
  });

  it('a write that lands after the bound and after a wipe is deleted', async () => {
    const net = storedN(1, true);
    saveList([net]);
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [net.id]: { algod: 'a1', indexer: 'i1' } })
    );
    await loadCustomNetworks();
    jest.useFakeTimers();
    const late = lateSet();
    const settled = await timedOut(
      addCustomNetwork(
        input({
          name: 'Second',
          genesisHash: hashOf(9),
          genesisId: 'second-v1',
        })
      )
    );
    expect((settled as Error).message).toBe(SAVE_FAILED);
    runWipeResets();
    late.land();
    await __lateTokenWriteForTests();
    expect(recordNow()).toBeUndefined();
  });

  it('an undo that lands after a wipe is deleted', async () => {
    const net = storedN(1, true);
    saveList([net]);
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [net.id]: { algod: 'a1', indexer: 'i1' } })
    );
    await loadCustomNetworks();
    const before = recordNow();
    jest.useFakeTimers();
    const late = lateSet();
    const undo = lateSet();
    const settled = await timedOut(
      addCustomNetwork(
        input({
          name: 'Second',
          genesisHash: hashOf(9),
          genesisId: 'second-v1',
        })
      )
    );
    expect((settled as Error).message).toBe(SAVE_FAILED);
    late.land();
    await jest.advanceTimersByTimeAsync(0);
    // No wipe yet: the undo, putting back the record from before, is in flight.
    expect(memoryPlatform.secureStorage.setItem).toHaveBeenLastCalledWith(
      CUSTOM_NETWORK_TOKENS_KEY,
      before
    );
    runWipeResets();
    undo.land();
    await __lateTokenWriteForTests();
    expect(recordNow()).toBeUndefined();
  });

  it('a token re-read during a late write throws without reading, then reads once it settles', async () => {
    const net = storedN(1, true);
    saveList([net]);
    memoryStores.secure.set(
      CUSTOM_NETWORK_TOKENS_KEY,
      JSON.stringify({ [net.id]: { algod: 'a1', indexer: 'i1' } })
    );
    __resetCustomNetworksForTests();
    memoryPlatform.secureStorage.getItem.mockRejectedValueOnce(
      new Error('keychain busy')
    );
    await loadCustomNetworks();
    expect(customNetworkReady(net.id)).toBe(false);
    jest.useFakeTimers();
    const late = lateSet();
    const settled = await timedOut(
      addCustomNetwork(
        input({
          name: 'Second',
          genesisHash: hashOf(9),
          genesisId: 'second-v1',
        })
      )
    );
    expect((settled as Error).message).toBe(SAVE_FAILED);
    memoryPlatform.secureStorage.getItem.mockClear();
    const error = await ensureCustomNetworkTokens(net.id).catch(
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(NodeCheckError);
    expect((error as NodeCheckError).reason).toBe('tokens-unreadable');
    expect(memoryPlatform.secureStorage.getItem).not.toHaveBeenCalledWith(
      CUSTOM_NETWORK_TOKENS_KEY
    );

    late.land();
    await __lateTokenWriteForTests();
    await expect(ensureCustomNetworkTokens(net.id)).resolves.toBe(undefined);
    expect(memoryPlatform.secureStorage.getItem).toHaveBeenCalledWith(
      CUSTOM_NETWORK_TOKENS_KEY
    );
    expect(getCustomNetworkTokens(net.id)).toEqual({
      algod: 'a1',
      indexer: 'i1',
    });
  });

  it('a write that fails after the bound changes nothing and stops refusing saves', async () => {
    saveList([storedN(1)]);
    await loadCustomNetworks();
    jest.useFakeTimers();
    const late = lateSet();
    const settled = await timedOut(addCustomNetwork(input()));
    expect((settled as Error).message).toBe(SAVE_FAILED);
    const record = recordNow();
    await expect(addCustomNetwork(input())).rejects.toThrow(STILL_SAVING);
    late.fail(new Error('keychain busy'));
    await __lateTokenWriteForTests();
    expect(recordNow()).toBe(record);
    expect(__lateTokenWriteForTests()).toBeNull();
    await expect(addCustomNetwork(input())).resolves.toBe(ID);
  });
});
