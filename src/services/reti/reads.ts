/**
 * Réti reads: the validator list, one validator, a staker's pools and stakes,
 * NFD names and what gating needs. Nothing here signs or sends.
 *
 * Portions adapted from Réti (https://github.com/algorandfoundation/reti),
 * Copyright (c) 2024 Algorand Foundation, MIT License. See LICENSE.reti.txt.
 */
import algosdk from 'algosdk';
import { sha256 } from '@noble/hashes/sha256';
import {
  METHODS,
  STAKER_POOL_SET_PREFIX,
  STAKING_BLOCK_DELAY,
  VALIDATOR_BOX_PREFIX,
  bytesToHex,
  concatBytes,
} from './abi';
import {
  decodeConstraints,
  decodeMbrAmounts,
  decodePoolGlobalState,
  decodeStakerInfo,
  decodeStakerPoolSet,
  decodeValidatorBoxName,
  decodeValidatorInfo,
  globalStateBytes,
  globalStateKey,
  validatorBoxName,
  validatorInfoToParts,
  type Constraints,
  type GlobalStateEntry,
  type MbrAmounts,
  type PoolGlobalState,
  type PoolKey,
  type StakerInfo,
  type Validator,
} from './decode';
import { RetiError, isNotFound, timed } from './errors';
import { loadDepositLedger, type DepositLedger } from './history';
import { NO_METER, type ReadMeter } from './meter';
import type { GatingRequirement } from './rules';
import { simulateReadOnly } from './simulateRead';
import type { RetiSource } from './source';

/** A pool app as the registry account's created apps describe it. */
export interface PoolEntry {
  /** The app's creator: the registry's application account for a real pool. */
  creator: string;
  state: PoolGlobalState;
}

export interface ValidatorList {
  /** The round every box page was read at. */
  round: bigint;
  /** Sorted by id; frozen. */
  validators: readonly Validator[];
  /** Validator boxes that failed to decode and were left out. */
  skipped: number;
  /** Every pool the registry created, by app id (decimal string). */
  pools: ReadonlyMap<string, PoolEntry>;
  /** True when the node returned fewer created apps than the account has. */
  poolsTruncated: boolean;
  constraints: Constraints;
  mbr: MbrAmounts;
  /** Changes whenever any validator box changes. */
  fingerprint: string;
  /** Changes whenever any pool's global state changes. */
  poolsFingerprint: string;
}

const BOX_PAGE_LIMIT = 1000;

/** The pools in a registry account's created apps, by app id. */
export function poolStatesFromAccount(
  account: algosdk.modelsv2.Account
): Map<string, PoolEntry> {
  const pools = new Map<string, PoolEntry>();
  for (const app of account.createdApps ?? []) {
    if (!app.params) continue;
    pools.set(
      app.id.toString(),
      Object.freeze({
        creator: app.params.creator.toString(),
        state: decodePoolGlobalState(
          (app.params.globalState ?? []) as GlobalStateEntry[]
        ),
      })
    );
  }
  return pools;
}

function fingerprintOf(parts: Uint8Array[]): string {
  return bytesToHex(sha256(concatBytes(...parts)));
}

function poolsFingerprintOf(pools: ReadonlyMap<string, PoolEntry>): string {
  const text = [...pools.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(
      ([id, entry]) =>
        `${id}:${entry.creator}:${Object.entries(entry.state)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(',')}`
    )
    .join(';');
  return fingerprintOf([new TextEncoder().encode(text)]);
}

interface BoxPage {
  boxes: algosdk.modelsv2.BoxDescriptor[];
  round: bigint;
}

/**
 * Every `v` box with its value, paged with each page pinned to the first
 * page's round. A page from another round starts the read again, once.
 */
async function readValidatorBoxes(
  source: RetiSource,
  meter: ReadMeter
): Promise<BoxPage> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const boxes: algosdk.modelsv2.BoxDescriptor[] = [];
    let round: bigint | undefined;
    let next: string | undefined;
    let consistent = true;
    do {
      let request = source.algod
        .getApplicationBoxes(source.registryAppId)
        .prefix(VALIDATOR_BOX_PREFIX)
        .include('values')
        .limit(BOX_PAGE_LIMIT);
      if (round !== undefined) request = request.round(round).next(next);
      meter.count('algod.boxes');
      const page = await timed(request.do());
      const pageRound =
        page.round === undefined ? undefined : BigInt(page.round);
      if (round === undefined) {
        if (pageRound === undefined)
          throw new RetiError('readFailed', 'The node gave no round.');
        round = pageRound;
      } else if (pageRound !== round) {
        consistent = false;
        break;
      }
      boxes.push(...page.boxes);
      next = page.nextToken || undefined;
    } while (next);
    if (consistent && round !== undefined) return { boxes, round };
  }
  throw new RetiError(
    'readFailed',
    'The validator list changed while it was read. Try again.'
  );
}

