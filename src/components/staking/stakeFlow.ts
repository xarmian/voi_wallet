/**
 * What the Stake and Withdraw screens say before anything is built: why a
 * button is blocked, the most that can be staked now, and the largest
 * amount the balance allows. Pure; amounts are micro-ALGO bigints.
 */
import {
  MAX_POOLS_PER_STAKER,
  MAX_STAKERS_PER_POOL,
} from '@/services/reti/abi';
import type { Constraints, PoolKey, Validator } from '@/services/reti/decode';
import { SIM_FEE_HEADROOM } from '@/services/reti/groups';
import {
  maxStakePerPool,
  type GatingRequirement,
  type StakeBlock,
} from '@/services/reti/rules';
import type { NfdCheckStatus } from './hooks';
import type { SigningRoute } from '@/services/secure/keyManager';
import { AccountType } from '@/types/wallet';

/** A stake block, or an NFD segment requirement not checked yet. */
export type StakeButtonBlock = StakeBlock | 'gatingUnchecked';

export interface BlockTextContext {
  validator: Validator;
  constraints: Constraints;
  stakerKeys: readonly PoolKey[];
  /** Micro-ALGO as text with the unit. */
  format: (microAlgo: bigint) => string;
}

/**
 * The most that can be staked with this validator now: the best room left
 * in a pool the staker may enter (one they are in, or one with fewer than
 * 200 stakers while they hold fewer than 6 pools), under the hard cap.
 */
export function maxStakeNow(
  validator: Validator,
  constraints: Constraints,
  stakerKeys: readonly PoolKey[]
): bigint {
  const perPool = maxStakePerPool(validator, constraints);
  const mine = new Set(
    stakerKeys
      .filter((k) => k.validatorId === validator.id)
      .map((k) => k.poolId.toString())
  );
  const slotsLeft = stakerKeys.length < MAX_POOLS_PER_STAKER;
  let best = 0n;
  for (const pool of validator.pools) {
    const member = mine.has(pool.poolId.toString());
    if (!member && (!slotsLeft || pool.totalStakers >= MAX_STAKERS_PER_POOL))
      continue;
    const room = perPool - pool.totalAlgoStaked;
    if (room > best) best = room;
  }
  // The contract needs total + amount to stay strictly below the cap.
  const cap =
    constraints.maxAlgoPerValidator - validator.state.totalAlgoStaked - 1n;
  const most = best < cap ? best : cap;
  return most > 0n ? most : 0n;
}

/**
 * Why Stake is blocked: the rules' block, else an NFD segment requirement
 * whose check (a request the person must ask for) hasn't found a segment.
 */
export function stakeButtonBlock(
  block: StakeBlock | undefined,
  requirementType: GatingRequirement['type'] | undefined,
  nfdStatus: NfdCheckStatus
): StakeButtonBlock | undefined {
  if (block) return block;
  if (requirementType !== 'nfdSegment' || nfdStatus === 'met') return undefined;
  return nfdStatus === 'notMet' ? 'gatingNotMet' : 'gatingUnchecked';
}

export function stakeBlockText(
  block: StakeButtonBlock,
  ctx: BlockTextContext
): string {
  const maxNow = () =>
    ` Max you can stake now: ${ctx.format(
      maxStakeNow(ctx.validator, ctx.constraints, ctx.stakerKeys)
    )}.`;
  switch (block) {
    case 'noPools':
      return 'This validator has no pools yet.';
    case 'sunsetted':
      return 'This validator is no longer taking stake.';
    case 'validatorCapped':
      return `This validator has reached its stake limit.${maxNow()}`;
    case 'belowMinimum':
      return `The minimum stake here is ${ctx.format(
        ctx.validator.config.minEntryStake
      )}.`;
    case 'noPoolRoom':
      return `No pool has room for this amount.${maxNow()}`;
    case 'poolSlotsFull':
      return `This account is already in ${MAX_POOLS_PER_STAKER} pools, the most Réti allows.`;
    case 'gatingNotMet':
      return "This account doesn't meet the validator's entry requirement.";
    case 'gatingUnchecked':
      return 'Check eligibility first. This validator asks for a segment of an NFD.';
    case 'insufficientBalance':
      return 'The balance is too low for this amount.';
  }
}

export function withdrawBlockText(
  block: 'exceedsBalance' | 'leavesBelowMinimum',
  minEntryStake: bigint,
  format: (microAlgo: bigint) => string
): string {
  return block === 'leavesBelowMinimum'
    ? `Leave at least ${format(minEntryStake)} or withdraw all.`
    : 'That is more than this pool holds for you.';
}

/** Minimum balance one asset opt-in adds to an account, in micro-ALGO. */
export const ASSET_OPT_IN_MIN_BALANCE = 100_000n;

/**
 * The largest stake the balance allows: spendable, less the fee headroom a
 * build may need, the group's fees, any storage fee and, when the group
 * opts in to the reward token, the minimum balance that opt-in adds. Never
 * below 0.
 */
export function maxStakeable(input: {
  spendable: bigint;
  fees: bigint;
  storageFee: bigint;
  optIn?: boolean;
}): bigint {
  const left =
    input.spendable -
    SIM_FEE_HEADROOM -
    input.fees -
    input.storageFee -
    (input.optIn ? ASSET_OPT_IN_MIN_BALANCE : 0n);
  return left > 0n ? left : 0n;
}

const AIRGAP_STAKING_COPY =
  "Staking isn't available for air-gapped accounts yet.";

/**
 * Why this account can't sign a staking group here, or null when it can.
 * Software, post-quantum and Ledger signers sign these groups. An air-gapped
 * (remote) account signs only through QR codes, which this flow doesn't
 * offer, so every one is refused before anything is built, rekeyed or not,
 * and so is any account rekeyed to one; nor can an air-gapped signer make a
 * post-quantum signature.
 */
export function signerBlockReason(
  accountType: AccountType | string | undefined,
  route: SigningRoute
): string | null {
  if (route.kind === 'unavailable') return route.reason;
  if (route.kind === 'remote-signer') return AIRGAP_STAKING_COPY;
  if (accountType !== AccountType.REMOTE_SIGNER) return null;
  if (route.kind === 'falcon')
    return "The airgap signer can't make a post-quantum signature.";
  // The signer refuses an air-gapped sender whatever key it is rekeyed to.
  return AIRGAP_STAKING_COPY;
}
