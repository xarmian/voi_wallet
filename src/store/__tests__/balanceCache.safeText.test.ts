// Token names cached on disk before the wallet started sanitizing them at
// ingest must not reach the screen raw. The startup hydration reads them as
// safe text and leaves the stored cache as it is (no migration).

let mockStorage: Record<string, string> = {};
const mockSetItem = jest.fn(async (key: string, value: string) => {
  mockStorage[key] = value;
});
const mockGetCurrentWallet = jest.fn();
const mockNetworkId = 'voi-mainnet';

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: jest.fn(),
      getAccountBalance: jest.fn(),
      getCurrentNetworkId: () => mockNetworkId,
    }),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
    readWalletStrict: async () => null,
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
  notificationService: { getDeviceId: () => null },
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));
jest.mock('@/services/realtime', () => ({ realtimeService: {} }));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStorage[key] ?? null,
    setItem: (key: string, value: string) => mockSetItem(key, value),
    removeItem: async (key: string) => {
      delete mockStorage[key];
    },
    multiGet: jest.fn(async () => []),
    multiSet: jest.fn(async () => {}),
  },
}));

jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => null,
    getDevices: () => [],
    on: jest.fn(() => () => {}),
  },
}));

import { useWalletStore } from '../walletStore';
import { AccountType, Wallet } from '@/types/wallet';

const CACHE_KEY = '@voi_wallet_balance_cache_v2';

const wallet = {
  id: 'w',
  accounts: [{ id: 'acc', address: 'ADDR', type: AccountType.STANDARD }],
} as unknown as Wallet;

const seedCache = () => {
  const stored = JSON.stringify({
    ['acc_single_voi-mainnet']: {
      balance: {
        address: 'ADDR',
        amount: { __bigint: '9007199254740993' },
        minBalance: 0,
        assets: [
          {
            assetId: 1,
            amount: { __bigint: '5' },
            decimals: 0,
            name: 'Old\u202eName',
            unitName: '\u200b',
            symbol: 'S\u2028Y',
            assetType: 'asa',
          },
          {
            assetId: 2,
            amount: 3,
            decimals: 6,
            name: 'Plain',
            unitName: 'PLN',
            assetType: 'asa',
          },
        ],
      },
      lastUpdated: 1,
      networkId: mockNetworkId,
    },
  });
  mockStorage[CACHE_KEY] = stored;
  return stored;
};

const cachedAssets = () =>
  useWalletStore.getState().accountStates.acc?.balance?.assets ?? [];

beforeEach(() => {
  mockStorage = {};
  mockGetCurrentWallet.mockResolvedValue(wallet);
  useWalletStore.setState({ accountStates: {} });
});

afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 25));
});

describe('balance cache hydration reads token names as safe text', () => {
  it('initialize shows token names cached before the change as safe text', async () => {
    seedCache();

    await useWalletStore.getState().initialize();

    const [old, plain] = cachedAssets();
    expect(old.name).toBe('Old Name');
    expect(old.unitName).toBeUndefined();
    expect(old.symbol).toBe('S Y');
    expect(old.amount).toBe(5n);
    expect(plain).toEqual({
      assetId: 2,
      amount: 3,
      decimals: 6,
      name: 'Plain',
      unitName: 'PLN',
      assetType: 'asa',
    });
    expect(useWalletStore.getState().accountStates.acc?.balance?.amount).toBe(
      9007199254740993n
    );
  });

  it('does not rewrite the stored cache when sanitizing it', async () => {
    const stored = seedCache();

    await useWalletStore.getState().initialize();

    // The screen gets safe text...
    expect(cachedAssets()[0].name).toBe('Old Name');
    // ...while the stored cache is left byte for byte as it was.
    expect(mockStorage[CACHE_KEY]).toBe(stored);
    expect(mockSetItem).not.toHaveBeenCalledWith(CACHE_KEY, expect.anything());
  });
});
