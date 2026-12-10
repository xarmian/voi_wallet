/**
 * Réti stake, withdraw and claim groups, built, checked and registered for
 * signing.
 *
 * Stake:    [opt-in?, registry gas() "1", registry gas() "2",
 *            pay staker -> registry address (stake + any storage fee),
 *            registry addStake(pay, validatorId, valueToVerify)]
 * Withdraw: [opt-in?, pool gas() "1", pool gas() "2",
 *            pool removeStake(staker, amount | 0 for all)]
 * Claim:    [opt-in?, pool gas() "1", pool gas() "2", pool claimTokens()]
 * The opt-in goes first: removeStake and claimTokens pay the reward token
 * out through an inner transfer (pool 1 pays it directly; any other pool
 * has the registry ask pool 1 to pay it).
 *
 * A build: simulate with ed25519 fees and headroom on the main call and
 * unnamed resources allowed; map a refusal; size the extra fee the inner
 * transactions need from groupUsage (capped); verify the pool; pack the
 * resources; rebuild with the sender's own fees (each Falcon slot pays its
 * own floor, never pooled, with the extra on the main call); compute the
 * group id; check every invariant; simulate the exact bytes again with no
 * unnamed resources; register them as a wallet-built group. The active
 * network is checked first, before each simulate and at the end.
 *
 * Portions adapted from Réti (https://github.com/algorandfoundation/reti),
 * Copyright (c) 2024 Algorand Foundation, MIT License. See LICENSE.reti.txt.
 */
import algosdk from 'algosdk';
import type { NetworkService } from '@/services/network';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import {
  MAX_UINT64,
  applyFalconPerByteFee,
  falconMinimumFee,
  senderFeeParams,
  type FeeQuote,
  type SenderFeeParams,
  type SignerScheme,
} from '@/services/transactions/pqFees';
import { registerWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import type { NetworkId } from '@/types/network';
import { ARC4_RETURN_TAG_HEX, METHODS, bytesToHex, uint64Bytes } from './abi';
import type { PoolKey, Validator } from './decode';
import { RetiError, mapSimulateFailure, timed } from './errors';
import { loadPoolEntry } from './reads';
import {
  packGroupResources,
  type AppCallSpec,
  type SimulatedResources,
} from './resources';
import type { RetiSource } from './source';
import { verifyPool } from './verify';

/** Fee headroom on the main call while simulating; also the extra-fee cap. */
export const SIM_FEE_HEADROOM = 240_000n;
/**
 * The validity window of a built group, in rounds. A pool reads
 * blocks[firstValid - 11] when it rolls its bin over, and the AVM allows a
 * block read only for rounds after lastValid - 1002, so the window must stay
 * under 991 rounds. 200 is what Réti's own client uses for addStake.
 */
export const MAX_VALIDITY_ROUNDS = 200n;
/**
 * How long a built group stays registered for review and signing: well
 * inside MAX_VALIDITY_ROUNDS (about 9 minutes at Algorand's block time), so
 * a review left open lapses before its group can no longer be sent.
 */
export const GROUP_REVIEW_TTL_MS = 5 * 60 * 1000;
const FEE_UNIT = 1_000_000n;

type CallSpec = AppCallSpec & { args: Uint8Array[]; note?: Uint8Array };
type PaySpec = {
  type: 'pay';
  sender: string;
  receiver: string;
  amount: bigint;
};
type OptInSpec = { type: 'axfer'; sender: string; assetId: bigint };
type Spec = CallSpec | PaySpec | OptInSpec;

export interface GroupContext {
  source: RetiSource;
  networkService: Pick<NetworkService, 'getSuggestedParams'>;
  staker: string;
}

export interface StakeGroupInput extends GroupContext {
  /** The validator, freshly read. */
  validator: Validator;
  /** The stake, net of any storage fee. */
  amount: bigint;
  /** addStakerMbr on the staker's first stake ever, else 0. */
  storageFee: bigint;
  /** The gating asset or NFD offered to the contract; 0 for none. */
  valueToVerify: bigint;
  /** Add an opt-in to the validator's reward token. */
  optIn: boolean;
}

export interface WithdrawGroupInput extends GroupContext {
  validator: Validator;
  /** The staker's pool, from their pool set. */
  pool: PoolKey;
  /** The amount to withdraw; 0 withdraws everything. */
  amount: bigint;
  optIn: boolean;
}

export interface ClaimGroupInput extends GroupContext {
  validator: Validator;
  /** The staker's pool, from their pool set. */
  pool: PoolKey;
  /** The pending reward token in this pool, freshly read. */
  rewardTokenBalance: bigint;
  optIn: boolean;
}

export interface BuiltStakingGroup {
  kind: 'stake' | 'withdraw' | 'claim';
  networkId: NetworkId;
  /** The unsigned transactions, base64, in group order. */
  transactions: string[];
  /** The pool the stake goes to (from the contract) or leaves (verified). */
  pool: PoolKey;
  /** What the payment sends the registry: stake plus any storage fee. */
  payment: bigint;
  /** Every fee in the group. */
  fees: bigint;
  /** The part of `fees` the inner transactions need. */
  extraFee: bigint;
  /** The part of `fees` a post-quantum signature costs. */
  postQuantumFees: bigint;
  /** Payment plus fees, from the final bytes. */
  totalLeaving: bigint;
  scheme: SignerScheme;
  optInAssetId: bigint | null;
  firstValid: bigint;
  lastValid: bigint;
}

function appCall(
  sender: string,
  appId: bigint,
  args: Uint8Array[],
  note?: string
): CallSpec {
  return {
    type: 'appl',
    sender,
    appId,
    args,
    note: note === undefined ? undefined : new TextEncoder().encode(note),
    accounts: [],
    foreignApps: [],
    foreignAssets: [],
    boxes: [],
  };
}

function makeTxn(
  spec: Spec,
  suggestedParams: algosdk.SuggestedParams
): algosdk.Transaction {
  switch (spec.type) {
    case 'appl':
      return algosdk.makeApplicationCallTxnFromObject({
        sender: spec.sender,
        appIndex: spec.appId,
        onComplete: algosdk.OnApplicationComplete.NoOpOC,
        appArgs: spec.args,
        accounts: spec.accounts,
        foreignApps: spec.foreignApps,
        foreignAssets: spec.foreignAssets,
        boxes: spec.boxes.map((b) => ({ appIndex: b.appIndex, name: b.name })),
        note: spec.note,
        suggestedParams,
      });
    case 'pay':
      return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: spec.sender,
        receiver: spec.receiver,
        amount: spec.amount,
        suggestedParams,
      });
    case 'axfer':
      return algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
        sender: spec.sender,
        receiver: spec.sender,
        assetIndex: spec.assetId,
        amount: 0n,
        suggestedParams,
      });
  }
}

