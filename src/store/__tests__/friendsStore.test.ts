/**
 * A friends list that could not be read is not an empty list. A change made
 * after a failed load reads the list again first, and writes nothing while it
 * still cannot be read; only then is the saved list safe from being replaced by
 * one that holds just the new friend.
 */
const mockStored = new Map<string, string>();
// How many more reads of a key reject.
const mockReadFailures = new Map<string, number>();
// Reads of a key wait for this promise, when one is set.
let mockReadGate: Promise<void> | null = null;

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => {
      const value = mockStored.get(key) ?? null;
      const failures = mockReadFailures.get(key) ?? 0;
      if (mockReadGate) await mockReadGate;
      if (failures > 0) {
        mockReadFailures.set(key, failures - 1);
        throw new Error('read failed');
      }
      return value;
    }),
    setItem: jest.fn(async (key: string, value: string) => {
      await Promise.resolve();
      mockStored.set(key, value);
    }),
  },
}));

const mockGetAddress = jest.fn();
jest.mock('@/services/network/config', () => ({
  networkWithCapability: () => 'voi-mainnet',
}));
jest.mock('@/services/envoi', () => ({
  EnvoiService: {
    forNetwork: () => ({
      getAddress: (name: string) => mockGetAddress(name),
    }),
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { runWipeResets } from '@/services/wipe/gate';
import type { Friend } from '@/types/social';
import { useFriendsStore } from '../friendsStore';

const KEY = '@friends/list';
const UNREADABLE =
  "Your friends list couldn't be read, so nothing was changed. Try again.";
const getItem = AsyncStorage.getItem as jest.Mock;
const setItem = AsyncStorage.setItem as jest.Mock;

const friend = (envoiName: string): Friend => ({
  id: `id-${envoiName}`,
  envoiName,
  address: `ADDRESS-${envoiName}`,
  addedAt: 1,
  isFavorite: false,
  profileLastUpdated: 1,
});
const SAVED = JSON.stringify([friend('alice'), friend('bob')]);

const store = () => useFriendsStore.getState();
const storedFriends = (): Friend[] => JSON.parse(mockStored.get(KEY) ?? '[]');
const names = (friends: Friend[]) => friends.map((f) => f.envoiName);

/** Hold every read that starts from now on; returns the release. */
function holdReads(): () => void {
  let release: () => void = () => {};
  mockReadGate = new Promise((resolve) => (release = resolve));
  return () => {
    mockReadGate = null;
    release();
  };
}

/** Each action that changes the list, applied to a saved friend. */
const changes: [string, () => Promise<unknown>][] = [
  ['removeFriend', () => store().removeFriend('alice')],
  ['toggleFavorite', () => store().toggleFavorite('alice')],
  ['updateFriendNotes', () => store().updateFriendNotes('alice', 'hi')],
];
const quietChanges: [string, () => Promise<unknown>][] = [
  ['refreshFriendProfile', () => store().refreshFriendProfile('alice')],
  ['refreshAllProfiles', () => store().refreshAllProfiles()],
  ['updateLastInteraction', () => store().updateLastInteraction('alice', 9)],
];

beforeEach(() => {
  runWipeResets();
  mockStored.clear();
  mockReadFailures.clear();
  mockReadGate = null;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockGetAddress.mockImplementation(async (name: string) => ({
    name,
    address: `ADDRESS-${name}`,
  }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('loading the friends list', () => {
  test('a rejected read is reported and leaves the store uninitialized', async () => {
    mockStored.set(KEY, SAVED);
    mockReadFailures.set(KEY, 1);

    await store().initialize();
    expect(store()).toMatchObject({
      isInitialized: false,
      isLoading: false,
      lastError: 'Failed to load friends',
    });

    // The next mount reads it again.
    await store().initialize();
    expect(store()).toMatchObject({ isInitialized: true, lastError: null });
    expect(names(store().friends)).toEqual(['alice', 'bob']);
  });

  test('a rejected read keeps a store that was already loaded', async () => {
    mockStored.set(KEY, SAVED);
    await store().initialize();
    mockReadFailures.set(KEY, 1);

    await store().initialize();
    expect(store().isInitialized).toBe(true);
    expect(names(store().friends)).toEqual(['alice', 'bob']);
  });

  test('concurrent calls read storage once', async () => {
    mockStored.set(KEY, SAVED);
    await Promise.all([store().initialize(), store().initialize()]);
    expect(getItem).toHaveBeenCalledTimes(1);
    expect(store().isInitialized).toBe(true);
  });

  test('a load after a wipe does not join one the wipe dropped', async () => {
    const release = holdReads();
    const dropped = store().initialize();
    runWipeResets();
    const fresh = store().initialize();
    release();
    await Promise.all([dropped, fresh]);
    expect(store().isInitialized).toBe(true);
  });

  test('a list that is not valid JSON still allows adding', async () => {
    mockStored.set(KEY, '{not json');
    await store().initialize();
    expect(store()).toMatchObject({
      friends: [],
      isInitialized: true,
      lastError: 'Failed to load friends',
    });

    await store().addFriend('carol');
    expect(names(storedFriends())).toEqual(['carol']);
  });
});

describe('changes after a failed load', () => {
  test('an add reads the list again and keeps the saved friends', async () => {
    mockStored.set(KEY, SAVED);
    mockReadFailures.set(KEY, 1);
    await store().initialize();

    await store().addFriend('carol');
    expect(names(storedFriends())).toEqual(['alice', 'bob', 'carol']);
    expect(names(store().friends)).toEqual(['alice', 'bob', 'carol']);
  });

  test('an add with no load at all keeps the saved friends', async () => {
    mockStored.set(KEY, SAVED);
    await store().addFriend('carol');
    expect(names(storedFriends())).toEqual(['alice', 'bob', 'carol']);
  });

  test('an add of a friend who is already saved is refused', async () => {
    mockStored.set(KEY, SAVED);
    await expect(store().addFriend('alice')).rejects.toThrow('already exists');
    expect(mockStored.get(KEY)).toBe(SAVED);
  });

  test('an add while the list still cannot be read writes nothing', async () => {
    mockStored.set(KEY, SAVED);
    mockReadFailures.set(KEY, Infinity);
    await store().initialize();

    await expect(store().addFriend('carol')).rejects.toThrow(UNREADABLE);
    expect(setItem).not.toHaveBeenCalled();
    expect(mockStored.get(KEY)).toBe(SAVED);
    expect(store().isLoading).toBe(false);
  });

  test.each(changes)('%s rejects and writes nothing', async (_, change) => {
    mockStored.set(KEY, SAVED);
    mockReadFailures.set(KEY, Infinity);
    await expect(change()).rejects.toThrow(UNREADABLE);
    expect(setItem).not.toHaveBeenCalled();
    expect(store().isLoading).toBe(false);
  });

  test.each(quietChanges)(
    '%s resolves, logs and writes nothing',
    async (_, change) => {
      mockStored.set(KEY, SAVED);
      mockReadFailures.set(KEY, Infinity);
      await expect(change()).resolves.toBeUndefined();
      expect(console.error).toHaveBeenCalled();
      expect(setItem).not.toHaveBeenCalled();
      expect(store().isLoading).toBe(false);
    }
  );

  test.each([...changes, ...quietChanges])(
    '%s applies to the saved list once it can be read',
    async (_, change) => {
      mockStored.set(KEY, SAVED);
      mockReadFailures.set(KEY, 1);
      await store().initialize();

      await change();
      expect(setItem).toHaveBeenCalledTimes(1);
      expect(names(storedFriends())).toContain('bob');
      expect(storedFriends()).not.toEqual(JSON.parse(SAVED));
      expect(store().friends).toEqual(storedFriends());
    }
  );
});

describe('a wipe while the list is read again', () => {
  test('an add is refused and writes nothing', async () => {
    mockStored.set(KEY, SAVED);
    const release = holdReads();
    const adding = store().addFriend('carol');
    runWipeResets();
    release();
    await expect(adding).rejects.toThrow('Friends were deleted');
    expect(setItem).not.toHaveBeenCalled();
    expect(store()).toMatchObject({
      friends: [],
      isInitialized: false,
      isLoading: false,
      lastError: null,
    });
  });

  test.each([...changes, ...quietChanges])(
    '%s returns and writes nothing',
    async (_, change) => {
      mockStored.set(KEY, SAVED);
      const release = holdReads();
      const changing = change();
      runWipeResets();
      release();
      await expect(changing).resolves.toBeUndefined();
      expect(setItem).not.toHaveBeenCalled();
      expect(store()).toMatchObject({
        friends: [],
        isInitialized: false,
        isLoading: false,
      });
    }
  );

  test('an add whose name lookup outlives the wipe writes nothing', async () => {
    mockStored.set(KEY, SAVED);
    await store().initialize();
    let resolveLookup: (profile: unknown) => void = () => {};
    const lookupStarted = new Promise<void>((started) =>
      mockGetAddress.mockImplementation(() => {
        started();
        return new Promise((resolve) => (resolveLookup = resolve));
      })
    );
    const adding = store().addFriend('carol');
    await lookupStarted;
    runWipeResets();
    resolveLookup({ name: 'carol', address: 'ADDRESS-carol' });
    await expect(adding).rejects.toThrow('Friends were deleted');
    expect(setItem).not.toHaveBeenCalled();
    expect(store().friends).toEqual([]);
  });
});
