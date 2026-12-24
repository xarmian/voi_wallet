import AsyncStorage from '@react-native-async-storage/async-storage';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import { crypto, secureStorage } from '@/platform';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { errorKind } from '@/utils/logRedaction';
import { isUnrecoverableReadError } from '@/utils/unrecoverableRead';
import { chainTxId } from './chainTxId';
import { isMemoryOnlyPlaceholder, isSameSend } from './placeholders';
import { parseSyncState, startOver, type SyncState } from './syncState';
import {
  getCommittedIdStorageKey,
  getHiddenStorageKey,
  getStorageKey,
  getSyncStorageKey,
  THREAD_KEY_MARKER_PREFIX,
  threadKeyName,
  threadRowsPrefix,
  threadStorageKeys,
} from './threadCacheKeys';
import { turnTaker } from './turnTaker';
import type { Message, MessageThread } from './types';

type Threads = Record<string, MessageThread>;
const VERSION = 'vmc1:';
const knownMarkers = new Set<string>();
class ThreadCacheTimeout extends Error {}

/** How much JSON a row takes before the next message starts a new one. */
const ROW_SIZE = 32_000;
/**
 * Every value is padded to at least this much JSON, which seals to more than
 * 1,024 characters. iOS keeps such a value in a file of its own, and a shorter
 * one in the list of all keys. A value that never gets short never moves from
 * one place to the other, so its safety doesn't depend on that move.
 */
const MIN_PLAINTEXT = 800;

interface Row {
  messages: Message[];
  /** False when storage may hold something else. */
  saved: boolean;
}

/** What was loaded of an account's history, and what was written since. */
interface History {
  /** Only rows that opened, in ascending order. */
  rows: Map<number, Row>;
  /** Above every number in storage, also of rows that did not open. */
  next: number;
  /** The JSON of the chats row, or null when it has to be written. */
  chats: string | null;
  /**
   * The messages of the old single row that can't be fetched again. Null when
   * there is no old row, or it couldn't be read: that one is never removed.
   */
  oldRow: Message[] | null;
}

// Only a loaded history may be written: its rows go over what storage holds.
const histories = new Map<string, History>();

// Keep first-key creation and history writes in issue order, including writes
// from synchronous store actions. Separate accounts can load independently.
const pending = new Map<string, Promise<unknown>>();
function serialize<T>(address: string, job: () => Promise<T>): Promise<T> {
  const previous = pending.get(address) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(job)
    .finally(() => {
      if (pending.get(address) === run) pending.delete(address);
    });
  pending.set(address, run);
  // The next job and the wipe must still wait for the native operation, since a
  // late key write can still land.
  return untilStuck(address, run);
}

// A long history on a slow phone takes longer than the limit, so the limit is on
// standing still. A row done for an address also counts for the jobs queued
// behind it.
const waiting = new Set<{ address: string; restart: () => void }>();
function progressed(address: string) {
  for (const caller of waiting)
    if (caller.address === address) caller.restart();
}

function untilStuck<T>(address: string, run: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const caller = {
      address,
      restart: () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          waiting.delete(caller);
          reject(new ThreadCacheTimeout('Thread cache timed out'));
        }, WRITE_TIMEOUT_MS);
      },
    };
    waiting.add(caller);
    caller.restart();
    run.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      waiting.delete(caller);
    });
  });
}

registerWipeReset('threadCache', () => {
  knownMarkers.clear();
  histories.clear();
  return Promise.allSettled([...pending.values()]);
});

function open(blob: string, encodedKey: string): unknown {
  try {
    const bytes = decodeBase64(blob.slice(VERSION.length));
    const nonce = bytes.subarray(0, nacl.secretbox.nonceLength);
    const plaintext = nacl.secretbox.open(
      bytes.subarray(nonce.length),
      nonce,
      decodeBase64(encodedKey)
    );
    return plaintext ? JSON.parse(new TextDecoder().decode(plaintext)) : null;
  } catch {
    return null;
  }
}

