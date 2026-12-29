import type algosdk from 'algosdk';

/** Whether a transaction that was submitted is on chain, or can never be. */
export type SendAnswer =
  | { kind: 'confirmed'; round: number }
  | { kind: 'expired' }
  | { kind: 'unknown' };

/**
 * Look for a submitted transaction on chain. The indexer gives the match and
 * the round it was read at in one reply, so they can't come from two servers at
 * different heights. Rejects when the reply can't be read, and has no deadline:
 * callers add both.
 */
export async function findSubmitted(
  indexer: algosdk.Indexer,
  { id, lastValid = Infinity }: { id: string; lastValid?: number | bigint }
): Promise<SendAnswer> {
  const body = await indexer
    .searchForTransactions()
    .txid(id)
    // The decoder gives an empty list also when the reply has none.
    .doRaw();
  const reply = JSON.parse(new TextDecoder().decode(body));
  const txns: { id?: string; 'confirmed-round'?: number }[] =
    reply.transactions;
  const round = txns.find((txn) => txn.id === id)?.['confirmed-round'];
  if (round) return { kind: 'confirmed', round };
  const readAt: unknown = reply['current-round'];
  if (!txns.length && typeof readAt === 'number' && readAt > lastValid)
    return { kind: 'expired' };
  return { kind: 'unknown' };
}
