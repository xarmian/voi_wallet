import { NETWORK_REGISTRY } from '@/services/network/config';
import { shouldSkipForOffline } from '@/services/network/offline';
import { fetchBuffered, BufferedResponse } from '@/utils/fetchBuffered';

// Humble wVOI/aUSDC on Voi quotes USD per VOI with aUSDC valued at $1.
const HUMBLE_WVOI_TOKEN_ID = 390001;
const HUMBLE_AUSDC_TOKEN_ID = 395614;
// Pool ID for the Humble wVOI/aUSDC USD price source.
const HUMBLE_WVOI_AUSDC_POOL_ID = 395553;

export interface VoiMarketData {
  trading_pair_id: number;
  exchange: string;
  pair: string;
  type: string;
  network: string;
  url: string | null;
  pool_url: string | null;
  base_token_id: number;
  quote_token_id: number | null;
  price: number;
  volume_24h: number;
  tvl: number;
  high_24h: number | null;
  low_24h: number | null;
  price_change_24h: number | null;
  price_change_percentage_24h: number | null;
  lastUpdated: string;
}

export interface VoiPriceAggregates {
  totalVolume: number;
  totalTvl: number;
  weightedAveragePrice: number;
}

export interface VoiCirculatingSupply {
  circulatingSupply: number;
  percentDistributed: number;
}

export interface VoiPriceResponse {
  marketData: VoiMarketData[];
  aggregates: VoiPriceAggregates;
  circulatingSupply: VoiCirculatingSupply;
}

export interface VoiPriceConfig {
  baseUrl: string;
  timeout: number;
  retryAttempts: number;
  retryDelay: number;
  cacheDuration: number; // in milliseconds
}

