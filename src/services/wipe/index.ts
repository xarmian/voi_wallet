import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { Platform } from 'react-native';
import { cache as imageColorsCache } from 'react-native-image-colors';
import { clearHttpCache, clearWebData } from '../../../modules/voi-wipe-caches';
import { storage } from '@/platform';
import {
  THREADS_PREFIX,
  THREAD_KEY_MARKER_PREFIX,
  threadKeyName,
} from '@/services/messaging/threadCacheKeys';
import {
  BACKUP_FILE_EXTENSION,
  backupDirectory,
  pickerCacheDirectory,
  temporaryDirectory,
} from '@/services/backup/files';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { DEFAULT_NETWORK_ID } from '@/services/network/config';
import { notificationService } from '@/services/notifications';
import { MultiAccountWalletService } from '@/services/wallet';
import { WipeCachesIncompleteError, WipeIncompleteError } from '@/types/wallet';
import { withTimeout } from '@/utils/withTimeout';
import {
  PRESENCE_SENTINEL_PREFIX,
  SECURE_KEEP,
  SECURE_LEFTOVER_KEYS,
  redactKeyName,
} from './allowList';
import {
  LEGACY_WALLET_BLOB_NAME,
  LEGACY_WALLET_SECURE_KEY,
  SECURE_LEFTOVERS_RECORD_KEY,
  WALLET_BLOB_NAME,
  WEB_DATA_CACHE_NAME,
} from './constants';
import {
  WipeResetRun,
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from './gate';
import { STORAGE_KEYS_NAME, listStorageKeys, sweepStorage } from './sweep';

export {
  LEGACY_WALLET_BLOB_NAME,
  LEGACY_WALLET_SECURE_KEY,
  WALLET_BLOB_NAME,
} from './constants';
export { STORAGE_KEYS_NAME } from './sweep';

/** Bound on each wallet-blob step, so a stalled store cannot hang a wipe. */
export const BLOB_STEP_TIMEOUT_MS = 15000;

const stepTimedOut = () => new Error('wipe step timed out');

let inFlight: Promise<void> | null = null;

/** True while a wipe is running (started by anyone, including an abandoned one). */
export function isWipeInFlight(): boolean {
  return inFlight !== null;
}

/**
 * Wait for the local cleanups resets started, each bounded. Never rejects:
 * returns the names of the ones that failed or did not finish.
 */
async function settleResets(run: WipeResetRun): Promise<string[]> {
  const outcomes = await Promise.allSettled(
    run.pending.map(({ done }) =>
      withTimeout(Promise.resolve(done), WRITE_TIMEOUT_MS, stepTimedOut)
    )
  );
  return [
    ...run.failed,
    ...run.pending
      .filter((_, i) => outcomes[i].status === 'rejected')
      .map(({ name }) => name),
  ].map((name) => `memory:${name}`);
}

// Thread blobs and their key markers identify secure items even on iOS,
// where the adapter writes no presence sentinel. Ignore nested message data.
function markedName(key: string): string | undefined {
  if (key.startsWith(PRESENCE_SENTINEL_PREFIX)) {
    const name = key.slice(PRESENCE_SENTINEL_PREFIX.length);
    return SECURE_KEEP.includes(name) ? undefined : name;
  }
  if (!key.startsWith(THREADS_PREFIX)) return undefined;
  const prefix = key.startsWith(THREAD_KEY_MARKER_PREFIX)
    ? THREAD_KEY_MARKER_PREFIX
    : THREADS_PREFIX;
  const address = key.slice(prefix.length);
  return /^[A-Za-z0-9_-]+$/.test(address) ? threadKeyName(address) : undefined;
}

/**
 * Delete secure items by name. Returns the ones that could not be confirmed
 * deleted.
 */
async function deleteSecureItems(names: Set<string>): Promise<string[]> {
  const list = [...names];
  const outcomes = await Promise.allSettled(
    list.map((name) => AccountSecureStorage.deleteSecureKeyVerified(name))
  );
  return list.filter((_, i) => outcomes[i].status === 'rejected');
}

/**
 * Secure items whose delete could not be confirmed in this process (names
 * only). Each run deletes them again; a name goes once its delete is
 * confirmed. This covers a retry in the same process when the leftover record
 * could not be read or written.
 */
const unconfirmedSecureNames = new Set<string>();

type LeftoverRecord =
  | { state: 'read'; names: string[] }
  | { state: 'corrupt' }
  | { state: 'unreadable' };

/** The secure items an earlier wipe could not delete (names only), bounded. */
async function readLeftoverRecord(): Promise<LeftoverRecord> {
  let raw: string | null;
  try {
    raw = await withTimeout(
      storage.getItem(SECURE_LEFTOVERS_RECORD_KEY),
      WRITE_TIMEOUT_MS,
      stepTimedOut
    );
  } catch {
    return { state: 'unreadable' };
  }
  if (raw === null) return { state: 'read', names: [] };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((n) => typeof n === 'string'))
      return { state: 'read', names: parsed };
  } catch {
    // Falls through to corrupt.
  }
  return { state: 'corrupt' };
}

