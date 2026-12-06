/**
 * Post-quantum fees for a dApp request.
 *
 * A dApp builds its transactions with ed25519 fees. A Falcon signature costs
 * FALCON_FEE_MULTIPLIER x the network minimum fee, the network sums fees
 * across a group, and a dApp's fee may already carry other costs (fees pooled
 * from other members, or an app call's inner-transaction fees) that the
 * wallet can't tell apart. So the surcharge goes on top of the dApp's fee, as
 * for the in-app keyreg and app-call paths (falconFeeWithSurcharge, pqFees.ts).
 * This plans it from the request's own bytes:
 *  - a Falcon slot the wallet can rewrite (every member of its group is
 *    signed here, and for a grouped slot the group id verifies over the
 *    request's members): its fee becomes falconFeeWithSurcharge, and its
 *    group id is recomputed. Adjusted;
 *  - a Falcon slot the wallet can't rewrite (another signer or a pre-signed
 *    member, an incomplete group, an unreadable entry): at or above
 *    falconMinimumFee it is signed as the dApp sent it; below it, blocked;
 *  - a new fee beyond a uint64: blocked.
 * Unchanged when no Falcon slot is rewritten and none blocks.
 *
 * Only fees and group ids change, a fee is never lowered, and the count and
 * order of transactions never change. Pure: the review screen and the signer
 * run it on the same inputs and must get the same bytes. All fees are bigint.
 */
import algosdk from 'algosdk';
import type { WalletTransaction } from '@/services/walletconnect/types';
import {
  falconFeeWithSurcharge,
  falconMinimumFee,
  MAX_UINT64,
  type FeeQuote,
} from './pqFees';

/** One request entry, index-aligned with the request. */
export interface FeePlanSlot {
  /** This wallet signs the entry. */
  signs: boolean;
  /** It signs it with a Falcon (post-quantum) key. */
  falcon: boolean;
}

export type PostQuantumFeeBlockReason =
  /** Another signer signs part of the group, or a member is pre-signed. */
  | 'other-signer'
  /** The request doesn't hold the whole group the group id names. */
  | 'incomplete-group'
  /** The new fee is beyond a uint64. */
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
      /** The request with the new fees; untouched entries are the same objects. */
      transactions: WalletTransaction[];
      adjustments: FeeAdjustment[];
      /** Indexes whose group id changed. */
      regrouped: number[];
    }
  | {
      kind: 'blocked';
      reason: PostQuantumFeeBlockReason;
      /**
       * The Falcon slots that block: below falconMinimumFee in a group the
       * wallet can't rewrite, or whose new fee is beyond a uint64.
       */
      slots: number[];
    };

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

  // 3. Decode, and find the Falcon slots. An entry that decodes only as a
  // signed transaction is never signed here, whatever its slot says: it is
  // returned as it is, and never rewritten.
  const entries = transactions.map(decodeEntry);
  const decoded = entries.map((e) => e?.txn ?? null);
  const signs = (i: number) => !!slots[i]?.signs && !entries[i]?.preSigned;
  const isFalcon = (i: number) => signs(i) && !!slots[i]?.falcon;
  const belowFloor = (i: number) => {
    const txn = decoded[i];
    return !txn || txn.fee < falconMinimumFee(txn, quote);
  };

  // 4. An entry that can't be decoded can't be placed in a group, so no
  // group can be rewritten: a Falcon slot below its floor blocks, one at or
  // above it is signed as it is.
  if (decoded.some((txn) => txn === null)) {
    const low = transactions
      .map((_, i) => i)
      .filter((i) => isFalcon(i) && belowFloor(i));
    return low.length === 0
      ? { kind: 'unchanged' }
      : { kind: 'blocked', reason: 'unreadable', slots: low };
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

  // 5. Each group with a Falcon slot: rewritten when it is ours and whole,
  // otherwise its Falcon slots must already be at their floor.
  const blockedAt = new Map<number, PostQuantumFeeBlockReason>();
  const targets = new Map<number, bigint>();
  const rewritten: string[] = [];
  for (const [key, members] of partitions) {
    const falconMembers = members.filter(isFalcon);
    if (falconMembers.length === 0) continue;
    let reason: PostQuantumFeeBlockReason | null = null;
    if (!members.every((i) => signs(i))) {
      reason = 'other-signer';
    } else if (!key.startsWith('solo:')) {
      const group = recomputedGroup(members.map((i) => txns[i]));
      if (!group || !sameBytes(group, txns[members[0]].group!)) {
        reason = 'incomplete-group';
      }
    }
    let rewrites = false;
    for (const i of falconMembers) {
      if (reason) {
        if (belowFloor(i)) blockedAt.set(i, reason);
        continue;
      }
      const target = falconFeeWithSurcharge(txns[i], quote);
      if (target > MAX_UINT64) {
        blockedAt.set(i, 'fee-overflow');
      } else if (target > txns[i].fee) {
        targets.set(i, target);
        rewrites = true;
      }
    }
    if (rewrites) rewritten.push(key);
  }
  if (blockedAt.size > 0) {
    const blocking = [...blockedAt.keys()].sort((a, b) => a - b);
    return {
      kind: 'blocked',
      reason: blockedAt.get(blocking[0])!,
      slots: blocking,
    };
  }
  if (rewritten.length === 0) {
    return { kind: 'unchanged' };
  }

  // 6. Set the new Falcon fees on copies, then regroup the rewritten groups.
  const out: WalletTransaction[] = [...transactions];
  const adjustments: FeeAdjustment[] = [];
  const regrouped: number[] = [];
  for (const key of rewritten) {
    const members = partitions.get(key)!;
    const copies = members.map((i) => clone(txns[i]));
    members.forEach((i, m) => {
      const target = targets.get(i);
      if (target !== undefined) {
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

/**
 * The entry decodes only as a signed transaction: it is passed through, never
 * signed here.
 */
export function isPreSignedEntry(entry: WalletTransaction): boolean {
  return decodeEntry(entry)?.preSigned === true;
}
