/**
 * Post-quantum fees for a dApp request.
 *
 * A dApp builds its transactions with ed25519 fees, but a Falcon signature
 * needs at least falconMinimumFee (pqFees.ts, the one fee rule). This plans,
 * from the request's own bytes, whether each Falcon-signed transaction can
 * carry its floor:
 *  - no Falcon slot is below its floor: unchanged, the bytes are signed as
 *    the dApp sent them;
 *  - every member of each affected group is signed here, and the group id
 *    verifies over the request's members: adjusted, the low Falcon fees are
 *    raised and the group id recomputed;
 *  - otherwise: blocked, nothing is signed.
 *
 * Each Falcon-signed transaction carries its own floor; nothing is pooled.
 * Only fees and group ids change, a fee is never lowered, and the count and
 * order of transactions never change. Pure: the review screen and the signer
 * run it on the same inputs and must get the same bytes. All fees are bigint.
 */
import algosdk from 'algosdk';
import type { WalletTransaction } from '@/services/walletconnect/types';
import { falconMinimumFee, type FeeQuote } from './pqFees';

/** One request entry, index-aligned with the request. */
export interface FeePlanSlot {
  /** This wallet signs the entry. */
  signs: boolean;
  /** It signs it with a Falcon (post-quantum) key. */
  falcon: boolean;
}

export type PostQuantumFeeBlockReason =
  /** Another signer signs part of an affected group. */
  | 'other-signer'
  /** The request doesn't hold the whole group the group id names. */
  | 'incomplete-group'
  /** The fee needed is beyond a uint64. */
  | 'fee-overflow'
  /** Part of the request can't be decoded, so its groups can't be told. */
  | 'unreadable';

export interface FeeAdjustment {
  index: number;
  requestedFee: bigint;
  adjustedFee: bigint;
}

export type PostQuantumFeePlan =
  | { kind: 'unchanged' }
  | {
      kind: 'adjusted';
      /** The request with the raised fees; untouched entries are the same objects. */
      transactions: WalletTransaction[];
      adjustments: FeeAdjustment[];
      /** Indexes whose group id changed. */
      regrouped: number[];
    }
  | {
      kind: 'blocked';
      reason: PostQuantumFeeBlockReason;
      /** The Falcon slots below their floor. */
      slots: number[];
    };

const MAX_UINT64 = 0xffff_ffff_ffff_ffffn;

function decodeEntry(
  entry: WalletTransaction
): { txn: algosdk.Transaction; preSigned: boolean } | null {
  let bytes: Uint8Array;
  try {
    bytes = Buffer.from(entry.txn, 'base64');
  } catch {
    return null;
  }
  try {
    return { txn: algosdk.decodeUnsignedTransaction(bytes), preSigned: false };
  } catch {
    // Not unsigned: a pre-signed entry still names its group.
  }
  try {
    return { txn: algosdk.decodeSignedTransaction(bytes).txn, preSigned: true };
  } catch {
    return null;
  }
}

const clone = (txn: algosdk.Transaction): algosdk.Transaction =>
  algosdk.decodeUnsignedTransaction(algosdk.encodeUnsignedTransaction(txn));

const hasGroup = (txn: algosdk.Transaction): boolean =>
  !!txn.group && txn.group.length > 0 && txn.group.some((b) => b !== 0);

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The group id over `members` as they are, or null when it can't be made. */
function recomputedGroup(
  members: readonly algosdk.Transaction[]
): Uint8Array | null {
  try {
    const copies = members.map((t) => {
      const c = clone(t);
      c.group = undefined;
      return c;
    });
    return algosdk.computeGroupID(copies);
  } catch {
    return null;
  }
}

