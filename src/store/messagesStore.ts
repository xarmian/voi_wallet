/**
 * Messages Store
 *
 * Zustand store for managing E2E encrypted messaging state.
 * Handles message threads, caching, and polling for new messages.
 *
 * Messages are read with the account's key ring (see getKeyRing).
 *
 * Message fetching uses MIMIR for efficient queries. Push notifications
 * trigger message refresh when the app is open.
 */

import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Message,
  MessageNotSavedError,
  MessagesNotLoadedError,
  MessageThread,
  type SendMessageRequest,
} from '@/services/messaging/types';
import MessagingService from '@/services/messaging';
import { chainTxId } from '@/services/messaging/chainTxId';
import { isImpossibleCursor } from '@/services/messaging/syncCursor';
import {
  MAX_DRAIN_PAGES,
  SYNC_CHUNK_PAGES,
} from '@/services/messaging/pagination';
import {
  isReadingHistory,
  startOver,
  syncedTo,
  syncStart,
  type SyncState,
} from '@/services/messaging/syncState';
import {
  isMemoryOnlyPlaceholder,
  isSameSend,
  messageForStorage,
  PENDING_PLACEHOLDER_PREFIX,
} from '@/services/messaging/placeholders';
import {
  clearThreadCache,
  onThreadCacheForgotten,
  readSyncState,
  readThreadCache,
  saveMessage,
  writeThreadCache,
} from '@/services/messaging/threadCache';
import {
  getHiddenStorageKey,
  getSyncStorageKey,
} from '@/services/messaging/threadCacheKeys';
import { AppLockSignal } from '@/services/secure/appLockState';
import { shouldSkipForOffline } from '@/services/network/offline';
import { friendNetworkName } from './friendNetworkName';
import { useWalletStore } from './walletStore';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { errorKind, redactError } from '@/utils/logRedaction';

// TASK-462: account adoption follows the wallet's active account.
function activeWalletAddress(): string | null {
  const wallet = useWalletStore.getState().wallet;
  return (
    wallet?.accounts.find((account) => account.id === wallet.activeAccountId)
      ?.address ?? null
  );
}

// TASK-464: reactive form of activeWalletAddress, a string so the selector is
// referentially stable.
function useActiveWalletAddress(): string | null {
  return useWalletStore((state) => {
    const wallet = state.wallet;
    return (
      wallet?.accounts.find((account) => account.id === wallet.activeAccountId)
        ?.address ?? null
    );
  });
}

// TASK-464: threads held in memory belong to currentUserAddress. Show them only
// while that is the wallet's active account, so a switch to an account that
// can't fetch (Ledger/watch, registration pending) never renders the previous
// account's conversations.
const NO_THREADS: Record<string, MessageThread> = {};
function useVisibleThreads(): Record<string, MessageThread> {
  const threads = useMessagesStore((state) => state.threads);
  const owner = useMessagesStore((state) => state.currentUserAddress);
  const active = useActiveWalletAddress();
  return owner !== null && owner === active ? threads : NO_THREADS;
}

const POLLING_INTERVAL_MS = 30000; // 30 seconds (used when chat is open)

// Page size for conversation fetches. A first sync pulls the newest window of
// this many messages, then drains from the oldest; later ones drain every page
// in the new range.
const CONVERSATION_FETCH_LIMIT = 100;

// Android has one limit for everything the app stores, and encrypting the
// history makes it a third larger. Others could fill that by sending messages,
// so a history with more JSON than this keeps fewer received messages per
// thread: the first of these limits that fits. A smaller one is saved whole,
// since a trimmed thread has a gap between its older sent messages.
const MAX_PERSISTED_HISTORY_BYTES = 1_000_000;
const PERSISTED_MESSAGES_PER_THREAD = [Infinity, 200, 100, 50, 25, 10, 1];

// Page size when reading back through a chat, and how many pages one call reads
// while they show nothing new.
const OLDER_PAGE_SIZE = 50;
const OLDER_PAGES_PER_CALL = 5;
// For a round that fills a page: the most rows that MIMIR gives.
const FULL_ROUND_LIMIT = 1000;

// Addresses with a fetchAllThreads currently in flight. Concurrent fetches for
// the SAME account (e.g. a focus fetch overlapping a poll or pull-to-refresh)
// are coalesced so two of them can't read and count the same messages.
const inFlightThreadFetches = new Map<
  string,
  { recheck: boolean; done: Promise<void> }
>();

// Account switches use an epoch (TASK-460). Stale calls for a non-active
// account are refused before taking one (TASK-462); a cache load that finishes
// after a newer epoch commits nothing.
let accountEpoch = 0;

// Only the newest key-registration check writes isKeyRegistered (TASK-460),
// so a slow check for A can't land after B's. A check also can't write once
// the store has switched to another account since it began. It is not tied
// to currentUserAddress outright: the inbox checks an unregistered account
// while the store still holds the previous one (it never syncs), and that
// result must land.
let keyCheckSeq = 0;
let accountSwitches = 0;

// An unavailable cache can display legacy rows, but cannot sync or save.
let cacheUnavailable = false;

let writeSequence = 0;
let lastWrite: {
  address: string;
  threads: Record<string, MessageThread>;
} | null = null;

function sameThreads(
  a: Record<string, MessageThread>,
  b: Record<string, MessageThread>
): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key] === b[key])
  );
}

interface KeyCheck {
  seq: number;
  switches: number;
  userAddress: string;
}

const startKeyCheck = (userAddress: string): KeyCheck => ({
  seq: ++keyCheckSeq,
  switches: accountSwitches,
  userAddress,
});

const keyCheckMayWrite = (check: KeyCheck, current: string | null) =>
  check.seq === keyCheckSeq &&
  (check.switches === accountSwitches || current === check.userAddress);

/**
 * What a check that got no answer writes: an answer already held for the same
 * address stays, any other is dropped.
 */
const keyCheckFailed = (
  check: KeyCheck,
  state: MessagesState
): Partial<MessagesState> =>
  !keyCheckMayWrite(check, state.currentUserAddress) ||
  state.keyCheckedAddress === check.userAddress
    ? {}
    : { isKeyRegistered: null, keyCheckedAddress: null };

// The newest action to set isLoading owns it (TASK-460). An action that
// abandons a superseded result clears the flag only while it is still the
// owner, so it can neither leave the spinner stuck nor end a newer action's.
let loadingOwner = 0;

/** isLoading: false, but only while `loading` still owns the flag. */
const doneLoading = (loading: number): Partial<MessagesState> =>
  loading === loadingOwner ? { isLoading: false } : {};

/**
 * A failed action's completion (TASK-460): nothing once a newer action owns
 * the flag, and no lastError onto another account's state. A load that failed
 * while the app is locked was cut short by the lock: that is no failure.
 */
function failedLoading(
  loading: number,
  userAddress: string,
  friendAddress: string | null,
  error: unknown,
  { currentUserAddress: current, failedLoads }: MessagesState
): Partial<MessagesState> {
  if (loading !== loadingOwner) return {};
  if (!AppLockSignal.isUnlocked() || activeWalletAddress() !== userAddress)
    return { isLoading: false };
  const failed = {
    failedLoads: {
      ...failedLoads,
      [loadKey(userAddress, friendAddress)]: loading,
    },
    isLoading: false,
  };
  if (current !== null && current !== userAddress) return failed;
  return {
    ...failed,
    lastError: error instanceof Error ? error.message : 'Unknown error',
  };
}

const loadKey = (userAddress: string, friendAddress: string | null) =>
  friendAddress === null ? userAddress : `${userAddress}:${friendAddress}`;

