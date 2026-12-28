// The ASA metadata pass of a balance load is bounded in time and in live
// requests (TASK-489, audit 10-29 medium #17).
//
// Before: each cache miss ran getAssetByID(...).do() under a non-aborting
// timeout, in batches of 8. On a hung node every batch timed out at 15 s while
// its requests stayed live and the next batch dispatched on top, so live
// requests grew without bound and publishing the balance waited for
// ceil(assets / 8) x 15 s.
//
// Now: a worker pool of 8 with a hard cap on LIVE requests (a timed-out lookup
// is aborted), and one total budget for the pass. When the budget runs out the
// in-flight lookups are aborted, nothing more is dispatched, and the balance
// publishes with every unresolved asset OMITTED (never a guessed decimals: 0).
// What did resolve is cached, so each refresh makes progress.

import { PeraAssetMetadataService } from '@/services/assetMetadata/pera';
import algosdk from 'algosdk';
import { NetworkService } from '../index';
import { NetworkId } from '@/types/network';
import type { AccountBalance } from '@/types/wallet';
import AlgorandPriceService from '@/services/algorand-price';

const ADDRESS = algosdk.encodeAddress(new Uint8Array(32));
const REQUEST_TIMEOUT_MS = 15_000;
const BUDGET_MS = 20_000;
const CONCURRENCY = 8;

const makeAssets = (count: number, startId = 1000) =>
  Array.from({ length: count }, (_, i) => ({
    assetId: BigInt(startId + i),
    amount: BigInt(100 + i),
  }));

interface Probe {
  algodClient: unknown;
  started: number[];
  /** Requests that were started and not yet settled or aborted. */
  live: () => number;
  maxLive: () => number;
  aborted: () => number;
}

/** An account request that answers the same with or without `exclude`. */
const accountRequest = (read: () => Promise<unknown>) => ({
  do: read,
  exclude: () => ({ do: read }),
});

/**
 * Fake algod. `hangs(id)` decides whether getAssetByID(id) never answers (it
 * then only ends when the caller aborts the signal it was handed).
 */
function makeProbe(
  assets: unknown[],
  hangs: (id: number) => boolean,
  ignoresAbort = false
): Probe {
  const started: number[] = [];
  let live = 0;
  let maxLive = 0;
  let aborted = 0;
  const algodClient = {
    accountInformation: () =>
      accountRequest(async () => ({
        amount: 5_000_000n,
        minBalance: 100_000n,
        assets,
      })),
    getAssetByID: (id: number) => ({
      do: (_headers?: unknown, options?: { signal?: AbortSignal }) => {
        started.push(id);
        live += 1;
        maxLive = Math.max(maxLive, live);
        if (!hangs(id)) {
          live -= 1;
          return Promise.resolve({
            params: { decimals: 6, name: `Asset ${id}`, unitName: `A${id}` },
          });
        }
        return new Promise((_resolve, reject) => {
          // A runtime that ignores the signal never ends the request itself.
          if (ignoresAbort) return;
          options?.signal?.addEventListener('abort', () => {
            live -= 1;
            aborted += 1;
            reject(new Error('aborted'));
          });
        });
      },
    }),
  };
  return {
    algodClient,
    started,
    live: () => live,
    maxLive: () => maxLive,
    aborted: () => aborted,
  };
}

