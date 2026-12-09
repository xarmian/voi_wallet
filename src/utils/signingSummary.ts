import { AssetParams } from '@/types/wallet';
import { formatBaseUnitsToAmount } from './bigint';

// Control characters, line/paragraph separators, bidi embeddings/overrides/
// isolates, and the bidi marks (LRM/RLM, ALM) that can also reorder a
// dApp-chosen name become spaces. Zero-width characters (ZWSP, ZWNJ, ZWJ, word
// joiner, BOM), which can hide text or split a lookalike, are removed.
// Full length: for text that must not be cut, such as a URL.
export function stripDappText(value: string): string {
  return value
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
      ' '
    )
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .trim();
}

// The same, cut to 60 characters, for a dApp-chosen name or label.
export function safeDappText(value: string): string {
  return stripDappText(value).slice(0, 60);
}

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
    return `Send ${amount} to ${txn.to.slice(0, 4)}…${txn.to.slice(-4)}`;
  }
  const count = `Sign ${transactions.length} transaction${transactions.length === 1 ? '' : 's'}`;
  if (dapp === undefined) return count;
  return `${count} for ${safeDappText(dapp) || 'the dApp'}`;
}
