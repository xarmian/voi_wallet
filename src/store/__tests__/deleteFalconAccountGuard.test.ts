/**
 * The store's delete is the last check before a post-quantum record is
 * deleted: the deletion guard runs there for a FALCON record, after every
 * confirmation, and a refusal deletes nothing. Other records skip it.
 *
 * The heavy service graph is mocked as the sibling walletStore specs do.
 */

const mockDeleteAccount = jest.fn(
  async (_id: string, _expected?: unknown) => {}
);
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
    deleteAccount: (id: string, expected: unknown) =>
      mockDeleteAccount(id, expected),
    getCurrentWallet: () => mockGetCurrentWallet(),
    getAccount: jest.fn(async () => null),
    updateAccountMetadata: jest.fn(async () => {}),
  },
}));

jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('@/services/envoi', () => ({ __esModule: true, default: {} }));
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

const mockGuard = jest.fn();
jest.mock('@/services/wallet/falconDeletionGuard', () => ({
  falconDeletionRefusal: (...args: unknown[]) => mockGuard(...args),
}));

import { useWalletStore } from '../walletStore';
import { AccountType } from '@/types/wallet';

const ADDRESS = 'P'.repeat(58);
const FALCON = { address: ADDRESS, type: AccountType.FALCON, keyless: false };

beforeEach(() => {
  mockDeleteAccount.mockReset();
  mockDeleteAccount.mockImplementation(async () => {});
  mockGuard.mockReset();
  mockGuard.mockResolvedValue(null);
  useWalletStore.setState({
    wallet: {
      accounts: [{ id: 'pq', address: ADDRESS, type: AccountType.FALCON }],
    } as never,
    accountStates: {},
  });
});

it('refuses a post-quantum record the guard refuses, deleting nothing', async () => {
  mockGuard.mockResolvedValue({
    title: "Can't delete this key",
    message: 'This post-quantum key signs for Savings (ABCDEF...WXYZ) on Voi.',
    controlled: ['Savings (ABCDEF...WXYZ)'],
  });
  await expect(
    useWalletStore.getState().deleteAccount('pq', FALCON)
  ).rejects.toThrow(
    'This post-quantum key signs for Savings (ABCDEF...WXYZ) on Voi.'
  );
  expect(mockGuard).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'pq', address: ADDRESS })
  );
  expect(mockDeleteAccount).not.toHaveBeenCalled();
});

it('deletes a post-quantum record the guard allows, checking it first', async () => {
  await useWalletStore.getState().deleteAccount('pq', FALCON);
  expect(mockDeleteAccount).toHaveBeenCalledWith('pq', FALCON);
  expect(mockGuard.mock.invocationCallOrder[0]).toBeLessThan(
    mockDeleteAccount.mock.invocationCallOrder[0]
  );
});

it('a guard that throws deletes nothing', async () => {
  mockGuard.mockRejectedValue(new Error('unexpected'));
  await expect(
    useWalletStore.getState().deleteAccount('pq', FALCON)
  ).rejects.toThrow();
  expect(mockDeleteAccount).not.toHaveBeenCalled();
});

it('checks the record the caller expects even if the store lags', async () => {
  useWalletStore.setState({ wallet: { accounts: [] } as never });
  await useWalletStore.getState().deleteAccount('pq', FALCON);
  expect(mockGuard).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'pq', address: ADDRESS })
  );
});

it('does not consult the guard for other records', async () => {
  await useWalletStore.getState().deleteAccount('w', {
    address: 'W'.repeat(58),
    type: AccountType.WATCH,
    keyless: true,
  });
  expect(mockGuard).not.toHaveBeenCalled();
  expect(mockDeleteAccount).toHaveBeenCalled();
});
