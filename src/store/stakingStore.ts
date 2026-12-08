/**
 * Réti staking: the active network's validator list, NFD names and each
 * account's stakes. Held in memory only; nothing is persisted.
 *
 * Every commit checks that the request is still the latest of its kind, that
 * the active network is the one it read, that the session (a network switch
 * or reset) hasn't changed and that no wipe started since. Loads in flight are
 * shared unless forced; a success is kept for its TTL and a failure backs off
 * before the next try. A reload that finds the same data keeps the same
 * references.
 */
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { getActiveNetworkId } from '@/services/network/activeNetwork';
import type {
  Constraints,
  MbrAmounts,
  PoolKey,
  Validator,
} from '@/services/reti/decode';
import type { DepositLedger } from '@/services/reti/history';
import {
  loadNfdName,
  loadStakerOverview,
  loadValidator,
  loadValidatorList,
  type PoolEntry,
  type StakerInfoResult,
} from '@/services/reti/reads';
import { retiSourceFor } from '@/services/reti/source';
import { createReadMeter } from '@/services/reti/meter';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import type { NetworkId } from '@/types/network';

export const LIST_TTL_MS = 5 * 60 * 1000;
export const STAKES_TTL_MS = 60 * 1000;
export const ERROR_BACKOFF_MS = 30 * 1000;
/** NFD names read per session, at most. */
export const MAX_NFD_NAMES = 150;
const NFD_CONCURRENCY = 4;

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface StakesEntry {
  status: LoadStatus;
  keys: readonly PoolKey[];
  /** False when the staker has never staked (the storage fee is due). */
  boxExists: boolean;
  infos: readonly StakerInfoResult[];
  ledger: DepositLedger | null;
  ledgerError: boolean;
  requiredRound?: bigint;
  fetchedAt: number | null;
  error: string | null;
  errorAt: number | null;
}

/** A validator looked up by id outside the list: found, or not in it. */
export type ValidatorLookup =
  | { status: 'loading' }
  | { status: 'found'; validator: Validator }
  | { status: 'missing' }
  | { status: 'error' };

interface StakingState {
  networkId: NetworkId | null;
  listStatus: LoadStatus;
  validators: readonly Validator[];
  constraints: Constraints | null;
  mbr: MbrAmounts | null;
  poolStates: ReadonlyMap<string, PoolEntry>;
  listRound: bigint | null;
  listFingerprint: string | null;
  poolsFingerprint: string | null;
  listFetchedAt: number | null;
  listError: string | null;
  listErrorAt: number | null;
  skippedBoxes: number;
  /** NFD names by validator id. */
  nfdNames: Readonly<Record<string, string>>;
  lookups: Readonly<Record<string, ValidatorLookup>>;
  stakesByAddress: Readonly<Record<string, StakesEntry>>;

  loadValidators: (options?: { force?: boolean }) => Promise<void>;
  loadNfdNames: (
    entries: readonly { validatorId: bigint; nfdAppId: bigint }[]
  ) => Promise<void>;
  lookupValidator: (id: bigint) => Promise<void>;
  loadMyStakes: (
    address: string,
    options?: { force?: boolean }
  ) => Promise<void>;
}

const EMPTY_POOLS: ReadonlyMap<string, PoolEntry> = new Map();
const EMPTY_VALIDATORS: readonly Validator[] = Object.freeze([]);

const initialData = () => ({
  networkId: null,
  listStatus: 'idle' as LoadStatus,
  validators: EMPTY_VALIDATORS,
  constraints: null,
  mbr: null,
  poolStates: EMPTY_POOLS,
  listRound: null,
  listFingerprint: null,
  poolsFingerprint: null,
  listFetchedAt: null,
  listError: null,
  listErrorAt: null,
  skippedBoxes: 0,
  nfdNames: {},
  lookups: {},
  stakesByAddress: {},
});