/**
 * Delete the secure items clearAll does not know: the named leftovers, any
 * item a leftover presence marker in `keys` points at, any item an earlier
 * wipe recorded as not deleted, and any item this process could not confirm
 * deleted before. The markers of failed deletes may be gone (the mobile
 * adapter removes them either way), so the failed names are kept twice: in
 * the leftover record, which covers a restart when it could be written, and
 * in memory, which covers a retry in the same process. A failed delete whose
 * record was unreadable or not written, followed by a restart before a retry,
 * is not covered.
 * Returns the names still unresolved and the names confirmed deleted.
 */
async function deleteSecureLeftovers(
  keys: string[]
): Promise<{ unresolved: string[]; deleted: Set<string> }> {
  const record = await readLeftoverRecord();
  const names = new Set([
    ...Object.keys(SECURE_LEFTOVER_KEYS),
    ...keys
      .map(markedName)
      .filter((name): name is string => name !== undefined),
    ...(record.state === 'read' ? record.names : []),
    ...unconfirmedSecureNames,
  ]);
  const failed = await deleteSecureItems(names);
  const deleted = new Set([...names].filter((name) => !failed.includes(name)));
  failed.forEach((name) => unconfirmedSecureNames.add(name));
  deleted.forEach((name) => unconfirmedSecureNames.delete(name));
  const unresolved = [...failed];
  // An unreadable record is left as it is: rewriting it would lose its names.
  if (record.state === 'unreadable') {
    unresolved.push(SECURE_LEFTOVERS_RECORD_KEY);
  } else if (
    failed.length > 0 ||
    record.state === 'corrupt' ||
    record.names.length > 0
  ) {
    if (record.state === 'corrupt')
      unresolved.push(SECURE_LEFTOVERS_RECORD_KEY);
    try {
      await withTimeout(
        storage.setItem(SECURE_LEFTOVERS_RECORD_KEY, JSON.stringify(failed)),
        WRITE_TIMEOUT_MS,
        stepTimedOut
      );
    } catch {
      unresolved.push(SECURE_LEFTOVERS_RECORD_KEY);
    }
  }
  return { unresolved, deleted };
}

/** Remove the leftover record once the wipe is complete, bounded. */
async function clearLeftoverRecord(): Promise<void> {
  try {
    await withTimeout(
      storage.removeItem(SECURE_LEFTOVERS_RECORD_KEY),
      WRITE_TIMEOUT_MS,
      stepTimedOut
    );
  } catch {
    throw new WipeIncompleteError([SECURE_LEFTOVERS_RECORD_KEY]);
  }
}

/**
 * The directories the wipe deletes, each with the name it is reported under
 * when the delete cannot be confirmed. Names only: never a path or file name.
 */
const BACKUP_DIRECTORIES: { name: string; directory: () => Directory }[] = [
  // Backups BackupService wrote and the user did not discard.
  { name: 'file:backups', directory: backupDirectory },
  // Copies of backup files picked for a restore.
  { name: 'file:picker-cache', directory: pickerCacheDirectory },
];
const STRAY_BACKUPS_NAME = 'file:cache-backups';
const PICKER_INBOX_NAME = 'file:picker-inbox';

/**
 * Run a file-system delete, bounded. The installed expo-file-system delete is
 * synchronous; the bound covers one that returns a promise.
 */
function deleteBounded(item: Directory | File): Promise<void> {
  return withTimeout(
    Promise.resolve().then(() => item.delete()),
    WRITE_TIMEOUT_MS,
    stepTimedOut
  );
}

