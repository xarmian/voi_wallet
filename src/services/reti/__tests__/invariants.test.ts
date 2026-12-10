/**
 * assertGroupInvariants: every rule a built stake, withdraw or claim group
 * must keep before it is handed to the signer, each with a group that breaks
 * it.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import algosdk from 'algosdk';
import { METHODS } from '../abi';
import {
  assertGroupInvariants,
  GroupInvariantError,
  type InvariantContext,
} from '../groups';
import { MAINNET_GENESIS } from './fakeAlgod';
import { REGISTRY, REGISTRY_ADDRESS, REWARD_TOKEN, STAKER } from './groupFakes';

const GH = algosdk.base64ToBytes(MAINNET_GENESIS);
const OTHER = algosdk.encodeAddress(new Uint8Array(32).fill(9));
const POOL_APP = 1000n;
const AMOUNT = 1_000_000_000n;
const quote = { minFee: 1000n, perByte: 0n };

const params = (
  over: Partial<algosdk.SuggestedParams> = {}
): algosdk.SuggestedParams => ({
  flatFee: true,
  fee: 1000n,
  minFee: 1000n,
  firstValid: 1000n,
  lastValid: 1200n,
  genesisID: 'mainnet-v1.0',
  genesisHash: GH,
  ...over,
});

interface Over {
  sender?: string;
  fee?: bigint;
  params?: Partial<algosdk.SuggestedParams>;
  rekeyTo?: string;
}

const appCall = (
  appIndex: bigint,
  appArgs: Uint8Array[],
  note: string,
  o: Over = {}
) =>
  algosdk.makeApplicationCallTxnFromObject({
    sender: o.sender ?? STAKER,
    appIndex,
    onComplete: algosdk.OnApplicationComplete.NoOpOC,
    appArgs,
    note: new TextEncoder().encode(note),
    rekeyTo: o.rekeyTo,
    suggestedParams: params({ fee: o.fee ?? 1000n, ...o.params }),
  });
const gas = (app: bigint, note: string, o?: Over) =>
  appCall(app, [METHODS.gas.getSelector()], note, o);
const addStake = (validatorId = 7n, o?: Over) =>
  appCall(
    REGISTRY,
    [
      METHODS.addStake.getSelector(),
      algosdk.bigIntToBytes(validatorId, 8),
      algosdk.bigIntToBytes(0n, 8),
    ],
    'main',
    o
  );
const removeStake = (staker = STAKER, o?: Over) =>
  appCall(
    POOL_APP,
    [
      METHODS.removeStake.getSelector(),
      algosdk.decodeAddress(staker).publicKey,
      algosdk.bigIntToBytes(0n, 8),
    ],
    'main',
    o
  );
/** claimTokens() by its literal selector, independent of the ABI table. */
const CLAIM_TOKENS = algosdk.hexToBytes('f5892d56');
const claimTokens = (extra: Uint8Array[] = [], o?: Over) =>
  appCall(POOL_APP, [CLAIM_TOKENS, ...extra], 'main', o);
const pay = (
  o: Over & { receiver?: string; amount?: bigint; close?: string } = {}
) =>
  algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: o.sender ?? STAKER,
    receiver: o.receiver ?? REGISTRY_ADDRESS,
    amount: o.amount ?? AMOUNT,
    closeRemainderTo: o.close,
    rekeyTo: o.rekeyTo,
    suggestedParams: params({ fee: o.fee ?? 1000n, ...o.params }),
  });
const optIn = (
  o: Over & {
    asset?: bigint;
    amount?: bigint;
    receiver?: string;
    close?: string;
  } = {}
) =>
  algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: o.sender ?? STAKER,
    receiver: o.receiver ?? STAKER,
    assetIndex: o.asset ?? REWARD_TOKEN,
    amount: o.amount ?? 0n,
    closeRemainderTo: o.close,
    suggestedParams: params({ fee: o.fee ?? 1000n, ...o.params }),
  });

const group = (txns: algosdk.Transaction[]) => algosdk.assignGroupID(txns);

const stakeCtx: InvariantContext = {
  kind: 'stake',
  staker: STAKER,
  registryAppId: REGISTRY,
  genesisHash: MAINNET_GENESIS,
  validatorId: 7n,
  payment: AMOUNT,
  rewardTokenId: REWARD_TOKEN,
  quote,
};
const withdrawCtx: InvariantContext = {
  kind: 'withdraw',
  staker: STAKER,
  registryAppId: REGISTRY,
  genesisHash: MAINNET_GENESIS,
  validatorId: 7n,
  poolAppId: POOL_APP,
  payment: 0n,
  rewardTokenId: REWARD_TOKEN,
  quote,
};

