/**
 * Filtering and sorting of the validator list, done in the screen over the
 * store's list and the NFD names loaded so far.
 */
import type { Constraints, Validator } from '@/services/reti/decode';
import type { PoolEntry } from '@/services/reti/reads';
import { apyBps, isOpenForStaking, saturationBps } from '@/services/reti/rules';

export type GatingFilter = 'any' | 'none' | 'asset' | 'nfd';
export type RewardTokenFilter = 'any' | 'yes' | 'no';
export type CommissionFilter = 'any' | 'le5' | 'le10';
export type ValidatorSort =
  | 'recommended'
  | 'commission'
  | 'saturation'
  | 'minStake'
  | 'name'
  | 'totalStaked'
  | 'apy';

export interface ValidatorFilters {
  openOnly: boolean;
  gating: GatingFilter;
  rewardToken: RewardTokenFilter;
  commission: CommissionFilter;
  /** Minimum stake at most this, in micro-ALGO; null for any. */
  maxMinStake: bigint | null;
  sort: ValidatorSort;
}

export const DEFAULT_FILTERS: ValidatorFilters = {
  openOnly: true,
  gating: 'any',
  rewardToken: 'any',
  commission: 'any',
  maxMinStake: null,
  sort: 'recommended',
};

export interface FilterContext {
  constraints: Constraints | null;
  pools: ReadonlyMap<string, PoolEntry>;
  names: Readonly<Record<string, string>>;
  nowSeconds: bigint;
  /** Free text that isn't a validator reference, lowercased. */
  text: string;
}

const cmp = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

function matchesGating(v: Validator, gating: GatingFilter): boolean {
  const type = v.config.entryGatingType;
  switch (gating) {
    case 'none':
      return type === 0n;
    case 'asset':
      return type === 1n || type === 2n;
    case 'nfd':
      return type === 3n || type === 4n;
    default:
      return true;
  }
}

export function applyValidatorFilters(
  validators: readonly Validator[],
  filters: ValidatorFilters,
  ctx: FilterContext
): Validator[] {
  const { constraints } = ctx;
  const open = (v: Validator) =>
    constraints ? isOpenForStaking(v, constraints, ctx.nowSeconds) : true;
  const out = validators.filter((v) => {
    if (filters.openOnly && !open(v)) return false;
    if (!matchesGating(v, filters.gating)) return false;
    if (filters.rewardToken === 'yes' && v.config.rewardTokenId === 0n)
      return false;
    if (filters.rewardToken === 'no' && v.config.rewardTokenId !== 0n)
      return false;
    if (filters.commission === 'le5' && v.config.percentToValidator > 50_000n)
      return false;
    if (filters.commission === 'le10' && v.config.percentToValidator > 100_000n)
      return false;
    if (
      filters.maxMinStake !== null &&
      v.config.minEntryStake > filters.maxMinStake
    )
      return false;
    if (ctx.text) {
      const name = ctx.names[v.id.toString()] ?? '';
      if (!name.includes(ctx.text) && !v.id.toString().includes(ctx.text))
        return false;
    }
    return true;
  });

  const sat = (v: Validator) =>
    constraints ? saturationBps(v, constraints) : 0n;
  const byId = (a: Validator, b: Validator) => cmp(a.id, b.id);
  switch (filters.sort) {
    case 'commission':
      return out.sort(
        (a, b) =>
          cmp(a.config.percentToValidator, b.config.percentToValidator) ||
          byId(a, b)
      );
    case 'saturation':
      return out.sort((a, b) => cmp(sat(a), sat(b)) || byId(a, b));
    case 'minStake':
      return out.sort(
        (a, b) =>
          cmp(a.config.minEntryStake, b.config.minEntryStake) || byId(a, b)
      );
    case 'name': {
      const name = (v: Validator) => ctx.names[v.id.toString()];
      return out.sort((a, b) => {
        const na = name(a);
        const nb = name(b);
        if (na && nb) return na < nb ? -1 : na > nb ? 1 : byId(a, b);
        if (na) return -1;
        if (nb) return 1;
        return byId(a, b);
      });
    }
    case 'totalStaked':
      return out.sort(
        (a, b) =>
          cmp(b.state.totalAlgoStaked, a.state.totalAlgoStaked) || byId(a, b)
      );
    case 'apy': {
      const apy = (v: Validator) => apyBps(v, ctx.pools) ?? -1n;
      return out.sort((a, b) => cmp(apy(b), apy(a)) || byId(a, b));
    }
    default:
      return out.sort((a, b) => {
        const oa = open(a) ? 0 : 1;
        const ob = open(b) ? 0 : 1;
        return oa - ob || cmp(sat(a), sat(b)) || byId(a, b);
      });
  }
}

/** Whether a sort or the search needs every validator's name. */
export function needsAllNames(filters: ValidatorFilters, text: string) {
  return filters.sort === 'name' || text.length > 0;
}
