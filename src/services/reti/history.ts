/**
 * A staker's Réti deposits and withdrawals from the indexer, and the rewards
 * figure built on them.
 *
 * Deposits are root addStake calls to the registry whose stake-added event
 * names this staker; the amount is net of the first-stake storage fee.
 * Withdrawals are the registry's stake-removed events, logged by an inner call
 * inside each pool's removeStake, again for this staker (a validator removing
 * the staker counts too). Rewards per validator are what the pools hold for
 * the staker less what went in net of what came out. When that figure can't
 * be trusted, the pools' own count of rewards credited is shown instead.
 */
import algosdk from 'algosdk';
import { decodeStakeEvent } from './decode';
import { timed } from './errors';
import { NO_METER, type ReadMeter } from './meter';
import type { RetiSource } from './source';

export interface DepositLedger {
  staker: string;
  /** The indexer's round when the first page of this read was taken. */
  currentRound: bigint;
  /** Σ amountStaked by validator id (decimal string). */
  deposits: ReadonlyMap<string, bigint>;
  /** Σ amountUnstaked by validator id (decimal string). */
  withdrawals: ReadonlyMap<string, bigint>;
  /** Every pool seen in a deposit, by app id, with its validator id. */
  poolValidators: ReadonlyMap<string, bigint>;
  /** Round each query has been read through, by app id. */
  readThrough: ReadonlyMap<string, bigint>;
  /** Events already counted, so a reread never counts one twice. */
  counted: ReadonlySet<string>;
}

export const HISTORY_PAGE_LIMIT = 1000;

type Txn = algosdk.indexerModels.Transaction;

async function readAll(
  source: RetiSource,
  staker: string,
  appId: bigint,
  minRound: bigint | undefined,
  pageLimit: number,
  meter: ReadMeter
): Promise<{ transactions: Txn[]; currentRound: bigint }> {
  const transactions: Txn[] = [];
  let currentRound: bigint | undefined;
  let next: string | undefined;
  for (;;) {
    let query = source.indexer
      .searchForTransactions()
      .address(staker)
      .applicationID(appId)
      .limit(pageLimit);
    if (minRound !== undefined) query = query.minRound(minRound);
    if (next) query = query.nextToken(next);
    meter.count('indexer.transactions');
    const page = await timed(query.do());
    if (currentRound === undefined) currentRound = BigInt(page.currentRound);
    transactions.push(...page.transactions);
    if (page.transactions.length < pageLimit || !page.nextToken) break;
    next = page.nextToken;
  }
  return { transactions, currentRound: currentRound ?? 0n };
}

const appIdOf = (txn: Txn): bigint | undefined =>
  txn.txType === 'appl' ? txn.applicationTransaction?.applicationId : undefined;

function addTo(map: Map<string, bigint>, key: bigint, amount: bigint): void {
  const k = key.toString();
  map.set(k, (map.get(k) ?? 0n) + amount);
}

/** Stake-removed events from registry calls anywhere inside `txn`. */
function* innerRegistryLogs(
  txn: Txn,
  registryAppId: bigint,
  path: string
): Generator<[string, Uint8Array]> {
  const inners = txn.innerTxns ?? [];
  for (let i = 0; i < inners.length; i++) {
    const inner = inners[i];
    const here = `${path}.${i}`;
    if (appIdOf(inner) === registryAppId)
      for (let j = 0; j < (inner.logs ?? []).length; j++)
        yield [`${here}:${j}`, inner.logs![j]];
    yield* innerRegistryLogs(inner, registryAppId, here);
  }
}

/**
 * The staker's deposits and withdrawals. With `previous`, reads only from
 * where it stopped and adds to it.
 */
