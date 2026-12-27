import type algosdk from 'algosdk';

export const NETWORK_FEE_RAISED =
  'The network fee is higher than the one you reviewed. Nothing was sent.';

export function applyReviewedFee(
  txn: algosdk.Transaction,
  reviewedFee: number | undefined
): void {
  if (reviewedFee === undefined) return;
  const fee = BigInt(reviewedFee);
  if (txn.fee > fee) throw new Error(NETWORK_FEE_RAISED);
  txn.fee = fee;
}

export function isNetworkFeeRaised(error: unknown): boolean {
  return error instanceof Error && error.message.includes(NETWORK_FEE_RAISED);
}
