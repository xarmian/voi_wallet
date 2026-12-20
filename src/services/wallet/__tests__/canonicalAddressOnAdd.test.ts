let mockStore: Record<string, string> = {};

jest.mock('@/platform', () => ({
  storage: {
    getItem: jest.fn(async (key: string) => mockStore[key] ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStore[key] = value;
    }),
    removeItem: jest.fn(async (key: string) => {
      delete mockStore[key];
    }),
  },
  secureStorage: {
    getItem: jest.fn(async () => null),
    deleteItem: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/notifications/subscribePass', () => ({
  invalidateAccountSubscribePasses: jest.fn(),
}));
jest.mock('../../secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getResetGeneration: () => 0,
    storeAccountForCreation: jest.fn(async () => 'token'),
    commitPendingCreate: jest.fn(async () => {}),
    deleteAccountIfAttemptMatches: jest.fn(async () => {}),
    deleteAccount: jest.fn(async () => {}),
  },
}));

import { AccountExistsError, AccountType, type Wallet } from '@/types/wallet';
import { addressSpellings } from '@/utils/__tests__/addressSpellings';
import { MultiAccountWalletService as Service } from '../index';

const addWatch = (address: string) =>
  Service.addWatchAccount({ type: AccountType.WATCH, address, label: 'Watch' });

beforeEach(() => {
  mockStore = {};
});

it('rejects a watch account that duplicates an existing address under another spelling', async () => {
  const { canonical, alternatives } = addressSpellings();
  await addWatch(canonical);
  await expect(addWatch(alternatives[0])).rejects.toBeInstanceOf(
    AccountExistsError
  );
});

it('returns and stores the canonical watch address', async () => {
  const { canonical, alternatives } = addressSpellings();
  const account = await addWatch(alternatives[0]);
  const wallet: Wallet = JSON.parse(mockStore.voi_wallet_metadata);
  expect(wallet.accounts[0].address).toBe(canonical);
  expect(account.address).toBe(canonical);
});
