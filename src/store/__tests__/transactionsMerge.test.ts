import type { TransactionInfo } from '@/types/wallet';
import {
  ALL_TRANSACTIONS_SCOPE,
  assetTransactionsScope,
  useWalletStore,
} from '../walletStore';

const mockHome = jest.fn();
const mockAll = jest.fn();
const mockAsset = jest.fn();
const resolveAccount = async (id: string) => ({
  id,
  address: 'ADDR',
  type: 'standard',
});
const mockGetAccount = jest.fn(resolveAccount);
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getTransactionHistory: mockHome,
      getAllTransactionHistory: mockAll,
      getAssetTransactionHistory: mockAsset,
      getCurrentNetworkId: () => 'voi-mainnet',
    }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAccount: (id: string) => mockGetAccount(id),
  },
}));
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/envoi', () => ({
  getEnvoi: () => null,
  EnvoiService: { forNetwork: () => null },
}));
jest.mock('@/services/mimir', () => ({ MimirApiService: {} }));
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

const accountId = 'acc-1';
const assetScope = assetTransactionsScope(42, false);
const account = () => useWalletStore.getState().accountStates[accountId];
const loadHome = () =>
  useWalletStore.getState().loadAccountTransactions(accountId);
const loadAll = () => useWalletStore.getState().loadAllTransactions(accountId);
const loadAsset = () =>
  useWalletStore.getState().loadAssetTransactions(accountId, 42, false);

function tx(id: string, timestamp: number): TransactionInfo {
  return {
    id,
    timestamp,
    from: 'sender',
    to: 'receiver',
    type: 'payment',
    amount: 1,
    fee: 1,
  };
}

const a = tx('A', 3);
const b = tx('B', 2);
const c = tx('C', 1);
const n = tx('N', 5);
const page = (transactions: TransactionInfo[], nextToken?: string) => ({
  transactions,
  nextToken,
  hasMore: !!nextToken,
});

function deferPage(fetchPage: jest.Mock) {
  let resolve!: (result: ReturnType<typeof page>) => void;
  const pending = new Promise<ReturnType<typeof page>>((done) => {
    resolve = done;
  });
  fetchPage.mockReturnValueOnce(pending);
  return resolve;
}

function replaceList(
  recentTransactions: TransactionInfo[],
  recentTransactionsScope: string
) {
  useWalletStore.setState({
    accountStates: {
      [accountId]: {
        ...account(),
        recentTransactions,
        recentTransactionsScope,
      },
    },
  });
}

beforeEach(() => {
  useWalletStore.setState({ accountStates: {}, wallet: null });
  mockHome.mockResolvedValue([a, b]);
  mockAll.mockResolvedValue(page([a, b], 'old'));
  mockAsset.mockResolvedValue(page([a, b], 'old'));
});

describe.each([
  {
    scope: ALL_TRANSACTIONS_SCOPE,
    otherScope: assetScope,
    seed: loadHome,
    fetchPage: mockAll,
    fullLoad: loadAll,
    loadMore: () => useWalletStore.getState().loadMoreTransactions(accountId),
    pagination: () => account().transactionsPagination,
  },
  {
    scope: assetScope,
    otherScope: ALL_TRANSACTIONS_SCOPE,
    seed: loadAsset,
    fetchPage: mockAsset,
    fullLoad: loadAsset,
    loadMore: () =>
      useWalletStore.getState().loadMoreAssetTransactions(accountId, 42, false),
    pagination: () => account().assetTransactionsPagination?.[assetScope],
  },
])(
  '$scope pagination',
  ({ scope, otherScope, seed, fetchPage, fullLoad, loadMore, pagination }) => {
    beforeEach(async () => {
      await seed();
      fetchPage.mockClear();
    });

    it('leaves a pending full load in control of the list', async () => {
      const resolve = deferPage(fetchPage);
      const pending = fullLoad();
      await Promise.resolve();
      expect(account().isTransactionsLoading).toBe(true);
      await loadMore();
      resolve(page([n, c], 'new'));
      await pending;
      expect(fetchPage).toHaveBeenCalledTimes(1);
      expect(account().recentTransactions).toEqual([n, c]);
      expect(pagination()?.nextToken).toBe('new');
      expect(account().isTransactionsLoading).toBe(false);
    });

    it('leaves a full load in control while it is still resolving the account', async () => {
      let releaseAccount!: () => void;
      mockGetAccount.mockImplementationOnce(
        (id: string) =>
          new Promise((done) => {
            releaseAccount = () => done(resolveAccount(id));
          })
      );
      fetchPage.mockResolvedValueOnce(page([n, c], 'new'));
      const pending = fullLoad();
      await Promise.resolve();
      expect(account().isTransactionsLoading).toBe(false);
      await loadMore();
      releaseAccount();
      await pending;
      expect(fetchPage).toHaveBeenCalledTimes(1);
      expect(account().recentTransactions).toEqual([n, c]);
      expect(pagination()?.nextToken).toBe('new');
    });

    it('lets pages load after a full load fails to resolve the account', async () => {
      mockGetAccount.mockRejectedValueOnce(new Error('lookup failed'));
      await fullLoad();
      expect(account().isTransactionsLoading).toBe(false);
      fetchPage.mockResolvedValueOnce(page([c], 'next'));
      await loadMore();
      expect(fetchPage).toHaveBeenCalledTimes(1);
      expect(account().recentTransactions).toEqual([a, b, c]);
    });

    it('deduplicates overlapping pages and places newer rows first', async () => {
      fetchPage.mockResolvedValueOnce(page([n, a, c]));
      await loadMore();
      expect(account().recentTransactions).toEqual([n, a, b, c]);
      expect(pagination()).toMatchObject({
        hasMore: false,
        isLoadingMore: false,
      });
    });

    it('merges into the current list when it changes during the fetch', async () => {
      const resolve = deferPage(fetchPage);
      const pending = loadMore();
      await Promise.resolve();
      expect(pagination()?.isLoadingMore).toBe(true);
      replaceList([n, b], scope);
      resolve(page([c]));
      await pending;
      expect(account().recentTransactions).toEqual([n, b, c]);
    });

    it('drops the page and only clears its loading flag after a scope change', async () => {
      const before = pagination();
      const resolve = deferPage(fetchPage);
      const pending = loadMore();
      await Promise.resolve();
      expect(pagination()?.isLoadingMore).toBe(true);
      replaceList([n], otherScope);
      resolve(page([c], 'unrelated'));
      await pending;
      expect(account().recentTransactionsScope).toBe(otherScope);
      expect(account().recentTransactions).toEqual([n]);
      expect(pagination()).toStrictEqual(before);
    });
  }
);

it('discards the previous pagination token when Home replaces the list', async () => {
  await loadAll();
  expect(account().transactionsPagination?.nextToken).toBe('old');
  await loadHome();
  expect(account().transactionsPagination).toStrictEqual({
    hasMore: true,
    isLoadingMore: false,
  });
});
