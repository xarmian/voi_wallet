import { networkWithCapability } from '@/services/network/config';
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Friend,
  FriendAlreadyExistsError,
  FriendNotFoundError,
  InvalidEnvoiNameError,
  InvalidAddressError,
  FriendStorageError,
} from '@/types/social';
import { canonicalAddress } from '@/utils/canonicalAddress';
import {
  friendLabel,
  labelText,
  safeNetworkName,
  parseNickname,
} from '@/utils/friendLabel';
import { EnvoiService } from '@/services/envoi';
import type { EnvoiNameInfo } from '@/services/envoi/types';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';

const STORAGE_KEYS = {
  FRIENDS_LIST: '@friends/list',
} as const;

const MAX_FRIENDS = 500;

// Settles when every change queued so far has settled; never rejects.
let friendsChanges: Promise<unknown> = Promise.resolve();

/**
 * The only way to change the list: apply `change` to it, save the result, then
 * put it in memory. Every save writes the whole list, so changes run one at a
 * time and each reads the list when its turn comes; one built on an older copy
 * would undo the changes made since. Rejects when `change` throws or the save
 * fails, without stopping later changes.
 *
 * Returning the same list skips the save and resolves false.
 * Resolves false, with the store left alone, when a wipe started since `epoch`
 * was read (TASK-492): the change was meant for the previous wallet's friends.
 */
function changeFriends(
  epoch: number,
  change: (friends: Friend[]) => Friend[]
): Promise<boolean> {
  const result = friendsChanges.then(async () => {
    // No await between this check and the write.
    if (wipedSince(epoch)) return false;
    const current = useFriendsStore.getState().friends;
    const friends = change(current);
    if (friends === current) return false;
    try {
      await AsyncStorage.setItem(
        STORAGE_KEYS.FRIENDS_LIST,
        JSON.stringify(friends.map(toStored))
      );
    } catch (error) {
      // A wipe reset the store: there is no list left to report an error on.
      if (wipedSince(epoch)) return false;
      throw error;
    }
    if (wipedSince(epoch)) return false;
    useFriendsStore.setState({ friends });
    return true;
  });
  friendsChanges = result.catch(() => undefined);
  return result;
}

/** Profile data belongs to the address returned by the lookup. */
function profileFields(profile: EnvoiNameInfo) {
  return {
    avatar: profile.avatar,
    bio: profile.bio,
    socialLinks: profile.socialLinks,
    profileLastUpdated: Date.now(),
  };
}

function refreshProfile(friend: Friend, profile: EnvoiNameInfo): Friend {
  if (profile.address === friend.address) {
    const { nameAddress, dismissedNameAddress, ...saved } = friend;
    return { ...saved, ...profileFields(profile) };
  }
  if (profile.address === friend.dismissedNameAddress) {
    const { nameAddress, ...saved } = friend;
    return saved;
  }
  return { ...friend, nameAddress: profile.address };
}

function toStored(friend: Friend) {
  return { ...friend, envoiName: friend.envoiName ?? '' };
}

function fromStored(raw: unknown): Friend[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const { nickname, envoiName, ...rest } = raw as Friend;
  if (typeof rest.address !== 'string') return [];
  const friend: Friend = {
    ...rest,
    id: rest.id || `friend_legacy_${rest.address}`,
    envoiName: (typeof envoiName === 'string' && envoiName) || undefined,
  };
  try {
    const value = parseNickname(nickname);
    if (value) friend.nickname = value;
  } catch {
    // Preserve the rest of a restored row even when its private label is invalid.
  }
  return [friend];
}

function addressKey(address: string) {
  return canonicalAddress(address) ?? address;
}

export function findFriendByAddress(friends: Friend[], address: string) {
  const key = addressKey(address);
  return friends.find(
    (f) => f.address === key || addressKey(f.address) === key
  );
}

function byName(friends: Friend[], name: string) {
  return friends.find((f) => f.envoiName?.toLowerCase() === name.toLowerCase());
}

