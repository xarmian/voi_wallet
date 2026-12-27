import { TransactionInfo } from '@/types/wallet';

export function sortTransactionsNewestFirst(
  transactions: readonly TransactionInfo[]
): TransactionInfo[] {
  return [...transactions].sort((a, b) => {
    if (a.timestamp !== b.timestamp) return b.timestamp - a.timestamp;

    // Compare directly so bigint rounds retain their precision.
    const aRound = a.confirmedRound ?? 0;
    const bRound = b.confirmedRound ?? 0;
    if (aRound > bRound) return -1;
    if (aRound < bRound) return 1;
    return 0;
  });
}

// ARC-200 transfers made inside one transaction all carry the outer id.
function transactionKey(tx: TransactionInfo): string {
  if (!tx.id) {
    return `${tx.assetId ?? 'na'}-${tx.timestamp ?? 'na'}-${tx.from ?? 'na'}-${tx.to ?? 'na'}-${tx.amount ?? 'na'}`;
  }
  if (tx.type === 'arc200-transfer') {
    return `${tx.id}:arc200:${tx.contractId}:${tx.from}:${tx.to}:${tx.amount}`;
  }
  return tx.innerPath ? `${tx.id}:inner:${tx.innerPath}` : tx.id;
}

/**
 * Remove repeated rows. An application call gives way to its ARC-200 transfers,
 * and a transfer of zero gives way to a real one in the same transaction.
 */
export const dedupeTransactions = (
  transactions: TransactionInfo[]
): TransactionInfo[] => {
  const unique = new Map<string, TransactionInfo>();
  const transferIds = new Set<string>();
  const realTransferIds = new Set<string>();
  for (const tx of transactions) {
    const key = transactionKey(tx);
    if (unique.has(key)) continue;
    unique.set(key, tx);
    if (tx.id && tx.type === 'arc200-transfer') {
      transferIds.add(tx.id);
      if (tx.amount) realTransferIds.add(tx.id);
    }
  }

  const result: TransactionInfo[] = [];
  for (const tx of unique.values()) {
    if (tx.type === 'application-call' && transferIds.has(tx.id)) continue;
    const isTransfer = tx.type === 'arc200-transfer';
    if (isTransfer && !tx.amount && realTransferIds.has(tx.id)) continue;
    const call = isTransfer ? unique.get(tx.id) : undefined;
    if (call?.type === 'application-call') {
      result.push({ ...tx, fee: call.fee, note: tx.note ?? call.note });
    } else {
      result.push(tx);
    }
  }
  return result;
};
