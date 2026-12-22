/**
 * One-use proof that the review screen approved a request.
 *
 * The review screen mints an ack once the person has acknowledged any danger
 * and authenticated; the signature screen consumes it before it reads a key.
 * Held in memory only, for the one request it was minted for, and cleared when
 * the app locks.
 */

import { getCrypto } from '@/platform';
import type { RemoteSignerRequest } from '@/types/remoteSigner';
import { isCovered, subscribeCovered } from '@/utils/lockCover';

let outstanding: {
  ack: string;
  snapshot: string;
  unsubscribe: () => void;
} | null = null;

/**
 * What a review covers and its ack approves: the request id and every field of
 * its transactions.
 */
export const reviewContentKey = ({ id, txns }: RemoteSignerRequest): string =>
  JSON.stringify({ id, txns });

function clearOutstanding(): void {
  outstanding?.unsubscribe();
  outstanding = null;
}

/**
 * Returns a new ack for the request, replacing any earlier one. While the app
 * is locked the returned ack is not recorded, so it is refused later.
 */
export function mintReviewAck(request: RemoteSignerRequest): string {
  clearOutstanding();
  const ack = getCrypto().randomUUID();
  if (isCovered()) return ack;
  outstanding = {
    ack,
    snapshot: reviewContentKey(request),
    unsubscribe: subscribeCovered(() => {
      if (isCovered()) clearOutstanding();
    }),
  };
  return ack;
}

/**
 * True only for the outstanding ack with the request it was minted for.
 * Presenting that ack spends it, whether or not the request matches; a missing
 * or unknown ack leaves it alone.
 */
export function consumeReviewAck(
  ack: string | undefined,
  request: RemoteSignerRequest
): boolean {
  if (!ack || ack !== outstanding?.ack) return false;
  const { snapshot } = outstanding;
  clearOutstanding();
  return snapshot === reviewContentKey(request);
}

export function resetReviewAckForTests(): void {
  clearOutstanding();
}