async function seal(json: string, key: Uint8Array): Promise<string> {
  const nonce = await crypto.getRandomBytes(nacl.secretbox.nonceLength);
  const sealed = nacl.secretbox(
    // JSON.parse ignores the spaces.
    new TextEncoder().encode(json.padEnd(MIN_PLAINTEXT)),
    nonce,
    key
  );
  const bytes = new Uint8Array(nonce.length + sealed.length);
  bytes.set(nonce);
  bytes.set(sealed, nonce.length);
  return VERSION + encodeBase64(bytes);
}

async function rowNames(address: string): Promise<string[]> {
  const prefix = threadRowsPrefix(address);
  return (await AsyncStorage.getAllKeys()).filter((name) =>
    name.startsWith(prefix)
  );
}

/** The threads of an old row, or null when it can't be understood. */
function parseOldRow(blob: string, key: string | null): Threads | null {
  let threads: unknown = null;
  if (blob.startsWith(VERSION)) threads = key === null ? null : open(blob, key);
  else if (blob.startsWith('{')) {
    try {
      threads = JSON.parse(blob);
    } catch {
      // Not JSON.
    }
  }
  return threads !== null &&
    typeof threads === 'object' &&
    Object.values(threads).every((thread) => Array.isArray(thread?.messages))
    ? (threads as Threads)
    : null;
}

/**
 * The saved sync state, or the cursor that an older version saved. Null when
 * there is neither.
 */
export async function readSyncState(
  address: string
): Promise<SyncState | null> {
  const saved = await AsyncStorage.getItem(getSyncStorageKey(address));
  if (saved) return parseSyncState(saved);
  const cursor = await AsyncStorage.getItem(getCommittedIdStorageKey(address));
  return cursor ? parseSyncState(`{"cursor":${cursor}}`) : null;
}

/** A chat without its messages. */
type Chat = Pick<
  MessageThread,
  'unreadCount' | 'friendEnvoiName' | 'trimmedMaxSourceId'
>;

/**
 * Null means the cache is unavailable. Only a loaded cache may be overwritten.
 * `legacy` means that the old single row was read too, and is there until the
 * next write has replaced it.
 */
