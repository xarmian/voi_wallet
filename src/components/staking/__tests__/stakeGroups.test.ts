import algosdk from 'algosdk';
import { validatorWith } from '@/services/reti/__tests__/ruleFixtures';
import type { StakesEntry } from '@/store/stakingStore';
import { buildStakeGroups } from '../stakeGroups';

const REGISTRY = 2714516089n;
const REGISTRY_ADDRESS = algosdk.getApplicationAddress(REGISTRY).toString();

const v7 = validatorWith([[100n], [100n]], {}, 7n);
const pools = new Map([
  [
    '1000',
    {
      creator: REGISTRY_ADDRESS,
      state: {
        creatorApp: REGISTRY,
        validatorId: 7n,
        poolId: 1n,
        minEntryStake: 5n,
      },
    },
  ],
  [
    '1001',
    {
      creator: REGISTRY_ADDRESS,
      state: { creatorApp: REGISTRY, validatorId: 7n, poolId: 2n },
    },
  ],
  // Claims to be pool 1 of validator 7, but not created by the registry.
  [
    '5555',
    {
      creator: algosdk.getApplicationAddress(9n).toString(),
      state: { creatorApp: REGISTRY, validatorId: 7n, poolId: 1n },
    },
  ],
]);
const info = (
  balance: bigint,
  totalRewarded = 1n,
  rewardTokenBalance = 0n
) => ({
  ok: true as const,
  info: {
    account: 'X',
    balance,
    totalRewarded,
    rewardTokenBalance,
    entryRound: 0n,
  },
});

const entry = (over: Partial<StakesEntry>): StakesEntry => ({
  status: 'ready',
  keys: [],
  boxExists: true,
  infos: [],
  ledger: null,
  ledgerError: true,
  fetchedAt: 1,
  error: null,
  errorAt: null,
  ...over,
});

describe('buildStakeGroups', () => {
  it('groups verified pools by validator and sets unverified ones apart', () => {
    const result = buildStakeGroups(
      entry({
        keys: [
          { validatorId: 7n, poolId: 1n, poolAppId: 1000n },
          { validatorId: 7n, poolId: 2n, poolAppId: 1001n },
          { validatorId: 7n, poolId: 1n, poolAppId: 5555n },
          { validatorId: 8n, poolId: 1n, poolAppId: 1000n },
        ],
        infos: [info(10n, 2n, 4n), info(20n, 3n), info(99n), info(1n)],
      }),
      [v7],
      pools,
      REGISTRY
    );
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].staked).toBe(30n);
    expect(result.groups[0].rewardTokenBalance).toBe(4n);
    expect(result.groups[0].pools[0].minEntryStake).toBe(5n);
    // No history: the pools' own figure.
    expect(result.groups[0].rewards).toEqual({
      kind: 'reportedByPool',
      amount: 5n,
    });
    expect(result.unrecognized.map((p) => p.key.poolAppId)).toEqual([
      5555n,
      1000n,
    ]);
  });

  it('marks a group partial when a pool entry failed', () => {
    const result = buildStakeGroups(
      entry({
        keys: [
          { validatorId: 7n, poolId: 1n, poolAppId: 1000n },
          { validatorId: 7n, poolId: 2n, poolAppId: 1001n },
        ],
        infos: [info(10n), { ok: false, error: 'account not found' }],
      }),
      [v7],
      pools,
      REGISTRY
    );
    expect(result.groups[0].partial).toBe(true);
    expect(result.groups[0].staked).toBe(10n);
    expect(result.groups[0].rewards).toEqual({ kind: 'unavailable' });
  });
});
