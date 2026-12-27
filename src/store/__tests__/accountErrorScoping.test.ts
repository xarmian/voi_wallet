// Balance and transaction errors must survive each other’s refreshes.

const mockGetAccountBalance = jest.fn();
const mockGetAllTransactionHistory = jest.fn();
const mockGetAssetTransactionHistory = jest.fn();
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

const history = () =>
  accountState('acc-1').transactionLists[ALL_TRANSACTIONS_SCOPE];
const assetHistory = () =>
  accountState('acc-1').transactionLists[assetTransactionsScope(42, false)];

describe('operation-scoped account errors', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    // Silenced, and asserted on below — a failed balance load must LOG.
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGetAccountBalance.mockReset();
    mockGetAllTransactionHistory.mockReset();
    mockGetAssetTransactionHistory.mockReset();
    mockGetAccount.mockClear();
    mockGetCurrentNetworkId.mockReset();
    mockGetCurrentNetworkId.mockReturnValue('voi-mainnet');
    useWalletStore.setState({ accountStates: {}, wallet: null });
  });

  it('keeps a balance failure separate from transaction history', async () => {
    mockGetAccountBalance.mockRejectedValue(new Error('algod is down'));

    await useWalletStore.getState().loadAccountBalance('acc-1', true);

    expect(accountState('acc-1').balanceError).toBe('algod is down');
    expect(accountState('acc-1').transactionLists).toEqual({});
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

  it('keeps a transaction failure separate from the balance', async () => {
    mockGetAllTransactionHistory.mockRejectedValue(
      new Error('indexer is down')
    );

    await useWalletStore.getState().loadAllTransactions('acc-1');

    expect(history().error).toEqual({
      page: false,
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
    expect(history().error?.message).toBe('indexer 503');

    mockGetAccountBalance.mockResolvedValue({});
    await useWalletStore.getState().loadAccountBalance('acc-1', true);

    expect(history().error?.message).toBe('indexer 503');
    expect(accountState('acc-1').balanceError).toBeNull();
  });

  it('clears the transaction error on a successful reload', async () => {
    mockGetAllTransactionHistory.mockRejectedValueOnce(
      new Error('indexer 503')
    );
    await useWalletStore.getState().loadAllTransactions('acc-1');
    expect(history().error?.message).toBe('indexer 503');

    mockGetAllTransactionHistory.mockResolvedValueOnce({
      transactions: [],
      nextToken: undefined,
    });
    await useWalletStore.getState().loadAllTransactions('acc-1');

    expect(history().error).toBeNull();
  });

  it('keeps an asset-history failure on the asset list', async () => {
    mockGetAssetTransactionHistory.mockRejectedValue(new Error('asset 500'));

    await useWalletStore.getState().loadAssetTransactions('acc-1', 42, false);

    expect(assetHistory().error).toEqual({
      page: false,
      message: 'asset 500',
    });
    expect(history()).toBeUndefined();
  });

  it('does not skip a load for a different resource while one is in flight', async () => {
    let resolveAsset!: (value: unknown) => void;
    mockGetAssetTransactionHistory.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAsset = resolve as (value: unknown) => void;
        })
    );
    mockGetAllTransactionHistory.mockResolvedValue({
      transactions: [{ id: 'payment' }],
      nextToken: undefined,
    });

    const assetLoad = useWalletStore
      .getState()
      .loadAssetTransactions('acc-1', 42, false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(assetHistory().isLoading).toBe(true);

    await useWalletStore.getState().loadAllTransactions('acc-1');

    // The account-wide request actually ran instead of being swallowed.
    expect(mockGetAllTransactionHistory).toHaveBeenCalledTimes(1);
    expect(history().transactions).toEqual([{ id: 'payment' }]);

    resolveAsset({ transactions: [], nextToken: undefined, hasMore: false });
    await assetLoad;
    expect(assetHistory().isLoading).toBe(false);
  });

  it('clearAccountError clears every scoped field', async () => {
    mockGetAccountBalance.mockRejectedValue(new Error('algod is down'));
    mockGetAllTransactionHistory.mockRejectedValue(
      new Error('indexer is down')
    );

    await useWalletStore.getState().loadAccountBalance('acc-1', true);
    await useWalletStore.getState().loadAllTransactions('acc-1');

    mockGetAssetTransactionHistory.mockRejectedValue(new Error('asset 500'));
    await useWalletStore.getState().loadAssetTransactions('acc-1', 42, false);
    useWalletStore.getState().clearAccountError('acc-1');

    expect(accountState('acc-1').lastError).toBeNull();
    expect(accountState('acc-1').balanceError).toBeNull();
    expect(history().error).toBeNull();
    expect(assetHistory().error).toBeNull();
  });
});
