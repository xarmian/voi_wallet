import {
  apyBps,
  maxStakePerPool,
  rewardEligibilityPct,
  saturationBps,
  stakeCheck,
  validatorBadges,
  withdrawCheck,
} from '../rules';
import { mapSimulateFailure, RetiError } from '../errors';
import { ALGO, constraints, keyFor, validatorWith } from './ruleFixtures';

const NOW = 1_800_000_000n;

describe('maxStakePerPool (the contract getCurMaxStakePerPool)', () => {
  it('uses the protocol maximum when the validator sets none', () => {
    const v = validatorWith([[0n], [0n], [0n], [0n], [0n]]);
    // 300M / 5 = 60M < 70M protocol per-pool maximum.
    expect(maxStakePerPool(v, constraints)).toBe(60_000_000n * ALGO);
    const one = validatorWith([[0n]]);
    expect(maxStakePerPool(one, constraints)).toBe(70_000_000n * ALGO);
  });

  it("uses the validator's own maximum when it is lower", () => {
    const v = validatorWith([[0n]], { maxAlgoPerPool: 5_000n * ALGO });
    expect(maxStakePerPool(v, constraints)).toBe(5_000n * ALGO);
  });

  it('divides the hard cap between the pools when that is lower', () => {
    const v = validatorWith([[0n], [0n], [0n], [0n], [0n], [0n]], {
      maxAlgoPerPool: 100_000_000n * ALGO,
    });
    expect(maxStakePerPool(v, constraints)).toBe(50_000_000n * ALGO);
  });

  it('is zero with no pools', () => {
    expect(maxStakePerPool(validatorWith([]), constraints)).toBe(0n);
  });
});