/** Params with the validity window cut to MAX_VALIDITY_ROUNDS. */
function windowed(params: algosdk.SuggestedParams): algosdk.SuggestedParams {
  const first = BigInt(params.firstValid);
  const last = BigInt(params.lastValid);
  const cap = first + MAX_VALIDITY_ROUNDS;
  return { ...params, lastValid: last < cap ? last : cap };
}

function regroup(txns: algosdk.Transaction[]): void {
  for (const txn of txns) txn.group = undefined;
  algosdk.assignGroupID(txns);
}

async function simulate(
  source: RetiSource,
  txns: algosdk.Transaction[],
  allowUnnamedResources: boolean
): Promise<algosdk.modelsv2.SimulateTransactionGroupResult> {
  assertActiveNetwork(source.networkId);
  const request = new algosdk.modelsv2.SimulateRequest({
    txnGroups: [
      new algosdk.modelsv2.SimulateRequestTransactionGroup({
        txns: txns.map((txn) => new algosdk.SignedTransaction({ txn })),
      }),
    ],
    allowEmptySignatures: true,
    allowUnnamedResources,
    fixSigners: true,
  });
  const response = await timed(source.algod.simulateTransactions(request).do());
  const group = response.txnGroups?.[0];
  if (!group)
    throw new RetiError('simulateFailed', 'The node gave no simulate result.');
  if (group.failureMessage) throw mapSimulateFailure(group.failureMessage);
  return group;
}

