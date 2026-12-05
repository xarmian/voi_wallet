// TASK-40 / U-03: per-account errors must be OPERATION-SCOPED.
//
// `lastError` was written in ~20 places and read by nothing. Simply reading it
// would not have worked either: every loader clears it on start, so a balance
// refresh landing after a failed transaction fetch would erase the transaction
// error and the history screen would silently fall back to its "No
// Transactions" empty state — the exact defect this task fixes. These tests pin
// the scoping: a balance failure must not look like a transaction failure, and
// neither must be erased by the other's success.
//
// The heavy service graph is mocked; only the two dependencies these loaders
// drive (NetworkService + MultiAccountWalletService) carry behavior.

const mockGetAccountBalance = jest.fn();
const mockGetTransactionHistory = jest.fn();
const mockGetAllTransactionHistory = jest.fn();
const mockGetAssetTransactionHistory = jest.fn();
const mockGetAggregatedBalance = jest.fn();
const mockGetCurrentNetworkId = jest.fn(() => 'voi-mainnet');
const mockGetAccount = jest.fn(async (id: string) => ({
  id,
  address: `ADDR-${id}`,
  type: 'standard',
}));

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountBalance: (...args: unknown[]) => mockGetAccountBalance(...args),
      getTransactionHistory: (...args: unknown[]) =>
        mockGetTransactionHistory(...args),
      getAllTransactionHistory: (...args: unknown[]) =>
        mockGetAllTransactionHistory(...args),
      getAssetTransactionHistory: (...args: unknown[]) =>
        mockGetAssetTransactionHistory(...args),
      getCurrentNetworkId: () => mockGetCurrentNetworkId(),
    }),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAccount: (id: string) => mockGetAccount(id),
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
  MultiNetworkBalanceService: {
    getAggregatedBalance: (...args: unknown[]) =>
      mockGetAggregatedBalance(...args),
  },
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

import {
  ALL_TRANSACTIONS_SCOPE,
  assetTransactionsScope,
  useWalletStore,
} from '../walletStore';

const accountState = (id: string) =>
  useWalletStore.getState().accountStates[id];

