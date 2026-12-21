import AsyncStorage from '@react-native-async-storage/async-storage';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import { crypto, secureStorage } from '@/platform';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { errorKind } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';
import {
  getHiddenStorageKey,
  getStorageKey,
  THREAD_KEY_MARKER_PREFIX,
  threadKeyName,
  threadStorageKeys,
} from './threadCacheKeys';
import type { MessageThread } from './types';

type Threads = Record<string, MessageThread>;
const VERSION = 'vmc1:';
const knownMarkers = new Set<string>();
class ThreadCacheTimeout extends Error {}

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
  // Bound the caller's entire wait. The next job and the wipe must still
  // wait for the native operation, since a late key write can still land.
  return withTimeout(
    run,
    WRITE_TIMEOUT_MS,
    () => new ThreadCacheTimeout('Thread cache timed out')
  );
}

registerWipeReset('threadCache', () => {
  knownMarkers.clear();
  return Promise.allSettled([...pending.values()]);
});

function open(blob: string, encodedKey: string): Threads | null {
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

/** Null means the cache is unavailable. Only a loaded cache may be overwritten. */
export function readThreadCache(
  address: string
): Promise<{ threads: Threads; legacy?: boolean } | null> {
  const epoch = wipeEpoch();
  return serialize(address, async () => {
    const blob = await AsyncStorage.getItem(getStorageKey(address));
    if (blob === null) return { threads: {} };
    if (blob.startsWith('{')) {
      try {
        return { threads: JSON.parse(blob), legacy: true };
      } catch {
        // Never discard a legacy copy on a failed migration.
        return null;
      }
    }
    if (blob.startsWith(VERSION)) {
      let key: string | null;
      try {
        key = await secureStorage.getItem(threadKeyName(address));
      } catch (error) {
        console.warn('Thread cache key unavailable', errorKind(error));
        return null;
      }
      const threads = key === null ? null : open(blob, key);
      if (threads) return { threads };
    }

    // Unrecoverable rows and their high-water marks must disappear together.
    if (wipedSince(epoch)) return null;
    await AsyncStorage.multiRemove(threadStorageKeys(address));
    return { threads: {} };
  }).catch((error) => {
    if (error instanceof ThreadCacheTimeout) return null;
    throw error;
  });
}

export function writeThreadCache(
  address: string,
  threads: Threads,
  isCurrent: () => boolean = () => true
): Promise<boolean> {
  const epoch = wipeEpoch();
  const canWrite = () => !wipedSince(epoch) && isCurrent();
  return serialize(address, async () => {
    if (!canWrite()) return false;
    const encoded = await secureStorage.getItem(threadKeyName(address));
    const key =
      encoded === null
        ? await crypto.getRandomBytes(nacl.secretbox.keyLength)
        : decodeBase64(encoded);
    // An iOS key can survive a reinstall without its marker. Record the name
    // before creating a key or saving history so a wipe can always find it.
    const marker = THREAD_KEY_MARKER_PREFIX + address;
    if (
      encoded === null ||
      (!knownMarkers.has(address) &&
        (await AsyncStorage.getItem(marker)) === null)
    ) {
      if (!canWrite()) return false;
      await AsyncStorage.setItem(marker, '1');
    }
    if (!canWrite()) return false;
    knownMarkers.add(address);
    if (encoded === null) {
      await secureStorage.setItem(threadKeyName(address), encodeBase64(key));
    }
    const nonce = await crypto.getRandomBytes(nacl.secretbox.nonceLength);
    if (!canWrite()) return false;
    const sealed = nacl.secretbox(
      new TextEncoder().encode(JSON.stringify(threads)),
      nonce,
      key
    );
    const bytes = new Uint8Array(nonce.length + sealed.length);
    bytes.set(nonce);
    bytes.set(sealed, nonce.length);
    await AsyncStorage.setItem(
      getStorageKey(address),
      VERSION + encodeBase64(bytes)
    );
    return true;
  }).catch((error) => {
    console.warn('Failed to save thread cache', errorKind(error));
    return false;
  });
}

// A loaded store must drop its copy before the address can be added again.
let forgetLoaded: ((address: string) => void) | undefined;

export function onThreadCacheForgotten(reset: (address: string) => void) {
  forgetLoaded = reset;
}

/** Keep the name for a later wipe if the secure deletion fails. */
export function forgetThreadCache(address: string): Promise<void> {
  forgetLoaded?.(address);
  return serialize(address, async () => {
    const results = await Promise.allSettled([
      AsyncStorage.multiRemove([
        ...threadStorageKeys(address),
        getHiddenStorageKey(address),
      ]),
      secureStorage.deleteItem(threadKeyName(address)).then(async () => {
        knownMarkers.delete(address);
        await AsyncStorage.removeItem(THREAD_KEY_MARKER_PREFIX + address);
      }),
    ]);
    if (results.some((result) => result.status === 'rejected'))
      throw new Error('Thread cache removal incomplete');
  });
}
