// What the balance hooks report while a balance loads or refreshes:
// - an account whose balance has not loaded is loading, before, during and
//   until its first load settles, and never reads as an empty balance;
// - a refresh over a known balance leaves it in place and is not "loading";
// - a refresh over a balance older than STALE_BALANCE_MS is reported as such;
// - every load and batch refresh lowers the flags it raised;
// - rebuilding the account states keeps a newer balance already in memory.

import { act, renderHook } from '@testing-library/react-native';

const mockGetAccountBalance = jest.fn();
const mockGetAccount = jest.fn();
const mockGetCurrentWallet = jest.fn();
let mockNetworkId = 'voi-mainnet';
let mockStorage: Record<string, string> = {};
const mockGetItem = jest.fn();

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountBalance: (address: string) => mockGetAccountBalance(address),
      getCurrentNetworkId: () => mockNetworkId,
    }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAccount: (id: string) => mockGetAccount(id),
    getCurrentWallet: () => mockGetCurrentWallet(),
  },
}));
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/envoi', () => ({
  __esModule: true,
  getEnvoi: () => null,
  EnvoiService: { forNetwork: () => null },
}));
jest.mock('@/services/mimir', () => ({ MimirApiService: {} }));
jest.mock('@/services/notifications', () => ({
  notificationService: { getDeviceId: () => null },
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));
jest.mock('@/services/realtime', () => ({ realtimeService: {} }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: (key: string) => mockGetItem(key),
    setItem: async (key: string, value: string) => {
      mockStorage[key] = value;
    },
    removeItem: async (key: string) => {
      delete mockStorage[key];
    },
    multiRemove: async (keys: string[]) => {
      for (const key of keys) delete mockStorage[key];
    },
    multiGet: async () => [],
    multiSet: async () => {},
  },
}));

import {
  clearWalletUICache,
  invalidateBalanceRequests,
  removePersistedBalanceCaches,
  STALE_BALANCE_MS,
  useAccountBalance,
  useActiveAccountBalance,
  useWalletStore,
} from '../walletStore';
import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import type { AccountBalance, Wallet } from '@/types/wallet';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const CACHE_KEY = '@voi_wallet_balance_cache_v2';
const MINUTE = 60_000;

const store = () => useWalletStore.getState();
const stateOf = (id: string) => store().accountStates[id];
const flags = (id: string) => ({
  loading: stateOf(id).isBalanceLoading,
  refreshing: stateOf(id).isBackgroundRefreshing,
});
/** Lets deferred cache persists finish, so none leaks into the next test. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 0));
  });

const balanceOf = (amount: bigint): AccountBalance => ({
  address: 'ADDR',
  amount,
  minBalance: 0n,
  assets: [],
});

const walletOf = (addresses: Record<string, string>): Wallet =>
  ({
    id: 'w',
    activeAccountId: 'acc-1',
    accounts: Object.entries(addresses).map(([id, address]) => ({
      id,
      address,
      type: 'standard',
    })),
  }) as unknown as Wallet;
const wallet = walletOf({ 'acc-1': 'ADDR-acc-1', 'acc-2': 'ADDR-acc-2' });

/** Put a balance of the given age in memory for an account. */
const know = (id: string, amount: bigint, age = MINUTE, networkId = VOI) =>
  useWalletStore.setState((state) => ({
    accountStates: {
      ...state.accountStates,
      [id]: {
        ...state.accountStates[id],
        lastError: null,
        balanceError: null,
        isBalanceLoading: false,
        isBackgroundRefreshing: false,
        balance: balanceOf(amount),
        balanceNetworkId: networkId,
        balanceLastUpdated: Date.now() - age,
      } as never,
    },
  }));

interface Deferred<T> {
  arg: string;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}
/** Every call of the mock stays pending until the test settles it. */
const hold = <T>(mock: jest.Mock): Deferred<T>[] => {
  const pending: Deferred<T>[] = [];
  mock.mockImplementation(
    (arg: string) =>
      new Promise<T>((resolve, reject) => {
        pending.push({ arg, resolve, reject });
      })
  );
  return pending;
};

