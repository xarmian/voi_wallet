import AsyncStorage from '@react-native-async-storage/async-storage';
import { readFileSync } from 'fs';
import path from 'path';
import { isKeptKey } from '@/services/wipe/allowList';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import {
  WC_WIPE_SWEEP_MARKER_KEY as MARKER,
  isWalletConnectSdkKey,
  markWipeResidue,
  sweepWipeResidue,
} from '../wipeResidue';

const mockValues = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockValues.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockValues.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockValues.delete(key);
    }),
    getAllKeys: jest.fn(async () => [...mockValues.keys()]),
    multiGet: jest.fn(),
    multiSet: jest.fn(async (entries: [string, string][]) => {
      entries.forEach(([key, value]) => mockValues.set(key, value));
    }),
    multiRemove: jest.fn(async (keys: string[]) => {
      keys.forEach((key) => mockValues.delete(key));
    }),
    clear: jest.fn(async () => {
      mockValues.clear();
    }),
  },
}));
const sdkKeys = [
  'wc@2:core:0.3//keychain',
  'wc@2:core:0.1//event-client',
  'wc@2:universal_provider:x',
  'wc@1.5:auth::PUB_KEY',
  'WALLETCONNECT_CLIENT_ID',
  'WALLETCONNECT_LINK_MODE_APPS',
  'WALLETCONNECT_DEEPLINK_CHOICE',
];
const kept = [
  '@walletconnect_handled_v1',
  'voi_selected_network',
  '@voiwallet:wc_v1_sessions:x',
];
beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('no marker touches no other storage', async () => {
  await expect(sweepWipeResidue()).resolves.toBe('none');
  expect(AsyncStorage.getAllKeys).not.toHaveBeenCalled();
  expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
  expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
});
test('sweeps every SDK family, removes the marker last, and reads only its value', async () => {
  await AsyncStorage.multiSet(
    [...sdkKeys, ...kept, MARKER].map((key) => [key, '1'])
  );
  jest.clearAllMocks();
  await expect(sweepWipeResidue()).resolves.toBe('swept');
  expect([...(await AsyncStorage.getAllKeys())].sort()).toEqual(
    [...kept].sort()
  );
  expect(AsyncStorage.multiRemove).toHaveBeenCalledTimes(1);
  expect(AsyncStorage.getItem).toHaveBeenCalledTimes(1);
  expect(AsyncStorage.getItem).toHaveBeenCalledWith(MARKER);
  expect(AsyncStorage.multiGet).not.toHaveBeenCalled();
  expect(
    jest.mocked(AsyncStorage.multiRemove).mock.invocationCallOrder[0]
  ).toBeLessThan(
    jest.mocked(AsyncStorage.removeItem).mock.invocationCallOrder[0]
  );
});
test.each(['reject', 'sticky'] as const)(
  'removal %s keeps the marker',
  async (mode) => {
    await AsyncStorage.multiSet([
      [MARKER, '1'],
      [sdkKeys[0], 'secret'],
    ]);
    const remove = jest.spyOn(AsyncStorage, 'multiRemove');
    if (mode === 'reject') remove.mockRejectedValueOnce(new Error('failed'));
    else remove.mockResolvedValueOnce();
    await expect(sweepWipeResidue()).resolves.toBe('failed');
    expect(await AsyncStorage.getItem(MARKER)).toBe('1');
  }
);
test('marker read failure removes nothing', async () => {
  jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('read'));
  await expect(sweepWipeResidue()).resolves.toBe('failed');
  expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
  expect(AsyncStorage.getAllKeys).not.toHaveBeenCalled();
});
test('failed marker removal keeps the marker', async () => {
  await markWipeResidue();
  jest
    .spyOn(AsyncStorage, 'removeItem')
    .mockRejectedValueOnce(new Error('remove'));
  await expect(sweepWipeResidue()).resolves.toBe('failed');
  expect(await AsyncStorage.getItem(MARKER)).toBe('1');
});
test('marker write rejects on failure and timeout', async () => {
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('write'));
  await expect(markWipeResidue()).rejects.toThrow('write');
  jest.useFakeTimers();
  jest
    .spyOn(AsyncStorage, 'setItem')
    .mockImplementationOnce(() => new Promise<never>(() => {}));
  const result = expect(markWipeResidue()).rejects.toThrow();
  await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
  await result;
});
test.each(['getItem', 'getAllKeys', 'multiRemove', 'removeItem'] as const)(
  '%s timeout fails closed',
  async (method) => {
    await markWipeResidue();
    await AsyncStorage.setItem(sdkKeys[0], 'secret');
    jest.useFakeTimers();
    jest
      .spyOn(AsyncStorage, method)
      .mockImplementationOnce(() => new Promise<never>(() => {}));
    const result = sweepWipeResidue();
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    await expect(result).resolves.toBe('failed');
    expect(await AsyncStorage.getItem(MARKER)).toBe('1');
  }
);
test('only SDK keys match and the marker survives the wipe allow-list', () => {
  sdkKeys.forEach((key) => expect(isWalletConnectSdkKey(key)).toBe(true));
  [
    ...kept,
    MARKER,
    'wc@3:x',
    'WALLETCONNECT_CLIENT_ID_extra',
    'voi_x',
    '@voiwallet:x',
  ].forEach((key) => expect(isWalletConnectSdkKey(key)).toBe(false));
  expect(isKeptKey(MARKER)).toBe(true);
});
test('installed SDK storage constants match the sweep classifier', () => {
  const core = jest.requireActual('@walletconnect/core');
  const sign = jest.requireActual('@walletconnect/sign-client');
  for (const prefix of [
    core.CORE_STORAGE_PREFIX,
    sign.SIGN_CLIENT_STORAGE_PREFIX,
    sign.AUTH_STORAGE_PREFIX,
  ]) {
    expect(typeof prefix).toBe('string');
    expect(isWalletConnectSdkKey(`${prefix}sample`)).toBe(true);
  }
  for (const key of [
    core.WALLETCONNECT_CLIENT_ID,
    core.WALLETCONNECT_LINK_MODE_APPS,
    sign.WALLETCONNECT_DEEPLINK_CHOICE,
  ]) {
    expect(typeof key).toBe('string');
    expect(isWalletConnectSdkKey(key)).toBe(true);
  }
  // UniversalProvider's STORAGE is internal, not exported by its entry point.
  // Read the installed declaration rather than copying its value into this test.
  const declaration = readFileSync(
    path.join(
      __dirname,
      '../../../../node_modules/@walletconnect/universal-provider/dist/types/constants/values.d.ts'
    ),
    'utf8'
  );
  const prefix = declaration.match(
    /export declare const STORAGE = "([^"]+)";/
  )?.[1];
  expect(prefix).toBeDefined();
  expect(isWalletConnectSdkKey(`${prefix}sample`)).toBe(true);
});