/** Moves on every reset, so nothing begun before one commits after it. */
let session = 0;
let listSeq = 0;
let listInFlight: Promise<void> | null = null;
const stakesSeq = new Map<string, number>();
const stakesInFlight = new Map<string, Promise<void>>();
const nfdAttempted = new Set<string>();

function messageOf(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Couldn't load staking data.";
}

/** The current commit gate for a request begun now on `networkId`. */
function gate(networkId: NetworkId) {
  const epoch = wipeEpoch();
  const started = session;
  return () =>
    !wipedSince(epoch) &&
    session === started &&
    getActiveNetworkId() === networkId &&
    useStakingStore.getState().networkId === networkId;
}

/**
 * Claim the store for the active network, dropping another network's data in
 * the same turn. Returns the network id, or null without a Réti registry.
 */
function claimActiveNetwork(): NetworkId | null {
  const networkId = getActiveNetworkId();
  if (useStakingStore.getState().networkId !== networkId) {
    resetStakingSession();
    useStakingStore.setState({ networkId });
  }
  return retiSourceFor(networkId) ? networkId : null;
}

const sameBigints = (a: readonly bigint[], b: readonly bigint[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

function sameKeys(a: readonly PoolKey[], b: readonly PoolKey[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (k, i) =>
        k.validatorId === b[i].validatorId &&
        k.poolId === b[i].poolId &&
        k.poolAppId === b[i].poolAppId
    )
  );
}

function sameInfos(
  a: readonly StakerInfoResult[],
  b: readonly StakerInfoResult[]
): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i];
      if (!x.ok || !y.ok) return !x.ok && !y.ok && x.error === y.error;
      return (
        x.info.account === y.info.account &&
        sameBigints(
          [
            x.info.balance,
            x.info.totalRewarded,
            x.info.rewardTokenBalance,
            x.info.entryRound,
          ],
          [
            y.info.balance,
            y.info.totalRewarded,
            y.info.rewardTokenBalance,
            y.info.entryRound,
          ]
        )
      );
    })
  );
}

function sameLedger(a: DepositLedger | null, b: DepositLedger | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  const sameMap = (
    x: ReadonlyMap<string, bigint>,
    y: ReadonlyMap<string, bigint>
  ) => x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);
  return (
    a.currentRound === b.currentRound &&
    sameMap(a.deposits, b.deposits) &&
    sameMap(a.withdrawals, b.withdrawals)
  );
}

async function runListLoad(networkId: NetworkId): Promise<void> {
  const source = retiSourceFor(networkId);
  if (!source) return;
  const seq = ++listSeq;
  const canCommit = gate(networkId);
  const isLatest = () => canCommit() && seq === listSeq;
  useStakingStore.setState({ listStatus: 'loading' });
  const meter = createReadMeter();
  try {
    const list = await loadValidatorList(source, meter);
    if (!isLatest()) return;
    const state = useStakingStore.getState();
    const sameList = state.listFingerprint === list.fingerprint;
    const samePools = state.poolsFingerprint === list.poolsFingerprint;
    useStakingStore.setState({
      listStatus: 'ready',
      validators: sameList ? state.validators : list.validators,
      constraints:
        sameList &&
        state.constraints &&
        sameConstraints(state.constraints, list.constraints)
          ? state.constraints
          : list.constraints,
      mbr:
        state.mbr && state.mbr.addStakerMbr === list.mbr.addStakerMbr
          ? state.mbr
          : list.mbr,
      poolStates: samePools ? state.poolStates : list.pools,
      listRound: list.round,
      listFingerprint: list.fingerprint,
      poolsFingerprint: list.poolsFingerprint,
      listFetchedAt: Date.now(),
      listError: null,
      listErrorAt: null,
      skippedBoxes: list.skipped,
    });
    meter.report('list');
  } catch (error) {
    if (!isLatest()) return;
    console.warn('[staking] validator list failed:', messageOf(error));
    useStakingStore.setState({
      listStatus: 'error',
      listError: messageOf(error),
      listErrorAt: Date.now(),
    });
  }
}