describe('operation-scoped account errors (TASK-40)', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    // Silenced, and asserted on below — a failed balance load must LOG.
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGetAccountBalance.mockReset();
    mockGetTransactionHistory.mockReset();
    mockGetAllTransactionHistory.mockReset();
    mockGetAssetTransactionHistory.mockReset();
    mockGetAggregatedBalance.mockReset();
    mockGetAccount.mockClear();
    mockGetCurrentNetworkId.mockReset();
    mockGetCurrentNetworkId.mockReturnValue('voi-mainnet');
    useWalletStore.setState({ accountStates: {}, wallet: null });
  });

  it('records a balance failure under balanceError, not transactionsError', async () => {
    mockGetAccountBalance.mockRejectedValue(new Error('algod is down'));

    await useWalletStore.getState().loadAccountBalance('acc-1', true);

    expect(accountState('acc-1').balanceError).toBe('algod is down');
    expect(accountState('acc-1').transactionsError).toBeNull();
  });

  it('logs a balance failure instead of swallowing it', async () => {
    // The catch wrote balanceError and nothing else — no console output. Every
    // screen that does not render balanceError (SwapScreen among them) was left
    // with a permanently balance-less account and no trace of why, which is
    // what forced this bug onto a device to be found at all.
    mockGetAccountBalance.mockRejectedValue(new Error('algod is down'));

    await useWalletStore.getState().loadAccountBalance('acc-1', true);

    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('acc-1'),
      // TASK-290: the error is logged as its redacted message string.
      expect.stringContaining('algod is down')
    );
  });

  it('records a transaction failure under transactionsError, not balanceError', async () => {
    mockGetTransactionHistory.mockRejectedValue(new Error('indexer is down'));

    await useWalletStore.getState().loadAccountTransactions('acc-1');

    expect(accountState('acc-1').transactionsError).toEqual({
      scope: ALL_TRANSACTIONS_SCOPE,
      message: 'indexer is down',
    });
    expect(accountState('acc-1').balanceError).toBeNull();
  });

  it('does not let a successful balance refresh erase a transaction failure', async () => {
    // The regression that makes `lastError` unusable for this: the history
    // screen would drop back to "No Transactions" as soon as a balance poll
    // landed, even though the history fetch had genuinely failed.
    mockGetAllTransactionHistory.mockRejectedValue(new Error('indexer 503'));
    await useWalletStore.getState().loadAllTransactions('acc-1');
    expect(accountState('acc-1').transactionsError?.message).toBe(
      'indexer 503'
    );

    mockGetAccountBalance.mockResolvedValue({});
    await useWalletStore.getState().loadAccountBalance('acc-1', true);

    expect(accountState('acc-1').transactionsError?.message).toBe(
      'indexer 503'
    );
    expect(accountState('acc-1').balanceError).toBeNull();
  });

  it('clears the transaction error on a successful reload', async () => {
    mockGetAllTransactionHistory.mockRejectedValueOnce(
      new Error('indexer 503')
    );
    await useWalletStore.getState().loadAllTransactions('acc-1');
    expect(accountState('acc-1').transactionsError?.message).toBe(
      'indexer 503'
    );

    mockGetAllTransactionHistory.mockResolvedValueOnce({
      transactions: [],
      nextToken: undefined,
    });
    await useWalletStore.getState().loadAllTransactions('acc-1');

    expect(accountState('acc-1').transactionsError).toBeNull();
  });

  it('tags an asset-history failure with the asset scope, not the account-wide one', async () => {
    // Both loaders write into the SAME `recentTransactions` array and the same
    // error field, so without a scope tag an asset failure would render as the
    // full-history screen's failure (and vice versa).
    mockGetAssetTransactionHistory.mockRejectedValue(new Error('asset 500'));

    await useWalletStore.getState().loadAssetTransactions('acc-1', 42, false);

    expect(accountState('acc-1').transactionsError).toEqual({
      scope: assetTransactionsScope(42, false),
      message: 'asset 500',
    });
    expect(accountState('acc-1').transactionsError?.scope).not.toBe(
      ALL_TRANSACTIONS_SCOPE
    );
  });

  it('tags the shared transaction array with the resource it holds', async () => {
    // AssetDetailScreen and TransactionHistoryScreen read the SAME array; the
    // tag is what lets each tell whether the rows are actually theirs.
    mockGetAllTransactionHistory.mockResolvedValue({
      transactions: [{ id: 'a' }],
      nextToken: undefined,
    });
    await useWalletStore.getState().loadAllTransactions('acc-1');
    expect(accountState('acc-1').recentTransactionsScope).toBe(
      ALL_TRANSACTIONS_SCOPE
    );

    mockGetAssetTransactionHistory.mockResolvedValue({
      transactions: [{ id: 'b' }],
      nextToken: undefined,
      hasMore: false,
    });
    await useWalletStore.getState().loadAssetTransactions('acc-1', 42, false);
    expect(accountState('acc-1').recentTransactionsScope).toBe(
      assetTransactionsScope(42, false)
    );
  });

  it('does not skip a load for a DIFFERENT resource that is already in flight', async () => {
    // The skip guard dedupes identical requests. Skipping a different scope
    // would mean that screen never fetches at all, and — since the shared array
    // is scope-gated on read — it would sit on a permanent false empty state.
    let resolveAsset!: (value: unknown) => void;
    mockGetAssetTransactionHistory.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAsset = resolve as (value: unknown) => void;
        })
    );
    mockGetAllTransactionHistory.mockResolvedValue({
      transactions: [],
      nextToken: undefined,
    });

    const assetLoad = useWalletStore
      .getState()
      .loadAssetTransactions('acc-1', 42, false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(accountState('acc-1').isTransactionsLoading).toBe(true);

    await useWalletStore.getState().loadAllTransactions('acc-1');

    // The account-wide request actually ran instead of being swallowed.
    expect(mockGetAllTransactionHistory).toHaveBeenCalledTimes(1);
    expect(accountState('acc-1').recentTransactionsScope).toBe(
      ALL_TRANSACTIONS_SCOPE
    );

    resolveAsset({ transactions: [], nextToken: undefined, hasMore: false });
    await assetLoad;
  });

  it('drops a stale response so it cannot overwrite a newer scope', async () => {
    // Both scopes write the SAME array, so the last response used to win
    // regardless of which view the user is actually on.
    let resolveAll!: (value: unknown) => void;
    mockGetAllTransactionHistory.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAll = resolve as (value: unknown) => void;
        })
    );
    mockGetAssetTransactionHistory.mockResolvedValue({
      transactions: [{ id: 'asset-1' }],
      nextToken: undefined,
      hasMore: false,
    });

    // Account-wide load starts first and is still in flight...
    const allLoad = useWalletStore.getState().loadAllTransactions('acc-1');
    await new Promise((resolve) => setTimeout(resolve, 0));

    // ...then the user opens an asset, whose load supersedes it and completes.
    await useWalletStore.getState().loadAssetTransactions('acc-1', 42, false);
    expect(accountState('acc-1').recentTransactionsScope).toBe(
      assetTransactionsScope(42, false)
    );

    // The older account-wide response lands last and must be discarded.
    resolveAll({ transactions: [{ id: 'all-1' }], nextToken: undefined });
    await allLoad;

    expect(accountState('acc-1').recentTransactionsScope).toBe(
      assetTransactionsScope(42, false)
    );
    expect(accountState('acc-1').recentTransactions).toEqual([
      { id: 'asset-1' },
    ]);
  });

  it('does not let a stale multi-network failure overwrite a newer success', async () => {
    // Retry and pull-to-refresh both force a load, so two can overlap. An older
    // failure landing last must not replace fresh balances with an error banner.
    let rejectFirst!: (reason: unknown) => void;
    mockGetAggregatedBalance
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          })
      )
      .mockResolvedValueOnce({ address: 'ADDR-acc-1', assets: [] });

    // Non-empty so the loader does not detour through loadTokenMappings.
    useWalletStore.setState({ tokenMappings: [{} as never] });

    const first = useWalletStore
      .getState()
      .loadMultiNetworkBalance('acc-1', true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    await useWalletStore.getState().loadMultiNetworkBalance('acc-1', true);
    expect(accountState('acc-1').multiNetworkBalance).toBeDefined();

    rejectFirst(new Error('aggregate 500'));
    await first;

    expect(accountState('acc-1').multiNetworkBalanceError).toBeNull();
    expect(accountState('acc-1').multiNetworkBalance).toBeDefined();
  });

  it('does not strand the spinner when a superseded request resumes late', async () => {
    // A stale request that re-raises `isTransactionsLoading` after a newer one
    // finished would leave the list spinning forever, because its own response
    // is (correctly) discarded further down.
    let releaseAccount!: () => void;
    mockGetAccount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseAccount = () =>
            resolve({ id: 'acc-1', address: 'ADDR-acc-1', type: 'standard' });
        })
    );
    mockGetAssetTransactionHistory.mockResolvedValue({
      transactions: [{ id: 'asset-1' }],
      nextToken: undefined,
      hasMore: false,
    });
    mockGetAllTransactionHistory.mockResolvedValue({
      transactions: [],
      nextToken: undefined,
    });

    // Account-wide request is parked inside getAccount...
    const allLoad = useWalletStore.getState().loadAllTransactions('acc-1');
    await new Promise((resolve) => setTimeout(resolve, 0));

    // ...a newer asset request supersedes it and completes.
    await useWalletStore.getState().loadAssetTransactions('acc-1', 42, false);
    expect(accountState('acc-1').isTransactionsLoading).toBe(false);

    // The stale request resumes and must write nothing at all.
    releaseAccount();
    await allLoad;

    expect(accountState('acc-1').isTransactionsLoading).toBe(false);
    expect(accountState('acc-1').recentTransactionsScope).toBe(
      assetTransactionsScope(42, false)
    );
  });

  it('clearAccountError clears every scoped field', async () => {
    mockGetAccountBalance.mockRejectedValue(new Error('algod is down'));
    mockGetTransactionHistory.mockRejectedValue(new Error('indexer is down'));

    await useWalletStore.getState().loadAccountBalance('acc-1', true);
    await useWalletStore.getState().loadAccountTransactions('acc-1');

    useWalletStore.getState().clearAccountError('acc-1');

    expect(accountState('acc-1').lastError).toBeNull();
    expect(accountState('acc-1').balanceError).toBeNull();
    expect(accountState('acc-1').transactionsError).toBeNull();
    expect(accountState('acc-1').multiNetworkBalanceError).toBeNull();
  });
});