const record = (id: string) => ({
  id,
  address: `ADDR-${id}`,
  type: 'standard',
});

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockGetAccountBalance.mockReset();
  mockGetAccount.mockReset();
  mockGetAccount.mockImplementation(async (id: string) => record(id));
  mockGetCurrentWallet.mockReset();
  mockStorage = {};
  mockGetItem.mockReset();
  mockGetItem.mockImplementation(
    async (key: string) => mockStorage[key] ?? null
  );
  mockNetworkId = VOI;
  clearWalletUICache();
  useWalletStore.setState({ accountStates: {}, wallet });
});
afterEach(async () => {
  await settle();
  jest.restoreAllMocks();
});

describe('a balance that has not loaded', () => {
  it('is loading before, during and until its first load lands', async () => {
    const accounts = hold<object>(mockGetAccount);
    const fetches = hold<AccountBalance>(mockGetAccountBalance);
    const { result } = await renderHook(() => useAccountBalance('acc-1'));
    const { result: active } = await renderHook(() =>
      useActiveAccountBalance()
    );
    // No entry for the account yet.
    expect(stateOf('acc-1')).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isMissing).toBe(true);
    expect(active.current.isMissing).toBe(true);
    expect(active.current.isLoading).toBe(true);

    let load!: Promise<void>;
    await act(async () => {
      load = store().loadAccountBalance('acc-1');
    });
    expect(accounts).toHaveLength(1);
    expect(result.current.isLoading).toBe(true);
    expect(active.current.isLoading).toBe(true);

    await act(async () => accounts[0].resolve(record('acc-1')));
    expect(fetches).toHaveLength(1);
    expect(result.current.isLoading).toBe(true);
    // A load is bringing it now.
    expect(result.current.isMissing).toBe(false);
    expect(active.current.isMissing).toBe(false);

    // Zero is a balance like any other.
    await act(async () => {
      fetches[0].resolve(balanceOf(0n));
      await load;
    });
    expect(result.current.isLoading).toBe(false);
    expect(active.current.isLoading).toBe(false);
    expect(result.current.isMissing).toBe(false);
    expect(result.current.balance?.amount).toBe(0n);
  });

  it('is not loading for an id the wallet does not have, nor with no active account', async () => {
    const { result } = await renderHook(() => useAccountBalance('nobody'));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isMissing).toBe(false);

    const { result: active } = await renderHook(() =>
      useActiveAccountBalance()
    );
    await act(async () => useWalletStore.setState({ wallet: null }));
    expect(active.current.isLoading).toBe(false);

    // The same id, once the wallet has it.
    await act(async () =>
      useWalletStore.setState({ wallet: walletOf({ nobody: 'ADDR-nobody' }) })
    );
    expect(result.current.isLoading).toBe(true);
  });

  it('a failed first load is an error, not loading; a retry loads again', async () => {
    mockGetAccountBalance.mockRejectedValueOnce(new Error('algod is down'));
    const { result } = await renderHook(() => useAccountBalance('acc-1'));
    await act(async () => store().loadAccountBalance('acc-1'));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBe('algod is down');

    const fetches = hold<AccountBalance>(mockGetAccountBalance);
    let retry!: Promise<void>;
    await act(async () => {
      retry = store().loadAccountBalance('acc-1', true);
    });
    expect(result.current.isLoading).toBe(true);
    await act(async () => {
      fetches[0].resolve(balanceOf(3n));
      await retry;
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('a failure with no message is still an error', async () => {
    mockGetAccountBalance.mockRejectedValue(new Error(''));
    const { result } = await renderHook(() => useAccountBalance('acc-1'));
    await act(async () => store().loadAccountBalance('acc-1'));
    expect(result.current.error).toBe('Failed to load balance');
    expect(result.current.isLoading).toBe(false);

    await act(async () => store().refreshAllBalances());
    const { result: other } = await renderHook(() =>
      useAccountBalance('acc-2')
    );
    expect(other.current.error).toBe('Failed to load balance');
    expect(stateOf('acc-2').isBalanceLoading).toBe(false);
  });
});

describe('a refresh over a known balance', () => {
  it.each([true, false])(
    'keeps the balance and is not loading (forced: %s)',
    async (forced) => {
      know('acc-1', 5n);
      const fetches = hold<AccountBalance>(mockGetAccountBalance);
      const { result } = await renderHook(() => useAccountBalance('acc-1'));
      let load!: Promise<void>;
      await act(async () => {
        load = store().loadAccountBalance('acc-1', forced);
      });
      expect(fetches).toHaveLength(1);
      expect(result.current.balance?.amount).toBe(5n);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.isBackgroundRefreshing).toBe(true);
      expect(stateOf('acc-1').isBalanceLoading).toBe(false);

      await act(async () => {
        fetches[0].resolve(balanceOf(6n));
        await load;
      });
      expect(result.current.balance?.amount).toBe(6n);
      expect(result.current.isBackgroundRefreshing).toBe(false);
    }
  );

  it.each([
    [1, false],
    [6, true],
  ])('over a balance %s minute(s) old reads stale: %s', async (age, stale) => {
    expect(STALE_BALANCE_MS).toBe(5 * MINUTE);
    know('acc-1', 5n, age * MINUTE);
    const fetches = hold<AccountBalance>(mockGetAccountBalance);
    const { result } = await renderHook(() => useAccountBalance('acc-1'));
    const { result: active } = await renderHook(() =>
      useActiveAccountBalance()
    );
    // Old, but nothing is refreshing it.
    expect(result.current.isRefreshingStale).toBe(false);

    let load!: Promise<void>;
    await act(async () => {
      load = store().loadAccountBalance('acc-1', true);
    });
    expect(result.current.isRefreshingStale).toBe(stale);
    expect(active.current.isRefreshingStale).toBe(stale);
    await act(async () => {
      fetches[0].resolve(balanceOf(6n));
      await load;
    });
    expect(result.current.isRefreshingStale).toBe(false);
  });

  it('reads stale no longer after a failed refresh, and keeps the balance', async () => {
    know('acc-1', 5n, 6 * MINUTE);
    const fetches = hold<AccountBalance>(mockGetAccountBalance);
    const { result } = await renderHook(() => useAccountBalance('acc-1'));
    let load!: Promise<void>;
    await act(async () => {
      load = store().loadAccountBalance('acc-1', true);
    });
    expect(result.current.isRefreshingStale).toBe(true);
    await act(async () => {
      fetches[0].reject(new Error('offline'));
      await load;
    });
    expect(result.current.isRefreshingStale).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.balance?.amount).toBe(5n);
    expect(result.current.error).toBe('offline');
  });
});