export class VoiPriceError extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: string,
    /** TASK-41: originating error, preserved across retry-loop rebuilds. */
    cause?: unknown
  ) {
    super(message);
    this.name = 'VoiPriceError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

interface CachedPrice {
  price: number;
  timestamp: number;
}

export class VoiPriceService {
  private static instance: VoiPriceService;
  private config: VoiPriceConfig;
  private cachedPrice: CachedPrice | null = null;
  /**
   * TASK-189: shared in-flight promise for `getVoiPrice`.
   *
   * `getVoiPrice` takes no arguments, so every concurrent caller wants the same
   * value and a single shared promise is the correct dedup key (unlike
   * AlgorandPriceService, which is keyed per asset id). Without it, N callers
   * past the TTL — e.g. refreshAllBalances fanning out over N accounts — each
   * launch their own fetch, each with up to `retryAttempts` attempts.
   *
   * Mirrors the `balanceLoadsInFlight` shape in walletStore, including the
   * `finally` cleanup so a failed fetch never wedges the slot.
   */
  private priceInFlight: Promise<number> | null = null;
  /** Bumped by clearCache() so a fetch started before it cannot write back. */
  private cacheGeneration = 0;

  private constructor() {
    this.config = {
      baseUrl: NETWORK_REGISTRY.find(
        (cfg) => cfg.capabilities.pricing?.provider === 'voirewards'
      )!.capabilities.pricing!.apiUrl,
      timeout: 10000,
      retryAttempts: 3,
      retryDelay: 1000,
      cacheDuration: 5 * 60 * 1000, // 5 minutes
    };
  }

  static getInstance(): VoiPriceService {
    if (!VoiPriceService.instance) {
      VoiPriceService.instance = new VoiPriceService();
    }
    return VoiPriceService.instance;
  }

  async getVoiPrice(): Promise<number> {
    // Check cache first
    if (this.cachedPrice && this.isCacheValid()) {
      return this.cachedPrice.price;
    }

    // Join the in-flight fetch rather than starting a second retry ladder.
    if (this.priceInFlight) {
      return this.priceInFlight;
    }

    // The request absorbs its own failures (stale-then-zero fallback) so every
    // joiner observes the same resolved value and no joiner sees a rejection.
    const generation = this.cacheGeneration;
    const request: Promise<number> = (async () => {
      try {
        const response = await this.fetchVoiMarketData();
        const pool = response.marketData.find(
          (row) =>
            row.exchange?.toLowerCase() === 'humble' &&
            row.network?.toLowerCase() === 'voi' &&
            row.trading_pair_id === HUMBLE_WVOI_AUSDC_POOL_ID &&
            row.base_token_id === HUMBLE_WVOI_TOKEN_ID &&
            row.quote_token_id === HUMBLE_AUSDC_TOKEN_ID
        );
        const price = pool?.price;
        if (
          typeof price !== 'number' ||
          !Number.isFinite(price) ||
          price <= 0
        ) {
          throw new VoiPriceError('Missing or invalid Humble wVOI/aUSDC price');
        }

        // Cache the price — unless clearCache() ran while this was in flight,
        // in which case the callers still get the price but the cache stays
        // dropped as they asked.
        if (this.cacheGeneration === generation) {
          this.cachedPrice = {
            price,
            timestamp: Date.now(),
          };
        }

        return price;
      } catch (error) {
        console.warn('Failed to fetch VOI price:', error);

        // Return cached price if available, even if stale
        if (this.cachedPrice) {
          return this.cachedPrice.price;
        }

        // Default fallback price
        return 0;
      }
    })();

    this.priceInFlight = request;

    // Always release the slot once settled — a failed fetch must not wedge it.
    // Identity-checked so a later request is never cleared by an earlier one.
    // `request` absorbs its own errors, so this chain can never reject.
    void request.finally(() => {
      if (this.priceInFlight === request) {
        this.priceInFlight = null;
      }
    });

    return request;
  }

  async getVoiMarketData(): Promise<VoiPriceResponse> {
    try {
      return await this.fetchVoiMarketData();
    } catch (error) {
      console.error('Failed to fetch VOI market data:', error);
      throw error;
    }
  }

  private async fetchVoiMarketData(): Promise<VoiPriceResponse> {
    const url = `${this.config.baseUrl}/markets?token=VOI`;

    try {
      const response = await this.fetchWithRetry(url);

      if (!response.ok) {
        throw new VoiPriceError(
          `Failed to fetch VOI price: ${response.statusText}`,
          response.status
        );
      }

      const data: VoiPriceResponse = await response.json();

      if (!Array.isArray(data.marketData)) {
        throw new VoiPriceError('Invalid response format from VOI price API');
      }

      return data;
    } catch (error) {
      if (error instanceof VoiPriceError) {
        throw error;
      }

      throw new VoiPriceError(
        `Network error: ${error instanceof Error ? error.message : 'Unknown error'}`,
        undefined,
        'NETWORK_ERROR',
        error
      );
    }
  }

  private async fetchWithRetry(url: string): Promise<BufferedResponse> {
    // TASK-191: offline → skip the ladder instead of burning every attempt and
    // its backoff. Same error shape the exhausted ladder throws, so the
    // existing fallback (cached-but-stale price, else 0) applies unchanged.
    if (shouldSkipForOffline('voi-price')) {
      throw new VoiPriceError(
        'Offline: skipped request without attempting the network',
        undefined,
        'NETWORK_ERROR'
      );
    }

    let lastError: Error;

    for (let attempt = 1; attempt <= this.config.retryAttempts; attempt++) {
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

        if (attempt < this.config.retryAttempts) {
          console.warn(
            `VOI price API attempt ${attempt} failed, retrying in ${this.config.retryDelay}ms:`,
            lastError.message
          );
          await this.sleep(this.config.retryDelay * attempt); // Exponential backoff
        }
      }
    }

    // TASK-41 (DR-6): only transport failures reach here (a non-OK response is
    // returned, not thrown), so there is no status — but the code and the
    // originating error must survive for the error-mapper.
    throw new VoiPriceError(
      `All ${this.config.retryAttempts} attempts failed. Last error: ${lastError!.message}`,
      undefined,
      'NETWORK_ERROR',
      lastError!
    );
  }

  private isCacheValid(): boolean {
    if (!this.cachedPrice) return false;
    return Date.now() - this.cachedPrice.timestamp < this.config.cacheDuration;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  updateConfig(newConfig: Partial<VoiPriceConfig>): void {
    this.config = { ...this.config, ...newConfig };
  }

  getConfig(): VoiPriceConfig {
    return { ...this.config };
  }

  clearCache(): void {
    this.cachedPrice = null;
    // Abandon the in-flight request too: a later caller must not join a request
    // that predates the clear, and that request must not repopulate the cache.
    this.cacheGeneration++;
    this.priceInFlight = null;
  }

  formatUsdValue(voiAmount: number | bigint, pricePerVoi?: number): string {
    const price = pricePerVoi || (this.cachedPrice?.price ?? 0);
    if (price === 0) return '$0.00';

    const amount =
      typeof voiAmount === 'bigint' ? Number(voiAmount) : voiAmount;
    const voiValue = amount / 1_000_000; // Convert microVOI to VOI
    const usdValue = voiValue * price;

    if (usdValue < 0.01) return '<$0.01';
    return `$${usdValue.toFixed(2)}`;
  }
}

export default VoiPriceService.getInstance();