/** Delete a directory with everything in it. Missing counts as done. */
async function deleteDirectory(directory: () => Directory): Promise<void> {
  const dir = directory();
  if (dir.exists) await deleteBounded(dir);
  if (dir.exists) throw new Error('directory remains');
}

/** Delete backup files left directly in the cache (no writer puts them there). */
async function deleteStrayBackupFiles(): Promise<void> {
  const parent = backupDirectory().parentDirectory;
  const stray = () =>
    parent.exists
      ? parent
          .list()
          .filter(
            (item): item is File =>
              item instanceof File && item.uri.endsWith(BACKUP_FILE_EXTENSION)
          )
      : [];
  await Promise.allSettled(stray().map(deleteBounded));
  if (stray().length > 0) throw new Error('backup files remain');
}

/**
 * Delete UIKit's asCopy originals, which the picker module never removes and
 * which may be encrypted backups. iOS only: Android's picker copies through
 * the content resolver and leaves no Inbox.
 */
async function deletePickerInboxes(): Promise<void> {
  const tmp = temporaryDirectory();
  const inboxes = () =>
    tmp.exists
      ? tmp
          .list()
          .filter(
            (item): item is Directory =>
              item instanceof Directory && /-Inbox\/?$/.test(item.uri)
          )
      : [];
  await Promise.allSettled(inboxes().map(deleteBounded));
  if (inboxes().length > 0) throw new Error('picker inbox remains');
}

/**
 * Delete the backup files in the app cache and tmp: each one holds every key
 * of the wallet, encrypted with the backup password. Returns the names of the
 * steps that could not be confirmed. Touches no storage key, so nothing on the
 * allow-list. The web build has no app file system.
 */
async function deleteBackupFiles(): Promise<string[]> {
  if (Platform.OS === 'web') return [];
  const steps = [
    ...BACKUP_DIRECTORIES.map(({ name, directory }) => ({
      name,
      run: () => deleteDirectory(directory),
    })),
    { name: STRAY_BACKUPS_NAME, run: deleteStrayBackupFiles },
  ];
  if (Platform.OS === 'ios')
    steps.push({ name: PICKER_INBOX_NAME, run: deletePickerInboxes });
  const unresolved: string[] = [];
  for (const { name, run } of steps) {
    try {
      await run();
    } catch {
      unresolved.push(name);
    }
  }
  return unresolved;
}

/** Fresco's default disk cache directory name under the app cache (Fresco 3.7.0, React Native 0.88). */
const FRESCO_DISK_CACHE_NAME = 'image_cache';

/**
 * Delete Fresco's disk cache. React Native's Image on Android fetches through
 * Fresco, whose default disk cache is `image_cache` in the app cache directory
 * (React Native sets no disk cache config); expo-image's clearDiskCache never
 * touches it, and an older build may have left an image there. Fresco rebuilds
 * a missing cache directory on its next access, so a live pipeline is safe.
 * Android only; other platforms have nothing here. True when the directory is
 * gone afterwards; never rejects.
 */
