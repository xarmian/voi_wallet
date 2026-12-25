/**
 * The ONE way to delete WalletConnect v1 session state (PLAN-260).
 *
 * A v1 session is spread across two stores: routing metadata in AsyncStorage
 * and the symmetric key in secure storage, which can't be enumerated. Any code
 * that removes a v1 session goes through this module, so that a row never goes
 * without its key.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { WC_V1_SESSION_STORAGE_KEY } from './config';
import { deleteSessionKeySlot, removeSessionKey } from './sessionKeyStore';

/**
 * Delete one v1 session completely: its metadata row, then its key. Every other
 * session keeps both. The row goes first: a key left without one is removed
 * when the stored sessions are next loaded.
 */
export async function deleteV1Session(topic: string): Promise<void> {
  await AsyncStorage.removeItem(`${WC_V1_SESSION_STORAGE_KEY}:${topic}`).catch(
    () => {}
  );
  await removeSessionKey(topic).catch(() => {});
}

/**
 * Delete MANY v1 rows at once and, when `dropSlot` is set, the slot with every
 * key in it: for a purge that no session survives.
 */
export async function deleteV1Sessions(
  storageKeys: string[],
  options: { dropSlot: boolean }
): Promise<void> {
  if (storageKeys.length > 0) {
    await AsyncStorage.multiRemove(storageKeys).catch(() => {});
  }

  if (options.dropSlot) {
    await deleteSessionKeySlot().catch(() => {});
  }
}