describe('stakeCheck', () => {
  const base = {
    constraints,
    nowSeconds: NOW,
    stakerKeys: [],
  };

  it('picks the first pool with room for a new staker', () => {
    const v = validatorWith([[70_000_000n * ALGO], [10n * ALGO]]);
    const result = stakeCheck({ ...base, validator: v, amount: 1000n * ALGO });
    expect(result.blocked).toBeUndefined();
    expect(result.pool?.poolId).toBe(2n);
    expect(result.topUp).toBe(false);
  });

  it('tops up an existing pool below the minimum entry', () => {
    const v = validatorWith([[10n * ALGO], [10n * ALGO]]);
    const result = stakeCheck({
      ...base,
      validator: v,
      amount: 1n * ALGO,
      stakerKeys: [keyFor(v, 2n)],
    });
    expect(result.blocked).toBeUndefined();
    expect(result.pool?.poolId).toBe(2n);
    expect(result.topUp).toBe(true);
  });

  it('needs the minimum when a top-up overflows the existing pool', () => {
    const v = validatorWith([[70_000_000n * ALGO - 5n * ALGO], [0n]]);
    const key = keyFor(v, 1n);
    expect(
      stakeCheck({
        ...base,
        validator: v,
        amount: 10n * ALGO,
        stakerKeys: [key],
      }).blocked
    ).toBe('belowMinimum');
    const ok = stakeCheck({
      ...base,
      validator: v,
      amount: 1000n * ALGO,
      stakerKeys: [key],
    });
    expect(ok.pool?.poolId).toBe(2n);
    expect(ok.topUp).toBe(false);
  });

  it('blocks a new stake below the minimum', () => {
    const v = validatorWith([[0n]]);
    expect(
      stakeCheck({ ...base, validator: v, amount: 999n * ALGO }).blocked
    ).toBe('belowMinimum');
  });

  it('blocks when no pool has room', () => {
    const v = validatorWith([[70_000_000n * ALGO], [69_999_999n * ALGO]]);
    expect(
      stakeCheck({ ...base, validator: v, amount: 1000n * ALGO }).blocked
    ).toBe('noPoolRoom');
  });

  it('blocks when the chosen pool already has 200 stakers', () => {
    const v = validatorWith([
      [10n * ALGO, 200n],
      [0n, 0n],
    ]);
    expect(
      stakeCheck({ ...base, validator: v, amount: 1000n * ALGO }).blocked
    ).toBe('noPoolRoom');
  });

  it('blocks a validator with no pools', () => {
    expect(
      stakeCheck({
        ...base,
        validator: validatorWith([]),
        amount: 1000n * ALGO,
      }).blocked
    ).toBe('noPools');
  });

  it('blocks at the hard cap (staked + amount must stay below it)', () => {
    const v = validatorWith([
      [60_000_000n * ALGO],
      [60_000_000n * ALGO],
      [60_000_000n * ALGO],
      [60_000_000n * ALGO],
      [59_999_000n * ALGO],
    ]);
    expect(
      stakeCheck({ ...base, validator: v, amount: 1000n * ALGO }).blocked
    ).toBe('validatorCapped');
  });

  it('blocks past the sunset and warns before it', () => {
    const past = validatorWith([[0n]], { sunsettingOn: NOW - 1n });
    expect(
      stakeCheck({ ...base, validator: past, amount: 1000n * ALGO }).blocked
    ).toBe('sunsetted');
    const future = validatorWith([[0n]], { sunsettingOn: NOW + 100n });
    const result = stakeCheck({
      ...base,
      validator: future,
      amount: 1000n * ALGO,
    });
    expect(result.blocked).toBeUndefined();
    expect(result.warnings).toContain('sunsetScheduled');
  });

  it('blocks a seventh pool slot but not a top-up with six', () => {
    const v = validatorWith([[0n], [0n]]);
    const others = [1n, 2n, 3n, 4n, 5n].map((id) => ({
      validatorId: id,
      poolId: 1n,
      poolAppId: 50n + id,
    }));
    expect(
      stakeCheck({
        ...base,
        validator: v,
        amount: 1000n * ALGO,
        stakerKeys: [
          ...others,
          { validatorId: 9n, poolId: 1n, poolAppId: 99n },
        ],
      }).blocked
    ).toBe('poolSlotsFull');
    expect(
      stakeCheck({
        ...base,
        validator: v,
        amount: 1n * ALGO,
        stakerKeys: [...others, keyFor(v, 1n)],
      }).blocked
    ).toBeUndefined();
  });

  it('blocks unmet gating and an amount over the spendable balance', () => {
    const v = validatorWith([[0n]]);
    expect(
      stakeCheck({
        ...base,
        validator: v,
        amount: 1000n * ALGO,
        gatingMet: false,
      }).blocked
    ).toBe('gatingNotMet');
    expect(
      stakeCheck({
        ...base,
        validator: v,
        amount: 1000n * ALGO,
        spendable: 999n * ALGO,
      }).blocked
    ).toBe('insufficientBalance');
  });

  it('warns about saturation and a high commission without blocking', () => {
    const v = validatorWith(
      [
        [60_000_000n * ALGO],
        [60_000_000n * ALGO],
        [60_000_000n * ALGO],
        [30_000_000n * ALGO],
      ],
      { percentToValidator: 250_000n }
    );
    const result = stakeCheck({ ...base, validator: v, amount: 1000n * ALGO });
    expect(result.blocked).toBeUndefined();
    expect(result.warnings).toEqual(
      expect.arrayContaining(['saturated', 'highCommission'])
    );
  });
});

describe('withdrawCheck', () => {
  it('sends 0 for all', () => {
    expect(withdrawCheck(500n, 0n, 100n)).toEqual({ ok: true });
    expect(withdrawCheck(500n, 500n, 100n)).toEqual({ ok: true });
  });

  it('allows leaving at least the minimum', () => {
    expect(withdrawCheck(500n, 400n, 100n)).toEqual({ ok: true });
  });

  it('refuses leaving less than the minimum, or more than the balance', () => {
    expect(withdrawCheck(500n, 401n, 100n)).toEqual({
      ok: false,
      blocked: 'leavesBelowMinimum',
    });
    expect(withdrawCheck(500n, 501n, 100n)).toEqual({
      ok: false,
      blocked: 'exceedsBalance',
    });
  });
});