function sameConstraints(a: Constraints, b: Constraints): boolean {
  return (Object.keys(a) as (keyof Constraints)[]).every((k) => a[k] === b[k]);
}

async function runStakesLoad(
  networkId: NetworkId,
  address: string
): Promise<void> {
  const source = retiSourceFor(networkId);
  if (!source) return;
  const seq = (stakesSeq.get(address) ?? 0) + 1;
  stakesSeq.set(address, seq);
  const canCommit = gate(networkId);
  const isLatest = () => canCommit() && stakesSeq.get(address) === seq;
  const before = useStakingStore.getState().stakesByAddress[address];
  const setEntry = (entry: StakesEntry) =>
    useStakingStore.setState((s) => ({
      stakesByAddress: { ...s.stakesByAddress, [address]: entry },
    }));
  setEntry({
    status: 'loading',
    keys: before?.keys ?? [],
    boxExists: before?.boxExists ?? false,
    infos: before?.infos ?? [],
    ledger: before?.ledger ?? null,
    ledgerError: before?.ledgerError ?? false,
    requiredRound: before?.requiredRound,
    fetchedAt: before?.fetchedAt ?? null,
    error: null,
    errorAt: null,
  });
  const meter = createReadMeter();
  try {
    const overview = await loadStakerOverview(
      source,
      address,
      {
        pools: useStakingStore.getState().poolStates,
        previousLedger: before?.ledger ?? null,
      },
      meter
    );
    if (!isLatest()) return;
    const current = useStakingStore.getState().stakesByAddress[address];
    const extraPools = overview.pools;
    if (extraPools.size > 0)
      useStakingStore.setState((s) => ({
        poolStates: new Map([...s.poolStates, ...extraPools]),
      }));
    const ledger = overview.ledger ?? current?.ledger ?? null;
    setEntry({
      status: 'ready',
      keys:
        current && sameKeys(current.keys, overview.keys)
          ? current.keys
          : overview.keys,
      boxExists: overview.boxExists,
      infos:
        current && sameInfos(current.infos, overview.infos)
          ? current.infos
          : overview.infos,
      ledger:
        current && sameLedger(current.ledger, ledger) ? current.ledger : ledger,
      ledgerError: overview.ledgerError,
      requiredRound: overview.requiredRound,
      fetchedAt: Date.now(),
      error: null,
      errorAt: null,
    });
    meter.report('stakes');
  } catch (error) {
    if (!isLatest()) return;
    console.warn('[staking] stakes failed:', messageOf(error));
    const current = useStakingStore.getState().stakesByAddress[address];
    setEntry({
      ...(current ?? {
        keys: [],
        boxExists: false,
        infos: [],
        ledger: null,
        ledgerError: false,
        fetchedAt: null,
      }),
      status: 'error',
      error: messageOf(error),
      errorAt: Date.now(),
    });
  }
}

