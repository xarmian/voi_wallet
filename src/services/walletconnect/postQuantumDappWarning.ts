/**
 * The one-time warning shown before a post-quantum account connects to, or
 * signs for, a dApp. One flag for the whole wallet: the warning is generic,
 * and a per-account flag would put addresses in storage.
 *
 * The flag is general storage (not a secret), like the other one-time UI
 * flags, and Delete Everything removes it with every other non-kept key; the
 * wipe reset clears the in-memory copy.
 */
import { storage } from '@/platform';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';

export const POST_QUANTUM_DAPP_WARNING_KEY = 'voi_pq_dapp_warning_acknowledged';

let acknowledged = false;

registerWipeReset('pqDappWarning', () => {
  acknowledged = false;
});

/**
 * True once the warning was acknowledged; a read error reads false. A read
 * that overlaps a wipe (one started before it, or while it runs and storage
 * may not be swept yet) reads false and isn't kept.
 */
export async function isPostQuantumDappWarningAcknowledged(): Promise<boolean> {
  if (acknowledged) return true;
  const started = wipeEpoch();
  let stored: string | null;
  try {
    stored = await storage.getItem(POST_QUANTUM_DAPP_WARNING_KEY);
  } catch {
    return false;
  }
  if (stored !== '1' || wipedSince(started)) return false;
  // Later reads don't go to storage.
  acknowledged = true;
  return true;
}

/**
 * Records the acknowledgement: in memory first, so a failed write doesn't
 * show the warning again in this session, then in storage.
 */
export async function acknowledgePostQuantumDappWarning(): Promise<void> {
  acknowledged = true;
  try {
    await storage.setItem(POST_QUANTUM_DAPP_WARNING_KEY, '1');
  } catch {
    console.warn('[PostQuantumDappWarning] Could not save the acknowledgement');
  }
}
