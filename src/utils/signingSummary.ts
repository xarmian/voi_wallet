import { AssetParams } from '@/types/wallet';
import { formatBaseUnitsToAmount } from './bigint';
import { safeDappText, stripDappText } from './dappText';
import { truncateAddress } from './truncateAddress';

export { safeDappText, stripDappText };

/**
 * The one-line summary on the signing sheet. `dapp` names the requester; with
 * none (a group the wallet built itself) the summary names no website.
 */
export function signingSummary(
  transactions: { amount?: bigint; to?: string; assetId?: bigint }[],
  currency: string | null,
  assets: Record<string, AssetParams | null>,
  dapp?: string
): string {
  const txn = transactions[0];
  if (transactions.length === 1 && txn.amount !== undefined && txn.to) {
    let amount: string;
    if (txn.assetId && txn.assetId > 0n) {
      const asset = assets[txn.assetId.toString()];
      amount = asset
        ? `${formatBaseUnitsToAmount(txn.amount, asset.decimals)} ${safeDappText(asset.unitName || `Asset #${txn.assetId}`)}`
        : `${txn.amount} base units (Asset #${txn.assetId})`;
    } else {
      amount = `${formatBaseUnitsToAmount(txn.amount, 6)} ${currency ?? '(unknown currency)'}`;
    }
    return `Send ${amount} to ${truncateAddress(txn.to)}`;
  }
  const count = `Sign ${transactions.length} transaction${transactions.length === 1 ? '' : 's'}`;
  if (dapp === undefined) return count;
  return `${count} for ${safeDappText(dapp) || 'the dApp'}`;
}