function adoptName(
  friend: Friend,
  profile: EnvoiNameInfo | null,
  friends: Friend[]
): Friend {
  const name = safeNetworkName(profile?.name);
  if (
    !profile ||
    !name ||
    byName(friends, name) ||
    addressKey(profile.address) !== addressKey(friend.address)
  )
    return friend;
  return { ...friend, envoiName: name, ...profileFields(profile) };
}

function assertCanAdd(
  friends: Friend[],
  { address, names = [] }: { address?: string; names?: string[] }
) {
  const existing =
    (address && findFriendByAddress(friends, address)) ||
    friends.find((f) =>
      names.some((name) => name.toLowerCase() === f.envoiName?.toLowerCase())
    );
  if (existing)
    throw new FriendAlreadyExistsError(
      labelText(friendLabel(existing, existing.address))
    );
  if (friends.length >= MAX_FRIENDS) {
    throw new FriendStorageError(
      `Maximum number of friends (${MAX_FRIENDS}) reached`
    );
  }
}

// The load under way, shared by concurrent initialize() calls. A load that a
// wipe dropped installs nothing, so a later call must not join it.
let friendsInitialization: { epoch: number; done: Promise<void> } | null = null;

/**
 * Make sure the saved list is in memory before a change is built on it. Every
 * save writes the whole list, so a change made on a list that could not be
 * read would replace the saved friends. Resolves false when a wipe started
 * since `epoch`; the caller must then write nothing.
 */
async function ensureFriendsLoaded(epoch: number): Promise<boolean> {
  const state = useFriendsStore.getState();
  if (!state.isInitialized) await state.initialize();
  if (wipedSince(epoch)) return false;
  if (!useFriendsStore.getState().isInitialized) {
    throw new FriendStorageError(
      "Your friends list couldn't be read, so nothing was changed. Try again."
    );
  }
  return true;
}

interface FriendsState {
  // State
  friends: Friend[];
  isLoading: boolean;
  lastError: string | null;
  isInitialized: boolean;

  // Actions
  initialize: () => Promise<void>;
  addFriend: (envoiName: string) => Promise<Friend>;
  getFriendByEnvoiName: (name: string) => Friend | null;
  addFriendByAddress: (input: string, nickname?: string) => Promise<Friend>;
  setFriendNickname: (id: string, nickname?: string) => Promise<void>;
  removeFriend: (id: string) => Promise<void>;
  getFriend: (id: string) => Friend | null;
  toggleFavorite: (id: string) => Promise<void>;
  /** `nameAddress` is the address the user was shown; a newer one is left alone. */
  keepSavedAddress: (id: string, nameAddress: string) => Promise<void>;
  /** `nameAddress` is the address the user confirmed; a newer one is left alone. */
  switchToNameAddress: (id: string, nameAddress: string) => Promise<void>;
  updateFriendNotes: (id: string, notes: string) => Promise<void>;
  refreshFriendProfile: (id: string) => Promise<void>;
  refreshAllProfiles: () => Promise<void>;
  searchFriends: (query: string) => Friend[];
  updateLastInteraction: (id: string, timestamp: number) => Promise<void>;
  clearError: () => void;
}