export function readThreadCache(
  address: string
): Promise<{ threads: Threads; legacy?: boolean } | null> {
  const epoch = wipeEpoch();
  return serialize(address, async () => {
    histories.delete(address);
    const prefix = threadRowsPrefix(address);
    let names = await rowNames(address);
    let old: string | null = null;
    let isOldUnreadable = false;
    try {
      old = await AsyncStorage.getItem(getStorageKey(address));
    } catch (error) {
      // No later read can return a row that is too big, so chat goes on without
      // it. Any other failure may pass, and must not be taken for that.
      if (!isUnrecoverableReadError(error)) throw error;
      isOldUnreadable = true;
    }
    progressed(address);

    let key: string | null = null;
    const isOldSealed = old?.startsWith(VERSION) ?? false;
    if (names.length || isOldSealed) {
      try {
        key = await secureStorage.getItem(threadKeyName(address));
      } catch (error) {
        console.warn('Thread cache key unavailable', errorKind(error));
        return null;
      }
      if (key === null) {
        // Nothing sealed can be opened again. Unrecoverable rows and their
        // high-water marks must disappear together.
        if (wipedSince(epoch)) return null;
        const oldKey = getStorageKey(address);
        await AsyncStorage.multiRemove([
          ...names,
          ...threadStorageKeys(address).filter(
            (name) => isOldSealed || name !== oldKey
          ),
        ]);
        names = [];
        if (isOldSealed) old = null;
      }
    }
    const oldThreads = old === null ? null : parseOldRow(old, key);
    if (old !== null && !oldThreads) isOldUnreadable = true;

    const rows = new Map<number, Row>();
    const damaged: [number, string][] = [];
    let chats: Record<string, Chat> = {};
    let savedChats: string | null = null;
    let next = 0;
    const numbers: number[] = [];
    for (const name of names) {
      const [, aside, digits] =
        /^(x?)(\d+)$/.exec(name.slice(prefix.length)) ?? [];
      if (!digits) continue;
      next = Math.max(next, Number(digits) + 1);
      if (!aside) numbers.push(Number(digits));
    }
    numbers.sort((a, b) => a - b);

    // Each on its own: Android can't read more than about 2 MB at once.
    const wanted = ['chats', ...numbers].filter((part) =>
      names.includes(prefix + part)
    );
    const reads = await Promise.allSettled(
      wanted.map((part) =>
        AsyncStorage.getItem(prefix + part).finally(() => progressed(address))
      )
    );
    // Nothing was changed yet, and the next load may read them all. Going on
    // without one would hide its messages, or lose the unread counts.
    const blobs = reads.map((read) => {
      if (read.status === 'rejected') throw read.reason;
      return read.value;
    });
    const takeTurn = turnTaker();
    for (const [i, part] of wanted.entries()) {
      await takeTurn();
      if (wipedSince(epoch)) return null;
      const blob = blobs[i];
      if (blob === null || key === null) continue;
      const value = open(blob, key);
      progressed(address);
      if (typeof part === 'string') {
        if (value === null) continue;
        chats = value as Record<string, Chat>;
        savedChats = JSON.stringify(value);
      } else if (Array.isArray(value)) {
        rows.set(part, { messages: value, saved: true });
      } else damaged.push([part, blob]);
    }

    if (damaged.length || (isOldUnreadable && !names.length)) {
      // What was received in a lost row is still on the chain, below the cursor.
      // Go back first: once the row is out of the way, nothing asks for that.
      const sync = (await readSyncState(address)) ?? { cursor: null };
      if (wipedSince(epoch)) return null;
      await AsyncStorage.setItem(
        getSyncStorageKey(address),
        JSON.stringify(startOver(sync))
      );
    }
    for (const [n, blob] of damaged) {
      if (wipedSince(epoch)) return null;
      await AsyncStorage.setItem(`${prefix}x${n}`, blob);
      if (wipedSince(epoch)) return null;
      await AsyncStorage.removeItem(prefix + n);
      progressed(address);
    }

    const threads: Threads = {};
    const threadOf = (friendAddress: string, chat?: Chat) =>
      (threads[friendAddress] ??= {
        friendAddress,
        lastMessageTimestamp: 0,
        unreadCount: 0,
        ...chat,
        messages: [],
      });
    for (const [friend, chat] of Object.entries(chats)) threadOf(friend, chat);
    for (const { messages } of rows.values())
      for (const message of messages)
        threadOf(message.threadId).messages.push(message);
    for (const [friend, thread] of Object.entries(oldThreads ?? {})) {
      const { unreadCount, friendEnvoiName, trimmedMaxSourceId } = thread;
      const merged = threadOf(friend);
      for (const message of thread.messages) merged.messages.push(message);
      merged.unreadCount = unreadCount ?? merged.unreadCount;
      merged.friendEnvoiName = friendEnvoiName ?? merged.friendEnvoiName;
      merged.trimmedMaxSourceId =
        trimmedMaxSourceId ?? merged.trimmedMaxSourceId;
    }
    for (const [friend, thread] of Object.entries(threads)) {
      const { messages } = thread;
      if (!messages.length) {
        delete threads[friend];
        continue;
      }
      messages.sort((a, b) => a.timestamp - b.timestamp);
      thread.lastMessage = messages[messages.length - 1];
      thread.lastMessageTimestamp = thread.lastMessage.timestamp;
    }

    if (wipedSince(epoch)) return null;
    const oldRow =
      oldThreads &&
      Object.values(oldThreads)
        .flatMap(({ messages }) => messages)
        .filter(
          (m) =>
            (m.direction === 'sent' || m.status !== 'confirmed') &&
            !isMemoryOnlyPlaceholder(m)
        );
    histories.set(address, { rows, next, chats: savedChats, oldRow });
    return { threads, legacy: oldRow !== null };
  }).catch((error) => {
    if (error instanceof ThreadCacheTimeout) return null;
    throw error;
  });
}

