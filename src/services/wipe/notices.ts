import { Alert, Platform } from 'react-native';
import { WipeIncompleteError } from '@/types/wallet';
import { CACHE_NAME_PREFIX, WEB_DATA_CACHE_NAME } from './constants';

/**
 * TASK-469: the messages about a wipe, in one place so the lock screen, the
 * recovery screen and the boot-time finish say the same thing.
 *
 * The "deleted" notice must be shown ONLY after wipeAllLocalData() has resolved
 * (its completeness check passed). Never on an error or timeout path.
 */
export const WIPE_COMPLETE_NOTICE = {
  title: 'Everything is deleted',
  body: 'All wallet data has been erased from this phone. You can now set up a new wallet.',
} as const;

export const WIPE_INCOMPLETE_NOTICE = {
  title: "Delete Everything didn't finish",
  body: "Some of your wallet data may still be on this phone. Restart the app and run Delete Everything again. Don't give this phone to anyone until it says everything is deleted.",
} as const;

/**
 * TASK-597: the wipe erased the wallet and its keys and cleared its request;
 * only library caches (copies, never keys) could not be confirmed cleared.
 */
export const WIPE_CACHES_INCOMPLETE_NOTICE = {
  title: "Some app caches weren't cleared",
  body: 'Your wallet and its keys were erased from this phone, but some app caches could not be cleared.',
} as const;

/** Added when the WebView data is among the caches left. */
export const WIPE_WEB_DATA_REMAINS =
  'Website sign-ins and data from in-app browsing may remain.';

/**
 * True when a wipe failed only on library caches: every key and storage step
 * was confirmed, and the wipe cleared its request.
 */
export function isCacheOnlyWipeFailure(error: unknown): boolean {
  return (
    error instanceof WipeIncompleteError &&
    error.keys.length > 0 &&
    error.keys.every((name) => name.startsWith(CACHE_NAME_PREFIX))
  );
}

/** The incomplete message for a wipe failure, in plain words (never names). */
export function wipeIncompleteNotice(error?: unknown): {
  title: string;
  body: string;
} {
  if (!isCacheOnlyWipeFailure(error)) return WIPE_INCOMPLETE_NOTICE;
  const { keys } = error as WipeIncompleteError;
  return keys.includes(WEB_DATA_CACHE_NAME)
    ? {
        title: WIPE_CACHES_INCOMPLETE_NOTICE.title,
        body: `${WIPE_CACHES_INCOMPLETE_NOTICE.body} ${WIPE_WEB_DATA_REMAINS}`,
      }
    : WIPE_CACHES_INCOMPLETE_NOTICE;
}

function show(notice: { title: string; body: string }): void {
  if (Platform.OS === 'web') {
    window.alert(`${notice.title}\n\n${notice.body}`);
  } else {
    Alert.alert(notice.title, notice.body, [{ text: 'OK' }]);
  }
}

export function showWipeCompleteNotice(): void {
  show(WIPE_COMPLETE_NOTICE);
}

/** Show the incomplete message chosen for `error` (generic when absent). */
export function showWipeIncompleteNotice(error?: unknown): void {
  show(wipeIncompleteNotice(error));
}
