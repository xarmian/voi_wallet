/**
 * Réti staking rules, as the contracts apply them, for display and checks
 * before anything is built. Pure functions; all amounts are micro-ALGO
 * bigints.
 *
 * Portions adapted from Réti (https://github.com/algorandfoundation/reti),
 * Copyright (c) 2024 Algorand Foundation, MIT License. See LICENSE.reti.txt.
 */
import {
  GATING_ASSETS_CREATED_BY,
  GATING_ASSET_ID,
  GATING_CREATED_BY_NFD_ADDRESSES,
  GATING_SEGMENT_OF_NFD,
  HIGH_COMMISSION,
  MAX_POOLS_PER_STAKER,
  MAX_STAKERS_PER_POOL,
} from './abi';
import type {
  Constraints,
  PoolGlobalState,
  PoolInfo,
  PoolKey,
  Validator,
  ValidatorConfig,
} from './decode';

/**
 * The most one pool of this validator may hold: the contract's
 * getCurMaxStakePerPool, min(maxAlgoPerValidator / numPools, the validator's
 * own maximum or else the protocol's). Zero with no pools.
 */
export function maxStakePerPool(v: Validator, c: Constraints): bigint {
  const numPools = BigInt(v.pools.length);
  if (numPools === 0n) return 0n;
  const own =
    v.config.maxAlgoPerPool === 0n ? c.maxAlgoPerPool : v.config.maxAlgoPerPool;
  const share = c.maxAlgoPerValidator / numPools;
  return share < own ? share : own;
}

/** Total stake against the saturation level, in basis points. */
export function saturationBps(v: Validator, c: Constraints): bigint {
  if (c.amtConsideredSaturated === 0n) return 0n;
  return (v.state.totalAlgoStaked * 10_000n) / c.amtConsideredSaturated;
}

export type StakeBlock =
  | 'noPools'
  | 'sunsetted'
  | 'validatorCapped'
  | 'belowMinimum'
  | 'noPoolRoom'
  | 'poolSlotsFull'
  | 'gatingNotMet'
  | 'insufficientBalance';

export type StakeWarning = 'saturated' | 'sunsetScheduled' | 'highCommission';

export interface StakeCheckInput {
  validator: Validator;
  constraints: Constraints;
  /** The stake, net of any storage fee. */
  amount: bigint;
  /** The staker's pool keys (any validator). */
  stakerKeys: readonly PoolKey[];
  /** The chain's latest timestamp, in seconds. */
  nowSeconds: bigint;
  /** Undefined when not checked. */
  gatingMet?: boolean;
  /** Undefined when not known. */
  spendable?: bigint;
}

export interface StakeCheck {
  blocked?: StakeBlock;
  /** The pool the contract would choose. */
  pool?: PoolInfo;
  /** True when the stake goes to a pool the staker is already in. */
  topUp?: boolean;
  warnings: StakeWarning[];
}

/**
 * Whether a stake would be accepted, mirroring addStake and
 * findPoolForStaker: a pool the staker is already in first (no minimum),
 * else the first pool with room, at the validator's minimum.
 */
