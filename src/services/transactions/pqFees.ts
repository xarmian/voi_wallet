/**
 * Fees for post-quantum (Falcon) signers.
 *
 * Every builder fixes the fee at build time, and algosdk's per-byte estimate
 * assumes an ed25519 signature. A Falcon-signed transaction is about 3.3 KB
 * and must pay FALCON_FEE_MULTIPLIER x the network minimum fee (the signer
 * refuses less), so the fee is decided from the sender's signing route when
 * the transaction is built:
 *  - ed25519 (every route but falcon): the suggested params, unchanged;
 *  - falcon: a flat fee of base + (MULTIPLIER - 1) x minFee, where base is
 *    minFee, or perByte x (unsignedSize + Falcon public key + signature +
 *    envelope overhead) when the per-byte fee is above 0 (whichever is
 *    larger). The per-byte part needs the built transaction, so builders call
 *    applyFalconPerByteFee before they compute a group id.
 * Every Falcon-signed transaction in a group pays its own surcharge; nothing
 * is pooled. A fee the request already fixed (keyreg, appl, a dApp's
 * transaction) gets the surcharge on top, then the per-byte raise
 * (falconFeeWithSurcharge). All arithmetic is bigint.
 */
import algosdk from 'algosdk';
import type { NetworkService } from '@/services/network';
import type { NetworkId } from '@/types/network';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { FALCON_FEE_MULTIPLIER } from '@/services/secure/falcon/postQuantum';

export type SignerScheme = 'ed25519' | 'falcon';

/**
 * Bytes a Falcon signature adds to a transaction: the 1793-byte public key,
 * a compressed signature of at most 1423 bytes, and the msgpack envelope.
 */
const FALCON_SIGNATURE_BYTES = 1793n + 1423n + 64n;

/** The largest fee a transaction can carry. */
export const MAX_UINT64 = 0xffff_ffff_ffff_ffffn;

/** One read of the network's fee parameters, as bigints. */
export interface FeeQuote {
  minFee: bigint;
  /** The per-byte fee; 0n when the network charges a flat minimum. */
  perByte: bigint;
}

export interface SenderFeeParams {
  /** What the builder passes to algosdk. */
  params: algosdk.SuggestedParams;
  scheme: SignerScheme;
  quote: FeeQuote;
}

/**
 * How `sender`'s transactions are signed on `networkId` (undefined: the
 * active network), from the signer's own route resolution. A lookup error
 * propagates, so a build fails closed rather than guess a fee.
 */
export async function signerSchemeFor(
  sender: string,
  networkId?: NetworkId
): Promise<SignerScheme> {
  const route = await SecureKeyManager.resolveSigningRoute(sender, networkId);
  return route.kind === 'falcon' ? 'falcon' : 'ed25519';
}

function quoteOf(params: algosdk.SuggestedParams): FeeQuote {
  return {
    minFee: BigInt(params.minFee),
    // A flat-fee answer carries no per-byte rate.
    perByte: params.flatFee ? 0n : BigInt(params.fee),
  };
}

/** One read of the network's fee parameters, as a quote. */
export async function networkFeeQuote(
  networkService: Pick<NetworkService, 'getSuggestedParams'>
): Promise<FeeQuote> {
  return quoteOf(await networkService.getSuggestedParams());
}

/**
 * The lowest fee a Falcon-signed `txn` may carry under `quote`: the flat
 * FALCON_FEE_MULTIPLIER x minFee when the per-byte fee is 0, else the larger
 * of minFee and the per-byte cost of the signed size, plus the surcharge.
 * The one fee rule: builders apply it through applyFalconPerByteFee, and the
 * dApp request planner (pqGroupFees.ts) through falconFeeWithSurcharge, and as
 * the floor below which a Falcon slot it can't rewrite is refused.
 */
export function falconMinimumFee(
  txn: algosdk.Transaction,
  quote: FeeQuote
): bigint {
  if (quote.perByte <= 0n) return falconFlatFee(quote);
  const size = BigInt(txn.toByte().length) + FALCON_SIGNATURE_BYTES;
  const bySize = quote.perByte * size;
  const base = bySize > quote.minFee ? bySize : quote.minFee;
  return base + (FALCON_FEE_MULTIPLIER - 1n) * quote.minFee;
}

export function noteSurcharge(noteBytes: number, minFee: bigint): bigint {
  if (noteBytes <= 1024) return 0n;
  return (BigInt(noteBytes - 1024) * minFee + 9999n) / 10000n;
}

