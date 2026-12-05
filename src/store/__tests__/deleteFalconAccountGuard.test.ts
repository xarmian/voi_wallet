/**
 * The service owns the post-quantum deletion guard for every caller. The store
 * passes the expected record and surfaces service refusals without deleting.
 * The heavy service graph is mocked as the sibling walletStore specs do.
 */
const mockDeleted = jest.fn((_id: string) => {});
const mockDeleteAccount = jest.fn(async (id: string, _expected: unknown) => {
  mockDeleted(id);
});
const mockGetCurrentWallet = jest.fn(async () => ({
  id: 'wallet-1',
  accounts: [] as unknown[],
}));
const mockUnsubscribeAccount = jest.fn(async (_address: string) => true);
const mockGetDeviceId = jest.fn((): string | null => 'device-1');
const mockRemoveAddress = jest.fn();

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getCurrentNetworkId: () => 'voi-mainnet',
    }),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    deleteAccount: (...args: Parameters<typeof mockDeleteAccount>) =>
      mockDeleteAccount(...args),
    getCurrentWallet: () => mockGetCurrentWallet(),
    getAccount: jest.fn(async () => null),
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
  MultiNetworkBalanceService: { getAggregatedBalance: jest.fn() },
}));

jest.mock('@/services/notifications', () => ({
  notificationService: {
    getDeviceId: () => mockGetDeviceId(),
    unsubscribeAccount: (address: string) => mockUnsubscribeAccount(address),
  },
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));

jest.mock('@/services/realtime', () => ({
  realtimeService: {
    addAddress: jest.fn(),
    removeAddress: (address: string) => mockRemoveAddress(address),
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

import { useWalletStore } from '../walletStore';
import { AccountType } from '@/types/wallet';

const ADDRESS = 'P'.repeat(58);
const FALCON = { address: ADDRESS, type: AccountType.FALCON, keyless: false };

beforeEach(() => {
  mockDeleteAccount.mockReset();
  mockDeleteAccount.mockImplementation(async (id) => {
    mockDeleted(id);
  });
  mockDeleted.mockClear();
  useWalletStore.setState({
    wallet: {
      accounts: [{ id: 'pq', address: ADDRESS, type: AccountType.FALCON }],
    } as never,
    accountStates: {},
  });
});

it('surfaces a service refusal without deleting', async () => {
  const message =
    'This post-quantum key signs for Savings (ABCDEF...WXYZ) on Voi.';
  const refusal = new Error(message);
  mockDeleteAccount.mockRejectedValue(refusal);
  await expect(
    useWalletStore.getState().deleteAccount('pq', FALCON)
  ).rejects.toBe(refusal);
  expect(useWalletStore.getState().lastError).toBe(message);
  expect(useWalletStore.getState().isLoading).toBe(false);
  expect(mockDeleted).not.toHaveBeenCalled();
});

it('calls the service with only the account id and expected record', async () => {
  await useWalletStore.getState().deleteAccount('pq', FALCON);
  expect(mockDeleteAccount).toHaveBeenCalledWith('pq', FALCON);
  expect(mockDeleted).toHaveBeenCalledWith('pq');
});

it('an unexpected service error deletes nothing', async () => {
  mockDeleteAccount.mockRejectedValue(new Error('unexpected'));
  await expect(
    useWalletStore.getState().deleteAccount('pq', FALCON)
  ).rejects.toThrow('unexpected');
  expect(useWalletStore.getState().lastError).toBe('unexpected');
  expect(mockDeleted).not.toHaveBeenCalled();
});

it('passes the record the caller expects even if the store lags', async () => {
  useWalletStore.setState({ wallet: { accounts: [] } as never });
  await useWalletStore.getState().deleteAccount('pq', FALCON);
  expect(mockDeleteAccount).toHaveBeenCalledWith('pq', FALCON);
});

it('passes other records to the service without options', async () => {
  const expected = {
    address: 'W'.repeat(58),
    type: AccountType.WATCH,
    keyless: true,
  };
  await useWalletStore.getState().deleteAccount('w', expected);
  expect(mockDeleteAccount).toHaveBeenCalledWith('w', expected);
  expect(mockDeleted).toHaveBeenCalledWith('w');
});
