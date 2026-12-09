import { AssetParams } from '@/types/wallet';
import { formatBaseUnitsToAmount } from './bigint';

// Control characters, line/paragraph separators, bidi embeddings/overrides/
// isolates, and the bidi marks (LRM/RLM, ALM) that can also reorder a
// dApp-chosen name become spaces.
const TO_SPACE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

// The rest of Unicode's default-ignorable code points (zero-width characters,
// soft hyphen, fillers, variation selectors, invisible operators, tags), which
// render as nothing and can hide text or split a lookalike, are removed. The
// supplementary ranges are written as surrogate pairs, so no `u` flag is needed.
const REMOVED = new RegExp(
  [
    '[\\u00ad\\u034f\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u200b-\\u200d',
    '\\u2060-\\u2065\\u206a-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\uffa0',
    '\\ufff0-\\ufff8]',
    '|\\ud82f[\\udca0-\\udca3]', // U+1BCA0-1BCA3 shorthand format controls
    '|\\ud834[\\udd73-\\udd7a]', // U+1D173-1D17A musical format controls
    '|[\\udb40-\\udb43][\\udc00-\\udfff]', // U+E0000-E0FFF tags, selectors
  ].join(''),
  'g'
);

// Full length: for text that must not be cut, such as a URL. A value that is
// not a string (a malformed dApp payload) reads as empty.
export function stripDappText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(TO_SPACE, ' ').replace(REMOVED, '').trim();
}

// The same, cut to 60 characters, for a dApp-chosen name or label.
export function safeDappText(value: unknown): string {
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