/** The fee the inner transactions need beyond each transaction's minimum. */
function extraFeeOf(
  group: algosdk.modelsv2.SimulateTransactionGroupResult,
  count: number,
  minFee: bigint
): bigint {
  if (group.groupUsage === undefined || group.groupUsage === null)
    throw new RetiError(
      'nodeTooOld',
      'This node is too old to size the fee. Nothing was signed.'
    );
  const usage = BigInt(group.groupUsage);
  const needed = (usage * minFee + FEE_UNIT - 1n) / FEE_UNIT;
  const own = BigInt(count) * minFee;
  const extra = needed > own ? needed - own : 0n;
  if (extra > SIM_FEE_HEADROOM)
    throw new RetiError(
      'feeTooHigh',
      'The network asks for an unusually high fee. Nothing was signed.'
    );
  return extra;
}

/** The main call's ARC-4 return value, or undefined. */
function returnOf(
  group: algosdk.modelsv2.SimulateTransactionGroupResult,
  index: number,
  method: algosdk.ABIMethod
): algosdk.ABIValue | undefined {
  const logs = group.txnResults[index]?.txnResult?.logs;
  const last = logs?.[logs.length - 1];
  if (
    !last ||
    last.length < 4 ||
    bytesToHex(last.slice(0, 4)) !== ARC4_RETURN_TAG_HEX
  )
    return undefined;
  try {
    return (method.returns.type as algosdk.ABIType).decode(last.slice(4));
  } catch {
    return undefined;
  }
}

async function assertVerifiedPool(
  source: RetiSource,
  validator: Validator,
  key: PoolKey
): Promise<void> {
  const entry =
    key.validatorId === validator.id
      ? await loadPoolEntry(source, key.poolAppId)
      : null;
  const result = verifyPool(key.poolAppId, key, {
    registryAppId: source.registryAppId,
    creator: entry?.creator,
    state: entry?.state,
    validator,
  });
  if (!result.ok)
    throw new RetiError(
      'unverifiedPool',
      "This pool couldn't be verified as one of the validator's. Nothing was signed."
    );
}

/** Σ what `staker` sends in `txns`: its payments and its fees. */
export function totalLeavingFrom(
  txns: readonly algosdk.Transaction[],
  staker: string
): bigint {
  let total = 0n;
  for (const txn of txns) {
    if (txn.sender.toString() !== staker) continue;
    total += txn.fee;
    if (txn.type === 'pay' && txn.payment) total += txn.payment.amount;
  }
  return total;
}

interface Plan {
  kind: 'stake' | 'withdraw' | 'claim';
  specs: Spec[];
  /** The main call's index (the last). */
  main: number;
  method: algosdk.ABIMethod;
  /** Called after the first simulate; returns the pool to use. */
  poolFrom: (
    group: algosdk.modelsv2.SimulateTransactionGroupResult
  ) => Promise<PoolKey>;
  invariants: Omit<InvariantContext, 'quote'>;
  payment: bigint;
  optInAssetId: bigint | null;
}

async function build(
  ctx: GroupContext,
  plan: Plan
): Promise<BuiltStakingGroup> {
  const { source, staker } = ctx;
  assertActiveNetwork(source.networkId);
  const fee: SenderFeeParams = await senderFeeParams(
    ctx.networkService,
    staker,
    source.networkId
  );
  const minFee = fee.quote.minFee;

  // Simulate as ed25519 at the minimum fee, with headroom on the main call.
  const simParams = windowed({ ...fee.params, flatFee: true, fee: minFee });
  const simTxns = plan.specs.map((spec) => makeTxn(spec, simParams));
  simTxns[plan.main].fee = minFee + SIM_FEE_HEADROOM;
  regroup(simTxns);
  const simGroup = await simulate(source, simTxns, true);
  const extra = extraFeeOf(simGroup, simTxns.length, minFee);
  const pool = await plan.poolFrom(simGroup);

  // Resources, then the real fees.
  const specs = packGroupResources(
    plan.specs,
    simGroup as unknown as SimulatedResources
  );
  const params = windowed(fee.params);
  const txns = specs.map((spec) => makeTxn(spec, params));
  regroup(txns);
  for (const txn of txns) applyFalconPerByteFee(txn, fee);
  const mainFee = txns[plan.main].fee + extra;
  if (mainFee > MAX_UINT64)
    throw new RetiError('feeTooHigh', 'The fee is out of range.');
  txns[plan.main].fee = mainFee;
  for (let pass = 0; ; pass++) {
    regroup(txns);
    let raised = false;
    for (const txn of txns) {
      const before = txn.fee;
      applyFalconPerByteFee(txn, fee);
      raised ||= txn.fee !== before;
    }
    if (!raised) break;
    if (pass >= 3)
      throw new RetiError('groupInvalid', "The fee couldn't be settled.");
  }

  const quote = fee.quote;
  assertGroupInvariants(txns, { ...plan.invariants, quote });
  await simulate(source, txns, false);
  assertActiveNetwork(source.networkId);

  const transactions = txns.map((txn) =>
    algosdk.bytesToBase64(algosdk.encodeUnsignedTransaction(txn))
  );
  const fees = txns.reduce((sum, txn) => sum + txn.fee, 0n);
  const ed25519Fees = BigInt(txns.length) * minFee + extra;
  registerWalletBuiltGroup(
    transactions,
    source.networkId,
    Date.now(),
    GROUP_REVIEW_TTL_MS
  );
  return {
    kind: plan.kind,
    networkId: source.networkId,
    transactions,
    pool,
    payment: plan.payment,
    fees,
    extraFee: extra,
    postQuantumFees:
      fee.scheme === 'falcon' && fees > ed25519Fees ? fees - ed25519Fees : 0n,
    totalLeaving: totalLeavingFrom(txns, staker),
    scheme: fee.scheme,
    optInAssetId: plan.optInAssetId,
    firstValid: txns[0].firstValid,
    lastValid: txns[0].lastValid,
  };
}

