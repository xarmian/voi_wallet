/**
 * buildClaimGroup: [opt-in?, pool gas "1", pool gas "2", pool
 * claimTokens()], only for a pool that verifies, a validator with a reward
 * token and a pending balance above 0.
 */
const mockRoute = jest.fn();
const mockActive = { id: 'algorand-mainnet' };
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: (...args: unknown[]) => mockRoute(...args),
  },
}));
jest.mock('@/services/network/activeNetwork', () => {
  const actual = jest.requireActual('@/services/network/activeNetwork');
  return {
    ...actual,
    assertActiveNetwork: (id: string) => {
      if (mockActive.id !== id) throw new actual.NetworkChangedError(id);
    },
  };
});

import { buildClaimGroup } from '../groups';
import { falconMinimumFee } from '@/services/transactions/pqFees';
import {
  clearWalletBuiltGroups,
  isWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import {
  NETWORK,
  REGISTRY,
  REWARD_TOKEN,
  STAKER,
  decodeAll,
  fakeNode,
  poolApp,
  selectorOf,
  testValidator,
} from './groupFakes';

const CLAIM_TOKENS = 'f5892d56';
const GAS = '3172ca9d';
const POOL_APP = 1000n; // pool 1
const pool = { validatorId: 7n, poolId: 1n, poolAppId: POOL_APP };
const apps = { [POOL_APP.toString()]: poolApp(POOL_APP, 7n, 1n) };

function input(node: ReturnType<typeof fakeNode>, over: object = {}) {
  return {
    source: node.source,
    networkService: node.networkService,
    staker: STAKER,
    validator: testValidator(REWARD_TOKEN),
    pool,
    rewardTokenBalance: 250n,
    optIn: false,
    ...over,
  };
}

beforeEach(() => {
  mockActive.id = NETWORK;
  mockRoute.mockReset();
  mockRoute.mockResolvedValue({ kind: 'software', signingAddress: STAKER });
  clearWalletBuiltGroups();
});

describe('buildClaimGroup', () => {
  it('calls the verified pool: gas, gas, claimTokens()', async () => {
    const node = fakeNode([{ groupUsage: 5_000_000 }], { apps });
    const built = await buildClaimGroup(input(node));
    const txns = decodeAll(built.transactions);
    expect(txns.map((t) => t.type)).toEqual(['appl', 'appl', 'appl']);
    txns.forEach((t) => expect(t.applicationCall!.appIndex).toBe(POOL_APP));
    expect(selectorOf(txns[0])).toBe(GAS);
    expect(selectorOf(txns[1])).toBe(GAS);
    expect(selectorOf(txns[2])).toBe(CLAIM_TOKENS);
    expect(txns[2].applicationCall!.appArgs).toHaveLength(1);
    // 5 fee units for 3 transactions: 2000 on the main call.
    expect(txns.map((t) => t.fee)).toEqual([1000n, 1000n, 3000n]);
    expect(built.kind).toBe('claim');
    expect(built.pool).toEqual(pool);
    expect(built.payment).toBe(0n);
    expect(built.fees).toBe(5000n);
    expect(built.totalLeaving).toBe(built.fees);
    expect(built.optInAssetId).toBeNull();
    expect(isWalletBuiltGroup(built.transactions, NETWORK)).toBe(true);
  });

  it('puts the reward-token opt-in first, before the inner transfer', async () => {
    const node = fakeNode([{ groupUsage: 4_000_000 }], { apps });
    const built = await buildClaimGroup(input(node, { optIn: true }));
    const txns = decodeAll(built.transactions);
    expect(txns.map((t) => t.type)).toEqual(['axfer', 'appl', 'appl', 'appl']);
    expect(txns[0].assetTransfer!.assetIndex).toBe(REWARD_TOKEN);
    expect(txns[0].assetTransfer!.amount).toBe(0n);
    expect(selectorOf(txns[3])).toBe(CLAIM_TOKENS);
    expect(built.optInAssetId).toBe(REWARD_TOKEN);
    expect(built.totalLeaving).toBe(built.fees);
  });

  it('refuses a pool that does not verify, before any simulate', async () => {
    for (const app of [
      poolApp(POOL_APP, 7n, 1n, { creator: STAKER }),
      poolApp(POOL_APP, 7n, 1n, { creatorApp: 1n }),
      poolApp(POOL_APP, 8n, 1n),
      poolApp(POOL_APP, 7n, 2n),
    ]) {
      const node = fakeNode([{ groupUsage: 3_000_000 }], {
        apps: { [POOL_APP.toString()]: app },
      });
      await expect(buildClaimGroup(input(node))).rejects.toMatchObject({
        kind: 'unverifiedPool',
      });
      expect(node.simulateRequests).toHaveLength(0);
    }
  });

  it('refuses a validator with no reward token', async () => {
    const node = fakeNode([{ groupUsage: 3_000_000 }], { apps });
    await expect(
      buildClaimGroup(input(node, { validator: testValidator(0n) }))
    ).rejects.toMatchObject({
      kind: 'groupInvalid',
      message: 'This validator has no reward token.',
    });
    expect(node.simulateRequests).toHaveLength(0);
  });

  it('refuses when nothing is pending', async () => {
    const node = fakeNode([{ groupUsage: 3_000_000 }], { apps });
    await expect(
      buildClaimGroup(input(node, { rewardTokenBalance: 0n }))
    ).rejects.toMatchObject({
      kind: 'groupInvalid',
      message: 'Nothing to claim from this pool right now.',
    });
    expect(node.simulateRequests).toHaveLength(0);
  });

  it('a Falcon sender pays each slot its own floor, the extra on the main call', async () => {
    mockRoute.mockResolvedValue({ kind: 'falcon', signingAddress: STAKER });
    const node = fakeNode([{ groupUsage: 9_000_000 }], { apps });
    const built = await buildClaimGroup(input(node));
    const txns = decodeAll(built.transactions);
    const quote = { minFee: 1000n, perByte: 0n };
    txns.forEach((t) =>
      expect(t.fee).toBeGreaterThanOrEqual(falconMinimumFee(t, quote))
    );
    // 9 fee units for 3 transactions: 6000 extra on the main call.
    expect(txns.map((t) => t.fee)).toEqual([3000n, 3000n, 9000n]);
    expect(built.scheme).toBe('falcon');
    expect(built.extraFee).toBe(6000n);
    expect(built.totalLeaving).toBe(built.fees);
  });

  it('never calls the registry', async () => {
    const node = fakeNode([{ groupUsage: 3_000_000 }], { apps });
    const built = await buildClaimGroup(input(node));
    decodeAll(built.transactions).forEach((t) =>
      expect(t.applicationCall?.appIndex).not.toBe(REGISTRY)
    );
  });
});