/** After a load that succeeded. One of all chats covers each of them. */
function loadSucceeded(
  userAddress: string,
  friendAddress: string | null,
  { failedLoads }: MessagesState
): Partial<MessagesState> {
  const key = loadKey(userAddress, friendAddress);
  return {
    lastError: null,
    failedLoads: Object.fromEntries(
      Object.entries(failedLoads).filter(
        ([failed]) =>
          failed !== key &&
          (friendAddress !== null || !failed.startsWith(`${key}:`))
      )
    ),
  };
}

/**
 * The completion of a load whose account was not adopted. It failed when the
 * saved chats can't be opened, and was replaced otherwise.
 */
const notAdopted = (
  loading: number,
  userAddress: string,
  friendAddress: string | null,
  state: MessagesState
): Partial<MessagesState> =>
  cacheUnavailable && state.currentUserAddress === userAddress
    ? failedLoading(
        loading,
        userAddress,
        friendAddress,
        new Error("The saved chats couldn't be opened"),
        state
      )
    : doneLoading(loading);

/**
 * Persist only for the account the store holds (TASK-492). A wipe or a
 * clearCache drops the account first, so data read before it is not written
 * back after it.
 */
const storeHolds = (userAddress: string) =>
  useMessagesStore.getState().currentUserAddress === userAddress &&
  !!useWalletStore
    .getState()
    .wallet?.accounts.some((account) => account.address === userAddress);

/** What one call of fetchOlderMessages covered. */
export interface OlderMessagesRead {
  /** False once the source has nothing older. */
  hasMore: boolean;
  /**
   * Where the next call should start: it reads only lower rounds. It follows
   * what was fetched, readable or not. Missing before anything was.
   */
  beforeRound?: number;
  /** An error, a lock or a switch stopped it. The next call goes on from there. */
  isCutShort: boolean;
}

interface MessagesState {
  // State
  threads: Record<string, MessageThread>;
  currentUserAddress: string | null; // Track which account these threads belong to
  isLoading: boolean;
  isInitialized: boolean;
  isKeyRegistered: boolean | null; // Whether keyCheckedAddress has registered its messaging key; null: not known
  keyCheckedAddress: string | null; // The account isKeyRegistered is for, which may not be currentUserAddress
  lastError: string | null; // Why the last load failed, until one succeeds
  /**
   * The loads that failed and have not succeeded since: `address` for all of an
   * account's chats, `address:friendAddress` for one of them. Each has a number
   * that no other failure has.
   */
  failedLoads: Readonly<Record<string, number>>;
  pollingInterval: NodeJS.Timeout | null;
  // How far the account is synced. Its cursor moves only once the rows up to it
  // are saved, and is the incremental `afterId` (query `id > cursor`). A new
  // object for every load, so a sync can tell that it was replaced.
  syncState: SyncState;
  // The account whose sync is reading its history: what is older than the first
  // page, or what it goes back over (see syncStart). That can take a while. Null
  // for any other sync.
  catchingUpAddress: string | null;
  hiddenThreads: Set<string>; // Set of hidden friend addresses
  showHiddenThreads: boolean; // Toggle to show hidden threads in the list

  // Computed getters
  getTotalUnreadCount: () => number;
  getThread: (friendAddress: string) => MessageThread | null;
  getSortedThreads: () => MessageThread[];

  // Actions
  initialize: () => Promise<void>;
  addMessage: (message: Message) => void;
  sendMessage: (request: SendMessageRequest, retryId?: string) => Promise<void>;
  markThreadAsRead: (
    friendAddress: string,
    userAddress: string
  ) => Promise<void>;

  // Hidden threads
  hideThread: (friendAddress: string) => Promise<void>;
  unhideThread: (friendAddress: string) => Promise<void>;
  toggleShowHiddenThreads: () => void;

  // Key registration
  checkKeyRegistration: (userAddress: string) => Promise<boolean>; // Rejects when the lookup got no answer
  recordKeyRegistration: (userAddress: string) => void;

  // Fetch operations
  loadCachedThreads: (userAddress: string) => Promise<void>;
  fetchThreadMessages: (
    userAddress: string,
    friendAddress: string,
    pin?: string
  ) => Promise<void>;
  fetchOlderMessages: (
    userAddress: string,
    friendAddress: string,
    beforeRound?: number,
    pin?: string
  ) => Promise<OlderMessagesRead>;
  fetchAllThreads: (
    userAddress: string,
    pin?: string,
    options?: { recheck?: boolean }
  ) => Promise<void>;

  // Polling
  startPolling: (userAddress: string, intervalMs?: number) => void;
  stopPolling: () => void;

  // Utilities
  clearError: () => void;
  clearCache: () => Promise<void>;
}

