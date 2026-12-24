/**
 * How far an account's messages have been synced, and with which chat keys.
 *
 * It means that every message at or below `cursor` is either held or was tried
 * with every key in `keys`. A key that isn't listed may open messages the
 * cursor has passed, so when the account has one, the sync starts over.
 */

import type { KeyRing } from './chatKeys';
import type { FetchedConversations } from './index';
import { computeSyncCursor } from './syncCursor';
import type { Message } from './types';

export interface SyncState {
  /**
   * A MIMIR ingestion id (see syncCursor). Null before the first sync, which
   * reads the newest messages first; 0 starts at the oldest.
   */
  readonly cursor: number | null;
  /**
   * Public keys, only ones the account registered. Missing when an older
   * version saved the cursor: it knew only the signature key.
   */
  readonly keys?: readonly string[];
  /**
   * Messages at or below this id are history, and don't count as unread. 0 when
   * none are. Missing in a state that an older version saved: its first sync
   * may have passed older messages without reading them.
   */
  readonly floor?: number;
}

const ringKeys = (ring: KeyRing) =>
  [ring.current, ...ring.previous].map(({ pk }) => pk);

const registeredKeys = (ring: KeyRing) =>
  ringKeys(ring).filter((pk) => ring.registered.has(pk));

const triedKeys = (state: SyncState, ring: KeyRing) =>
  state.keys ?? (ring.signaturePk ? [ring.signaturePk] : []);

/** A saved state. One that can't be understood starts over from the oldest. */
export function parseSyncState(saved: string): SyncState {
  try {
    const { cursor, keys, floor } = JSON.parse(saved);
    const isValid =
      Number.isSafeInteger(cursor) &&
      (keys === undefined || Array.isArray(keys)) &&
      (floor === undefined || Number.isSafeInteger(floor));
    if (isValid) return { cursor, keys, floor };
  } catch {
    // Not JSON.
  }
  return { cursor: 0, keys: [], floor: 0 };
}

/**
 * After saved messages were lost: from the oldest again. What was passed before
 * is history.
 */
export const startOver = ({ cursor, floor }: SyncState): SyncState => ({
  cursor: 0,
  keys: [],
  floor: Math.max(cursor ?? 0, floor ?? 0),
});

/**
 * Where to sync from with `ring`: `state` itself, or the start if it may have
 * passed messages that were never read (it has no floor), or that were not
 * tried with a key the account has. The new state has a floor and lists that
 * key, so the sync goes back only once for each.
 */
export function syncStart(state: SyncState, ring: KeyRing): SyncState {
  if (!ring.complete || state.cursor === null) return state;
  const tried = triedKeys(state, ring);
  const gained = registeredKeys(ring).filter((pk) => !tried.includes(pk));
  if (gained.length === 0 && state.floor !== undefined) return state;
  return {
    cursor: 0,
    keys: [...tried, ...gained],
    floor: Math.max(state.cursor, state.floor ?? 0),
  };
}

/** The state once the rows in `fetched` are saved. */
export function syncedTo(
  state: SyncState,
  ring: KeyRing,
  fetched: Pick<FetchedConversations, 'stop' | 'maxId' | 'failed'>
): SyncState {
  const { stop, maxId, failed } = fetched;
  if (!ring.complete) {
    // A key still to come may open what failed, so the cursor stays. Without
    // one, the next sync starts at the oldest, which reads these again.
    return state.cursor === null
      ? { cursor: 0, keys: [], floor: maxId ?? 0 }
      : state;
  }
  if (stop === 'newest-window') {
    // Older messages may be left. They are read next, from the oldest on.
    return { cursor: 0, keys: registeredKeys(ring), floor: maxId ?? 0 };
  }
  const cursor = computeSyncCursor({ previous: state.cursor, stop, maxId });
  if (cursor === null) return state;
  if (state.cursor === null)
    return { cursor, keys: registeredKeys(ring), floor: 0 };
  // Nothing is above a complete read, so a floor there is from ids that are
  // gone. It would keep new messages from counting as unread. A read that found
  // nothing from the oldest on says nothing about the ids.
  const isAllRead = stop === 'complete' && maxId !== null && cursor > 0;
  const floor = isAllRead ? Math.min(state.floor ?? 0, cursor) : state.floor;
  if (cursor === state.cursor && floor === state.floor) return state;
  const tried = triedKeys(state, ring);
  const inRing = ringKeys(ring);
  // What failed was not tried with a key that this ring lacks.
  const keys = failed.length
    ? tried.filter((pk) => inRing.includes(pk))
    : tried;
  return { cursor, keys, floor };
}

/**
 * The oldest message with a round that the newest ones reach back to without a
 * gap. While history is read from the oldest on, messages up to the cursor are
 * held too, but some between those and the newest may not be.
 */
export function oldestWithoutGap(
  messages: readonly Message[],
  { cursor, floor = 0 }: SyncState
): Message | undefined {
  const readTo = cursor !== null && cursor < floor ? cursor : 0;
  return messages.find(
    ({ confirmedRound, sourceId = Infinity }) =>
      confirmedRound && sourceId > readTo
  );
}
