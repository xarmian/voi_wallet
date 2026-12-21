import AsyncStorage from '@react-native-async-storage/async-storage';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import { secureStorage } from '@/platform';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { mockThreadStorage } from './mockThreadStorage';
import {
  forgetThreadCache,
  readThreadCache,
  writeThreadCache,
} from '../threadCache';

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

describe('thread cache deadlines', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns false when a write never gets its key', async () => {
    jest
      .mocked(secureStorage.getItem)
      .mockReturnValueOnce(new Promise(() => {}));
    const saved = jest.fn();
    void writeThreadCache('stuck', {}).then(saved);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(saved).toHaveBeenCalledWith(false);
    expect(secureStorage.setItem).not.toHaveBeenCalled();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('returns unavailable on a stuck key read and bounds a queued removal', async () => {
    await AsyncStorage.setItem('@messages/locked', 'vmc1:rows');
    jest
      .mocked(secureStorage.getItem)
      .mockReturnValueOnce(new Promise(() => {}));
    const loaded = jest.fn();
    void readThreadCache('locked').then(loaded);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(loaded).toHaveBeenCalledWith(null);
    expect(secureStorage.getItem).toHaveBeenCalledWith(
      'voi_messages_key_locked'
    );
    const rejected = jest.fn();
    void forgetThreadCache('locked').catch(rejected);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(rejected).toHaveBeenCalledWith(expect.any(Error));
    expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
    expect(secureStorage.setItem).not.toHaveBeenCalled();
    expect(secureStorage.deleteItem).not.toHaveBeenCalled();
  });

  it('waits for a late key write before reading the key for the next write', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest
      .mocked(secureStorage.setItem)
      .mockImplementationOnce(async (name, key) => {
        await pending;
        items.set(name, key);
      });
    const first = jest.fn();
    void writeThreadCache('late', {}).then(first);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(first).toHaveBeenCalledWith(false);
    expect(secureStorage.setItem).toHaveBeenCalledTimes(1);
    const threads = {
      B: {
        friendAddress: 'B',
        messages: [],
        unreadCount: 0,
        lastMessageTimestamp: 1,
      },
    };
    const second = writeThreadCache('late', threads);
    await jest.advanceTimersByTimeAsync(1);
    expect(secureStorage.getItem).toHaveBeenCalledTimes(1);
    release();
    await expect(second).resolves.toBe(true);
    expect(secureStorage.setItem).toHaveBeenCalledTimes(1);
    expect(items.has('voi_messages_key_late')).toBe(true);
    expect((await readThreadCache('late'))?.threads).toEqual(threads);
  });
});

it('remembers a reused key marker until the account is forgotten', async () => {
  const name = 'voi_messages_key_reused';
  const marker = '@messages/key/reused';
  const key = encodeBase64(new Uint8Array(32));
  items.set(name, key);
  await writeThreadCache('reused', {});
  expect(await AsyncStorage.getItem(marker)).toBe('1');
  jest.clearAllMocks();
  await writeThreadCache('reused', {});
  expect(AsyncStorage.getItem).not.toHaveBeenCalledWith(marker);
  expect(AsyncStorage.setItem).not.toHaveBeenCalledWith(marker, '1');
  await forgetThreadCache('reused');
  expect(await AsyncStorage.getItem(marker)).toBeNull();
  items.set(name, key);
  await writeThreadCache('reused', {});
  expect(await AsyncStorage.getItem(marker)).toBe('1');
});