export const useMessagesStore = create<MessagesState>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    threads: {},
    currentUserAddress: null,
    isLoading: false,
    isInitialized: false,
    isKeyRegistered: null,
    keyCheckedAddress: null,
    lastError: null,
    failedLoads: {},
    pollingInterval: null,
    syncState: { cursor: null },
    catchingUpAddress: null,
    hiddenThreads: new Set<string>(),
    showHiddenThreads: false,

    /**
     * Get total count of unread messages across all threads
     */
    getTotalUnreadCount: () => {
      const { threads } = get();
      return Object.values(threads).reduce(
        (sum, thread) => sum + thread.unreadCount,
        0
      );
    },

    /**
     * Get a specific thread by friend address
     */
    getThread: (friendAddress: string) => {
      return get().threads[friendAddress] || null;
    },

    /**
     * Get all threads sorted by most recent message
     * Filters out hidden threads unless showHiddenThreads is true
     */
    getSortedThreads: () => {
      const { threads, hiddenThreads, showHiddenThreads } = get();
      return Object.values(threads)
        .filter(
          (thread) =>
            showHiddenThreads || !hiddenThreads.has(thread.friendAddress)
        )
        .sort((a, b) => b.lastMessageTimestamp - a.lastMessageTimestamp);
    },

    /**
     * Initialize the store from AsyncStorage
     */
    initialize: async () => {
      // Just mark as initialized - actual data is loaded per-account in fetchAllThreads
      set({ isInitialized: true });
    },

    /**
     * Add a confirmed message to a thread
     */
    addMessage: (message: Message) => {
      const { threads } = get();
      const thread =
        threads[message.threadId] || createEmptyThread(message.threadId);

      // Check for duplicate
      if (thread.messages.some((m) => m.id === message.id)) {
        return;
      }

      // Get friend's Envoi name if available
      const envoiName = friendNetworkName(message.threadId);

      const updatedMessages = [...thread.messages, message].sort(
        (a, b) => a.timestamp - b.timestamp
      );

      const updatedThread: MessageThread = {
        ...thread,
        friendEnvoiName: envoiName || thread.friendEnvoiName,
        messages: updatedMessages,
        lastMessage: message,
        lastMessageTimestamp: message.timestamp,
        unreadCount:
          message.direction === 'received'
            ? thread.unreadCount + 1
            : thread.unreadCount,
      };

      set({
        threads: {
          ...threads,
          [message.threadId]: updatedThread,
        },
      });

      // Persist to storage (only if we know the current user)
      const { currentUserAddress, threads: updatedThreads } = get();
      if (currentUserAddress) {
        persistThreads(currentUserAddress, updatedThreads);
      }
    },

    /**
     * Send a message, or the failed one with the ID `retryId` again. Resolves
     * when it is confirmed or may still land, and when `retryId` can't be sent
     * again. Rejects when it failed, so nothing landed.
     *
     * The sender can't read it back from the chain, so what is saved is never
     * behind what was submitted: it is saved under its transaction ID first.
     * That goes on for the sender whichever account the store holds by then.
     */
    sendMessage: async (request, retryId) => {
      const { senderAddress: address, recipientAddress: threadId } = request;
      if (get().currentUserAddress !== address || cacheUnavailable) {
        try {
          await adoptAccount(address, set, get);
        } catch (error) {
          console.error(
            'Failed to load messages before sending:',
            redactError(error)
          );
        }
        if (get().currentUserAddress !== address)
          throw new MessagesNotLoadedError();
      }

      // From here to the first updateSend() nothing awaits, so a second tap on
      // Retry finds the message pending.
      const key = (localId: string) => `${address}/${localId}`;
      let unsigned: Message;
      if (retryId !== undefined) {
        const failed = get().threads[threadId]?.messages.find(
          ({ id }) => id === retryId
        );
        if (failed?.status !== 'failed' || sends.get(key(retryId))?.isRunning)
          return;
        unsigned = { ...failed, status: 'pending' };
      } else {
        const timestamp = Date.now();
        // The ID ties saved copies together, so no two messages may share it.
        lastLocalId = Math.max(timestamp, lastLocalId + 1);
        unsigned = {
          id: PENDING_PLACEHOLDER_PREFIX + lastLocalId,
          threadId,
          direction: 'sent',
          content: request.content,
          timestamp,
          status: 'pending',
          fee: Number(request.maxFee),
        };
      }
      const localId = unsigned.id;
      const send: Send = {
        key: key(localId),
        address,
        message: unsigned,
        isRunning: true,
      };
      sends.set(send.key, send);
      void updateSend(send, unsigned);

      let failure: { error: unknown } | undefined;
      let result: Message;
      try {
        const sent = await MessagingService.sendMessage(request, undefined, {
          beforeSubmit: async (message) => {
            const isSaved = await updateSend(send, { ...message, localId });
            // An account that was removed meanwhile sends nothing more.
            if (!isSaved || !isRegistered(send))
              throw new MessageNotSavedError();
          },
        });
        result = { ...sent.message, localId };
      } catch (error) {
        failure = { error };
        result = { ...unsigned, status: 'failed' };
      }
      send.isRunning = false;
      const isSaved = await updateSend(send, result);
      // One that isn't saved is kept, for when its account is loaded again.
      if (isSaved && get().currentUserAddress === address && isRegistered(send))
        sends.delete(send.key);
      // A chat load can have found it on chain, whatever the send was told.
      if (failure && send.message.status !== 'confirmed') throw failure.error;
    },

    /**
     * Mark all messages in a thread as read
     */
    markThreadAsRead: async (friendAddress: string, userAddress: string) => {
      // Chat callbacks can outlive the account whose unread state they saw (TASK-462).
      if (get().currentUserAddress !== userAddress) return;
      const { threads } = get();
      const thread = threads[friendAddress];

      if (!thread || thread.unreadCount === 0) {
        return;
      }

      const updatedThread: MessageThread = {
        ...thread,
        unreadCount: 0,
      };

      set({
        threads: {
          ...threads,
          [friendAddress]: updatedThread,
        },
      });

      const { currentUserAddress, threads: updatedThreads } = get();
      if (currentUserAddress === userAddress) {
        await persistThreads(userAddress, updatedThreads);
      }
    },

    /**
     * Hide a conversation thread from the inbox
     */
    hideThread: async (friendAddress: string) => {
      const { hiddenThreads, currentUserAddress } = get();
      const newHidden = new Set(hiddenThreads);
      newHidden.add(friendAddress);
      set({ hiddenThreads: newHidden });
      if (currentUserAddress) {
        await persistHiddenThreads(currentUserAddress, newHidden);
      }
    },

    /**
     * Unhide a conversation thread
     */
    unhideThread: async (friendAddress: string) => {
      const { hiddenThreads, currentUserAddress } = get();
      const newHidden = new Set(hiddenThreads);
      newHidden.delete(friendAddress);
      set({ hiddenThreads: newHidden });
      if (currentUserAddress) {
        await persistHiddenThreads(currentUserAddress, newHidden);
      }
    },

    /**
     * Toggle showing hidden threads in the list
     */
    toggleShowHiddenThreads: () => {
      set({ showHiddenThreads: !get().showHiddenThreads });
    },

    /**
     * Check if the user has registered their messaging key on-chain.
     * Rejects when the lookup got no answer.
     */
    checkKeyRegistration: async (userAddress: string) => {
      const check = startKeyCheck(userAddress);
      try {
        const isRegistered =
          await MessagingService.isKeyRegistered(userAddress);
        if (keyCheckMayWrite(check, get().currentUserAddress)) {
          set({
            isKeyRegistered: isRegistered,
            keyCheckedAddress: userAddress,
          });
        }
        return isRegistered;
      } catch (error) {
        console.error('Failed to check key registration:', redactError(error));
        set(keyCheckFailed(check, get()));
        throw error;
      }
    },

    /**
     * Record that a registration is confirmed on chain. Checks that began
     * before it no longer write. Only the active account is shown, so for any
     * other one nothing is written: its next check finds the registration.
     */
    recordKeyRegistration: (userAddress: string) => {
      if (activeWalletAddress() !== userAddress) return;
      startKeyCheck(userAddress);
      set({ isKeyRegistered: true, keyCheckedAddress: userAddress });
    },

    /**
     * Load cached threads from AsyncStorage for a specific account.
     * Call this before fetchThreadMessages when switching accounts.
     */
    loadCachedThreads: async (userAddress: string) => {
      await adoptAccount(userAddress, set, get);
    },

    /**
     * Fetch messages for a specific thread from the blockchain
     */
    fetchThreadMessages: async (userAddress, friendAddress, pin) => {
      const loading = ++loadingOwner;
      const abandon = () => set(doneLoading(loading));
      try {
        // An earlier failure is true until a load succeeds.
        set({ isLoading: true });

        // Merge only into this account's own threads, never into whichever
        // account the store last held (TASK-460).
        if (!(await adoptAccount(userAddress, set, get)))
          return set(notAdopted(loading, userAddress, friendAddress, get()));

        const ring = await MessagingService.getKeyRing(userAddress, { pin });
        const heldIds = () => confirmedIdsOf([get().threads[friendAddress]]);
        const held = heldIds();
        const { messages, confirmedIds } = await MessagingService.fetchMessages(
          userAddress,
          friendAddress,
          ring,
          { held }
        );
        // A lock zeroed the keys, so nothing was really tried.
        if (ring.revoked) return abandon();

        // The account may have switched while the fetch was in flight. From
        // here to the set() below nothing awaits (TASK-460).
        if (get().currentUserAddress !== userAddress) return abandon();

        // The threads may have been cleared or loaded again meanwhile, without
        // a message that the fetch left out. Only a new fetch brings it back.
        const stillHeld = heldIds();
        if ([...held].some((id) => !stillHeld.has(id)))
          return get().fetchThreadMessages(userAddress, friendAddress, pin);

        const { threads } = get();
        const existingThread = withConfirmedSends(
          threads[friendAddress],
          confirmedIds
        );

        // Get friend's Envoi name if available
        const envoiName = friendNetworkName(friendAddress);

        // Merge with existing messages (dedupe by ID; reconcile pending->confirmed)
        const allMessages = mergeMessagesById(
          existingThread?.messages || [],
          messages
        );

        const lastMsg = allMessages[allMessages.length - 1];

        // Only create/update thread if there are actual messages
        // This prevents empty threads from being created when navigating to a chat
        if (allMessages.length > 0) {
          set({
            threads: {
              ...threads,
              [friendAddress]: {
                ...existingThread,
                friendAddress,
                friendEnvoiName: envoiName,
                messages: allMessages,
                lastMessage: lastMsg,
                lastMessageTimestamp: lastMsg?.timestamp || 0,
                unreadCount: 0, // Reset when explicitly fetching
              },
            },
            ...loadSucceeded(userAddress, friendAddress, get()),
            ...doneLoading(loading),
          });

          await persistThreads(userAddress, get().threads);
          await settleSends(userAddress, friendAddress);
        } else {
          set({
            ...loadSucceeded(userAddress, friendAddress, get()),
            ...doneLoading(loading),
          });
        }
      } catch (error) {
        set(failedLoading(loading, userAddress, friendAddress, error, get()));
      }
    },

    /**
     * Read back through a chat, a page at a time, until something new shows.
     * Starts below beforeRound, or at the newest messages without one.
     */
    fetchOlderMessages: async (
      userAddress,
      friendAddress,
      beforeRound,
      pin
    ) => {
      let before = beforeRound;
      const outcome = (hasMore: boolean, isCutShort = false) => ({
        hasMore,
        beforeRound: before,
        isCutShort,
      });
      try {
        // Don't set global isLoading to avoid UI flicker during pagination
        if (!(await adoptAccount(userAddress, set, get)))
          return outcome(true, true);
        const ring = await MessagingService.getKeyRing(userAddress, { pin });
        const fetchPage = (limit: number) =>
          MessagingService.fetchMessages(userAddress, friendAddress, ring, {
            limit,
            beforeRound: before,
          });

        for (let page = 0; page < OLDER_PAGES_PER_CALL; page++) {
          let read = await fetchPage(OLDER_PAGE_SIZE);
          // A round can have more messages than a page.
          if (
            before !== undefined &&
            read.oldestRound === before - 1 &&
            read.fetched >= OLDER_PAGE_SIZE
          )
            read = await fetchPage(FULL_ROUND_LIMIT);

          // A lock zeroed the keys, so nothing was really tried. And as in
          // fetchThreadMessages, nothing awaits from here to the set().
          if (ring.revoked || get().currentUserAddress !== userAddress)
            return outcome(true, true);

          // Only an empty page is the end. The indexer gives one row for an app
          // call that made several payments, so a short page can have more
          // after it.
          if (read.oldestRound === null) return outcome(false);
          // What failed may open with a key that is missing now. So the newest
          // of those is where reading goes on later, and nothing below it is
          // shown: a chat opened again reads on from its oldest message.
          const gap = ring.complete
            ? -Infinity
            : Math.max(
                ...read.failed.map(({ message }) => message.confirmedRound ?? 0)
              );
          const isCutShort = gap !== -Infinity;
          const readable = read.messages.filter(
            ({ confirmedRound = 0 }) => confirmedRound >= gap
          );
          // Otherwise the page may end inside its oldest round, so that one is
          // read again, but never twice.
          before = isCutShort
            ? gap + 1
            : Math.min(read.oldestRound + 1, (before ?? Infinity) - 1);

          const { threads } = get();
          const heldThread = threads[friendAddress];
          const existingThread = withConfirmedSends(
            heldThread,
            read.confirmedIds
          );
          const held = new Set(heldThread?.messages.map((m) => m.id));
          const showsNew = readable.some((m) => !held.has(m.id));
          if (!showsNew && existingThread === heldThread) {
            if (isCutShort) return outcome(true, true);
            continue;
          }

          // Get friend's Envoi name if available
          const envoiName = friendNetworkName(friendAddress);

          // Merge with existing messages (dedupe by ID; reconcile pending->confirmed)
          const allMessages = mergeMessagesById(
            existingThread?.messages || [],
            readable
          );

          const lastMsg = allMessages[allMessages.length - 1];

          set({
            threads: {
              ...threads,
              [friendAddress]: {
                ...existingThread,
                friendAddress,
                friendEnvoiName: envoiName || existingThread?.friendEnvoiName,
                messages: allMessages,
                lastMessage: lastMsg,
                lastMessageTimestamp: lastMsg?.timestamp || 0,
                unreadCount: existingThread?.unreadCount || 0,
              },
            },
          });

          await persistThreads(userAddress, get().threads);
          if (isCutShort) return outcome(true, true);
          if (showsNew) break;
        }
        return outcome(true);
      } catch (error) {
        console.error('Failed to fetch older messages:', redactError(error));
        return outcome(true, true);
      }
    },

    /**
     * Fetch all conversations from the blockchain
     */
    fetchAllThreads: async (userAddress, pin, { recheck = false } = {}) => {
      // Defer while the app is locked (DOC-137 §6.5 / Codex P1-E). This is the
      // background poll path that reaches getPrivateKey; deriving the messaging
      // key while locked would keep a locked device decrypting messages (and
      // could pop a biometric prompt from the background). The next unlock
      // re-triggers the poll, and fetchAllThreads drains from the durable sync
      // cursor, so nothing is skipped.
      if (!AppLockSignal.isUnlocked()) {
        return;
      }
      // Coalesce concurrent fetches for the same account so that no two read
      // and count the same messages.
      const running = inFlightThreadFetches.get(userAddress);
      if (running) {
        if (!recheck) return;
        if (running.recheck) return running.done;
        // A poll cannot satisfy a pull to refresh. Wait for its cursor first.
        await running.done;
        if (get().currentUserAddress !== userAddress) return;
        return get().fetchAllThreads(userAddress, pin, { recheck });
      }
      let finish!: () => void;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      inFlightThreadFetches.set(userAddress, { recheck, done });
      const loading = ++loadingOwner;
      const abandon = () => set(doneLoading(loading));
      try {
        // As in fetchThreadMessages, an earlier failure stays for now.
        set({ isLoading: true });

        if (!(await adoptAccount(userAddress, set, get)))
          return set(notAdopted(loading, userAddress, null, get()));

        // Check key registration status
        const check = startKeyCheck(userAddress);
        let isRegistered: boolean;
        try {
          isRegistered = await MessagingService.isKeyRegistered(userAddress);
        } catch (error) {
          set(keyCheckFailed(check, get()));
          throw error;
        }
        if (get().currentUserAddress !== userAddress) return abandon();
        if (keyCheckMayWrite(check, userAddress)) {
          set({
            isKeyRegistered: isRegistered,
            keyCheckedAddress: userAddress,
          });
        }

        // If not registered, can't fetch messages (need to register first)
        if (!isRegistered) return abandon();

        let ring = await MessagingService.getKeyRing(userAddress, { pin });

        let state = get().syncState;
        // Whether the result belongs to a state that is gone: the account was
        // switched or its cache cleared. A drain is only valid against the
        // cursor it started from. With a revoked ring, rows failed that should
        // not have, so passing them would lose them.
        const isStale = () =>
          ring.revoked ||
          get().currentUserAddress !== userAddress ||
          get().syncState !== state;
        const moveTo = (next: SyncState) => {
          state = next;
          set({ syncState: next });
          return persistSyncState(userAddress, next);
        };

        if (recheck && state.cursor !== null && state.cursor > 0) {
          if (isStale()) return abandon();
          const newest = await MessagingService.newestMessageId(
            userAddress
          ).catch(() => null);
          if (isStale()) return abandon();
          if (newest !== null && isImpossibleCursor(state.cursor, newest)) {
            const { cursor, floor = cursor } = state;
            await moveTo({
              ...state,
              cursor: 0,
              floor: Math.min(floor, newest),
            });
          }
        }

        // Sync from the committed ingestion-id cursor. Once we have committed a
        // cursor for this account, EVERY fetch (poll, focus, pull-to-refresh,
        // post-restart recovery) drains incrementally from it (`id > cursor`)
        // — never a bare newest-window fetch — so any gap between the cursor and
        // the newest window is recovered rather than skipped. An ingestion id is
        // exact/unique, so no boundary overlap is needed. When there is no
        // committed cursor yet (first sync for this account), afterId is
        // undefined and the service reads the newest window. Once a full one is
        // saved, the cursor is 0 and the loop drains from the oldest. The
        // service drains the range so a burst of more than the page limit can't
        // be truncated, and returns `stop` + `maxId` so we advance the durable
        // cursor through the rows it fetched (see syncedTo). A long range is
        // drained in chunks, each saved before the next one is fetched.
        // While a key may be missing, the cursor can't move, so only the newest
        // window is read, to show what can be.
        let pagesLeft = MAX_DRAIN_PAGES;
        let hasReadRecords = false;
        while (pagesLeft > 0) {
          if (isStale()) return abandon();
          // Saved before the fetch, so it is done once wherever the app stops.
          // If the write fails, the next start goes back again.
          const start = syncStart(state, ring);
          const isCatchingUp = ring.complete && isReadingHistory(start);
          set({ catchingUpAddress: isCatchingUp ? userAddress : null });
          if (start !== state) await moveTo(start);
          const maxPages = Math.min(SYNC_CHUNK_PAGES, pagesLeft);
          pagesLeft -= maxPages;
          let fetched = await MessagingService.fetchAllConversations(
            userAddress,
            ring,
            CONVERSATION_FETCH_LIMIT,
            (ring.complete ? state.cursor : null) ?? undefined,
            confirmedIdsOf(Object.values(get().threads)),
            maxPages
          );
          if (isStale()) return abandon();
          if (!hasReadRecords && ring.complete && fetched.failed.length > 0) {
            // The records may have changed since the ring was made.
            hasReadRecords = true;
            ring = await MessagingService.getKeyRing(userAddress, {
              pin,
              refreshRecords: true,
            });
            if (isStale()) return abandon();
            if (syncStart(state, ring) !== state) continue;
            fetched = await MessagingService.retryFailed(fetched, ring);
            if (isStale()) return abandon();
          }
          const { floor = 0 } = state;
          const next = syncedTo(state, ring, fetched);
          if (!ring.complete && next.cursor !== null) {
            // Rows past the cursor are about to be saved, but not those that no
            // key opened yet. The state saved before them makes the next sync
            // read those again (see syncedTo).
            if (!(await moveTo(next)))
              throw new Error("Couldn't save the sync state");
            if (isStale()) return abandon();
          }

          // From here to the set() below nothing awaits, so nothing can change
          // mid-writeback.
          const { conversations, confirmedIds } = fetched;
          const existingThreads = Object.fromEntries(
            Object.entries(get().threads).map(([addr, thread]) => [
              addr,
              withConfirmedSends(thread, confirmedIds),
            ])
          );
          const newThreads: Record<string, MessageThread> = {};

          for (const [friendAddress, messages] of conversations) {
            const existing = existingThreads[friendAddress];

            // Merge messages (dedupe by ID; reconcile pending->confirmed)
            const allMessages = mergeMessagesById(
              existing?.messages || [],
              messages
            );

            // Count new received messages, but not history read only now
            const existingUnread = existing?.unreadCount || 0;
            const oldest = existing?.messages[0]?.timestamp ?? -Infinity;
            const newReceived = messages.filter(
              (m) =>
                m.direction === 'received' &&
                m.timestamp >= oldest &&
                (m.sourceId ?? Infinity) > floor &&
                !existing?.messages.some((em) => em.id === m.id)
            ).length;

            if (existing && existing.messages === allMessages && !newReceived) {
              newThreads[friendAddress] = existing;
              continue;
            }
            const lastMsg = allMessages[allMessages.length - 1];
            newThreads[friendAddress] = {
              ...existing,
              friendAddress,
              friendEnvoiName: friendNetworkName(friendAddress),
              messages: allMessages,
              lastMessage: lastMsg,
              lastMessageTimestamp: lastMsg?.timestamp || 0,
              unreadCount: existingUnread + newReceived,
            };
          }

          // Preserve threads not in this fetch (they still exist)
          for (const [addr, thread] of Object.entries(existingThreads))
            newThreads[addr] ??= thread;

          if (!sameThreads(newThreads, get().threads)) {
            set({ threads: newThreads });
          }

          // Persist the message rows BEFORE the cursor, and only advance the
          // cursor if the rows actually persisted. The cursor must never be ahead
          // of the saved rows it represents: a stale (lower) cursor just
          // re-fetches on the next sync (dedup-safe), whereas the reverse would
          // skip the just-fetched rows below the advanced cursor.
          // A clearCache or switch while the rows were being written leaves the
          // durable cursor where it was, which is the safe direction (TASK-460).
          // A save that has begun is finished for its account, whichever one the
          // store holds by then. A removal or a new load waits for it.
          const rowsPersisted = await persistThreads(userAddress, newThreads);
          if (
            !rowsPersisted ||
            next === state ||
            get().currentUserAddress !== userAddress ||
            get().syncState !== state
          )
            break;
          await moveTo(next);
          if (fetched.stop !== 'page-cap' && fetched.stop !== 'newest-window')
            break;
        }
        set({
          ...(get().currentUserAddress === userAddress &&
            get().syncState === state &&
            loadSucceeded(userAddress, null, get())),
          ...doneLoading(loading),
        });
      } catch (error) {
        set(failedLoading(loading, userAddress, null, error, get()));
      } finally {
        if (get().catchingUpAddress === userAddress)
          set({ catchingUpAddress: null });
        if (inFlightThreadFetches.get(userAddress)?.done === done)
          inFlightThreadFetches.delete(userAddress);
        finish();
      }
    },

    /**
     * Start polling for new messages
     */
    startPolling: (userAddress, intervalMs = POLLING_INTERVAL_MS) => {
      // Stop any existing polling
      get().stopPolling();

      // Start new polling interval. fetchAllThreads drains from the committed
      // sync cursor, so once the initial sync commits a cursor, steady-state
      // polls only fetch/decrypt new messages.
      const interval = setInterval(() => {
        // TASK-191: a tick fired while the device is definitely offline can
        // only fail, so skip it rather than paying a retry ladder per tick.
        // The interval keeps running — the next tick after connectivity
        // returns syncs from the same committed cursor, so nothing is lost.
        if (shouldSkipForOffline('messages-poll')) return;
        // TASK-462: only the wallet's active account may sync. This also
        // permits a locked cold start, where the store has no account yet.
        if (activeWalletAddress() === userAddress)
          get().fetchAllThreads(userAddress);
      }, intervalMs);

      set({ pollingInterval: interval });
    },

    /**
     * Stop polling for new messages
     */
    stopPolling: () => {
      const { pollingInterval } = get();
      if (pollingInterval) {
        clearInterval(pollingInterval);
        set({ pollingInterval: null });
      }
    },

    /**
     * Clear the last error
     */
    clearError: () => {
      set({ lastError: null });
    },

    /**
     * Clear all cached messages for the current account
     */
    clearCache: async () => {
      get().stopPolling();
      const { currentUserAddress } = get();

      // Clear messaging key cache in the service
      MessagingService.clearKeyCache();

      // A cache load still in flight must not re-install the cleared account.
      accountEpoch++;
      accountSwitches++;
      cacheUnavailable = false;
      lastWrite = null;
      set({
        threads: {},
        currentUserAddress: null,
        isInitialized: false,
        isKeyRegistered: null,
        keyCheckedAddress: null,
        lastError: null,
        failedLoads: {},
        syncState: { cursor: null },
        hiddenThreads: new Set<string>(),
        showHiddenThreads: false,
      });
      if (currentUserAddress) {
        dropSends(currentUserAddress, true);
        await clearThreadCache(currentUserAddress);
      }
    },
  }))
);

