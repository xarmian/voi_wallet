/**
 * A key check that got no answer keeps the stored answer for the same
 * account, and never leaves another account's answer in its place.
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const mockIsKeyRegistered = jest.fn();
const mockFetchAllConversations = jest.fn();
const mockRegisterKey = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    getKeyRing: jest.fn(async () => ({
      current: { pk: 'K' },
      previous: [],
      registered: new Set(),
      complete: true,
      revoked: false,
    })),
    isKeyRegistered: (...args: unknown[]) => mockIsKeyRegistered(...args),
    fetchAllConversations: (...args: unknown[]) =>
      mockFetchAllConversations(...args),
    registerKey: (...args: unknown[]) => mockRegisterKey(...args),
    clearKeyCache: jest.fn(),
  },
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: { isUnlocked: () => true },
}));

let mockActiveAddress: string | null = null;
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      wallet: mockActiveAddress
        ? {
            activeAccountId: 'active',
            accounts: [{ id: 'active', address: mockActiveAddress }],
          }
        : null,
    }),
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMessagesStore } from '@/store/messagesStore';

const A = 'ACCOUNTA';
const B = 'ACCOUNTB';
const unavailable = new Error("Couldn't check messaging status.");

const store = () => useMessagesStore.getState();
const answer = () => ({
  isKeyRegistered: store().isKeyRegistered,
  keyCheckedAddress: store().keyCheckedAddress,
});
const UNKNOWN = { isKeyRegistered: null, keyCheckedAddress: null };
const switchTo = (address: string) => {
  mockActiveAddress = address;
  return store().loadCachedThreads(address);
};
const check = (address: string, registered: boolean) => {
  mockIsKeyRegistered.mockResolvedValueOnce(registered);
  return store().checkKeyRegistration(address);
};
const failCheck = async (address: string) => {
  mockIsKeyRegistered.mockRejectedValueOnce(unavailable);
  await expect(store().checkKeyRegistration(address)).rejects.toBe(unavailable);
};

beforeEach(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockIsKeyRegistered.mockReset();
  mockFetchAllConversations.mockReset().mockResolvedValue({
    conversations: new Map(),
    failed: [],
    confirmedIds: [],
    stop: 'complete',
    maxId: null,
  });
  await store().clearCache();
  await AsyncStorage.clear();
  useMessagesStore.setState({ isLoading: false, lastError: null });
  await switchTo(A);
});
afterEach(() => jest.restoreAllMocks());

it('the answer is unknown after an adopt, a clear and at the start', async () => {
  expect(useMessagesStore.getInitialState()).toMatchObject(UNKNOWN);
  expect(answer()).toEqual(UNKNOWN);

  await check(A, true);
  expect(answer()).toEqual({ isKeyRegistered: true, keyCheckedAddress: A });
  await switchTo(B);
  expect(answer()).toEqual(UNKNOWN);

  await check(B, false);
  expect(answer()).toEqual({ isKeyRegistered: false, keyCheckedAddress: B });
  await store().clearCache();
  expect(answer()).toEqual(UNKNOWN);
});

it("adopting an account keeps that account's own answer", async () => {
  await check(B, true); // the inbox checks before the store switches
  const seen: unknown[] = [];
  const stop = useMessagesStore.subscribe((s) => seen.push(s.isKeyRegistered));
  await switchTo(B);
  stop();
  expect(store().currentUserAddress).toBe(B);
  expect(answer()).toEqual({ isKeyRegistered: true, keyCheckedAddress: B });
  expect(seen).not.toContain(null);
});

it('registering records the account it is for', async () => {
  mockRegisterKey.mockResolvedValueOnce('TX');
  await store().registerMessagingKey(A);
  expect(answer()).toEqual({ isKeyRegistered: true, keyCheckedAddress: A });
});

describe('an unavailable checkKeyRegistration', () => {
  it.each([true, false])(
    'keeps %s for the same account',
    async (registered) => {
      await check(A, registered);
      await failCheck(A);
      expect(answer()).toEqual({
        isKeyRegistered: registered,
        keyCheckedAddress: A,
      });
    }
  );

  it("for B never leaves A's answer in place", async () => {
    await check(A, true);
    await failCheck(B);
    expect(store().currentUserAddress).toBe(A);
    expect(answer()).toEqual(UNKNOWN);
  });

  it("for A never leaves B's answer in place, though the store holds A", async () => {
    await check(B, false);
    expect(store().currentUserAddress).toBe(A);
    await failCheck(A);
    expect(answer()).toEqual(UNKNOWN);
  });

  it('writes nothing once a newer check has answered', async () => {
    let fail!: (error: Error) => void;
    mockIsKeyRegistered.mockReturnValueOnce(
      new Promise((_, reject) => (fail = reject))
    );
    const older = store().checkKeyRegistration(A);
    await check(B, true);

    fail(unavailable);
    await expect(older).rejects.toBe(unavailable);
    expect(answer()).toEqual({ isKeyRegistered: true, keyCheckedAddress: B });
  });
});

describe('an unavailable lookup in fetchAllThreads', () => {
  it('keeps the known answer, sets lastError and releases the guard', async () => {
    await check(A, true);
    mockIsKeyRegistered.mockRejectedValueOnce(unavailable);

    await store().fetchAllThreads(A);

    expect(answer()).toEqual({ isKeyRegistered: true, keyCheckedAddress: A });
    expect(store().lastError).toBe(unavailable.message);
    expect(store().isLoading).toBe(false);
    expect(mockFetchAllConversations).not.toHaveBeenCalled();

    mockIsKeyRegistered.mockResolvedValueOnce(true);
    await store().fetchAllThreads(A);
    expect(mockFetchAllConversations).toHaveBeenCalledTimes(1);
    expect(store().lastError).toBeNull();
  });

  it("drops another account's answer", async () => {
    await check(B, false);
    mockIsKeyRegistered.mockRejectedValueOnce(unavailable);

    await store().fetchAllThreads(A);

    expect(answer()).toEqual(UNKNOWN);
  });

  it('writes nothing once the store has switched account', async () => {
    let fail!: (error: Error) => void;
    mockIsKeyRegistered.mockReturnValueOnce(
      new Promise((_, reject) => (fail = reject))
    );
    const sync = store().fetchAllThreads(A);
    await new Promise((r) => setImmediate(r));
    await switchTo(B);
    await check(B, true);

    fail(unavailable);
    await sync;

    expect(answer()).toEqual({ isKeyRegistered: true, keyCheckedAddress: B });
    expect(store().lastError).toBeNull();
  });
});
