import AsyncStorage from '@react-native-async-storage/async-storage';
import { withTimeout } from '@/utils/withTimeout';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { PUSH_UNSUBSCRIBE_MARKER_KEY } from '@/services/wipe/constants';

/**
 * The marker a wipe leaves until the push server confirms that this device's
 * subscription rows are gone. Each call is bounded, and rejects on a failure
 * or a timeout.
 */

const bounded = <T>(work: Promise<T>): Promise<T> =>
  withTimeout(
    work,
    WRITE_TIMEOUT_MS,
    () => new Error('Push unsubscribe marker storage timed out')
  );

export async function markUnsubscribePending(): Promise<void> {
  await bounded(AsyncStorage.setItem(PUSH_UNSUBSCRIBE_MARKER_KEY, '1'));
}

export async function isUnsubscribePending(): Promise<boolean> {
  return (
    (await bounded(AsyncStorage.getItem(PUSH_UNSUBSCRIBE_MARKER_KEY))) !== null
  );
}

export async function clearUnsubscribePending(): Promise<void> {
  await bounded(AsyncStorage.removeItem(PUSH_UNSUBSCRIBE_MARKER_KEY));
}
