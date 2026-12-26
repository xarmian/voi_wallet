// TASK-189: per-asset in-flight dedup + PER-ENTRY cache timestamps for
// AlgorandPriceService.getAssetPrices.
//
// Two failure modes are pinned here:
//
//  1. Dedup must be keyed per ASSET ID, not one promise per service. A single
//     shared promise would hand a caller asking for [1,2] whichever map a
//     concurrent [3,4] caller resolved first, silently dropping prices.
//
//  2. The cache must timestamp each entry INDIVIDUALLY. The previous shape
//     replaced the whole map on every fetch (accounts with disjoint ASA sets
//     evicted each other); the obvious repair — merging into a map that still
//     carries ONE global timestamp — is worse, because it re-stamps every
//     carried-over entry and an asset priced once would stay "fresh" forever.
//     The TTL test below fails if a global timestamp is ever reintroduced.
//
// Expired entries are RETAINED (never deleted on read) so the stale-fallback
// path still has something to serve when a refetch fails — also covered here.

import AlgorandPriceService from '@/services/algorand-price';

type Deferred = {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

/** Asset ids the service asked Pera for, in call order. */
function requestedIds(url: string): number[] {
  const match = /asset_ids=([^&]*)/.exec(url);
  return decodeURIComponent(match![1])
    .split(',')
    .map((id) => Number(id));
}

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => body,
    // TASK-440 #9: fetchBuffered reads the body as text inside its deadline.
    text: async () => JSON.stringify(body),
  };
}

/** Pera's answer. Like the real one, it silently drops everything past 100. */
function okResponse(ids: number[], priceFor: (id: number) => number) {
  return jsonResponse({
    next: null,
    results: ids
      .slice(0, 100)
      .map((id) => ({ asset_id: id, usd_value: priceFor(id).toFixed(12) })),
  });
}

/** Tinyman's answer: one map of every asset it lists, ALGO under "0". */
function tinymanResponse(prices: Record<number, number>) {
  return jsonResponse(
    Object.fromEntries(
      Object.entries(prices).map(([id, price]) => [id, { price }])
    )
  );
}

const ALGO_PRICE = 0.25;