/** Build, check and register a stake group. */
export async function buildStakeGroup(
  input: StakeGroupInput
): Promise<BuiltStakingGroup> {
  const { source, staker, validator } = input;
  const rewardTokenId = validator.config.rewardTokenId;
  if (input.optIn && rewardTokenId === 0n)
    throw new RetiError('groupInvalid', 'This validator has no reward token.');
  const payment = input.amount + input.storageFee;
  const specs: Spec[] = [];
  if (input.optIn)
    specs.push({ type: 'axfer', sender: staker, assetId: rewardTokenId });
  specs.push(
    appCall(staker, source.registryAppId, [METHODS.gas.getSelector()], '1'),
    appCall(staker, source.registryAppId, [METHODS.gas.getSelector()], '2'),
    {
      type: 'pay',
      sender: staker,
      receiver: source.registryAddress,
      amount: payment,
    },
    appCall(staker, source.registryAppId, [
      METHODS.addStake.getSelector(),
      uint64Bytes(validator.id),
      uint64Bytes(input.valueToVerify),
    ])
  );
  const main = specs.length - 1;
  return build(input, {
    kind: 'stake',
    specs,
    main,
    method: METHODS.addStake,
    poolFrom: async (group) => {
      const value = returnOf(group, main, METHODS.addStake);
      const parts = Array.isArray(value) ? value : [];
      const [validatorId, poolId, poolAppId] = parts.map((v) =>
        typeof v === 'bigint' ? v : BigInt(v as number)
      );
      if (parts.length !== 3 || validatorId !== validator.id)
        throw new RetiError(
          'unverifiedPool',
          "The registry didn't name a pool for this stake. Nothing was signed."
        );
      const key = { validatorId, poolId, poolAppId };
      await assertVerifiedPool(source, validator, key);
      return key;
    },
    invariants: {
      kind: 'stake',
      staker,
      registryAppId: source.registryAppId,
      genesisHash: source.genesisHash,
      validatorId: validator.id,
      payment,
      rewardTokenId,
    },
    payment,
    optInAssetId: input.optIn ? rewardTokenId : null,
  });
}

