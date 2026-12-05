// TASK-514: the wallet store after an onboarding commit, and after a failed read.
//
// 1. Trap 1 (dev lead): initialize() coalesces onto an in-flight pass. A pass
//    that started BEFORE accounts were committed reads an empty wallet, so a
//    refresh issued after the commit must not join it: it waits for it, then
//    runs a fresh pass that sees the accounts.
// 2. A failed read must not look like an empty wallet (product, TASK-514):
//    getCurrentWallet() swallows storage read errors and resolves null, so the
//    store tells "no wallet" from "could not read" with the strict probe, and
//    exposes `walletLoadFailed` so Home shows an error with Try again, never
//    Get Started, while accounts may exist. Only a load that succeeded and found
//    no wallet may show Get Started.
//
// Real walletStore; the wallet service and platform storage are faked.

const mockGetCurrentWallet = jest.fn();
const mockHasWalletWithAccountsStrict = jest.fn();

const mockGetAccount = jest.fn(async (): Promise<unknown> => null);
const mockGetAccountBalance = jest.fn(async () => ({}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountBalance: () => mockGetAccountBalance(),
      getCurrentNetworkId: () => 'voi-mainnet',
    }),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
    hasWalletWithAccountsStrict: () => mockHasWalletWithAccountsStrict(),
    getAccount: () => mockGetAccount(),
    updateAccountMetadata: jest.fn(async () => {}),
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
jest.mock('@/services/token-mapping', () => ({
  __esModule: true,
  default: {},
  TokenMappingService: {},
}));
jest.mock('@/services/network/multi-network', () => ({
  MultiNetworkBalanceService: {},
}));
jest.mock('@/services/notifications', () => ({
  notificationService: {},
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));
jest.mock('@/services/realtime', () => ({ realtimeService: {} }));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiGet: jest.fn(async () => []),
    multiSet: jest.fn(async () => {}),
  },
}));

import { clearWalletUICache, useWalletStore } from '../walletStore';
import type { Wallet } from '@/types/wallet';

function walletWith(ids: string[]): Wallet {
  return {
    id: 'w',
    version: '1',
    createdAt: '2026-11-05T00:00:00.000Z',
    activeAccountId: ids[0],
    accounts: ids.map((id) => ({
      id,
      address: `ADDR-${id}`,
      publicKey: '00',
      type: 'standard',
      label: id,
      isHidden: false,
      createdAt: '2026-11-05T00:00:00.000Z',
    })),
    settings: {},
  } as unknown as Wallet;
}

const store = () => useWalletStore.getState();

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockGetCurrentWallet.mockReset();
  mockHasWalletWithAccountsStrict.mockReset();
  mockGetAccount.mockReset();
  mockGetAccount.mockResolvedValue(null);
  mockGetAccountBalance.mockReset();
  mockGetAccountBalance.mockResolvedValue({});
  clearWalletUICache();
  useWalletStore.setState({
    wallet: null,
    isInitialized: false,
    isLoading: false,
    lastError: null,
    walletLoadFailed: false,
    walletLoadFailures: 0,
  } as never);
});

