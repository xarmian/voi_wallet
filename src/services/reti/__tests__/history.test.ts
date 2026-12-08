/**
 * Deposits and withdrawals from the indexer, and the rewards figure built on
 * them. The fixtures are one public mainnet staker's history: root addStake
 * calls to the registry (log 962b4143), and each pool's removeStake with the
 * registry's inner stakeRemoved (log 12f4bd4b), one of them sent by the
 * validator rather than the staker. Captured from the mainnet indexer and
 * trimmed: programs, notes, signatures and state deltas dropped, and the
 * registry history cut to its stake-added calls (plus two others) without
 * their inner transactions.
 */
import algosdk from 'algosdk';
import {
  STAKE_ADDED_EVENT_TYPE,
  STAKE_ADDED_SELECTOR_HEX,
  STAKE_REMOVED_EVENT_TYPE,
  STAKE_REMOVED_SELECTOR_HEX,
} from '../abi';
import {
  loadDepositLedger,
  validatorRewards,
  type DepositLedger,
} from '../history';
import type { RetiSource } from '../source';
import { MAINNET_GENESIS } from './fakeAlgod';
import { fixtureModel } from './fixtureFiles';

const REGISTRY = 2714516089n;
const STAKER = 'A2CJCTP2LR75CUEOIAJXOMNJWP6KIYAI3KZRIGLJEWVRZLDLOG6KCWBRNE';
const OTHER = algosdk.getApplicationAddress(5n).toString();

type Txn = algosdk.indexerModels.Transaction;
type Response = algosdk.indexerModels.TransactionsResponse;

interface Query {
  address?: string;
  applicationID?: bigint;
  limit?: number;
  minRound?: bigint;
  nextToken?: string;
}

function makeSource(answer: (query: Query) => Response | Promise<Response>) {
  const queries: Query[] = [];
  const searchForTransactions = jest.fn(() => {
    const query: Query = {};
    const builder = {
      address: (a: string) => ((query.address = a), builder),
      applicationID: (id: bigint) => (
        (query.applicationID = BigInt(id)),
        builder
      ),
      limit: (n: number) => ((query.limit = n), builder),
      minRound: (r: bigint) => ((query.minRound = BigInt(r)), builder),
      nextToken: (t: string) => ((query.nextToken = t), builder),
      do: async () => {
        queries.push({ ...query });
        return answer(query);
      },
    };
    return builder;
  });
  const source = {
    networkId: 'net',
    registryAppId: REGISTRY,
    registryAddress: algosdk.getApplicationAddress(REGISTRY).toString(),
    genesisHash: MAINNET_GENESIS,
    algod: {},
    indexer: { searchForTransactions },
  } as unknown as RetiSource;
  return { source, queries };
}

const fixture = (name: string) =>
  fixtureModel(name, algosdk.indexerModels.TransactionsResponse);

function fromFixtures(query: Query): Response {
  if (query.applicationID === REGISTRY)
    return fixture('history.registry.mainnet.json');
  return fixture(`history.pool${query.applicationID}.mainnet.json`);
}

const log = (
  selectorHex: string,
  type: algosdk.ABIType,
  value: algosdk.ABIValue[]
) => {
  const prefix = algosdk.hexToBytes(selectorHex);
  const body = type.encode(value);
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix);
  out.set(body, prefix.length);
  return out;
};
const added = (
  validatorId: bigint,
  poolAppId: bigint,
  staker: string,
  amount: bigint
) =>
  log(STAKE_ADDED_SELECTOR_HEX, STAKE_ADDED_EVENT_TYPE, [
    validatorId,
    1n,
    poolAppId,
    staker,
    amount,
  ]);
const removed = (
  validatorId: bigint,
  poolAppId: bigint,
  staker: string,
  amount: bigint
) =>
  log(STAKE_REMOVED_SELECTOR_HEX, STAKE_REMOVED_EVENT_TYPE, [
    validatorId,
    1n,
    poolAppId,
    staker,
    amount,
    0n,
    0n,
  ]);

let nextId = 0;
const txn = (
  appId: bigint,
  logs: Uint8Array[],
  inner: Txn[] = [],
  round = 100n
): Txn =>
  ({
    id: `TX${nextId++}`,
    confirmedRound: round,
    txType: 'appl',
    sender: STAKER,
    applicationTransaction: { applicationId: appId },
    logs,
    innerTxns: inner,
  }) as unknown as Txn;
