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

export interface SyncState {
  /**
   * A MIMIR ingestion id (see syncCursor). Null before the first sync, which
   * starts at the newest messages; 0 starts at the oldest.
   */
  readonly cursor: number | null;
  /**
   * Public keys, only ones the account registered. Missing when an older
   * version saved the cursor: it knew only the signature key.
   */
  readonly keys?: readonly string[];
  /** Messages at or below this id are history, and don't count as unread. */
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
  return { cursor: 0, keys: [] };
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
 * Where to sync from with `ring`: `state` itself, or the start if the account
 * has a key that the messages already passed were not tried with. That key is
 * then listed, so the sync goes back only once for it.
 */
export function syncStart(state: SyncState, ring: KeyRing): SyncState {
  if (!ring.complete || state.cursor === null) return state;
  const tried = triedKeys(state, ring);
  const gained = registeredKeys(ring).filter((pk) => !tried.includes(pk));
  if (gained.length === 0) return state;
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
    // one, the next sync has to start at the oldest: the newest messages may
    // not reach back to these by then.
    return state.cursor === null
      ? { cursor: 0, keys: [], floor: maxId ?? undefined }
      : state;
  }
  const cursor = computeSyncCursor({ previous: state.cursor, stop, maxId });
  if (cursor === state.cursor) return state;
  if (state.cursor === null) return { cursor, keys: registeredKeys(ring) };
  const tried = triedKeys(state, ring);
  const inRing = ringKeys(ring);
  // What failed was not tried with a key that this ring lacks.
  const keys = failed.length
    ? tried.filter((pk) => inRing.includes(pk))
    : tried;
  return { ...state, cursor, keys };
}
