const mockStored = new Map<string, string>();
jest.mock('@/platform', () => ({
  storage: {
    getItem: jest.fn(async (key: string) => mockStored.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStored.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockStored.delete(key);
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
jest.mock('@/services/mimir', () => ({ MimirApiService: {} }));
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/notifications', () => ({
  notificationService: { getDeviceId: () => null },
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));
jest.mock('@/services/realtime', () => ({ realtimeService: {} }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => {}),
  removeItem: jest.fn(async () => {}),
}));

import { makeAddress } from '@/__tests__/fixtures/algorand';
import { storage } from '@/platform';
import { MultiAccountWalletService } from '@/services/wallet';
import type { Wallet } from '@/types/wallet';
import { useWalletStore } from '../walletStore';

const WALLET_KEY = 'voi_wallet_metadata';
const account = (n: number) => ({
  id: `acc-${n}`,
  address: makeAddress(n),
  type: 'watch',
  label: `Account ${n}`,
});
const settings = { theme: 'dark', currency: 'EUR', numberLocale: null };
const wallet = {
  id: 'w',
  version: '1',
  activeAccountId: 'acc-1',
  accounts: [account(1), account(2)],
  settings,
};
const store = () => useWalletStore.getState();
const saved = (): Wallet => JSON.parse(mockStored.get(WALLET_KEY)!);

beforeEach(async () => {
  mockStored.clear();
  mockStored.set(WALLET_KEY, JSON.stringify(wallet));
  useWalletStore.setState({
    wallet: await MultiAccountWalletService.getCurrentWallet(),
  });
});
afterEach(() => jest.restoreAllMocks());

it('keeps the number format after the wallet is read again and after an account switch', async () => {
  await store().updateWalletSettings({ numberLocale: 'de-DE' });
  expect(store().wallet?.settings.numberLocale).toBe('de-DE');

  const again = await MultiAccountWalletService.getCurrentWallet();
  expect(again?.settings.numberLocale).toBe('de-DE');

  await store().setActiveAccount('acc-2');
  expect(store().wallet?.activeAccountId).toBe('acc-2');
  expect(store().wallet?.settings.numberLocale).toBe('de-DE');

  await store().updateWalletSettings({ numberLocale: null });
  expect(saved().settings.numberLocale).toBeNull();
});

it('changes nothing else in the saved wallet', async () => {
  const before = saved();
  await store().updateWalletSettings({ numberLocale: 'de-DE' });
  expect(saved()).toEqual({
    ...before,
    settings: { ...before.settings, numberLocale: 'de-DE' },
  });
});

it('loses neither change when an account switch runs beside it', async () => {
  await Promise.all([
    store().setActiveAccount('acc-2'),
    store().updateWalletSettings({ numberLocale: 'de-DE' }),
  ]);
  expect(saved().activeAccountId).toBe('acc-2');
  expect(saved().settings.numberLocale).toBe('de-DE');
  expect(store().wallet?.settings.numberLocale).toBe('de-DE');
});

it('leaves memory as it was and rejects when the write fails', async () => {
  const before = store().wallet;
  jest.mocked(storage.setItem).mockRejectedValueOnce(new Error('disk full'));
  await expect(
    store().updateWalletSettings({ numberLocale: 'de-DE' })
  ).rejects.toThrow('disk full');
  expect(store().wallet).toBe(before);
  expect(saved().settings.numberLocale).toBeNull();
});

it('rejects without writing when there is no saved wallet', async () => {
  mockStored.clear();
  const before = store().wallet;
  await expect(
    store().updateWalletSettings({ numberLocale: 'de-DE' })
  ).rejects.toThrow();
  expect(mockStored.has(WALLET_KEY)).toBe(false);
  expect(store().wallet).toBe(before);
});