const sameMessage = (a: Message, b: Message) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/** Rows group messages by their threadId, so it has to name the chat. */
const inChat = (friend: string, message: Message): Message =>
  message.threadId === friend ? message : { ...message, threadId: friend };

/**
 * Put `threads` in the rows. A message stays in its row for life, and a new one
 * goes in the last row, so that one new message writes one row.
 */
function arrange(history: History, threads: Threads) {
  const left = new Map<string, Message>();
  for (const [friend, { messages }] of Object.entries(threads))
    for (const message of messages)
      left.set(`${friend}/${message.id}`, inChat(friend, message));

  for (const row of history.rows.values()) {
    const messages: Message[] = [];
    let isSame = true;
    for (const message of row.messages) {
      const id = `${message.threadId}/${message.id}`;
      const now = left.get(id);
      // Gone, or an earlier row has it.
      if (!now) continue;
      left.delete(id);
      messages.push(now);
      isSame &&= sameMessage(now, message);
    }
    if (!isSame || messages.length !== row.messages.length) row.saved = false;
    row.messages = messages;
  }
  if (left.size) append(history, left.values());
}

/** Put new messages in the last row, and in new ones once that is full. */
function append(history: History, added: Iterable<Message>) {
  let last = [...history.rows.values()].at(-1);
  let size = last ? JSON.stringify(last.messages).length : 0;
  for (const message of added) {
    const length = JSON.stringify(message).length + 1;
    if (!last || (last.messages.length && size + length > ROW_SIZE)) {
      last = { messages: [], saved: false };
      history.rows.set(history.next++, last);
      size = 0;
    }
    last.messages.push(message);
    last.saved = false;
    size += length;
  }
}

/**
 * Remove the old single row, once the new rows are read back and hold `threads`
 * and everything of the old row that can't be fetched again. `threads` alone
 * can't show the second: it went through the store, which leaves some messages
 * out, such as a failed send that is being tried again.
 */
async function removeOldRow(
  address: string,
  history: History,
  threads: Threads,
  encodedKey: string,
  canWrite: () => boolean
): Promise<boolean> {
  const held = new Set<string>();
  const contents = new Set<string>();
  const contentOf = (m: Message) =>
    JSON.stringify([chainTxId(m.id), m.content]);
  const takeTurn = turnTaker();
  for (const n of history.rows.keys()) {
    const blob = await AsyncStorage.getItem(threadRowsPrefix(address) + n);
    const messages = blob === null ? null : open(blob, encodedKey);
    if (!Array.isArray(messages)) throw new Error('A row did not read back');
    for (const message of messages as Message[]) {
      held.add(JSON.stringify(message));
      contents.add(contentOf(message));
      // The old row can have it from before it was sent again.
      if (message.localId)
        contents.add(contentOf({ ...message, id: message.localId }));
    }
    progressed(address);
    await takeTurn();
  }
  const isHeld = Object.entries(threads).every(([friend, { messages }]) =>
    messages.every((m) => held.has(JSON.stringify(inChat(friend, m))))
  );
  if (!isHeld || !history.oldRow?.every((m) => contents.has(contentOf(m))))
    throw new Error('The rows do not hold the old history');
  if (!canWrite()) return false;
  await AsyncStorage.removeItem(getStorageKey(address));
  history.oldRow = null;
  return true;
}

/**
 * The key to seal an account's rows with, which is created if there is none.
 * Null when `canWrite` stopped that.
 */