describe('refreshAllBalances', () => {
  const DOWN = { loading: false, refreshing: false };

  it('skips every account when all balances are fresh', async () => {
    know('acc-1', 0n, 1_000);
    know('acc-2', 2n, 10_000);
    mockGetAccountBalance.mockResolvedValue(balanceOf(9n));

    await store().refreshAllBalances();

    expect(mockGetAccountBalance).not.toHaveBeenCalled();
  });

  it('retries a fresh balance whose last load failed, and clears the error', async () => {
    know('acc-1', 1n, 1_000);
    know('acc-2', 2n, 1_000);
    mockGetAccountBalance.mockRejectedValueOnce(new Error('offline'));
    await store().loadAccountBalance('acc-1', true);
    expect(stateOf('acc-1').balanceError).toBe('offline');
    mockGetAccountBalance.mockClear();
    mockGetAccountBalance.mockResolvedValue(balanceOf(5n));

    await store().refreshAllBalances();

    expect(mockGetAccountBalance).toHaveBeenCalledTimes(1);
    expect(mockGetAccountBalance).toHaveBeenCalledWith('ADDR-acc-1');
    expect(stateOf('acc-1').balanceError).toBeNull();
    expect(stateOf('acc-1').balance?.amount).toBe(5n);
  });

  it('fetches only stale and missing balances, once each', async () => {
    useWalletStore.setState({
      wallet: walletOf({
        'acc-1': 'ADDR-acc-1',
        'acc-2': 'ADDR-acc-2',
        'acc-3': 'ADDR-acc-3',
      }),
    });
    know('acc-1', 1n, 10_000);
    know('acc-2', 2n, 31_000);
    mockGetAccountBalance.mockResolvedValue(balanceOf(9n));

    await store().refreshAllBalances();

    expect(mockGetAccountBalance).toHaveBeenCalledTimes(2);
    expect(mockGetAccountBalance).toHaveBeenCalledWith('ADDR-acc-2');
    expect(mockGetAccountBalance).toHaveBeenCalledWith('ADDR-acc-3');
    expect(stateOf('acc-1').balance?.amount).toBe(1n);
  });

  it('joins an in-flight load and writes its balance once', async () => {
    const fetches = hold<AccountBalance>(mockGetAccountBalance);
    const load = store().loadAccountBalance('acc-1');
    await settle();
    expect(fetches).toHaveLength(1);

    const writes: AccountBalance['amount'][] = [];
    const unsubscribe = useWalletStore.subscribe((state, previous) => {
      const balance = state.accountStates['acc-1']?.balance;
      if (balance && balance !== previous.accountStates['acc-1']?.balance) {
        writes.push(balance.amount);
      }
    });
    try {
      const finished = jest.fn();
      const refresh = store().refreshAllBalances().then(finished);
      await settle();
      const accountLoads = fetches.filter(({ arg }) => arg === 'ADDR-acc-1');
      fetches.find(({ arg }) => arg === 'ADDR-acc-2')!.resolve(balanceOf(2n));
      await settle();
      expect(finished).not.toHaveBeenCalled();
      accountLoads.forEach(({ resolve }) => resolve(balanceOf(7n)));
      await Promise.all([load, refresh]);

      expect(accountLoads).toHaveLength(1);
      expect(writes).toEqual([7n]);
      expect(stateOf('acc-1').balance?.amount).toBe(7n);
    } finally {
      unsubscribe();
    }
  });

  it('forces fresh balances once each when refreshes start before the reads', async () => {
    know('acc-1', 1n, 1_000);
    know('acc-2', 2n, 1_000);
    mockGetAccountBalance.mockResolvedValue(balanceOf(9n));

    await Promise.all([
      store().refreshAllBalances({ force: true }),
      store().refreshAllBalances({ force: true }),
    ]);

    expect(mockGetAccountBalance).toHaveBeenCalledTimes(2);
    expect(mockGetAccountBalance).toHaveBeenCalledWith('ADDR-acc-1');
    expect(mockGetAccountBalance).toHaveBeenCalledWith('ADDR-acc-2');
  });

  it('records a failed fetch independently and resolves with the other balance', async () => {
    const fetches = hold<AccountBalance>(mockGetAccountBalance);
    const refresh = store().refreshAllBalances();
    await settle();
    fetches[0].reject(new Error('offline'));
    await settle();
    const errorWhilePending = stateOf('acc-1').balanceError;
    fetches[1].resolve(balanceOf(8n));

    await expect(refresh).resolves.toBeUndefined();
    expect(stateOf('acc-2').balance?.amount).toBe(8n);
    expect(errorWhilePending).toBe('offline');
  });

  /** acc-1 has a six-minute-old balance, acc-2 has none. */
  const startBatch = async () => {
    await act(async () => know('acc-1', 5n, 6 * MINUTE));
    const fetches = hold<AccountBalance>(mockGetAccountBalance);
    let batch!: Promise<void>;
    await act(async () => {
      batch = store().refreshAllBalances();
    });
    expect(fetches).toHaveLength(2);
    return { fetches, batch };
  };

  it('raises each account’s flag and lowers it when the balances land', async () => {
    const known = await renderHook(() => useAccountBalance('acc-1'));
    const unknown = await renderHook(() => useAccountBalance('acc-2'));
    const { fetches, batch } = await startBatch();
    expect(flags('acc-1')).toEqual({ loading: false, refreshing: true });
    expect(flags('acc-2')).toEqual({ loading: true, refreshing: false });
    expect(known.result.current.balance?.amount).toBe(5n);
    expect(known.result.current.isLoading).toBe(false);
    expect(known.result.current.isRefreshingStale).toBe(true);
    expect(unknown.result.current.isLoading).toBe(true);

    await act(async () => {
      fetches.forEach(({ resolve }) => resolve(balanceOf(9n)));
      await batch;
    });
    expect(flags('acc-1')).toEqual(DOWN);
    expect(flags('acc-2')).toEqual(DOWN);
    expect(stateOf('acc-1').balance?.amount).toBe(9n);
  });

  it('lowers them when the fetches fail, keeping the known balance', async () => {
    const { fetches, batch } = await startBatch();
    await act(async () => {
      fetches.forEach(({ reject }) => reject(new Error('offline')));
      await batch;
    });
    expect(flags('acc-1')).toEqual(DOWN);
    expect(flags('acc-2')).toEqual(DOWN);
    expect(stateOf('acc-1').balance?.amount).toBe(5n);
    expect(stateOf('acc-2').balanceError).toBe('offline');
  });

  it('lowers them when the network switches mid-batch', async () => {
    const { fetches, batch } = await startBatch();
    invalidateBalanceRequests();
    mockNetworkId = ALGO;
    await act(async () => {
      fetches.forEach(({ resolve }) => resolve(balanceOf(9n)));
      await batch;
    });
    expect(flags('acc-1')).toEqual(DOWN);
    expect(flags('acc-2')).toEqual(DOWN);
    // The other network's result is dropped.
    expect(stateOf('acc-1').balance?.amount).toBe(5n);
    expect(stateOf('acc-2').balance).toBeUndefined();
  });

  it('leaves the flags of a newer load to that load', async () => {
    const { fetches, batch } = await startBatch();
    // A rekey lets the new read start immediately on the same network.
    invalidateRekeyStatus();
    let load!: Promise<void>;
    await act(async () => {
      load = store().loadAccountBalance('acc-1', true);
    });
    expect(fetches).toHaveLength(3);
    await act(async () => {
      fetches.slice(0, 2).forEach(({ resolve }) => resolve(balanceOf(9n)));
      await batch;
    });
    expect(flags('acc-1')).toEqual({ loading: false, refreshing: true });
    expect(flags('acc-2')).toEqual(DOWN);

    await act(async () => {
      fetches[2].resolve(balanceOf(10n));
      await load;
    });
    expect(flags('acc-1')).toEqual(DOWN);
    expect(stateOf('acc-1').balance?.amount).toBe(10n);
  });

  it('a failed account loads again, its error gone', async () => {
    mockGetAccountBalance.mockRejectedValueOnce(new Error('offline'));
    await act(async () => store().loadAccountBalance('acc-2'));
    const { result } = await renderHook(() => useAccountBalance('acc-2'));

    const { fetches, batch } = await startBatch();
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(true);
    await act(async () => {
      fetches.forEach(({ resolve }) => resolve(balanceOf(9n)));
      await batch;
    });
    expect(result.current.error).toBeNull();
    expect(result.current.balance?.amount).toBe(9n);
  });

  it('a network switch’s cache clear drops the old network’s error', async () => {
    mockGetAccountBalance.mockRejectedValueOnce(new Error('offline'));
    await act(async () => store().loadAccountBalance('acc-2'));
    const { result } = await renderHook(() => useAccountBalance('acc-2'));
    expect(result.current.error).toBe('offline');
    expect(result.current.isMissing).toBe(false);

    await act(async () => store().clearSingleNetworkCache());
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(true);
  });

  it('a network switch’s cache clear lowers every flag', async () => {
    const { fetches, batch } = await startBatch();
    await act(async () => store().clearSingleNetworkCache());
    expect(flags('acc-1')).toEqual(DOWN);
    expect(flags('acc-2')).toEqual(DOWN);
    await act(async () => {
      fetches.forEach(({ resolve }) => resolve(balanceOf(9n)));
      await batch;
    });
  });
});

