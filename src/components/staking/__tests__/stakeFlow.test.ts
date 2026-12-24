/**
 * What the Stake and Withdraw buttons say when they are blocked, before
 * anything is built: the stake rules, the entry requirement (an NFD segment
 * needs its check first), the signer, and the amounts offered.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { AccountType } from '@/types/wallet';
import { stakeCheck } from '@/services/reti/rules';
import {
  ALGO,
  constraints,
  keyFor,
  validatorWith,
} from '@/services/reti/__tests__/ruleFixtures';
import {
  maxStakeable,
  maxStakeNow,
  signerBlockReason,
  stakeBlockText,
  stakeButtonBlock,
  withdrawBlockText,
} from '../stakeFlow';

const fmt = (v: bigint) => `${v / ALGO} ALGO`;
const now = 1_700_000_000n;

describe('stakeBlockText', () => {
  it('names the minimum', () => {
    const v = validatorWith([[0n]]);
    const check = stakeCheck({
      validator: v,
      constraints,
      amount: ALGO,
      stakerKeys: [],
      nowSeconds: now,
    });
    expect(check.blocked).toBe('belowMinimum');
    expect(
      stakeBlockText(check.blocked!, {
        validator: v,
        constraints,
        stakerKeys: [],
        format: fmt,
      })
    ).toBe('The minimum stake here is 1000 ALGO.');
  });

  it('gives the most that can be staked now when pools are full or the validator is capped', () => {
    const capacity = constraints.maxAlgoPerValidator / 1n; // one pool
    const v = validatorWith([[capacity - 2000n * ALGO]], {
      maxAlgoPerPool: capacity,
    });
    expect(maxStakeNow(v, constraints, [])).toBe(2000n * ALGO - 1n);
    const text = stakeBlockText('validatorCapped', {
      validator: v,
      constraints,
      stakerKeys: [],
      format: fmt,
    });
    expect(text).toContain('This validator has reached its stake limit.');
    expect(text).toContain('Max you can stake now:');
    expect(
      stakeBlockText('noPoolRoom', {
        validator: v,
        constraints,
        stakerKeys: [],
        format: fmt,
      })
    ).toContain('Max you can stake now:');
  });

  it('counts the pool the staker is already in even when it has 200 stakers', () => {
    const v = validatorWith(
      [
        [1000n * ALGO, 200n],
        [0n, 0n],
      ],
      {
        maxAlgoPerPool: 3000n * ALGO,
      }
    );
    expect(maxStakeNow(v, constraints, [keyFor(v, 1n)])).toBe(3000n * ALGO);
    expect(maxStakeNow(v, constraints, [])).toBe(3000n * ALGO);
    const full = validatorWith([[1000n * ALGO, 200n]], {
      maxAlgoPerPool: 3000n * ALGO,
    });
    expect(maxStakeNow(full, constraints, [])).toBe(0n);
    expect(maxStakeNow(full, constraints, [keyFor(full, 1n)])).toBe(
      2000n * ALGO
    );
  });

  it('has a message for every block', () => {
    const v = validatorWith([[0n]]);
    for (const block of [
      'noPools',
      'sunsetted',
      'validatorCapped',
      'belowMinimum',
      'noPoolRoom',
      'poolSlotsFull',
      'gatingNotMet',
      'gatingUnchecked',
      'insufficientBalance',
    ] as const) {
      expect(
        stakeBlockText(block, {
          validator: v,
          constraints,
          stakerKeys: [],
          format: fmt,
        })
      ).toMatch(/\S/);
    }
    expect(
      stakeBlockText('gatingUnchecked', {
        validator: v,
        constraints,
        stakerKeys: [],
        format: fmt,
      })
    ).toBe(
      'Check eligibility first. This validator asks for a segment of an NFD.'
    );
    expect(
      stakeBlockText('poolSlotsFull', {
        validator: v,
        constraints,
        stakerKeys: [],
        format: fmt,
      })
    ).toBe('This account is already in 6 pools, the most Réti allows.');
  });
});

describe('withdrawBlockText', () => {
  it('says to leave the minimum or withdraw all', () => {
    expect(withdrawBlockText('leavesBelowMinimum', 1000n * ALGO, fmt)).toBe(
      'Leave at least 1000 ALGO or withdraw all.'
    );
    expect(withdrawBlockText('exceedsBalance', 1000n * ALGO, fmt)).toBe(
      'That is more than this pool holds for you.'
    );
  });
});

describe('maxStakeable', () => {
  it('is spendable less the simulate headroom, the fees and the storage fee', () => {
    expect(
      maxStakeable({ spendable: 10n * ALGO, fees: 4000n, storageFee: 74_100n })
    ).toBe(10n * ALGO - 240_000n - 4000n - 74_100n);
    expect(
      maxStakeable({ spendable: 1000n, fees: 4000n, storageFee: 0n })
    ).toBe(0n);
  });

  it('also keeps the minimum balance a reward-token opt-in adds', () => {
    expect(
      maxStakeable({
        spendable: 10n * ALGO,
        fees: 5000n,
        storageFee: 0n,
        optIn: true,
      })
    ).toBe(10n * ALGO - 240_000n - 5000n - 100_000n);
    expect(
      maxStakeable({
        spendable: 10n * ALGO,
        fees: 5000n,
        storageFee: 0n,
        optIn: false,
      })
    ).toBe(10n * ALGO - 240_000n - 5000n);
    expect(
      maxStakeable({
        spendable: 300_000n,
        fees: 5000n,
        storageFee: 0n,
        optIn: true,
      })
    ).toBe(0n);
  });
});

describe('signerBlockReason', () => {
  it('lets software, Falcon and Ledger signers through', () => {
    expect(
      signerBlockReason(AccountType.STANDARD, {
        kind: 'software',
        signingAddress: 'A',
      })
    ).toBeNull();
    expect(
      signerBlockReason(AccountType.FALCON, {
        kind: 'falcon',
        signingAccountId: 'x',
        signingAddress: 'A',
      })
    ).toBeNull();
    expect(
      signerBlockReason(AccountType.LEDGER, {
        kind: 'ledger',
        ledgerAccount: {} as never,
        signerAddress: 'A',
        viaRekey: false,
      })
    ).toBeNull();
  });

  it('refuses every air-gapped account before anything is built, rekeyed or not', () => {
    // The signer refuses any air-gapped sender at signing, whatever its key.
    for (const route of [
      { kind: 'software' as const, signingAddress: 'A' },
      { kind: 'software' as const, signingAddress: 'B', rekeyedTo: 'B' },
      {
        kind: 'ledger' as const,
        ledgerAccount: {} as never,
        signerAddress: 'B',
        viaRekey: true,
      },
    ])
      expect(signerBlockReason(AccountType.REMOTE_SIGNER, route)).toBe(
        "Staking isn't available for air-gapped accounts yet."
      );
  });

  it.each([
    [AccountType.REMOTE_SIGNER, undefined],
    [AccountType.STANDARD, 'A'],
    [AccountType.REKEYED, 'A'],
    [AccountType.WATCH, 'A'],
    [AccountType.LEDGER, 'A'],
  ])('refuses a %s account that an airgap signer signs for', (type, auth) => {
    expect(
      signerBlockReason(type, {
        kind: 'remote-signer',
        signingAddress: 'A',
        rekeyedTo: auth,
      })
    ).toBe("Staking isn't available for air-gapped accounts yet.");
  });

  it('says why an account that cannot sign is blocked', () => {
    expect(
      signerBlockReason(AccountType.WATCH, {
        kind: 'unavailable',
        reason: 'Cannot sign transactions for watch-only accounts',
      })
    ).toBe('Cannot sign transactions for watch-only accounts');
    expect(
      signerBlockReason(AccountType.REMOTE_SIGNER, {
        kind: 'falcon',
        signingAccountId: 'x',
        signingAddress: 'A',
      })
    ).toBe("The airgap signer can't make a post-quantum signature.");
  });
});

describe('stakeButtonBlock', () => {
  it('blocks an NFD segment requirement until a check finds a segment', () => {
    expect(stakeButtonBlock(undefined, 'nfdSegment', 'unchecked')).toBe(
      'gatingUnchecked'
    );
    expect(stakeButtonBlock(undefined, 'nfdSegment', 'checking')).toBe(
      'gatingUnchecked'
    );
    expect(stakeButtonBlock(undefined, 'nfdSegment', 'error')).toBe(
      'gatingUnchecked'
    );
    expect(stakeButtonBlock(undefined, 'nfdSegment', 'notMet')).toBe(
      'gatingNotMet'
    );
    expect(stakeButtonBlock(undefined, 'nfdSegment', 'met')).toBeUndefined();
  });

  it("keeps the rules' block first, and needs no check for other gates", () => {
    expect(stakeButtonBlock('noPoolRoom', 'nfdSegment', 'met')).toBe(
      'noPoolRoom'
    );
    expect(
      stakeButtonBlock(undefined, 'assetIds', 'unchecked')
    ).toBeUndefined();
    expect(stakeButtonBlock(undefined, 'none', 'unchecked')).toBeUndefined();
  });
});
