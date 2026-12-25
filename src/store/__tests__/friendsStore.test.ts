/**
 * A friends list that could not be read is not an empty list. A change made
 * after a failed load reads the list again first, and writes nothing while it
 * still cannot be read; only then is the saved list safe from being replaced by
 * one that holds just the new friend.
 *
 * Changes that overlap, or that land during a network lookup, must all survive:
 * each one applies to the list as it is when its own save starts.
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

const mockGetName = jest.fn();
const mockGetAddress = jest.fn();
const mockNfd = {
  getName: jest.fn(),
  getAddress: jest.fn(),
  checkNames: jest.fn(),
};
jest.mock('@/services/names/nfd', () => ({
  NfdNameService: { forNetwork: jest.fn(() => mockNfd) },
}));
import { EnvoiService } from '@/services/envoi';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { setCustomNetworks } from '@/services/network/config';
const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
jest.mock('@/services/envoi', () => ({
  EnvoiService: {
    forNetwork: jest.fn(() => ({
      getName: (address: string) => mockGetName(address),
      getAddress: (name: string) => mockGetAddress(name),
    })),
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { runWipeResets } from '@/services/wipe/gate';
import {
  FriendAlreadyExistsError,
  FriendNotFoundError,
  FriendStorageError,
  type Friend,
} from '@/types/social';
import { renderHook } from '@testing-library/react-native';
import { addressSpellings } from '@/utils/__tests__/addressSpellings';
import {
  useFriendByAddressOrName,
  useIsFriend,
  useNetworkFriends,
  useFriendsStore,
  useSortedFriends,
} from '../friendsStore';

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
  ['removeFriend', () => store().removeFriend('id-alice')],
  ['toggleFavorite', () => store().toggleFavorite('id-alice')],
  ['updateFriendNotes', () => store().updateFriendNotes('id-alice', 'hi')],
];
const refreshes: [string, () => Promise<void>][] = [
  ['refreshFriendProfile', () => store().refreshFriendProfile('id-alice', VOI)],
  ['refreshAllProfiles', () => store().refreshAllProfiles(VOI)],
];
const quietChanges: [string, () => Promise<unknown>][] = [
  ...refreshes,
  ['updateLastInteraction', () => store().updateLastInteraction('id-alice', 9)],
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

  test('a failure stays while the list is read again', async () => {
    mockStored.set(KEY, SAVED);
    mockReadFailures.set(KEY, 1);
    await store().initialize();
    const release = holdReads();
    const again = store().initialize();
    expect(store().lastError).toBe('Failed to load friends');
    release();
    await again;
    expect(store().lastError).toBeNull();
  });
});

describe('a saved list that is damaged', () => {
  const damaged: [string, string][] = [
    ['not valid JSON', '{not json'],
    ['not a list', '{"alice":1}'],
    ['null', 'null'],
  ];

  test.each(damaged)(
    '%s is not loaded, and a change neither applies nor replaces it',
    async (_, saved) => {
      mockStored.set(KEY, saved);
      await store().initialize();
      expect(store()).toMatchObject({
        friends: [],
        isInitialized: false,
        isLoading: false,
        isListDamaged: true,
        lastError: 'Failed to load friends',
      });

      await expect(store().addFriend('carol', VOI)).rejects.toThrow(
        FriendStorageError
      );
      expect(setItem).not.toHaveBeenCalled();
      expect(mockStored.get(KEY)).toBe(saved);
    }
  );

  test('one damaged row is skipped and the others load', async () => {
    mockStored.set(KEY, JSON.stringify([null, { id: 1 }, friend('alice')]));
    await store().initialize();
    expect(store()).toMatchObject({
      isInitialized: true,
      isListDamaged: false,
    });
    expect(names(store().friends)).toEqual(['alice']);
  });

  test('a new list replaces it and can be added to', async () => {
    mockStored.set(KEY, '{not json');
    await store().initialize();
    await store().startNewList();
    expect(mockStored.get(KEY)).toBe('[]');
    expect(store()).toMatchObject({
      friends: [],
      isInitialized: true,
      isListDamaged: false,
      lastError: null,
    });
    await store().addFriend('carol', VOI);
    expect(names(storedFriends())).toEqual(['carol']);
  });

  test('a list that was repaired in the meantime is kept', async () => {
    mockStored.set(KEY, '{not json');
    await store().initialize();
    mockStored.set(KEY, SAVED);
    await store().startNewList();
    expect(mockStored.get(KEY)).toBe(SAVED);
    expect(names(store().friends)).toEqual(['alice', 'bob']);
  });

  test('a list that only failed to be read is not replaced', async () => {
    mockStored.set(KEY, SAVED);
    mockReadFailures.set(KEY, 2);
    await store().initialize();
    await expect(store().startNewList()).rejects.toThrow(FriendStorageError);
    expect(mockStored.get(KEY)).toBe(SAVED);
  });

  test('a failed save leaves the damaged list as it was', async () => {
    mockStored.set(KEY, '{not json');
    await store().initialize();
    setItem.mockRejectedValueOnce(new Error('disk full'));
    await expect(store().startNewList()).rejects.toThrow('disk full');
    expect(store()).toMatchObject({
      isInitialized: false,
      isListDamaged: true,
    });
    expect(mockStored.get(KEY)).toBe('{not json');
  });

  test('a wipe while it is replaced writes and installs nothing', async () => {
    mockStored.set(KEY, '{not json');
    await store().initialize();
    const release = holdReads();
    const replacing = store().startNewList();
    runWipeResets();
    release();
    await replacing;
    expect(setItem).not.toHaveBeenCalled();
    expect(store()).toMatchObject({
      isInitialized: false,
      isListDamaged: false,
    });
  });
});

describe('changes after a failed load', () => {
  test('an add reads the list again and keeps the saved friends', async () => {
    mockStored.set(KEY, SAVED);
    mockReadFailures.set(KEY, 1);
    await store().initialize();

    await store().addFriend('carol', VOI);
    expect(names(storedFriends())).toEqual(['alice', 'bob', 'carol']);
    expect(names(store().friends)).toEqual(['alice', 'bob', 'carol']);
  });

  test('an add with no load at all keeps the saved friends', async () => {
    mockStored.set(KEY, SAVED);
    await store().addFriend('carol', VOI);
    expect(names(storedFriends())).toEqual(['alice', 'bob', 'carol']);
  });

  test('an add of a friend who is already saved is refused', async () => {
    mockStored.set(KEY, SAVED);
    await expect(store().addFriend('alice', VOI)).rejects.toThrow(
      'alice is already in your friends'
    );
    expect(mockStored.get(KEY)).toBe(SAVED);
  });

  test('an add while the list still cannot be read writes nothing', async () => {
    mockStored.set(KEY, SAVED);
    mockReadFailures.set(KEY, Infinity);
    await store().initialize();

    await expect(store().addFriend('carol', VOI)).rejects.toThrow(UNREADABLE);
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
    const adding = store().addFriend('carol', VOI);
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
    const adding = store().addFriend('carol', VOI);
    await lookupStarted;
    runWipeResets();
    resolveLookup({ name: 'carol', address: 'ADDRESS-carol' });
    await expect(adding).rejects.toThrow('Friends were deleted');
    expect(setItem).not.toHaveBeenCalled();
    expect(store().friends).toEqual([]);
  });
});

describe('a saved address and its Envoi name', () => {
  const saved = {
    ...friend('alice'),
    avatar: 'saved avatar',
    bio: 'saved bio',
    socialLinks: { site: 'saved site' },
  };
  const pending = {
    ...saved,
    nameAddress: 'NEW-alice',
    dismissedNameAddress: 'OLD-alice',
  };
  const profile = {
    name: 'alice',
    address: 'NEW-alice',
    avatar: 'new avatar',
    bio: 'new bio',
    socialLinks: { site: 'new site' },
  };

  function seed(entry: Friend) {
    mockStored.set(KEY, JSON.stringify([entry]));
  }

  function expectSaved(entry: Friend) {
    expect(store().friends).toStrictEqual([entry]);
    expect(storedFriends()).toStrictEqual([entry]);
  }

  test.each(refreshes)(
    '%s flags a new address and keeps the saved profile',
    async (_, refresh) => {
      seed(saved);
      mockGetAddress.mockResolvedValue(profile);
      await refresh();
      expectSaved({ ...saved, nameAddress: profile.address });
    }
  );

  test.each(refreshes)(
    '%s updates a matching profile and clears both address flags',
    async (_, refresh) => {
      seed(pending);
      mockGetAddress.mockResolvedValue({ ...profile, address: saved.address });
      await refresh();
      const profileLastUpdated = store().friends[0].profileLastUpdated;
      expect(profileLastUpdated).toBeGreaterThan(saved.profileLastUpdated);
      expectSaved({
        ...saved,
        avatar: profile.avatar,
        bio: profile.bio,
        socialLinks: profile.socialLinks,
        profileLastUpdated,
      });
    }
  );

  test.each(refreshes)(
    '%s ignores a dismissed address but flags a different one',
    async (_, refresh) => {
      const dismissed = { ...saved, dismissedNameAddress: 'OLD-alice' };
      seed(dismissed);
      mockGetAddress.mockResolvedValue({
        ...profile,
        address: dismissed.dismissedNameAddress,
      });
      await refresh();
      expectSaved(dismissed);
      mockGetAddress.mockResolvedValue(profile);
      await refresh();
      expectSaved(pending);
      mockGetAddress.mockResolvedValue({
        ...profile,
        address: dismissed.dismissedNameAddress,
      });
      await refresh();
      expectSaved(dismissed);
    }
  );

  test.each(refreshes)(
    '%s preserves the friend on a missing or failed lookup',
    async (_, refresh) => {
      seed(pending);
      mockGetAddress
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error('offline'));
      await refresh();
      expectSaved(pending);
      await refresh();
      expectSaved(pending);
    }
  );

  test('keepSavedAddress dismisses the current address without changing the profile', async () => {
    seed(pending);
    await store().keepSavedAddress('id-alice', pending.nameAddress!);
    expectSaved({ ...saved, dismissedNameAddress: pending.nameAddress });
  });

  test('switchToNameAddress saves the new address without the old profile before refreshing it', async () => {
    seed({
      ...pending,
      networkNames: { [ALGO]: { name: 'old.algo', checkedAt: 1 } },
    });
    mockGetAddress.mockResolvedValue(profile);
    await store().switchToNameAddress('id-alice', pending.nameAddress!);
    expect(JSON.parse(setItem.mock.calls[0][1])).toStrictEqual([
      { ...friend('alice'), address: pending.nameAddress },
    ]);
    expect(mockGetAddress).toHaveBeenCalledWith('alice');
    expectSaved({
      ...friend('alice'),
      address: pending.nameAddress,
      avatar: profile.avatar,
      bio: profile.bio,
      socialLinks: profile.socialLinks,
      profileLastUpdated: expect.any(Number),
    });
  });

  const choices = ['keepSavedAddress', 'switchToNameAddress'] as const;

  test.each(choices)(
    '%s leaves a friend without a pending address alone',
    async (action) => {
      seed(saved);
      await store()[action]('id-alice', 'NEW-alice');
      expectSaved(saved);
      expect(mockGetAddress).not.toHaveBeenCalled();
    }
  );

  test.each(choices)(
    '%s leaves the friend alone when the pending address is no longer the one shown',
    async (action) => {
      seed(pending);
      await store()[action]('id-alice', 'SHOWN-EARLIER');
      expectSaved(pending);
      expect(mockGetAddress).not.toHaveBeenCalled();
    }
  );

  test.each(choices)('%s rejects an unknown friend', async (action) => {
    seed(pending);
    await expect(store()[action]('id-bob', 'NEW-bob')).rejects.toThrow(
      FriendNotFoundError
    );
    expectSaved(pending);
  });

  test.each(choices)(
    '%s reports a failed save and keeps the pending address',
    async (action) => {
      seed(pending);
      setItem.mockRejectedValueOnce(new Error('disk full'));
      await expect(
        store()[action]('id-alice', pending.nameAddress!)
      ).rejects.toThrow(FriendStorageError);
      expect(store().lastError).toBe('disk full');
      expectSaved(pending);
      expect(mockGetAddress).not.toHaveBeenCalled();
    }
  );
});

describe('changes that overlap', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const named = (name: string) =>
    store().friends.find((f) => f.envoiName === name);

  /**
   * Start `action` and hold it at its name lookup, which finds a changed
   * profile. Later lookups are not held. The release resolves with the action.
   */
  async function holdAtLookup<T>(action: () => Promise<T>) {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const lookup = mockGetAddress.getMockImplementation();
    mockGetAddress.mockImplementation(async (name: string) => {
      await held;
      return {
        name,
        address: `NEW-${name}`,
        avatar: `avatar-${name}`,
        bio: `bio-${name}`,
        socialLinks: { site: name },
      };
    });
    const done = action();
    await flush();
    expect(mockGetAddress).toHaveBeenCalled();
    mockGetAddress.mockImplementation(lookup);
    return () => {
      release();
      return done;
    };
  }

  /** Hold the next save, which never reaches storage; returns the release. */
  function holdNextSave(): () => void {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    setItem.mockImplementationOnce(() => held);
    return release;
  }

  beforeEach(async () => {
    mockGetAddress.mockClear();
    mockStored.set(KEY, SAVED);
    await store().initialize();
    setItem.mockClear();
  });

  afterEach(() => {
    expect(store().isLoading).toBe(false);
  });

  test.each(refreshes)(
    '%s compares the lookup with the address saved by an overlapping switch',
    async (_, refresh) => {
      mockStored.set(
        KEY,
        JSON.stringify([{ ...friend('alice'), nameAddress: 'NEW-alice' }])
      );
      await store().initialize();
      mockGetAddress.mockResolvedValue({ name: 'alice', address: 'NEW-alice' });
      const finish = await holdAtLookup(refresh);
      await store().switchToNameAddress('id-alice', 'NEW-alice');
      await finish();
      expect(named('alice')).toMatchObject({
        address: 'NEW-alice',
        avatar: 'avatar-alice',
      });
      expect(named('alice')).not.toHaveProperty('nameAddress');
      expect(storedFriends()).toStrictEqual(store().friends);
    }
  );

  test.each(refreshes)(
    'a friend added during %s is kept alongside the new address notice',
    async (_, refresh) => {
      const finish = await holdAtLookup(refresh);
      await store().addFriend('carol', VOI);
      await finish();
      expect(names(store().friends)).toEqual(['alice', 'bob', 'carol']);
      expect(named('alice')).toStrictEqual({
        ...friend('alice'),
        nameAddress: 'NEW-alice',
      });
      expect(named('carol')?.address).toBe('ADDRESS-carol');
      expect(storedFriends()).toEqual(
        JSON.parse(JSON.stringify(store().friends))
      );
    }
  );

  test.each(refreshes)(
    'a friend removed during %s stays removed',
    async (_, refresh) => {
      const finish = await holdAtLookup(refresh);
      await store().removeFriend('id-alice');
      await finish();
      expect(names(store().friends)).toEqual(['bob']);
      expect(names(storedFriends())).toEqual(['bob']);
    }
  );

  test.each(refreshes)(
    'a note, favorite and interaction changed during %s are kept',
    async (_, refresh) => {
      const finish = await holdAtLookup(refresh);
      await store().updateFriendNotes('id-alice', 'hi');
      await store().toggleFavorite('id-alice');
      await store().updateLastInteraction('id-alice', 9);
      await finish();
      const expected = {
        address: 'ADDRESS-alice',
        nameAddress: 'NEW-alice',
        notes: 'hi',
        isFavorite: true,
        lastInteraction: 9,
      };
      expect(named('alice')).toMatchObject(expected);
      expect(storedFriends()[0]).toMatchObject(expected);
    }
  );

  test.each(refreshes)(
    '%s saves nothing when no profile came back',
    async (_, refresh) => {
      mockGetAddress.mockResolvedValue(null);
      await refresh();
      expect(setItem).not.toHaveBeenCalled();
      expect(store().friends).toEqual(JSON.parse(SAVED));
    }
  );

  test('a friend removed during an add stays removed', async () => {
    const finish = await holdAtLookup(() => store().addFriend('carol', VOI));
    await store().removeFriend('id-alice');
    await finish();
    expect(names(storedFriends())).toEqual(['bob', 'carol']);
  });

  test('two adds at once are both stored', async () => {
    await Promise.all([
      store().addFriend('carol', VOI),
      store().addFriend('dave', VOI),
    ]);
    expect(names(storedFriends())).toEqual(['alice', 'bob', 'carol', 'dave']);
    expect(names(store().friends)).toEqual(names(storedFriends()));
  });

  test.each([
    ['the same name', 'carol'],
    ['another spelling of the name', ' Carol'],
  ])('%s added twice at once is stored once', async (_, second) => {
    mockGetAddress.mockImplementation(async (name: string) => ({
      name: name.trim().toLowerCase(),
      address: 'ADDRESS-carol',
    }));
    const results = await Promise.allSettled([
      store().addFriend('carol', VOI),
      store().addFriend(second, VOI),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(
      FriendAlreadyExistsError
    );
    expect(names(storedFriends())).toEqual(['alice', 'bob', 'carol']);
  });

  test('two adds at once do not pass the limit', async () => {
    useFriendsStore.setState({
      friends: Array.from({ length: 499 }, (_, i) => friend(`friend-${i}`)),
    });
    const results = await Promise.allSettled([
      store().addFriend('carol', VOI),
      store().addFriend('dave', VOI),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect((results[1] as PromiseRejectedResult).reason.message).toBe(
      'Maximum number of friends (500) reached'
    );
    expect(storedFriends()).toHaveLength(500);
  });

  test('changes to different friends at once are all stored', async () => {
    await Promise.all([
      store().updateFriendNotes('id-alice', 'hi'),
      store().toggleFavorite('id-bob'),
      store().updateLastInteraction('id-bob', 9),
    ]);
    expect(storedFriends()).toMatchObject([
      { envoiName: 'alice', notes: 'hi', isFavorite: false },
      { envoiName: 'bob', isFavorite: true, lastInteraction: 9 },
    ]);
  });

  test('a friend removed first is not brought back by a later change', async () => {
    await Promise.all([
      store().removeFriend('id-alice'),
      store().updateFriendNotes('id-alice', 'hi'),
    ]);
    expect(names(storedFriends())).toEqual(['bob']);
    expect(names(store().friends)).toEqual(['bob']);
  });

  test('a failed save does not block the next change', async () => {
    setItem.mockImplementationOnce(async () => {
      throw new Error('disk full');
    });
    const removing = store().removeFriend('id-alice');
    const noting = store().updateFriendNotes('id-bob', 'hi');
    await expect(removing).rejects.toThrow('disk full');
    await expect(noting).resolves.toBeUndefined();
    expect(storedFriends()).toMatchObject([
      { envoiName: 'alice' },
      { envoiName: 'bob', notes: 'hi' },
    ]);
  });

  test('a refresh whose save fails resolves and keeps the list', async () => {
    setItem.mockImplementationOnce(async () => {
      throw new Error('disk full');
    });
    await expect(store().refreshAllProfiles(VOI)).resolves.toBeUndefined();
    expect(store().friends).toEqual(JSON.parse(SAVED));
  });

  test('a wipe while a change is queued writes nothing', async () => {
    const release = holdNextSave();
    const saving = store().addFriend('carol', VOI);
    await flush();
    const queued = store().toggleFavorite('id-alice');
    await flush();
    runWipeResets();
    release();
    await expect(saving).rejects.toThrow('Friends were deleted');
    await expect(queued).resolves.toBeUndefined();
    // Only the save that was under way when the wipe started.
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(store()).toMatchObject({ friends: [], lastError: null });
  });

  test('a save that fails after a wipe leaves the store reset', async () => {
    let fail: () => void = () => {};
    setItem.mockImplementationOnce(
      () =>
        new Promise(
          (_, reject) => (fail = () => reject(new Error('disk full')))
        )
    );
    const removing = store().removeFriend('id-alice');
    await flush();
    runWipeResets();
    fail();
    await expect(removing).resolves.toBeUndefined();
    expect(store()).toMatchObject({ friends: [], lastError: null });
  });

  test('a save that never settles does not block friends after a wipe', async () => {
    holdNextSave();
    void store().toggleFavorite('id-alice');
    await flush();
    runWipeResets();
    mockStored.clear();
    void store().addFriend('carol', VOI);
    await flush();
    expect(names(storedFriends())).toEqual(['carol']);
  });
});

describe('friends by address', () => {
  const {
    canonical: address,
    alternatives: [alias],
  } = addressSpellings();
  const alice = { ...friend('alice'), address };
  const bob = { ...friend('bob'), address: alias };
  const seed = (...entries: unknown[]) =>
    mockStored.set(KEY, JSON.stringify(entries));
  beforeEach(() => {
    mockGetName.mockReset().mockResolvedValue(null);
  });
  it('loads legacy rows exactly by id without rewriting storage', async () => {
    seed(alice, bob);
    await store().initialize();
    expect(store().friends).toStrictEqual([alice, bob]);
    expect(store().getFriend(alice.id)).toEqual(alice);
    expect(store().getFriendByName('ALICE', VOI)).toEqual(alice);
    expect(setItem).not.toHaveBeenCalled();
  });
  it('normalizes restored rows and drops invalid nicknames without writing', async () => {
    seed(
      null,
      9,
      [],
      { address, envoiName: '', nickname: 'bob.voi' },
      { ...bob, nickname: '   Dr.  Bob ' }
    );
    await store().initialize();
    expect(store().friends).toEqual([
      { id: 'friend_legacy_' + address, address },
      { ...bob, nickname: 'Dr. Bob' },
    ]);
    expect(setItem).not.toHaveBeenCalled();
  });
  it('stores canonical addresses with a rollback-safe empty name and reloads without a name', async () => {
    const row = await store().addFriendByAddress(
      ' ' + alias + ' ',
      '   Bob ',
      VOI
    );
    expect(row.address).toBe(address);
    expect(storedFriends()[0]).toMatchObject({
      address,
      nickname: 'Bob',
      envoiName: '',
    });
    await store().initialize();
    expect(store().getFriend(row.id)?.envoiName).toBeUndefined();
    expect(store().getFriend(row.id)?.nickname).toBe('Bob');
  });
  it('rejects an invalid address or nickname before lookup', async () => {
    await expect(
      store().addFriendByAddress('bad', undefined, VOI)
    ).rejects.toMatchObject({
      code: 'INVALID_ADDRESS',
    });
    await expect(
      store().addFriendByAddress(address, 'alice.voi', VOI)
    ).rejects.toMatchObject({ code: 'INVALID_NICKNAME' });
    expect(mockGetName).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });
  it('refuses the address of an Envoi friend before lookup', async () => {
    seed(alice);
    await expect(
      store().addFriendByAddress(alias, undefined, VOI)
    ).rejects.toThrow('alice is already in your friends');
    expect(mockGetName).not.toHaveBeenCalled();
  });
  it('names a nicknamed friend once, in its own quotes, when refusing a duplicate', async () => {
    seed({ ...alice, nickname: 'Mom' });
    await expect(
      store().addFriendByAddress(alias, undefined, VOI)
    ).rejects.toThrow(/^\u201CMom\u201D is already in your friends$/);
  });
  it.each([alice, { ...alice, envoiName: '', nickname: 'Mom' }])(
    'refuses another Envoi name for an existing address %j',
    async (row) => {
      seed(row);
      mockGetAddress.mockResolvedValue({ name: 'second.voi', address: alias });
      await expect(store().addFriend('second.voi', VOI)).rejects.toThrow(
        row.envoiName || '“Mom”'
      );
      expect(setItem).not.toHaveBeenCalled();
    }
  );
  it('adopts the reverse name and profile', async () => {
    mockGetName.mockResolvedValue({
      name: 'a.voi',
      address,
      bio: 'hello',
      avatar: 'image',
    });
    expect(
      await store().addFriendByAddress(address, undefined, VOI)
    ).toMatchObject({
      envoiName: 'a.voi',
      address,
      bio: 'hello',
      avatar: 'image',
    });
    expect(mockGetName).toHaveBeenCalledWith(address);
  });
  it('adds by address when lookup throws', async () => {
    mockGetName.mockRejectedValue(new Error('offline'));
    expect(
      (await store().addFriendByAddress(address, undefined, VOI)).envoiName
    ).toBeUndefined();
    expect(storedFriends()).toHaveLength(1);
  });
  it('does not adopt a moved name or its profile on add or refresh', async () => {
    seed(friend('alice'));
    mockGetName.mockResolvedValue({ name: 'ALICE', address, bio: 'other' });
    const added = await store().addFriendByAddress(address, undefined, VOI);
    expect(added.envoiName).toBeUndefined();
    await store().refreshFriendProfile(added.id, VOI);
    expect(store().getFriend(added.id)?.envoiName).toBeUndefined();
    expect(store().getFriend(added.id)?.bio).toBeUndefined();
  });
  it('writes nothing after a wipe during reverse lookup', async () => {
    mockGetName.mockImplementation(async () => {
      runWipeResets();
      return { name: 'alice.voi', address };
    });
    await expect(
      store().addFriendByAddress(address, undefined, VOI)
    ).rejects.toThrow('Friends were deleted');
    expect(setItem).not.toHaveBeenCalled();
  });
  it('serializes concurrent adds of the same address', async () => {
    const results = await Promise.allSettled([
      store().addFriendByAddress(address, undefined, VOI),
      store().addFriendByAddress(alias, undefined, VOI),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(storedFriends()).toHaveLength(1);
  });
  it('sets and clears a nickname on all rows with the same canonical address', async () => {
    seed(alice, bob, friend('other'));
    await store().setFriendNickname(alice.id, ' Mom ');
    expect(storedFriends().map((f) => f.nickname)).toEqual([
      'Mom',
      'Mom',
      undefined,
    ]);
    await expect(
      store().setFriendNickname(alice.id, 'a.voi')
    ).rejects.toMatchObject({ code: 'INVALID_NICKNAME' });
    expect(setItem).toHaveBeenCalledTimes(1);
    await store().setFriendNickname(bob.id, '');
    for (const row of store().friends)
      expect(row).not.toHaveProperty('nickname');
  });
  it('skips a nickname save after a wipe', async () => {
    seed(alice);
    const release = holdReads();
    const saving = store().setFriendNickname(alice.id, 'Mom');
    runWipeResets();
    release();
    await saving;
    expect(setItem).not.toHaveBeenCalled();
  });
  it.each(refreshes)(
    '%s adopts a name only after a successful reverse lookup',
    async (_, refresh) => {
      seed({ ...alice, envoiName: '' });
      await refresh();
      expect(store().getFriend(alice.id)?.envoiName).toBeUndefined();
      expect(setItem).not.toHaveBeenCalled();
      mockGetName.mockResolvedValue({
        name: 'alice.voi',
        address,
        bio: 'hello',
      });
      await refresh();
      expect(store().getFriend(alice.id)).toMatchObject({
        envoiName: 'alice.voi',
        bio: 'hello',
      });
    }
  );
  it('searches nicknames and addresses and sorts favorites before local labels', async () => {
    seed(
      { ...alice, nickname: 'Zoe' },
      { ...bob, isFavorite: true },
      friend('Charlie'),
      { ...friend('anon'), address: 'BBB', envoiName: '' }
    );
    await store().initialize();
    expect(
      store()
        .searchFriends('zoE', VOI)
        .map((f) => f.id)
    ).toEqual([alice.id]);
    expect(store().searchFriends('bbb', VOI)).toHaveLength(1);
    const { result } = await renderHook(() => useSortedFriends(VOI));
    expect(result.current.map((f) => f.id)).toEqual([
      bob.id,
      'id-anon',
      'id-Charlie',
      alice.id,
    ]);
  });
  it('removes only the requested id', async () => {
    seed(alice, bob);
    await store().removeFriend(alice.id);
    expect(storedFriends()).toStrictEqual([bob]);
  });
});

describe('one address book across networks', () => {
  const address = addressSpellings().canonical;
  const profile = {
    name: 'alice.algo',
    address,
    avatar: 'algo.png',
    bio: 'ignored',
    socialLinks: { url: 'ignored' },
  };
  const saved = {
    ...friend('old.voi'),
    address,
    nickname: 'Mom',
    networkNames: { [ALGO]: { name: 'old.algo', checkedAt: 1 } },
  };
  beforeEach(() => {
    mockNfd.getAddress.mockResolvedValue(profile);
    mockNfd.getName.mockResolvedValue(profile);
  });
  it('saves an NFD name and rejects a case-insensitive duplicate before lookup', async () => {
    const row = await store().addFriend('alice.algo', ALGO);
    expect(mockNfd.getAddress).toHaveBeenCalledWith('alice.algo');
    expect(EnvoiService.forNetwork).not.toHaveBeenCalled();
    expect(row.networkNames?.[ALGO]).toEqual({
      name: 'alice.algo',
      avatar: 'algo.png',
      checkedAt: expect.any(Number),
    });
    expect(storedFriends()[0].networkNames).toEqual(row.networkNames);
    for (const field of [
      'envoiName',
      'bio',
      'avatar',
      'socialLinks',
      'nameAddress',
    ])
      expect(row).not.toHaveProperty(field);
    await expect(store().addFriend('ALICE.ALGO', ALGO)).rejects.toThrow(
      FriendAlreadyExistsError
    );
    expect(mockNfd.getAddress).toHaveBeenCalledTimes(1);
    expect(store().getFriendByName('Alice.algo', ALGO)?.address).toBe(address);
    expect(store().getFriendByName('Alice.algo', VOI)).toBeNull();
    expect(
      store().getFriendByName('Alice.algo', 'algorand-testnet')
    ).toBeNull();
    await expect(
      store().addFriendByAddress(address, undefined, VOI)
    ).rejects.toThrow(FriendAlreadyExistsError);
  });
  it('rejects unresolved NFD names without referring to Envoi', async () => {
    mockNfd.getAddress.mockResolvedValue(null);
    await expect(store().addFriend('missing.algo', ALGO)).rejects.toMatchObject(
      { message: expect.stringMatching(/^Invalid (?!.*Envoi)/) }
    );
    expect(setItem).not.toHaveBeenCalled();
  });
  it.each([
    ['alice.algo', ALGO],
    ['alice.voi', VOI],
  ])(
    'says that %s could not be looked up when the lookup fails',
    async (name, network) => {
      const lookup = network === VOI ? mockGetAddress : mockNfd.getAddress;
      lookup.mockRejectedValueOnce(new Error('503'));
      const text =
        "Couldn't look up this name. Check your connection and try again.";
      await expect(store().addFriend(name, network)).rejects.toThrow(text);
      expect(store()).toMatchObject({ isLoading: false, lastError: text });
      expect(setItem).not.toHaveBeenCalled();
    }
  );
  it('still resolves Voi names through Envoi', async () => {
    const row = await store().addFriend('alice.voi', VOI);
    expect(EnvoiService.forNetwork).toHaveBeenCalledWith(VOI);
    expect(mockGetAddress).toHaveBeenCalledWith('alice.voi');
    expect(row.envoiName).toBe('alice.voi');
    expect(row.networkNames).toBeUndefined();
  });
  it.each([true, false])(
    'adopts a reverse NFD name only if the address matches (%s)',
    async (matches) => {
      mockNfd.getName.mockResolvedValue({
        ...profile,
        address: matches ? address : 'other',
      });
      const row = await store().addFriendByAddress(address, 'Mom', ALGO);
      expect(mockNfd.getName).toHaveBeenCalledWith(address);
      expect(row.nickname).toBe('Mom');
      expect(row.envoiName).toBeUndefined();
      expect(row.networkNames?.[ALGO]?.name).toBe(
        matches ? 'alice.algo' : undefined
      );
      expect(EnvoiService.forNetwork).not.toHaveBeenCalled();
    }
  );
  it('batches refreshes and replaces, retains or clears only the requested network name', async () => {
    const rows = [
      saved,
      { ...saved, id: 'b', address: 'B' },
      { ...saved, id: 'c', address: 'C' },
      { ...saved, id: 'd', address: 'D', networkNames: undefined },
    ];
    mockStored.set(KEY, JSON.stringify(rows));
    mockNfd.checkNames.mockResolvedValue(
      new Map([
        [address, profile],
        ['C', profile],
        ['D', null],
      ])
    );
    await store().refreshAllProfiles(ALGO);
    expect(mockNfd.checkNames).toHaveBeenCalledTimes(1);
    expect(mockNfd.checkNames).toHaveBeenCalledWith([
      { address, name: 'old.algo' },
      { address: 'B', name: 'old.algo' },
      { address: 'C', name: 'old.algo' },
      { address: 'D', name: undefined },
    ]);
    expect(mockNfd.getName).not.toHaveBeenCalled();
    const [a, b, c, d] = storedFriends();
    expect(a.networkNames?.[ALGO]?.name).toBe(profile.name);
    expect(a.networkNames?.[ALGO]?.checkedAt).toBeGreaterThan(1);
    expect(b).toEqual(rows[1]);
    expect(c.networkNames?.[ALGO]).toBeUndefined();
    expect(c.envoiName).toBe(saved.envoiName);
    expect(c.nameAddress).toBeUndefined();
    expect(d).not.toHaveProperty('networkNames');
    expect(EnvoiService.forNetwork).not.toHaveBeenCalled();
  });
  it('applies the same address checks to an individual refresh', async () => {
    mockStored.set(KEY, JSON.stringify([saved]));
    const refresh = () => store().refreshFriendProfile(saved.id, ALGO);
    mockNfd.checkNames.mockResolvedValue(new Map([[address, profile]]));
    await refresh();
    const entry = storedFriends()[0].networkNames?.[ALGO];
    expect(entry?.name).toBe(profile.name);
    expect(entry?.checkedAt).toBeGreaterThan(1);
    mockNfd.checkNames.mockResolvedValue(new Map());
    await refresh();
    expect(storedFriends()[0].networkNames?.[ALGO]).toEqual(entry);
    mockNfd.checkNames.mockResolvedValue(
      new Map([[address, { ...profile, address: 'other' }]])
    );
    await refresh();
    expect(storedFriends()[0].networkNames?.[ALGO]).toBeUndefined();
    expect(storedFriends()[0].nameAddress).toBeUndefined();
  });
  describe.each([
    ['refreshAllProfiles', () => store().refreshAllProfiles(ALGO)],
    [
      'refreshFriendProfile',
      () => store().refreshFriendProfile(saved.id, ALGO),
    ],
  ])('a saved name checked by %s', (_, refresh) => {
    const testnet = { name: 'test.algo', checkedAt: 2 };
    const row = {
      ...saved,
      notes: 'note',
      isFavorite: true,
      networkNames: { ...saved.networkNames, 'algorand-testnet': testnet },
    };
    const gone = new Map([
      [address, null],
      ['B', null],
    ]);
    beforeEach(() => mockStored.set(KEY, JSON.stringify([row])));

    /** Runs `change` after the check starts and before it reports the name gone. */
    const refreshDuring = async (change: () => Promise<unknown>) => {
      mockNfd.checkNames.mockImplementationOnce(async () => {
        await change();
        return gone;
      });
      await refresh();
      expect(mockNfd.checkNames).toHaveBeenCalledWith([
        { address, name: 'old.algo' },
      ]);
    };

    it('is cleared alone when it is gone, and its new owner can be added', async () => {
      mockNfd.checkNames.mockResolvedValue(gone);
      await refresh();
      expect(storedFriends()).toEqual([
        { ...row, networkNames: { 'algorand-testnet': testnet } },
      ]);
      expect(store().friends).toEqual(storedFriends());

      mockNfd.getAddress.mockResolvedValue({ name: 'old.algo', address: 'B' });
      await store().addFriend('old.algo', ALGO);
      expect(store().getFriendByName('old.algo', ALGO)?.address).toBe('B');
    });

    it('is kept without a write when the check is inconclusive', async () => {
      mockNfd.checkNames.mockResolvedValue(new Map());
      await refresh();
      expect(mockNfd.checkNames).toHaveBeenCalledTimes(1);
      expect(store().friends).toEqual([row]);
      expect(setItem).not.toHaveBeenCalled();
    });

    it('does not take a newer name with it', async () => {
      const newer = { [ALGO]: { name: 'new.algo', checkedAt: 3 } };
      await refreshDuring(async () =>
        useFriendsStore.setState({ friends: [{ ...row, networkNames: newer }] })
      );
      expect(store().friends[0].networkNames).toEqual(newer);
    });

    it('is left alone when the address changed during the check', async () => {
      const moved = { ...row, address: 'B' };
      await refreshDuring(async () =>
        useFriendsStore.setState({ friends: [moved] })
      );
      expect(store().friends).toEqual([moved]);
    });
  });
  it('validates restored names and preserves unknown top-level fields', async () => {
    const good = saved.networkNames[ALGO];
    mockStored.set(
      KEY,
      JSON.stringify([
        {
          ...saved,
          future: 1,
          networkNames: {
            [ALGO]: good,
            [VOI]: good,
            unknown: good,
            'algorand-testnet': { ...good, checkedAt: 'bad' },
          },
        },
        ...[null, '', 42, '“fake”', '   '].map((name) => ({
          ...saved,
          networkNames: { [ALGO]: { name, checkedAt: 1 } },
        })),
      ])
    );
    await store().initialize();
    expect(store().friends[0]).toEqual({ ...saved, future: 1 });
    for (const row of store().friends.slice(1))
      expect(row).not.toHaveProperty('networkNames');
  });
  it('searches only the projected name along with address and nickname', async () => {
    mockStored.set(KEY, JSON.stringify([saved]));
    await store().initialize();
    expect(store().searchFriends('OLD.VOI', ALGO)).toEqual([]);
    for (const term of ['OLD.ALGO', 'mom', address])
      expect(store().searchFriends(term, ALGO)[0]?.envoiName).toBe('old.algo');
    expect(store().searchFriends('old.algo', VOI)).toEqual([]);
  });
  it('keeps memoized lists stable and matches names only on their network', async () => {
    mockStored.set(KEY, JSON.stringify([saved]));
    await store().initialize();
    const { result, rerender } = await renderHook(
      (id: string) => ({
        sorted: useSortedFriends(id),
        list: useNetworkFriends(id),
        isFriend: useIsFriend('old.voi', id),
        byName: useFriendByAddressOrName('Old.Algo', id),
        byAddress: useFriendByAddressOrName(address, id),
      }),
      { initialProps: ALGO }
    );
    const first = result.current;
    expect(first.isFriend).toBe(false);
    expect(first.byName?.envoiName).toBe('old.algo');
    expect(first.byAddress).toBe(first.byName);
    await rerender(ALGO);
    expect(result.current.sorted).toBe(first.sorted);
    expect(result.current.list).toBe(first.list);
    await rerender(VOI);
    expect(result.current.isFriend).toBe(true);
    expect(result.current.byName).toBeNull();
    expect(result.current.byAddress?.envoiName).toBe('old.voi');
  });
  it('supports addresses alone without a provider', async () => {
    const cfg = customConfig();
    setCustomNetworks([cfg]);
    try {
      await expect(store().addFriend('alice', cfg.id)).rejects.toThrow();
      const row = await store().addFriendByAddress(address, 'Mom', cfg.id);
      expect(row.nickname).toBe('Mom');
      expect(row.networkNames).toBeUndefined();
      expect(row.envoiName).toBeUndefined();
      await store().refreshAllProfiles(cfg.id);
      await store().refreshFriendProfile(row.id, cfg.id);
      expect(setItem).toHaveBeenCalledTimes(1);
      expect(EnvoiService.forNetwork).not.toHaveBeenCalled();
    } finally {
      setCustomNetworks([]);
    }
  });
});
