import type { TransactionInfo } from '@/types/wallet';
import {
  ALL_TRANSACTIONS_SCOPE,
  assetTransactionsScope,
  useWalletStore,
} from '../walletStore';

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

function replaceList(transactions: TransactionInfo[], scope: string) {
  const { transactionLists } = account();
  useWalletStore.setState({
    accountStates: {
      [accountId]: {
        ...account(),
        transactionLists: {
          ...transactionLists,
          [scope]: { ...transactionLists[scope], transactions },
        },
      },
    },
  });
}

beforeEach(() => {
  useWalletStore.setState({ accountStates: {}, wallet: null });
  mockAll.mockResolvedValue(page([a, b], 'old'));
  mockAsset.mockResolvedValue(page([a, b], 'old'));
});

it('leaves loaded history pages alone when Home preloads the account', async () => {
  await loadAll();
  mockAll.mockResolvedValueOnce(page([c]));
  await useWalletStore.getState().loadMoreTransactions(accountId);
  mockAll.mockClear();

  await useWalletStore.getState().preloadAllTransactions(accountId);

  expect(mockAll).not.toHaveBeenCalled();
  expect(
    account().transactionLists[ALL_TRANSACTIONS_SCOPE].transactions
  ).toEqual([a, b, c]);
});

describe.each([
  {
    scope: ALL_TRANSACTIONS_SCOPE,
    fetchPage: mockAll,
    fullLoad: loadAll,
    loadMore: () => useWalletStore.getState().loadMoreTransactions(accountId),
  },
  {
    scope: assetScope,
    fetchPage: mockAsset,
    fullLoad: loadAsset,
    loadMore: () =>
      useWalletStore.getState().loadMoreAssetTransactions(accountId, 42, false),
  },
])('$scope pagination', ({ scope, fetchPage, fullLoad, loadMore }) => {
  const list = () => account().transactionLists[scope];

  beforeEach(async () => {
    await fullLoad();
    fetchPage.mockClear();
  });

  it('leaves a pending full load in control of the list', async () => {
    const resolve = deferPage(fetchPage);
    const pending = fullLoad();
    await Promise.resolve();
    expect(list().isLoading).toBe(true);
    await loadMore();
    resolve(page([n, c], 'new'));
    await pending;
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(list().transactions).toEqual([n, c]);
    expect(list().nextToken).toBe('new');
    expect(list().isLoading).toBe(false);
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
    expect(list().isLoading).toBe(true);
    await loadMore();
    releaseAccount();
    await pending;
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(list().transactions).toEqual([n, c]);
    expect(list().nextToken).toBe('new');
  });

  it('lets pages load after a full load fails to resolve the account', async () => {
    mockGetAccount.mockRejectedValueOnce(new Error('lookup failed'));
    await fullLoad();
    expect(list().isLoading).toBe(false);
    fetchPage.mockResolvedValueOnce(page([c], 'next'));
    await loadMore();
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(list().transactions).toEqual([a, b, c]);
  });

  it('deduplicates overlapping pages and places newer rows first', async () => {
    fetchPage.mockResolvedValueOnce(page([n, a, c]));
    await loadMore();
    expect(list().transactions).toEqual([n, a, b, c]);
    expect(list()).toMatchObject({
      hasMore: false,
      isLoadingMore: false,
    });
  });

  it('merges into the current list when it changes during the fetch', async () => {
    const resolve = deferPage(fetchPage);
    const pending = loadMore();
    expect(list().isLoadingMore).toBe(true);
    await Promise.resolve();
    replaceList([n, b], scope);
    resolve(page([c]));
    await pending;
    expect(list().transactions).toEqual([n, b, c]);
  });
});
