/**
 * A staker's pools grouped by validator for the My stakes tab. Each pool key
 * from the staker's `sps` box is checked with verifyPool against the
 * registry's own data; one that fails is listed apart as an unrecognized
 * pool, never under a validator.
 */
import type { PoolKey, StakerInfo, Validator } from '@/services/reti/decode';
import { validatorRewards, type RewardsFigure } from '@/services/reti/history';
import type { PoolEntry } from '@/services/reti/reads';
import { verifyPool } from '@/services/reti/verify';
import type { StakesEntry } from '@/store/stakingStore';

export interface StakePool {
  key: PoolKey;
  info: StakerInfo | null;
  error?: string;
  minEntryStake?: bigint;
}

export interface StakeGroup {
  validatorId: bigint;
  validator: Validator;
  pools: StakePool[];
  /** Σ balance of the pools that could be read. */
  staked: bigint;
  /** True when any pool's entry couldn't be read. */
  partial: boolean;
  rewards: RewardsFigure;
  rewardTokenBalance: bigint;
}

export interface StakeGroups {
  groups: StakeGroup[];
  unrecognized: StakePool[];
}

export function buildStakeGroups(
  entry: StakesEntry | undefined,
  validators: readonly Validator[],
  pools: ReadonlyMap<string, PoolEntry>,
  registryAppId: bigint
): StakeGroups {
  if (!entry) return { groups: [], unrecognized: [] };
  const byId = new Map(validators.map((v) => [v.id.toString(), v]));
  const grouped = new Map<string, StakePool[]>();
  const unrecognized: StakePool[] = [];
  entry.keys.forEach((key, i) => {
    const result = entry.infos[i];
    const pool = pools.get(key.poolAppId.toString());
    const validator = byId.get(key.validatorId.toString());
    const stakePool: StakePool = {
      key,
      info: result?.ok ? result.info : null,
      error: result && !result.ok ? result.error : undefined,
      minEntryStake: pool?.state.minEntryStake,
    };
    const verified = verifyPool(key.poolAppId, key, {
      registryAppId,
      creator: pool?.creator,
      state: pool?.state,
      validator,
    });
    if (!verified.ok || !validator) {
      unrecognized.push(stakePool);
      return;
    }
    const id = key.validatorId.toString();
    grouped.set(id, [...(grouped.get(id) ?? []), stakePool]);
  });

  const groups: StakeGroup[] = [];
  for (const [id, stakePools] of grouped) {
    const validator = byId.get(id)!;
    const infos = stakePools.map((p) => p.info);
    const read = infos.filter((info): info is StakerInfo => info !== null);
    const partial = read.length !== infos.length;
    groups.push({
      validatorId: validator.id,
      validator,
      pools: stakePools,
      staked: read.reduce((sum, info) => sum + info.balance, 0n),
      partial,
      rewards: validatorRewards({
        validatorId: validator.id,
        balances: read.map((info) => info.balance),
        totalRewarded: partial ? null : read.map((info) => info.totalRewarded),
        ledger: partial ? null : entry.ledger,
        requiredRound: entry.requiredRound,
      }),
      rewardTokenBalance: read.reduce(
        (sum, info) => sum + info.rewardTokenBalance,
        0n
      ),
    });
  }
  groups.sort((a, b) =>
    a.validatorId < b.validatorId ? -1 : a.validatorId > b.validatorId ? 1 : 0
  );
  return { groups, unrecognized };
}
