import algosdk from 'algosdk';
import type { NetworkId } from '@/types/network';

/** What the review showed for one entry, index-aligned with the request. */
export interface ReviewedEntry {
  /** This wallet signs the entry: it is neither pre-signed nor declined. */
  signs: boolean;
  /** The amount exactly as the review showed it, when the entry has one. */
  amount?: string;
}

export interface SignedEntry {
  typeLabel: string;
  amount?: string;
  /** Computed from the signed bytes; null when they can't be read. */
  txId: string | null;
}

export interface SignedSummary {
  networkId: NetworkId;
  /** The entries this wallet signed, in request order. */
  entries: SignedEntry[];
  /** Every entry in the request, including those this wallet didn't sign. */
  total: number;
}

const TYPE_LABELS: Record<string, string> = {
  pay: 'Payment',
  axfer: 'Asset transfer',
  appl: 'App call',
  acfg: 'Asset config',
  afrz: 'Asset freeze',
  keyreg: 'Key registration',
};

function describeSigned(entry: unknown): {
  typeLabel: string;
  txId: string | null;
} {
  try {
    const bytes =
      entry instanceof Uint8Array
        ? entry
        : typeof entry === 'string'
          ? new Uint8Array(Buffer.from(entry, 'base64'))
          : null;
    if (!bytes) throw new Error('unreadable entry');
    // The id comes from the bytes returned to the dApp, never from the
    // request: a post-quantum fee adjustment changes them.
    const { txn } = algosdk.decodeSignedTransaction(bytes);
    const type = String(txn.type);
    return { typeLabel: TYPE_LABELS[type] ?? type, txId: txn.txID() };
  } catch {
    return { typeLabel: 'Transaction', txId: null };
  }
}

/**
 * What a signed answer contains, for the result shown once it reached the
 * dApp. Entry i is listed when the answer carries it and the review, index-
 * aligned with the answer, showed this wallet signing it. Without an aligned
 * review no entry is known to be this wallet's (a pre-signed passthrough
 * looks the same), so none is listed; `total` still counts them all.
 * Never throws.
 */
export function buildSignedSummary({
  signed,
  reviewed,
  networkId,
}: {
  signed: unknown;
  reviewed?: unknown;
  networkId: NetworkId;
}): SignedSummary {
  const list: unknown[] = Array.isArray(signed) ? signed : [];
  const entries: SignedEntry[] = [];
  try {
    if (!Array.isArray(reviewed) || reviewed.length !== list.length)
      return { networkId, entries, total: list.length };
    const review = reviewed as Partial<ReviewedEntry>[];
    list.forEach((entry, index) => {
      if (entry === null || entry === undefined) return;
      const shown = review[index];
      if (shown?.signs !== true) return;
      const amount =
        typeof shown?.amount === 'string' && shown.amount !== ''
          ? shown.amount
          : undefined;
      entries.push({ ...describeSigned(entry), ...(amount && { amount }) });
    });
  } catch {
    // A malformed review lists what was read so far.
  }
  return { networkId, entries, total: list.length };
}
