/**
 * WalletConnect v1 session-key store
 *
 * A v1 symmetric session key encrypts the bridge channel: anyone who reads it
 * can decrypt and forge traffic on that session, including the `algo_signTxn`
 * requests presented to the user for approval. `CLAUDE.md` is unambiguous that
 * key material belongs in `expo-secure-store`, never `AsyncStorage`, so the
 * keys live here while each session's ROUTING metadata (bridge, topic,
 * accounts, chainId, peer info) stays in AsyncStorage under
 * `WC_V1_SESSION_STORAGE_KEY`.
 *
 * One constant slot holds the keys of all connections, as a list of
 * `{topic, key}`. The topic comes from a link and SecureStore restricts key
 * names, so it is part of the value and never of the name; a constant name also
 * keeps the cleanup to one item in a store that can't be enumerated. The list
 * is an array, never an object keyed by topic. A slot written by an earlier
 * version holds one such record, not in a list, and is read as a list of one.
 *
 * Every read and write of the slot runs in one chain, because several
 * connections change the one list. A change reads the list inside the chain
 * and writes at once, so a list read earlier is never written back.
 *
 * SECURITY: every log site in this module emits a FIXED message. No key, no
 * topic, and no raw error value is ever logged — a raw error message is
 * not provably key-free, so none are passed through.
 */

import { Platform } from 'react-native';
import { secureStorage } from '@/platform';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { WC_V1_SESSION_KEY_SLOT } from './config';

/** A session key and the topic of the connection it belongs to. */
export interface V1SessionKey {
  topic: string;
  key: string;
}

/**
 * A WalletConnect v1 session key is a 32-byte AES key transported as hex.
 *
 * Worth validating rather than trusting: `hexToUint8Array` in `crypto.ts`
 * converts without checking, so a non-hex character silently becomes a 0 byte
 * and a short string silently yields a short key — both of which would "work"
 * right up until traffic failed to decrypt for reasons nothing explains. URI
 * parsing only requires the key to be truthy.
 */
export function isValidV1SessionKey(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value);
}

let chain: Promise<unknown> = Promise.resolve();

/** Run `step` once every earlier step of the slot has finished. */
function inChain<T>(step: () => Promise<T>): Promise<T> {
  const done = chain.then(step);
  chain = done.catch(() => undefined);
  return done;
}

/** Resolves, never rejects, when every step asked for so far has finished. */
export function sessionKeyWritesSettled(): Promise<void> {
  return chain.then(() => undefined);
}

function isSessionKey(entry: unknown): entry is V1SessionKey {
  if (typeof entry !== 'object' || entry === null) return false;
  const { topic, key } = entry as Partial<V1SessionKey>;
  return (
    typeof topic === 'string' && topic.length > 0 && isValidV1SessionKey(key)
  );
}

/**
 * The entries of the stored value. A bad one is skipped and the others stay; of
 * two with the same topic the first counts. A value that isn't JSON has none.
 */
function parseKeys(raw: string): V1SessionKey[] {
  let stored: unknown[] = [];
  let malformed = false;
  try {
    const parsed: unknown = JSON.parse(raw);
    stored = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    malformed = true;
  }
  const keys: V1SessionKey[] = [];
  for (const entry of stored) {
    if (!isSessionKey(entry)) malformed = true;
    else if (!keys.some(({ topic }) => topic === entry.topic))
      keys.push({ topic: entry.topic, key: entry.key });
  }
  if (malformed) {
    // Fixed message only: the value holds keys.
    console.warn('WC v1 SessionKeyStore: discarding malformed stored record');
  }
  return keys;
}

/**
 * Read the slot, inside the chain. What an unreadable slot means is decided
 * here only. On iOS the read throws: the phone may be locked, and the keys are
 * readable again later. Elsewhere the item is lost (the Android adapter throws
 * when an item it recorded no longer decrypts), so the slot is deleted and
 * reads as empty, and `lost` says that it held something.
 */