// Home loads an account's name and its balance side by side.
describe('a name load beside a balance load', () => {
  it('leaves the balance load’s flag up', async () => {
    const accounts = hold<object>(mockGetAccount);
    const fetches = hold<AccountBalance>(mockGetAccountBalance);
    let name!: Promise<void>;
    let load!: Promise<void>;
    await act(async () => {
      name = store().loadEnvoiName('acc-1');
      load = store().loadAccountBalance('acc-1');
    });
    // The balance load gets its account, and raises its flag, first.
    await act(async () => accounts[1].resolve(record('acc-1')));
    expect(flags('acc-1')).toEqual({ loading: true, refreshing: false });
    await act(async () => {
      accounts[0].resolve(record('acc-1'));
      await name;
    });
    expect(flags('acc-1')).toEqual({ loading: true, refreshing: false });
    await act(async () => {
      fetches[0].resolve(balanceOf(7n));
      await load;
    });
  });

  it('keeps a balance that landed, and no old error', async () => {
    mockGetAccountBalance.mockRejectedValueOnce(new Error('offline'));
    await act(async () => store().loadAccountBalance('acc-1'));
    expect(stateOf('acc-1').balanceError).toBe('offline');

    const accounts = hold<object>(mockGetAccount);
    mockGetAccountBalance.mockResolvedValue(balanceOf(7n));
    let name!: Promise<void>;
    await act(async () => {
      name = store().loadEnvoiName('acc-1');
      const load = store().loadAccountBalance('acc-1');
      accounts[1].resolve(record('acc-1'));
      await load;
    });
    await act(async () => {
      accounts[0].resolve(record('acc-1'));
      await name;
    });
    expect(stateOf('acc-1').balance?.amount).toBe(7n);
    expect(stateOf('acc-1').balanceError).toBeNull();
  });
});