export function stakeCheck(input: StakeCheckInput): StakeCheck {
  const { validator: v, constraints: c, amount } = input;
  const warnings: StakeWarning[] = [];
  if (v.config.percentToValidator >= HIGH_COMMISSION)
    warnings.push('highCommission');
  if (v.config.sunsettingOn > 0n && v.config.sunsettingOn > input.nowSeconds)
    warnings.push('sunsetScheduled');
  if (v.state.totalAlgoStaked + amount > c.amtConsideredSaturated)
    warnings.push('saturated');

  const blocked = (reason: StakeBlock, extra: Partial<StakeCheck> = {}) => ({
    blocked: reason,
    warnings,
    ...extra,
  });
  if (v.pools.length === 0) return blocked('noPools');
  if (v.config.sunsettingOn > 0n && v.config.sunsettingOn <= input.nowSeconds)
    return blocked('sunsetted');
  if (v.state.totalAlgoStaked + amount >= c.maxAlgoPerValidator)
    return blocked('validatorCapped');

  const maxPerPool = maxStakePerPool(v, c);
  const mine = input.stakerKeys.filter((k) => k.validatorId === v.id);
  let pool: PoolInfo | undefined;
  let topUp = false;
  for (const key of mine) {
    const p = v.pools[Number(key.poolId) - 1];
    if (p && p.totalAlgoStaked + amount <= maxPerPool) {
      pool = p;
      topUp = true;
      break;
    }
  }
  if (!pool) {
    if (amount < v.config.minEntryStake) return blocked('belowMinimum');
    pool = v.pools.find((p) => p.totalAlgoStaked + amount <= maxPerPool);
    if (!pool) return blocked('noPoolRoom');
    const already = mine.some((k) => k.poolId === pool!.poolId);
    if (!already && pool.totalStakers >= MAX_STAKERS_PER_POOL)
      return blocked('noPoolRoom', { pool });
    topUp = already;
    if (!already && input.stakerKeys.length >= MAX_POOLS_PER_STAKER)
      return blocked('poolSlotsFull', { pool });
  }
  if (input.gatingMet === false)
    return blocked('gatingNotMet', { pool, topUp });
  if (input.spendable !== undefined && amount > input.spendable)
    return blocked('insufficientBalance', { pool, topUp });
  return { pool, topUp, warnings };
}

export type WithdrawCheck =
  | { ok: true }
  | { ok: false; blocked: 'exceedsBalance' | 'leavesBelowMinimum' };

/**
 * A withdrawal of `amount` (0 for all) from a pool balance: it must leave
 * nothing or at least the pool's minimum.
 */
export function withdrawCheck(
  balance: bigint,
  amount: bigint,
  minEntryStake: bigint
): WithdrawCheck {
  if (amount === 0n) return { ok: true };
  if (amount > balance) return { ok: false, blocked: 'exceedsBalance' };
  const left = balance - amount;
  if (left !== 0n && left < minEntryStake)
    return { ok: false, blocked: 'leavesBelowMinimum' };
  return { ok: true };
}

/**
 * How much of the current epoch a stake entering at `entryRound` earns, as a
 * whole percentage; null when any input is zero.
 */
export function rewardEligibilityPct(
  epochRoundLength: bigint,
  lastPayout: bigint,
  entryRound: bigint
): number | null {
  if (epochRoundLength === 0n || lastPayout === 0n || entryRound === 0n)
    return null;
  const epochStart = lastPayout - (lastPayout % epochRoundLength);
  const nextPayout = epochStart + epochRoundLength;
  if (entryRound >= nextPayout) return 0;
  const remaining = nextPayout - entryRound;
  const pct = (remaining * 100n) / epochRoundLength;
  // Bounded to 0..100 before the conversion.
  return Number(pct > 100n ? 100n : pct);
}

/**
 * The validator's APY from its pools' moving averages, weighted by stake, in
 * hundredths of a percent; null when nothing is staked or known.
 */
export function apyBps(
  v: Validator,
  pools: ReadonlyMap<string, { state: PoolGlobalState }>
): bigint | null {
  let weighted = 0n;
  let total = 0n;
  for (const p of v.pools) {
    const ewma = pools.get(p.poolAppId.toString())?.state.ewma;
    if (ewma === undefined || p.totalAlgoStaked === 0n) continue;
    weighted += ewma * p.totalAlgoStaked;
    total += p.totalAlgoStaked;
  }
  return total === 0n ? null : weighted / total;
}

export interface ValidatorBadges {
  gated: boolean;
  rewardToken: boolean;
  sunsetting: boolean;
  /** No pool has room for a new staker at the minimum. */
  full: boolean;
  /** At the hard cap: a new staker at the minimum is refused. */
  capped: boolean;
}

