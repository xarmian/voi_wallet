/**
 * buildWithdrawGroup: [opt-in?, pool gas "1", pool gas "2", pool
 * removeStake(staker, amount)], only for a pool that verifies.
 */
import algosdk from 'algosdk';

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

import { buildWithdrawGroup } from '../groups';
import {
  clearWalletBuiltGroups,
  isWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import { ALGO } from './ruleFixtures';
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

const POOL_APP = 1000n; // pool 1
const pool = { validatorId: 7n, poolId: 1n, poolAppId: POOL_APP };
const apps = { [POOL_APP.toString()]: poolApp(POOL_APP, 7n, 1n) };

function input(node: ReturnType<typeof fakeNode>, over: object = {}) {
  return {
    source: node.source,
    networkService: node.networkService,
    staker: STAKER,
    validator: testValidator(),
    pool,
    amount: 5n * ALGO,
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

describe('buildWithdrawGroup', () => {
  it('calls the pool: gas, gas, removeStake(staker, amount)', async () => {
    const node = fakeNode([{ groupUsage: 5_000_000 }], { apps });
    const built = await buildWithdrawGroup(input(node));
    const txns = decodeAll(built.transactions);
    expect(txns.map((t) => t.type)).toEqual(['appl', 'appl', 'appl']);
    txns.forEach((t) => expect(t.applicationCall!.appIndex).toBe(POOL_APP));
    expect(selectorOf(txns[0])).toBe('3172ca9d');
    expect(selectorOf(txns[1])).toBe('3172ca9d');
    expect(selectorOf(txns[2])).toBe('421b5abe');
    const args = txns[2].applicationCall!.appArgs;
    expect(algosdk.encodeAddress(args[1])).toBe(STAKER);
    expect(algosdk.bytesToBigInt(args[2])).toBe(5n * ALGO);
    // 5 fee units for 3 transactions: 2000 on the main call.
    expect(txns.map((t) => t.fee)).toEqual([1000n, 1000n, 3000n]);
    expect(built.payment).toBe(0n);
    expect(built.totalLeaving).toBe(5000n);
    expect(isWalletBuiltGroup(built.transactions, NETWORK)).toBe(true);
  });

  it('withdraws all with an amount of 0', async () => {
    const node = fakeNode([{ groupUsage: 3_000_000 }], { apps });
    const built = await buildWithdrawGroup(input(node, { amount: 0n }));
    const args = decodeAll(built.transactions)[2].applicationCall!.appArgs;
    expect(algosdk.bytesToBigInt(args[2])).toBe(0n);
  });

  it('puts the reward-token opt-in first, before the inner transfer', async () => {
    const node = fakeNode([{ groupUsage: 4_000_000 }], { apps });
    const built = await buildWithdrawGroup(
      input(node, { validator: testValidator(REWARD_TOKEN), optIn: true })
    );
    const txns = decodeAll(built.transactions);
    expect(txns.map((t) => t.type)).toEqual(['axfer', 'appl', 'appl', 'appl']);
    expect(txns[0].assetTransfer!.assetIndex).toBe(REWARD_TOKEN);
    expect(selectorOf(txns[3])).toBe('421b5abe');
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
      await expect(buildWithdrawGroup(input(node))).rejects.toMatchObject({
        kind: 'unverifiedPool',
      });
      expect(node.simulateRequests).toHaveLength(0);
    }
  });

  it('refuses a pool the validator box does not list', async () => {
    const node = fakeNode([{ groupUsage: 3_000_000 }], {
      apps: { '999': poolApp(999n, 7n, 1n) },
    });
    await expect(
      buildWithdrawGroup(
        input(node, { pool: { validatorId: 7n, poolId: 1n, poolAppId: 999n } })
      )
    ).rejects.toMatchObject({ kind: 'unverifiedPool' });
  });

  it('maps a contract refusal', async () => {
    const node = fakeNode(
      [{ failureMessage: 'cannot reduce balance below minimum allowed stake' }],
      { apps }
    );
    await expect(buildWithdrawGroup(input(node))).rejects.toMatchObject({
      kind: 'withdrawBelowMinimum',
    });
  });

  it('never calls the registry', async () => {
    const node = fakeNode([{ groupUsage: 3_000_000 }], { apps });
    const built = await buildWithdrawGroup(input(node));
    decodeAll(built.transactions).forEach((t) =>
      expect(t.applicationCall?.appIndex).not.toBe(REGISTRY)
    );
  });
});