describe('rebuilding the account states', () => {
  /** A persisted balance for acc-1, of the given age. */
  const persist = (amount: bigint, age: number, networkId = VOI) => {
    mockStorage[CACHE_KEY] = JSON.stringify({
      [`acc-1_single_${networkId}`]: {
        balance: {
          address: 'ADDR',
          amount: { __bigint: String(amount) },
          minBalance: 0,
          assets: [],
        },
        networkId,
        lastUpdated: Date.now() - age,
      },
    });
  };
  const rebuild = (next: Wallet = wallet) => {
    mockGetCurrentWallet.mockResolvedValue(next);
    return act(async () => store().initialize());
  };

  it('keeps a balance newer than the persisted one', async () => {
    persist(1n, 10 * MINUTE);
    know('acc-1', 5n, MINUTE);
    const before = stateOf('acc-1');
    await rebuild();
    expect(stateOf('acc-1').balance?.amount).toBe(5n);
    expect(stateOf('acc-1').balanceNetworkId).toBe(VOI);
    expect(stateOf('acc-1').balanceLastUpdated).toBe(before.balanceLastUpdated);
  });

  it('keeps a balance that was never persisted', async () => {
    know('acc-1', 5n);
    await rebuild();
    expect(stateOf('acc-1').balance?.amount).toBe(5n);
  });

  it('keeps a balance that lands while the rebuild reads', async () => {
    persist(1n, 10 * MINUTE);
    let release!: () => void;
    const cached = mockStorage[CACHE_KEY];
    mockGetItem.mockImplementation((key: string) =>
      key === CACHE_KEY
        ? new Promise((resolve) => (release = () => resolve(cached)))
        : Promise.resolve(null)
    );
    mockGetCurrentWallet.mockResolvedValue(wallet);
    let pass!: Promise<void>;
    await act(async () => {
      pass = store().initialize();
    });
    know('acc-1', 5n, 0);
    await act(async () => {
      release();
      await pass;
    });
    expect(stateOf('acc-1').balance?.amount).toBe(5n);
  });

  it('takes the persisted balance when it is newer', async () => {
    persist(1n, MINUTE);
    know('acc-1', 5n, 10 * MINUTE);
    await rebuild();
    expect(stateOf('acc-1').balance?.amount).toBe(1n);
  });

  it('drops the balance of another address under the same id', async () => {
    know('acc-1', 5n);
    await rebuild(walletOf({ 'acc-1': 'ADDR-restored' }));
    expect(stateOf('acc-1').balance).toBeUndefined();
    expect(stateOf('acc-1').balanceNetworkId).toBeUndefined();
    expect(stateOf('acc-1').balanceLastUpdated).toBe(0);
  });

  it('drops a balance of another network', async () => {
    know('acc-1', 5n, MINUTE, ALGO);
    await rebuild();
    expect(stateOf('acc-1').balance).toBeUndefined();
  });

  it.each([
    ['a network switch', async () => invalidateBalanceRequests()],
    ['a restore’s cache removal', () => removePersistedBalanceCaches()],
  ])('%s during the pass keeps nothing', async (_name, interrupt) => {
    know('acc-1', 5n);
    let release!: () => void;
    mockGetItem.mockImplementation((key: string) =>
      key === CACHE_KEY
        ? new Promise((resolve) => (release = () => resolve(null)))
        : Promise.resolve(null)
    );
    mockGetCurrentWallet.mockResolvedValue(wallet);
    let pass!: Promise<void>;
    await act(async () => {
      pass = store().initialize();
    });
    await act(async () => {
      await interrupt();
      release();
      await pass;
    });
    expect(stateOf('acc-1').balance).toBeUndefined();
  });

  it('a wipe during the pass installs nothing', async () => {
    know('acc-1', 5n);
    let release!: (value: Wallet) => void;
    mockGetCurrentWallet.mockReturnValue(
      new Promise((resolve) => (release = resolve))
    );
    let pass!: Promise<void>;
    await act(async () => {
      pass = store().initialize();
    });
    openWipeWindow();
    await act(async () => {
      runWipeResets();
      closeWipeWindow();
      release(wallet);
      await pass;
    });
    expect(store().wallet).toBeNull();
    expect(store().accountStates).toEqual({});
  });
});
