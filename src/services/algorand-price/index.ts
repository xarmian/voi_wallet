import { NETWORK_REGISTRY } from '@/services/network/config';
import { shouldSkipForOffline } from '@/services/network/offline';
import { fetchBuffered, BufferedResponse } from '@/utils/fetchBuffered';

/** One small map of about 130 assets, ALGO included. */
const TINYMAN_PRICES_URL =
  'https://mainnet.analytics.tinyman.org/api/v1/current-asset-prices/';

const DEFILLAMA_ALGO_ID = 'coingecko:algorand';
const DEFILLAMA_ALGO_URL = `https://coins.llama.fi/prices/current/${DEFILLAMA_ALGO_ID}`;

export interface AlgorandPriceConfig {
  baseUrl: string;
  timeout: number;
  retryAttempts: number;
  retryDelay: number;
  cacheDuration: number; // in milliseconds
}

export class AlgorandPriceError extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: string,
    /** TASK-41: originating error, preserved across retry-loop rebuilds. */
    cause?: unknown
  ) {
    super(message);
    this.name = 'AlgorandPriceError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * TASK-189: one timestamp PER ASSET, not one for the whole map.
 *
 * The previous shape kept a single global timestamp and replaced the entire map
 * on every fetch, so accounts holding disjoint ASA sets evicted each other. The
 * obvious repair — merging old entries into the new map — is worse: with a
 * single global timestamp it re-stamps every carried-over entry, so an asset
 * priced once stays "fresh" forever as long as anything else refetches inside
 * the window. Per-entry timestamps fix the eviction without inventing a
 * permanently-stale price.
 */
interface CachedAssetPrice {
  price: number;
  timestamp: number;
}

/** The usable prices one source gave, or null when it could not answer. */
type SourcePrices = ReadonlyMap<number, number> | null;

/**
 * Outcome of one price request, shared by every caller that joined it. An asset
 * no source prices is in `prices` as 0. When a source it needed did not answer
 * it is missing instead and `failed` is set, so callers fall back to their
 * retained, expired cache entries.
 */
interface PriceFetchOutcome {
  prices: Map<number, number>;
  failed: boolean;
}

/**
 * Upper bound on retained entries. Expired entries are deliberately KEPT (they
 * back the stale-fallback path below), so the map only ever grows; this caps it.
 * Eviction is purely a memory bound — it is never part of a freshness check.
 */
const MAX_CACHED_ASSETS = 1000;

/** Pera answers for the first 100 ids and silently drops the rest. */
const MAX_IDS_PER_REQUEST = 100;

const OFFLINE_OUTCOME: Promise<PriceFetchOutcome> = Promise.resolve({
  prices: new Map(),
  failed: true,
});

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Adds a price to the map if it is a finite number above 0. */
function addUsablePrice(
  prices: Map<number, number>,
  assetId: number,
  value: unknown
): void {
  // Pera sends its prices as strings.
  const price = typeof value === 'string' ? Number(value) : value;
  if (typeof price === 'number' && Number.isFinite(price) && price > 0) {
    prices.set(assetId, price);
  }
}

export class AlgorandPriceService {
  private static instance: AlgorandPriceService;
  private config: AlgorandPriceConfig;
  private cachedPrices = new Map<number, CachedAssetPrice>();
  /**
   * TASK-189: in-flight state keyed PER ASSET ID, not one promise per service.
   *
   * `getAssetPrices` takes an id list, so a single shared promise would hand a
   * caller asking for [1,2] whichever map a concurrent [3,4] caller resolved
   * first — silently missing prices. Each call resolves as the union of (fresh
   * cache entries) ∪ (awaited in-flight ids) ∪ (requests for the genuine
   * remainder). Mirrors `balanceLoadsInFlight` in walletStore, including the
   * `finally` cleanup so a failed fetch never wedges the slots.
   */
  private inFlightByAsset = new Map<number, Promise<PriceFetchOutcome>>();
  /** Tinyman's map lists every asset, so concurrent loads share one request. */
  private tinymanInFlight: Promise<SourcePrices> | null = null;
  /** Bumped by clearCache() so a fetch started before it cannot write back. */
  private cacheGeneration = 0;

  private constructor() {
    this.config = {
      baseUrl: NETWORK_REGISTRY.find(
        (cfg) => cfg.capabilities.pricing?.provider === 'pera'
      )!.capabilities.pricing!.apiUrl,
      timeout: 4000,
      retryAttempts: 2,
      retryDelay: 500,
      cacheDuration: 5 * 60 * 1000, // 5 minutes
    };
  }

  static getInstance(): AlgorandPriceService {
    if (!AlgorandPriceService.instance) {
      AlgorandPriceService.instance = new AlgorandPriceService();
    }
    return AlgorandPriceService.instance;
  }

  async getAlgoPrice(): Promise<number> {
    try {
      const prices = await this.getAssetPrices([0]); // ALGO is asset ID 0
      return prices.get(0) || 0;
    } catch (error) {
      console.warn('Failed to fetch ALGO price:', error);
      return this.cachedPrices.get(0)?.price || 0;
    }
  }

  async getAssetPrices(assetIds: number[]): Promise<Map<number, number>> {
    const requested = Array.from(new Set(assetIds));
    const results = new Map<number, number>();
    const now = Date.now();

    // Partition the request: fresh cache hits are answered immediately, ids
    // already being fetched are joined, and only the genuine remainder goes
    // out, in batches Pera accepts.
    const joined = new Map<number, Promise<PriceFetchOutcome>>();
    const toFetch = new Set<number>();

    for (const id of requested) {
      if (this.isEntryFresh(id, now)) {
        // Non-null: isEntryFresh only returns true when the entry exists.
        results.set(id, this.cachedPrices.get(id)!.price);
        continue;
      }

      const inFlight = this.inFlightByAsset.get(id);
      if (inFlight) {
        joined.set(id, inFlight);
        continue;
      }

      toFetch.add(id);
    }

    if (toFetch.size === 0 && joined.size === 0) {
      return results;
    }

    if (toFetch.size > 0 && shouldSkipForOffline('algorand-price')) {
      // TASK-191: offline → skip the ladders instead of burning every attempt
      // and its backoff. The outcome is the one an exhausted ladder gives, so
      // every caller applies the retained stale-price fallback.
      for (const id of toFetch) joined.set(id, OFFLINE_OUTCOME);
    } else if (toFetch.size > 0) {
      // ALGO (asset ID 0) rides along with any outbound request, as before —
      // but only when a request is going out anyway, and only if it is not
      // already fresh or in flight.
      if (!this.isEntryFresh(0, now) && !this.inFlightByAsset.has(0)) {
        toFetch.add(0);
      }

      const tinyman = this.getTinymanPrices();
      const start = (ids: number[], request: Promise<PriceFetchOutcome>) => {
        for (const id of ids) {
          this.inFlightByAsset.set(id, request);
          joined.set(id, request);
        }

        // Release every slot this request claimed once it settles — a failed
        // fetch must not wedge them. Identity-checked so a later request for
        // the same id is never cleared by an earlier one.
        // `fetchAndCachePrices` never rejects, so neither does this chain.
        void request.finally(() => {
          for (const id of ids) {
            if (this.inFlightByAsset.get(id) === request) {
              this.inFlightByAsset.delete(id);
            }
          }
        });
      };

      // Pera does not know ALGO.
      if (toFetch.delete(0)) {
        start(
          [0],
          this.fetchAndCachePrices([0], tinyman, () =>
            this.fetchDefiLlamaPrices()
          )
        );
      }

      const assetIds = Array.from(toFetch);
      for (let i = 0; i < assetIds.length; i += MAX_IDS_PER_REQUEST) {
        const batch = assetIds.slice(i, i + MAX_IDS_PER_REQUEST);
        start(
          batch,
          this.fetchAndCachePrices(
            batch,
            this.fetchPeraPrices(batch),
            () => tinyman
          )
        );
      }
    }

    // Await each distinct request exactly once, then resolve every outstanding
    // id against the outcome of the request that owned it.
    const pending = new Set<Promise<PriceFetchOutcome>>(joined.values());
    const settled = new Map<Promise<PriceFetchOutcome>, PriceFetchOutcome>(
      await Promise.all(
        Array.from(pending).map(
          async (promise) => [promise, await promise] as const
        )
      )
    );

    for (const id of requested) {
      if (results.has(id)) continue;

      const source = joined.get(id);
      const outcome = source ? settled.get(source) : undefined;

      const price = outcome?.prices.get(id);
      if (price !== undefined) {
        results.set(id, price);
        continue;
      }

      // Stale fallback: a source failed, so serve the retained (expired) entry
      // rather than dropping the asset from the portfolio.
      if (outcome?.failed) {
        const stale = this.cachedPrices.get(id);
        if (stale) {
          results.set(id, stale.price);
        }
      }
    }

    return results;
  }

  /**
   * Prices the ids from `primary`, asks `fallback` only if one of them is still
   * without a price, and writes each result into the cache with its OWN
   * timestamp. Never rejects: failures are reported via `failed` so every
   * joined caller can apply its own stale fallback.
   */
  private async fetchAndCachePrices(
    assetIds: number[],
    primary: Promise<SourcePrices>,
    fallback: () => Promise<SourcePrices>
  ): Promise<PriceFetchOutcome> {
    const generation = this.cacheGeneration;

    const answers = [await primary];
    if (assetIds.some((id) => !answers[0]?.has(id))) {
      answers.push(await fallback());
    }
    const failed = answers.includes(null);

    const prices = new Map<number, number>();
    const timestamp = Date.now();
    for (const id of assetIds) {
      const price = answers.find((answer) => answer?.has(id))?.get(id);
      if (price === undefined && failed) continue;
      // With every source answered, 0 records that the asset has no price, so
      // it is not asked for again until the entry expires.
      prices.set(id, price ?? 0);
      // A clearCache() during the fetch bumps the generation; the callers
      // that asked for these prices still get them, but they must not
      // repopulate the cache that was just dropped.
      if (this.cacheGeneration === generation) {
        this.cachedPrices.set(id, { price: price ?? 0, timestamp });
      }
    }
    this.evictOldestBeyondLimit();

    return { prices, failed };
  }

  private fetchPeraPrices(assetIds: number[]): Promise<SourcePrices> {
    const url = `${this.config.baseUrl}/assets/?asset_ids=${assetIds.join(',')}`;
    return this.fetchPrices('Pera', url, (body) => {
      if (!isObject(body) || !Array.isArray(body.results)) return null;
      const prices = new Map<number, number>();
      for (const asset of body.results) {
        addUsablePrice(prices, asset?.asset_id, asset?.usd_value);
      }
      return prices;
    });
  }

  private getTinymanPrices(): Promise<SourcePrices> {
    if (this.tinymanInFlight) return this.tinymanInFlight;

    const request = this.fetchPrices('Tinyman', TINYMAN_PRICES_URL, (body) => {
      if (!isObject(body)) return null;
      const prices = new Map<number, number>();
      for (const [id, asset] of Object.entries(body)) {
        if (isObject(asset)) addUsablePrice(prices, Number(id), asset.price);
      }
      return prices;
    });
    this.tinymanInFlight = request;
    void request.finally(() => {
      if (this.tinymanInFlight === request) this.tinymanInFlight = null;
    });
    return request;
  }

  private fetchDefiLlamaPrices(): Promise<SourcePrices> {
    return this.fetchPrices(
      'DefiLlama',
      DEFILLAMA_ALGO_URL,
      (body) => {
        if (!isObject(body) || !isObject(body.coins)) return null;
        const prices = new Map<number, number>();
        const algo = body.coins[DEFILLAMA_ALGO_ID];
        if (isObject(algo)) addUsablePrice(prices, 0, algo.price);
        return prices;
      },
      1
    );
  }

  /** Asks one source. Never rejects: any failure is logged and gives null. */
  private async fetchPrices(
    source: string,
    url: string,
    parse: (body: unknown) => SourcePrices,
    attempts = this.config.retryAttempts
  ): Promise<SourcePrices> {
    try {
      const response = await this.fetchWithRetry(url, attempts);
      if (!response.ok) {
        throw new AlgorandPriceError(
          `Failed to fetch asset prices: ${response.statusText}`,
          response.status
        );
      }
      const prices = parse(await response.json());
      if (!prices) throw new AlgorandPriceError('Invalid response format');
      return prices;
    } catch (error) {
      console.warn(`Failed to fetch asset prices from ${source}:`, error);
      return null;
    }
  }

  private async fetchWithRetry(
    url: string,
    attempts: number
  ): Promise<BufferedResponse> {
    let lastError: Error;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        // TASK-440 #9: the deadline covers the body read too.
        return await fetchBuffered(
          url,
          {
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
          },
          this.config.timeout
        );
      } catch (error) {
        lastError =
          error instanceof Error ? error : new Error('Unknown fetch error');

        if (attempt < attempts) {
          console.warn(
            `Algorand price API attempt ${attempt} failed, retrying in ${this.config.retryDelay}ms:`,
            lastError.message
          );
          await this.sleep(this.config.retryDelay * attempt); // Exponential backoff
        }
      }
    }

    // TASK-41 (DR-6): only transport failures reach here (a non-OK response is
    // returned, not thrown), so there is no status — but the code and the
    // originating error must survive for the error-mapper.
    throw new AlgorandPriceError(
      `All ${attempts} attempts failed. Last error: ${lastError!.message}`,
      undefined,
      'NETWORK_ERROR',
      lastError!
    );
  }

  /**
   * Freshness is evaluated PER ENTRY. An expired entry is not a hit — its asset
   * joins the refetch — but it is deliberately retained so the stale-fallback
   * path above still has something to serve when that refetch fails.
   */
  private isEntryFresh(assetId: number, now: number): boolean {
    const entry = this.cachedPrices.get(assetId);
    if (!entry) return false;
    return now - entry.timestamp < this.config.cacheDuration;
  }

  /**
   * Memory bound only — drops the oldest entries once the map exceeds
   * MAX_CACHED_ASSETS. Never called from a freshness check.
   */
  private evictOldestBeyondLimit(): void {
    if (this.cachedPrices.size <= MAX_CACHED_ASSETS) return;

    const byAge = Array.from(this.cachedPrices.entries()).sort(
      (a, b) => a[1].timestamp - b[1].timestamp
    );
    const excess = this.cachedPrices.size - MAX_CACHED_ASSETS;
    for (let i = 0; i < excess; i++) {
      this.cachedPrices.delete(byAge[i][0]);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  updateConfig(newConfig: Partial<AlgorandPriceConfig>): void {
    this.config = { ...this.config, ...newConfig };
  }

  getConfig(): AlgorandPriceConfig {
    return { ...this.config };
  }

  clearCache(): void {
    this.cachedPrices.clear();
    // Abandon in-flight requests too: a later caller must not join a request
    // that predates the clear, and that request must not repopulate the cache.
    this.cacheGeneration++;
    this.inFlightByAsset.clear();
    this.tinymanInFlight = null;
  }

  formatUsdValue(algoAmount: number | bigint, pricePerAlgo?: number): string {
    const price = pricePerAlgo || (this.cachedPrices.get(0)?.price ?? 0);
    if (price === 0) return '$0.00';

    const amount =
      typeof algoAmount === 'bigint' ? Number(algoAmount) : algoAmount;
    const algoValue = amount / 1_000_000; // Convert microALGO to ALGO
    const usdValue = algoValue * price;

    if (usdValue < 0.01) return '<$0.01';
    return `$${usdValue.toFixed(2)}`;
  }
}

export default AlgorandPriceService.getInstance();
