/**
 * The combined view's storage is removed by exactly five literal keys: no
 * prefix match and no scan of every key, so nothing else can go with them.
 */

const mockStorage = new Map<string, string>();
const mockGetAllKeys = jest.fn(async () => [...mockStorage.keys()]);
const mockMultiRemove = jest.fn(async (keys: string[]) => {
  keys.forEach((key) => mockStorage.delete(key));
});
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getAllKeys: () => mockGetAllKeys(),
    multiRemove: (keys: string[]) => mockMultiRemove(keys),
  },
}));

import {
  EXEMPT_KEYS,
  SECURE_KEEP,
  SECURE_LEFTOVER_KEYS,
  isKeptKey,
} from '@/services/wipe/allowList';
import {
  RETIRED_NETWORK_PREF_KEYS,
  removeRetiredNetworkPrefs,
} from '../retiredPrefs';

const RETIRED = [
  '@voi_wallet_multi_network_balance_cache',
  '@wallet-asset-network-filter',
  '@voi_wallet_token_mappings',
  '@voi_wallet_token_mappings_timestamp',
  '@voi_wallet_token_mappings_version',
];
const SURVIVORS = {
  voi_selected_network: 'algorand-mainnet',
  '@voi_wallet_balance_cache_v2': '{}',
  '@voi_wallet_token_mappings_other': 'not ours',
};

const seed = () => {
  mockStorage.clear();
  RETIRED.forEach((key) => mockStorage.set(key, 'old'));
  Object.entries(SURVIVORS).forEach(([key, value]) =>
    mockStorage.set(key, value)
  );
};

beforeEach(() => {
  seed();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('removes exactly the five literal keys, in one call, without listing keys', async () => {
  await removeRetiredNetworkPrefs();
  expect([...RETIRED_NETWORK_PREF_KEYS].sort()).toEqual([...RETIRED].sort());
  expect(mockMultiRemove).toHaveBeenCalledTimes(1);
  expect([...mockMultiRemove.mock.calls[0][0]].sort()).toEqual(
    [...RETIRED].sort()
  );
  expect(mockGetAllKeys).not.toHaveBeenCalled();
  expect(Object.fromEntries(mockStorage)).toEqual(SURVIVORS);
});

it('names no key the wipe keeps or treats as secure', () => {
  for (const key of RETIRED_NETWORK_PREF_KEYS) {
    expect(isKeptKey(key)).toBe(false);
    expect(SECURE_KEEP).not.toContain(key);
    expect(Object.keys(EXEMPT_KEYS)).not.toContain(key);
    expect(Object.keys(SECURE_LEFTOVER_KEYS)).not.toContain(key);
  }
});

it('a second run leaves storage as the first left it', async () => {
  await removeRetiredNetworkPrefs();
  const after = Object.fromEntries(mockStorage);
  await removeRetiredNetworkPrefs();
  expect(Object.fromEntries(mockStorage)).toEqual(after);
});

it('a failed removal resolves and logs, and the next run removes the keys', async () => {
  mockMultiRemove.mockRejectedValueOnce(new Error('storage busy'));
  await expect(removeRetiredNetworkPrefs()).resolves.toBeUndefined();
  expect(console.warn).toHaveBeenCalled();
  expect(mockStorage.has('@wallet-asset-network-filter')).toBe(true);

  await removeRetiredNetworkPrefs();
  expect(Object.fromEntries(mockStorage)).toEqual(SURVIVORS);
});