/**
 * The whole validator list: the boxes, the pools from the registry account
 * and the protocol's constraints and storage fees. A box that fails to decode
 * is left out and counted.
 */
export async function loadValidatorList(
  source: RetiSource,
  meter: ReadMeter = NO_METER
): Promise<ValidatorList> {
  const boxesRead = readValidatorBoxes(source, meter);
  meter.count('algod.account');
  const accountRead = timed(
    source.algod.accountInformation(source.registryAddress).do()
  );
  const constantsRead = simulateReadOnly(
    source,
    [
      { appId: source.registryAppId, method: METHODS.getProtocolConstraints },
      { appId: source.registryAppId, method: METHODS.getMbrAmounts },
    ],
    meter
  );
  const [{ boxes, round }, account, [constraints, mbr]] = await Promise.all([
    boxesRead,
    accountRead,
    constantsRead,
  ]);
  if (!constraints.ok || !mbr.ok)
    throw new RetiError(
      'readFailed',
      "Couldn't read the registry's limits. Try again."
    );

  let skipped = 0;
  const validators: Validator[] = [];
  const raw: { id: bigint; bytes: Uint8Array }[] = [];
  for (const box of boxes) {
    const id = decodeValidatorBoxName(box.name);
    if (id === null) continue;
    try {
      if (!box.value) throw new Error('no value');
      validators.push(validatorInfoToParts(id, decodeValidatorInfo(box.value)));
      raw.push({ id, bytes: concatBytes(box.name, box.value) });
    } catch {
      skipped += 1;
    }
  }
  validators.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  raw.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const pools = poolStatesFromAccount(account);
  meter.mark('list');
  return {
    round,
    validators: Object.freeze(validators),
    skipped,
    pools,
    poolsTruncated: Number(account.totalCreatedApps) > pools.size,
    constraints: decodeConstraints(constraints.value),
    mbr: decodeMbrAmounts(mbr.value),
    fingerprint: fingerprintOf(raw.map((r) => r.bytes)),
    poolsFingerprint: poolsFingerprintOf(pools),
  };
}

