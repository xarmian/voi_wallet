/**
 * The store's delete is the last check before a post-quantum record is
 * deleted: for a FALCON record it hands the deletion guard to the service,
 * which runs it under the key's lock, after every confirmation, and a refusal
 * deletes nothing. Other records skip it.
 *
 * The heavy service graph is mocked as the sibling walletStore specs do. The
 * mocked service delete behaves as the real one: it runs the check it was
 * given, then deletes (mockDeleted).
 */

type DeleteOptions = { checkUnderLock?: () => Promise<string | null> };
const mockDeleted = jest.fn((_id: string) => {});
const mockDeleteAccount = jest.fn(
  async (id: string, _expected?: unknown, options?: DeleteOptions) => {
    const refusal = await options?.checkUnderLock?.();
    if (refusal) throw new Error(refusal);
    mockDeleted(id);
  }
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
    deleteAccount: (id: string, expected: unknown, options?: DeleteOptions) =>
      mockDeleteAccount(id, expected, options),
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
  mockDeleteAccount.mockClear();
  mockDeleted.mockClear();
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
  expect(mockDeleted).not.toHaveBeenCalled();
});

it('hands the guard to the service delete, which runs it before deleting', async () => {
  await useWalletStore.getState().deleteAccount('pq', FALCON);
  expect(mockDeleteAccount).toHaveBeenCalledWith(
    'pq',
    FALCON,
    expect.objectContaining({ checkUnderLock: expect.any(Function) })
  );
  // The guard runs only inside the service delete (under the key's lock),
  // never before it.
  expect(mockGuard).toHaveBeenCalledTimes(1);
  expect(mockDeleteAccount.mock.invocationCallOrder[0]).toBeLessThan(
    mockGuard.mock.invocationCallOrder[0]
  );
  expect(mockGuard.mock.invocationCallOrder[0]).toBeLessThan(
    mockDeleted.mock.invocationCallOrder[0]
  );
});

it('a guard that throws deletes nothing', async () => {
  mockGuard.mockRejectedValue(new Error('unexpected'));
  await expect(
    useWalletStore.getState().deleteAccount('pq', FALCON)
  ).rejects.toThrow();
  expect(mockDeleted).not.toHaveBeenCalled();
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
  expect(mockDeleted).toHaveBeenCalledWith('w');
});
