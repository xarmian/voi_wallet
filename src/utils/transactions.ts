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

/**
 * Deduplicate a list of transactions by their unique identifier.
 * Falls back to a composite key when id is missing to reduce duplication risk.
 */
export const dedupeTransactions = (
  transactions: TransactionInfo[]
): TransactionInfo[] => {
  const seen = new Set<string>();
  const result: TransactionInfo[] = [];

  for (const tx of transactions) {
    const fallbackKey = `${tx.assetId ?? 'na'}-${tx.timestamp ?? 'na'}-${tx.from ?? 'na'}-${tx.to ?? 'na'}-${tx.amount ?? 'na'}`;
    const key = tx.id || fallbackKey;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    result.push(tx);
  }

  return result;
};
