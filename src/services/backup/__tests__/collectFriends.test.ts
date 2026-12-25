jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import AsyncStorage from '@react-native-async-storage/async-storage';
import { collectFriends } from '../collectors';

const KEY = '@friends/list';
beforeEach(() => AsyncStorage.clear());

it('has no friends when none were ever saved', async () => {
  await expect(collectFriends()).resolves.toEqual([]);
  await AsyncStorage.setItem(KEY, '[]');
  await expect(collectFriends()).resolves.toEqual([]);
});

it('returns the saved friends', async () => {
  const friends = [{ id: 'f', address: 'A' }];
  await AsyncStorage.setItem(KEY, JSON.stringify(friends));
  await expect(collectFriends()).resolves.toEqual(friends);
});

it('rejects when the list cannot be read', async () => {
  jest
    .mocked(AsyncStorage.getItem)
    .mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(collectFriends()).rejects.toThrow();
});

it.each(['{broken', '{}', 'null'])(
  'rejects a damaged list: %s',
  async (saved) => {
    await AsyncStorage.setItem(KEY, saved);
    await expect(collectFriends()).rejects.toThrow();
  }
);