// TASK-492: forget the previous wallet's messages without persisting. The
// account, loading and key-check counters move on, so no action in flight can
// commit into the reset store.
function resetMessages() {
  const { pollingInterval } = useMessagesStore.getState();
  if (pollingInterval) clearInterval(pollingInterval);
  accountEpoch++;
  accountSwitches++;
  cacheUnavailable = false;
  lastWrite = null;
  loadingOwner++;
  inFlightThreadFetches.clear();
  useMessagesStore.setState({
    threads: {},
    currentUserAddress: null,
    isLoading: false,
    isInitialized: false,
    isKeyRegistered: null,
    keyCheckedAddress: null,
    lastError: null,
    failedLoads: {},
    pollingInterval: null,
    syncState: { cursor: null },
    catchingUpAddress: null,
    hiddenThreads: new Set<string>(),
    showHiddenThreads: false,
  });
}

registerWipeReset('messages', () => {
  sends.clear();
  resetMessages();
  MessagingService.clearKeyCache();
});

onThreadCacheForgotten((address) => {
  dropSends(address);
  if (useMessagesStore.getState().currentUserAddress === address)
    resetMessages();
});

/**
 * Merge chain-fetched messages into an existing list, deduplicating by ID.
 *
 * When an incoming message matches an existing one, the chain record is the
 * source of truth for confirmation state: a locally pending (or failed)
 * message is upgraded to the confirmed chain record (carrying confirmedRound).
 * A message sent to someone else has no readable record: see
 * withConfirmedSends.
 */
