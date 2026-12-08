import {
  ALGO,
  constraints,
  validatorWith,
} from '@/services/reti/__tests__/ruleFixtures';
import {
  DEFAULT_FILTERS,
  applyValidatorFilters,
  type FilterContext,
} from '../validatorFilters';
import { formatBaseUnits, formatBps, formatCommission } from '../format';

const NOW = 1_800_000_000n;
const ctx = (over: Partial<FilterContext> = {}): FilterContext => ({
  constraints,
  pools: new Map(),
  names: {},
  nowSeconds: NOW,
  text: '',
  ...over,
});

const open = validatorWith([[10_000_000n * ALGO]], {}, 1n);
const quiet = validatorWith(
  [[1n * ALGO]],
  { percentToValidator: 120_000n },
  2n
);
const full = validatorWith([[70_000_000n * ALGO]], {}, 3n);
const gated = validatorWith(
  [[0n]],
  { entryGatingType: 2n, rewardTokenId: 9n, minEntryStake: 5_000n * ALGO },
  4n
);
const all = [full, gated, quiet, open];

describe('applyValidatorFilters', () => {
  it('recommends open validators first, least saturated first', () => {
    const ids = applyValidatorFilters(
      all,
      { ...DEFAULT_FILTERS, openOnly: false },
      ctx()
    ).map((v) => v.id);
    // 2 and 4 both round to 0 bps: tied, by id.
    expect(ids).toEqual([2n, 4n, 1n, 3n]);
  });

  it('hides full validators by default', () => {
    expect(
      applyValidatorFilters(all, DEFAULT_FILTERS, ctx()).map((v) => v.id)
    ).not.toContain(3n);
  });

  it('filters by gating, reward token, commission and minimum stake', () => {
    const base = { ...DEFAULT_FILTERS, openOnly: false };
    const ids = (f: Partial<typeof base>) =>
      applyValidatorFilters(all, { ...base, ...f }, ctx()).map((v) => v.id);
    expect(ids({ gating: 'asset' })).toEqual([4n]);
    expect(ids({ gating: 'none' })).not.toContain(4n);
    expect(ids({ rewardToken: 'yes' })).toEqual([4n]);
    expect(ids({ commission: 'le10' })).not.toContain(2n);
    expect(ids({ maxMinStake: 1_000n * ALGO })).not.toContain(4n);
  });

  it('searches names and ids, and sorts by name', () => {
    const names = { '2': 'beta.algo', '1': 'alpha.algo' };
    const base = { ...DEFAULT_FILTERS, openOnly: false };
    expect(
      applyValidatorFilters(all, base, ctx({ names, text: 'alp' })).map(
        (v) => v.id
      )
    ).toEqual([1n]);
    expect(
      applyValidatorFilters(all, { ...base, sort: 'name' }, ctx({ names })).map(
        (v) => v.id
      )
    ).toEqual([1n, 2n, 3n, 4n]);
  });
});

describe('format', () => {
  it('formats base units without rounding up', () => {
    expect(formatBaseUnits(1_234_567_891n, 6, 2, 'en-US')).toBe('1,234.56');
    expect(formatBaseUnits(1_000_000n, 6, 2, 'en-US')).toBe('1');
    expect(formatBaseUnits(-5_500_000n, 6, 2, 'en-US')).toBe('-5.5');
    expect(formatBaseUnits(123_456_789_012_345_678n, 6, 0, 'en-US')).toBe(
      '123,456,789,012'
    );
  });

  it('formats rates', () => {
    expect(formatBps(1750n, 'en-US')).toBe('17.5%');
    expect(formatCommission(50_000n, 'en-US')).toBe('5%');
    expect(formatCommission(75_000n, 'en-US')).toBe('7.5%');
  });
});
