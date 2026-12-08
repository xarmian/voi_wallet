/**
 * buildStakeGroup: [opt-in?, gas "1", gas "2", pay to the registry, addStake],
 * simulated with unnamed resources, packed, rebuilt with the sender's fees,
 * simulated again as it will be signed, checked and registered.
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

import {
  buildStakeGroup,
  MAX_VALIDITY_ROUNDS,
  SIM_FEE_HEADROOM,
} from '../groups';
import { RetiError } from '../errors';
import { falconMinimumFee } from '@/services/transactions/pqFees';
import {
  clearWalletBuiltGroups,
  isWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import { NetworkChangedError } from '@/services/network/activeNetwork';
import { ALGO } from './ruleFixtures';
import {
  NETWORK,
  REGISTRY,
  REGISTRY_ADDRESS,
  REWARD_TOKEN,
  SELECTOR,
  STAKER,
  addStakeReturn,
  decodeAll,
  fakeNode,
  poolApp,
  selectorOf,
  testValidator,
  type SimAnswer,
} from './groupFakes';

const validator = testValidator();
const POOL_APP = 1001n; // pool 2
const apps = { [POOL_APP.toString()]: poolApp(POOL_APP, 7n, 2n) };
const ok = (extra: Partial<SimAnswer> = {}): SimAnswer => ({
  groupUsage: 4_000_000,
  returnValue: addStakeReturn(7n, 2n, POOL_APP),
  ...extra,
});

function input(node: ReturnType<typeof fakeNode>, over: object = {}) {
  return {
    source: node.source,
    networkService: node.networkService,
    staker: STAKER,
    validator,
    amount: 1000n * ALGO,
    storageFee: 0n,
    valueToVerify: 0n,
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

describe('buildStakeGroup', () => {
  it('builds gas, gas, the payment and addStake, in that order', async () => {
    const node = fakeNode([ok()], { apps });
    const built = await buildStakeGroup(input(node));
    const txns = decodeAll(built.transactions);
    expect(txns.map((t) => t.type)).toEqual(['appl', 'appl', 'pay', 'appl']);
    expect(selectorOf(txns[0])).toBe('3172ca9d');
    expect(selectorOf(txns[1])).toBe('3172ca9d');
    expect(selectorOf(txns[3])).toBe('bf5259d0');
    expect(SELECTOR.addStake).toBe('bf5259d0');
    expect(new TextDecoder().decode(txns[0].note)).toBe('1');
    expect(new TextDecoder().decode(txns[1].note)).toBe('2');
    for (const i of [0, 1, 3])
      expect(txns[i].applicationCall!.appIndex).toBe(REGISTRY);
    const args = txns[3].applicationCall!.appArgs;
    expect(algosdk.bytesToBigInt(args[1])).toBe(7n);
    expect(algosdk.bytesToBigInt(args[2])).toBe(0n);
    expect(built.pool).toEqual({
      validatorId: 7n,
      poolId: 2n,
      poolAppId: POOL_APP,
    });
  });

  it('puts the reward-token opt-in first', async () => {
    const node = fakeNode([ok()], { apps });
    const built = await buildStakeGroup(
      input(node, { validator: testValidator(REWARD_TOKEN), optIn: true })
    );
    const txns = decodeAll(built.transactions);
    expect(txns.map((t) => t.type)).toEqual([
      'axfer',
      'appl',
      'appl',
      'pay',
      'appl',
    ]);
    expect(txns[0].assetTransfer!.assetIndex).toBe(REWARD_TOKEN);
    expect(txns[0].assetTransfer!.amount).toBe(0n);
    expect(txns[0].assetTransfer!.receiver.toString()).toBe(STAKER);
  });

  it('pays the registry the amount, plus the storage fee on a first stake only', async () => {
    const first = await buildStakeGroup(
      input(fakeNode([ok()], { apps }), { storageFee: 74_100n })
    );
    const pay = decodeAll(first.transactions)[2].payment!;
    expect(pay.receiver.toString()).toBe(REGISTRY_ADDRESS);
    expect(pay.amount).toBe(1000n * ALGO + 74_100n);
    expect(first.payment).toBe(1000n * ALGO + 74_100n);

    const topUp = await buildStakeGroup(input(fakeNode([ok()], { apps })));
    expect(decodeAll(topUp.transactions)[2].payment!.amount).toBe(1000n * ALGO);
  });

  it('adds the extra fee groupUsage asks for to the main call; ed25519 fees are unchanged', async () => {
    // 9 fee units for 4 transactions at 1000: 5000 on top.
    const node = fakeNode([ok({ groupUsage: 9_000_000 })], { apps });
    const built = await buildStakeGroup(input(node));
    const fees = decodeAll(built.transactions).map((t) => t.fee);
    expect(fees).toEqual([1000n, 1000n, 1000n, 6000n]);
    expect(built.extraFee).toBe(5000n);
    expect(built.fees).toBe(9000n);
  });

  it('a Falcon sender pays at least the Falcon floor on every transaction, the extra on top', async () => {
    mockRoute.mockResolvedValue({ kind: 'falcon', signingAddress: STAKER });
    const node = fakeNode([ok({ groupUsage: 9_000_000 })], { apps });
    const built = await buildStakeGroup(input(node));
    const txns = decodeAll(built.transactions);
    const quote = { minFee: 1000n, perByte: 0n };
    txns.forEach((t) =>
      expect(t.fee).toBeGreaterThanOrEqual(falconMinimumFee(t, quote))
    );
    expect(txns.map((t) => t.fee)).toEqual([3000n, 3000n, 3000n, 8000n]);
    expect(built.scheme).toBe('falcon');
  });

  it('a Falcon sender on a per-byte network is raised to the per-byte floor', async () => {
    mockRoute.mockResolvedValue({ kind: 'falcon', signingAddress: STAKER });
    const node = fakeNode([ok()], { apps, params: { fee: 10n } });
    const built = await buildStakeGroup(input(node));
    const quote = { minFee: 1000n, perByte: 10n };
    decodeAll(built.transactions).forEach((t) =>
      expect(t.fee).toBeGreaterThanOrEqual(falconMinimumFee(t, quote))
    );
  });

  it('simulates first with headroom on the main call and unnamed resources allowed', async () => {
    const node = fakeNode([ok()], { apps });
    await buildStakeGroup(input(node));
    const [first, final] = node.simulateRequests;
    expect(first.allowUnnamedResources).toBe(true);
    expect(first.allowEmptySignatures).toBe(true);
    expect(first.fixSigners).toBe(true);
    expect(first.extraOpcodeBudget ?? 0).toBe(0);
    const simTxns = node.simulatedGroups()[0];
    expect(simTxns.map((t) => t.fee)).toEqual([
      1000n,
      1000n,
      1000n,
      1000n + SIM_FEE_HEADROOM,
    ]);
    expect(final.allowUnnamedResources ?? false).toBe(false);
  });

  it('the final simulate runs on the exact bytes returned', async () => {
    const node = fakeNode([ok()], { apps });
    const built = await buildStakeGroup(input(node));
    const final = node.simulatedGroups()[1];
    expect(
      final.map((t) =>
        algosdk.bytesToBase64(algosdk.encodeUnsignedTransaction(t))
      )
    ).toEqual(built.transactions);
  });

  it('refuses an extra fee above the cap', async () => {
    const node = fakeNode([ok({ groupUsage: 300_000_000 })], { apps });
    await expect(buildStakeGroup(input(node))).rejects.toMatchObject({
      kind: 'feeTooHigh',
    });
    expect(node.simulateRequests).toHaveLength(1);
  });

  it('refuses a node that reports no groupUsage', async () => {
    const node = fakeNode([ok({ groupUsage: undefined })], { apps });
    await expect(buildStakeGroup(input(node))).rejects.toMatchObject({
      kind: 'nodeTooOld',
    });
  });

  it('refuses when the network is no longer active, before any simulate', async () => {
    mockActive.id = 'voi-mainnet';
    const node = fakeNode([ok()], { apps });
    await expect(buildStakeGroup(input(node))).rejects.toBeInstanceOf(
      NetworkChangedError
    );
    expect(node.simulateRequests).toHaveLength(0);
  });

  it('maps a simulate failure', async () => {
    const node = fakeNode(
      [{ failureMessage: 'logic eval error: must stake at least the minimum' }],
      { apps }
    );
    const error = await buildStakeGroup(input(node)).catch((e) => e);
    expect(error).toBeInstanceOf(RetiError);
    expect(error.kind).toBe('belowMinimum');
  });

  it('maps a failure of the final simulate', async () => {
    const node = fakeNode(
      [ok(), { failureMessage: 'transaction rejected: overspend' }],
      { apps }
    );
    await expect(buildStakeGroup(input(node))).rejects.toMatchObject({
      kind: 'insufficientBalance',
    });
  });

  it('refuses a pool the registry did not create', async () => {
    const node = fakeNode([ok()], {
      apps: {
        [POOL_APP.toString()]: poolApp(POOL_APP, 7n, 2n, {
          creator: STAKER,
        }),
      },
    });
    await expect(buildStakeGroup(input(node))).rejects.toMatchObject({
      kind: 'unverifiedPool',
    });
    expect(node.appReads).toEqual([POOL_APP]);
  });

  it('packs the unnamed resources into the app calls', async () => {
    const box = { app: REGISTRY, name: new Uint8Array([1, 2, 3]) };
    const node = fakeNode(
      [ok({ unnamed: { boxes: [box], apps: [POOL_APP], extraBoxRefs: 1 } })],
      { apps }
    );
    const built = await buildStakeGroup(input(node));
    const calls = decodeAll(built.transactions).filter(
      (t) => t.type === 'appl'
    );
    const boxes = calls.flatMap((t) => t.applicationCall!.boxes);
    // On a call to the registry, so it is that call's own box (index 0).
    const withBox = calls.find((t) =>
      t.applicationCall!.boxes.some((b) => b.name.length === 3)
    )!;
    expect(withBox.applicationCall!.appIndex).toBe(REGISTRY);
    expect(withBox.applicationCall!.boxes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ appIndex: 0n, name: box.name }),
      ])
    );
    expect(boxes.filter((b) => b.name.length === 0)).toHaveLength(1);
    expect(calls.flatMap((t) => t.applicationCall!.foreignApps)).toContain(
      POOL_APP
    );
  });

  it('registers the exact bytes it returns, on its network', async () => {
    const built = await buildStakeGroup(input(fakeNode([ok()], { apps })));
    expect(isWalletBuiltGroup(built.transactions, NETWORK)).toBe(true);
    expect(built.networkId).toBe(NETWORK);
  });

  it('lets the registration lapse well before the group can expire', async () => {
    const start = Date.now();
    const built = await buildStakeGroup(input(fakeNode([ok()], { apps })));
    // MAX_VALIDITY_ROUNDS at 2 s a round, faster than Algorand's ~2.8 s.
    const fastestExpiry = Number(MAX_VALIDITY_ROUNDS) * 2000;
    expect(
      isWalletBuiltGroup(built.transactions, NETWORK, start + 4 * 60 * 1000)
    ).toBe(true);
    expect(
      isWalletBuiltGroup(built.transactions, NETWORK, start + fastestExpiry)
    ).toBe(false);
  });

  it('passes the gating value to addStake', async () => {
    const built = await buildStakeGroup(
      input(fakeNode([ok()], { apps }), { valueToVerify: 31566704n })
    );
    const args = decodeAll(built.transactions)[3].applicationCall!.appArgs;
    expect(algosdk.bytesToBigInt(args[2])).toBe(31566704n);
  });

  it('keeps the window narrow enough for the pool to read block firstValid - 11', async () => {
    // The pool reads blocks[firstValid - 11]; the AVM allows a block read
    // only for rounds after lastValid - 1002.
    const node = fakeNode([ok()], {
      apps,
      params: { firstValid: 100n, lastValid: 5000n },
    });
    const built = await buildStakeGroup(input(node));
    decodeAll(built.transactions).forEach((t) => {
      expect(t.lastValid - 1002n).toBeLessThan(t.firstValid - 11n);
      expect(t.lastValid - t.firstValid).toBe(MAX_VALIDITY_ROUNDS);
    });
  });
});