async function saveAddressChoice(
  id: string,
  choice: 'keep' | 'switch',
  shownAddress: string
): Promise<boolean> {
  const epoch = wipeEpoch();
  if (!(await ensureFriendsLoaded(epoch))) return false;
  const friend = useFriendsStore.getState().getFriend(id);
  if (!friend) throw new FriendNotFoundError(id);

  try {
    return await changeFriends(epoch, (friends) => {
      const index = friends.findIndex((f) => f.id === friend.id);
      const current = friends[index];
      // A refresh may have replaced the address the user decided on.
      if (!current?.nameAddress || current.nameAddress !== shownAddress) {
        return friends;
      }

      const { nameAddress, ...saved } = current;
      const updated = [...friends];
      if (choice === 'keep') {
        updated[index] = { ...saved, dismissedNameAddress: nameAddress };
      } else {
        const { dismissedNameAddress, avatar, bio, socialLinks, ...rest } =
          saved;
        updated[index] = { ...rest, address: nameAddress };
      }
      return updated;
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Failed to update friend address';
    useFriendsStore.setState({ lastError: message });
    throw new FriendStorageError(message);
  }
}

export const useFriendsStore = create<FriendsState>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    friends: [],
    isLoading: false,
    lastError: null,
    isInitialized: false,

    // Initialize store from AsyncStorage
    initialize: async () => {
      if (friendsInitialization && !wipedSince(friendsInitialization.epoch)) {
        return friendsInitialization.done;
      }

      const epoch = wipeEpoch();
      const load = async () => {
        set({ isLoading: true, lastError: null });

        let friendsJson: string | null;
        try {
          friendsJson = await AsyncStorage.getItem(STORAGE_KEYS.FRIENDS_LIST);
        } catch {
          console.error('Failed to read the friends list');
          // Not initialized: the saved list may hold friends, so the next
          // mount or change has to read it again.
          set(
            wipedSince(epoch)
              ? { isLoading: false }
              : { lastError: 'Failed to load friends', isLoading: false }
          );
          return;
        }
        // Started before or during a wipe: install nothing it read.
        if (wipedSince(epoch)) {
          set({ isLoading: false });
          return;
        }

        try {
          const rows: unknown[] = friendsJson ? JSON.parse(friendsJson) : [];
          const friends = rows.flatMap(fromStored);
          set({ friends, isInitialized: true, isLoading: false });
        } catch {
          // No later read can repair invalid JSON, so this counts as loaded.
          console.error('Failed to initialize friends store');
          set({
            lastError: 'Failed to load friends',
            isLoading: false,
            isInitialized: true,
          });
        }
      };

      const thisLoad = { epoch, done: load() };
      friendsInitialization = thisLoad;
      try {
        await thisLoad.done;
      } finally {
        // A wipe dropped this load: a newer one may be shared by now.
        if (friendsInitialization === thisLoad) friendsInitialization = null;
      }
    },

    // Add a new friend by Envoi name
    addFriend: async (envoiName: string) => {
      const epoch = wipeEpoch();
      if (!(await ensureFriendsLoaded(epoch))) {
        throw new FriendStorageError('Friends were deleted');
      }
      assertCanAdd(get().friends, { names: [envoiName] });

      set({ isLoading: true, lastError: null });

      try {
        // Resolve Envoi name to get profile
        const envoiService = EnvoiService.forNetwork(
          networkWithCapability('messaging')
        );

        const profile = (await envoiService?.getAddress(envoiName)) ?? null;

        if (!profile) {
          throw new InvalidEnvoiNameError(envoiName);
        }

        // Create friend object
        const newFriend: Friend = {
          id: `friend_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
          envoiName: profile.name || envoiName,
          address: addressKey(profile.address),
          ...profileFields(profile),
          addedAt: Date.now(),
          isFavorite: false,
        };

        const saved = await changeFriends(epoch, (friends) => {
          // Checked again: the list may have changed during the lookup, which
          // may also have corrected the name.
          assertCanAdd(friends, {
            address: newFriend.address,
            names: [envoiName, profile.name || envoiName],
          });
          return [...friends, newFriend];
        });
        if (!saved) throw new FriendStorageError('Friends were deleted');

        set({ isLoading: false });

        return newFriend;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to add friend';
        // A wipe since the start reset the store: leave it reset.
        if (!wipedSince(epoch))
          set({ lastError: errorMessage, isLoading: false });
        throw error;
      }
    },

    addFriendByAddress: async (input, nickname) => {
      const epoch = wipeEpoch();
      const address = canonicalAddress(input.trim());
      if (!address) throw new InvalidAddressError();
      const value = parseNickname(nickname);
      if (!(await ensureFriendsLoaded(epoch)))
        throw new FriendStorageError('Friends were deleted');
      assertCanAdd(get().friends, { address });
      let profile: EnvoiNameInfo | null = null;
      try {
        const service = EnvoiService.forNetwork(
          networkWithCapability('messaging')
        );
        profile = (await service?.getName(address)) ?? null;
      } catch {
        // A reverse lookup is optional when saving an address.
      }
      let added: Friend = {
        id: `friend_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
        address,
        addedAt: Date.now(),
        isFavorite: false,
        profileLastUpdated: 0,
        ...(value && { nickname: value }),
      };
      const saved = await changeFriends(epoch, (friends) => {
        assertCanAdd(friends, { address });
        added = adoptName(added, profile, friends);
        return [...friends, added];
      });
      if (!saved) throw new FriendStorageError('Friends were deleted');
      return added;
    },

    setFriendNickname: async (id, nickname) => {
      const epoch = wipeEpoch();
      const value = parseNickname(nickname);
      if (!(await ensureFriendsLoaded(epoch))) return;
      if (!get().getFriend(id)) throw new FriendNotFoundError(id);
      try {
        await changeFriends(epoch, (friends) => {
          const current = friends.find((f) => f.id === id);
          if (!current) return friends;
          const key = addressKey(current.address);
          return friends.map((f) => {
            if (addressKey(f.address) !== key) return f;
            const updated = { ...f };
            if (value) updated.nickname = value;
            else delete updated.nickname;
            return updated;
          });
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Failed to save nickname';
        set({ lastError: message });
        throw new FriendStorageError(message);
      }
    },

    // Remove a friend
    removeFriend: async (id: string) => {
      const epoch = wipeEpoch();
      if (!(await ensureFriendsLoaded(epoch))) return;
      const friend = get().getFriend(id);

      if (!friend) {
        throw new FriendNotFoundError(id);
      }

      set({ isLoading: true, lastError: null });

      try {
        const saved = await changeFriends(epoch, (friends) =>
          friends.filter((f) => f.id !== friend.id)
        );
        if (saved) set({ isLoading: false });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to remove friend';
        set({ lastError: errorMessage, isLoading: false });
        throw new FriendStorageError(errorMessage);
      }
    },

    getFriend: (id) => get().friends.find((f) => f.id === id) ?? null,
    getFriendByEnvoiName: (name) => byName(get().friends, name) ?? null,

    // Toggle favorite status
    toggleFavorite: async (id: string) => {
      const epoch = wipeEpoch();
      if (!(await ensureFriendsLoaded(epoch))) return;
      const friend = get().getFriend(id);

      if (!friend) {
        throw new FriendNotFoundError(id);
      }

      try {
        await changeFriends(epoch, (friends) =>
          friends.map((f) =>
            f.id === friend.id ? { ...f, isFavorite: !f.isFavorite } : f
          )
        );
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to toggle favorite';
        set({ lastError: errorMessage });
        throw new FriendStorageError(errorMessage);
      }
    },

    keepSavedAddress: async (id, nameAddress) => {
      await saveAddressChoice(id, 'keep', nameAddress);
    },

    switchToNameAddress: async (id, nameAddress) => {
      if (await saveAddressChoice(id, 'switch', nameAddress)) {
        await get().refreshFriendProfile(id);
      }
    },

    // Update friend notes
    updateFriendNotes: async (id: string, notes: string) => {
      const epoch = wipeEpoch();
      if (!(await ensureFriendsLoaded(epoch))) return;
      const friend = get().getFriend(id);

      if (!friend) {
        throw new FriendNotFoundError(id);
      }

      try {
        await changeFriends(epoch, (friends) =>
          friends.map((f) =>
            f.id === friend.id ? { ...f, notes: notes.trim() || undefined } : f
          )
        );
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to update notes';
        set({ lastError: errorMessage });
        throw new FriendStorageError(errorMessage);
      }
    },

    // Refresh a specific friend's profile
    refreshFriendProfile: async (id: string) => {
      const epoch = wipeEpoch();
      try {
        if (!(await ensureFriendsLoaded(epoch))) return;
      } catch {
        console.error(`Failed to refresh profile for ${id}`);
        return;
      }
      const friend = get().getFriend(id);

      if (!friend) {
        throw new FriendNotFoundError(id);
      }

      try {
        const envoiService = EnvoiService.forNetwork(
          networkWithCapability('messaging')
        );

        const profile = friend.envoiName
          ? await envoiService?.getAddress(friend.envoiName)
          : await envoiService?.getName(friend.address);

        if (profile) {
          await changeFriends(epoch, (friends) =>
            friends.map((f) =>
              f.id !== friend.id
                ? f
                : f.envoiName
                  ? refreshProfile(f, profile)
                  : adoptName(f, profile, friends)
            )
          );
        }
      } catch {
        console.error(`Failed to refresh profile for ${id}`);
        // Don't throw - profile refresh failures shouldn't be fatal
      }
    },

    // Refresh all friend profiles
    refreshAllProfiles: async () => {
      const epoch = wipeEpoch();
      try {
        if (!(await ensureFriendsLoaded(epoch))) return;
      } catch {
        console.error('Failed to refresh all profiles');
        return;
      }

      set({ isLoading: true });

      try {
        const envoiService = EnvoiService.forNetwork(
          networkWithCapability('messaging')
        );

        const refreshed = new Map<string, EnvoiNameInfo>();
        await Promise.all(
          get().friends.map(async (friend) => {
            try {
              const profile = friend.envoiName
                ? await envoiService?.getAddress(friend.envoiName)
                : await envoiService?.getName(friend.address);
              if (profile) refreshed.set(friend.id, profile);
            } catch {
              console.error(`Failed to refresh ${friend.id}`);
            }
          })
        );

        if (refreshed.size > 0) {
          await changeFriends(epoch, (friends) =>
            friends.map((f) => {
              const profile = refreshed.get(f.id);
              if (!profile) return f;
              return f.envoiName
                ? refreshProfile(f, profile)
                : adoptName(f, profile, friends);
            })
          );
        }

        if (!wipedSince(epoch)) set({ isLoading: false });
      } catch {
        console.error('Failed to refresh all profiles');
        set({ isLoading: false });
      }
    },

    // Search friends by name or bio
    searchFriends: (query: string) => {
      const friends = get().friends;

      if (!query.trim()) {
        return friends;
      }

      const lowerQuery = query.toLowerCase();

      return friends.filter(
        (friend) =>
          friend.envoiName?.toLowerCase().includes(lowerQuery) ||
          friend.nickname?.toLowerCase().includes(lowerQuery) ||
          friend.address.toLowerCase().includes(lowerQuery) ||
          friend.bio?.toLowerCase().includes(lowerQuery) ||
          friend.notes?.toLowerCase().includes(lowerQuery)
      );
    },

    // Update last interaction timestamp
    updateLastInteraction: async (id: string, timestamp: number) => {
      const epoch = wipeEpoch();
      try {
        if (!(await ensureFriendsLoaded(epoch))) return;
      } catch {
        console.error('Failed to update last interaction');
        return;
      }
      const friend = get().getFriend(id);

      if (!friend) {
        return; // Silently fail - not all transactions are with friends
      }

      try {
        await changeFriends(epoch, (friends) =>
          friends.map((f) =>
            f.id === friend.id ? { ...f, lastInteraction: timestamp } : f
          )
        );
      } catch {
        console.error('Failed to update last interaction');
        // Don't throw - this is a non-critical update
      }
    },

    // Clear error
    clearError: () => {
      set({ lastError: null });
    },
  }))
);

// TASK-492: forget the previous wallet's friends without persisting.
registerWipeReset('friends', () => {
  friendsInitialization = null;
  // A save from before the wipe may never settle: do not queue behind it.
  friendsChanges = Promise.resolve();
  useFriendsStore.setState({
    friends: [],
    isLoading: false,
    lastError: null,
    isInitialized: false,
  });
});

// Hook to get sorted friends (favorites first, then by name)
export const useSortedFriends = () => {
  const friends = useFriendsStore((state) => state.friends);

  return [...friends].sort((a, b) => {
    // Favorites first
    if (a.isFavorite !== b.isFavorite) {
      return a.isFavorite ? -1 : 1;
    }
    const key = (f: Friend) =>
      (f.nickname ?? f.envoiName ?? f.address).toLowerCase();
    return key(a).localeCompare(key(b));
  });
};

export const useFriendByAddressOrName = (input: string): Friend | null =>
  useFriendsStore(
    (s) =>
      findFriendByAddress(s.friends, input) ?? byName(s.friends, input) ?? null
  );

export const useIsFriend = (input: string): boolean =>
  !!useFriendByAddressOrName(input);
