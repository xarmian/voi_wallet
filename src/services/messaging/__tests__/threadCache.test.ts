import AsyncStorage from '@react-native-async-storage/async-storage';
import { decodeBase64 } from 'tweetnacl-util';
import { secureStorage } from '@/platform';
import { mockThreadStorage } from './mockThreadStorage';
import { readThreadCache, writeThreadCache } from '../threadCache';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const items = mockThreadStorage();
beforeEach(async () => AsyncStorage.clear());

it('uses a fresh nonce on every write and a separate 32-byte key per account', async () => {
  await writeThreadCache('A', {});
  const first = (await AsyncStorage.getItem('@messages/A'))!;
  await writeThreadCache('A', {});
  const second = (await AsyncStorage.getItem('@messages/A'))!;
  expect(first).toMatch(/^vmc1:/);
  expect(second).toMatch(/^vmc1:/);
  expect(decodeBase64(first.slice(5)).slice(0, 24)).not.toEqual(
    decodeBase64(second.slice(5)).slice(0, 24)
  );
  await writeThreadCache('B', {});
  expect(secureStorage.setItem).toHaveBeenCalledTimes(2);
  expect(decodeBase64(items.get('voi_messages_key_A')!)).toHaveLength(32);
  expect(items.get('voi_messages_key_A')).not.toBe(
    items.get('voi_messages_key_B')
  );
});

it('creates only one key for overlapping first writes', async () => {
  await Promise.all([writeThreadCache('A', {}), writeThreadCache('A', {})]);
  expect(secureStorage.setItem).toHaveBeenCalledTimes(1);
  expect((await readThreadCache('A'))?.threads).toEqual({});
  expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
});