/** The flat Falcon fee before any per-byte adjustment. */
function falconFlatFee(quote: FeeQuote): bigint {
  return FALCON_FEE_MULTIPLIER * quote.minFee;
}

/**
 * The network's suggested params for a transaction `sender` signs, with the
 * scheme and fee quote the builder needs for applyFalconPerByteFee. Built on
 * the given network service; `networkId` is the same network (undefined: the
 * active one).
 */
export async function senderFeeParams(
  networkService: Pick<NetworkService, 'getSuggestedParams'>,
  sender: string,
  networkId?: NetworkId
): Promise<SenderFeeParams> {
  const [suggested, scheme] = await Promise.all([
    networkService.getSuggestedParams(),
    signerSchemeFor(sender, networkId),
  ]);
  const quote = quoteOf(suggested);
  if (scheme === 'ed25519') {
    return { params: suggested, scheme, quote };
  }
  return {
    params: { ...suggested, flatFee: true, fee: falconFlatFee(quote) },
    scheme,
    quote,
  };
}

/** senderFeeParams' params only. */
export async function suggestedParamsFor(
  networkService: Pick<NetworkService, 'getSuggestedParams'>,
  sender: string,
  networkId?: NetworkId
): Promise<algosdk.SuggestedParams> {
  return (await senderFeeParams(networkService, sender, networkId)).params;
}

/** What a Falcon signer adds to a fee the request already fixed. */
export function surchargeOf(fee: SenderFeeParams): bigint {
  return fee.scheme === 'falcon'
    ? (FALCON_FEE_MULTIPLIER - 1n) * fee.quote.minFee
    : 0n;
}

/**
 * The Falcon surcharge for a builder that already sets a flat fee:
 * (MULTIPLIER - 1) x minFee for a falcon signer, 0n otherwise.
 */
export async function falconSurcharge(
  networkService: Pick<NetworkService, 'getSuggestedParams'>,
  sender: string,
  networkId?: NetworkId
): Promise<bigint> {
  return surchargeOf(await senderFeeParams(networkService, sender, networkId));
}

/**
 * Raises a Falcon-signed transaction's fee to the per-byte base plus the
 * surcharge when the per-byte fee is above 0. Never lowers a fee; a no-op for
 * an ed25519 signer or a flat-fee network. Call it before the group id.
 */
export function applyFalconPerByteFee(
  txn: algosdk.Transaction,
  fee: SenderFeeParams
): void {
  if (fee.scheme !== 'falcon' || fee.quote.perByte <= 0n) return;
  const wanted = falconMinimumFee(txn, fee.quote);
  if (txn.fee < wanted) txn.fee = wanted;
}

/**
 * The fee for a Falcon-signed `txn` whose fee the request already fixed (a
 * dApp's transaction): the in-app keyreg and appl composition applied to it.
 * The fee plus the surcharge, (MULTIPLIER - 1) x minFee (what surchargeOf
 * adds for a falcon signer), then raised to falconMinimumFee for the
 * transaction carrying that fee, as applyFalconPerByteFee does. Never below
 * the fee plus the surcharge. A result beyond MAX_UINT64 is returned as it
 * is, for the caller to refuse.
 */
export function falconFeeWithSurcharge(
  txn: algosdk.Transaction,
  quote: FeeQuote
): bigint {
  const fee = txn.fee + (FALCON_FEE_MULTIPLIER - 1n) * quote.minFee;
  if (fee > MAX_UINT64) return fee;
  const surcharged = algosdk.decodeUnsignedTransaction(
    algosdk.encodeUnsignedTransaction(txn)
  );
  surcharged.fee = fee;
  const wanted = falconMinimumFee(surcharged, quote);
  return fee < wanted ? wanted : fee;
}

/**
 * NetworkService.estimateTransactionFee for a known sender: the flat Falcon
 * fee for a falcon signer, the constant 1000 otherwise (unchanged). An
 * explicit Number() for the number-returning API; fees are far below 2^53.
 */
export async function estimateFeeFor(
  networkService: Pick<
    NetworkService,
    'getSuggestedParams' | 'getCurrentNetworkId'
  >,
  sender: string
): Promise<number> {
  const scheme = await signerSchemeFor(
    sender,
    networkService.getCurrentNetworkId()
  );
  if (scheme === 'ed25519') return 1000;
  const quote = quoteOf(await networkService.getSuggestedParams());
  return Number(falconFlatFee(quote));
}