describe('NetworkService.getAccountBalance: bounded ASA metadata pass (TASK-489)', () => {
  let service: NetworkService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest
      .spyOn(PeraAssetMetadataService.prototype, 'getVerifiedTiers')
      .mockResolvedValue(new Map());
    service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
    (service as any).assetParamsCache.clear();
    (service as any).rekeyInfoCache.clear();
    jest.spyOn(service as any, 'getMimirAssets').mockResolvedValue([]);
    jest.spyOn(service, 'isFeatureAvailable').mockReturnValue(true);
    jest
      .spyOn(AlgorandPriceService, 'getAssetPrices')
      .mockResolvedValue(new Map<number, number>([[0, 1.5]]));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('aborts a lookup that times out, so it is no longer a live request', async () => {
    const probe = makeProbe(makeAssets(1), () => true);
    (service as any).algodClient = probe.algodClient;

    const run = service.getAccountBalance(ADDRESS);
    await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);
    const result = await run;

    expect(probe.aborted()).toBe(1);
    expect(probe.live()).toBe(0);
    expect(result.assets).toEqual([]); // omitted, never a fabricated decimals
  });

  it('never has more than 8 live lookups, even when every one times out', async () => {
    const probe = makeProbe(makeAssets(40), () => true);
    (service as any).algodClient = probe.algodClient;

    const run = service.getAccountBalance(ADDRESS);
    await jest.advanceTimersByTimeAsync(BUDGET_MS + 1);
    await run;

    expect(probe.maxLive()).toBeLessThanOrEqual(CONCURRENCY);
    expect(probe.live()).toBe(0);
  });

  it('publishes within the total budget on a hung node, not after every batch times out', async () => {
    // 40 holdings = 5 batches of 8; the old loop needed 5 x 15 s = 75 s.
    const probe = makeProbe(makeAssets(40), () => true);
    (service as any).algodClient = probe.algodClient;

    const run = service.getAccountBalance(ADDRESS);
    await jest.advanceTimersByTimeAsync(BUDGET_MS + 1);
    const result = await run; // settles here instead of hanging

    expect(result.assets).toEqual([]);
    expect(result.amount).toBe(5_000_000n);
  });

  it('dispatches nothing once the budget is spent', async () => {
    const probe = makeProbe(makeAssets(40), () => true);
    (service as any).algodClient = probe.algodClient;

    const run = service.getAccountBalance(ADDRESS);
    await jest.advanceTimersByTimeAsync(BUDGET_MS + 1);
    await run;
    const startedAtBudget = probe.started.length;
    await jest.advanceTimersByTimeAsync(60_000);

    expect(probe.started.length).toBe(startedAtBudget);
  });

  it('keeps what resolved: partial results are returned and cached, so the next refresh makes progress', async () => {
    // The first 10 resolve at once; the rest hang.
    const probe = makeProbe(makeAssets(30), (id) => id >= 1010);
    (service as any).algodClient = probe.algodClient;

    const run = service.getAccountBalance(ADDRESS);
    await jest.advanceTimersByTimeAsync(BUDGET_MS + 1);
    const first = await run;

    expect(first.assets.map((a) => a.assetId)).toEqual(
      makeAssets(10).map((a) => Number(a.assetId))
    );
    for (const a of first.assets) expect(a.decimals).toBe(6);

    // Second refresh: the 10 resolved assets are cache hits (no lookup).
    const second = makeProbe(makeAssets(30), () => false);
    (service as any).algodClient = second.algodClient;
    await service.getAccountBalance(ADDRESS);
    expect(second.started.some((id) => id < 1010)).toBe(false);
    expect(second.started).toHaveLength(20);
  });

  it('a fast pass does not wait for the budget and leaves no budget timer behind', async () => {
    const probe = makeProbe(makeAssets(20), () => false);
    (service as any).algodClient = probe.algodClient;

    const run = service.getAccountBalance(ADDRESS);
    await jest.advanceTimersByTimeAsync(0);
    const result = await run;

    expect(result.assets).toHaveLength(20);
    // No timer is left behind (the budget timer is cleared, once, on the way
    // out), so nothing can fire a late abort.
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(BUDGET_MS * 2);
    expect(probe.aborted()).toBe(0);
  });

  it('if the runtime ignores the abort, dispatch still stops at the budget and the pass ends within one request timeout of it', async () => {
    // The worst case when fetch does not honour the signal: lookups already in
    // flight only end at their own 15 s timeout, but nothing new is dispatched
    // after the budget, so the pass ends by BUDGET + REQUEST_TIMEOUT.
    const probe = makeProbe(makeAssets(40), () => true, true);
    (service as any).algodClient = probe.algodClient;

    const run = service.getAccountBalance(ADDRESS);
    await jest.advanceTimersByTimeAsync(BUDGET_MS + 1);
    const startedAtBudget = probe.started.length;
    await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    const result = await run;

    expect(result.assets).toEqual([]);
    expect(probe.started.length).toBe(startedAtBudget);
    expect(probe.started.length).toBeLessThan(40);
  });

  // What was left out is counted, and what is known is shown at once.
  type Answer = (id: number, signal?: AbortSignal) => Promise<unknown>;
  const useAlgod = (assets: unknown[], answer: Answer) => {
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(async () => ({
          amount: 5_000_000n,
          minBalance: 100_000n,
          assets,
        })),
      getAssetByID: (id: number) => ({
        do: (_headers?: unknown, options?: { signal?: AbortSignal }) =>
          answer(id, options?.signal),
      }),
    };
  };
  const found: Answer = async (id) => ({
    params: { decimals: 6, name: `Asset ${id}`, unitName: `A${id}` },
  });
  const hangs: Answer = (_id, signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  const after =
    (ms: number, answer: Answer): Answer =>
    (id) =>
      new Promise((resolve) => setTimeout(() => resolve(answer(id)), ms));
  const ids = (balance: AccountBalance) => balance.assets.map((a) => a.assetId);
  const holdings = (assets: ReturnType<typeof makeAssets>) =>
    assets.map(({ assetId, amount }) => ({ assetId: Number(assetId), amount }));

  describe('unresolvedAssets', () => {
    it('counts a holding whose lookup is too slow, and the next refresh clears it', async () => {
      const assets = makeAssets(3);
      assets[1].amount = 9_007_199_254_740_993n;
      useAlgod(assets, (id, signal) =>
        id === 1001 ? hangs(id, signal) : found(id)
      );
      const run = service.getAccountBalance(ADDRESS);
      await jest.advanceTimersByTimeAsync(BUDGET_MS + 1);
      const first = await run;
      expect(first.unresolvedAssets).toBe(1);
      expect(first.unresolvedHoldings).toEqual([
        { assetId: 1001, amount: 9_007_199_254_740_993n },
      ]);
      expect(ids(first)).toEqual([1000, 1002]);

      useAlgod(assets, found);
      const second = await service.getAccountBalance(ADDRESS);
      expect(ids(second)).toEqual([1000, 1001, 1002]);
      expect(second).not.toHaveProperty('unresolvedAssets');
      expect(second).not.toHaveProperty('unresolvedHoldings');
    });

    it('counts the holdings the spent budget never asked about', async () => {
      useAlgod(makeAssets(40), hangs);
      const run = service.getAccountBalance(ADDRESS);
      await jest.advanceTimersByTimeAsync(BUDGET_MS + 1);
      const balance = await run;
      expect(balance.unresolvedAssets).toBe(40);
      expect(balance.unresolvedHoldings).toEqual(holdings(makeAssets(40)));
    });

    it('counts a failed lookup and unusable decimals', async () => {
      useAlgod(makeAssets(4), async (id) => {
        if (id === 1000) throw new Error('connection reset');
        if (id === 1001)
          throw Object.assign(new Error('down'), { response: { status: 503 } });
        if (id === 1002) return { params: { name: 'No decimals' } };
        return found(id);
      });
      const balance = await service.getAccountBalance(ADDRESS);
      expect(balance.unresolvedAssets).toBe(3);
      expect(balance.unresolvedHoldings).toEqual(
        holdings(makeAssets(4).slice(0, 3))
      );
      expect(ids(balance)).toEqual([1003]);
    });

    it('does not count an asset algod says does not exist, by status and not by text', async () => {
      useAlgod(makeAssets(2), async (id) => {
        if (id === 1000)
          throw Object.assign(new Error('gone'), { response: { status: 404 } });
        throw new Error('proxy said 404 not found');
      });
      const balance = await service.getAccountBalance(ADDRESS);
      expect(balance.assets).toEqual([]);
      expect(balance.unresolvedAssets).toBe(1);
      expect(balance.unresolvedHoldings).toEqual([
        { assetId: 1001, amount: 101n },
      ]);
    });

    it("reads the status off the SDK client's own 404 error", async () => {
      const realFetch = global.fetch;
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        headers: new Map(),
        arrayBuffer: async () =>
          new TextEncoder().encode('{"message":"asset does not exist"}').buffer,
      })) as never;
      try {
        const real = new algosdk.Algodv2('', 'https://node.invalid', 443);
        useAlgod(makeAssets(1), (id, signal) =>
          real.getAssetByID(id).do(undefined, { signal } as never)
        );
        const balance = await service.getAccountBalance(ADDRESS);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(balance).not.toHaveProperty('unresolvedAssets');
        expect(balance).not.toHaveProperty('unresolvedHoldings');
      } finally {
        global.fetch = realFetch;
      }
    });
  });

  describe('onPartial', () => {
    /** Run a load, noting when each partial arrives. */
    const start = () => {
      const began = Date.now();
      const partials: { at: number; balance: AccountBalance }[] = [];
      const run = service.getAccountBalance(ADDRESS, {
        onPartial: (balance) =>
          partials.push({ at: Date.now() - began, balance }),
      });
      return { run, partials };
    };

    it('gives the native balance and the known assets before any slow lookup ends', async () => {
      (service as any).assetParamsCache.set('1001', {
        decimals: 2,
        name: 'Known',
      });
      jest.mocked(AlgorandPriceService.getAssetPrices).mockResolvedValue(
        new Map([
          [0, 1.5],
          [1001, 4],
        ])
      );
      jest
        .mocked(PeraAssetMetadataService.prototype.getVerifiedTiers)
        .mockResolvedValue(new Map([[1001, 'verified' as const]]));
      useAlgod(makeAssets(3), hangs);
      const { run, partials } = start();
      await jest.advanceTimersByTimeAsync(0);

      expect(partials).toHaveLength(1);
      const [{ balance }] = partials;
      expect(balance).toMatchObject({
        address: ADDRESS,
        amount: 5_000_000n,
        nativePrice: 1.5,
        unresolvedAssets: 2,
        unresolvedHoldings: [
          { assetId: 1000, amount: 100n },
          { assetId: 1002, amount: 102n },
        ],
      });
      expect(balance.assets).toEqual([
        expect.objectContaining({
          assetId: 1001,
          decimals: 2,
          usdValue: '4',
          verificationTier: 'verified',
        }),
      ]);
      await jest.advanceTimersByTimeAsync(BUDGET_MS + 1);
      await run;
    });

    it('shows the balance and looks up assets while the prices are still loading', async () => {
      (service as any).assetParamsCache.set('1001', {
        decimals: 2,
        name: 'Known',
      });
      let answer!: (prices: Map<number, number>) => void;
      jest
        .mocked(AlgorandPriceService.getAssetPrices)
        .mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const lookup = jest.fn(hangs);
      useAlgod(makeAssets(2), lookup);
      const { run, partials } = start();
      await jest.advanceTimersByTimeAsync(0);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(partials).toEqual([]);

      await jest.advanceTimersByTimeAsync(1_000);
      expect(partials).toHaveLength(1);
      const [{ balance: unpriced }] = partials;
      expect(unpriced.amount).toBe(5_000_000n);
      expect(ids(unpriced)).toEqual([1001]);
      expect(unpriced.nativePrice).toBeUndefined();
      expect(unpriced.assets[0].usdValue).toBeUndefined();

      answer(
        new Map([
          [0, 1.5],
          [1001, 4],
        ])
      );
      await jest.advanceTimersByTimeAsync(BUDGET_MS);
      const final = await run;
      expect(partials).toHaveLength(2);
      for (const balance of [partials[1].balance, final]) {
        expect(balance.nativePrice).toBe(1.5);
        expect(balance.assets).toEqual([
          expect.objectContaining({ assetId: 1001, usdValue: '4' }),
        ]);
      }
    });

    it("does not wait for Pera's verified list", async () => {
      let answer!: (tiers: Map<number, 'trusted'>) => void;
      jest
        .mocked(PeraAssetMetadataService.prototype.getVerifiedTiers)
        .mockReturnValue(new Promise((resolve) => (answer = resolve)));
      useAlgod(makeAssets(1), found);
      const { run, partials } = start();
      await jest.advanceTimersByTimeAsync(0);
      expect(partials).toHaveLength(1);
      answer(new Map([[1000, 'trusted' as const]]));
      expect((await run).assets[0].verificationTier).toBe('trusted');
    });

    it('comes again as lookups resolve, each wait twice the last, in holdings order', async () => {
      useAlgod(makeAssets(24), (id) => after((id - 999) * 150, found)(id));
      const { run, partials } = start();
      await jest.advanceTimersByTimeAsync(BUDGET_MS);
      const final = await run;

      expect(partials.length).toBeGreaterThan(2);
      partials.slice(1).forEach(({ at }, i) => {
        expect(at - partials[i].at).toBeGreaterThanOrEqual(1_000 * 2 ** i);
      });
      for (const { balance } of partials) {
        expect(ids(balance)).toEqual([...ids(balance)].sort((a, b) => a - b));
        expect(balance.assets.length + balance.unresolvedAssets!).toBe(24);
        expect(balance.unresolvedHoldings).toEqual(
          holdings(makeAssets(24)).filter(
            ({ assetId }) => !ids(balance).includes(assetId)
          )
        );
      }
      expect(final.assets).toHaveLength(24);
      expect(final).not.toHaveProperty('unresolvedAssets');
      expect(final).not.toHaveProperty('unresolvedHoldings');
    });

    it('sends none after the load settles, and leaves no timer behind', async () => {
      useAlgod(makeAssets(2), (id) =>
        after(id === 1000 ? 100 : 300, found)(id)
      );
      const { run, partials } = start();
      await jest.advanceTimersByTimeAsync(300);
      await run;
      expect(jest.getTimerCount()).toBe(0);
      const sent = partials.length;
      await jest.advanceTimersByTimeAsync(60_000);
      expect(partials).toHaveLength(sent);
    });

    it('is not called when every holding is known', async () => {
      useAlgod(makeAssets(2), found);
      await service.getAccountBalance(ADDRESS);
      const { run, partials } = start();
      await run;
      expect(partials).toEqual([]);
    });

    it('a throwing callback does not break the load', async () => {
      useAlgod(makeAssets(2), after(50, found));
      const onPartial = jest.fn(() => {
        throw new Error('render failed');
      });
      const run = service.getAccountBalance(ADDRESS, { onPartial });
      await jest.advanceTimersByTimeAsync(100);
      expect((await run).assets).toHaveLength(2);
      expect(onPartial).toHaveBeenCalled();
    });
  });
});