function mergeMessagesById(
  existing: Message[],
  incoming: Message[]
): Message[] {
  let merged = existing;
  for (const msg of incoming) {
    const idx = merged.findIndex((m) => m.id === msg.id);
    if (idx === -1) {
      if (merged === existing) merged = [...existing];
      merged.push(msg);
    } else if (
      merged[idx].status !== 'confirmed' &&
      msg.status === 'confirmed'
    ) {
      if (merged === existing) merged = [...existing];
      merged[idx] = {
        ...merged[idx],
        status: 'confirmed',
        ...(msg.confirmedRound !== undefined
          ? { confirmedRound: msg.confirmedRound }
          : {}),
      };
    }
  }
  if (merged !== existing) merged.sort((a, b) => a.timestamp - b.timestamp);
  return merged;
}

function withMessages(
  thread: MessageThread,
  messages: Message[]
): MessageThread {
  const lastMsg = messages[messages.length - 1];
  return {
    ...thread,
    messages,
    lastMessage: lastMsg,
    lastMessageTimestamp: lastMsg?.timestamp || 0,
  };
}

/**
 * Confirm the sent messages still pending whose transactions are in `ids`. The
 * sender can't read its own messages back from the chain, so no row with the
 * same ID ever comes to do it.
 */
function withConfirmedSends<T extends MessageThread | undefined>(
  thread: T,
  ids: readonly string[]
): T | MessageThread {
  const confirms = (m: Message) =>
    m.direction === 'sent' && m.status === 'pending' && ids.includes(m.id);
  if (!thread?.messages.some(confirms)) return thread;
  return withMessages(
    thread,
    thread.messages.map((m) =>
      confirms(m) ? { ...m, status: 'confirmed' as const } : m
    )
  );
}

