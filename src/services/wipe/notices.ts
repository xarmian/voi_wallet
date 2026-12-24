import { Platform } from 'react-native';
import { WipeCachesIncompleteError } from '@/types/wallet';
import { showAlertOverLock } from '@/utils/coveredAlerts';
import { WEB_DATA_CACHE_NAME } from './constants';
import { restartAfterWipe } from './restart';

/**
 * Shared wipe notices for the lock screen, recovery screen and boot-time finish.
 * The complete notice is shown only after wipeAllLocalData() resolves. A
 * finished wipe (complete or caches only) restarts the app when acknowledged;
 * an incomplete wallet-data wipe keeps the app open for a retry.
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
 * was confirmed, and the wipe cleared its request. Decided by the error type,
 * never by the names: a storage key a library named cache:* is a storage
 * failure.
 */
export function isCacheOnlyWipeFailure(
  error: unknown
): error is WipeCachesIncompleteError {
  return error instanceof WipeCachesIncompleteError;
}

/** The incomplete message for a wipe failure, in plain words (never names). */
export function wipeIncompleteNotice(error?: unknown): {
  title: string;
  body: string;
} {
  if (!isCacheOnlyWipeFailure(error)) return WIPE_INCOMPLETE_NOTICE;
  return error.keys.includes(WEB_DATA_CACHE_NAME)
    ? {
        title: WIPE_CACHES_INCOMPLETE_NOTICE.title,
        body: `${WIPE_CACHES_INCOMPLETE_NOTICE.body} ${WIPE_WEB_DATA_REMAINS}`,
      }
    : WIPE_CACHES_INCOMPLETE_NOTICE;
}

function show(
  notice: { title: string; body: string },
  onAcknowledge?: () => void
): void {
  if (Platform.OS === 'web') {
    window.alert(`${notice.title}\n\n${notice.body}`);
    onAcknowledge?.();
  } else if (onAcknowledge) {
    showAlertOverLock(
      notice.title,
      notice.body,
      [{ text: 'OK', onPress: onAcknowledge }],
      { cancelable: false }
    );
  } else {
    showAlertOverLock(notice.title, notice.body, [{ text: 'OK' }]);
  }
}

export function showWipeCompleteNotice(): void {
  show(WIPE_COMPLETE_NOTICE, () => void restartAfterWipe());
}

/** Show the incomplete message chosen for `error` (generic when absent). */
export function showWipeIncompleteNotice(error?: unknown): void {
  show(
    wipeIncompleteNotice(error),
    isCacheOnlyWipeFailure(error) ? () => void restartAfterWipe() : undefined
  );
}