describe('display figures', () => {
  it('saturation in basis points', () => {
    const v = validatorWith([[50_000_000n * ALGO]]);
    expect(saturationBps(v, constraints)).toBe(2500n);
  });

  it('APY weighted by stake from the pools ewma', () => {
    const v = validatorWith([[100n], [300n]]);
    const states = new Map([
      ['1000', { state: { ewma: 1000n } }],
      ['1001', { state: { ewma: 2000n } }],
    ]);
    expect(apyBps(v, states)).toBe(1750n);
    expect(apyBps(validatorWith([[0n]]), new Map())).toBeNull();
  });

  it('reward eligibility of an entry inside the epoch', () => {
    expect(rewardEligibilityPct(1000n, 5000n, 5500n)).toBe(50);
    expect(rewardEligibilityPct(1000n, 5000n, 6000n)).toBe(0);
    expect(rewardEligibilityPct(1000n, 5000n, 4000n)).toBe(100);
    expect(rewardEligibilityPct(0n, 5000n, 5500n)).toBeNull();
  });

  it('badges', () => {
    const full = validatorWith([[70_000_000n * ALGO]], {
      entryGatingType: 2n,
      rewardTokenId: 9n,
      sunsettingOn: NOW + 10n,
    });
    expect(validatorBadges(full, constraints, NOW)).toEqual({
      gated: true,
      rewardToken: true,
      sunsetting: true,
      full: true,
      capped: false,
    });
    const open = validatorWith([[0n]]);
    expect(validatorBadges(open, constraints, NOW)).toEqual({
      gated: false,
      rewardToken: false,
      sunsetting: false,
      full: false,
      capped: false,
    });
  });
});

describe('mapSimulateFailure', () => {
  it.each([
    [
      'assert failed: must stake at least the minimum for this pool',
      'belowMinimum',
    ],
    ['No pool available with free stake', 'noPoolRoom'],
    [
      'total staked for all of a validators pools may not exceed hard cap',
      'validatorCapped',
    ],
    [
      'must have required minimum balance of validator defined token to add stake',
      'gatingNotMet',
    ],
    [
      'specified asset must be created by creator that the validator defined',
      'gatingNotMet',
    ],
    [
      'specified asset must be identical to the asset id defined',
      'gatingNotMet',
    ],
    [
      "provided nfd for entry isn't owned or linked to the staker",
      'gatingNotMet',
    ],
    [
      "can't stake with a validator that is past its sunsetting time",
      'sunsetted',
    ],
    ['overspend (account X, data {...})', 'insufficientBalance'],
    [
      'cannot reduce balance below minimum allowed stake unless all is removed',
      'withdrawBelowMinimum',
    ],
    ['something else‮ entirely', 'simulateFailed'],
  ])('%s', (message, kind) => {
    const error = mapSimulateFailure(message);
    expect(error).toBeInstanceOf(RetiError);
    expect(error.kind).toBe(kind);
  });

  it('shows the reason of an unknown failure, not the transaction id', () => {
    const error = mapSimulateFailure(
      'transaction K5O4AQTBHLIJZRCM6Y3Q722LR555R6DF67L5QBJZXSWKXVXM3FKA: logic eval error: inner tx 1 failed: logic eval error: round 70018043 is not available. Details: app=745046173, pc=4427'
    );
    expect(error.kind).toBe('simulateFailed');
    expect(error.message).toContain('round 70018043 is not available');
    expect(error.message).not.toContain('K5O4AQTB');
  });

  it('keeps only a sanitized copy of an unknown message', () => {
    const error = mapSimulateFailure('weird‮' + 'x'.repeat(200));
    expect(error.message).not.toContain('‮');
    expect(error.message.length).toBeLessThan(120);
  });
});