/** A message on its way, in the state it has now. */
interface Send {
  key: string;
  address: string;
  message: Message;
  isRunning: boolean;
}

// By sender and local ID. A send goes on when another account is loaded, so
// the store can't hold it. When the sender is loaded again, its sends are laid
// over what was read, which can be older. Those that ended are dropped once
// they are in storage.
const sends = new Map<string, Send>();
let lastLocalId = 0;

/** False once its account was removed, or everything was deleted. */
const isRegistered = (send: Send) => sends.get(send.key) === send;

function dropSends(address: string, isEnded?: true) {
  for (const send of sends.values())
    if (send.address === address && !(isEnded && send.isRunning))
      sends.delete(send.key);
}

/**
 * Put a sent message in its chat, in place of every other copy of the same
 * send. A copy that the chain has confirmed stays.
 */
function withSend(
  threads: Record<string, MessageThread>,
  message: Message
): Record<string, MessageThread> {
  const { threadId } = message;
  const thread = threads[threadId] ?? createEmptyThread(threadId);
  const isCopy = (m: Message) => isSameSend(m, message);
  if (thread.messages.some((m) => isCopy(m) && m.status === 'confirmed'))
    return threads;
  const messages = [...thread.messages.filter((m) => !isCopy(m)), message];
  messages.sort((a, b) => a.timestamp - b.timestamp);
  const friendEnvoiName = friendNetworkName(threadId) || thread.friendEnvoiName;
  return {
    ...threads,
    [threadId]: withMessages({ ...thread, friendEnvoiName }, messages),
  };
}

/** Lay the account's sends over the threads that were read from storage. */
function withSends(threads: Record<string, MessageThread>, address: string) {
  for (const send of sends.values())
    if (send.address === address) threads = withSend(threads, send.message);
  return threads;
}

/**
 * Save one sent message. This changes storage behind the back of the whole
 * saves, so none of them may be skipped, or recorded, against what was there.
 */
function saveSent(address: string, message: Message): Promise<boolean> {
  lastWrite = null;
  writeSequence++;
  return saveMessage(address, messageForStorage(message));
}

/**
 * Give a send a new state: in the store, if that holds its account, and then
 * in storage. In this order every later save of the whole history has it.
 * Resolves whether it is in storage. Does nothing once it isn't registered.
 */
function updateSend(send: Send, message: Message): Promise<boolean> {
  if (!isRegistered(send)) return Promise.resolve(false);
  send.message = message;
  const { currentUserAddress, threads } = useMessagesStore.getState();
  if (currentUserAddress === send.address) {
    const updated = withSend(threads, message);
    useMessagesStore.setState({ threads: updated });
    send.message = updated[message.threadId].messages.find((m) =>
      isSameSend(m, message)
    )!;
  }
  return saveSent(send.address, send.message);
}

/**
 * Ask the chain about the messages of a chat that were submitted and got no
 * answer. No row that is fetched can show that one never landed.
 */
async function settleSends(userAddress: string, friendAddress: string) {
  const held = () =>
    useMessagesStore.getState().threads[friendAddress]?.messages ?? [];
  const isBeingSent = ({ id }: Message) =>
    [...sends.values()].some(
      ({ address, message, isRunning }) =>
        isRunning && address === userAddress && message.id === id
    );
  const settle = async (asked: Message) => {
    const answer = await MessagingService.readSend(asked);
    const { currentUserAddress, threads } = useMessagesStore.getState();
    const now = held().find(({ id }) => id === asked.id);
    if (
      answer.kind === 'unknown' ||
      currentUserAddress !== userAddress ||
      now?.status !== 'pending'
    )
      return;
    const { lastValid: _lastValid, localId, ...sent } = now;
    const settled: Message =
      answer.kind === 'confirmed'
        ? {
            ...sent,
            localId,
            status: 'confirmed',
            confirmedRound: answer.round,
          }
        : { ...sent, id: localId ?? sent.id, status: 'failed' };
    useMessagesStore.setState({ threads: withSend(threads, settled) });
    await saveSent(userAddress, settled);
  };
  await Promise.all(
    held()
      .filter(
        (m) =>
          m.direction === 'sent' &&
          m.status === 'pending' &&
          m.lastValid !== undefined &&
          !isBeingSent(m)
      )
      .map(settle)
  );
}

function withoutMemoryOnlyPlaceholders(thread: MessageThread): MessageThread {
  if (!thread.messages.some(isMemoryOnlyPlaceholder)) return thread;
  return withMessages(
    thread,
    thread.messages.filter((m) => !isMemoryOnlyPlaceholder(m))
  );
}

function nonEmptyThreads(
  threads: Record<string, MessageThread>,
  prepare: (thread: MessageThread) => MessageThread
): Record<string, MessageThread> {
  const result: Record<string, MessageThread> = {};
  for (const [addr, source] of Object.entries(threads)) {
    const thread = prepare(source);
    if (thread.messages.length) result[addr] = thread;
  }
  return result;
}

