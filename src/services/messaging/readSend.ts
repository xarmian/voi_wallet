import { NetworkService } from '@/services/network';
import { errorKind } from '@/utils/logRedaction';
import { messagingNetworkId } from './messagingNetwork';
import { withMessagingDeadline } from './requestDeadline';

/** Whether a transaction that was submitted is on chain, or can never be. */
export type SendAnswer =
  | { kind: 'confirmed'; round: number }
  | { kind: 'expired' }
  | { kind: 'unknown' };

/**
 * Look for a submitted transaction on chain. The indexer gives the match and
 * the round it was read at in one reply, so they can't come from two servers at
 * different heights. Never rejects.
 */
export async function readSend({
  id,
  lastValid = Infinity,
}: {
  id: string;
  lastValid?: number | bigint;
}): Promise<SendAnswer> {
  try {
    const body = await withMessagingDeadline(
      NetworkService.getInstance(messagingNetworkId())
        .getIndexerClient()
        .searchForTransactions()
        .txid(id)
        // The decoder gives an empty list also when the reply has none.
        .doRaw(),
      'sent message (indexer)'
    );
    const reply = JSON.parse(new TextDecoder().decode(body));
    const txns: { id?: string; 'confirmed-round'?: number }[] =
      reply.transactions;
    const round = txns.find((txn) => txn.id === id)?.['confirmed-round'];
    if (round) return { kind: 'confirmed', round };
    const readAt: unknown = reply['current-round'];
    if (!txns.length && typeof readAt === 'number' && readAt > lastValid)
      return { kind: 'expired' };
  } catch (error) {
    console.warn("Couldn't look up a sent message:", errorKind(error));
  }
  return { kind: 'unknown' };
}
