/**
 * Pool membership: an app is one of the registry's pools only when the
 * registry created it, it names the registry and the validator and pool it
 * belongs to, and that validator's box lists it in that slot.
 */
import algosdk from 'algosdk';
import type { PoolGlobalState, Validator } from './decode';

export interface PoolVerificationSource {
  registryAppId: bigint;
  /** The app's creator, as algod reports it. */
  creator?: string;
  state?: PoolGlobalState;
  /** The validator's box, decoded. */
  validator?: Validator;
}

export type PoolVerification =
  | { ok: true }
  | {
      ok: false;
      reason:
        'creator' | 'creatorApp' | 'validatorId' | 'poolId' | 'validatorBox';
    };

export function verifyPool(
  poolAppId: bigint,
  key: { validatorId: bigint; poolId: bigint },
  src: PoolVerificationSource
): PoolVerification {
  const registryAddress = algosdk
    .getApplicationAddress(src.registryAppId)
    .toString();
  if (!src.creator || src.creator !== registryAddress)
    return { ok: false, reason: 'creator' };
  if (src.state?.creatorApp !== src.registryAppId)
    return { ok: false, reason: 'creatorApp' };
  if (src.state.validatorId !== key.validatorId)
    return { ok: false, reason: 'validatorId' };
  if (src.state.poolId !== key.poolId) return { ok: false, reason: 'poolId' };
  const slot =
    src.validator && src.validator.id === key.validatorId && key.poolId > 0n
      ? src.validator.pools[Number(key.poolId) - 1]
      : undefined;
  if (slot?.poolAppId !== poolAppId)
    return { ok: false, reason: 'validatorBox' };
  return { ok: true };
}
