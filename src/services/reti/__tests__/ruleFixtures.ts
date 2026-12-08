import type {
  Constraints,
  PoolKey,
  Validator,
  ValidatorConfig,
} from '../decode';

export const ALGO = 1_000_000n;

export const constraints: Constraints = {
  epochPayoutRoundsMin: 1n,
  epochPayoutRoundsMax: 1_000_000n,
  minPctToValidatorWFourDecimals: 0n,
  maxPctToValidatorWFourDecimals: 1_000_000n,
  minEntryStake: ALGO,
  maxAlgoPerPool: 70_000_000n * ALGO,
  maxAlgoPerValidator: 300_000_000n * ALGO,
  amtConsideredSaturated: 200_000_000n * ALGO,
  maxNodes: 8n,
  maxPoolsPerNode: 3n,
  maxStakersPerPool: 200n,
};

export function validatorWith(
  pools: [staked: bigint, stakers?: bigint][],
  config: Partial<ValidatorConfig> = {},
  id = 7n
): Validator {
  const total = pools.reduce((sum, [staked]) => sum + staked, 0n);
  return {
    id,
    config: {
      id,
      owner: 'OWNER',
      manager: 'MANAGER',
      nfdForInfo: 0n,
      entryGatingType: 0n,
      entryGatingAddress: 'GATE',
      entryGatingAssets: [0n, 0n, 0n, 0n],
      gatingAssetMinBalance: 0n,
      rewardTokenId: 0n,
      rewardPerPayout: 0n,
      epochRoundLength: 1000n,
      percentToValidator: 50_000n,
      validatorCommissionAddress: 'COMMISSION',
      minEntryStake: 1000n * ALGO,
      maxAlgoPerPool: 0n,
      poolsPerNode: 3n,
      sunsettingOn: 0n,
      sunsettingTo: 0n,
      ...config,
    },
    state: {
      numPools: BigInt(pools.length),
      totalStakers: pools.reduce((sum, [, n]) => sum + (n ?? 1n), 0n),
      totalAlgoStaked: total,
      rewardTokenHeldBack: 0n,
    },
    pools: pools.map(([staked, stakers], i) => ({
      poolId: BigInt(i + 1),
      poolAppId: 1000n + BigInt(i),
      totalStakers: stakers ?? 1n,
      totalAlgoStaked: staked,
    })),
  };
}

export const keyFor = (validator: Validator, poolId: bigint): PoolKey => ({
  validatorId: validator.id,
  poolId,
  poolAppId: 1000n + poolId - 1n,
});
