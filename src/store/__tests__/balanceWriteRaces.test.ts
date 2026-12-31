// TASK-59 / R-05: single-network balance writes are race-safe.
//
// - A fetch that straddles a network switch (A→B, or A→B→A where the network
//   id matches again) must not land its balance in state or the persisted
//   cache, and must not leave the loading spinner stuck.
// - refreshAllBalances merges per account into the LATEST state instead of
//   writing back a whole-map snapshot taken before its fetches.
// - An older fetch for an account can't overwrite a newer one's result.

const mockGetAccountBalance = jest.fn();
let mockNetworkId = 'voi-mainnet';
const mockGetAccount = jest.fn(async (id: string) => ({
  id,
  address: `ADDR-${id}`,
  type: 'standard',
}));
// A tiny in-memory AsyncStorage, so persisted-cache contents can be asserted.
let mockStorage: Record<string, string> = {};
// Reads resolve on a later macrotask, like real storage I/O, so overlapping
// read-modify-write persists genuinely interleave.
// The value is read when the call is made and delivered later.
const mockGetItem = jest.fn((key: string) => {
  const value = mockStorage[key] ?? null;
  return new Promise<string | null>((resolve) =>
    setTimeout(() => resolve(value), 0)
  );
});
// When `mockSlowWrites` is set, a write lands 20ms later (slower than a read,
// like real storage I/O), so a clear issued meanwhile can be overtaken by it.
let mockSlowWrites = false;
const mockSetItem = jest.fn((key: string, value: string) => {
  if (!mockSlowWrites) {
    mockStorage[key] = value;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) =>
    setTimeout(() => {
      mockStorage[key] = value;
      resolve();
    }, 20)
  );
});
const mockRemoveItem = jest.fn(async (key: string) => {
  delete mockStorage[key];
});
const mockDeleteAccount = jest.fn();
const mockUpdateAccountMetadata = jest.fn(async (_account: unknown) => {});
const mockGetCurrentWallet = jest.fn();

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountBalance: (address: string, options?: unknown) =>
        mockGetAccountBalance(address, options),
      getCurrentNetworkId: () => mockNetworkId,
    }),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAccount: (id: string) => mockGetAccount(id),
    updateAccountMetadata: (account: unknown) =>
      mockUpdateAccountMetadata(account),
    deleteAccount: (id: string) => mockDeleteAccount(id),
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

jest.mock('../rekeyDisplayStatus', () => {
  const actual = jest.requireActual('../rekeyDisplayStatus');
  return {
    ...actual,
    recordRekeyObservation: jest.fn(actual.recordRekeyObservation),
  };
});

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: (key: string) => mockGetItem(key),
    setItem: (key: string, value: string) => mockSetItem(key, value),
    removeItem: (key: string) => mockRemoveItem(key),
    multiRemove: async (keys: string[]) => {
      for (const key of keys) await mockRemoveItem(key);
    },
    multiGet: jest.fn(async () => []),
    multiSet: jest.fn(async () => {}),
  },
}));

import {
  invalidateBalanceRequests,
  removePersistedBalanceCaches,
  useWalletStore,
} from '../walletStore';
import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import { __relaunchCrossNetworkTotalForTests } from '@/services/crossNetworkTotal';
import { runWipeResets } from '@/services/wipe/gate';
import { recordRekeyObservation } from '../rekeyDisplayStatus';
import type { AccountBalance, Wallet } from '@/types/wallet';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Outlasts every slow write. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

const balanceOf = (amount: bigint): AccountBalance => ({
  address: 'ADDR',
  amount,
  minBalance: 0n,
  assets: [],
});

/** getAccountBalance calls stay pending until the test resolves them. */
const deferFetches = () => {
  const pending: { address: string; resolve: (b: AccountBalance) => void }[] =
    [];
  mockGetAccountBalance.mockImplementation(
    (address: string) =>
      new Promise<AccountBalance>((resolve) => {
        pending.push({ address, resolve });
      })
  );
  return pending;
};

const wallet = {
  id: 'w',
  activeAccountId: 'acc-1',
  accounts: [
    { id: 'acc-1', address: 'ADDR-acc-1', type: 'standard' },
    { id: 'acc-2', address: 'ADDR-acc-2', type: 'standard' },
  ],
} as unknown as Wallet;

