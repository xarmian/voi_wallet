/**
 * The summary's "total leaving the account" equals the sum taken from the
 * final bytes: the payment (stake plus any storage fee) and every fee in the
 * group, for ed25519 and Falcon senders, a first stake, a top-up and a
 * withdrawal.
 */
import algosdk from 'algosdk';

const mockRoute = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: (...args: unknown[]) => mockRoute(...args),
  },
}));
jest.mock('@/services/network/activeNetwork', () => ({
  ...jest.requireActual('@/services/network/activeNetwork'),
  assertActiveNetwork: () => {},
}));

import {
  buildStakeGroup,
  buildWithdrawGroup,
  totalLeavingFrom,
} from '../groups';
import { ALGO } from './ruleFixtures';
import {
  REWARD_TOKEN,
  STAKER,
  addStakeReturn,
  decodeAll,
  fakeNode,
  poolApp,
  testValidator,
} from './groupFakes';

const apps = {
  '1000': poolApp(1000n, 7n, 1n),
  '1001': poolApp(1001n, 7n, 2n),
};

/** Σ payments from the staker + Σ fees, straight from the bytes. */
function fromBytes(b64s: readonly string[]): bigint {
  return decodeAll(b64s).reduce(
    (sum, t) =>
      sum +
      t.fee +
      (t.type === 'pay' && t.sender.toString() === STAKER
        ? t.payment!.amount
        : 0n),
    0n
  );
}

describe.each(['software', 'falcon'] as const)('%s sender', (kind) => {
  beforeEach(() => {
    mockRoute.mockReset();
    mockRoute.mockResolvedValue({ kind, signingAddress: STAKER });
  });

  it.each([
    ['first stake', 74_100n, false],
    ['top-up', 0n, false],
    ['first stake with the opt-in', 74_100n, true],
  ] as const)('%s', async (_label, storageFee, optIn) => {
    const node = fakeNode(
      [{ groupUsage: 11_500_000, returnValue: addStakeReturn(7n, 2n, 1001n) }],
      { apps }
    );
    const built = await buildStakeGroup({
      source: node.source,
      networkService: node.networkService,
      staker: STAKER,
      validator: testValidator(optIn ? REWARD_TOKEN : 0n),
      amount: 1234n * ALGO + 1n,
      storageFee,
      valueToVerify: 0n,
      optIn,
    });
    expect(built.totalLeaving).toBe(fromBytes(built.transactions));
    expect(built.totalLeaving).toBe(
      totalLeavingFrom(decodeAll(built.transactions), STAKER)
    );
    expect(built.payment).toBe(1234n * ALGO + 1n + storageFee);
    expect(built.totalLeaving).toBe(built.payment + built.fees);
  });

  it.each([
    ['partial', 5n * ALGO],
    ['all', 0n],
  ])('withdraw %s', async (_label, amount) => {
    const node = fakeNode([{ groupUsage: 7_250_000 }], { apps });
    const built = await buildWithdrawGroup({
      source: node.source,
      networkService: node.networkService,
      staker: STAKER,
      validator: testValidator(),
      pool: { validatorId: 7n, poolId: 1n, poolAppId: 1000n },
      amount,
      optIn: false,
    });
    expect(built.totalLeaving).toBe(fromBytes(built.transactions));
    expect(built.payment).toBe(0n);
  });
});

it('counts only what the staker sends: its payments and fees', () => {
  const other = algosdk.encodeAddress(new Uint8Array(32).fill(8));
  const p = (sender: string, amount: bigint) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender,
      receiver: sender,
      amount,
      suggestedParams: {
        flatFee: true,
        fee: 1000n,
        minFee: 1000n,
        firstValid: 1n,
        lastValid: 2n,
        genesisHash: new Uint8Array(32),
      },
    });
  expect(totalLeavingFrom([p(STAKER, 5n), p(other, 7n)], STAKER)).toBe(1005n);
});
