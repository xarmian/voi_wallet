/**
 * Réti pool staking: method signatures, box layouts and event selectors.
 *
 * Portions adapted from Réti (https://github.com/algorandfoundation/reti),
 * Copyright (c) 2024 Algorand Foundation, MIT License. See LICENSE.reti.txt.
 *
 * Signatures are fixed strings checked against the contracts' ARC-56 specs;
 * no generated client is used.
 */
import algosdk from 'algosdk';

/** The 18 fields of the registry's ValidatorConfig, in ARC-56 order. */
export const VALIDATOR_CONFIG_TUPLE =
  '(uint64,address,address,uint64,uint8,address,uint64[4],uint64,uint64,uint64,uint32,uint32,address,uint64,uint64,uint8,uint64,uint64)';

/**
 * The registry's ValidatorInfo struct: config, state, the 24 pools, the
 * token payout ratio and the node/pool assignments.
 */
export const VALIDATOR_INFO_TYPE = algosdk.ABIType.from(
  `(${VALIDATOR_CONFIG_TUPLE},(uint16,uint64,uint64,uint64),(uint64,uint16,uint64)[24],(uint64[24],uint64),((uint64[3])[8]))`
);
export const VALIDATOR_INFO_BYTE_LEN = 1092;

/** Box name prefixes in the registry. */
export const VALIDATOR_BOX_PREFIX = new Uint8Array([0x76]); // 'v'
export const STAKER_POOL_SET_PREFIX = new Uint8Array([0x73, 0x70, 0x73]); // 'sps'

/** A staker's pool set: six (validatorId, poolId, poolAppId) entries. */
export const MAX_POOLS_PER_STAKER = 6;
export const POOL_KEY_BYTE_LEN = 24;
export const STAKER_POOL_SET_BYTE_LEN =
  MAX_POOLS_PER_STAKER * POOL_KEY_BYTE_LEN;

export const MAX_POOLS = 24;
export const MAX_STAKERS_PER_POOL = 200n;
/** Algorand counts new online stake after this many rounds. */
export const STAKING_BLOCK_DELAY = 320n;

/** entryGatingType values. */
export const GATING_NONE = 0n;
export const GATING_ASSETS_CREATED_BY = 1n;
export const GATING_ASSET_ID = 2n;
export const GATING_CREATED_BY_NFD_ADDRESSES = 3n;
export const GATING_SEGMENT_OF_NFD = 4n;

export const SIGNATURES = {
  gas: 'gas()void',
  getMbrAmounts: 'getMbrAmounts()(uint64,uint64,uint64,uint64)',
  getProtocolConstraints:
    'getProtocolConstraints()(uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64)',
  addStake: 'addStake(pay,uint64,uint64)(uint64,uint64,uint64)',
  removeStake: 'removeStake(address,uint64)void',
  getStakerInfo: 'getStakerInfo(address)(address,uint64,uint64,uint64,uint64)',
  claimTokens: 'claimTokens()void',
} as const;

export const METHODS = {
  gas: algosdk.ABIMethod.fromSignature(SIGNATURES.gas),
  getMbrAmounts: algosdk.ABIMethod.fromSignature(SIGNATURES.getMbrAmounts),
  getProtocolConstraints: algosdk.ABIMethod.fromSignature(
    SIGNATURES.getProtocolConstraints
  ),
  addStake: algosdk.ABIMethod.fromSignature(SIGNATURES.addStake),
  removeStake: algosdk.ABIMethod.fromSignature(SIGNATURES.removeStake),
  getStakerInfo: algosdk.ABIMethod.fromSignature(SIGNATURES.getStakerInfo),
  claimTokens: algosdk.ABIMethod.fromSignature(SIGNATURES.claimTokens),
};

/** ARC-4 return value log prefix. */
export const ARC4_RETURN_TAG_HEX = '151f7c75';

/**
 * ARC-28 event selectors: the first four bytes of sha512/256 of
 * retiOP_stakeAdded(uint64,uint16,uint64,address,uint64) and
 * retiOP_stakeRemoved(uint64,uint16,uint64,address,uint64,uint64,uint64).
 */
export const STAKE_ADDED_SELECTOR_HEX = '962b4143';
export const STAKE_REMOVED_SELECTOR_HEX = '12f4bd4b';
export const STAKE_ADDED_EVENT_TYPE = algosdk.ABIType.from(
  '(uint64,uint16,uint64,address,uint64)'
);
export const STAKE_REMOVED_EVENT_TYPE = algosdk.ABIType.from(
  '(uint64,uint16,uint64,address,uint64,uint64,uint64)'
);

/** Staking pool global state keys. */
export const POOL_STATE_KEYS = {
  creatorApp: 'creatorApp',
  validatorId: 'validatorId',
  poolId: 'poolId',
  numStakers: 'numStakers',
  staked: 'staked',
  minEntryStake: 'minEntryStake',
  lastPayout: 'lastPayout',
  ewma: 'ewma',
  roundsPerDay: 'roundsPerDay',
} as const;

/** A validator's commission is out of 1,000,000 (four decimals of a percent). */
export const COMMISSION_DENOMINATOR = 1_000_000n;
/** Commission at or above 25% is warned about. */
export const HIGH_COMMISSION = 250_000n;

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function uint64Bytes(value: bigint): Uint8Array {
  return algosdk.bigIntToBytes(value, 8);
}