function threadsForDisplay(
  cached: Record<string, MessageThread>,
  local?: Record<string, MessageThread>
) {
  // Only those from disk are stale. A live send can still get its ID.
  const threads = nonEmptyThreads(cached, withoutMemoryOnlyPlaceholders);
  for (const [addr, thread] of Object.entries(local ?? {})) {
    const stored = threads[addr];
    // Prefer the current send status on ties. A confirmed copy still wins.
    threads[addr] = stored
      ? { ...stored, messages: [...thread.messages, ...stored.messages] }
      : thread;
  }
  return deduplicateThreads(threads);
}

type SetState = (partial: Partial<MessagesState>) => void;
type GetState = () => MessagesState;

/**
 * Make userAddress the store's account, loading its cache when the store
 * holds another one (TASK-460). TASK-462 refuses stale calls for a non-active
 * account before taking an epoch. Resolves false when clearCache or a newer
 * active-account adoption superseded this call, or the cache is unavailable.
 */
async function adoptAccount(
  userAddress: string,
  set: SetState,
  get: GetState
): Promise<boolean> {
  if (activeWalletAddress() !== userAddress) return false;
  const wipe = wipeEpoch();
  const epoch = ++accountEpoch;
  const sameAccount = get().currentUserAddress === userAddress;
  if (sameAccount && !cacheUnavailable) return true;

  const isCurrent = () =>
    epoch === accountEpoch &&
    activeWalletAddress() === userAddress &&
    !wipedSince(wipe);
  const cache = await readThreadCache(userAddress);
  if (!isCurrent() || (sameAccount && cache === null)) return false;
  const rawStoredThreads = cache?.threads ?? {};

  // Also load hidden threads for the new account
  const storedHiddenJson = await AsyncStorage.getItem(
    getHiddenStorageKey(userAddress)
  );
  const storedHidden = storedHiddenJson
    ? new Set<string>(JSON.parse(storedHiddenJson))
    : new Set<string>();

  // Deduplicate messages for display. The durable sync cursor is loaded from
  // its own key — NOT recomputed forward from these rows — so a persisted
  // partial drain can't advance it past rows we never fetched.
  //
  // A send goes on during every wait here, and its save can be newer than what
  // was read. So its state is laid over that each time.
  const threadsNow = () =>
    withSends(
      threadsForDisplay(
        rawStoredThreads,
        sameAccount ? get().threads : undefined
      ),
      userAddress
    );
  // A failed read cannot install a cursor over missing rows. Stop fetches
  // before syncStart or an incomplete key ring can save a cursor on its own.
  const syncState = cache
    ? await loadSyncState(userAddress, threadsNow())
    : { cursor: null };
  if (!isCurrent()) return false;
  const migration = cache?.legacy ? threadsForStorage(threadsNow()) : null;
  const migrated = migration
    ? await writeThreadCache(userAddress, migration, isCurrent)
    : true;
  if (!isCurrent()) return false;

  const storedThreads = threadsNow();
  accountSwitches++;
  cacheUnavailable = !cache || !migrated;
  lastWrite = null;
  set({
    threads: storedThreads,
    currentUserAddress: userAddress,
    syncState,
    // Unknown for this account until checked; the inbox checks before this runs
    ...(get().keyCheckedAddress === userAddress
      ? {}
      : { isKeyRegistered: null, keyCheckedAddress: null }),
    // An earlier failure of this same account stays until a load succeeds.
    ...(sameAccount
      ? {}
      : {
          lastError: null,
          failedLoads: Object.fromEntries(
            Object.entries(get().failedLoads).filter(
              ([key]) =>
                key === userAddress || key.startsWith(`${userAddress}:`)
            )
          ),
        }),
    hiddenThreads: storedHidden,
    showHiddenThreads: false, // Reset to default when switching accounts
  });

  if (cacheUnavailable) return false;
  // Migration already saved the rows unless a send changed them.
  const isSaved = migration
    ? JSON.stringify(threadsForStorage(storedThreads)) ===
      JSON.stringify(migration)
    : JSON.stringify(storedThreads) === JSON.stringify(rawStoredThreads);
  if (isSaved || (await persistThreads(userAddress, storedThreads)))
    dropSends(userAddress, true);
  return get().currentUserAddress === userAddress;
}

/**
 * Create an empty thread for a new conversation
 */
function createEmptyThread(friendAddress: string): MessageThread {
  return {
    friendAddress,
    lastMessageTimestamp: 0,
    unreadCount: 0,
    messages: [],
  };
}

/**
 * Deduplicate messages (by ID) in threads loaded from storage, for display.
 * Note: this intentionally does NOT derive the durable sync cursor — that is
 * persisted separately so a partial persisted drain can't advance it forward.
 */
function deduplicateThreads(threads: Record<string, MessageThread>) {
  const deduped: Record<string, MessageThread> = {};

  for (const [friendAddress, thread] of Object.entries(threads)) {
    if (!thread.messages.length) continue;
    // Deduplicate messages by ID
    const byId = new Map<string, Message>();
    for (const msg of thread.messages) {
      const id = chainTxId(msg.id);
      const existing = byId.get(id);
      const kept =
        existing?.status === 'confirmed' || msg.status !== 'confirmed'
          ? (existing ?? msg)
          : msg;
      // Only the copy from MIMIR has a sourceId, which the sync may start from.
      const sourceId = existing?.sourceId ?? msg.sourceId;
      byId.set(id, { ...kept, id, sourceId });
    }

    // One send can also have a copy from before it was signed, or from an
    // earlier try. Offering to send again what may have landed is the worse
    // mistake, so the copy with a transaction ID stays, or the last of them.
    const rank = (m: Message) =>
      m.status === 'confirmed' ? Infinity : m.localId ? m.timestamp : 0;
    const bySend = new Map<string, Message>();
    for (const msg of byId.values()) {
      const send = msg.localId ?? msg.id;
      const kept = bySend.get(send);
      if (!kept || rank(msg) > rank(kept)) bySend.set(send, msg);
    }

    // Sort by timestamp
    const uniqueMessages = [...bySend.values()];
    uniqueMessages.sort((a, b) => a.timestamp - b.timestamp);
    const lastMsg = uniqueMessages[uniqueMessages.length - 1];

    deduped[friendAddress] = {
      ...thread,
      messages: uniqueMessages,
      lastMessage: lastMsg,
      lastMessageTimestamp: lastMsg?.timestamp || 0,
    };
  }

  return deduped;
}

// Filtering or trimming can create a new object. Reuse it while the immutable
// source thread is unchanged, including on polls after a failed write.
const storageThreads = new WeakMap<MessageThread, Map<number, MessageThread>>();

function threadForStorage(
  source: MessageThread,
  maxMessages: number
): MessageThread {
  const byLimit =
    storageThreads.get(source) ?? new Map<number, MessageThread>();
  storageThreads.set(source, byLimit);
  const cached = byLimit.get(maxMessages);
  if (cached) return cached;
  let thread = source.messages.some(isMemoryOnlyPlaceholder)
    ? withMessages(source, source.messages.map(messageForStorage))
    : source;
  // Threads are sorted by timestamp, oldest first. A confirmed received message
  // can be read again from the chain while its key is held. A sent one opens
  // only with the receiver's keys, so this may be the only copy.
  const start = thread.messages.length - maxMessages;
  if (start > 0) {
    const messages = thread.messages.filter(
      (message, i) =>
        i >= start ||
        message.direction === 'sent' ||
        message.status !== 'confirmed'
    );
    // A late-indexed row can have an old timestamp and the highest ID.
    const maxId = maxSourceId(thread.messages, thread.trimmedMaxSourceId);
    thread = { ...thread, messages };
    if (maxId !== null && maxId > (maxSourceId(messages) ?? -Infinity))
      thread.trimmedMaxSourceId = maxId;
    else delete thread.trimmedMaxSourceId;
  }
  byLimit.set(maxMessages, thread);
  return thread;
}

