import { useMemo } from 'react';
import type { NetworkId } from '@/types/network';
import {
  friendOnNetwork,
  friendsOnNetwork,
  nameServiceOf,
} from '@/utils/friendOnNetwork';
import {
  findNetworkConfig,
  networkWithCapability,
} from '@/services/network/config';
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
  NameLookupFailedError,
} from '@/types/social';
import { canonicalAddress } from '@/utils/canonicalAddress';
import {
  friendLabel,
  labelText,
  safeNetworkName,
  parseNickname,
} from '@/utils/friendLabel';
import { getNameProvider, type NameInfo } from '@/services/names';
import { NfdNameService } from '@/services/names/nfd';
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
function profileFields(profile: NameInfo) {
  return {
    avatar: profile.avatar,
    bio: profile.bio,
    socialLinks: profile.socialLinks,
    profileLastUpdated: Date.now(),
  };
}

function refreshProfile(friend: Friend, profile: NameInfo): Friend {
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
  const { nickname, envoiName, networkNames, ...rest } = raw as Friend;
  if (typeof rest.address !== 'string') return [];
  const friend: Friend = {
    ...rest,
    id: rest.id || `friend_legacy_${rest.address}`,
    envoiName: (typeof envoiName === 'string' && envoiName) || undefined,
  };
  if (
    networkNames &&
    typeof networkNames === 'object' &&
    !Array.isArray(networkNames)
  ) {
    for (const [id, entry] of Object.entries(networkNames)) {
      const network = findNetworkConfig(id);
      if (
        !network ||
        network.capabilities.envoi ||
        !entry ||
        typeof entry.name !== 'string' ||
        !Number.isFinite(entry.checkedAt)
      )
        continue;
      const name = safeNetworkName(entry.name);
      if (!name) continue;
      friend.networkNames ??= {};
      friend.networkNames[id] = {
        name,
        checkedAt: entry.checkedAt,
        ...(typeof entry.avatar === 'string' && { avatar: entry.avatar }),
      };
    }
  }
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

function byName(friends: Friend[], name: string, networkId: NetworkId) {
  const key = name.toLowerCase();
  return friends.find(
    (f) => friendOnNetwork(f, networkId).envoiName?.toLowerCase() === key
  );
}

function withNetworkName(
  friend: Friend,
  networkId: NetworkId,
  profile: NameInfo | null
): Friend {
  const name = safeNetworkName(profile?.name);
  const networkNames = { ...friend.networkNames };
  if (
    profile &&
    name &&
    addressKey(profile.address) === addressKey(friend.address)
  ) {
    networkNames[networkId] = {
      name,
      avatar: profile.avatar,
      checkedAt: Date.now(),
    };
  } else {
    if (!networkNames[networkId]) return friend;
    delete networkNames[networkId];
  }
  return { ...friend, networkNames };
}

/** Refreshes the NFD names of `checked`, clearing those that are gone. */
async function refreshNfdNames(
  epoch: number,
  networkId: NetworkId,
  checked: Friend[]
): Promise<void> {
  const service = NfdNameService.forNetwork(networkId);
  if (!service) return;
  const nameOf = (friend: Friend) => friend.networkNames?.[networkId]?.name;
  const results = await service.checkNames(
    checked.map((friend) => ({
      address: addressKey(friend.address),
      name: nameOf(friend),
    }))
  );
  const before = new Map(checked.map((friend) => [friend.id, friend]));
  await changeFriends(epoch, (friends) => {
    const updated = friends.map((friend) => {
      const old = before.get(friend.id);
      if (friend.address !== old?.address) return friend;
      const profile = results.get(addressKey(friend.address));
      if (profile === undefined) return friend;
      // The result is about the checked name, not one saved since.
      if (!profile && nameOf(friend) !== nameOf(old)) return friend;
      return withNetworkName(friend, networkId, profile);
    });
    return updated.some((f, i) => f !== friends[i]) ? updated : friends;
  });
}

function adoptName(
  friend: Friend,
  profile: NameInfo | null,
  friends: Friend[],
  networkId: NetworkId
): Friend {
  const name = safeNetworkName(profile?.name);
  if (
    !profile ||
    !name ||
    byName(friends, name, networkId) ||
    addressKey(profile.address) !== addressKey(friend.address)
  )
    return friend;
  return nameServiceOf(networkId) === 'Envoi'
    ? { ...friend, envoiName: name, ...profileFields(profile) }
    : withNetworkName(friend, networkId, profile);
}

function assertCanAdd(
  friends: Friend[],
  networkId: NetworkId,
  { address, names = [] }: { address?: string; names?: string[] }
) {
  const existing =
    (address && findFriendByAddress(friends, address)) ||
    names.map((name) => byName(friends, name, networkId)).find(Boolean);
  if (existing)
    throw new FriendAlreadyExistsError(
      labelText(
        friendLabel(friendOnNetwork(existing, networkId), existing.address)
      )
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
  const { isInitialized, isListDamaged } = useFriendsStore.getState();
  if (!isInitialized) {
    throw new FriendStorageError(
      isListDamaged
        ? "Your saved friends can't be read, so nothing was changed. You can start a new list on the Friends screen."
        : "Your friends list couldn't be read, so nothing was changed. Try again."
    );
  }
  return true;
}

interface FriendsState {
  // State
  friends: Friend[];
  isLoading: boolean;
  /**
   * Why the last load, add or edit failed. While not `isInitialized` it is
   * always the load's, and it stays until a load succeeds.
   */
  lastError: string | null;
  isInitialized: boolean;
  /**
   * The saved list was read but is damaged, so loading it again can't help.
   * Nothing is changed until the person starts a new list.
   */
  isListDamaged: boolean;

  // Actions
  initialize: () => Promise<void>;
  /** Replaces a damaged saved list with an empty one. */
  startNewList: () => Promise<void>;
  addFriend: (name: string, networkId: NetworkId) => Promise<Friend>;
  getFriendByName: (name: string, networkId: NetworkId) => Friend | null;
  addFriendByAddress: (
    input: string,
    nickname: string | undefined,
    networkId: NetworkId
  ) => Promise<Friend>;
  setFriendNickname: (id: string, nickname?: string) => Promise<void>;
  removeFriend: (id: string) => Promise<void>;
  getFriend: (id: string) => Friend | null;
  toggleFavorite: (id: string) => Promise<void>;
  /** `nameAddress` is the address the user was shown; a newer one is left alone. */
  keepSavedAddress: (id: string, nameAddress: string) => Promise<void>;
  /** `nameAddress` is the address the user confirmed; a newer one is left alone. */
  switchToNameAddress: (id: string, nameAddress: string) => Promise<void>;
  updateFriendNotes: (id: string, notes: string) => Promise<void>;
  refreshFriendProfile: (id: string, networkId: NetworkId) => Promise<void>;
  refreshAllProfiles: (networkId: NetworkId) => Promise<void>;
  searchFriends: (query: string, networkId: NetworkId) => Friend[];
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
        const {
          dismissedNameAddress,
          avatar,
          bio,
          socialLinks,
          networkNames,
          ...rest
        } = saved;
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
    isListDamaged: false,

    // Initialize store from AsyncStorage
    initialize: async () => {
      if (friendsInitialization && !wipedSince(friendsInitialization.epoch)) {
        return friendsInitialization.done;
      }

      const epoch = wipeEpoch();
      const wasInitialized = get().isInitialized;
      const load = async () => {
        set({ isLoading: true });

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
              : {
                  lastError: 'Failed to load friends',
                  isLoading: false,
                  isListDamaged: false,
                }
          );
          return;
        }
        // Started before or during a wipe, or before the list was replaced by
        // a new one: install nothing it read.
        if (wipedSince(epoch) || (!wasInitialized && get().isInitialized)) {
          set({ isLoading: false });
          return;
        }

        try {
          const rows: unknown = friendsJson ? JSON.parse(friendsJson) : [];
          if (!Array.isArray(rows)) throw new Error('Not a list');
          set({
            friends: rows.flatMap(fromStored),
            isInitialized: true,
            isLoading: false,
            isListDamaged: false,
            lastError: null,
          });
        } catch {
          // Not initialized: a change saves the whole list, which would
          // replace whatever can still be recovered from this one.
          console.error('Failed to initialize friends store');
          set({
            lastError: 'Failed to load friends',
            isLoading: false,
            isListDamaged: !get().isInitialized,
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

    startNewList: async () => {
      const epoch = wipeEpoch();
      // Read it again: a restore may have replaced it since.
      await get().initialize();
      if (wipedSince(epoch) || get().isInitialized) return;
      if (!get().isListDamaged) {
        throw new FriendStorageError("Your friends list couldn't be read.");
      }
      const saved = await changeFriends(epoch, (friends) =>
        get().isInitialized ? friends : []
      );
      if (!saved || wipedSince(epoch)) return;
      set({ isInitialized: true, isListDamaged: false, lastError: null });
    },

    addFriend: async (name, networkId) => {
      const epoch = wipeEpoch();
      if (!(await ensureFriendsLoaded(epoch))) {
        throw new FriendStorageError('Friends were deleted');
      }
      assertCanAdd(get().friends, networkId, { names: [name] });

      set({ isLoading: true, lastError: null });

      try {
        const profile = await getNameProvider(networkId)
          ?.getAddress(name)
          .catch(() => {
            throw new NameLookupFailedError();
          });
        if (!profile) throw new InvalidEnvoiNameError(name);

        const base: Friend = {
          id: `friend_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
          address: addressKey(profile.address),
          addedAt: Date.now(),
          isFavorite: false,
          profileLastUpdated: 0,
        };
        const resolved = profile.name || name;
        const newFriend =
          nameServiceOf(networkId) === 'Envoi'
            ? { ...base, envoiName: resolved, ...profileFields(profile) }
            : withNetworkName(base, networkId, { ...profile, name: resolved });

        const saved = await changeFriends(epoch, (friends) => {
          // Checked again: the list may have changed during the lookup, which
          // may also have corrected the name.
          assertCanAdd(friends, networkId, {
            address: newFriend.address,
            names: [name, resolved],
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

    addFriendByAddress: async (input, nickname, networkId) => {
      const epoch = wipeEpoch();
      const address = canonicalAddress(input.trim());
      if (!address) throw new InvalidAddressError();
      const value = parseNickname(nickname);
      if (!(await ensureFriendsLoaded(epoch)))
        throw new FriendStorageError('Friends were deleted');
      assertCanAdd(get().friends, networkId, { address });
      let profile: NameInfo | null = null;
      try {
        const service = getNameProvider(networkId);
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
        assertCanAdd(friends, networkId, { address });
        added = adoptName(added, profile, friends, networkId);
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
    getFriendByName: (name, networkId) =>
      byName(get().friends, name, networkId) ?? null,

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
        const networkId = networkWithCapability('envoi');
        if (networkId) await get().refreshFriendProfile(id, networkId);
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
    refreshFriendProfile: async (id, networkId) => {
      const service = getNameProvider(networkId);
      if (!service) return;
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
        if (nameServiceOf(networkId) === 'NFD') {
          await refreshNfdNames(epoch, networkId, [friend]);
          return;
        }

        const profile = friend.envoiName
          ? await service.getAddress(friend.envoiName)
          : await service.getName(friend.address);

        if (profile) {
          await changeFriends(epoch, (friends) =>
            friends.map((f) => {
              if (f.id !== friend.id) return f;
              return f.envoiName
                ? refreshProfile(f, profile)
                : adoptName(f, profile, friends, networkId);
            })
          );
        }
      } catch {
        console.error(`Failed to refresh profile for ${id}`);
        // Don't throw - profile refresh failures shouldn't be fatal
      }
    },

    // Refresh all friend profiles
    refreshAllProfiles: async (networkId) => {
      const service = getNameProvider(networkId);
      if (!service) return;
      const epoch = wipeEpoch();
      try {
        if (!(await ensureFriendsLoaded(epoch))) return;
      } catch {
        console.error('Failed to refresh all profiles');
        return;
      }

      set({ isLoading: true });

      try {
        if (nameServiceOf(networkId) === 'NFD') {
          await refreshNfdNames(epoch, networkId, get().friends);
          return;
        }

        const refreshed = new Map<string, NameInfo>();
        await Promise.all(
          get().friends.map(async (friend) => {
            try {
              const profile = friend.envoiName
                ? await service.getAddress(friend.envoiName)
                : await service.getName(friend.address);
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
                : adoptName(f, profile, friends, networkId);
            })
          );
        }
      } catch {
        console.error('Failed to refresh all profiles');
      } finally {
        if (!wipedSince(epoch)) set({ isLoading: false });
      }
    },

    searchFriends: (query, networkId) => {
      const friends = friendsOnNetwork(get().friends, networkId);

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
    isListDamaged: false,
  });
});

export function useNetworkFriends(networkId: NetworkId) {
  const friends = useFriendsStore((s) => s.friends);
  return useMemo(
    () => friendsOnNetwork(friends, networkId),
    [friends, networkId]
  );
}

export function useSortedFriends(networkId: NetworkId) {
  const friends = useNetworkFriends(networkId);
  return useMemo(() => {
    const key = (f: Friend) =>
      (f.nickname ?? f.envoiName ?? f.address).toLowerCase();
    return [...friends].sort((a, b) => {
      if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
      return key(a).localeCompare(key(b));
    });
  }, [friends]);
}

export function useFriendByAddressOrName(
  input: string,
  networkId: NetworkId
): Friend | null {
  const friends = useNetworkFriends(networkId);
  return (
    findFriendByAddress(friends, input) ??
    friends.find((f) => f.envoiName?.toLowerCase() === input.toLowerCase()) ??
    null
  );
}

export const useIsFriend = (input: string, networkId: NetworkId): boolean =>
  !!useFriendByAddressOrName(input, networkId);