async function readSlot(): Promise<{
  keys: V1SessionKey[];
  stored: boolean;
  lost?: boolean;
}> {
  let raw: string | null;
  try {
    raw = await secureStorage.getItem(WC_V1_SESSION_KEY_SLOT);
  } catch (error) {
    if (Platform.OS === 'ios') throw error;
    console.warn('WC v1 SessionKeyStore: deleting an unreadable slot');
    await secureStorage.deleteItem(WC_V1_SESSION_KEY_SLOT).catch(() => {});
    return { keys: [], stored: false, lost: true };
  }
  return raw
    ? { keys: parseKeys(raw), stored: true }
    : { keys: [], stored: false };
}

/**
 * Write the list, or delete the slot when it is empty. The keys of a wallet
 * that is being wiped are never written back: the slot is deleted then too.
 */
async function writeSlot(keys: V1SessionKey[], epoch: number): Promise<void> {
  if (keys.length > 0 && !wipedSince(epoch)) {
    await secureStorage.setItem(WC_V1_SESSION_KEY_SLOT, JSON.stringify(keys));
    if (!wipedSince(epoch)) return;
  }
  await secureStorage.deleteItem(WC_V1_SESSION_KEY_SLOT);
}

/** The stored keys. Throws only when the slot is unreadable on iOS. */
export function readSessionKeys(): Promise<V1SessionKey[]> {
  return inChain(async () => (await readSlot()).keys);
}

/**
 * Store `key` for `topic`, and resolve to whether this call added it. Nothing
 * is written once a wipe has started since `epoch`; when one starts during the
 * write, the slot is deleted.
 *
 * `openKeys` gives the keys of the connections that are open. When the slot
 * can't be read, the new list is made of them and this key.
 */
export function putSessionKey(
  topic: string,
  key: string,
  epoch: number,
  openKeys?: () => V1SessionKey[]
): Promise<boolean> {
  return inChain(async () => {
    if (!topic || !isValidV1SessionKey(key)) {
      throw new Error('WC v1 session key: refusing to store a malformed entry');
    }
    if (wipedSince(epoch)) return false;
    let keys: V1SessionKey[];
    let lost: boolean | undefined;
    try {
      ({ keys, lost } = await readSlot());
    } catch (error) {
      if (!openKeys) throw error;
      keys = [];
      lost = true;
    }
    if (lost && openKeys) {
      console.warn('WC v1 SessionKeyStore: replacing an unreadable slot');
      keys = openKeys().filter((entry) => entry.topic !== topic);
    }
    if (wipedSince(epoch)) return false;
    if (keys.some((entry) => entry.topic === topic && entry.key === key)) {
      return false;
    }
    await writeSlot(
      [...keys.filter((entry) => entry.topic !== topic), { topic, key }],
      epoch
    );
    return !wipedSince(epoch);
  });
}

/**
 * Keep the entries `keep` names and write only when that changes something. A
 * slot that holds no usable entry is deleted. Throws, and writes nothing, when
 * the slot is unreadable on iOS.
 */
async function filterSlot(keep: (topic: string) => boolean): Promise<void> {
  const epoch = wipeEpoch();
  const { keys, stored } = await readSlot();
  const kept = keys.filter(({ topic }) => keep(topic));
  if (kept.length === keys.length && !(stored && keys.length === 0)) return;
  await writeSlot(kept, epoch);
}

/** Remove the key of `topic`; the others stay. */
export function removeSessionKey(topic: string): Promise<void> {
  return inChain(() => filterSlot((stored) => stored !== topic));
}

/**
 * Remove every key whose topic is not in `topics`. It is asked inside the
 * chain, so it sees each key stored before this step.
 */
export function keepSessionKeys(
  topics: () => Promise<Iterable<string>>
): Promise<void> {
  return inChain(async () => {
    const wanted = new Set(await topics());
    await filterSlot((topic) => wanted.has(topic));
  });
}

/** Delete the slot with every key in it. */
export function deleteSessionKeySlot(): Promise<void> {
  return inChain(() => secureStorage.deleteItem(WC_V1_SESSION_KEY_SLOT));
}
