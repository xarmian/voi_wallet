/**
 * A per-key, in-process lock on a post-quantum record, so that deleting the
 * record and an upgrade that rekeys to it can't interleave. The delete holds
 * it from its marker recheck until the record is gone; an upgrade holds it
 * from its read-back of the key until its pending marker is written.
 *
 * It imports nothing from the wallet or transaction services, which both use
 * it, so it adds no import cycle.
 */

const held = new Set<string>();

/**
 * Take the lock on the post-quantum record `accountId`: the release function,
 * or null when it is already held. Release is idempotent, and a release
 * called again after someone else has taken the lock never frees theirs.
 */
export function tryLockFalconKey(accountId: string): (() => void) | null {
  if (held.has(accountId)) return null;
  held.add(accountId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.delete(accountId);
  };
}

export const FALCON_SIGNER_UPGRADE_IN_PROGRESS_COPY =
  "An upgrade using this post-quantum key is in progress, so it wasn't deleted. Try again after it finishes.";
export const FALCON_SIGNER_BEING_CHANGED_COPY =
  'This post-quantum key is being changed. Nothing was sent. Try again in a moment.';
export const FALCON_SIGNER_UPGRADE_PENDING_COPY =
  'An upgrade to this post-quantum key is still pending. Try again after it settles.';
