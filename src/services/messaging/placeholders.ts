import type { Message } from './types';

/**
 * A sent message has a local ID with this prefix until it is signed, which
 * gives it its transaction ID.
 */
export const PENDING_PLACEHOLDER_PREFIX = 'pending-';

// Older versions could store one. It would load as a spinner that nothing can
// end.
export function isMemoryOnlyPlaceholder(m: Message): boolean {
  return m.status === 'pending' && m.id.startsWith(PENDING_PLACEHOLDER_PREFIX);
}

/**
 * A message as it is saved. One that isn't signed yet is saved as failed: if
 * the app stops now, nothing was sent, and Retry is right.
 */
export const messageForStorage = (m: Message): Message =>
  isMemoryOnlyPlaceholder(m) ? { ...m, status: 'failed' } : m;

/** Whether two messages are copies of one send, from before or after signing. */
export const isSameSend = (a: Message, b: Message): boolean =>
  a.threadId === b.threadId &&
  (a.id === b.id || (a.localId ?? a.id) === (b.localId ?? b.id));
