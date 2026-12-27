import type { indexerModels } from 'algosdk';
import type { TransactionInfo } from '@/types/wallet';

export function assetTransfers(
  outer: indexerModels.Transaction,
  address: string,
  assetId: number
): TransactionInfo[] {
  const rows: TransactionInfo[] = [];
  const metadata = {
    id: outer.id ?? '',
    fee: outer.fee ?? 0,
    timestamp: outer.roundTime ? outer.roundTime * 1000 : Date.now(),
    note:
      outer.note instanceof Uint8Array
        ? new TextDecoder().decode(outer.note)
        : undefined,
    confirmedRound: outer.confirmedRound,
  };

  function visit(txn: indexerModels.Transaction, innerPath?: string) {
    const payment =
      assetId === 0 && txn.txType === 'pay'
        ? txn.paymentTransaction
        : undefined;
    const asset =
      assetId !== 0 &&
      txn.txType === 'axfer' &&
      Number(txn.assetTransferTransaction?.assetId) === assetId
        ? txn.assetTransferTransaction
        : undefined;
    const transfer = payment ?? asset;
    if (transfer) {
      const from = asset?.sender ?? txn.sender;
      const to = transfer.receiver;
      const closeTo = payment?.closeRemainderTo ?? asset?.closeTo;
      const participant = address === from || address === to;
      if (!innerPath || participant || address === closeTo) {
        const closeAmount = BigInt(transfer.closeAmount ?? 0);
        const closeOnly = !participant && address === closeTo;
        let amount = BigInt(transfer.amount);
        if (closeOnly) amount = closeAmount;
        else if (closeTo === to) amount += closeAmount;

        rows.push({
          ...metadata,
          ...(innerPath && { innerPath }),
          from,
          to: closeOnly ? address : to,
          amount,
          ...(payment
            ? { type: 'payment' as const }
            : { type: 'asset-transfer' as const, assetId }),
        });
      }
    }

    txn.innerTxns?.forEach((child, index) => {
      visit(child, innerPath ? `${innerPath}.${index}` : String(index));
    });
  }

  visit(outer);
  return rows;
}
