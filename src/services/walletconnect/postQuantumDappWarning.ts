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
import { registerWipeReset } from '@/services/wipe/gate';

export const POST_QUANTUM_DAPP_WARNING_KEY = 'voi_pq_dapp_warning_acknowledged';

let acknowledged = false;

registerWipeReset('pqDappWarning', () => {
  acknowledged = false;
});

/** True once the warning was acknowledged; a read error reads false. */
export async function isPostQuantumDappWarningAcknowledged(): Promise<boolean> {
  if (acknowledged) return true;
  try {
    return (await storage.getItem(POST_QUANTUM_DAPP_WARNING_KEY)) === '1';
  } catch {
    return false;
  }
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