export const useStakingStore = create<StakingState>()(
  subscribeWithSelector((set, get) => ({
    ...initialData(),

    loadValidators: async (options) => {
      const networkId = claimActiveNetwork();
      if (!networkId) return;
      if (!options?.force) {
        if (listInFlight) return listInFlight;
        const s = get();
        const now = Date.now();
        if (
          s.listFetchedAt !== null &&
          now - s.listFetchedAt < LIST_TTL_MS &&
          s.listStatus === 'ready'
        )
          return;
        if (s.listErrorAt !== null && now - s.listErrorAt < ERROR_BACKOFF_MS)
          return;
      }
      const request = runListLoad(networkId).finally(() => {
        if (listInFlight === request) listInFlight = null;
      });
      listInFlight = request;
      return request;
    },

    loadNfdNames: async (entries) => {
      const networkId = claimActiveNetwork();
      if (!networkId) return;
      const source = retiSourceFor(networkId);
      if (!source) return;
      const canCommit = gate(networkId);
      const todo = entries.filter((e) => {
        const key = e.validatorId.toString();
        if (e.nfdAppId === 0n || nfdAttempted.has(key)) return false;
        if (nfdAttempted.size >= MAX_NFD_NAMES) return false;
        nfdAttempted.add(key);
        return true;
      });
      let next = 0;
      const worker = async () => {
        while (next < todo.length) {
          const entry = todo[next++];
          try {
            const name = await loadNfdName(source, entry.nfdAppId);
            if (!name || !canCommit()) continue;
            set((s) => ({
              nfdNames: { ...s.nfdNames, [entry.validatorId.toString()]: name },
            }));
          } catch {
            // A name is display only; the row keeps "Validator #id".
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(NFD_CONCURRENCY, todo.length) }, worker)
      );
    },

    lookupValidator: async (id) => {
      const networkId = claimActiveNetwork();
      if (!networkId) return;
      const source = retiSourceFor(networkId);
      if (!source) return;
      const key = id.toString();
      const existing = get().lookups[key];
      if (existing && existing.status !== 'error') return;
      if (get().validators.some((v) => v.id === id)) return;
      const canCommit = gate(networkId);
      const put = (lookup: ValidatorLookup) =>
        set((s) => ({ lookups: { ...s.lookups, [key]: lookup } }));
      put({ status: 'loading' });
      try {
        const validator = await loadValidator(source, id);
        if (!canCommit()) return;
        put(validator ? { status: 'found', validator } : { status: 'missing' });
      } catch {
        if (canCommit()) put({ status: 'error' });
      }
    },

    loadMyStakes: async (address, options) => {
      const networkId = claimActiveNetwork();
      if (!networkId) return;
      if (!options?.force) {
        const inFlight = stakesInFlight.get(address);
        if (inFlight) return inFlight;
        const entry = get().stakesByAddress[address];
        const now = Date.now();
        if (
          entry?.status === 'ready' &&
          entry.fetchedAt !== null &&
          now - entry.fetchedAt < STAKES_TTL_MS
        )
          return;
        if (entry?.errorAt != null && now - entry.errorAt < ERROR_BACKOFF_MS)
          return;
      }
      const request = runStakesLoad(networkId, address).finally(() => {
        if (stakesInFlight.get(address) === request)
          stakesInFlight.delete(address);
      });
      stakesInFlight.set(address, request);
      return request;
    },
  }))
);

/**
 * Forget the staking session: the list, names, lookups and stakes, and any
 * load in flight (which can no longer commit). Used by a network switch and a
 * wipe.
 */
export function resetStakingSession(): void {
  session += 1;
  listInFlight = null;
  stakesInFlight.clear();
  stakesSeq.clear();
  nfdAttempted.clear();
  useStakingStore.setState(initialData());
}

registerWipeReset('staking', resetStakingSession);

export const useStakingValidators = () => useStakingStore((s) => s.validators);
export const useStakingListStatus = () => useStakingStore((s) => s.listStatus);
export const useStakingListError = () => useStakingStore((s) => s.listError);
export const useStakingListFetchedAt = () =>
  useStakingStore((s) => s.listFetchedAt);
export const useStakingConstraints = () =>
  useStakingStore((s) => s.constraints);
export const useStakingMbr = () => useStakingStore((s) => s.mbr);
export const useStakingPoolStates = () => useStakingStore((s) => s.poolStates);
export const useStakingListRound = () => useStakingStore((s) => s.listRound);
export const useStakingNfdNames = () => useStakingStore((s) => s.nfdNames);
export const useStakingLookups = () => useStakingStore((s) => s.lookups);
export const useStakesFor = (address: string | null | undefined) =>
  useStakingStore((s) => (address ? s.stakesByAddress[address] : undefined));
