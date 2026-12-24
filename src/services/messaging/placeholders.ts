import type { Message } from './types';

/**
 * Optimistic sent messages carry a local id with this prefix until the send
 * returns a txid.
 */
export const PENDING_PLACEHOLDER_PREFIX = 'pending-';

// In-flight and unsettled placeholders are memory-only: a stored one would
// reload as a spinner that nothing can resolve. A failed placeholder is kept, so
// its retry survives a restart.
export function isMemoryOnlyPlaceholder(m: Message): boolean {
  return m.status === 'pending' && m.id.startsWith(PENDING_PLACEHOLDER_PREFIX);
}