const stateOf = (id: string) => useWalletStore.getState().accountStates[id];

/** The network store's switch: invalidate, then move the network. */
const switchNetwork = (to: string) => {
  invalidateBalanceRequests();
  mockNetworkId = to;
};

beforeEach(() => {
  mockGetAccountBalance.mockReset();
  mockGetAccount.mockClear();
  mockSetItem.mockClear();
  mockStorage = {};
  mockSlowWrites = false;
  mockRemoveItem.mockClear();
  mockNetworkId = 'voi-mainnet';
  useWalletStore.setState({ accountStates: {}, wallet });
});

// Let each test's deferred cache persists (setTimeout → async read → write)
// finish inside that test, so they can't leak into the next one's assertions.
afterEach(async () => {
  for (let i = 0; i < 10; i += 1) await flush();
});

describe('loadAccountBalance commit guard (TASK-59)', () => {
  it('commits a fetch when nothing changed (control)', async () => {
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();
    expect(stateOf('acc-1')?.isBalanceLoading).toBe(true);

    pending[0].resolve(balanceOf(7n));
    await load;
    for (let i = 0; i < 10; i += 1) await flush();

    expect(stateOf('acc-1')?.balance?.amount).toBe(7n);
    expect(stateOf('acc-1')?.balanceNetworkId).toBe('voi-mainnet');
    expect(stateOf('acc-1')?.isBalanceLoading).toBe(false);
    expect(mockSetItem).toHaveBeenCalled();
  });

  it('drops a fetch that straddles a network switch, and clears its spinner', async () => {
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();

    switchNetwork('algorand-mainnet');
    pending[0].resolve(balanceOf(7n));
    await load;
    await flush();

    expect(stateOf('acc-1')?.balance).toBeUndefined();
    expect(stateOf('acc-1')?.isBalanceLoading).toBe(false);
    expect(stateOf('acc-1')?.isBackgroundRefreshing).toBe(false);
    // Nothing persisted under either network.
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('drops a fetch when the service network moved without a store switch', async () => {
    // e.g. a service-level switch that bypasses the network store, so the
    // epoch is not bumped: the network id check alone must catch it.
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();

    mockNetworkId = 'algorand-mainnet';
    pending[0].resolve(balanceOf(7n));
    await load;
    await flush();

    expect(stateOf('acc-1')?.balance).toBeUndefined();
    expect(stateOf('acc-1')?.isBalanceLoading).toBe(false);
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('drops a fetch across A→B→A, where the network id matches again', async () => {
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();

    switchNetwork('algorand-mainnet');
    switchNetwork('voi-mainnet');
    pending[0].resolve(balanceOf(7n));
    await load;
    await flush();

    expect(stateOf('acc-1')?.balance).toBeUndefined();
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('a caller after A→B→A starts its own load instead of joining the stale one', async () => {
    const pending = deferFetches();
    const stale = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();

    switchNetwork('algorand-mainnet');
    switchNetwork('voi-mainnet');
    const fresh = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();
    expect(pending).toHaveLength(2);

    pending[0].resolve(balanceOf(1n));
    pending[1].resolve(balanceOf(2n));
    await Promise.all([stale, fresh]);

    expect(stateOf('acc-1')?.balance?.amount).toBe(2n);
  });
});

describe('persisted balance cache (TASK-59)', () => {
  it('a switch after commit but before the deferred persist writes nothing', async () => {
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();
    pending[0].resolve(balanceOf(7n));
    await load;
    expect(stateOf('acc-1')?.balance?.amount).toBe(7n);
    expect(stateOf('acc-1')?.balanceNetworkId).toBe('voi-mainnet');

    // The persist is still queued behind a 0ms timer.
    switchNetwork('algorand-mainnet');
    for (let i = 0; i < 10; i += 1) await flush();

    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('concurrent persists from a batch refresh keep every account', async () => {
    const pending = deferFetches();
    const refresh = useWalletStore.getState().refreshAllBalances();
    await flush();
    pending.forEach(({ resolve }, i) => resolve(balanceOf(BigInt(i + 1))));
    await refresh;
    for (let i = 0; i < 10; i += 1) await flush();

    const blobs = Object.values(mockStorage);
    expect(blobs).toHaveLength(1);
    const keys = Object.keys(JSON.parse(blobs[0]));
    expect(keys.some((k) => k.startsWith('acc-1'))).toBe(true);
    expect(keys.some((k) => k.startsWith('acc-2'))).toBe(true);
  });
});

describe('balance-cache clears vs deferred writes (TASK-59)', () => {
  /** Commit a balance for acc-1; its persist is still queued behind a timer. */
  const commitBalance = async () => {
    mockSlowWrites = true;
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();
    pending[0].resolve(balanceOf(7n));
    await load;
    expect(mockSetItem).not.toHaveBeenCalled();
  };

  /** Commit a balance for acc-1 and stop once its persist has called setItem. */
  const startDeferredWrite = async () => {
    await commitBalance();
    for (let i = 0; i < 10 && mockSetItem.mock.calls.length === 0; i += 1) {
      await flush();
    }
    // The write passed its last token check and its setItem is in flight.
    expect(mockSetItem).toHaveBeenCalledTimes(1);
  };

  const cachedKeys = () => {
    const blob = Object.values(mockStorage)[0];
    return blob ? Object.keys(JSON.parse(blob)) : [];
  };

  it('a network-switch clear sticks over a write already in setItem', async () => {
    await startDeferredWrite();

    // The network store's switch: invalidate, move, then clear the cache.
    switchNetwork('algorand-mainnet');
    await useWalletStore.getState().clearSingleNetworkCache();
    await settle();

    expect(cachedKeys()).toEqual([]);
    expect(stateOf('acc-1')?.balanceNetworkId).toBeUndefined();
  });

  it('the switch clear empties in-memory balances before its first await', async () => {
    await commitBalance();
    expect(stateOf('acc-1')?.balance?.amount).toBe(7n);

    // The network store publishes the new network, then calls the clear.
    switchNetwork('algorand-mainnet');
    const clearing = useWalletStore.getState().clearSingleNetworkCache();

    // Same tick: no render can show the old balance under the new network.
    expect(stateOf('acc-1')?.balance).toBeUndefined();
    expect(stateOf('acc-1')?.balanceNetworkId).toBeUndefined();
    await clearing;
    await settle();
  });

  it('a cache hydration whose read lands after a switch does not restore old balances', async () => {
    await commitBalance();
    await settle();
    expect(cachedKeys()).toEqual(['acc-1_single_voi-mainnet']);

    // Hydrating single-network balances: hold the cache read in flight.
    mockGetCurrentWallet.mockResolvedValueOnce(wallet);
    const read = mockGetItem.getMockImplementation()!;
    let releaseRead: (() => void) | undefined;
    mockGetItem.mockImplementation((key: string) => {
      if (key !== '@voi_wallet_balance_cache_v2') return read(key);
      const value = mockStorage[key] ?? null;
      return new Promise<string | null>((resolve) => {
        releaseRead = () => resolve(value);
      });
    });
    const hydrating = useWalletStore.getState().initialize();
    while (!releaseRead) await flush();

    // The switch publishes the new network and clears in-memory balances.
    switchNetwork('algorand-mainnet');
    const clearing = useWalletStore.getState().clearSingleNetworkCache();

    releaseRead();
    await hydrating;
    mockGetItem.mockImplementation(read);
    await clearing;
    await settle();
    expect(stateOf('acc-1')?.balance).toBeUndefined();
    expect(stateOf('acc-1')?.balanceNetworkId).toBeUndefined();
  });

  it('the switch clear keeps a load already issued for the NEW network', async () => {
    // networkStore.switchNetwork: invalidate, switch the service, then clear.
    // A load issued between the switch and the clear is for the new network
    // and must still land.
    switchNetwork('algorand-mainnet');
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();
    await useWalletStore.getState().clearSingleNetworkCache();

    pending[0].resolve(balanceOf(9n));
    await load;
    await settle();

    expect(stateOf('acc-1')?.balance?.amount).toBe(9n);
    expect(stateOf('acc-1')?.balanceNetworkId).toBe('algorand-mainnet');
    expect(stateOf('acc-1')?.isBalanceLoading).toBe(false);
    expect(cachedKeys()).toEqual(['acc-1_single_algorand-mainnet']);
  });

  it('a per-account clear sticks over a write already in setItem', async () => {
    await startDeferredWrite();

    await useWalletStore.getState().clearSingleNetworkCache('acc-1');
    await settle();

    expect(cachedKeys().some((k) => k.startsWith('acc-1'))).toBe(false);
  });

  it('a per-account clear sticks over a write that starts after it', async () => {
    // The clear reads the blob first; the deferred write then reads, and its
    // read-modify-write lands after the clear's.
    await commitBalance();

    await useWalletStore.getState().clearSingleNetworkCache('acc-1');
    await settle();

    expect(cachedKeys().some((k) => k.startsWith('acc-1'))).toBe(false);
  });

  // TASK-398: the backup restore removes balance-cache keys from outside the
  // store; a deferred persist must not re-add an entry afterwards.
  it('a restore removal sticks over a write already in setItem', async () => {
    await startDeferredWrite();

    await removePersistedBalanceCaches();
    await settle();

    expect(cachedKeys()).toEqual([]);
  });

  it('a restore removal sticks over a deferred write that has not started', async () => {
    await commitBalance();

    await removePersistedBalanceCaches();
    await settle();

    expect(cachedKeys()).toEqual([]);
  });

  it('clearAllBalanceCache sticks over a write already in setItem', async () => {
    await startDeferredWrite();

    await useWalletStore.getState().clearAllBalanceCache();
    await settle();

    expect(cachedKeys()).toEqual([]);
    expect(stateOf('acc-1')?.balanceNetworkId).toBeUndefined();
  });
});

describe('deleteAccount vs in-flight balance fetches (TASK-59)', () => {
  it('a fetch that lands after deletion does not recreate the account state', async () => {
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-2', true);
    await flush();
    expect(stateOf('acc-2')).toBeDefined();

    const remaining = {
      ...wallet,
      accounts: wallet.accounts.filter((a) => a.id !== 'acc-2'),
    };
    mockDeleteAccount.mockResolvedValueOnce(undefined);
    mockGetCurrentWallet.mockResolvedValueOnce(remaining);
    const target = wallet.accounts.find((a) => a.id === 'acc-2')!;
    await useWalletStore.getState().deleteAccount('acc-2', {
      address: target.address,
      type: target.type,
      keyless: true,
    });
    expect(stateOf('acc-2')).toBeUndefined();

    pending[0].resolve(balanceOf(7n));
    await load;
    await flush();

    expect(stateOf('acc-2')).toBeUndefined();
    expect(mockSetItem).not.toHaveBeenCalled();
  });
});

describe('deleteAccount and the stored balance cache', () => {
  it("removes the account's rows and keeps those of the other accounts", async () => {
    const KEY = '@voi_wallet_balance_cache_v2';
    const row = (networkId: string) => ({
      balance: { address: 'ADDR', amount: { __bigint: '7' }, assets: [] },
      lastUpdated: 1,
      networkId,
    });
    const kept = {
      'acc-1_single_voi-mainnet': row('voi-mainnet'),
      // An id that starts with the removed one is another account.
      'acc-22_single_voi-mainnet': row('voi-mainnet'),
    };
    mockStorage[KEY] = JSON.stringify({
      ...kept,
      'acc-2_single_voi-mainnet': row('voi-mainnet'),
      'acc-2_single_algorand-mainnet': row('algorand-mainnet'),
    });
    mockDeleteAccount.mockResolvedValueOnce(undefined);
    mockGetCurrentWallet.mockResolvedValueOnce({
      ...wallet,
      accounts: [wallet.accounts[0]],
    });

    await useWalletStore.getState().deleteAccount('acc-2', {
      address: 'ADDR-acc-2',
      type: wallet.accounts[1].type,
      keyless: true,
    });

    expect(JSON.parse(mockStorage[KEY])).toEqual(kept);
  });
});

describe('refreshAllBalances (TASK-59)', () => {
  it('keeps updates made to accountStates while its fetches were in flight', async () => {
    const pending = deferFetches();
    const refresh = useWalletStore.getState().refreshAllBalances();
    await flush();
    expect(pending).toHaveLength(2);

    // Interleaved writes: another field on a refreshed account, and an
    // account added mid-refresh.
    useWalletStore.setState((state) => ({
      accountStates: {
        ...state.accountStates,
        'acc-1': {
          ...(state.accountStates['acc-1'] ?? {}),
          envoiName: { name: 'alice.voi' },
        } as never,
        'acc-3': { isBalanceLoading: true } as never,
      },
    }));

    pending.forEach(({ resolve }, i) => resolve(balanceOf(BigInt(i + 10))));
    await refresh;

    expect(stateOf('acc-1')?.balance?.amount).toBe(10n);
    expect(stateOf('acc-2')?.balance?.amount).toBe(11n);
    expect(stateOf('acc-1')?.envoiName).toEqual({ name: 'alice.voi' });
    expect(stateOf('acc-3')).toEqual({ isBalanceLoading: true });
  });

  it('does not re-write old-network balances after a switch cleared them', async () => {
    const pending = deferFetches();
    const refresh = useWalletStore.getState().refreshAllBalances();
    await flush();

    switchNetwork('algorand-mainnet');
    pending.forEach(({ resolve }) => resolve(balanceOf(99n)));
    await refresh;
    await flush();

    expect(stateOf('acc-1')?.balance).toBeUndefined();
    expect(stateOf('acc-2')?.balance).toBeUndefined();
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('a restore removal releases the spinner of a load a batch superseded (TASK-398)', async () => {
    // The per-account load is no longer "latest" once the batch starts, and
    // after the restore's invalidation neither can settle the loading flag.
    const pending = deferFetches();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();
    // A refresh after a rekey supersedes the pending load instead of joining it.
    invalidateRekeyStatus();
    const refresh = useWalletStore.getState().refreshAllBalances();
    await flush();
    expect(pending).toHaveLength(3);
    expect(stateOf('acc-1')?.isBalanceLoading).toBe(true);

    await removePersistedBalanceCaches();
    pending.forEach(({ resolve }) => resolve(balanceOf(5n)));
    await Promise.all([load, refresh]);
    await settle();

    expect(stateOf('acc-1')?.isBalanceLoading).toBe(false);
    expect(stateOf('acc-1')?.balance).toBeUndefined();
  });

  it('an older batch result cannot overwrite a newer per-account load', async () => {
    const pending = deferFetches();
    const refresh = useWalletStore.getState().refreshAllBalances();
    await flush();

    // After a rekey, the forced read can start before the older read finishes.
    invalidateRekeyStatus();
    const load = useWalletStore.getState().loadAccountBalance('acc-1', true);
    await flush();
    const newer = pending.find((p, i) => i >= 2 && p.address === 'ADDR-acc-1');
    newer!.resolve(balanceOf(2n));
    await load;
    expect(stateOf('acc-1')?.balance?.amount).toBe(2n);

    // Then the batch's older acc-1 response arrives.
    pending
      .slice(0, 2)
      .forEach(({ address, resolve }) =>
        resolve(balanceOf(address === 'ADDR-acc-1' ? 1n : 5n))
      );
    await refresh;

    expect(stateOf('acc-1')?.balance?.amount).toBe(2n);
    expect(stateOf('acc-2')?.balance?.amount).toBe(5n);
  });
});

it.each([
  ['voi-mainnet', 'voiPrice', 0.001],
  ['algorand-mainnet', 'algoPrice', 0.25],
])(
  'hydrates legacy native pricing on %s without changing the amount',
  async (network, field, price) => {
    mockNetworkId = network as string;
    mockGetCurrentWallet.mockResolvedValueOnce(wallet);
    mockStorage['@voi_wallet_balance_cache_v2'] = JSON.stringify({
      [`acc-1_single_${network}`]: {
        balance: {
          address: 'ADDR-acc-1',
          amount: { __bigint: '9007199254740993' },
          minBalance: 0,
          assets: [],
          [field]: price,
        },
        networkId: network,
        lastUpdated: Date.now(),
      },
    });
    await useWalletStore.getState().initialize();
    expect(stateOf('acc-1').balance?.nativePrice).toBe(price);
    expect(stateOf('acc-1').balance?.amount).toBe(9007199254740993n);
  }
);

it('saves and loads the holdings whose details are still loading', async () => {
  const unresolvedHoldings = [
    { assetId: 5, amount: 9007199254740993n },
    { assetId: 6, amount: 0n },
  ];
  mockGetAccountBalance.mockResolvedValueOnce({
    ...balanceOf(1n),
    unresolvedAssets: 2,
    unresolvedHoldings,
  });
  await useWalletStore.getState().loadAccountBalance('acc-1', true);
  await settle();
  useWalletStore.setState({ accountStates: {} });
  mockGetCurrentWallet.mockResolvedValueOnce(wallet);
  await useWalletStore.getState().initialize();
  expect(stateOf('acc-1')?.balance?.unresolvedHoldings).toEqual(
    unresolvedHoldings
  );
});

it('keeps the mark of tokens that could not be loaded until a good refresh', async () => {
  const reload = async () => {
    await useWalletStore.getState().loadAccountBalance('acc-1', true);
    await settle();
    useWalletStore.setState({ accountStates: {} });
    mockGetCurrentWallet.mockResolvedValueOnce(wallet);
    await useWalletStore.getState().initialize();
    return stateOf('acc-1')?.balance;
  };
  mockGetAccountBalance.mockResolvedValueOnce({
    ...balanceOf(1n),
    tokensUnavailable: true,
  });
  expect(await reload()).toMatchObject({ amount: 1n, tokensUnavailable: true });
  mockGetAccountBalance.mockResolvedValueOnce(balanceOf(2n));
  expect(await reload()).toEqual(balanceOf(2n));
});

describe('a balance still loading its assets', () => {
  type Partial = (balance: AccountBalance) => void;
  /** Each fetch stays pending; its partial callback is handed to the test. */
  const deferPartials = () => {
    const pending: {
      partial: Partial;
      resolve: (b: AccountBalance) => void;
      reject: (error: Error) => void;
    }[] = [];
    mockGetAccountBalance.mockImplementation(
      (_address: string, options?: { onPartial?: Partial }) =>
        new Promise<AccountBalance>((resolve, reject) => {
          pending.push({
            partial: (balance) => options?.onPartial?.(balance),
            resolve,
            reject,
          });
        })
    );
    return pending;
  };
  const partialOf = (amount: bigint): AccountBalance => ({
    ...balanceOf(amount),
    unresolvedAssets: 3,
  });
  const begin = async (id = 'acc-1') => {
    const pending = deferPartials();
    const load = useWalletStore.getState().loadAccountBalance(id, true);
    await flush();
    return { load, fetch: pending[0], pending };
  };

  it('shows on an account with no balance, still reads as old, and the result replaces it', async () => {
    const { load, fetch } = await begin();
    fetch.partial(partialOf(1n));
    expect(stateOf('acc-1')).toMatchObject({
      balance: { amount: 1n, unresolvedAssets: 3 },
      balanceNetworkId: 'voi-mainnet',
      isBalanceLoading: false,
      isBackgroundRefreshing: true,
      balanceLastUpdated: 0,
    });
    fetch.partial(partialOf(2n));
    expect(stateOf('acc-1')?.balance?.amount).toBe(2n);
    await settle();
    expect(mockSetItem).not.toHaveBeenCalled();

    fetch.resolve(balanceOf(9n));
    await load;
    expect(stateOf('acc-1')?.balance).toEqual(balanceOf(9n));
    expect(stateOf('acc-1')?.isBackgroundRefreshing).toBe(false);
    expect(stateOf('acc-1')?.balanceLastUpdated).toBeGreaterThan(0);
    await settle();
    const saved = JSON.parse(mockStorage['@voi_wallet_balance_cache_v2']);
    expect(
      saved['acc-1_single_voi-mainnet'].balance.unresolvedAssets
    ).toBeUndefined();
  });

  it('never replaces a balance that is already there', async () => {
    const known = balanceOf(50n);
    useWalletStore.setState({
      accountStates: {
        'acc-1': { balance: known, balanceLastUpdated: 1 } as never,
      },
    });
    const { load, fetch } = await begin();
    fetch.partial(partialOf(1n));
    expect(stateOf('acc-1')?.balance).toBe(known);
    fetch.resolve(balanceOf(9n));
    await load;
    expect(stateOf('acc-1')?.balance?.amount).toBe(9n);
  });

  it('does not replace a balance that arrives after it, such as a cached one', async () => {
    const { load, fetch } = await begin();
    fetch.partial(partialOf(1n));
    const cached = balanceOf(50n);
    useWalletStore.setState((state) => ({
      accountStates: {
        'acc-1': { ...state.accountStates['acc-1'], balance: cached },
      },
    }));
    fetch.partial(partialOf(2n));
    expect(stateOf('acc-1')?.balance).toBe(cached);
    fetch.resolve(balanceOf(9n));
    await load;
  });

  it('is dropped after a network switch', async () => {
    const { load, fetch } = await begin();
    switchNetwork('algorand-mainnet');
    fetch.partial(partialOf(1n));
    expect(stateOf('acc-1')?.balance).toBeUndefined();
    fetch.resolve(balanceOf(9n));
    await load;
  });

  it('is dropped after the account is deleted', async () => {
    const { load, fetch } = await begin('acc-2');
    const remaining = { ...wallet, accounts: [wallet.accounts[0]] };
    mockDeleteAccount.mockResolvedValueOnce(undefined);
    mockGetCurrentWallet.mockResolvedValueOnce(remaining);
    await useWalletStore.getState().deleteAccount('acc-2', {
      address: 'ADDR-acc-2',
      type: wallet.accounts[1].type,
      keyless: true,
    });
    fetch.partial(partialOf(1n));
    expect(stateOf('acc-2')).toBeUndefined();
    fetch.resolve(balanceOf(9n));
    await load;
  });

  it('is dropped after a wipe', async () => {
    const { load, fetch } = await begin();
    runWipeResets();
    fetch.partial(partialOf(1n));
    expect(stateOf('acc-1')).toBeUndefined();
    fetch.resolve(balanceOf(9n));
    await load;
    expect(stateOf('acc-1')).toBeUndefined();
  });

  it('stays under the refresh error when the load then fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { load, fetch } = await begin();
    fetch.partial(partialOf(1n));
    fetch.reject(new Error('node down'));
    await load;
    expect(stateOf('acc-1')).toMatchObject({
      balance: { amount: 1n, unresolvedAssets: 3 },
      balanceError: 'node down',
      isBalanceLoading: false,
      isBackgroundRefreshing: false,
      balanceLastUpdated: 0,
    });
  });

  it('does not feed the rekey label; the result does', async () => {
    const { load, fetch } = await begin();
    const record = jest.mocked(recordRekeyObservation);
    record.mockClear();
    fetch.partial(partialOf(1n));
    expect(record).not.toHaveBeenCalled();
    fetch.resolve(balanceOf(9n));
    await load;
    expect(record).toHaveBeenCalledTimes(1);
  });
});

describe('deleteAccount and the total across networks', () => {
  const KEY = '@voi_wallet_cross_network_totals';
  const remove = (accounts: unknown[]) => {
    mockDeleteAccount.mockResolvedValueOnce(undefined);
    mockGetCurrentWallet.mockResolvedValueOnce({ ...wallet, accounts });
    return useWalletStore.getState().deleteAccount('acc-2', {
      address: 'ADDR-acc-2',
      type: wallet.accounts[1].type,
      keyless: true,
    });
  };
  /** What the last session kept, before this one has read it. */
  beforeEach(() => {
    mockStorage[KEY] = JSON.stringify([
      ['voi-mainnet|ADDR-acc-1', 1],
      ['voi-mainnet|ADDR-acc-2', 2],
    ]);
    __relaunchCrossNetworkTotalForTests();
  });

  it('keeps it while another account has the address, then forgets it', async () => {
    await remove([wallet.accounts[0], { ...wallet.accounts[1], id: 'acc-3' }]);
    expect(mockStorage[KEY]).toContain('ADDR-acc-2');

    await remove([wallet.accounts[0]]);
    expect(JSON.parse(mockStorage[KEY])).toEqual([
      ['voi-mainnet|ADDR-acc-1', 1],
    ]);
  });

  it('a storage failure there does not fail the deletion', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockSetItem.mockRejectedValueOnce(new Error('disk full'));
    await expect(remove([wallet.accounts[0]])).resolves.toBeUndefined();
    expect(mockSetItem).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('crossNetworkTotals'),
      expect.anything()
    );
  });
});