export async function loadDepositLedger(
  source: RetiSource,
  staker: string,
  options: {
    previous?: DepositLedger;
    pageLimit?: number;
    meter?: ReadMeter;
  } = {}
): Promise<DepositLedger> {
  const pageLimit = options.pageLimit ?? HISTORY_PAGE_LIMIT;
  const meter = options.meter ?? NO_METER;
  const previous =
    options.previous && options.previous.staker === staker
      ? options.previous
      : undefined;
  const registry = source.registryAppId;
  const deposits = new Map(previous?.deposits ?? []);
  const withdrawals = new Map(previous?.withdrawals ?? []);
  const poolValidators = new Map(previous?.poolValidators ?? []);
  const readThrough = new Map(previous?.readThrough ?? []);
  const counted = new Set(previous?.counted ?? []);

  const registryRead = await readAll(
    source,
    staker,
    registry,
    readThrough.get(registry.toString()),
    pageLimit,
    meter
  );
  for (const txn of registryRead.transactions) {
    if (appIdOf(txn) !== registry) continue;
    (txn.logs ?? []).forEach((log, i) => {
      const event = decodeStakeEvent(log);
      if (event?.kind !== 'stakeAdded' || event.staker !== staker) return;
      const id = `${txn.id ?? ''}:${i}`;
      if (counted.has(id)) return;
      counted.add(id);
      addTo(deposits, event.validatorId, event.amountStaked);
      poolValidators.set(event.poolAppId.toString(), event.validatorId);
    });
  }
  readThrough.set(registry.toString(), registryRead.currentRound);

  const poolIds = [...poolValidators.keys()];
  const poolReads = await Promise.all(
    poolIds.map((poolAppId) =>
      readAll(
        source,
        staker,
        BigInt(poolAppId),
        readThrough.get(poolAppId),
        pageLimit,
        meter
      )
    )
  );
  poolReads.forEach((read, p) => {
    for (const txn of read.transactions) {
      for (const [path, log] of innerRegistryLogs(txn, registry, '')) {
        const event = decodeStakeEvent(log);
        if (event?.kind !== 'stakeRemoved' || event.staker !== staker) continue;
        const id = `${txn.id ?? ''}${path}`;
        if (counted.has(id)) continue;
        counted.add(id);
        addTo(withdrawals, event.validatorId, event.amountUnstaked);
      }
    }
    readThrough.set(poolIds[p], read.currentRound);
  });

  return Object.freeze({
    staker,
    currentRound: registryRead.currentRound,
    deposits,
    withdrawals,
    poolValidators,
    readThrough,
    counted,
  });
}

export type RewardsFigure =
  | { kind: 'history'; amount: bigint }
  /** The pools' own count of rewards credited ("reported by pool"). */
  | { kind: 'reportedByPool'; amount: bigint }
  /** The indexer hasn't caught up with the latest stake yet. */
  | { kind: 'updating' }
  | { kind: 'unavailable' };

/**
 * A validator's rewards for the staker: Σ pool balance − (deposits −
 * withdrawals). Falls back to the pools' totalRewarded when history failed,
 * the indexer lags `requiredRound`, no deposit was found or the figure is
 * negative.
 */
export function validatorRewards(input: {
  validatorId: bigint;
  /** The staker's balance in each of this validator's pools. */
  balances: readonly bigint[];
  /** totalRewarded in each pool, or null when any couldn't be read. */
  totalRewarded: readonly bigint[] | null;
  ledger: DepositLedger | null;
  requiredRound?: bigint;
}): RewardsFigure {
  const { ledger, requiredRound } = input;
  const lagging =
    ledger !== null &&
    requiredRound !== undefined &&
    ledger.currentRound < requiredRound;
  if (ledger && !lagging) {
    const key = input.validatorId.toString();
    const deposited = ledger.deposits.get(key);
    if (deposited !== undefined && deposited > 0n) {
      const withdrawn = ledger.withdrawals.get(key) ?? 0n;
      const balance = input.balances.reduce((sum, b) => sum + b, 0n);
      const rewards = balance - (deposited - withdrawn);
      if (rewards >= 0n) return { kind: 'history', amount: rewards };
    }
  }
  if (input.totalRewarded)
    return {
      kind: 'reportedByPool',
      amount: input.totalRewarded.reduce((sum, r) => sum + r, 0n),
    };
  return lagging ? { kind: 'updating' } : { kind: 'unavailable' };
}