/** Build, check and register a withdraw group, only for a verified pool. */
export async function buildWithdrawGroup(
  input: WithdrawGroupInput
): Promise<BuiltStakingGroup> {
  const { source, staker, validator, pool } = input;
  assertActiveNetwork(source.networkId);
  await assertVerifiedPool(source, validator, pool);
  const rewardTokenId = validator.config.rewardTokenId;
  if (input.optIn && rewardTokenId === 0n)
    throw new RetiError('groupInvalid', 'This validator has no reward token.');
  const specs: Spec[] = [];
  if (input.optIn)
    specs.push({ type: 'axfer', sender: staker, assetId: rewardTokenId });
  specs.push(
    appCall(staker, pool.poolAppId, [METHODS.gas.getSelector()], '1'),
    appCall(staker, pool.poolAppId, [METHODS.gas.getSelector()], '2'),
    appCall(staker, pool.poolAppId, [
      METHODS.removeStake.getSelector(),
      algosdk.decodeAddress(staker).publicKey,
      uint64Bytes(input.amount),
    ])
  );
  return build(input, {
    kind: 'withdraw',
    specs,
    main: specs.length - 1,
    method: METHODS.removeStake,
    poolFrom: async () => pool,
    invariants: {
      kind: 'withdraw',
      staker,
      registryAppId: source.registryAppId,
      genesisHash: source.genesisHash,
      validatorId: validator.id,
      poolAppId: pool.poolAppId,
      payment: 0n,
      rewardTokenId,
    },
    payment: 0n,
    optInAssetId: input.optIn ? rewardTokenId : null,
  });
}

/**
 * Build, check and register a claim of the reward token pending in one
 * verified pool, without withdrawing any stake.
 */
export async function buildClaimGroup(
  input: ClaimGroupInput
): Promise<BuiltStakingGroup> {
  const { source, staker, validator, pool } = input;
  assertActiveNetwork(source.networkId);
  await assertVerifiedPool(source, validator, pool);
  const rewardTokenId = validator.config.rewardTokenId;
  if (rewardTokenId === 0n)
    throw new RetiError('groupInvalid', 'This validator has no reward token.');
  if (input.rewardTokenBalance <= 0n)
    throw new RetiError(
      'groupInvalid',
      'Nothing to claim from this pool right now.'
    );
  const specs: Spec[] = [];
  if (input.optIn)
    specs.push({ type: 'axfer', sender: staker, assetId: rewardTokenId });
  specs.push(
    appCall(staker, pool.poolAppId, [METHODS.gas.getSelector()], '1'),
    appCall(staker, pool.poolAppId, [METHODS.gas.getSelector()], '2'),
    appCall(staker, pool.poolAppId, [METHODS.claimTokens.getSelector()])
  );
  return build(input, {
    kind: 'claim',
    specs,
    main: specs.length - 1,
    method: METHODS.claimTokens,
    poolFrom: async () => pool,
    invariants: {
      kind: 'claim',
      staker,
      registryAppId: source.registryAppId,
      genesisHash: source.genesisHash,
      validatorId: validator.id,
      poolAppId: pool.poolAppId,
      payment: 0n,
      rewardTokenId,
    },
    payment: 0n,
    optInAssetId: input.optIn ? rewardTokenId : null,
  });
}

export type InvariantRule =
  | 'sender'
  | 'rekey'
  | 'close'
  | 'genesis'
  | 'validity'
  | 'fee'
  | 'group'
  | 'payment'
  | 'appCall'
  | 'assetTransfer'
  | 'shape'
  | 'removeStakeAddress'
  | 'addStakeValidator'
  | 'claimArgs'
  | 'claimToken';

export class GroupInvariantError extends RetiError {
  constructor(public readonly rule: InvariantRule) {
    super(
      'groupInvalid',
      `The built transactions failed a safety check (${rule}). Nothing was signed.`
    );
    this.name = 'GroupInvariantError';
  }
}

export interface InvariantContext {
  kind: 'stake' | 'withdraw' | 'claim';
  staker: string;
  registryAppId: bigint;
  /** The network's genesis hash, base64. */
  genesisHash: string;
  /** The validator the summary names. */
  validatorId: bigint;
  /** Withdraw and claim: the verified pool's app. */
  poolAppId?: bigint;
  /** Stake: what the payment must send. */
  payment: bigint;
  rewardTokenId: bigint;
  quote: FeeQuote;
}

const sameBytes = (a: Uint8Array | undefined, b: Uint8Array) =>
  !!a && a.length === b.length && a.every((byte, i) => byte === b[i]);

const selectorOf = (txn: algosdk.Transaction) => {
  const first = txn.applicationCall?.appArgs[0];
  return first ? bytesToHex(first) : '';
};

/**
 * Throws GroupInvariantError naming the first rule `txns` break: senders,
 * no rekey or close, the network, the validity window, the fee cap, the
 * group id, the payment, the apps called, the opt-in, the order, and the
 * main call's arguments.
 */
