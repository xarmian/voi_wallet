/**
 * Reads the stored WalletConnect v1 sessions back, one per approved connection.
 *
 * A row that can't restore a session is deleted together with its own key, and
 * no other row is touched. Rows written before the keys moved to secure storage
 * may still hold their key; it is moved there and taken out of the row.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { detectPlatform } from '@/platform/detection';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { WC_V1_SESSION_STORAGE_KEY } from './config';
import { deleteV1Session, deleteV1Sessions } from './sessionCleanup';
import {
  isValidV1SessionKey,
  keepSessionKeys,
  putSessionKey,
  readSessionKeys,
} from './sessionKeyStore';
import {
  isRestorableV1Session,
  type WalletConnectV1LegacyPersistedSession,
  type WalletConnectV1SessionData,
} from './types';

const ROW_PREFIX = `${WC_V1_SESSION_STORAGE_KEY}:`;

async function storedTopics(): Promise<string[]> {
  const names = await AsyncStorage.getAllKeys();
  return names
    .filter((name) => name.startsWith(ROW_PREFIX))
    .map((name) => name.slice(ROW_PREFIX.length));
}

/** The row of an approved connection with every field a reconnect needs. */
function parseRow(raw: string): WalletConnectV1LegacyPersistedSession | null {
  try {
    const row = JSON.parse(raw) as WalletConnectV1LegacyPersistedSession;
    return isRestorableV1Session(row) && row.connected ? row : null;
  } catch {
    return null;
  }
}

/**
 * The stored sessions, oldest first. `openTopics` names the connections the
 * wallet holds now: their rows and keys are theirs and are left alone.
 *
 * Rejects when storage can't be read, on a locked iPhone for one. Then nothing
 * was deleted, and a later call finds everything. A load that a wipe overlaps
 * returns nothing and writes nothing.
 */
export async function loadStoredSessions(
  openTopics: () => Iterable<string>
): Promise<WalletConnectV1SessionData[]> {
  if (Platform.OS === 'web' && detectPlatform() === 'extension') {
    // The extension keeps no v1 session across a reload.
    const topics = await storedTopics();
    await deleteV1Sessions(
      topics.map((topic) => ROW_PREFIX + topic),
      { dropSlot: true }
    );
    return [];
  }

  const epoch = wipeEpoch();
  const open = new Set(openTopics());
  const topics = (await storedTopics()).filter((topic) => !open.has(topic));
  const rows = await Promise.all(
    topics.map((topic) => AsyncStorage.getItem(ROW_PREFIX + topic))
  );
  // After the rows: an approval stores its key before its row.
  const keys = new Map(
    (await readSessionKeys()).map(({ topic, key }) => [topic, key])
  );

  const sessions: WalletConnectV1SessionData[] = [];
  for (const [index, topic] of topics.entries()) {
    if (wipedSince(epoch)) return [];
    const raw = rows[index];
    if (raw === null) continue;
    const row = topic ? parseRow(raw) : null;
    if (!row) {
      console.warn('WC v1: Deleting an unusable stored session');
      await deleteV1Session(topic);
      continue;
    }

    const { key: inlineKey, ...metadata } = row;
    let key = keys.get(topic) ?? null;
    let secured = key !== null;
    if (key === null && isValidV1SessionKey(inlineKey)) {
      key = inlineKey;
      try {
        await putSessionKey(topic, inlineKey, epoch);
        secured = true;
      } catch {
        // The row holds the only copy, so it stays as it is and a later start
        // tries again.
        console.error('WC v1: Failed to secure a stored session key');
      }
    }
    if (wipedSince(epoch)) return [];
    if (key === null) {
      console.warn('WC v1: Deleting a stored session without a key');
      await deleteV1Session(topic);
      continue;
    }
    // Also a malformed key, which is still key material at rest.
    if (inlineKey && secured) {
      try {
        await AsyncStorage.setItem(
          ROW_PREFIX + topic,
          JSON.stringify(metadata)
        );
      } catch {
        console.error('WC v1: Failed to take the key out of a stored session');
      }
    }
    // The row's name says which connection it is, not a field inside it.
    sessions.push({ ...metadata, handshakeTopic: topic, key });
  }

  // Remove the keys that belong to nothing. The rows and the open connections
  // are read inside the key chain: an approval stores its key before its row.
  let present: Set<string> | null = null;
  try {
    await keepSessionKeys(async () => {
      const stored = await storedTopics();
      present = new Set(stored);
      return [...stored, ...openTopics()];
    });
  } catch {
    console.warn('WC v1: Leftover session keys could not be removed');
  }
  if (wipedSince(epoch)) return [];
  const isPresent = (topic: string) => present === null || present.has(topic);

  return sessions
    .filter(({ handshakeTopic }) => isPresent(handshakeTopic))
    .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
}