export function planPostQuantumFees(input: {
  transactions: readonly WalletTransaction[];
  slots: readonly FeePlanSlot[];
  quote: FeeQuote | null;
}): PostQuantumFeePlan {
  const { transactions, slots, quote } = input;

  // 1. No Falcon signer: nothing to plan and no quote needed.
  if (!transactions.some((_, i) => !!slots[i]?.signs && !!slots[i]?.falcon)) {
    return { kind: 'unchanged' };
  }
  // 2. A Falcon signer without a quote is a caller error.
  if (!quote) {
    throw new Error('A post-quantum fee plan needs a fee quote');
  }

  // 3. Decode, and find the Falcon slots below their floor. An entry that
  // decodes only as a signed transaction is never signed here, whatever its
  // slot says: it is returned as it is, and never rewritten.
  const entries = transactions.map(decodeEntry);
  const decoded = entries.map((e) => e?.txn ?? null);
  const signs = (i: number) => !!slots[i]?.signs && !entries[i]?.preSigned;
  const isFalcon = (i: number) => signs(i) && !!slots[i]?.falcon;
  const targets = new Map<number, bigint>();
  const needing: number[] = [];
  for (let i = 0; i < transactions.length; i++) {
    if (!isFalcon(i)) continue;
    const txn = decoded[i];
    if (!txn) {
      needing.push(i);
      continue;
    }
    const target = falconMinimumFee(txn, quote);
    targets.set(i, target);
    if (txn.fee < target) needing.push(i);
  }
  if (needing.length === 0) {
    return { kind: 'unchanged' };
  }

  // 4. Group the slots; an undecodable slot can't be placed in a group.
  if (decoded.some((txn) => txn === null)) {
    return { kind: 'blocked', reason: 'unreadable', slots: needing };
  }
  const txns = decoded as algosdk.Transaction[];
  const partitionOf = (i: number) =>
    hasGroup(txns[i])
      ? Buffer.from(txns[i].group!).toString('hex')
      : `solo:${i}`;
  const partitions = new Map<string, number[]>();
  for (let i = 0; i < txns.length; i++) {
    const key = partitionOf(i);
    partitions.set(key, [...(partitions.get(key) ?? []), i]);
  }

  // 5. Every partition holding a slot below its floor must be ours, whole,
  // and its fees representable.
  const blockedAt = new Map<number, PostQuantumFeeBlockReason>();
  const affected = new Set<string>();
  for (const index of needing) affected.add(partitionOf(index));
  for (const key of affected) {
    const members = partitions.get(key)!;
    const low = members.filter((i) => needing.includes(i));
    let reason: PostQuantumFeeBlockReason | null = null;
    if (!members.every((i) => signs(i))) {
      reason = 'other-signer';
    } else if (!key.startsWith('solo:')) {
      const group = recomputedGroup(members.map((i) => txns[i]));
      if (!group || !sameBytes(group, txns[members[0]].group!)) {
        reason = 'incomplete-group';
      }
    }
    for (const i of low) {
      const slotReason =
        reason ?? (targets.get(i)! > MAX_UINT64 ? 'fee-overflow' : null);
      if (slotReason) blockedAt.set(i, slotReason);
    }
  }
  if (blockedAt.size > 0) {
    const first = Math.min(...blockedAt.keys());
    return { kind: 'blocked', reason: blockedAt.get(first)!, slots: needing };
  }

  // 6. Raise the low Falcon fees on copies, then regroup the affected groups.
  const out: WalletTransaction[] = [...transactions];
  const adjustments: FeeAdjustment[] = [];
  const regrouped: number[] = [];
  for (const key of affected) {
    const members = partitions.get(key)!;
    const copies = members.map((i) => clone(txns[i]));
    members.forEach((i, m) => {
      const target = targets.get(i);
      if (isFalcon(i) && target !== undefined && copies[m].fee < target) {
        adjustments.push({
          index: i,
          requestedFee: txns[i].fee,
          adjustedFee: target,
        });
        copies[m].fee = target;
      }
    });
    if (!key.startsWith('solo:')) {
      for (const c of copies) c.group = undefined;
      algosdk.assignGroupID(copies);
      regrouped.push(...members);
    }
    members.forEach((i, m) => {
      out[i] = {
        ...transactions[i],
        txn: Buffer.from(algosdk.encodeUnsignedTransaction(copies[m])).toString(
          'base64'
        ),
      };
    });
  }
  adjustments.sort((a, b) => a.index - b.index);
  regrouped.sort((a, b) => a - b);
  return { kind: 'adjusted', transactions: out, adjustments, regrouped };
}