export function validatorBadges(
  v: Validator,
  c: Constraints,
  nowSeconds: bigint
): ValidatorBadges {
  const entry = v.config.minEntryStake;
  const capped =
    v.pools.length > 0 &&
    v.state.totalAlgoStaked + entry >= c.maxAlgoPerValidator;
  const check = stakeCheck({
    validator: v,
    constraints: c,
    amount: entry,
    stakerKeys: [],
    nowSeconds,
  });
  return {
    gated: v.config.entryGatingType !== 0n,
    rewardToken: v.config.rewardTokenId !== 0n,
    sunsetting: v.config.sunsettingOn > 0n,
    full: check.blocked === 'noPoolRoom',
    capped,
  };
}

/** Open to a new staker at the minimum: pools, room, no cap, no sunset. */
export function isOpenForStaking(
  v: Validator,
  c: Constraints,
  nowSeconds: bigint
): boolean {
  return !stakeCheck({
    validator: v,
    constraints: c,
    amount: v.config.minEntryStake,
    stakerKeys: [],
    nowSeconds,
  }).blocked;
}

/** True when payouts lag more than two epochs behind `round`. */
export function payoutsStalled(
  epochRoundLength: bigint,
  lastPayout: bigint | undefined,
  round: bigint
): boolean {
  if (lastPayout === undefined || epochRoundLength === 0n) return false;
  return round - lastPayout > 2n * epochRoundLength;
}

export type GatingRequirement =
  | { type: 'none' }
  | { type: 'assetsCreatedBy'; creator: string; minBalance: bigint }
  | { type: 'assetIds'; assetIds: readonly bigint[]; minBalance: bigint }
  | { type: 'nfdCreatorAddresses'; nfdAppId: bigint; minBalance: bigint }
  | { type: 'nfdSegment'; rootNfdAppId: bigint };

/** What a validator asks of a staker. A minimum of 0 means 1. */
export function gatingRequirement(config: ValidatorConfig): GatingRequirement {
  const minBalance =
    config.gatingAssetMinBalance === 0n ? 1n : config.gatingAssetMinBalance;
  switch (config.entryGatingType) {
    case GATING_ASSETS_CREATED_BY:
      return {
        type: 'assetsCreatedBy',
        creator: config.entryGatingAddress,
        minBalance,
      };
    case GATING_ASSET_ID:
      return {
        type: 'assetIds',
        assetIds: config.entryGatingAssets.filter((id) => id !== 0n),
        minBalance,
      };
    case GATING_CREATED_BY_NFD_ADDRESSES:
      return {
        type: 'nfdCreatorAddresses',
        nfdAppId: config.entryGatingAssets[0] ?? 0n,
        minBalance,
      };
    case GATING_SEGMENT_OF_NFD:
      return {
        type: 'nfdSegment',
        rootNfdAppId: config.entryGatingAssets[0] ?? 0n,
      };
    default:
      return { type: 'none' };
  }
}

/**
 * The asset to offer as addStake's valueToVerify: the first held asset that
 * qualifies with the minimum balance, else 0. `qualifying` lists the assets
 * created by the gate's address(es) for types 1 and 3; type 2 lists its own.
 * An NFD segment (type 4) is never picked here.
 */
export function pickValueToVerify(
  requirement: GatingRequirement,
  held: readonly { assetId: bigint; amount: bigint }[],
  qualifying: readonly bigint[] = []
): bigint {
  let ids: readonly bigint[];
  let minBalance: bigint;
  switch (requirement.type) {
    case 'assetsCreatedBy':
    case 'nfdCreatorAddresses':
      ids = qualifying;
      minBalance = requirement.minBalance;
      break;
    case 'assetIds':
      ids = requirement.assetIds;
      minBalance = requirement.minBalance;
      break;
    default:
      return 0n;
  }
  const match = held.find(
    (h) => ids.includes(h.assetId) && h.amount >= minBalance
  );
  return match?.assetId ?? 0n;
}