const page = (
  transactions: Txn[],
  currentRound = 1000n,
  nextToken?: string
): Response =>
  ({ currentRound, nextToken, transactions }) as unknown as Response;

describe('loadDepositLedger on a captured mainnet history', () => {
  it('totals deposits and withdrawals per validator', async () => {
    const { source, queries } = makeSource(fromFixtures);
    const ledger = await loadDepositLedger(source, STAKER);
    expect(ledger.deposits.get('19')).toBe(21426497671n);
    expect(ledger.withdrawals.get('19')).toBe(16876775789n);
    // A withdrawal the validator sent for the staker still counts.
    expect(ledger.deposits.get('95')).toBe(5192617873n);
    expect(ledger.withdrawals.get('95')).toBe(5204742831n);
    expect(ledger.deposits.get('137')).toBe(2017566823n);
    expect(ledger.withdrawals.get('137')).toBe(2037286440n);
    expect(ledger.deposits.get('1')).toBe(8069074100n);
    expect(ledger.withdrawals.get('1')).toBe(8100367363n);
    // One registry query, then one per pool seen in the deposits.
    expect(queries[0]).toMatchObject({
      address: STAKER,
      applicationID: REGISTRY,
    });
    expect(
      queries
        .slice(1)
        .map((q) => q.applicationID)
        .sort()
    ).toEqual([2714622967n, 2715490944n, 2909634834n, 3079033186n].sort());
    expect(queries.every((q) => q.address === STAKER)).toBe(true);
  });

  it('gives rewards as the pool balance less net deposits', async () => {
    const { source } = makeSource(fromFixtures);
    const ledger = await loadDepositLedger(source, STAKER);
    expect(
      validatorRewards({
        validatorId: 19n,
        balances: [4_600_000_000n],
        totalRewarded: [1n],
        ledger,
      })
    ).toEqual({ kind: 'history', amount: 4_600_000_000n - 4_549_721_882n });
  });
});

describe('loadDepositLedger filtering', () => {
  it('ignores another app, another staker, and inner stake-added logs', async () => {
    const { source } = makeSource((query) => {
      if (query.applicationID === REGISTRY)
        return page([
          txn(REGISTRY, [added(1n, 500n, STAKER, 100n)]),
          txn(999n, [added(1n, 500n, STAKER, 7n)]),
          txn(REGISTRY, [added(1n, 500n, OTHER, 9n)]),
          txn(77n, [], [txn(REGISTRY, [added(1n, 500n, STAKER, 11n)])]),
        ]);
      return page([
        // Inner registry call: counted.
        txn(500n, [], [txn(REGISTRY, [removed(1n, 500n, STAKER, 40n)])]),
        // Inner call to another app with the same log: not counted.
        txn(500n, [], [txn(888n, [removed(1n, 500n, STAKER, 5n)])]),
        // Another staker: not counted.
        txn(500n, [], [txn(REGISTRY, [removed(1n, 500n, OTHER, 6n)])]),
        // A root registry log, not an inner one: not counted.
        txn(REGISTRY, [removed(1n, 500n, STAKER, 3n)]),
      ]);
    });
    const ledger = await loadDepositLedger(source, STAKER);
    expect(ledger.deposits.get('1')).toBe(100n);
    expect(ledger.withdrawals.get('1')).toBe(40n);
  });

  it('pages until a page is shorter than the limit', async () => {
    const pages = [
      page(
        [
          txn(REGISTRY, [added(1n, 500n, STAKER, 1n)]),
          txn(REGISTRY, [added(1n, 500n, STAKER, 2n)]),
        ],
        1000n,
        'p2'
      ),
      page(
        [
          txn(REGISTRY, [added(1n, 500n, STAKER, 4n)]),
          txn(REGISTRY, [added(1n, 500n, STAKER, 8n)]),
        ],
        1000n,
        'p3'
      ),
      page([txn(REGISTRY, [added(1n, 500n, STAKER, 16n)])], 1000n, 'p4'),
    ];
    const { source, queries } = makeSource((query) => {
      if (query.applicationID !== REGISTRY) return page([]);
      return pages[query.nextToken ? Number(query.nextToken.slice(1)) - 1 : 0];
    });
    const ledger = await loadDepositLedger(source, STAKER, { pageLimit: 2 });
    expect(ledger.deposits.get('1')).toBe(31n);
    const registryQueries = queries.filter((q) => q.applicationID === REGISTRY);
    expect(registryQueries.map((q) => q.nextToken)).toEqual([
      undefined,
      'p2',
      'p3',
    ]);
    expect(registryQueries.every((q) => q.limit === 2)).toBe(true);
  });

  it('counts a transaction seen in two pool queries once', async () => {
    const shared = txn(
      500n,
      [],
      [txn(REGISTRY, [removed(1n, 500n, STAKER, 40n)])]
    );
    const { source } = makeSource((query) => {
      if (query.applicationID === REGISTRY)
        return page([
          txn(REGISTRY, [added(1n, 500n, STAKER, 100n)]),
          txn(REGISTRY, [added(1n, 501n, STAKER, 100n)]),
        ]);
      return page([shared]);
    });
    const ledger = await loadDepositLedger(source, STAKER);
    expect(ledger.withdrawals.get('1')).toBe(40n);
  });

  it('reads on from the last scan and keeps what it had', async () => {
    const first = makeSource((query) =>
      query.applicationID === REGISTRY
        ? page(
            [txn(REGISTRY, [added(1n, 500n, STAKER, 100n)], [], 900n)],
            1000n
          )
        : page([])
    );
    const previous = await loadDepositLedger(first.source, STAKER);
    const second = makeSource((query) =>
      query.applicationID === REGISTRY
        ? page([txn(REGISTRY, [added(1n, 500n, STAKER, 5n)], [], 1001n)], 1100n)
        : page([])
    );
    const ledger = await loadDepositLedger(second.source, STAKER, { previous });
    expect(ledger.deposits.get('1')).toBe(105n);
    expect(ledger.currentRound).toBe(1100n);
    expect(second.queries.every((q) => q.minRound === 1000n)).toBe(true);
  });

  it('rejects when the indexer fails', async () => {
    const { source } = makeSource(() => {
      throw new Error('statement timeout');
    });
    await expect(loadDepositLedger(source, STAKER)).rejects.toThrow();
  });
});

