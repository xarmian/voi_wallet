/**
 * Decoders for the Réti registry's boxes, its pools' global state and its
 * events.
 *
 * Portions adapted from Réti (https://github.com/algorandfoundation/reti),
 * Copyright (c) 2024 Algorand Foundation, MIT License. See LICENSE.reti.txt.
 */
import algosdk from 'algosdk';
import {
  MAX_POOLS_PER_STAKER,
  POOL_KEY_BYTE_LEN,
  POOL_STATE_KEYS,
  STAKE_ADDED_EVENT_TYPE,
  STAKE_ADDED_SELECTOR_HEX,
  STAKE_REMOVED_EVENT_TYPE,
  STAKE_REMOVED_SELECTOR_HEX,
  STAKER_POOL_SET_BYTE_LEN,
  VALIDATOR_BOX_PREFIX,
  VALIDATOR_INFO_BYTE_LEN,
  VALIDATOR_INFO_TYPE,
  bytesToHex,
} from './abi';

export interface ValidatorConfig {
  id: bigint;
  owner: string;
  manager: string;
  nfdForInfo: bigint;
  entryGatingType: bigint;
  entryGatingAddress: string;
  entryGatingAssets: readonly bigint[];
  gatingAssetMinBalance: bigint;
  rewardTokenId: bigint;
  rewardPerPayout: bigint;
  epochRoundLength: bigint;
  percentToValidator: bigint;
  validatorCommissionAddress: string;
  minEntryStake: bigint;
  maxAlgoPerPool: bigint;
  poolsPerNode: bigint;
  sunsettingOn: bigint;
  sunsettingTo: bigint;
}

export interface ValidatorState {
  numPools: bigint;
  totalStakers: bigint;
  totalAlgoStaked: bigint;
  rewardTokenHeldBack: bigint;
}

export interface PoolInfo {
  /** 1-based, as the contract numbers pools. */
  poolId: bigint;
  poolAppId: bigint;
  totalStakers: bigint;
  totalAlgoStaked: bigint;
}

export interface Validator {
  id: bigint;
  config: ValidatorConfig;
  state: ValidatorState;
  /** The pools in order, up to the first empty slot. */
  pools: readonly PoolInfo[];
}

/** A staker's entry in the registry: which validator and pool. */
export interface PoolKey {
  validatorId: bigint;
  poolId: bigint;
  poolAppId: bigint;
}

export interface PoolGlobalState {
  creatorApp?: bigint;
  validatorId?: bigint;
  poolId?: bigint;
  numStakers?: bigint;
  staked?: bigint;
  minEntryStake?: bigint;
  lastPayout?: bigint;
  /** Moving average of the pool's APR, in hundredths of a percent. */
  ewma?: bigint;
  roundsPerDay?: bigint;
}

/** What decodeValidatorInfo returns: the struct as ABI values. */
export type ValidatorInfoTuple = algosdk.ABIValue[];

export class RetiDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetiDecodeError';
  }
}

/** The validator id of a `v` box name, or null for any other name. */
export function decodeValidatorBoxName(name: Uint8Array): bigint | null {
  if (name.length !== 9 || name[0] !== VALIDATOR_BOX_PREFIX[0]) return null;
  return algosdk.bytesToBigInt(name.slice(1));
}

/** A `v` box name for a validator id. */
export function validatorBoxName(id: bigint): Uint8Array {
  const name = new Uint8Array(9);
  name[0] = VALIDATOR_BOX_PREFIX[0];
  name.set(algosdk.bigIntToBytes(id, 8), 1);
  return name;
}

/** Decode a validator box's value. Throws unless it is exactly 1092 bytes. */
export function decodeValidatorInfo(value: Uint8Array): ValidatorInfoTuple {
  if (value.length !== VALIDATOR_INFO_BYTE_LEN)
    throw new RetiDecodeError(
      `Validator box is ${value.length} bytes, expected ${VALIDATOR_INFO_BYTE_LEN}`
    );
  return VALIDATOR_INFO_TYPE.decode(value) as ValidatorInfoTuple;
}

const big = (value: algosdk.ABIValue): bigint => {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(value);
  throw new RetiDecodeError('Expected an integer');
};
const str = (value: algosdk.ABIValue): string => {
  if (typeof value === 'string') return value;
  throw new RetiDecodeError('Expected an address');
};
const list = (value: algosdk.ABIValue): algosdk.ABIValue[] => {
  if (Array.isArray(value)) return value as algosdk.ABIValue[];
  throw new RetiDecodeError('Expected a tuple');
};

/**
 * The validator box `id` decoded into its parts. Throws when the config's id
 * isn't the box's. Pools stop at the first empty slot, as the contract's
 * getPools does, so a pool count that disagrees with the array can't add one.
 */