/** One validator, read from its box; null when it doesn't exist. */
export async function loadValidator(
  source: RetiSource,
  id: bigint,
  meter: ReadMeter = NO_METER
): Promise<Validator | null> {
  meter.count('algod.box');
  try {
    const box = await timed(
      source.algod
        .getApplicationBoxByName(source.registryAppId, validatorBoxName(id))
        .do()
    );
    return validatorInfoToParts(id, decodeValidatorInfo(box.value));
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * The staker's pool keys from their `sps` box. No box means no stakes, and
 * the one-time storage fee is due on a first stake.
 */
export async function loadStakerPoolKeys(
  source: RetiSource,
  address: string,
  meter: ReadMeter = NO_METER
): Promise<{ keys: PoolKey[]; boxExists: boolean }> {
  const name = concatBytes(
    STAKER_POOL_SET_PREFIX,
    algosdk.decodeAddress(address).publicKey
  );
  meter.count('algod.box');
  try {
    const box = await timed(
      source.algod.getApplicationBoxByName(source.registryAppId, name).do()
    );
    return { keys: decodeStakerPoolSet(box.value), boxExists: true };
  } catch (error) {
    if (isNotFound(error)) return { keys: [], boxExists: false };
    throw error;
  }
}

export type StakerInfoResult =
  { ok: true; info: StakerInfo } | { ok: false; error: string };

/** The staker's entry in each pool, in one simulate. */
export async function loadStakerInfos(
  source: RetiSource,
  address: string,
  keys: readonly PoolKey[],
  meter: ReadMeter = NO_METER
): Promise<StakerInfoResult[]> {
  const results = await simulateReadOnly(
    source,
    keys.map((key) => ({
      appId: key.poolAppId,
      method: METHODS.getStakerInfo,
      args: [address],
    })),
    meter
  );
  return results.map((result): StakerInfoResult => {
    if (!result.ok) return { ok: false, error: result.error };
    try {
      return { ok: true, info: decodeStakerInfo(result.value) };
    } catch {
      return { ok: false, error: 'Unreadable staker entry' };
    }
  });
}

/** One app's creator and pool state; null when the app doesn't exist. */
export async function loadPoolEntry(
  source: RetiSource,
  appId: bigint,
  meter: ReadMeter = NO_METER
): Promise<PoolEntry | null> {
  meter.count('algod.app');
  try {
    const app = await timed(source.algod.getApplicationByID(appId).do());
    if (!app.params) return null;
    return {
      creator: app.params.creator.toString(),
      state: decodePoolGlobalState(
        (app.params.globalState ?? []) as GlobalStateEntry[]
      ),
    };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function appGlobalState(
  source: RetiSource,
  appId: bigint,
  meter: ReadMeter
): Promise<GlobalStateEntry[] | null> {
  meter.count('algod.app');
  try {
    const app = await timed(source.algod.getApplicationByID(appId).do());
    return (app.params?.globalState ?? []) as GlobalStateEntry[];
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

const NFD_NAME = /^[a-z0-9]+(\.[a-z0-9]+)*\.algo$/;
const MAX_NFD_NAME_LENGTH = 80;

/** A well-formed NFD name, else null. */
export function cleanNfdName(name: string): string | null {
  return name.length <= MAX_NFD_NAME_LENGTH && NFD_NAME.test(name)
    ? name
    : null;
}

/** The NFD's name from its `i.name`, shown only when well formed. */
export async function loadNfdName(
  source: RetiSource,
  nfdAppId: bigint,
  meter: ReadMeter = NO_METER
): Promise<string | null> {
  const state = await appGlobalState(source, nfdAppId, meter);
  const entry = state?.find((e) => globalStateKey(e) === 'i.name');
  const bytes = entry ? globalStateBytes(entry) : undefined;
  if (!bytes) return null;
  let name: string;
  try {
    name = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return cleanNfdName(name);
}

export interface StakerOverview {
  keys: readonly PoolKey[];
  boxExists: boolean;
  infos: readonly StakerInfoResult[];
  ledger: DepositLedger | null;
  ledgerError: boolean;
  /** Pool entries read for keys the known pools didn't have. */
  pools: ReadonlyMap<string, PoolEntry>;
  /** The round the indexer must have reached to hold the latest stake. */
  requiredRound?: bigint;
}

/**
 * A staker's pools, their entry in each and their deposit history. The
 * history failing leaves the rest standing.
 */
export async function loadStakerOverview(
  source: RetiSource,
  address: string,
  options: {
    pools?: ReadonlyMap<string, PoolEntry>;
    previousLedger?: DepositLedger | null;
  } = {},
  meter: ReadMeter = NO_METER
): Promise<StakerOverview> {
  const ledgerRead = loadDepositLedger(source, address, {
    previous: options.previousLedger ?? undefined,
    meter,
  }).then(
    (ledger) => ({ ledger, failed: false }),
    () => ({ ledger: null, failed: true })
  );
  const { keys, boxExists } = await loadStakerPoolKeys(source, address, meter);
  const known = options.pools ?? new Map<string, PoolEntry>();
  const missing = keys.filter((key) => !known.has(key.poolAppId.toString()));
  const [infos, extra, history] = await Promise.all([
    loadStakerInfos(source, address, keys, meter),
    Promise.all(
      missing.map((key) =>
        loadPoolEntry(source, key.poolAppId, meter).catch(() => null)
      )
    ),
    ledgerRead,
  ]);
  const pools = new Map<string, PoolEntry>();
  missing.forEach((key, i) => {
    const entry = extra[i];
    if (entry) pools.set(key.poolAppId.toString(), entry);
  });
  let requiredRound: bigint | undefined;
  for (const result of infos) {
    if (!result.ok || result.info.entryRound <= STAKING_BLOCK_DELAY) continue;
    const staked = result.info.entryRound - STAKING_BLOCK_DELAY;
    if (requiredRound === undefined || staked > requiredRound)
      requiredRound = staked;
  }
  return {
    keys,
    boxExists,
    infos,
    ledger: history.ledger,
    ledgerError: history.failed,
    pools,
    requiredRound,
  };
}

export interface HeldAsset {
  assetId: bigint;
  amount: bigint;
}

/** The assets an account holds, with their balances. */
export async function loadHeldAssets(
  source: RetiSource,
  address: string,
  meter: ReadMeter = NO_METER
): Promise<HeldAsset[]> {
  meter.count('algod.account');
  const account = await timed(source.algod.accountInformation(address).do());
  return (account.assets ?? []).map((holding) => ({
    assetId: holding.assetId,
    amount: holding.amount,
  }));
}

export interface AccountFunds {
  /** The balance above the account's minimum balance. */
  spendable: bigint;
  held: HeldAsset[];
}

/** What an account can spend and the assets it holds, in one read. */
export async function loadAccountFunds(
  source: RetiSource,
  address: string,
  meter: ReadMeter = NO_METER
): Promise<AccountFunds> {
  meter.count('algod.account');
  const account = await timed(source.algod.accountInformation(address).do());
  const spendable = account.amount - account.minBalance;
  return {
    spendable: spendable > 0n ? spendable : 0n,
    held: (account.assets ?? []).map((holding) => ({
      assetId: holding.assetId,
      amount: holding.amount,
    })),
  };
}

/** The ids of the assets an account created. */
export async function loadCreatedAssetIds(
  source: RetiSource,
  address: string,
  meter: ReadMeter = NO_METER
): Promise<bigint[]> {
  meter.count('algod.account');
  const account = await timed(source.algod.accountInformation(address).do());
  return (account.createdAssets ?? []).map((asset) => asset.index);
}

/**
 * The addresses linked to an NFD (`v.caAlgo.0.as`, packed public keys), or
 * null when its global state doesn't hold them.
 */
export async function loadNfdLinkedAddresses(
  source: RetiSource,
  nfdAppId: bigint,
  meter: ReadMeter = NO_METER
): Promise<string[] | null> {
  const state = await appGlobalState(source, nfdAppId, meter);
  const entry = state?.find((e) => globalStateKey(e) === 'v.caAlgo.0.as');
  const bytes = entry ? globalStateBytes(entry) : undefined;
  if (!bytes) return null;
  const addresses: string[] = [];
  for (let at = 0; at + 32 <= bytes.length; at += 32) {
    const key = bytes.slice(at, at + 32);
    if (key.every((b) => b === 0)) continue;
    addresses.push(algosdk.encodeAddress(key));
  }
  return addresses;
}

/** Linked addresses read for one NFD gate, at most. */
const MAX_NFD_ADDRESSES = 8;

/**
 * The asset ids that can satisfy a gate: the creator's assets (type 1) or
 * those of the NFD's linked addresses (type 3). Null when they can't be read
 * from the chain; type 2 lists its own and needs no read.
 */
export async function loadGatingAssetIds(
  source: RetiSource,
  requirement: GatingRequirement,
  meter: ReadMeter = NO_METER
): Promise<bigint[] | null> {
  switch (requirement.type) {
    case 'assetsCreatedBy':
      return loadCreatedAssetIds(source, requirement.creator, meter);
    case 'nfdCreatorAddresses': {
      const addresses = await loadNfdLinkedAddresses(
        source,
        requirement.nfdAppId,
        meter
      );
      if (!addresses) return null;
      const lists = await Promise.all(
        addresses
          .slice(0, MAX_NFD_ADDRESSES)
          .map((address) => loadCreatedAssetIds(source, address, meter))
      );
      return lists.flat();
    }
    case 'assetIds':
      return [...requirement.assetIds];
    default:
      return null;
  }
}