export function assertGroupInvariants(
  txns: readonly algosdk.Transaction[],
  ctx: InvariantContext
): void {
  const fail = (rule: InvariantRule): never => {
    throw new GroupInvariantError(rule);
  };
  const genesis = algosdk.base64ToBytes(ctx.genesisHash);
  if (txns.length === 0) fail('shape');

  for (const txn of txns) {
    if (txn.sender.toString() !== ctx.staker) fail('sender');
    if (txn.rekeyTo) fail('rekey');
    if (txn.payment?.closeRemainderTo || txn.assetTransfer?.closeRemainderTo)
      fail('close');
    if (!sameBytes(txn.genesisHash, genesis)) fail('genesis');
    if (
      txn.lastValid < txn.firstValid ||
      txn.lastValid - txn.firstValid > MAX_VALIDITY_ROUNDS
    )
      fail('validity');
    if (txn.fee > falconMinimumFee(txn, ctx.quote) + SIM_FEE_HEADROOM)
      fail('fee');
  }

  const copies = txns.map((txn) =>
    algosdk.decodeUnsignedTransaction(algosdk.encodeUnsignedTransaction(txn))
  );
  for (const copy of copies) copy.group = undefined;
  const groupId = algosdk.computeGroupID(copies);
  if (txns.some((txn) => !sameBytes(txn.group, groupId))) fail('group');

  const registryAddress = algosdk
    .getApplicationAddress(ctx.registryAppId)
    .toString();
  const calledApp = ctx.kind === 'stake' ? ctx.registryAppId : ctx.poolAppId;
  const payments = txns.filter((txn) => txn.type === 'pay');
  if (ctx.kind === 'stake') {
    const pay = payments[0]?.payment;
    if (
      payments.length !== 1 ||
      !pay ||
      pay.receiver.toString() !== registryAddress ||
      pay.amount !== ctx.payment
    )
      fail('payment');
  } else if (payments.length !== 0) {
    fail('payment');
  }

  txns.forEach((txn, index) => {
    switch (txn.type) {
      case 'pay':
        break;
      case 'appl': {
        const call = txn.applicationCall!;
        if (
          calledApp === undefined ||
          call.appIndex !== calledApp ||
          call.onComplete !== algosdk.OnApplicationComplete.NoOpOC
        )
          fail('appCall');
        break;
      }
      case 'axfer': {
        const axfer = txn.assetTransfer!;
        if (
          ctx.rewardTokenId === 0n ||
          axfer.assetIndex !== ctx.rewardTokenId ||
          axfer.amount !== 0n ||
          axfer.receiver.toString() !== ctx.staker ||
          axfer.assetSender !== undefined ||
          index !== 0
        )
          fail('assetTransfer');
        break;
      }
      default:
        fail('shape');
    }
  });

  // The order: an optional opt-in, gas "1", gas "2", (stake: the payment),
  // then the main call.
  const gas = bytesToHex(METHODS.gas.getSelector());
  const mainSelector = bytesToHex(
    (ctx.kind === 'stake'
      ? METHODS.addStake
      : ctx.kind === 'claim'
        ? METHODS.claimTokens
        : METHODS.removeStake
    ).getSelector()
  );
  const body = txns[0].type === 'axfer' ? txns.slice(1) : [...txns];
  const shape =
    ctx.kind === 'stake'
      ? ['appl', 'appl', 'pay', 'appl']
      : ['appl', 'appl', 'appl'];
  if (
    body.length !== shape.length ||
    body.some((txn, i) => txn.type !== shape[i]) ||
    selectorOf(body[0]) !== gas ||
    selectorOf(body[1]) !== gas ||
    selectorOf(body[body.length - 1]) !== mainSelector
  )
    fail('shape');

  const args = body[body.length - 1].applicationCall!.appArgs;
  if (ctx.kind === 'claim') {
    if (args.length !== 1) fail('claimArgs');
    if (ctx.rewardTokenId === 0n) fail('claimToken');
  } else if (ctx.kind === 'withdraw') {
    const staker = algosdk.decodeAddress(ctx.staker).publicKey;
    if (!sameBytes(args[1], staker)) fail('removeStakeAddress');
  } else if (
    args[1]?.length !== 8 ||
    algosdk.bytesToBigInt(args[1]) !== ctx.validatorId
  ) {
    fail('addStakeValidator');
  }
}