async function keyForWrite(
  address: string,
  history: History,
  canWrite: () => boolean
): Promise<{ key: Uint8Array; isNew: boolean } | null> {
  const encoded = await secureStorage.getItem(threadKeyName(address));
  const isNew = encoded === null;
  const key = isNew
    ? await crypto.getRandomBytes(nacl.secretbox.keyLength)
    : decodeBase64(encoded);
  if (isNew) {
    // No row in storage opens with the new key.
    for (const row of history.rows.values()) row.saved = false;
    history.chats = null;
  }
  // An iOS key can survive a reinstall without its marker. Record the name
  // before creating a key or saving history so a wipe can always find it.
  const marker = THREAD_KEY_MARKER_PREFIX + address;
  if (
    isNew ||
    (!knownMarkers.has(address) &&
      (await AsyncStorage.getItem(marker)) === null)
  ) {
    if (!canWrite()) return null;
    await AsyncStorage.setItem(marker, '1');
  }
  if (!canWrite()) return null;
  knownMarkers.add(address);
  if (isNew) {
    await secureStorage.setItem(threadKeyName(address), encodeBase64(key));
  }
  return { key, isNew };
}

/** Save row `n`, or remove it when it is empty. False if `canWrite` said no. */
async function writeRow(
  address: string,
  { rows }: History,
  n: number,
  key: Uint8Array,
  canWrite: () => boolean
): Promise<boolean> {
  const row = rows.get(n)!;
  const name = threadRowsPrefix(address) + n;
  const blob = row.messages.length
    ? await seal(JSON.stringify(row.messages), key)
    : null;
  if (!canWrite()) return false;
  if (blob === null) {
    await AsyncStorage.removeItem(name);
    rows.delete(n);
  } else {
    await AsyncStorage.setItem(name, blob);
    row.saved = true;
  }
  progressed(address);
  return true;
}

/**
 * Resolves true only when all of `threads` is in storage. `isCurrent` decides
 * whether the save begins. Once it has, only a wipe stops it: stopped halfway,
 * the messages would be held without their unread counts. That is safe, since a
 * removal and a new load of this address wait until it is done.
 */
export function writeThreadCache(
  address: string,
  threads: Threads,
  isCurrent: () => boolean = () => true
): Promise<boolean> {
  const epoch = wipeEpoch();
  let hasBegun = false;
  const canWrite = () => !wipedSince(epoch) && (hasBegun || isCurrent());
  return serialize(address, async () => {
    // Never load it here. Storage may hold messages that `threads` lacks, and
    // this would remove them.
    const history = histories.get(address);
    if (!history || !canWrite()) return false;
    arrange(history, threads);
    const chats = JSON.stringify(
      Object.fromEntries(
        Object.entries(threads).map(
          ([friend, { unreadCount, friendEnvoiName, trimmedMaxSourceId }]): [
            string,
            Chat,
          ] => [friend, { unreadCount, friendEnvoiName, trimmedMaxSourceId }]
        )
      )
    );
    if (
      !history.oldRow &&
      history.chats === chats &&
      [...history.rows.values()].every(({ saved }) => saved)
    )
      return true;

    const sealing = await keyForWrite(address, history, canWrite);
    if (!sealing) return false;
    const { key } = sealing;
    const beginWrite = () => canWrite() && (hasBegun = true);

    // The highest row first. A message whose id changed is new to the rows, so
    // it goes in the last one, and leaves the lower one that had it. In this
    // order it is saved in its new place before it goes from the old one.
    for (const [n, row] of [...history.rows].reverse())
      if (!row.saved && !(await writeRow(address, history, n, key, beginWrite)))
        return false;
    if (history.chats !== chats) {
      const blob = await seal(chats, key);
      if (!beginWrite()) return false;
      history.chats = null;
      await AsyncStorage.setItem(threadRowsPrefix(address) + 'chats', blob);
      history.chats = chats;
      progressed(address);
    }
    return history.oldRow
      ? removeOldRow(address, history, threads, encodeBase64(key), canWrite)
      : true;
  }).catch((error) => {
    console.warn('Failed to save thread cache', errorKind(error));
    return false;
  });
}

/**
 * Save one sent message, whichever account is loaded. It takes the place of
 * the first copy of the same send, so that one write swaps the two. Resolves
 * true only when the row that holds it is in storage. A history that was not
 * read, or was removed, is not written. Never rejects.
 */
