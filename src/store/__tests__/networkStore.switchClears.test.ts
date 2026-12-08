/**
 * A network switch forgets what the previous network showed, in the same turn:
 * every account's transaction history (with its scope and pagination), any
 * transaction load still in flight, and the claimable approvals. Home reloads
 * on the new network; nothing from the old one may land after the switch.
 */

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

const mockGetTransactionHistory = jest.fn();
const mockGetAccount = jest.fn(async (id: string) => ({
  id,
  address: `ADDR-${id}`,
  type: 'standard',
}));

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getTransactionHistory: (...args: unknown[]) =>
        mockGetTransactionHistory(...args),
      checkNetworkHealth: async () => ({
        isConnected: true,
        lastSync: 0,
        algodHeight: 1,
        indexerHealth: true,
      }),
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
jest.mock('@/utils/storage', () => ({
  AppStorage: {
    getSelectedNetwork: jest.fn(async () => null),
    saveSelectedNetwork: jest.fn(async () => {}),
  },
}));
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

import { NetworkId } from '@/types/network';
import { ALL_TRANSACTIONS_SCOPE, useWalletStore } from '../walletStore';
import { useNetworkStore } from '../networkStore';
import { useClaimableStore } from '../claimableStore';
import { useStakingStore } from '../stakingStore';

const accountState = (id: string) =>
  useWalletStore.getState().accountStates[id];

const withHistory = (id: string) => ({
  recentTransactions: [{ id: `${id}-old-tx` }] as never[],
  recentTransactionsScope: ALL_TRANSACTIONS_SCOPE,
  transactionsPagination: {
    nextToken: 'old-network-page',
    hasMore: false,
    isLoadingMore: false,
  },
  assetTransactionsPagination: {
    '42_asa': { nextToken: 'old', hasMore: true, isLoadingMore: false },
  },
  transactionsError: { scope: ALL_TRANSACTIONS_SCOPE, message: 'old error' },
  isTransactionsLoading: false,
  isLoading: false,
  lastError: null,
  balanceError: null,
  isBalanceLoading: false,
  isBackgroundRefreshing: false,
  balanceLastUpdated: 0,
  transactionsLoadScope: null,
  isEnvoiLoading: false,
});

describe('a network switch clears the previous network’s state', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockGetTransactionHistory.mockReset();
    useNetworkStore.setState({
      currentNetwork: VOI as NetworkId,
      isSwitching: false,
    });
    useWalletStore.setState({ accountStates: {}, wallet: null });
  });
  afterEach(() => jest.restoreAllMocks());

  it('empties every account’s history, scope and pagination', async () => {
    useWalletStore.setState({
      accountStates: {
        'acc-1': withHistory('acc-1'),
        'acc-2': withHistory('acc-2'),
      } as never,
    });

    await useNetworkStore.getState().switchNetworkTurn(ALGO as NetworkId);

    for (const id of ['acc-1', 'acc-2']) {
      expect(accountState(id).recentTransactions).toEqual([]);
      expect(accountState(id).recentTransactionsScope).toBeNull();
      expect(
        accountState(id).transactionsPagination?.nextToken
      ).toBeUndefined();
      expect(accountState(id).assetTransactionsPagination).toBeUndefined();
      expect(accountState(id).transactionsError).toBeNull();
      expect(accountState(id).isTransactionsLoading).toBe(false);
    }
  });

  it('commits nothing from a history load begun before the switch', async () => {
    let resolveOld!: (rows: unknown[]) => void;
    mockGetTransactionHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        })
    );
    const oldLoad = useWalletStore.getState().loadAccountTransactions('acc-1');
    // The old network's request is issued.
    while (!resolveOld) await new Promise((r) => setTimeout(r, 0));

    await useNetworkStore.getState().switchNetworkTurn(ALGO as NetworkId);

    resolveOld([{ id: 'voi-tx', txType: 'pay' }]);
    await oldLoad;

    expect(accountState('acc-1').recentTransactions).toEqual([]);
    expect(accountState('acc-1').recentTransactionsScope).toBeNull();
    expect(accountState('acc-1').isTransactionsLoading).toBe(false);
  });

  it('resets the claimable approvals and their account', async () => {
    useClaimableStore.setState({
      approvals: [{ id: 'voi-approval' }] as never,
      claimableItems: [{ id: 'voi-item' }] as never,
      itemsAccountAddress: 'ADDR-acc-1',
      currentAccountAddress: 'ADDR-acc-1',
      lastFetchedAt: { 'ADDR-acc-1': Date.now() },
    });

    await useNetworkStore.getState().switchNetworkTurn(ALGO as NetworkId);

    const claimable = useClaimableStore.getState();
    expect(claimable.approvals).toEqual([]);
    expect(claimable.claimableItems).toEqual([]);
    expect(claimable.itemsAccountAddress).toBeNull();
    expect(claimable.currentAccountAddress).toBeNull();
    expect(claimable.lastFetchedAt).toEqual({});
  });

  it('resets the staking session', async () => {
    useStakingStore.setState({
      networkId: VOI,
      listStatus: 'ready',
      validators: [{ id: 1n }] as never,
      nfdNames: { '1': 'old.algo' },
    });

    await useNetworkStore.getState().switchNetworkTurn(ALGO as NetworkId);

    const staking = useStakingStore.getState();
    expect(staking.networkId).toBeNull();
    expect(staking.listStatus).toBe('idle');
    expect(staking.validators).toEqual([]);
    expect(staking.nfdNames).toEqual({});
  });
});