export function validatorInfoToParts(
  id: bigint,
  info: ValidatorInfoTuple
): Validator {
  const [configTuple, stateTuple, poolsTuple] = info;
  const c = list(configTuple);
  const config: ValidatorConfig = Object.freeze({
    id: big(c[0]),
    owner: str(c[1]),
    manager: str(c[2]),
    nfdForInfo: big(c[3]),
    entryGatingType: big(c[4]),
    entryGatingAddress: str(c[5]),
    entryGatingAssets: Object.freeze(list(c[6]).map(big)),
    gatingAssetMinBalance: big(c[7]),
    rewardTokenId: big(c[8]),
    rewardPerPayout: big(c[9]),
    epochRoundLength: big(c[10]),
    percentToValidator: big(c[11]),
    validatorCommissionAddress: str(c[12]),
    minEntryStake: big(c[13]),
    maxAlgoPerPool: big(c[14]),
    poolsPerNode: big(c[15]),
    sunsettingOn: big(c[16]),
    sunsettingTo: big(c[17]),
  });
  if (config.id !== id)
    throw new RetiDecodeError(
      `Validator box ${id} holds config for validator ${config.id}`
    );
  const s = list(stateTuple);
  const state: ValidatorState = Object.freeze({
    numPools: big(s[0]),
    totalStakers: big(s[1]),
    totalAlgoStaked: big(s[2]),
    rewardTokenHeldBack: big(s[3]),
  });
  const pools: PoolInfo[] = [];
  const slots = list(poolsTuple);
  for (let i = 0; i < slots.length; i++) {
    const [appId, stakers, staked] = list(slots[i]);
    const poolAppId = big(appId);
    if (poolAppId === 0n) break;
    pools.push(
      Object.freeze({
        poolId: BigInt(i + 1),
        poolAppId,
        totalStakers: big(stakers),
        totalAlgoStaked: big(staked),
      })
    );
  }
  return Object.freeze({ id, config, state, pools: Object.freeze(pools) });
}

/**
 * The pool keys in a staker's `sps` box, skipping empty slots. Throws unless
 * the value is the 144-byte set.
 */
export function decodeStakerPoolSet(value: Uint8Array): PoolKey[] {
  if (value.length !== STAKER_POOL_SET_BYTE_LEN)
    throw new RetiDecodeError(
      `Staker pool set is ${value.length} bytes, expected ${STAKER_POOL_SET_BYTE_LEN}`
    );
  const keys: PoolKey[] = [];
  for (let i = 0; i < MAX_POOLS_PER_STAKER; i++) {
    const at = i * POOL_KEY_BYTE_LEN;
    const validatorId = algosdk.bytesToBigInt(value.slice(at, at + 8));
    if (validatorId === 0n) continue;
    keys.push(
      Object.freeze({
        validatorId,
        poolId: algosdk.bytesToBigInt(value.slice(at + 8, at + 16)),
        poolAppId: algosdk.bytesToBigInt(value.slice(at + 16, at + 24)),
      })
    );
  }
  return keys;
}

/** A global state entry as algod returns it, decoded or as raw JSON. */
export interface GlobalStateEntry {
  key: Uint8Array | string;
  value: { type: number; bytes?: Uint8Array | string; uint?: number | bigint };
}

const TEAL_BYTES = 1;
const TEAL_UINT = 2;

function asBytes(value: Uint8Array | string | undefined): Uint8Array {
  if (value === undefined) return new Uint8Array();
  if (typeof value === 'string') return algosdk.base64ToBytes(value);
  return value;
}

/** The text of a global state key. */
export function globalStateKey(entry: GlobalStateEntry): string {
  return new TextDecoder().decode(asBytes(entry.key));
}

/** A uint value of a global state entry, or undefined when it holds bytes. */
export function globalStateUint(entry: GlobalStateEntry): bigint | undefined {
  if (entry.value.type !== TEAL_UINT) return undefined;
  const value = entry.value.uint ?? 0;
  return typeof value === 'bigint' ? value : BigInt(value);
}

/** A bytes value of a global state entry, or undefined when it holds a uint. */
export function globalStateBytes(
  entry: GlobalStateEntry
): Uint8Array | undefined {
  if (entry.value.type !== TEAL_BYTES) return undefined;
  return asBytes(entry.value.bytes);
}

/** A staking pool's global state. Missing keys stay undefined. */
export function decodePoolGlobalState(
  entries: readonly GlobalStateEntry[] = []
): PoolGlobalState {
  const state: PoolGlobalState = {};
  for (const entry of entries) {
    const key = globalStateKey(entry);
    switch (key) {
      case POOL_STATE_KEYS.ewma: {
        // uint128, stored as 16 bytes.
        const bytes = globalStateBytes(entry);
        if (bytes && bytes.length === 16)
          state.ewma = algosdk.bytesToBigInt(bytes);
        break;
      }
      case POOL_STATE_KEYS.creatorApp:
      case POOL_STATE_KEYS.validatorId:
      case POOL_STATE_KEYS.poolId:
      case POOL_STATE_KEYS.numStakers:
      case POOL_STATE_KEYS.staked:
      case POOL_STATE_KEYS.minEntryStake:
      case POOL_STATE_KEYS.lastPayout:
      case POOL_STATE_KEYS.roundsPerDay: {
        const value = globalStateUint(entry);
        if (value !== undefined) state[key] = value;
        break;
      }
    }
  }
  return Object.freeze(state);
}

