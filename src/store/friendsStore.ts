import { networkWithCapability } from '@/services/network/config';
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Friend,
  FriendAlreadyExistsError,
  FriendNotFoundError,
  InvalidEnvoiNameError,
  FriendStorageError,
} from '@/types/social';
import { EnvoiService } from '@/services/envoi';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';

const STORAGE_KEYS = {
  FRIENDS_LIST: '@friends/list',
} as const;

const MAX_FRIENDS = 500;

/**
 * Persist the list, unless a wipe started since `epoch` was read (TASK-492):
 * the list was built from the previous wallet's friends. Resolves false when
 * skipped; the caller must then leave the store alone too.
 */
async function saveFriends(epoch: number, friends: Friend[]): Promise<boolean> {
  if (wipedSince(epoch)) return false;
  await AsyncStorage.setItem(
    STORAGE_KEYS.FRIENDS_LIST,
    JSON.stringify(friends)
  );
  return true;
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
  const { isInitialized, initialize } = useFriendsStore.getState();
  if (!isInitialized) await initialize();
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
  removeFriend: (envoiName: string) => Promise<void>;
  getFriend: (envoiName: string) => Friend | null;
  toggleFavorite: (envoiName: string) => Promise<void>;
  updateFriendNotes: (envoiName: string, notes: string) => Promise<void>;
  refreshFriendProfile: (envoiName: string) => Promise<void>;
  refreshAllProfiles: () => Promise<void>;
  searchFriends: (query: string) => Friend[];
  updateLastInteraction: (
    envoiName: string,
    timestamp: number
  ) => Promise<void>;
  clearError: () => void;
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
        } catch (error) {
          console.error('Failed to read the friends list:', error);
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
          const friends = friendsJson ? JSON.parse(friendsJson) : [];
          set({ friends, isInitialized: true, isLoading: false });
        } catch (error) {
          // No later read can repair invalid JSON, so this counts as loaded.
          console.error('Failed to initialize friends store:', error);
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
      const { friends } = get();

      // Validate not already a friend
      if (
        friends.some(
          (f) => f.envoiName.toLowerCase() === envoiName.toLowerCase()
        )
      ) {
        throw new FriendAlreadyExistsError(envoiName);
      }

      // Check friend limit
      if (friends.length >= MAX_FRIENDS) {
        throw new FriendStorageError(
          `Maximum number of friends (${MAX_FRIENDS}) reached`
        );
      }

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
          address: profile.address,
          avatar: profile.avatar,
          bio: profile.bio,
          socialLinks: profile.socialLinks,
          addedAt: Date.now(),
          isFavorite: false,
          profileLastUpdated: Date.now(),
        };

        const updatedFriends = [...friends, newFriend];

        // Save to AsyncStorage
        if (!(await saveFriends(epoch, updatedFriends))) {
          throw new FriendStorageError('Friends were deleted');
        }

        set({ friends: updatedFriends, isLoading: false });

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

    // Remove a friend
    removeFriend: async (envoiName: string) => {
      const epoch = wipeEpoch();
      if (!(await ensureFriendsLoaded(epoch))) return;
      const { friends } = get();

      const friendIndex = friends.findIndex(
        (f) => f.envoiName.toLowerCase() === envoiName.toLowerCase()
      );

      if (friendIndex === -1) {
        throw new FriendNotFoundError(envoiName);
      }

      set({ isLoading: true, lastError: null });

      try {
        const updatedFriends = friends.filter(
          (_, index) => index !== friendIndex
        );

        if (!(await saveFriends(epoch, updatedFriends))) return;

        set({ friends: updatedFriends, isLoading: false });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to remove friend';
        set({ lastError: errorMessage, isLoading: false });
        throw new FriendStorageError(errorMessage);
      }
    },

    // Get a specific friend
    getFriend: (envoiName: string) => {
      const { friends } = get();
      return (
        friends.find(
          (f) => f.envoiName.toLowerCase() === envoiName.toLowerCase()
        ) || null
      );
    },

    // Toggle favorite status
    toggleFavorite: async (envoiName: string) => {
      const epoch = wipeEpoch();
      if (!(await ensureFriendsLoaded(epoch))) return;
      const { friends } = get();

      const friendIndex = friends.findIndex(
        (f) => f.envoiName.toLowerCase() === envoiName.toLowerCase()
      );

      if (friendIndex === -1) {
        throw new FriendNotFoundError(envoiName);
      }

      try {
        const updatedFriends = [...friends];
        updatedFriends[friendIndex] = {
          ...updatedFriends[friendIndex],
          isFavorite: !updatedFriends[friendIndex].isFavorite,
        };

        if (!(await saveFriends(epoch, updatedFriends))) return;

        set({ friends: updatedFriends });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to toggle favorite';
        set({ lastError: errorMessage });
        throw new FriendStorageError(errorMessage);
      }
    },

    // Update friend notes
    updateFriendNotes: async (envoiName: string, notes: string) => {
      const epoch = wipeEpoch();
      if (!(await ensureFriendsLoaded(epoch))) return;
      const { friends } = get();

      const friendIndex = friends.findIndex(
        (f) => f.envoiName.toLowerCase() === envoiName.toLowerCase()
      );

      if (friendIndex === -1) {
        throw new FriendNotFoundError(envoiName);
      }

      try {
        const updatedFriends = [...friends];
        updatedFriends[friendIndex] = {
          ...updatedFriends[friendIndex],
          notes: notes.trim() || undefined,
        };

        if (!(await saveFriends(epoch, updatedFriends))) return;

        set({ friends: updatedFriends });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to update notes';
        set({ lastError: errorMessage });
        throw new FriendStorageError(errorMessage);
      }
    },

    // Refresh a specific friend's profile
    refreshFriendProfile: async (envoiName: string) => {
      const epoch = wipeEpoch();
      try {
        if (!(await ensureFriendsLoaded(epoch))) return;
      } catch (error) {
        console.error(`Failed to refresh profile for ${envoiName}:`, error);
        return;
      }
      const { friends } = get();

      const friendIndex = friends.findIndex(
        (f) => f.envoiName.toLowerCase() === envoiName.toLowerCase()
      );

      if (friendIndex === -1) {
        throw new FriendNotFoundError(envoiName);
      }

      try {
        const envoiService = EnvoiService.forNetwork(
          networkWithCapability('messaging')
        );

        const profile = (await envoiService?.getAddress(envoiName)) ?? null;

        if (profile) {
          const updatedFriends = [...friends];
          updatedFriends[friendIndex] = {
            ...updatedFriends[friendIndex],
            address: profile.address,
            avatar: profile.avatar,
            bio: profile.bio,
            socialLinks: profile.socialLinks,
            profileLastUpdated: Date.now(),
          };

          if (!(await saveFriends(epoch, updatedFriends))) return;

          set({ friends: updatedFriends });
        }
      } catch (error) {
        console.error(`Failed to refresh profile for ${envoiName}:`, error);
        // Don't throw - profile refresh failures shouldn't be fatal
      }
    },

    // Refresh all friend profiles
    refreshAllProfiles: async () => {
      const epoch = wipeEpoch();
      try {
        if (!(await ensureFriendsLoaded(epoch))) return;
      } catch (error) {
        console.error('Failed to refresh all profiles:', error);
        return;
      }
      const { friends } = get();

      set({ isLoading: true });

      try {
        const envoiService = EnvoiService.forNetwork(
          networkWithCapability('messaging')
        );

        const updatePromises = friends.map(async (friend) => {
          try {
            const profile =
              (await envoiService?.getAddress(friend.envoiName)) ?? null;
            if (profile) {
              return {
                ...friend,
                address: profile.address,
                avatar: profile.avatar,
                bio: profile.bio,
                socialLinks: profile.socialLinks,
                profileLastUpdated: Date.now(),
              };
            }
            return friend;
          } catch (error) {
            console.error(`Failed to refresh ${friend.envoiName}:`, error);
            return friend;
          }
        });

        const updatedFriends = await Promise.all(updatePromises);

        if (!(await saveFriends(epoch, updatedFriends))) return;

        set({ friends: updatedFriends, isLoading: false });
      } catch (error) {
        console.error('Failed to refresh all profiles:', error);
        set({ isLoading: false });
      }
    },

    // Search friends by name or bio
    searchFriends: (query: string) => {
      const { friends } = get();

      if (!query.trim()) {
        return friends;
      }

      const lowerQuery = query.toLowerCase();

      return friends.filter(
        (friend) =>
          friend.envoiName.toLowerCase().includes(lowerQuery) ||
          friend.bio?.toLowerCase().includes(lowerQuery) ||
          friend.notes?.toLowerCase().includes(lowerQuery)
      );
    },

    // Update last interaction timestamp
    updateLastInteraction: async (envoiName: string, timestamp: number) => {
      const epoch = wipeEpoch();
      try {
        if (!(await ensureFriendsLoaded(epoch))) return;
      } catch (error) {
        console.error('Failed to update last interaction:', error);
        return;
      }
      const { friends } = get();

      const friendIndex = friends.findIndex(
        (f) => f.envoiName.toLowerCase() === envoiName.toLowerCase()
      );

      if (friendIndex === -1) {
        return; // Silently fail - not all transactions are with friends
      }

      try {
        const updatedFriends = [...friends];
        updatedFriends[friendIndex] = {
          ...updatedFriends[friendIndex],
          lastInteraction: timestamp,
        };

        if (!(await saveFriends(epoch, updatedFriends))) return;

        set({ friends: updatedFriends });
      } catch (error) {
        console.error('Failed to update last interaction:', error);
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
    // Then alphabetically by Envoi name
    return a.envoiName.localeCompare(b.envoiName);
  });
};

// Hook to check if an address or Envoi name is a friend
export const useIsFriend = (addressOrName: string): boolean => {
  const friends = useFriendsStore((state) => state.friends);

  return friends.some(
    (f) =>
      f.address === addressOrName ||
      f.envoiName.toLowerCase() === addressOrName.toLowerCase()
  );
};

// Hook to get friend by address or Envoi name
export const useFriendByAddressOrName = (
  addressOrName: string
): Friend | null => {
  const friends = useFriendsStore((state) => state.friends);

  return (
    friends.find(
      (f) =>
        f.address === addressOrName ||
        f.envoiName.toLowerCase() === addressOrName.toLowerCase()
    ) || null
  );
};