describe('TASK-514: a refresh after the commit never joins an init that started before it', () => {
  it('an init in flight when the commit lands reads empty; refresh() waits for it and then sees the accounts', async () => {
    let finishStaleRead: (w: Wallet | null) => void = () => {};
    // First pass: started before the commit, still reading when the commit lands.
    mockGetCurrentWallet.mockImplementationOnce(
      () => new Promise<Wallet | null>((resolve) => (finishStaleRead = resolve))
    );
    mockHasWalletWithAccountsStrict.mockResolvedValue(false);
    const stale = store().initialize();

    // The restore commits the accounts and the caller asks for a refresh.
    mockGetCurrentWallet.mockResolvedValue(walletWith(['a', 'b']));
    const refreshed = store().refresh();

    // The stale pass finishes with the empty wallet it read before the commit.
    finishStaleRead(null);
    await stale;
    await refreshed;

    expect(store().wallet?.accounts.map((a) => a.id)).toEqual(['a', 'b']);
    expect(store().isInitialized).toBe(true);
    expect(store().walletLoadFailed).toBe(false);
  });

  it('a second initialize() call while one is in flight still joins it (the cold-start coalescing stays)', async () => {
    let finish: (w: Wallet | null) => void = () => {};
    mockGetCurrentWallet.mockImplementationOnce(
      () => new Promise<Wallet | null>((resolve) => (finish = resolve))
    );
    mockHasWalletWithAccountsStrict.mockResolvedValue(false);
    const first = store().initialize();
    const second = store().initialize();
    finish(walletWith(['a']));
    await Promise.all([first, second]);
    expect(mockGetCurrentWallet).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-514: a failed read is not an empty wallet', () => {
  it('a genuine empty wallet (the read succeeded and found nothing) is loaded, not failed: Get Started may show', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);
    mockHasWalletWithAccountsStrict.mockResolvedValue(false);
    await store().initialize();
    expect(store().isInitialized).toBe(true);
    expect(store().wallet).toBeNull();
    expect(store().walletLoadFailed).toBe(false);
  });

  it('getCurrentWallet swallowed a read failure and returned null, but accounts exist: the load failed', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);
    mockHasWalletWithAccountsStrict.mockResolvedValue(true);
    await store().initialize();
    expect(store().wallet).toBeNull();
    expect(store().walletLoadFailed).toBe(true);
  });

  it('the strict probe itself cannot read: the load failed, never "no wallet"', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);
    mockHasWalletWithAccountsStrict.mockRejectedValue(new Error('keychain'));
    await store().initialize();
    expect(store().wallet).toBeNull();
    expect(store().walletLoadFailed).toBe(true);
  });

  it('getCurrentWallet rejects (the catch branch): the load failed and the error is kept', async () => {
    mockGetCurrentWallet.mockRejectedValue(new Error('read exploded'));
    await store().initialize();
    expect(store().walletLoadFailed).toBe(true);
    expect(store().lastError).toBe('read exploded');
    expect(store().isInitialized).toBe(true);
  });

  it('a wallet whose accounts is not an array throws inside initialize: the load failed', async () => {
    mockGetCurrentWallet.mockResolvedValue({ id: 'w', accounts: {} });
    await store().initialize();
    expect(store().wallet).toBeNull();
    expect(store().walletLoadFailed).toBe(true);
  });

  it('a successful load clears the failure, and Try again (refresh) recovers from it', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);
    mockHasWalletWithAccountsStrict.mockResolvedValue(true);
    await store().initialize();
    expect(store().walletLoadFailed).toBe(true);

    mockGetCurrentWallet.mockResolvedValue(walletWith(['a']));
    await store().refresh();
    expect(store().walletLoadFailed).toBe(false);
    expect(store().wallet?.accounts).toHaveLength(1);
  });

  it('a failed load followed by a genuine-empty load clears the failure (Get Started is allowed again)', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);
    mockHasWalletWithAccountsStrict.mockResolvedValue(true);
    await store().initialize();
    expect(store().walletLoadFailed).toBe(true);

    mockHasWalletWithAccountsStrict.mockResolvedValue(false);
    await store().refresh();
    expect(store().walletLoadFailed).toBe(false);
    expect(store().wallet).toBeNull();
  });

  it('a load that finds a wallet never probes (no extra read on the normal cold start)', async () => {
    mockGetCurrentWallet.mockResolvedValue(walletWith(['a']));
    await store().initialize();
    expect(mockHasWalletWithAccountsStrict).not.toHaveBeenCalled();
    expect(store().walletLoadFailed).toBe(false);
  });
});

describe('TASK-514: the failure counter and what does NOT count as a failed wallet read', () => {
  it('every failed load adds one to walletLoadFailures; a successful load leaves it alone and clears walletLoadFailed', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);
    mockHasWalletWithAccountsStrict.mockResolvedValue(true);
    await store().initialize();
    expect(store().walletLoadFailures).toBe(1);
    await store().refresh();
    expect(store().walletLoadFailures).toBe(2);
    expect(store().walletLoadFailed).toBe(true);

    mockGetCurrentWallet.mockResolvedValue(walletWith(['a']));
    await store().refresh();
    expect(store().walletLoadFailed).toBe(false);
    expect(store().walletLoadFailures).toBe(2);

    // The next failure is a NEW failure: the count moves on again.
    mockGetCurrentWallet.mockRejectedValue(new Error('again'));
    await store().refresh();
    expect(store().walletLoadFailures).toBe(3);
  });

  it('a failed load over an older wallet keeps that wallet in the store (and flags the failure)', async () => {
    mockGetCurrentWallet.mockResolvedValue(walletWith(['a']));
    await store().initialize();
    mockGetCurrentWallet.mockResolvedValue(null);
    mockHasWalletWithAccountsStrict.mockResolvedValue(true);
    await store().refresh();
    expect(store().wallet?.accounts.map((x) => x.id)).toEqual(['a']);
    expect(store().walletLoadFailed).toBe(true);
  });

  it('a balance or network failure is never a failed wallet read', async () => {
    mockGetCurrentWallet.mockResolvedValue(walletWith(['a']));
    await store().initialize();
    // The account resolves, so the balance fetch itself is what rejects: a null
    // account would throw on `account.address` before the fetch is reached, and
    // the test could not tell a network failure from a missing account.
    mockGetAccount.mockResolvedValue({ address: 'ADDR-a' });
    mockGetAccountBalance.mockRejectedValue(new Error('network down'));

    await store().loadAccountBalance('a', true);

    expect(mockGetAccountBalance).toHaveBeenCalledTimes(1);
    expect(store().accountStates['a']?.balanceError).toBeTruthy();
    expect(store().walletLoadFailed).toBe(false);
    expect(store().walletLoadFailures).toBe(0);
  });
});