const claimCtx: InvariantContext = {
  ...withdrawCtx,
  kind: 'claim',
};

const stake = (parts: Partial<Record<string, algosdk.Transaction>> = {}) =>
  group(
    [
      parts.optIn,
      parts.gas1 ?? gas(REGISTRY, '1'),
      parts.gas2 ?? gas(REGISTRY, '2'),
      parts.pay ?? pay(),
      parts.main ?? addStake(),
    ].filter((t): t is algosdk.Transaction => !!t)
  );
const withdraw = (parts: Partial<Record<string, algosdk.Transaction>> = {}) =>
  group(
    [
      parts.optIn,
      parts.gas1 ?? gas(POOL_APP, '1'),
      parts.gas2 ?? gas(POOL_APP, '2'),
      parts.main ?? removeStake(),
    ].filter((t): t is algosdk.Transaction => !!t)
  );

const claim = (parts: Partial<Record<string, algosdk.Transaction>> = {}) =>
  group(
    [
      parts.optIn,
      parts.gas1 ?? gas(POOL_APP, '1'),
      parts.gas2 ?? gas(POOL_APP, '2'),
      parts.main ?? claimTokens(),
    ].filter((t): t is algosdk.Transaction => !!t)
  );

function ruleOf(txns: algosdk.Transaction[], ctx: InvariantContext) {
  try {
    assertGroupInvariants(txns, ctx);
  } catch (error) {
    if (error instanceof GroupInvariantError) return error.rule;
    throw error;
  }
  return null;
}

describe('assertGroupInvariants', () => {
  it('passes a valid stake group, with or without the opt-in', () => {
    expect(ruleOf(stake(), stakeCtx)).toBeNull();
    expect(ruleOf(stake({ optIn: optIn() }), stakeCtx)).toBeNull();
  });

  it('passes a valid withdraw group, with or without the opt-in', () => {
    expect(ruleOf(withdraw(), withdrawCtx)).toBeNull();
    expect(ruleOf(withdraw({ optIn: optIn() }), withdrawCtx)).toBeNull();
  });

  it('every sender is the staker', () => {
    expect(
      ruleOf(stake({ gas1: gas(REGISTRY, '1', { sender: OTHER }) }), stakeCtx)
    ).toBe('sender');
    expect(ruleOf(stake({ pay: pay({ sender: OTHER }) }), stakeCtx)).toBe(
      'sender'
    );
  });

  it('no rekeyTo', () => {
    expect(
      ruleOf(stake({ main: addStake(7n, { rekeyTo: OTHER }) }), stakeCtx)
    ).toBe('rekey');
    expect(ruleOf(stake({ pay: pay({ rekeyTo: OTHER }) }), stakeCtx)).toBe(
      'rekey'
    );
  });

  it('no closeRemainderTo or assetCloseTo', () => {
    expect(ruleOf(stake({ pay: pay({ close: OTHER }) }), stakeCtx)).toBe(
      'close'
    );
    expect(ruleOf(stake({ optIn: optIn({ close: OTHER }) }), stakeCtx)).toBe(
      'close'
    );
  });

  it("the genesis hash is the network's", () => {
    const other = { genesisHash: new Uint8Array(32).fill(3) };
    expect(
      ruleOf(stake({ gas2: gas(REGISTRY, '2', { params: other }) }), stakeCtx)
    ).toBe('genesis');
  });

  it('exactly one payment, to the registry address, for the expected amount', () => {
    expect(ruleOf(stake({ pay: pay({ receiver: OTHER }) }), stakeCtx)).toBe(
      'payment'
    );
    expect(ruleOf(stake({ pay: pay({ amount: AMOUNT + 1n }) }), stakeCtx)).toBe(
      'payment'
    );
    expect(
      ruleOf(
        group([gas(REGISTRY, '1'), gas(REGISTRY, '2'), addStake()]),
        stakeCtx
      )
    ).not.toBeNull();
    expect(
      ruleOf(group([pay(), gas(REGISTRY, '1'), pay(), addStake()]), stakeCtx)
    ).not.toBeNull();
    expect(ruleOf(withdraw({ optIn: pay() }), withdrawCtx)).not.toBeNull();
  });

  it('app calls go only to the registry (stake) or the verified pool (withdraw)', () => {
    expect(ruleOf(stake({ gas1: gas(POOL_APP, '1') }), stakeCtx)).toBe(
      'appCall'
    );
    expect(ruleOf(withdraw({ gas2: gas(REGISTRY, '2') }), withdrawCtx)).toBe(
      'appCall'
    );
    expect(ruleOf(withdraw(), { ...withdrawCtx, poolAppId: 1001n })).toBe(
      'appCall'
    );
  });

  it('an asset transfer is only an opt-in of the reward token, amount 0, to self', () => {
    expect(ruleOf(stake({ optIn: optIn({ asset: 1n }) }), stakeCtx)).toBe(
      'assetTransfer'
    );
    expect(ruleOf(stake({ optIn: optIn({ amount: 1n }) }), stakeCtx)).toBe(
      'assetTransfer'
    );
    expect(ruleOf(stake({ optIn: optIn({ receiver: OTHER }) }), stakeCtx)).toBe(
      'assetTransfer'
    );
    expect(
      ruleOf(stake({ optIn: optIn() }), { ...stakeCtx, rewardTokenId: 0n })
    ).toBe('assetTransfer');
  });

  it('each fee is at most the Falcon floor plus 240,000', () => {
    expect(
      ruleOf(stake({ main: addStake(7n, { fee: 243_000n }) }), stakeCtx)
    ).toBeNull();
    expect(
      ruleOf(stake({ main: addStake(7n, { fee: 243_001n }) }), stakeCtx)
    ).toBe('fee');
    expect(
      ruleOf(stake({ gas1: gas(REGISTRY, '1', { fee: 1_000_000n }) }), stakeCtx)
    ).toBe('fee');
  });

  it('the group id recomputes', () => {
    const txns = stake();
    txns[2].group = new Uint8Array(32).fill(1);
    expect(ruleOf(txns, stakeCtx)).toBe('group');
    const ungrouped = [
      gas(REGISTRY, '1'),
      gas(REGISTRY, '2'),
      pay(),
      addStake(),
    ];
    expect(ruleOf(ungrouped, stakeCtx)).toBe('group');
  });

  it('the validity window is at most 200 rounds', () => {
    const wide = { firstValid: 1000n, lastValid: 1201n };
    expect(ruleOf(stake({ pay: pay({ params: wide }) }), stakeCtx)).toBe(
      'validity'
    );
  });

  it("withdraw's removeStake address argument is the sender", () => {
    expect(ruleOf(withdraw({ main: removeStake(OTHER) }), withdrawCtx)).toBe(
      'removeStakeAddress'
    );
  });

  it("stake's addStake validator id is the summary's validator", () => {
    expect(ruleOf(stake({ main: addStake(8n) }), stakeCtx)).toBe(
      'addStakeValidator'
    );
  });

  it('the main call is last and uses the expected method', () => {
    expect(ruleOf(stake({ main: gas(REGISTRY, 'x') }), stakeCtx)).toBe('shape');
    expect(ruleOf(withdraw({ main: gas(POOL_APP, 'x') }), withdrawCtx)).toBe(
      'shape'
    );
  });
});

