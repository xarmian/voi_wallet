/**
 * What the wallet's own group builders share: the validity window, the review
 * time, and settling the fees together with the group id.
 */
import algosdk from 'algosdk';

/**
 * The validity window of a built group, in rounds. A staking pool reads
 * blocks[firstValid - 11] when it rolls its bin over, and the AVM allows a
 * block read only for rounds after lastValid - 1002, so the window must stay
 * under 991 rounds. 200 is what Réti's own client uses for addStake.
 */
export const MAX_VALIDITY_ROUNDS = 200n;
/**
 * How long a built group stays registered for review and signing: well
 * inside MAX_VALIDITY_ROUNDS (about 9 minutes at Algorand's block time), so
 * a review left open lapses before its group can no longer be sent.
 */
export const GROUP_REVIEW_TTL_MS = 5 * 60 * 1000;

/** Params with the validity window cut to MAX_VALIDITY_ROUNDS. */
export function windowed(
  params: algosdk.SuggestedParams
): algosdk.SuggestedParams {
  const first = BigInt(params.firstValid);
  const last = BigInt(params.lastValid);
  const cap = first + MAX_VALIDITY_ROUNDS;
  return { ...params, lastValid: last < cap ? last : cap };
}

/** Give `txns` the group id of what they hold now. */
export function regroup(txns: algosdk.Transaction[]): void {
  for (const txn of txns) txn.group = undefined;
  algosdk.assignGroupID(txns);
}

/**
 * Settle the fees and the group id, which depend on each other when the
 * network charges by size. `raiseFee` raises a transaction's fee to what it
 * must pay as it stands, and never lowers it. False if they don't settle.
 */
export function settleGroup(
  txns: algosdk.Transaction[],
  raiseFee: (txn: algosdk.Transaction) => void
): boolean {
  for (let pass = 0; ; pass++) {
    regroup(txns);
    let raised = false;
    for (const txn of txns) {
      const before = txn.fee;
      raiseFee(txn);
      raised ||= txn.fee !== before;
    }
    if (!raised) return true;
    if (pass >= 3) return false;
  }
}

/**
 * Whether two byte arrays hold the same bytes. Not `Buffer.equals`: the app's
 * Buffer throws when it is given a plain Uint8Array, which Node's accepts.
 */
export const sameBytes = (a: Uint8Array | undefined, b: Uint8Array): boolean =>
  !!a && a.length === b.length && a.every((byte, i) => byte === b[i]);

/** Whether every transaction carries the group id of exactly `txns`. */
export function isOneGroup(txns: readonly algosdk.Transaction[]): boolean {
  const copies = txns.map((txn) =>
    algosdk.decodeUnsignedTransaction(algosdk.encodeUnsignedTransaction(txn))
  );
  for (const copy of copies) copy.group = undefined;
  const groupId = algosdk.computeGroupID(copies);
  return txns.every(({ group }) => sameBytes(group, groupId));
}

export function assertSignedGroup(
  { transactions, auth }: { transactions: readonly string[]; auth: string },
  signed: readonly Uint8Array[],
  message: string
): void {
  if (signed.length !== transactions.length) throw new Error(message);
  for (const [i, blob] of signed.entries()) {
    const { txn, sig, pqsig, sgnr } = algosdk.decodeSignedTransaction(blob);
    const unsigned = algosdk.encodeUnsignedTransaction(txn);
    if (
      algosdk.bytesToBase64(unsigned) !== transactions[i] ||
      // The signer is named only when it isn't the sender.
      (sgnr ?? txn.sender).toString() !== auth ||
      !(sig ?? pqsig)
    )
      throw new Error(message);
  }
}