async function clearFrescoDiskCache(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    await deleteDirectory(
      () => new Directory(Paths.cache, FRESCO_DISK_CACHE_NAME)
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Clear the expo-image disk and memory caches (NFT thumbnails, avatars, dApp
 * icons), Fresco's disk cache directory on Android, and the image-colors
 * memory cache (keyed by image URL). True only when expo-image reports both
 * cleared and, on Android, Fresco's disk cache directory is gone.
 */
async function clearImageCaches(): Promise<boolean> {
  imageColorsCache.clear();
  const [disk, memory, fresco] = await Promise.all([
    Image.clearDiskCache(),
    Image.clearMemoryCache(),
    clearFrescoDiskCache(),
  ]);
  return disk === true && memory === true && fresco;
}

/**
 * The caches libraries keep of the previous wallet's data, each with the name
 * it is reported under when it cannot be confirmed cleared. They hold copies
 * (images, WebView data and cookies, HTTP responses whose URLs carry account
 * addresses), never keys.
 */
const LIBRARY_CACHES: { name: string; clear: () => Promise<boolean> }[] = [
  { name: 'cache:images', clear: clearImageCaches },
  { name: WEB_DATA_CACHE_NAME, clear: clearWebData },
  { name: 'cache:http', clear: clearHttpCache },
];

/**
 * Clear the library-managed caches, each bounded and independent of the
 * others. Never rejects: returns the names of the caches not confirmed
 * cleared (a false result, a throw or a timeout).
 * Mounted WebViews are retired by the "webviews" reset before the cache step.
 */
export async function clearLibraryCaches(): Promise<string[]> {
  if (Platform.OS === 'web') {
    // The native module is mobile-only and expo-image has no cache to clear on
    // web (both calls resolve false there). The colour cache is JS memory.
    try {
      imageColorsCache.clear();
    } catch {
      // Memory only; nothing to report on web.
    }
    return [];
  }
  const outcomes = await Promise.allSettled(
    LIBRARY_CACHES.map(async ({ clear }) => {
      const cleared = await withTimeout(
        Promise.resolve().then(clear),
        WRITE_TIMEOUT_MS,
        stepTimedOut
      );
      if (cleared !== true) throw new Error('cache not cleared');
    })
  );
  return LIBRARY_CACHES.filter((_, i) => outcomes[i].status === 'rejected').map(
    ({ name }) => name
  );
}

const SELECTED_NETWORK_KEY = 'voi_selected_network';

/**
 * The saved network is kept, but a custom network id (derived from its
 * genesis hash, so it can name a private chain) goes back to the default.
 * Bounded; false when it couldn't be read or written.
 */
async function resetCustomSelectedNetwork(): Promise<boolean> {
  try {
    const saved = await withTimeout(
      storage.getItem(SELECTED_NETWORK_KEY),
      WRITE_TIMEOUT_MS,
      stepTimedOut
    );
    if (saved?.startsWith('custom-'))
      await withTimeout(
        storage.setItem(SELECTED_NETWORK_KEY, DEFAULT_NETWORK_ID),
        WRITE_TIMEOUT_MS,
        stepTimedOut
      );
    return true;
  } catch {
    return false;
  }
}

async function runWipe(): Promise<void> {
  await AccountSecureStorage.beginWipe();
  // Before the first delete: every store forgets the previous wallet, and
  // writes that captured the epoch earlier skip. From here until the wipe
  // settles, a load or write that starts counts as wiped too.
  openWipeWindow();
  // A module registers its reset when first used, which is enough for state in
  // memory. This one also covers delivered notifications and the push server.
  // The service may load here for the first time: a throw is reported, and
  // never stops the erase below.
  let notificationsReset = true;
  try {
    notificationService.registerForWipe();
  } catch {
    notificationsReset = false;
  }
  const purges = settleResets(runWipeResets());
  await AccountSecureStorage.clearAll();
  try {
    await withTimeout(
      MultiAccountWalletService.clearAllWallets(),
      BLOB_STEP_TIMEOUT_MS,
      stepTimedOut
    );
    // Verify, do not assume: the blob must read back as absent.
    const stillThere = await withTimeout(
      MultiAccountWalletService.hasWalletWithAccountsStrict(),
      BLOB_STEP_TIMEOUT_MS,
      stepTimedOut
    );
    if (stillThere !== false) throw new Error('wallet blob remains');
  } catch {
    throw new WipeIncompleteError([WALLET_BLOB_NAME]);
  }
  // clearAllWallets deletes the legacy secure-store copy fire-and-forget (so a
  // hung keychain cannot block its write chain). The wipe confirms it here,
  // bounded: the tombstone alone makes the copy unreadable, not gone.
  try {
    await withTimeout(
      AccountSecureStorage.deleteSecureKeyVerified(LEGACY_WALLET_SECURE_KEY),
      BLOB_STEP_TIMEOUT_MS,
      stepTimedOut
    );
  } catch {
    throw new WipeIncompleteError([LEGACY_WALLET_BLOB_NAME]);
  }
  const backupFiles = await deleteBackupFiles();

  // The local purges write their own (emptied) records; let them land before
  // general storage is listed and swept.
  const unresolved = new Set<string>([...(await purges), ...backupFiles]);
  if (!notificationsReset) unresolved.add('memory:notifications');
  if (!(await resetCustomSelectedNetwork()))
    unresolved.add(SELECTED_NETWORK_KEY);
  let keys: string[] = [];
  try {
    keys = await listStorageKeys();
  } catch {
    unresolved.add(STORAGE_KEYS_NAME);
  }
  const leftovers = await deleteSecureLeftovers(keys);
  leftovers.unresolved.forEach((name) => unresolved.add(name));
  // The sweep removes a marker only when the item behind it was
  // deleted above. Any other marker (the first listing failed, or it appeared
  // after that listing) is the only pointer to its item, so it stays for the
  // retry, and the wipe is incomplete while one is there. An item whose delete
  // failed is in the leftover record. The mobile adapter may already have
  // removed its presence sentinel. History identifies a key but is always swept.
  const isMarker = (key: string) => {
    if (
      !key.startsWith(PRESENCE_SENTINEL_PREFIX) &&
      !key.startsWith(THREAD_KEY_MARKER_PREFIX)
    )
      return false;
    const name = markedName(key);
    return name !== undefined && !leftovers.deleted.has(name);
  };
  const swept = await sweepStorage(keys, isMarker);
  swept.unresolved.forEach((key) => unresolved.add(key));
  const failedNames = new Set(leftovers.unresolved);
  for (const key of swept.spared)
    if (!failedNames.has(markedName(key)!)) unresolved.add(key);
  // Last, once every key, secure-store, blob, backup-file, leftover and
  // storage step above has run: the caches hold copies, never keys, so they
  // never hold up or reorder those steps. Their result is kept apart from
  // `unresolved`: the sweep reports leftover keys by raw name, and a library
  // may name its own key cache:*, so a name never says which step left it.
  const cachesLeft = await clearLibraryCaches();
  if (unresolved.size > 0) {
    throw new WipeIncompleteError(
      [...unresolved, ...cachesLeft].map(redactKeyName)
    );
  }
  // Every key and storage step above is confirmed, so the wipe itself is
  // finished and the next launch must not resume it (it would otherwise erase
  // a wallet set up after this). A failure of either step below throws its
  // own (not cache-only) error, and the request stays.
  await clearLeftoverRecord();
  await AccountSecureStorage.endWipe();
  // Only caches left: still reported, by their own error type.
  if (cachesLeft.length > 0) {
    throw new WipeCachesIncompleteError(cachesLeft.map(redactKeyName));
  }
}

/**
 * TASK-469: the one way to erase the wallet from this device.
 *
 * Order: record the wipe request (so a crash or an incomplete wipe is finished
 * by the next boot instead of being mistaken for a finished one); reset every
 * in-memory store; erase secure storage (bounded, outcomes checked); erase the
 * wallet blob and verify it reads back absent; delete the backup files in the
 * app cache and verify they are gone; delete secure items outside the account
 * layer; remove every general-storage key not on the allow-list and
 * list storage again to confirm; then, last, clear the library-managed caches
 * (images, WebView data and cookies, HTTP responses; TASK-597); only then
 * clear the request. It resolves ONLY
 * when every step is complete; otherwise it throws WipeIncompleteError naming
 * what is unresolved (never values). Callers must not show "deleted" or route
 * to onboarding on any throw, with one exception: WipeCachesIncompleteError
 * (below), after which callers move on to onboarding with the caches notice,
 * never the "deleted" one.
 *
 * Cache-only contract (TASK-597): when every step before the caches is
 * confirmed and only the cache step failed, the wipe still clears the leftover
 * record and the request (so the next launch does not resume it) and then
 * throws WipeCachesIncompleteError naming those caches. Callers tell it apart
 * by type (isCacheOnlyWipeFailure), never by name: a storage key may be named
 * cache:* too. A caller treats that result as finished: it moves on as after a
 * complete wipe and never re-runs the key steps. Any failure before the cache step throws a plain
 * WipeIncompleteError and keeps the record and the request, so the next boot
 * finishes the wipe and fails closed until it does.
 *
 * After a finished wipe (complete, or caches only) the app restarts when the notice is acknowledged.
 *
 * One wipe at a time: a call made while a wipe is running (a Retry after a
 * boot-time timeout abandoned it, or a recheck during a user-started wipe)
 * joins that wipe instead of starting a second one.
 */
export function wipeAllLocalData(): Promise<void> {
  if (inFlight) return inFlight;
  const run = runWipe().finally(() => {
    inFlight = null;
    closeWipeWindow();
  });
  inFlight = run;
  return run;
}