describe('TASK-469: the strict probe is bounded', () => {
  it('a probe that never settles counts as a failed load after 5 s, so an awaited refresh finishes', async () => {
    jest.useFakeTimers();
    try {
      mockGetCurrentWallet.mockResolvedValue(null);
      mockHasWalletWithAccountsStrict.mockImplementation(
        () => new Promise<boolean>(() => {})
      );
      let settled = false;
      const refreshed = store()
        .refresh()
        .then(() => {
          settled = true;
        });
      await jest.advanceTimersByTimeAsync(4900);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(200);
      await refreshed;
      expect(settled).toBe(true);
      expect(store().isInitialized).toBe(true);
      expect(store().walletLoadFailed).toBe(true);
      expect(store().isLoading).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('TASK-492: a wipe resets the wallet store without persisting', () => {
  it('the wallet and every account state are cleared', async () => {
    const { runWipeResets } = require('@/services/wipe/gate');
    mockGetCurrentWallet.mockResolvedValue(walletWith(['a', 'b']));
    await store().initialize();
    expect(Object.keys(store().accountStates)).toEqual(['a', 'b']);
    runWipeResets();
    expect(store().wallet).toBeNull();
    expect(store().accountStates).toEqual({});
    expect(store().isInitialized).toBe(false);
    expect(store().walletLoadFailed).toBe(false);
  });

  it('a load in flight when the wipe starts does not install the previous wallet', async () => {
    const { runWipeResets } = require('@/services/wipe/gate');
    let finish: (w: Wallet | null) => void = () => {};
    mockGetCurrentWallet.mockImplementationOnce(
      () => new Promise<Wallet | null>((resolve) => (finish = resolve))
    );
    const loading = store().initialize();
    runWipeResets();
    finish(walletWith(['a']));
    await loading;
    expect(store().wallet).toBeNull();
    expect(store().accountStates).toEqual({});
  });

  it('a load started during the wipe does not install the previous wallet', async () => {
    const gate = require('@/services/wipe/gate');
    gate.openWipeWindow();
    try {
      gate.runWipeResets();
      // The wipe has not deleted the wallet blob yet: this read still finds it.
      mockGetCurrentWallet.mockResolvedValueOnce(walletWith(['a']));
      await store().initialize();
      expect(store().wallet).toBeNull();
      expect(store().isInitialized).toBe(false);
      expect(store().isLoading).toBe(false);
    } finally {
      gate.closeWipeWindow();
    }
  });

  it('a load whose read fails during the wipe leaves the reset store alone', async () => {
    const { runWipeResets } = require('@/services/wipe/gate');
    let fail: (e: Error) => void = () => {};
    mockGetCurrentWallet.mockImplementationOnce(
      () => new Promise<Wallet | null>((_, reject) => (fail = reject))
    );
    const loading = store().initialize();
    runWipeResets();
    fail(new Error('read failed'));
    await loading;
    expect(store().walletLoadFailed).toBe(false);
    expect(store().walletLoadFailures).toBe(0);
    expect(store().isInitialized).toBe(false);
  });

  it('a call after the wipe runs a fresh pass instead of joining the one that read the previous wallet', async () => {
    const { runWipeResets } = require('@/services/wipe/gate');
    let finishStale: (w: Wallet | null) => void = () => {};
    mockGetCurrentWallet.mockImplementationOnce(
      () => new Promise<Wallet | null>((resolve) => (finishStale = resolve))
    );
    const stale = store().initialize();
    runWipeResets();
    mockGetCurrentWallet.mockResolvedValueOnce(walletWith(['new']));
    const fresh = store().initialize();
    await fresh;
    expect(mockGetCurrentWallet).toHaveBeenCalledTimes(2);
    expect(store().wallet?.accounts.map((a) => a.id)).toEqual(['new']);
    finishStale(walletWith(['old']));
    await stale;
    expect(store().wallet?.accounts.map((a) => a.id)).toEqual(['new']);
  });

  it('a load begun after the wipe ends installs the wallet normally', async () => {
    const gate = require('@/services/wipe/gate');
    gate.openWipeWindow();
    gate.runWipeResets();
    gate.closeWipeWindow();
    mockGetCurrentWallet.mockResolvedValueOnce(walletWith(['a']));
    await store().initialize();
    expect(store().wallet?.accounts.map((a) => a.id)).toEqual(['a']);
    expect(store().isInitialized).toBe(true);
  });
});