// Stored threads are immutable too, so a poll measures only the changed ones.
const storedSizes = new WeakMap<MessageThread, number>();

/** UTF-8 size of a stored thread's JSON, with its key and separators. */
function storedSize(address: string, thread: MessageThread): number {
  let size = storedSizes.get(thread);
  if (size === undefined) {
    const json = JSON.stringify({ [address]: thread });
    size = new TextEncoder().encode(json).length;
    storedSizes.set(thread, size);
  }
  return size;
}

/**
 * What to save of these threads: only those that have messages. Every thread
 * keeps its newest message and all sent ones, even if that is over the size
 * limit.
 */
function threadsForStorage(
  threads: Record<string, MessageThread>
): Record<string, MessageThread> {
  let result: Record<string, MessageThread> = {};
  for (const maxMessages of PERSISTED_MESSAGES_PER_THREAD) {
    result = nonEmptyThreads(threads, (thread) =>
      threadForStorage(thread, maxMessages)
    );
    const size = Object.entries(result).reduce(
      (sum, [address, thread]) => sum + storedSize(address, thread),
      0
    );
    if (size <= MAX_PERSISTED_HISTORY_BYTES) break;
  }
  return result;
}

/**
 * Persist threads to AsyncStorage for a specific account.
 * Filters out empty threads (threads with no messages) to prevent clutter.
 * Returns whether the write succeeded — the caller uses this to avoid advancing
 * the durable cursor ahead of rows that failed to persist.
 */
async function persistThreads(
  userAddress: string,
  threads: Record<string, MessageThread>
): Promise<boolean> {
  if (cacheUnavailable || !storeHolds(userAddress)) return false;
  try {
    const threadsToSave = threadsForStorage(threads);
    if (
      lastWrite?.address === userAddress &&
      sameThreads(threadsToSave, lastWrite.threads)
    )
      return true;
    const switches = accountSwitches;
    // Storage holds neither copy for sure until this write lands, so a write
    // issued meanwhile must not be skipped against the older record.
    const sequence = ++writeSequence;
    lastWrite = null;
    const isCurrent = () =>
      switches === accountSwitches && storeHolds(userAddress);
    if (!(await writeThreadCache(userAddress, threadsToSave, isCurrent)))
      return false;
    if (sequence === writeSequence && isCurrent()) {
      lastWrite = { address: userAddress, threads: threadsToSave };
    }
    return true;
  } catch (error) {
    console.error('Failed to persist messages:', errorKind(error));
    return false;
  }
}

/**
 * Load an account's sync state.
 *
 * Without a saved one (a fresh account, or a crash between the first write of
 * rows and that of the state) it falls back to the cursor an older version
 * saved. Without that either, the held messages say nothing about where the sync
 * was: a history is saved in several rows, and a crash can leave any of them
 * out. So the sync starts over, and what is up to the GREATEST held ingestion id
 * is history, not news. Held messages without a `sourceId` (indexer-sourced or
 * pending) are ignored; if none have one, there is no cursor yet, as for a
 * fresh account. A failed read is an error: falling back then could pass
 * messages that a missing key left unread.
 */
async function loadSyncState(
  userAddress: string,
  threads: Record<string, MessageThread>
): Promise<SyncState> {
  const saved = await readSyncState(userAddress);
  if (saved) return saved;
  const held = maxSourceIdOfThreads(threads);
  return held === null ? { cursor: null } : startOver({ cursor: held });
}

/** Save an account's sync state. Returns whether it was saved. */
async function persistSyncState(
  userAddress: string,
  state: SyncState
): Promise<boolean> {
  if (cacheUnavailable || !storeHolds(userAddress)) return false;
  try {
    await AsyncStorage.setItem(
      getSyncStorageKey(userAddress),
      JSON.stringify(state)
    );
    return true;
  } catch (error) {
    console.error('Failed to persist the sync state:', redactError(error));
    return false;
  }
}

function maxSourceId(
  messages: Message[],
  trimmedMaxSourceId?: number
): number | null {
  let max = trimmedMaxSourceId ?? null;
  for (const msg of messages) {
    if (msg.sourceId != null && (max === null || msg.sourceId > max)) {
      max = msg.sourceId;
    }
  }
  return max;
}

/**
 * Greatest MIMIR ingestion ID across all threads, including trimmed history.
 * Up to there, messages are history when no sync state is saved.
 */
function maxSourceIdOfThreads(
  threads: Record<string, MessageThread>
): number | null {
  let max: number | null = null;
  for (const thread of Object.values(threads)) {
    const id = maxSourceId(thread.messages, thread.trimmedMaxSourceId);
    if (id !== null && (max === null || id > max)) max = id;
  }
  return max;
}

/** The messages that a fetch has nothing to add to. */
function confirmedIdsOf(threads: (MessageThread | undefined)[]): Set<string> {
  const messages = threads.flatMap((thread) => thread?.messages ?? []);
  return new Set(
    messages.filter((m) => m.status === 'confirmed').map((m) => m.id)
  );
}

/**
 * Persist hidden threads to AsyncStorage for a specific account
 */
async function persistHiddenThreads(
  userAddress: string,
  hiddenThreads: Set<string>
): Promise<void> {
  if (!storeHolds(userAddress)) return;
  try {
    const storageKey = getHiddenStorageKey(userAddress);
    // Convert Set to array for JSON serialization
    await AsyncStorage.setItem(storageKey, JSON.stringify([...hiddenThreads]));
  } catch (error) {
    console.error('Failed to persist hidden threads:', errorKind(error));
  }
}

/**
 * Hook to get the total unread count (reactive)
 * Uses stable selector that doesn't create new objects
 */
export function useTotalUnreadCount(): number {
  const threads = useVisibleThreads();
  return Object.values(threads).reduce(
    (sum, thread) => sum + thread.unreadCount,
    0
  );
}

/**
 * Whether the active account's history is being read from the start (reactive)
 */
export function useIsCatchingUp(): boolean {
  const catchingUp = useMessagesStore((state) => state.catchingUpAddress);
  const active = useActiveWalletAddress();
  return catchingUp !== null && catchingUp === active;
}

/**
 * Hook to get a specific thread (reactive)
 */
export function useThread(friendAddress: string): MessageThread | null {
  const threads = useVisibleThreads();
  return threads[friendAddress] || null;
}

/**
 * Hook to get sorted threads (reactive)
 * Filters out hidden threads unless showHiddenThreads is true
 */
export function useSortedThreads(): MessageThread[] {
  const threads = useVisibleThreads();
  const hiddenThreads = useMessagesStore((state) => state.hiddenThreads);
  const showHiddenThreads = useMessagesStore(
    (state) => state.showHiddenThreads
  );

  return Object.values(threads)
    .filter(
      (thread) => showHiddenThreads || !hiddenThreads.has(thread.friendAddress)
    )
    .sort((a, b) => b.lastMessageTimestamp - a.lastMessageTimestamp);
}

/**
 * Hook to get count of hidden threads (reactive)
 */
export function useHiddenThreadsCount(): number {
  const threads = useVisibleThreads();
  const hiddenThreads = useMessagesStore((state) => state.hiddenThreads);
  return Object.keys(threads).filter((addr) => hiddenThreads.has(addr)).length;
}

/**
 * Hook to check if a specific thread is hidden (reactive)
 */
export function useIsThreadHidden(friendAddress: string): boolean {
  const hiddenThreads = useMessagesStore((state) => state.hiddenThreads);
  const owner = useMessagesStore((state) => state.currentUserAddress);
  const active = useActiveWalletAddress();
  return owner !== null && owner === active && hiddenThreads.has(friendAddress);
}

/**
 * Hook to get showHiddenThreads state (reactive)
 */
export function useShowHiddenThreads(): boolean {
  return useMessagesStore((state) => state.showHiddenThreads);
}
