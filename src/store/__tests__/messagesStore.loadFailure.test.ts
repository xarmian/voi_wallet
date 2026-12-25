/**
 * Which loads of messages count as failed, for the screens to say so. A failure
 * belongs to the account and the chat, or all of the account's chats, that it
 * was for, and stays until a load of the same succeeds.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockFetchMessages = jest.fn();
const mockFetchAll = jest.fn();
const mockRing = {
  current: { pk: 'K' },
  previous: [],
  registered: new Set(),
  complete: true,
  revoked: false,
};
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    getKeyRing: async () => mockRing,
    isKeyRegistered: async () => true,
    fetchMessages: async (...args: unknown[]) => ({
      messages: await mockFetchMessages(...args),
      confirmedIds: [],
    }),
    fetchAllConversations: (...args: unknown[]) => mockFetchAll(...args),
    clearKeyCache: jest.fn(),
  },
}));
let mockUnlocked = true;
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: { isUnlocked: () => mockUnlocked },
}));
let mockActive = 'A';
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      wallet: {
        activeAccountId: mockActive,
        accounts: ['A', 'B'].map((address) => ({ id: address, address })),
      },
    }),
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { secureStorage } from '@/platform';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import { useMessagesStore } from '@/store/messagesStore';

mockThreadStorage();
const store = () => useMessagesStore.getState();
const failed = () => Object.keys(store().failedLoads).sort();
const synced = () => ({
  conversations: new Map(),
  failed: [],
  confirmedIds: [],
  stop: 'complete',
  maxId: null,
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const failNext = (mock: jest.Mock) =>
  mock.mockRejectedValueOnce(new Error('down'));

beforeEach(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockActive = 'A';
  mockUnlocked = true;
  mockRing.revoked = false;
  mockFetchMessages.mockReset().mockResolvedValue([]);
  mockFetchAll.mockReset().mockImplementation(async () => synced());
  await store().clearCache();
  await AsyncStorage.clear();
});
afterEach(() => jest.restoreAllMocks());

it('a failure stays while a retry runs and ends when one succeeds', async () => {
  failNext(mockFetchAll);
  await store().fetchAllThreads('A');
  expect(failed()).toEqual(['A']);
  expect(store().lastError).toBe('down');

  const retry = deferred<unknown>();
  mockFetchAll.mockReturnValueOnce(retry.promise);
  const retrying = store().fetchAllThreads('A');
  await flush();
  expect(store().isLoading).toBe(true);
  expect(failed()).toEqual(['A']);
  expect(store().lastError).toBe('down');

  retry.resolve(synced());
  await retrying;
  expect(failed()).toEqual([]);
  expect(store().lastError).toBeNull();
});

it('one chat that loads says nothing about the others', async () => {
  failNext(mockFetchAll);
  await store().fetchAllThreads('A');
  failNext(mockFetchMessages);
  await store().fetchThreadMessages('A', 'X');
  await store().fetchThreadMessages('A', 'Y');
  expect(failed()).toEqual(['A', 'A:X']);

  await store().fetchThreadMessages('A', 'X');
  expect(failed()).toEqual(['A']);

  // All chats include each of them.
  failNext(mockFetchMessages);
  await store().fetchThreadMessages('A', 'X');
  await store().fetchAllThreads('A');
  expect(failed()).toEqual([]);
});

it("a switch leaves the previous account's failures behind", async () => {
  failNext(mockFetchAll);
  await store().fetchAllThreads('A');
  mockActive = 'B';
  await store().loadCachedThreads('B');
  expect(failed()).toEqual([]);
  expect(store().lastError).toBeNull();
});

it('a late failure of the previous account is not recorded', async () => {
  const response = deferred<unknown>();
  mockFetchAll.mockReturnValueOnce(response.promise);
  const loading = store().fetchAllThreads('A');
  await flush();
  mockActive = 'B';
  await store().loadCachedThreads('B');
  response.reject(new Error('down'));
  await loading;
  expect(failed()).toEqual([]);
  expect(store().lastError).toBeNull();
  expect(store().isLoading).toBe(false);
});

it("a late success of the previous account doesn't end the next one's failure", async () => {
  const response = deferred<unknown>();
  mockFetchAll.mockReturnValueOnce(response.promise);
  const loading = store().fetchAllThreads('A');
  await flush();
  mockActive = 'B';
  failNext(mockFetchAll);
  await store().fetchAllThreads('B');
  response.resolve(synced());
  await loading;
  expect(failed()).toEqual(['B']);
  expect(store().lastError).toBe('down');
});

describe('saved chats that cannot be opened', () => {
  // A saved chat, whose key can't be read from now on.
  const lockAway = async (times: number) => {
    mockFetchMessages.mockResolvedValueOnce([
      {
        id: 'TX',
        threadId: 'X',
        direction: 'received',
        content: 'hello',
        timestamp: 1,
        status: 'confirmed',
      },
    ]);
    await store().fetchThreadMessages('A', 'X');
    mockActive = 'B';
    await store().loadCachedThreads('B');
    mockActive = 'A';
    for (let i = 0; i < times; i++)
      jest
        .mocked(secureStorage.getItem)
        .mockRejectedValueOnce(new Error('keystore'));
  };

  it('are a failed load, until they open', async () => {
    await lockAway(2);
    await store().fetchAllThreads('A');
    expect(failed()).toEqual(['A']);
    expect(store().lastError).not.toBeNull();
    expect(store().isLoading).toBe(false);
    expect(mockFetchAll).not.toHaveBeenCalled();

    await store().fetchAllThreads('A');
    expect(failed()).toEqual(['A']);

    await store().fetchAllThreads('A');
    expect(failed()).toEqual([]);
    expect(store().threads.X.messages).toHaveLength(1);
  });

  it('are a failed load of the one chat, too', async () => {
    await lockAway(1);
    await store().fetchThreadMessages('A', 'Y');
    expect(failed()).toEqual(['A:Y']);
  });

  it('say nothing once the account was switched meanwhile', async () => {
    await lockAway(0);
    const key = deferred<string | null>();
    jest.mocked(secureStorage.getItem).mockReturnValueOnce(key.promise);
    const loading = store().fetchAllThreads('A');
    await flush();
    mockActive = 'B';
    key.reject(new Error('keystore'));
    await loading;
    expect(failed()).toEqual([]);
    expect(store().isLoading).toBe(false);
  });
});

it.each<[string, () => void]>([
  ['revoked the keys', () => (mockRing.revoked = true)],
  ['came before the request failed', () => (mockUnlocked = false)],
])('a load that a lock ended is not a failed one: it %s', async (_, lock) => {
  const response = deferred<never>();
  mockFetchMessages.mockReturnValueOnce(response.promise);
  const loading = store().fetchThreadMessages('A', 'X');
  await flush();
  lock();
  if (mockRing.revoked) response.resolve([] as never);
  else response.reject(new Error('The app is locked'));
  await loading;
  expect(failed()).toEqual([]);
  expect(store().lastError).toBeNull();
  expect(store().isLoading).toBe(false);
});
