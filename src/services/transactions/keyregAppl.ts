/**
 * Builds the unsigned key registration and application call transactions. The
 * review screens price with these builders and the signer signs what they
 * return, so both carry the same fee.
 */
import algosdk from 'algosdk';
import type { NetworkService } from '@/services/network';
import type { NetworkId } from '@/types/network';
import {
  applyFalconPerByteFee,
  senderFeeParams,
  surchargeOf,
  type SenderFeeParams,
} from './pqFees';
import { applyReviewedFee } from './reviewedFee';
import type { UnifiedTransactionRequest } from './unifiedSigner';

export type KeyregParams = NonNullable<
  UnifiedTransactionRequest['keyregParams']
>;
export type ApplParams = NonNullable<UnifiedTransactionRequest['applParams']>;

/** A requested fee is flat; a post-quantum signer adds its surcharge. */
function withRequestedFee(
  fee: SenderFeeParams,
  requested: number | undefined
): algosdk.SuggestedParams {
  return requested
    ? {
        ...fee.params,
        flatFee: true,
        fee: BigInt(requested) + surchargeOf(fee),
      }
    : fee.params;
}

/** `networkId` is the network of `networkService` (undefined: the active one). */
export async function buildKeyregTransaction(
  params: KeyregParams,
  networkService: Pick<NetworkService, 'getSuggestedParams'>,
  networkId?: NetworkId
): Promise<algosdk.Transaction> {
  const fee = await senderFeeParams(networkService, params.address, networkId);
  const suggestedParams = withRequestedFee(fee, params.fee);
  const note = params.note
    ? new Uint8Array(Buffer.from(params.note))
    : undefined;

  let txn: algosdk.Transaction;
  if (params.goOffline) {
    // Go offline: a keyreg with no participation fields at all. Never
    // nonParticipation: true, which is irreversible (TASK-439). Any keys
    // on the request are dropped, not forwarded.
    txn = algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
      sender: params.address,
      suggestedParams,
      note,
    });
  } else {
    // Go online with participation keys. Without them algosdk would
    // build an offline keyreg, so a request that didn't say goOffline
    // must not reach the chain as one.
    if (!params.voteKey || !params.selectionKey || !params.stateProofKey) {
      throw new Error(
        'Online key registration requires vote, selection and state proof keys'
      );
    }
    txn = algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
      sender: params.address,
      voteKey: params.voteKey,
      selectionKey: params.selectionKey,
      stateProofKey: params.stateProofKey,
      voteFirst: params.voteFirst,
      voteLast: params.voteLast,
      voteKeyDilution: params.voteKeyDilution,
      suggestedParams,
      note,
    });
  }

  applyFalconPerByteFee(txn, fee);
  applyReviewedFee(txn, params.reviewedFee);
  return txn;
}

/** `networkId` is the network of `networkService` (undefined: the active one). */
export async function buildApplTransaction(
  params: ApplParams,
  networkService: Pick<NetworkService, 'getSuggestedParams'>,
  networkId?: NetworkId
): Promise<algosdk.Transaction> {
  const fee = await senderFeeParams(
    networkService,
    params.senderAddress,
    networkId
  );
  const txn = algosdk.makeApplicationNoOpTxnFromObject({
    sender: params.senderAddress,
    appIndex: params.appId,
    appArgs: params.appArgs,
    foreignApps: params.foreignApps,
    foreignAssets: params.foreignAssets,
    accounts: params.accounts,
    boxes: params.boxes,
    suggestedParams: withRequestedFee(fee, params.fee),
    note: params.note ? new Uint8Array(Buffer.from(params.note)) : undefined,
  });

  applyFalconPerByteFee(txn, fee);
  applyReviewedFee(txn, params.reviewedFee);
  return txn;
}