// Drain microtasks so in-flight promises reach the pending fetch.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('AlgorandPriceService.getAssetPrices dedup + per-entry TTL (TASK-189)', () => {
  let peraMock: jest.Mock;
  let tinymanMock: jest.Mock;
  let defiLlamaMock: jest.Mock;
  let fetchedBatches: number[][];
  let nowMs: number;

  beforeEach(() => {
    nowMs = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => nowMs);
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    fetchedBatches = [];
    peraMock = jest.fn();
    tinymanMock = jest
      .fn()
      .mockImplementation(async () => tinymanResponse({ 0: ALGO_PRICE }));
    defiLlamaMock = jest.fn().mockRejectedValue(new Error('not expected'));
    (global as unknown as { fetch: unknown }).fetch = (url: string) => {
      const { hostname } = new URL(url);
      if (hostname === 'mainnet.api.perawallet.app') return peraMock(url);
      if (hostname === 'mainnet.analytics.tinyman.org') return tinymanMock(url);
      if (hostname === 'coins.llama.fi') return defiLlamaMock(url);
      throw new Error(`Unexpected request: ${url}`);
    };

    AlgorandPriceService.clearCache();
    // Keep the retry ladder and abort timer short so failure cases don't sleep.
    AlgorandPriceService.updateConfig({
      retryAttempts: 1,
      retryDelay: 0,
      timeout: 50,
      cacheDuration: 5 * 60 * 1000,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Pera prices every requested id as `id * 10`, recording the batch. */
  function respondWithTenTimesId() {
    peraMock.mockImplementation(async (url: string) => {
      const ids = requestedIds(url);
      fetchedBatches.push(ids);
      return okResponse(ids, (id) => id * 10);
    });
  }

  function networkDown() {
    for (const mock of [peraMock, tinymanMock, defiLlamaMock])
      mock.mockRejectedValue(new Error('network down'));
  }

  it('issues ONE request for N concurrent callers past the TTL and resolves them all with the same prices', async () => {
    let deferred!: Deferred;
    peraMock.mockImplementation(
      (url: string) =>
        new Promise((resolve, reject) => {
          fetchedBatches.push(requestedIds(url));
          deferred = { resolve, reject };
        })
    );

    // Four accounts refreshing the same holdings at once on a cold cache.
    const calls = [
      AlgorandPriceService.getAssetPrices([0, 7]),
      AlgorandPriceService.getAssetPrices([0, 7]),
      AlgorandPriceService.getAssetPrices([0, 7]),
      AlgorandPriceService.getAssetPrices([0, 7]),
    ];

    await flush();

    expect(peraMock).toHaveBeenCalledTimes(1);

    deferred.resolve(okResponse([7], (id) => id * 10));
    const results = await Promise.all(calls);

    expect(peraMock).toHaveBeenCalledTimes(1);
    expect(tinymanMock).toHaveBeenCalledTimes(1);
    for (const result of results) {
      expect(Array.from(result.entries()).sort()).toEqual([
        [0, ALGO_PRICE],
        [7, 70],
      ]);
    }
  });

  it('gives concurrent [1,2] and [3,4] callers their OWN complete set (per-asset in-flight keys)', async () => {
    const deferreds: Deferred[] = [];
    const batches: number[][] = [];
    peraMock.mockImplementation(
      (url: string) =>
        new Promise((resolve, reject) => {
          batches.push(requestedIds(url));
          deferreds.push({ resolve, reject });
        })
    );

    const first = AlgorandPriceService.getAssetPrices([1, 2]);
    const second = AlgorandPriceService.getAssetPrices([3, 4]);

    await flush();

    // Two distinct Pera requests — the second caller shares no asset with the
    // first, so it must not join (and inherit) the first request's map.
    // Tinyman's map lists every asset, so both callers share one request.
    expect(peraMock).toHaveBeenCalledTimes(2);
    expect(tinymanMock).toHaveBeenCalledTimes(1);
    expect(batches[0]).toEqual(expect.arrayContaining([1, 2]));
    expect(batches[1]).toEqual(expect.arrayContaining([3, 4]));
    expect(batches[1]).not.toEqual(expect.arrayContaining([1]));

    // Resolve out of order to prove neither caller reads the other's result.
    deferreds[1].resolve(okResponse(batches[1], (id) => id * 10));
    deferreds[0].resolve(okResponse(batches[0], (id) => id * 10));

    const [a, b] = await Promise.all([first, second]);

    expect(Array.from(a.entries()).sort()).toEqual([
      [1, 10],
      [2, 20],
    ]);
    expect(Array.from(b.entries()).sort()).toEqual([
      [3, 30],
      [4, 40],
    ]);
  });

  it('joins an in-flight request for an overlapping asset instead of refetching it', async () => {
    const deferreds: Deferred[] = [];
    const batches: number[][] = [];
    peraMock.mockImplementation(
      (url: string) =>
        new Promise((resolve, reject) => {
          batches.push(requestedIds(url));
          deferreds.push({ resolve, reject });
        })
    );

    const first = AlgorandPriceService.getAssetPrices([5]);
    await flush();
    const second = AlgorandPriceService.getAssetPrices([5, 6]);
    await flush();

    // Asset 5 is already in flight, so the second request carries only 6.
    expect(batches).toHaveLength(2);
    expect(batches[1]).not.toEqual(expect.arrayContaining([5]));
    expect(batches[1]).toEqual(expect.arrayContaining([6]));

    deferreds.forEach((deferred, index) =>
      deferred.resolve(okResponse(batches[index], (id) => id * 10))
    );

    const [a, b] = await Promise.all([first, second]);
    expect(a.get(5)).toBe(50);
    // Union of the joined in-flight id and this caller's own request.
    expect(Array.from(b.entries()).sort()).toEqual([
      [5, 50],
      [6, 60],
    ]);
  });

  it('does not wedge the in-flight slots when the fetch fails (finally cleanup)', async () => {
    networkDown();

    // Failures are absorbed: no cache to fall back on, so the map is empty.
    await expect(AlgorandPriceService.getAssetPrices([9])).resolves.toEqual(
      new Map()
    );
    expect(peraMock).toHaveBeenCalledTimes(1);

    // The slots were released, so the next caller starts a fresh request.
    respondWithTenTimesId();
    const result = await AlgorandPriceService.getAssetPrices([9]);
    expect(result.get(9)).toBe(90);
    expect(peraMock).toHaveBeenCalledTimes(2);
  });

  describe('an account with more assets than one request may carry', () => {
    // ALGO and 249 assets, ALGO last: the order the ids arrive in is free.
    const ids = [...Array.from({ length: 249 }, (_, i) => i + 1), 0];

    it('asks in batches of at most 100 and prices every asset', async () => {
      respondWithTenTimesId();
      const prices = await AlgorandPriceService.getAssetPrices(ids);

      expect(fetchedBatches.map((batch) => batch.length)).toEqual([
        100, 100, 49,
      ]);
      expect(fetchedBatches.flat()).toEqual(ids.filter((id) => id !== 0));
      expect(prices.size).toBe(250);
      expect(prices.get(249)).toBe(2490);
    });

    it('loses only the failed batch, and asks for just that one again', async () => {
      let refuse = true;
      peraMock.mockImplementation(async (url: string) => {
        const batch = requestedIds(url);
        fetchedBatches.push(batch);
        if (refuse && batch.includes(150))
          return { ok: false, status: 503, statusText: 'busy' };
        return okResponse(batch, (id) => id * 10 + 1);
      });

      const first = await AlgorandPriceService.getAssetPrices(ids);
      expect(first.size).toBe(150);
      expect(first.has(150)).toBe(false);
      expect(first.get(0)).toBe(ALGO_PRICE);
      expect(first.get(249)).toBe(2491);

      refuse = false;
      const failed = fetchedBatches.find((batch) => batch.includes(150))!;
      fetchedBatches = [];
      const second = await AlgorandPriceService.getAssetPrices(ids);
      expect(second.size).toBe(250);
      expect(fetchedBatches).toEqual([failed]);
    });

    it('lets a second caller join every batch in flight', async () => {
      respondWithTenTimesId();
      const [a, b] = await Promise.all([
        AlgorandPriceService.getAssetPrices(ids),
        AlgorandPriceService.getAssetPrices(ids),
      ]);
      expect(fetchedBatches).toHaveLength(3);
      expect(b).toEqual(a);
    });
  });

  it('does not let accounts with disjoint asset sets evict each other', async () => {
    respondWithTenTimesId();

    // Account A holds asset 1; account B holds asset 2.
    const a1 = await AlgorandPriceService.getAssetPrices([0, 1]);
    expect(a1.get(1)).toBe(10);

    const b1 = await AlgorandPriceService.getAssetPrices([0, 2]);
    expect(b1.get(2)).toBe(20);
    // Account B's fetch covered only the asset it was missing.
    expect(fetchedBatches[1]).toEqual([2]);

    // Account A refreshes again: its price survived B's fetch, so nothing goes
    // out at all (the old whole-map replacement would have forced a refetch).
    const a2 = await AlgorandPriceService.getAssetPrices([0, 1]);
    expect(Array.from(a2.entries()).sort()).toEqual([
      [0, ALGO_PRICE],
      [1, 10],
    ]);
    expect(peraMock).toHaveBeenCalledTimes(2);
  });

  it('refetches an entry older than cacheDuration even when other entries were just refreshed', async () => {
    // REGRESSION GUARD for the rejected "merge into a single-timestamp map"
    // fix: under that shape, asset 1 would be re-stamped by asset 2's fetch and
    // would never expire while anything else keeps refetching.
    respondWithTenTimesId();

    await AlgorandPriceService.getAssetPrices([1]);
    const { cacheDuration } = AlgorandPriceService.getConfig();

    // Asset 1 goes stale, then a DIFFERENT asset is fetched (re-stamping the
    // whole map under a global timestamp).
    nowMs += cacheDuration + 1;
    await AlgorandPriceService.getAssetPrices([2]);
    expect(peraMock).toHaveBeenCalledTimes(2);

    // Asset 2 is fresh; asset 1 is expired and must go back out.
    const result = await AlgorandPriceService.getAssetPrices([1, 2]);

    expect(peraMock).toHaveBeenCalledTimes(3);
    expect(fetchedBatches[2]).toEqual(expect.arrayContaining([1]));
    expect(fetchedBatches[2]).not.toEqual(expect.arrayContaining([2]));
    expect(Array.from(result.entries()).sort()).toEqual([
      [1, 10],
      [2, 20],
    ]);
  });

  it('returns an expired-but-retained entry when the refetch fails (retain, do not delete)', async () => {
    respondWithTenTimesId();
    await AlgorandPriceService.getAssetPrices([3]);

    // Entry 3 expires…
    nowMs += AlgorandPriceService.getConfig().cacheDuration + 1;
    networkDown();

    // …and the refetch fails. The expired entry was never deleted, so the
    // stale-fallback path can still price the asset instead of dropping it.
    const result = await AlgorandPriceService.getAssetPrices([3]);

    expect(result.get(3)).toBe(30);
    expect(peraMock).toHaveBeenCalledTimes(2);
  });

  it('abandons in-flight requests on clearCache so they cannot repopulate the cache', async () => {
    let deferred!: Deferred;
    const batches: number[][] = [];
    peraMock.mockImplementation(
      (url: string) =>
        new Promise((resolve, reject) => {
          batches.push(requestedIds(url));
          deferred = { resolve, reject };
        })
    );

    const inFlight = AlgorandPriceService.getAssetPrices([8]);
    await flush();

    AlgorandPriceService.clearCache();
    deferred.resolve(okResponse(batches[0], (id) => id * 10));

    // The caller that asked for it still gets its price…
    await expect(inFlight).resolves.toEqual(new Map([[8, 80]]));

    // …but the cleared cache stays cleared, and the next caller neither joins
    // the abandoned request nor reads its write-back.
    respondWithTenTimesId();
    await AlgorandPriceService.getAssetPrices([8]);
    expect(peraMock).toHaveBeenCalledTimes(2);
  });

  it('keeps getAlgoPrice reading asset 0 from the per-entry cache', async () => {
    tinymanMock.mockImplementation(async () => tinymanResponse({ 0: 1.25 }));

    await expect(AlgorandPriceService.getAlgoPrice()).resolves.toBe(1.25);
    expect(peraMock).not.toHaveBeenCalled();
    expect(AlgorandPriceService.formatUsdValue(2_000_000)).toBe('$2.50');
  });

  it('prices ALGO and the assets Tinyman lists while Pera is down', async () => {
    peraMock.mockRejectedValue(new Error('network down'));
    tinymanMock.mockImplementation(async () =>
      tinymanResponse({ 0: ALGO_PRICE, 7: 1.5 })
    );

    const prices = await AlgorandPriceService.getAssetPrices([0, 7, 8]);

    // Asset 8 is on neither list, so it stays without a price.
    expect(prices).toEqual(
      new Map([
        [0, ALGO_PRICE],
        [7, 1.5],
      ])
    );
  });

  it('prices ALGO from DefiLlama and assets from Pera while Tinyman is down', async () => {
    respondWithTenTimesId();
    tinymanMock.mockRejectedValue(new Error('network down'));
    defiLlamaMock.mockImplementation(async () =>
      jsonResponse({ coins: { 'coingecko:algorand': { price: 0.5 } } })
    );

    const prices = await AlgorandPriceService.getAssetPrices([0, 7]);

    expect(prices).toEqual(
      new Map([
        [0, 0.5],
        [7, 70],
      ])
    );
    expect(defiLlamaMock).toHaveBeenCalledTimes(1);
  });

  it('asks Pera for 150 assets in batches of 100 and 50, without ALGO', async () => {
    respondWithTenTimesId();
    const assets = Array.from({ length: 150 }, (_, i) => i + 1);

    const prices = await AlgorandPriceService.getAssetPrices([0, ...assets]);

    expect(fetchedBatches).toEqual([assets.slice(0, 100), assets.slice(100)]);
    expect(prices).toEqual(
      new Map([[0, ALGO_PRICE], ...assets.map((id) => [id, id * 10] as const)])
    );
  });
});