export interface StakeAddedEvent {
  kind: 'stakeAdded';
  validatorId: bigint;
  poolId: bigint;
  poolAppId: bigint;
  staker: string;
  amountStaked: bigint;
}

export interface StakeRemovedEvent {
  kind: 'stakeRemoved';
  validatorId: bigint;
  poolId: bigint;
  poolAppId: bigint;
  staker: string;
  amountUnstaked: bigint;
  rewardTokensReceived: bigint;
  rewardTokenAssetId: bigint;
}

/** A Réti stake event from a log entry, or null for any other log. */
export function decodeStakeEvent(
  log: Uint8Array
): StakeAddedEvent | StakeRemovedEvent | null {
  if (log.length < 4) return null;
  const selector = bytesToHex(log.slice(0, 4));
  try {
    if (selector === STAKE_ADDED_SELECTOR_HEX) {
      const v = list(STAKE_ADDED_EVENT_TYPE.decode(log.slice(4)));
      return {
        kind: 'stakeAdded',
        validatorId: big(v[0]),
        poolId: big(v[1]),
        poolAppId: big(v[2]),
        staker: str(v[3]),
        amountStaked: big(v[4]),
      };
    }
    if (selector === STAKE_REMOVED_SELECTOR_HEX) {
      const v = list(STAKE_REMOVED_EVENT_TYPE.decode(log.slice(4)));
      return {
        kind: 'stakeRemoved',
        validatorId: big(v[0]),
        poolId: big(v[1]),
        poolAppId: big(v[2]),
        staker: str(v[3]),
        amountUnstaked: big(v[4]),
        rewardTokensReceived: big(v[5]),
        rewardTokenAssetId: big(v[6]),
      };
    }
  } catch {
    return null;
  }
  return null;
}

/** getProtocolConstraints' return, in micro-ALGO where it is an amount. */
export interface Constraints {
  epochPayoutRoundsMin: bigint;
  epochPayoutRoundsMax: bigint;
  minPctToValidatorWFourDecimals: bigint;
  maxPctToValidatorWFourDecimals: bigint;
  minEntryStake: bigint;
  maxAlgoPerPool: bigint;
  maxAlgoPerValidator: bigint;
  amtConsideredSaturated: bigint;
  maxNodes: bigint;
  maxPoolsPerNode: bigint;
  maxStakersPerPool: bigint;
}

/** getMbrAmounts' return. addStakerMbr is the one-time staker storage fee. */
export interface MbrAmounts {
  addValidatorMbr: bigint;
  addPoolMbr: bigint;
  poolInitMbr: bigint;
  addStakerMbr: bigint;
}

export function decodeConstraints(value: algosdk.ABIValue): Constraints {
  const v = list(value).map(big);
  if (v.length !== 11) throw new RetiDecodeError('Expected 11 constraints');
  return Object.freeze({
    epochPayoutRoundsMin: v[0],
    epochPayoutRoundsMax: v[1],
    minPctToValidatorWFourDecimals: v[2],
    maxPctToValidatorWFourDecimals: v[3],
    minEntryStake: v[4],
    maxAlgoPerPool: v[5],
    maxAlgoPerValidator: v[6],
    amtConsideredSaturated: v[7],
    maxNodes: v[8],
    maxPoolsPerNode: v[9],
    maxStakersPerPool: v[10],
  });
}

export function decodeMbrAmounts(value: algosdk.ABIValue): MbrAmounts {
  const v = list(value).map(big);
  if (v.length !== 4) throw new RetiDecodeError('Expected 4 MBR amounts');
  return Object.freeze({
    addValidatorMbr: v[0],
    addPoolMbr: v[1],
    poolInitMbr: v[2],
    addStakerMbr: v[3],
  });
}

/** getStakerInfo's return: one staker's entry in a pool. */
export interface StakerInfo {
  account: string;
  balance: bigint;
  /** Algo rewards credited in this pool since the staker entered it. */
  totalRewarded: bigint;
  rewardTokenBalance: bigint;
  /** The round the latest stake counts from (its round plus 320). */
  entryRound: bigint;
}

export function decodeStakerInfo(value: algosdk.ABIValue): StakerInfo {
  const v = list(value);
  if (v.length !== 5) throw new RetiDecodeError('Expected a staker entry');
  return Object.freeze({
    account: str(v[0]),
    balance: big(v[1]),
    totalRewarded: big(v[2]),
    rewardTokenBalance: big(v[3]),
    entryRound: big(v[4]),
  });
}