export function saveMessage(
  address: string,
  message: Message
): Promise<boolean> {
  const epoch = wipeEpoch();
  const canWrite = () => !wipedSince(epoch);
  return serialize(address, async () => {
    const history = histories.get(address);
    if (!history || !canWrite()) return false;
    const { rows } = history;
    const isCopy = (m: Message) => isSameSend(m, message);
    const held = [...rows].filter(([, row]) => row.messages.some(isCopy));
    if (!held.length) append(history, [message]);
    const [holder, row] = held[0] ?? [...rows].at(-1)!;
    const others = held.slice(1);
    const wasSaved = row.saved;

    // What the chain has confirmed stays so, whatever the send says about it.
    const confirmed = held
      .flatMap(([, { messages }]) => messages)
      .find((m) => isCopy(m) && m.status === 'confirmed');
    const now =
      message.status === 'confirmed' ? message : (confirmed ?? message);
    const at = row.messages.findIndex(isCopy);
    const messages = row.messages.filter((m, i) => i === at || !isCopy(m));
    if (
      messages.length !== row.messages.length ||
      !sameMessage(messages[at], now)
    ) {
      messages[at] = now;
      row.messages = messages;
      row.saved = false;
    }
    if (row.saved && !others.length) return canWrite();

    const sealing = await keyForWrite(address, history, canWrite);
    if (!sealing) return false;
    const { key, isNew } = sealing;
    // A save that stopped halfway can have moved a message from this row to a
    // higher one, and storage then has it only here. So those go first.
    for (const [n, { saved }] of [...rows].reverse())
      if (
        !saved &&
        (isNew || n === holder || (!wasSaved && n > holder)) &&
        !(await writeRow(address, history, n, key, canWrite))
      )
        return false;

    // Not before the copy above is saved. If this fails, a load finds both and
    // shows the right one. A row that waits for a whole save loses its copy then.
    try {
      for (const [n, other] of others) {
        if (!other.saved) continue;
        other.messages = other.messages.filter((m) => !isCopy(m));
        other.saved = false;
        await writeRow(address, history, n, key, canWrite);
      }
    } catch (error) {
      console.warn('Failed to remove an older copy', errorKind(error));
    }
    return canWrite();
  }).catch((error) => {
    console.warn('Failed to save a sent message', errorKind(error));
    return false;
  });
}

// A loaded store must drop its copy before the address can be added again.
let forgetLoaded: ((address: string) => void) | undefined;

export function onThreadCacheForgotten(reset: (address: string) => void) {
  forgetLoaded = reset;
}

// In one operation: a cursor left without its rows would skip them.
async function removeHistory(address: string) {
  // If this fails, rows may be left that a later write must not go over.
  histories.delete(address);
  await AsyncStorage.multiRemove([
    ...(await rowNames(address)),
    ...threadStorageKeys(address),
    getHiddenStorageKey(address),
  ]);
}

/** Remove an account's history. It can be saved again without a new read. */
export function clearThreadCache(address: string): Promise<void> {
  const epoch = wipeEpoch();
  return serialize(address, async () => {
    await removeHistory(address);
    if (wipedSince(epoch)) return;
    histories.set(address, {
      rows: new Map(),
      next: 0,
      chats: null,
      oldRow: null,
    });
  });
}

/** Keep the name for a later wipe if the secure deletion fails. */
export function forgetThreadCache(address: string): Promise<void> {
  forgetLoaded?.(address);
  return serialize(address, async () => {
    const results = await Promise.allSettled([
      removeHistory(address),
      secureStorage.deleteItem(threadKeyName(address)).then(async () => {
        knownMarkers.delete(address);
        await AsyncStorage.removeItem(THREAD_KEY_MARKER_PREFIX + address);
      }),
    ]);
    if (results.some((result) => result.status === 'rejected'))
      throw new Error('Thread cache removal incomplete');
  });
}
