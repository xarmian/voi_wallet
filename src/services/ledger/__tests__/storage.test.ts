/**
 * A saved device list that could not be read is not an empty list: a change
 * made then would write the saved devices away, so it writes nothing.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import AsyncStorage from '@react-native-async-storage/async-storage';
import { ledgerDeviceStorage } from '../storage';
import type { LedgerDeviceInfo } from '../transport';

const KEY = 'voi_wallet_ledger_devices_v1';
const device = (id: string): LedgerDeviceInfo => ({
  id,
  name: 'Nano X',
  type: 'ble',
  connected: false,
  lastSeen: '2026-11-27T00:00:00.000Z',
});
const stored = JSON.stringify([device('dev-1'), device('dev-2')]);

const changes: [string, () => Promise<void>][] = [
  ['saveDevice', () => ledgerDeviceStorage.saveDevice(device('dev-3'))],
  ['removeDevice', () => ledgerDeviceStorage.removeDevice('dev-1')],
  [
    'updateLastConnected',
    () => ledgerDeviceStorage.updateLastConnected('dev-1'),
  ],
];

const storedDevices = async (): Promise<{ id: string }[]> =>
  JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]');

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

function failNextRead() {
  jest
    .spyOn(AsyncStorage, 'getItem')
    .mockImplementationOnce(() => Promise.reject(new Error('read failed')));
}

test.each(changes)(
  '%s writes nothing when the saved list cannot be read',
  async (_, change) => {
    await AsyncStorage.setItem(KEY, stored);
    const setItem = jest.spyOn(AsyncStorage, 'setItem');
    setItem.mockClear();
    failNextRead();

    await expect(change()).resolves.toBeUndefined();
    expect(setItem).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
    expect(await AsyncStorage.getItem(KEY)).toBe(stored);
  }
);

test('loading still returns an empty list when the read fails', async () => {
  await AsyncStorage.setItem(KEY, stored);
  failNextRead();
  expect(await ledgerDeviceStorage.loadDevices()).toEqual([]);
  expect(await ledgerDeviceStorage.loadDevices()).toHaveLength(2);
});

test('a list that is not valid JSON loads as empty and allows saving', async () => {
  await AsyncStorage.setItem(KEY, '{not json');
  expect(await ledgerDeviceStorage.loadDevices()).toEqual([]);
  await ledgerDeviceStorage.saveDevice(device('dev-3'));
  expect((await storedDevices()).map((d) => d.id)).toEqual(['dev-3']);
});

test('a save keeps the devices already stored', async () => {
  await AsyncStorage.setItem(KEY, stored);
  await ledgerDeviceStorage.saveDevice(device('dev-3'));
  expect((await storedDevices()).map((d) => d.id)).toEqual([
    'dev-1',
    'dev-2',
    'dev-3',
  ]);
});