describe('assertGroupInvariants for a claim', () => {
  it('passes a valid claim group, with or without the opt-in', () => {
    expect(ruleOf(claim(), claimCtx)).toBeNull();
    expect(ruleOf(claim({ optIn: optIn() }), claimCtx)).toBeNull();
  });

  it('sends no payment', () => {
    expect(ruleOf(claim({ optIn: pay() }), claimCtx)).toBe('payment');
  });

  it('calls only the verified pool', () => {
    expect(ruleOf(claim({ gas1: gas(REGISTRY, '1') }), claimCtx)).toBe(
      'appCall'
    );
    expect(
      ruleOf(claim({ main: appCall(1001n, [CLAIM_TOKENS], 'main') }), claimCtx)
    ).toBe('appCall');
    expect(ruleOf(claim(), { ...claimCtx, poolAppId: 1001n })).toBe('appCall');
  });

  it('the main call is claimTokens() with no other argument', () => {
    expect(
      ruleOf(
        claim({ main: claimTokens([algosdk.bigIntToBytes(1n, 8)]) }),
        claimCtx
      )
    ).toBe('claimArgs');
  });

  it('the main call is last and uses claimTokens', () => {
    expect(ruleOf(claim({ main: removeStake() }), claimCtx)).toBe('shape');
    expect(ruleOf(claim({ main: gas(POOL_APP, 'x') }), claimCtx)).toBe('shape');
  });

  it('an opt-in is only of the reward token', () => {
    expect(ruleOf(claim({ optIn: optIn({ asset: 1n }) }), claimCtx)).toBe(
      'assetTransfer'
    );
  });

  it('the validator has a reward token', () => {
    expect(ruleOf(claim(), { ...claimCtx, rewardTokenId: 0n })).toBe(
      'claimToken'
    );
  });
});