describe('validatorRewards', () => {
  const ledger = (
    deposits: bigint,
    withdrawals: bigint,
    currentRound = 1000n
  ): DepositLedger =>
    ({
      staker: STAKER,
      currentRound,
      deposits: new Map([['1', deposits]]),
      withdrawals: new Map([['1', withdrawals]]),
    }) as unknown as DepositLedger;

  it('uses the history figure when it is sound', () => {
    expect(
      validatorRewards({
        validatorId: 1n,
        balances: [150n],
        totalRewarded: [9n],
        ledger: ledger(120n, 20n),
      })
    ).toEqual({ kind: 'history', amount: 50n });
  });

  it('falls back to the pool figure when the history figure is negative', () => {
    expect(
      validatorRewards({
        validatorId: 1n,
        balances: [90n],
        totalRewarded: [9n, 3n],
        ledger: ledger(120n, 20n),
      })
    ).toEqual({ kind: 'reportedByPool', amount: 12n });
  });

  it('falls back when history is unavailable', () => {
    expect(
      validatorRewards({
        validatorId: 1n,
        balances: [90n],
        totalRewarded: [9n],
        ledger: null,
      })
    ).toEqual({ kind: 'reportedByPool', amount: 9n });
  });

  it('falls back when no deposit was found for a staked validator', () => {
    expect(
      validatorRewards({
        validatorId: 2n,
        balances: [90n],
        totalRewarded: [9n],
        ledger: ledger(120n, 20n),
      })
    ).toEqual({ kind: 'reportedByPool', amount: 9n });
  });

  it('falls back while the indexer lags the staker’s last stake', () => {
    expect(
      validatorRewards({
        validatorId: 1n,
        balances: [150n],
        totalRewarded: [9n],
        ledger: ledger(120n, 20n, 1000n),
        requiredRound: 1001n,
      })
    ).toEqual({ kind: 'reportedByPool', amount: 9n });
    expect(
      validatorRewards({
        validatorId: 1n,
        balances: [150n],
        totalRewarded: null,
        ledger: ledger(120n, 20n, 1000n),
        requiredRound: 1001n,
      })
    ).toEqual({ kind: 'updating' });
  });

  it('is unavailable when both are missing', () => {
    expect(
      validatorRewards({
        validatorId: 1n,
        balances: [90n],
        totalRewarded: null,
        ledger: null,
      })
    ).toEqual({ kind: 'unavailable' });
  });
});
