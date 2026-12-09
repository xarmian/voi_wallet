/**
 * readStoredAppMode reads the app mode as storage holds it now (a restore may
 * have just written it), with the launch reader's normalisation and no cache.
 */

const mockAsyncStore = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) =>
      mockAsyncStore.has(key) ? mockAsyncStore.get(key)! : null
    ),
    setItem: jest.fn(async (key: string, value: string) => {
      mockAsyncStore.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockAsyncStore.delete(key);
    }),
  },
}));
jest.mock('@/platform', () => ({
  getCrypto: () => ({ randomUUID: () => 'uuid' }),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { readStoredAppMode } from '../remoteSignerStore';

const APP_MODE_KEY = '@voi_remote_signer_mode';

beforeEach(() => {
  mockAsyncStore.clear();
  jest.clearAllMocks();
});

describe('readStoredAppMode', () => {
  it("returns 'signer' for a stored 'signer'", async () => {
    mockAsyncStore.set(APP_MODE_KEY, 'signer');
    await expect(readStoredAppMode()).resolves.toBe('signer');
    expect(AsyncStorage.getItem).toHaveBeenCalledWith(APP_MODE_KEY);
  });

  it.each([
    ["a stored 'wallet'", 'wallet'],
    ['nothing stored', null],
    ['an unknown value', 'airgap'],
    ['a JSON-quoted value', '"signer"'],
  ])("returns 'wallet' for %s", async (_case, stored) => {
    if (stored !== null) mockAsyncStore.set(APP_MODE_KEY, stored);
    await expect(readStoredAppMode()).resolves.toBe('wallet');
  });

  it("returns 'wallet' when the read fails", async () => {
    jest
      .mocked(AsyncStorage.getItem)
      .mockRejectedValueOnce(new Error('read failed'));
    await expect(readStoredAppMode()).resolves.toBe('wallet');
  });

  it('is not cached: a later write is seen', async () => {
    mockAsyncStore.set(APP_MODE_KEY, 'wallet');
    await expect(readStoredAppMode()).resolves.toBe('wallet');
    mockAsyncStore.set(APP_MODE_KEY, 'signer');
    await expect(readStoredAppMode()).resolves.toBe('signer');
    mockAsyncStore.set(APP_MODE_KEY, 'wallet');
    await expect(readStoredAppMode()).resolves.toBe('wallet');
    expect(AsyncStorage.getItem).toHaveBeenCalledTimes(3);
  });
});
