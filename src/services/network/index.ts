import { Buffer } from 'buffer';
import { ASA_NFT } from '@/constants/nft';
import type { ConfigTransaction } from '@/services/asaNft/standards';
import {
  getPeraAssetMetadata,
  isVerifiedTier,
} from '@/services/assetMetadata/pera';
import { getActiveNetworkId } from './activeNetwork';
import { assetTransfers } from './assetTransfers';
import { withTimeout } from '@/utils/withTimeout';
import { fetchBuffered, type BufferedResponse } from '@/utils/fetchBuffered';
import { getRekeyStatusEpoch } from '@/services/wallet/rekeyStatusInvalidation';
import {
  getRekeyObservation,
  issueRekeyObservation,
  stampRekeyInfo,
} from './rekeyObservation';
import algosdk from 'algosdk';
import {
  AccountBalance,
  AssetBalance,
  AssetVerificationTier,
  AssetParams,
  TransactionInfo,
} from '@/types/wallet';
import {
  NetworkId,
  NetworkConfiguration,
  NetworkStatus,
  NetworkError,
  NetworkIdentityError,
  NetworkFeatures,
  TransactionRejectedError,
  TransactionExpiredError,
  TransactionMaybeSubmittedError,
  TransactionPendingError,
} from '@/types/network';
import {
  findNetworkConfig,
  getNetworkConfig,
  isFeatureAvailable,
  onCustomNetworksChanged,
} from './config';
import { getCustomNetworkTokens } from './customNetworkTokens';
import { fetchNoRedirect, NoRedirectHTTPClient } from './noRedirectFetch';
import { isAlreadySubmittedError } from './alreadySubmitted';
import { findSubmitted } from './submittedTransaction';
import { persistAssetParams, safeAssetText } from './assetParamsStore';
import type { PersistedMap } from '@/utils/persistedMap';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import {
  toAssetSearchResult,
  type AssetSearchResult,
} from './assetSearchResult';
import { MimirApiService, MimirAsset } from '@/services/mimir';
import { usableNativePrice } from '@/utils/fiatValue';
import VoiPriceService from '@/services/price';
import AlgorandPriceService from '@/services/algorand-price';
import {
  redactAddress,
  redactError,
  redactSensitiveForLog,
} from '@/utils/logRedaction';

export { toAssetSearchResult } from './assetSearchResult';
export { NetworkIdentityError } from '@/types/network';
export type { AssetSearchResult } from './assetSearchResult';

type HistoryCursor = { indexer?: string; arc200?: number };

function decodeHistoryCursor(token?: string): HistoryCursor {
  return token ? JSON.parse(token) : { indexer: '', arc200: 0 };
}

function encodeHistoryCursor({
  indexer,
  arc200,
}: HistoryCursor): string | undefined {
  if (!indexer && arc200 === undefined) return undefined;
  return JSON.stringify({ indexer: indexer || undefined, arc200 });
}

// A first balance load waits at most this long for Pera's verified list; badges
// then come from each asset's own Pera lookup.
const PERA_TIERS_WAIT_MS = 4_000;

function peraTiersFor(
  networkId: NetworkId
): Promise<ReadonlyMap<number, AssetVerificationTier> | undefined> | undefined {
  const service = getPeraAssetMetadata(networkId);
  if (!service) return undefined;
  return withTimeout(
    service.getVerifiedTiers(),
    PERA_TIERS_WAIT_MS,
    () => new Error('Pera verified list timed out')
  ).catch(() => undefined);
}

function withPeraTier(
  asset: AssetBalance,
  tier?: AssetVerificationTier
): AssetBalance {
  if (!tier || asset.assetType === 'arc200') return asset;
  return {
    ...asset,
    verificationTier: tier,
    verified: isVerifiedTier(tier) ? 1 : 0,
  };
}

export interface RekeyInfo {
  isRekeyed: boolean;
  authAddress?: string;
  rekeyedAt?: number;
  /**
   * TASK-421 (c): the rekey lookup FAILED and `isRekeyed: false` is only a
   * display fallback. Nothing may persist a metadata change from it.
   */
  unavailable?: boolean;
}

// Resolved shape of `algodClient.accountInformation(address).do()`. Used to pass
// the balance load's already-fetched account response into getPricingData so
// Algorand pricing (which only needs the asset IDs) doesn't re-fetch the same
// address. NOTE: it is deliberately NOT passed to getAccountRekeyInfo, which
// keeps its own independent request for the signing-authority read (DR-1).
type AlgodAccountInfo = Awaited<
  ReturnType<ReturnType<algosdk.Algodv2['accountInformation']>['do']>
>;

// Max concurrent algod getAssetByID lookups when resolving the ASA metadata that
// pages did not give a balance load. Bounded (not unbounded Promise.all) so an
// account holding many ASAs can't fan out and rate-limit the node.
const ASSET_METADATA_CONCURRENCY = 8;

// Holdings per page of details: the most a node gives in one request.
const ASSET_METADATA_PAGE_SIZE = 1_000;

// For all pages of one load together. Half the budget, so that a node that is
// slow with pages, or never ends them, leaves time for lookups on every load.
const ASSET_METADATA_PAGES_BUDGET_MS = 10_000;

// Total wall-clock budget for the ASA metadata pass of ONE balance load
// (TASK-489), pages and lookups together. Past it the in-flight requests are
// aborted, nothing more is dispatched, and the balance publishes with every
// still-unresolved asset omitted and counted, exactly as a failed lookup already
// is. Whatever did resolve is cached, so each refresh gets further. Longer than
// one request timeout (REQUEST_TIMEOUT_MS) so a single slow lookup is not cut
// short by it.
const ASSET_METADATA_BUDGET_MS = 20_000;

// The wait before a load's second partial balance, and before its first one while
// the prices are still loading: they normally come within it, and a list shown
// without values would change its order a moment later. Each later wait is twice
// the last: taking one in redraws the whole token list, which for hundreds of
// tokens every second would keep the screen from answering.
const FIRST_PARTIAL_WAIT_MS = 1_000;

// What a holding resolves to: its balance, null while its details are not
// known, or 'gone' when algod says the asset does not exist. A destroyed asset
// has no units left, so it is not reported as missing.
type ResolvedHolding = AssetBalance | null | 'gone';

const isNotFound = (error: unknown): boolean =>
  (error as { response?: { status?: unknown } } | null)?.response?.status ===
  404;

/** What an account can spend, read from the node alone. */
export interface AccountFunds {
  amount: bigint;
  minBalance: bigint;
  /** The asset asked about: its held amount, or null when it is not held. */
  assetAmount: bigint | null;
}

export interface AccountBalanceOptions {
  /**
   * Called while asset details or prices are still loading, with everything
   * known so far, and again as more arrive. Never called once the load settles,
   * nor when no lookup is needed and the prices come quickly.
   */
  onPartial?: (balance: AccountBalance) => void;
}

// Re-export types for backwards compatibility
export type {
  NetworkConfiguration as NetworkConfig,
  NetworkStatus,
} from '@/types/network';

export class NetworkService {
  private static instances: Map<NetworkId, NetworkService> = new Map();
  private readonly currentNetworkId: NetworkId;
  private algodClient!: algosdk.Algodv2;
  private indexerClient!: algosdk.Indexer;
  private readonly config: NetworkConfiguration;
  private networkStatus: NetworkStatus;
  private mimirService?: MimirApiService;
  private rekeyInfoCache: Map<string, { info: RekeyInfo; timestamp: number }> =
    new Map();
  private rekeyCacheEpoch = getRekeyStatusEpoch();
  private rekeyInfoCacheTTL: number = 10000; // 10 second cache
  // Immutable ASA params belong to this fixed network instance. Keys are
  // strings so uint64 IDs above Number.MAX_SAFE_INTEGER cannot collide.
  private readonly assetParamsCache: Map<string, AssetParams> = new Map();
  private readonly assetParamsStore?: PersistedMap;

  // Each network owns its health TTL cache and in-flight probes.
  private static readonly HEALTH_CHECK_TTL_MS = 5000;
  private healthCheckCache: Map<
    NetworkId,
    { status: NetworkStatus; timestamp: number }
  > = new Map();
  private healthCheckInFlight: Map<NetworkId, Promise<NetworkStatus>> =
    new Map();

  // Incremented for every ACTUAL probe (not cache/in-flight reuse). A probe
  // commits only if it is still the latest issued — so a forced refresh that
  // supersedes an older concurrent probe is never overwritten by that older
  // probe settling later (last-issued wins, not last-settled).
  private healthCheckSeq = 0;

  // A custom network's tokens come from the private token map, never from its
  // config (whose tokens are always empty); a built-in's from its config.
  private readonly algodToken: string;
  private readonly indexerToken: string;

  private constructor(networkId: NetworkId) {
    this.currentNetworkId = networkId;
    this.config = getNetworkConfig(networkId);
    if (this.config.kind === 'custom') {
      const tokens = getCustomNetworkTokens(networkId);
      this.algodToken = tokens.algod;
      this.indexerToken = tokens.indexer;
    } else {
      this.algodToken = this.config.algod.token;
      this.indexerToken = this.config.indexer.token;
    }
    this.assetParamsStore = persistAssetParams(
      this.config,
      this.assetParamsCache
    );
    this.initializeClients();
    this.mimirService = MimirApiService.forNetwork(networkId) ?? undefined;

    this.networkStatus = {
      isConnected: false,
      lastSync: 0,
      algodHeight: 0,
      indexerHealth: false,
      mimirHealth: undefined,
      envoiHealth: undefined,
    };
  }

  static getInstance(id: NetworkId = getActiveNetworkId()): NetworkService {
    let instance = this.instances.get(id);
    // A custom network instance built with tokens since changed (read again
    // after a failed launch read) is rebuilt.
    if (instance && !instance.tokensCurrent()) {
      this.instances.delete(id);
      instance = undefined;
    }
    if (!instance) {
      instance = new NetworkService(id);
      this.instances.set(id, instance);
    }
    return instance;
  }

  /** Forget every network's asset details in memory. */
  static clearAssetParams(): void {
    for (const instance of this.instances.values())
      instance.assetParamsCache.clear();
  }

  private tokensCurrent(): boolean {
    if (this.config.kind !== 'custom') return true;
    const tokens = getCustomNetworkTokens(this.currentNetworkId);
    return (
      tokens.algod === this.algodToken && tokens.indexer === this.indexerToken
    );
  }

  /**
   * Drop cached custom network instances whose config was edited or deleted,
   * so the next getInstance builds one from the new config.
   */
  static evictStaleCustomInstances(): void {
    for (const [id, instance] of this.instances) {
      if (
        instance.config.kind === 'custom' &&
        findNetworkConfig(id) !== instance.config
      )
        this.instances.delete(id);
    }
  }

  private initializeClients(): void {
    if (this.config.kind === 'custom') {
      // A custom network's nodes never redirect the wallet anywhere.
      this.algodClient = new algosdk.Algodv2(
        new NoRedirectHTTPClient(
          'X-Algo-API-Token',
          this.algodToken,
          this.config.algod.url
        ),
        ''
      );
      this.indexerClient = new algosdk.Indexer(
        new NoRedirectHTTPClient(
          'X-Indexer-API-Token',
          this.indexerToken,
          this.config.indexer.url
        )
      );
      return;
    }
    this.algodClient = new algosdk.Algodv2(
      this.algodToken,
      this.config.algod.url,
      this.config.algod.port
    );
    this.indexerClient = new algosdk.Indexer(
      this.indexerToken,
      this.config.indexer.url,
      this.config.indexer.port
    );
  }

  /**
   * Get current network configuration
   */
  getCurrentNetwork(): NetworkConfiguration {
    return { ...this.config };
  }

  /**
   * Get current network ID
   */
  getCurrentNetworkId(): NetworkId {
    return this.currentNetworkId;
  }

  /**
   * Check if a feature is available on current network
   */
  isFeatureAvailable(feature: keyof NetworkFeatures): boolean {
    return isFeatureAvailable(this.currentNetworkId, feature);
  }

  // algod/indexer clients have no built-in timeout/abort (unlike the Mimir
  // service), so a hung/unresponsive node would leave balance spinners stuck
  // and sends hanging. Bound each call so the caller can surface an error and
  // clear loading state. (Promise.race unblocks the awaiter; the socket may
  // linger, but the UI no longer hangs.)
  private static readonly REQUEST_TIMEOUT_MS = 15000;

  private withTimeout<T>(
    promise: Promise<T>,
    label: string,
    timeoutMs: number = NetworkService.REQUEST_TIMEOUT_MS
  ): Promise<T> {
    return withTimeout(
      promise,
      timeoutMs,
      () =>
        new NetworkError(
          `${label} timed out after ${timeoutMs}ms`,
          this.currentNetworkId
        )
    );
  }

  /**
   * Health check with a short-TTL cache + in-flight dedup, keyed by the current
   * NetworkId. Within HEALTH_CHECK_TTL_MS a completed result is reused and
   * concurrent callers share a single in-flight probe, so the cold-boot burst
   * (store init refresh + HomeScreen account load) issues ONE round-trip
   * instead of several. Pass { force: true } to bypass the cache (e.g. an
   * explicit pull-to-refresh that must reflect current connectivity).
   */
  async checkNetworkHealth(options?: {
    force?: boolean;
  }): Promise<NetworkStatus> {
    const networkId = this.currentNetworkId;

    if (!options?.force) {
      const cached = this.healthCheckCache.get(networkId);
      if (
        cached &&
        Date.now() - cached.timestamp < NetworkService.HEALTH_CHECK_TTL_MS
      ) {
        return { ...cached.status };
      }

      const inFlight = this.healthCheckInFlight.get(networkId);
      if (inFlight) {
        return inFlight;
      }
    }

    const seq = ++this.healthCheckSeq;
    const request = (async () => {
      const status = await this.performNetworkHealthCheck();
      // A forced refresh supersedes older probes on this same network.
      if (this.healthCheckSeq === seq) {
        this.networkStatus = status;
        this.healthCheckCache.set(networkId, { status, timestamp: Date.now() });
      }
      return status;
    })();

    this.healthCheckInFlight.set(networkId, request);
    try {
      return await request;
    } finally {
      // Only clear the entry if it is still ours — a concurrent force refresh or
      // another refresh may have replaced it.
      if (this.healthCheckInFlight.get(networkId) === request) {
        this.healthCheckInFlight.delete(networkId);
      }
    }
  }

  // Runs the raw algod/indexer probes and returns the computed status. Pure with
  // respect to instance state: committing to networkStatus/cache is the
  // caller's (checkNetworkHealth) job, gated on the request sequence.
  private async performNetworkHealthCheck(): Promise<NetworkStatus> {
    try {
      const [algodStatus, indexerHealth] = await Promise.allSettled([
        this.withTimeout(this.algodClient.status().do(), 'algod status'),
        this.withTimeout(
          this.indexerClient.makeHealthCheck().do(),
          'indexer health'
        ),
      ]);

      const isAlgodHealthy = algodStatus.status === 'fulfilled';
      const isIndexerHealthy = indexerHealth.status === 'fulfilled';

      return {
        isConnected: isAlgodHealthy && isIndexerHealthy,
        lastSync: Date.now(),
        algodHeight: isAlgodHealthy ? Number(algodStatus.value.lastRound) : 0,
        indexerHealth: isIndexerHealthy,
      };
    } catch (error) {
      console.error('Network health check failed:', redactError(error));
      return {
        isConnected: false,
        lastSync: Date.now(),
        algodHeight: 0,
        indexerHealth: false,
      };
    }
  }

  async getAccountBalance(
    address: string,
    { onPartial }: AccountBalanceOptions = {}
  ): Promise<AccountBalance> {
    const epoch = wipeEpoch();
    const paramsReady = this.assetParamsStore?.ready();
    try {
      if (!algosdk.isValidAddress(address)) {
        throw new Error('Invalid Algorand address');
      }

      // Fetch the account info once and share the single in-flight promise with
      // the PRICING path only — it needs just the asset IDs, so reusing this
      // snapshot removes the redundant accountInformation round-trip it did on
      // Algorand. getAccountRekeyInfo deliberately keeps its OWN independent
      // request (not deduped against this snapshot): its authAddr read feeds
      // canSign/authAddress persisted to wallet metadata and consumed by signing
      // (DR-1), so it must observe the account's authority on its own fetch.
      const accountInfoPromise = this.withTimeout(
        this.algodClient.accountInformation(address).do(),
        'account info'
      );

      // Badges only: the lookups below do not wait for it, the result does.
      let tiers: ReadonlyMap<number, AssetVerificationTier> | undefined;
      const tiersRead = peraTiersFor(this.currentNetworkId)?.then((read) => {
        tiers = read;
      });

      // A slow price source holds back neither the lookups nor the partial
      // balances, only the result. It never rejects.
      let prices:
        Awaited<ReturnType<NetworkService['getPricingData']>> | undefined;
      const pricesRead = this.getPricingData(address, accountInfoPromise).then(
        (read) => {
          prices = read;
        }
      );

      const [accountInfo, mimirAssets, rekeyInfo] = await Promise.allSettled([
        accountInfoPromise,
        this.getMimirAssets(address),
        // TASK-458: always a fresh authority read, so a rekey made outside
        // the wallet shows on the next refresh even inside the 10s cache
        // TTL (Codex pass C #3). The cache still serves signing lookups.
        this.getAccountRekeyInfo(address, false, true),
      ]);

      if (accountInfo.status === 'rejected') {
        throw new Error(`Failed to fetch account info: ${accountInfo.reason}`);
      }

      const account = accountInfo.value;
      const accountAssets = account.assets ?? [];
      if (mimirAssets.status === 'rejected') {
        console.warn('Failed to fetch Mimir assets:', mimirAssets.reason);
      }
      await paramsReady;

      // Asset params are immutable: a known asset needs no lookup.
      const knownHolding = (
        asset: (typeof accountAssets)[number]
      ): AssetBalance | null => {
        const params = this.assetParamsCache.get(String(asset.assetId));
        if (!params) return null;
        return {
          assetId: Number(asset.assetId),
          amount: asset.amount,
          decimals: params.decimals,
          name: params.name,
          unitName: params.unitName,
          assetType: 'asa',
        };
      };

      // The known holdings in holdings order, through the same steps whether or
      // not lookups and prices are still loading.
      const resolvedHoldings: ResolvedHolding[] =
        accountAssets.map(knownHolding);
      const composeBalance = (): AccountBalance => {
        let assets = resolvedHoldings.filter(
          (holding): holding is AssetBalance =>
            holding !== null && holding !== 'gone'
        );
        if (mimirAssets.status === 'fulfilled') {
          assets = this.mergeAssetsWithMimirData(assets, mimirAssets.value);
        }
        if (tiers?.size) {
          const known = tiers;
          assets = assets.map((asset) =>
            withPeraTier(asset, known.get(asset.assetId))
          );
        }
        // Enhance assets with pricing data for Algorand network
        assets = this.enhanceAssetsWithPricing(assets, prices?.assetPrices);
        const unresolvedHoldings = accountAssets
          .filter((_, index) => resolvedHoldings[index] === null)
          .map(({ assetId, amount }) => ({ assetId: Number(assetId), amount }));

        return {
          address,
          amount: account.amount,
          minBalance: account.minBalance,
          assets,
          nativePrice: prices?.nativePrice,
          ...(unresolvedHoldings.length > 0 && {
            unresolvedAssets: unresolvedHoldings.length,
            unresolvedHoldings,
          }),
          ...(mimirAssets.status === 'rejected' && { tokensUnavailable: true }),
          rekeyInfo:
            rekeyInfo.status === 'fulfilled'
              ? rekeyInfo.value
              : { isRekeyed: false, unavailable: true },
        };
      };

      let partialTimer: ReturnType<typeof setTimeout> | undefined;
      let partialWait = FIRST_PARTIAL_WAIT_MS;
      let partialSent = false;
      const sendPartial = () => {
        partialTimer = undefined;
        partialSent = true;
        try {
          onPartial?.(composeBalance());
        } catch (error) {
          console.warn('A partial balance was not taken:', redactError(error));
        }
      };
      const schedulePartial = () => {
        if (!onPartial || partialTimer) return;
        partialTimer = setTimeout(() => {
          partialWait *= 2;
          sendPartial();
        }, partialWait);
      };

      // Pages and lookups are bounded in time and in LIVE requests (TASK-489):
      // each one carries an AbortController (a timed-out request is aborted, not
      // left running), and one budget timer, started by the first request,
      // aborts whatever is still in flight and stops further dispatch.
      const liveLookups = new Set<AbortController>();
      let metadataBudgetSpent = false;
      let metadataBudgetTimer: ReturnType<typeof setTimeout> | undefined;
      let omittedForBudget = 0;
      let learned = false;
      const startMetadataBudget = () => {
        metadataBudgetTimer ??= setTimeout(() => {
          metadataBudgetSpent = true;
          for (const lookup of liveLookups) lookup.abort();
        }, ASSET_METADATA_BUDGET_MS);
      };

      // Only trust a genuine finite non-negative integer decimals. A real
      // 0-decimals ASA returns a DEFINED 0 (preserved), but a fulfilled-yet-
      // malformed response with undefined/invalid decimals must be treated
      // as unresolved — do NOT cache a fabricated 0, which would inflate the
      // displayed balance by 10^N (same financial-correctness class as
      // TASK-52).
      const learnHolding = (
        asset: (typeof accountAssets)[number],
        details:
          { decimals?: unknown; name?: string; unitName?: string } | undefined
      ): AssetBalance | null => {
        const decimals = this.normalizeDecimals(details?.decimals);
        if (decimals === null) return null;
        const params = {
          decimals,
          name: safeAssetText(details?.name),
          unitName: safeAssetText(details?.unitName),
        };
        if (!wipedSince(epoch)) {
          this.assetParamsCache.set(String(asset.assetId), params);
          learned = true;
        }
        return {
          assetId: Number(asset.assetId),
          amount: asset.amount,
          decimals: params.decimals,
          name: params.name,
          unitName: params.unitName,
          assetType: 'asa',
        };
      };

      const missingIndexes = () =>
        [...resolvedHoldings.keys()].filter(
          (index) => resolvedHoldings[index] === null
        );

      // Only the details come from a page: what is held, and how much, stays as
      // the account read gave it. Whatever the pages leave out is looked up.
      const readDetailsInPages = async (): Promise<void> => {
        const missingById = new Map(
          missingIndexes().map((index) => [
            String(accountAssets[index].assetId),
            index,
          ])
        );
        startMetadataBudget();
        const pagesEnd = Date.now() + ASSET_METADATA_PAGES_BUDGET_MS;
        let nextToken: string | undefined;
        do {
          const pageRead = new AbortController();
          liveLookups.add(pageRead);
          try {
            const request = this.algodClient
              .accountAssetsInformation(address)
              .limit(ASSET_METADATA_PAGE_SIZE);
            const page = await this.withTimeout(
              (nextToken ? request.next(nextToken) : request).do(undefined, {
                signal: pageRead.signal,
              }),
              'asset details page',
              pagesEnd - Date.now()
            );
            const holdings = page.assetHoldings ?? [];
            const missingBefore = missingById.size;
            for (const { assetHolding, assetParams } of holdings) {
              const id = String(assetHolding.assetId);
              const index = missingById.get(id);
              if (index === undefined) continue;
              const holding = learnHolding(accountAssets[index], assetParams);
              if (!holding) continue;
              resolvedHoldings[index] = holding;
              missingById.delete(id);
            }
            if (missingById.size < missingBefore) schedulePartial();
            nextToken =
              holdings.length > 0 && page.nextToken !== nextToken
                ? page.nextToken
                : undefined;
          } catch (error) {
            console.warn(
              'Failed to read asset details in pages:',
              redactError(error)
            );
            return;
          } finally {
            pageRead.abort();
            liveLookups.delete(pageRead);
          }
        } while (nextToken && missingById.size > 0 && Date.now() < pagesEnd);
      };

      // Resolve a holding whose params are not cached: fetch them and populate
      // this network's cache, or leave it null to omit it.
      const resolveAssetBalance = async (
        asset: (typeof accountAssets)[number]
      ): Promise<ResolvedHolding> => {
        const assetId = Number(asset.assetId);

        // Another load may have learned it meanwhile.
        const known = knownHolding(asset);
        if (known) return known;

        if (metadataBudgetSpent) {
          omittedForBudget += 1;
          return null;
        }
        startMetadataBudget();

        const lookup = new AbortController();
        liveLookups.add(lookup);
        try {
          const assetInfo = await this.withTimeout(
            this.algodClient
              .getAssetByID(assetId)
              .do(undefined, { signal: lookup.signal }),
            `asset ${assetId}`
          );
          const holding = learnHolding(asset, assetInfo.params);
          if (!holding) {
            console.warn(
              `Omitting asset ${asset.assetId}: algod returned no usable decimals`,
              assetInfo.params?.decimals
            );
          }
          return holding;
        } catch (assetError) {
          console.warn(
            `Failed to fetch asset info for ${asset.assetId}:`,
            assetError
          );
          if (isNotFound(assetError)) return 'gone';
          // Never fall back to decimals: 0 for an unknown asset — that would
          // display a 10^N x inflated balance. Omit the asset until a later
          // refresh can resolve its real params.
          return null;
        } finally {
          // A timed-out lookup keeps running unless it is aborted; abort is a
          // no-op for one that already settled.
          lookup.abort();
          liveLookups.delete(lookup);
        }
      };

      // Resolve what is missing: in pages first when that takes fewer requests
      // in a row, then with a pool of ASSET_METADATA_CONCURRENCY workers so
      // lookups run in parallel without fanning out to all N at once
      // (which could rate-limit the node). Each holding is isolated — a
      // rejected lookup resolves to null and only omits that one asset — and
      // output order matches the holdings order. Because every lookup is
      // aborted when it times out or the budget runs out, the cap holds for
      // LIVE requests, not just dispatches.
      let missing = missingIndexes();
      let nextMissing = 0;
      const worker = async (): Promise<void> => {
        while (nextMissing < missing.length) {
          const index = missing[nextMissing++];
          const holding = await resolveAssetBalance(accountAssets[index]);
          resolvedHoldings[index] = holding;
          if (holding !== null) schedulePartial();
        }
      };
      let lookingUp = missing.length > 0;
      if (!prices) {
        schedulePartial();
        void pricesRead.then(() => {
          // With no lookup running the result follows at once.
          if (!lookingUp) return;
          if (partialSent) {
            schedulePartial();
          } else {
            clearTimeout(partialTimer);
            sendPartial();
          }
        });
      } else if (lookingUp) {
        sendPartial();
      }
      try {
        try {
          if (
            Math.ceil(accountAssets.length / ASSET_METADATA_PAGE_SIZE) <
            Math.ceil(missing.length / ASSET_METADATA_CONCURRENCY)
          ) {
            await readDetailsInPages();
            missing = missingIndexes();
          }
          await Promise.all(
            Array.from(
              { length: Math.min(ASSET_METADATA_CONCURRENCY, missing.length) },
              worker
            )
          );
        } finally {
          lookingUp = false;
          clearTimeout(metadataBudgetTimer);
          if (learned) void this.assetParamsStore?.save();
        }
        await tiersRead;
        await pricesRead;
      } finally {
        clearTimeout(partialTimer);
      }
      if (metadataBudgetSpent) {
        console.warn(
          `Asset metadata budget (${ASSET_METADATA_BUDGET_MS}ms) spent for ${redactAddress(address)}; ` +
            `publishing without the assets that did not resolve (${omittedForBudget} never asked), ` +
            'which a later refresh retries'
        );
      }

      return composeBalance();
    } catch (error) {
      console.error('Failed to fetch account balance:', redactError(error));
      throw new Error(
        `Failed to fetch balance: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /** One algod read within the request deadline; a late one is aborted. */
  private async boundedRead<T>(
    request: {
      do(
        headers?: Record<string, string>,
        options?: Record<string, unknown>
      ): Promise<T>;
    },
    label: string
  ): Promise<T> {
    const controller = new AbortController();
    try {
      return await this.withTimeout(
        request.do(undefined, { signal: controller.signal }),
        label
      );
    } catch (error) {
      controller.abort();
      throw error;
    }
  }

  /**
   * The native figures of an account and, given an asset id, how much of that
   * ASA it holds. getAccountBalance omits a held asset whose details have not
   * loaded, so its list can't show that an asset is not held; this can. A read
   * that fails throws.
   */
  async getAccountFunds(
    address: string,
    assetId?: number | bigint
  ): Promise<AccountFunds> {
    if (!algosdk.isValidAddress(address)) {
      throw new Error('Invalid Algorand address');
    }
    const account = await this.boundedRead(
      this.algodClient.accountInformation(address),
      'account funds'
    );
    // Ids are uint64: compared as strings, a large one is never rounded.
    const holding =
      assetId === undefined
        ? undefined
        : account.assets?.find(
            (asset) => String(asset.assetId) === String(assetId)
          );
    return {
      amount: account.amount,
      minBalance: account.minBalance,
      assetAmount: holding?.amount ?? null,
    };
  }

  /**
   * Whether an account can receive an ASA. False only when the node says so; a
   * read that fails throws.
   */
  async isOptedIn(address: string, assetId: number | bigint): Promise<boolean> {
    if (!algosdk.isValidAddress(address)) {
      throw new Error('Invalid Algorand address');
    }
    try {
      const { assetHolding } = await this.boundedRead(
        this.algodClient.accountAssetInformation(address, assetId),
        `opt-in to asset ${assetId}`
      );
      // An asset's creator that opted out gets an answer too, with only the
      // asset it created in it.
      return !!assetHolding;
    } catch (error) {
      // The answer for an asset the account doesn't hold, and for an account
      // with nothing in it.
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  /**
   * Coerce a decimals value read from an external source (algod/Mimir) into a
   * trustworthy integer. Returns null for anything that isn't a genuine,
   * finite, non-negative integer so callers can omit the asset instead of
   * guessing — a fabricated 0 would inflate a displayed balance by 10^N. A
   * real `decimals: 0` is preserved.
   *
   * Decimals legitimately only ever arrives as a `number` (Mimir) or
   * `number | bigint` (algosdk), so only those types are accepted. Strings,
   * booleans, and empty/whitespace values are rejected — `Number('')`,
   * `Number('  ')`, `Number(false)`, `Number([])` all coerce to a deceptive 0.
   */
  private normalizeDecimals(value: unknown): number | null {
    let n: number;
    if (typeof value === 'number') {
      n = value;
    } else if (typeof value === 'bigint') {
      n = Number(value);
    } else {
      return null;
    }
    if (!Number.isInteger(n) || n < 0) {
      return null;
    }
    return n;
  }

  /**
   * Parse an ARC-200 balance read from the indexer (Mimir returns it as a
   * string) into a trustworthy base-unit amount. A negative or fractional
   * balance cannot be a holding (the indexer can report the mint source
   * negative), so this returns null and callers omit the asset rather than
   * show it or sum it into a total. Missing/empty maps to 0n. Never throws.
   */
  private parseArc200Balance(value: unknown): bigint | null {
    if (value === undefined || value === null || value === '') {
      return 0n;
    }
    if (typeof value === 'string') {
      return /^\d+$/.test(value) ? BigInt(value) : null;
    }
    if (typeof value === 'number') {
      return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
    }
    if (typeof value === 'bigint') {
      return value >= 0n ? value : null;
    }
    return null;
  }

  /**
   * Targeted balance lookup for a single asset (used by the send flow's asset
   * picker). Unlike getAccountBalance, this resolves only the requested asset
   * and skips the heavy parts of that pipeline — pricing, rekey info, and the
   * sequential per-holding metadata loop.
   *
   * ARC-200 discovery is retained via Mimir (checked first), so unmapped
   * ARC-200 assets still resolve; an ASA fallback uses algod holdings as the
   * source of truth. `assetId` is an ASA asset ID or an ARC-200 contract ID.
   * The native token (assetId 0) is intentionally not handled here — callers
   * resolve it separately. Returns null when the account doesn't hold it (or
   * when its decimals can't be resolved, to avoid displaying an inflated
   * balance).
   */
  async getSingleAssetBalance(
    address: string,
    assetId: number
  ): Promise<AssetBalance | null> {
    if (!algosdk.isValidAddress(address)) {
      throw new Error('Invalid Algorand address');
    }
    if (!assetId) {
      return null;
    }

    // ARC-200 tokens live only in Mimir, so check there first — this is what
    // keeps unmapped ARC-200 assets discoverable (parity with
    // getAccountBalance -> mergeAssetsWithMimirData). getMimirAssets returns []
    // on a network without Mimir, so ASAs still resolve below. A failed read
    // rejects: "not held" would be a guess.
    const mimirAssets = await this.getMimirAssets(address);
    const arc200Match = mimirAssets.find(
      (m) => m.assetType === 'arc200' && m.contractId === assetId
    );
    if (arc200Match) {
      const decimals = this.normalizeDecimals(arc200Match.decimals);
      if (decimals === null) {
        // Can't trust the magnitude without real decimals — omit rather than
        // risk showing an inflated balance.
        return null;
      }
      const amount = this.parseArc200Balance(arc200Match.balance);
      if (amount === null) {
        // A negative or malformed balance cannot be a holding — omit it.
        console.warn(
          `Omitting ARC-200 ${arc200Match.contractId}: unusable balance`
        );
        return null;
      }
      return {
        assetId: arc200Match.contractId,
        amount,
        decimals,
        name: arc200Match.name,
        symbol: arc200Match.symbol,
        imageUrl: arc200Match.imageUrl,
        usdValue: arc200Match.usdValue,
        verified: arc200Match.verified,
        assetType: 'arc200',
        contractId: arc200Match.contractId,
      };
    }

    // Otherwise treat it as an ASA: algod holdings are the source of truth for
    // whether the account actually holds it (mirrors mergeAssetsWithMimirData,
    // which only surfaces ASAs present in the algod holdings).
    const [accountInfo, tiers] = await Promise.all([
      this.withTimeout(
        this.algodClient.accountInformation(address).do(),
        'account info'
      ),
      peraTiersFor(this.currentNetworkId),
    ]);
    // algosdk v3 exposes `assetId` (a uint64 bigint); compare as strings so
    // large IDs aren't collapsed by a lossy Number() cast.
    const holding = accountInfo.assets?.find(
      (a: any) => String(a.assetId) === String(assetId)
    );
    if (!holding) {
      return null;
    }

    // getAssetInfo returns null on a 404 (asset genuinely doesn't exist) but
    // THROWS on timeout/other transient errors. Distinguish them: a transient
    // failure should tolerate a Mimir fallback, but a genuine not-found must
    // NOT be papered over with stale Mimir ASA metadata.
    let assetInfo: any = null;
    let assetInfoThrew = false;
    try {
      assetInfo = await this.getAssetInfo(assetId);
    } catch (error) {
      console.warn(`Failed to fetch asset info for ${assetId}:`, error);
      assetInfoThrew = true;
    }

    // Genuine null (not a thrown error) = algod says this ASA doesn't exist.
    // Report not-found rather than substituting Mimir data for a nonexistent
    // asset. (ARC-200 discovery above is Mimir-first and unaffected.)
    if (!assetInfoThrew && assetInfo === null) {
      return null;
    }

    const mimirMeta = mimirAssets.find(
      (m) => m.assetType === 'asa' && m.contractId === assetId
    );

    // `decimals` is a REQUIRED ASA param, so treat "genuinely present" and
    // "absent" differently: 0 is a legitimate value, but a `?? 0` default
    // would fabricate a 0 for a missing/failed response and silently inflate
    // the displayed balance by 10^N. algod is authoritative when it's
    // reachable — trust its decimals (0 included). Only when the algod lookup
    // THREW (transient/unreachable) do we fall back to Mimir; a reachable algod
    // that returned unusable params must NOT be papered over with (possibly
    // stale) Mimir decimals. If neither resolves it, return null.
    const algodDecimals = this.normalizeDecimals(assetInfo?.params?.decimals);
    const decimals =
      algodDecimals ??
      (assetInfoThrew ? this.normalizeDecimals(mimirMeta?.decimals) : null);
    if (decimals === null) {
      // Never guess decimals: 0 — that would show a 10^N-inflated balance.
      // Omit the asset until a later refresh can resolve its real params.
      return null;
    }

    return withPeraTier(
      {
        assetId,
        amount: holding.amount,
        decimals,
        name: safeAssetText(assetInfo?.params?.name) ?? mimirMeta?.name,
        unitName: safeAssetText(assetInfo?.params?.unitName),
        symbol: mimirMeta?.symbol,
        imageUrl: mimirMeta?.imageUrl,
        usdValue: mimirMeta?.usdValue,
        verified: mimirMeta?.verified,
        assetType: 'asa',
        contractId: mimirMeta?.contractId,
      },
      tiers?.get(assetId)
    );
  }

  private async getMimirAssets(address: string): Promise<MimirAsset[]> {
    // A failed read rejects; only a network without Mimir has no answer to give.
    if (!this.mimirService) return [];
    return this.mimirService.getAllAccountAssets(address);
  }

  private async getPricingData(
    address: string,
    prefetchedAccountInfo?: Promise<AlgodAccountInfo>
  ): Promise<{ nativePrice?: number; assetPrices?: Map<number, number> }> {
    if (!this.isFeatureAvailable('pricing')) {
      return {};
    }

    try {
      if (this.config.capabilities.pricing?.provider === 'voirewards') {
        // For Voi, just get the native VOI price
        const nativePrice = await VoiPriceService.getVoiPrice();
        return { nativePrice: usableNativePrice(nativePrice) };
      } else if (this.config.capabilities.pricing?.provider === 'pera') {
        // For Algorand, get prices for ALGO and all user's assets. Reuse the
        // caller's in-flight account request when provided so this path doesn't
        // issue a duplicate accountInformation call for the same address; fall
        // back to a bounded fetch when called standalone (TASK-448).
        const accountInfo = await (prefetchedAccountInfo ??
          this.withTimeout(
            this.algodClient.accountInformation(address).do(),
            'pricing account info'
          ));
        const assetIds: number[] = [0]; // Always include ALGO (asset ID 0)

        // Collect all asset IDs from user's assets
        if (accountInfo.assets) {
          accountInfo.assets.forEach((asset: any) => {
            assetIds.push(Number(asset.assetId));
          });
        }

        // Fetch prices for ALGO and all user assets
        const assetPrices = await AlgorandPriceService.getAssetPrices(assetIds);
        return {
          nativePrice: usableNativePrice(assetPrices.get(0)),
          assetPrices,
        };
      }

      return {};
    } catch (error) {
      console.warn('Failed to fetch pricing data:', error);
      return {};
    }
  }

  private mergeAssetsWithMimirData(
    algodAssets: AssetBalance[],
    mimirAssets: MimirAsset[]
  ): AssetBalance[] {
    // Create a map of Mimir assets by contract ID for ARC-200 and asset ID for ASAs
    const mimirAssetMap = new Map<number, MimirAsset>();
    const mimirArc200Assets: MimirAsset[] = [];

    mimirAssets.forEach((mimirAsset) => {
      if (mimirAsset.assetType === 'arc200') {
        mimirArc200Assets.push(mimirAsset);
      } else {
        // For ASAs, use contractId as the asset ID
        mimirAssetMap.set(mimirAsset.contractId, mimirAsset);
      }
    });

    // Enhance algod assets with Mimir data
    const enhancedAssets = algodAssets.map((algodAsset) => {
      const mimirData = mimirAssetMap.get(algodAsset.assetId);
      if (mimirData) {
        return {
          ...algodAsset,
          symbol: mimirData.symbol,
          imageUrl: mimirData.imageUrl,
          usdValue: mimirData.usdValue,
          verified: mimirData.verified,
          assetType: 'asa' as const,
          contractId: mimirData.contractId,
        };
      }
      return algodAsset;
    });

    // Add ARC-200 assets that don't exist in algod. An entry whose decimals or
    // balance can't be trusted is omitted rather than shown or summed.
    const arc200Assets: AssetBalance[] = [];
    for (const mimirAsset of mimirArc200Assets) {
      const decimals = this.normalizeDecimals(mimirAsset.decimals);
      const amount = this.parseArc200Balance(mimirAsset.balance);
      if (decimals === null || amount === null) {
        const fields = [
          decimals === null ? 'decimals' : null,
          amount === null ? 'balance' : null,
        ]
          .filter(Boolean)
          .join(' and ');
        console.warn(
          `Omitting ARC-200 ${mimirAsset.contractId}: unusable ${fields}`
        );
        continue;
      }
      arc200Assets.push({
        assetId: mimirAsset.contractId, // Use contractId as assetId for ARC-200
        amount,
        decimals,
        name: mimirAsset.name,
        symbol: mimirAsset.symbol,
        imageUrl: mimirAsset.imageUrl,
        usdValue: mimirAsset.usdValue,
        verified: mimirAsset.verified,
        assetType: 'arc200',
        contractId: mimirAsset.contractId,
      });
    }

    return [...enhancedAssets, ...arc200Assets];
  }

  private enhanceAssetsWithPricing(
    assets: AssetBalance[],
    assetPrices?: Map<number, number>
  ): AssetBalance[] {
    if (!assetPrices || this.config.capabilities.pricing?.provider !== 'pera') {
      return assets;
    }

    return assets.map((asset) => {
      const price = assetPrices.get(asset.assetId);
      if (price && price > 0) {
        // Store the unit price (same format as Mimir)
        // The UI component will multiply by the normalized amount
        return {
          ...asset,
          usdValue: String(price), // Store unit price, not total value
        };
      }
      return asset;
    });
  }

  async getAssetTransactionHistory(
    address: string,
    assetId: number,
    isArc200: boolean = false,
    limit: number = 50,
    nextToken?: string
  ): Promise<{
    transactions: TransactionInfo[];
    nextToken?: string;
    hasMore: boolean;
  }> {
    try {
      if (!algosdk.isValidAddress(address)) {
        throw new Error('Invalid Algorand address');
      }

      if (isArc200) {
        // Return empty array if Mimir is not available on this network
        if (!this.mimirService) {
          console.warn('ARC-200 transfers not available on this network');
          return { transactions: [], hasMore: false };
        }

        // For ARC-200 tokens, use offset-based pagination from Mimir
        // Note: nextToken here is actually the offset as a string
        const offset = nextToken ? parseInt(nextToken, 10) : 0;
        const arc200Response = await this.mimirService.getArc200Transfers(
          address,
          assetId,
          offset,
          limit
        );

        const transactions = arc200Response.transfers
          .map((transfer) => ({
            id: transfer.transactionId,
            from: transfer.sender,
            to: transfer.receiver,
            amount: transfer.amount ? BigInt(transfer.amount) : 0n,
            fee: 0, // ARC-200 transfers don't have separate fees
            timestamp: transfer.timestamp * 1000, // Convert to milliseconds
            type: 'arc200-transfer' as const,
            assetId: transfer.contractId, // Use contractId as assetId for compatibility
            contractId: transfer.contractId,
            isArc200: true,
            confirmedRound: transfer.round,
          }))
          .sort((a, b) => b.timestamp - a.timestamp);

        // For ARC-200, nextToken is the next offset
        const newNextToken = arc200Response.hasMore
          ? (offset + transactions.length).toString()
          : undefined;

        return {
          transactions,
          nextToken: newNextToken,
          hasMore: arc200Response.hasMore ?? false,
        };
      } else if (assetId === 0) {
        // For native token (VOI/ALGO), use txType filter with next-token pagination
        let indexerQuery = this.indexerClient
          .lookupAccountTransactions(address)
          .txType('pay')
          .limit(limit);

        if (nextToken) {
          indexerQuery = indexerQuery.nextToken(nextToken);
        }

        const algodResponse = await this.withTimeout(
          indexerQuery.do(),
          'payment transaction history'
        );
        return {
          transactions: (algodResponse.transactions ?? []).flatMap((txn) =>
            assetTransfers(txn, address, assetId)
          ),
          nextToken: algodResponse.nextToken,
          hasMore: !!algodResponse.nextToken,
        };
      } else {
        // For ASA assets, use txType and assetID filters with next-token pagination
        // Add txType filter first to narrow search space and prevent indexer timeouts
        let indexerQuery = this.indexerClient
          .lookupAccountTransactions(address)
          .txType('axfer') // Filter by asset transfer transactions first
          .assetID(assetId)
          .limit(limit);

        if (nextToken) {
          indexerQuery = indexerQuery.nextToken(nextToken);
        }

        const algodResponse = await this.withTimeout(
          indexerQuery.do(),
          'asset transaction history'
        );
        return {
          transactions: (algodResponse.transactions ?? []).flatMap((txn) =>
            assetTransfers(txn, address, assetId)
          ),
          nextToken: algodResponse.nextToken,
          hasMore: !!algodResponse.nextToken,
        };
      }
    } catch (error) {
      console.error(
        'Failed to fetch asset transaction history:',
        redactError(error)
      );
      throw new Error(
        `Failed to fetch asset transactions: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Without a transaction to measure, estimate the network minimum for
   * ed25519 or 3x that minimum for Falcon. Without a sender, return 1000.
   * Load pqFees lazily because the key manager imports this module.
   */
  async estimateTransactionFee(sender?: string): Promise<number> {
    if (!sender) return 1000;
    const { estimateFeeFor } = await import('@/services/transactions/pqFees');
    return estimateFeeFor(this, sender);
  }

  private async fetchValidatedParams(
    label: string
  ): Promise<algosdk.SuggestedParams> {
    const params = await this.withTimeout(
      this.algodClient.getTransactionParams().do(),
      label
    );
    const hash =
      typeof params.genesisHash === 'string'
        ? params.genesisHash
        : params.genesisHash
          ? Buffer.from(params.genesisHash).toString('base64')
          : undefined;
    if (hash !== this.config.genesisHash)
      throw new NetworkIdentityError(this.currentNetworkId);
    return params;
  }

  async getSuggestedParams(): Promise<algosdk.SuggestedParams> {
    try {
      return await this.fetchValidatedParams('suggested params');
    } catch (error) {
      if (error instanceof NetworkIdentityError) throw error;
      console.error('Failed to get suggested params:', error);
      throw new Error(
        `Failed to get network parameters: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Submit a signed transaction (or group) and wait for it to confirm.
   * Resolves `confirmed: false` when it is submitted, or may have been, but is
   * not confirmed yet: it may still land, so the caller must not resend.
   *
   * Every send outcome is classified here, so every caller gets the same
   * treatment (TASK-440 #8, director 10-29):
   * - a 4xx that isn't "already in the ledger/pool" is the only hard
   *   rejection, and only while no earlier attempt in this call was ambiguous;
   * - "already in the ledger/pool" means a prior send landed: reconcile by
   *   txid, never resend;
   * - anything else (a timeout, a dropped connection, a 5xx) is ambiguous: the
   *   node may have taken it. The same bytes are resent, which is safe (algod
   *   answers "already in the ledger/pool"), and if every attempt fails the
   *   end state is the reconcile by txid, never a failure.
   * Throws TransactionExpiredError once it can no longer land.
   */
  async submitTransaction(
    signedTxn: Uint8Array | Uint8Array[],
    maxAttempts: number = 3
  ): Promise<{ txId: string; confirmed: boolean }> {
    try {
      const facts = NetworkService.signedTxnFacts(signedTxn);
      let ambiguous = false;
      let lastError: unknown;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let res: unknown;
        try {
          res = await this.withTimeout(
            this.algodClient.sendRawTransaction(signedTxn).do(),
            'submit transaction',
            30000
          );
        } catch (sendError) {
          lastError = sendError;
          if (isAlreadySubmittedError(sendError)) {
            return await this.reconcileSubmitted(facts, sendError);
          }
          const status = (sendError as { response?: { status?: number } })
            ?.response?.status;
          if (status !== undefined && status >= 400 && status < 500) {
            // After an ambiguous attempt, a 4xx on the same bytes can't prove
            // the first one didn't land (e.g. "txn dead" once it committed).
            if (ambiguous) {
              return await this.reconcileSubmitted(facts, sendError);
            }
            throw new TransactionRejectedError(
              facts.txId ?? '',
              sendError instanceof Error ? sendError.message : String(sendError)
            );
          }
          ambiguous = true;
          if (attempt < maxAttempts) {
            await NetworkService.retryDelay(500 * 2 ** (attempt - 1));
          }
          continue;
        }
        const txId =
          (res as { txId?: string; txid?: string }).txId ??
          (res as { txid?: string }).txid ??
          // A 2xx without an id still sent these bytes: wait on their txid.
          facts.txId ??
          '';
        // Wait for confirmation. A false result means the tx is still pending
        // (not confirmed within the round window), NOT a failure.
        const confirmed = await this.waitForConfirmationInternal(
          txId,
          facts.lastValid
        );
        return { txId, confirmed };
      }
      return await this.reconcileSubmitted(facts, lastError);
    } catch (error) {
      console.error('Failed to submit transaction:', redactError(error));
      if (
        error instanceof TransactionRejectedError ||
        error instanceof TransactionExpiredError ||
        error instanceof TransactionMaybeSubmittedError
      ) {
        throw error;
      }
      throw new Error(
        `Transaction failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * The end state of a send the node may have taken: a short wait by txid.
   * Confirmed, still pending ("may still land"), or TransactionExpiredError;
   * never a failure, so the caller can't be led to resend it.
   */
  private async reconcileSubmitted(
    facts: { txId?: string; lastValid?: bigint },
    sendError: unknown
  ): Promise<{ txId: string; confirmed: boolean }> {
    console.warn(
      'Submit may have reached the node; reconciling by txid:',
      redactError(sendError)
    );
    if (!facts.txId) {
      throw new TransactionMaybeSubmittedError();
    }
    try {
      return {
        txId: facts.txId,
        confirmed: await this.isTransactionConfirmed(
          facts.txId,
          facts.lastValid
        ),
      };
    } catch (reconcileError) {
      if (reconcileError instanceof TransactionExpiredError) {
        throw reconcileError;
      }
      return { txId: facts.txId, confirmed: false };
    }
  }

  private static retryDelay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * The first transaction's id and the group's last valid round (the
   * smallest: a group can't commit once any member is dead), decoded from
   * the signed bytes. Either is undefined when the bytes don't decode (e.g.
   * one concatenated group blob).
   */
  static signedTxnFacts(signedTxn: Uint8Array | Uint8Array[]): {
    txId?: string;
    lastValid?: bigint;
  } {
    const blobs = Array.isArray(signedTxn) ? signedTxn : [signedTxn];
    try {
      const txns = blobs.map((b) => algosdk.decodeSignedTransaction(b).txn);
      return {
        txId: txns[0]?.txID(),
        lastValid: txns.reduce<bigint | undefined>(
          (min, t) =>
            min === undefined || t.lastValid < min ? t.lastValid : min,
          undefined
        ),
      };
    } catch {
      return {};
    }
  }

  /**
   * Wall-clock budget for a confirmation wait of `rounds` rounds: a wait
   * bounded only in rounds never returns if a status or pending-info call
   * hangs (TASK-440 audit #8).
   */
  private static confirmationDeadlineMs(rounds: number): number {
    return 15000 + rounds * 5000;
  }

  /**
   * Wait up to `rounds` rounds, and at most a wall-clock deadline, for a
   * submitted transaction to confirm. Resolves with its info when it
   * confirmed, or null when it is still pending: it may still land.
   *
   * A pool error is NOT a rejection here. After a successful submit it is one
   * node's view, and another node can still commit the transaction before its
   * last valid round (director 10-29, matching the voirewards double-pay fix).
   * So the wait records it and keeps polling, and it never reads as
   * "rejected, try again". The only failure is expiry, and only when
   * `lastValid` is given. The node must be past it and still show the
   * transaction unconfirmed in a second look. Then one indexer reply must hold
   * both the missing match and a round past `lastValid`, and this throws
   * TransactionExpiredError. The node's answers alone prove nothing, because
   * two requests can be answered by servers at different heights. A 404 or an
   * unreadable node stays pending, because a long-confirmed transaction also
   * reads 404 there.
   */
  private async confirmOrClassify(
    txId: string,
    rounds: number,
    lastValid?: bigint
  ): Promise<algosdk.modelsv2.PendingTransactionResponse | null> {
    // The deadline only stops us awaiting the loop; an await in flight keeps
    // running. Record what the loop sees, so a confirmation it reaches while
    // the look below is in flight is not lost (Codex pass A).
    const seen: {
      info?: algosdk.modelsv2.PendingTransactionResponse;
      poolError?: string;
    } = {};
    let stopped = false;
    const loop = async () => {
      const status = await this.algodClient.status().do();
      let round = status.lastRound + 1n;
      const stopRound = round + BigInt(rounds);
      while (round < stopRound && !stopped) {
        try {
          const info = await this.algodClient
            .pendingTransactionInformation(txId)
            .do();
          if (info.confirmedRound && info.confirmedRound > 0n) {
            seen.info = info;
            return info;
          }
          if (info.poolError) {
            seen.poolError = info.poolError;
          }
        } catch {
          // A 404 (a load-balanced algod that doesn't hold it) or an
          // unreadable node: keep waiting.
        }
        if (stopped) break;
        await this.algodClient.statusAfterBlock(round).do();
        round += 1n;
      }
      return null;
    };

    let waitError: unknown;
    try {
      const info = await this.withTimeout(
        loop(),
        `confirm transaction ${txId}`,
        NetworkService.confirmationDeadlineMs(rounds)
      );
      if (info) return info;
    } catch (error) {
      waitError = error;
    } finally {
      stopped = true;
    }

    const takeLook = async () => {
      try {
        return await this.withTimeout(
          this.algodClient.pendingTransactionInformation(txId).do(),
          `pending transaction ${txId}`
        );
      } catch (lookError) {
        console.warn(
          'Could not inspect pending transaction after confirmation wait:',
          redactError(lookError)
        );
        return undefined;
      }
    };
    const cannotLand = async (last: bigint) => {
      try {
        const { kind } = await this.withTimeout(
          findSubmitted(this.indexerClient, { id: txId, lastValid: last }),
          `submitted transaction ${txId}`
        );
        return kind === 'expired';
      } catch (searchError) {
        console.warn(
          'Could not search for transaction past its last valid round:',
          redactError(searchError)
        );
        return false;
      }
    };
    // A confirmed round is a ledger fact and outranks any pool error.
    const confirmedBy = (info?: algosdk.modelsv2.PendingTransactionResponse) =>
      info?.confirmedRound && info.confirmedRound > 0n ? info : seen.info;

    // Not confirmed in time, out of rounds, or the node was unreachable:
    // one bounded look before calling it pending.
    const look = await takeLook();
    const confirmed = confirmedBy(look);
    if (confirmed) return confirmed;
    if (look && lastValid !== undefined) {
      // The node still holds it, unconfirmed: is it past its last valid
      // round, by the node's own count?
      let lastRound: bigint | undefined;
      try {
        lastRound = (
          await this.withTimeout(
            this.algodClient.status().do(),
            `status after confirming ${txId}`
          )
        ).lastRound;
      } catch (statusError) {
        console.warn(
          'Could not read node round after confirmation wait:',
          redactError(statusError)
        );
      }
      if (lastRound !== undefined && lastRound > lastValid) {
        // It may have confirmed since the first look, in its last valid round.
        const lastLook = await takeLook();
        const confirmedLate = confirmedBy(lastLook);
        if (confirmedLate) return confirmedLate;
        if (lastLook && (await cannotLand(lastValid)))
          throw new TransactionExpiredError(txId, lastValid);
      }
    }
    console.warn(
      'Transaction submitted but not yet confirmed (it may still land):',
      redactError(waitError ?? look?.poolError ?? seen.poolError ?? 'pending')
    );
    return null;
  }

  /**
   * True when confirmed within 10 rounds, false when still pending (a pending
   * state, not a failure: the caller reports it as such). Throws
   * TransactionExpiredError once it can no longer land.
   */
  private async waitForConfirmationInternal(
    txId: string,
    lastValid?: bigint
  ): Promise<boolean> {
    return (await this.confirmOrClassify(txId, 10, lastValid)) !== null;
  }

  /**
   * Short confirmation check used to reconcile a submit whose HTTP response
   * was lost (algod returned "already in ledger"/"already in the pool" on
   * retry). True only if the tx confirmed within a few rounds; false when it
   * is still pending or the node can't be read. Throws
   * TransactionExpiredError once it can no longer land.
   */
  async isTransactionConfirmed(
    txId: string,
    lastValid?: bigint
  ): Promise<boolean> {
    return (await this.confirmOrClassify(txId, 4, lastValid)) !== null;
  }

  getNetworkStatus(): NetworkStatus {
    return { ...this.networkStatus };
  }

  getConfig(): NetworkConfiguration {
    return { ...this.config };
  }

  async getAllTransactionHistory(
    address: string,
    limit: number = 50,
    nextToken?: string
  ): Promise<{ transactions: TransactionInfo[]; nextToken?: string }> {
    try {
      if (!algosdk.isValidAddress(address)) {
        throw new Error('Invalid Algorand address');
      }

      const textDecoder = new TextDecoder();
      const decodeNote = (noteField: unknown): string | undefined => {
        if (!noteField) {
          return undefined;
        }

        try {
          if (noteField instanceof Uint8Array) {
            return textDecoder.decode(noteField);
          }

          if (typeof noteField === 'string') {
            const decodedBytes = Buffer.from(noteField, 'base64');
            const normalizedOriginal = noteField.replace(/=+$/, '');
            const normalizedEncoded = Buffer.from(decodedBytes)
              .toString('base64')
              .replace(/=+$/, '');

            if (normalizedOriginal === normalizedEncoded) {
              return decodedBytes.length
                ? textDecoder.decode(decodedBytes)
                : '';
            }

            return noteField;
          }
        } catch (error) {
          console.warn('Failed to decode transaction note:', error);
        }

        return undefined;
      };

      const { indexer, arc200 } = decodeHistoryCursor(nextToken);
      let indexerRequest;
      if (indexer !== undefined) {
        let query = this.indexerClient
          .lookupAccountTransactions(address)
          .limit(limit);
        if (indexer) query = query.nextToken(indexer);
        indexerRequest = this.withTimeout(
          query.do(),
          'all transaction history'
        );
      }

      const [algodResponse, arc200Response] = await Promise.all([
        indexerRequest,
        arc200 !== undefined
          ? this.mimirService?.getArc200Transfers(
              address,
              undefined,
              arc200,
              limit
            )
          : undefined,
      ]);

      const allTransactions: TransactionInfo[] = [];

      // Process Algorand transactions (native payments, ASA transfers, app calls, etc.)
      if (algodResponse?.transactions) {
        for (const txn of algodResponse.transactions) {
          const timestamp = txn.roundTime ? txn.roundTime * 1000 : Date.now();
          let type: TransactionInfo['type'] = 'payment';
          let txnAssetId: number | undefined;

          if (txn.txType === 'pay') {
            type = 'payment';
            txnAssetId = undefined;
          } else if (txn.txType === 'axfer') {
            type = 'asset-transfer';
            txnAssetId = txn.assetTransferTransaction?.assetId
              ? Number(txn.assetTransferTransaction.assetId)
              : undefined;
          } else if (txn.txType === 'acfg') {
            type = 'asset-config';
            txnAssetId = txn.assetConfigTransaction?.assetId
              ? Number(txn.assetConfigTransaction.assetId)
              : undefined;
          } else if (txn.txType === 'appl') {
            type = 'application-call';
          } else {
            continue; // Skip unsupported transaction types
          }

          const sender = txn.sender || '';
          let receiver =
            txn.paymentTransaction?.receiver ||
            txn.assetTransferTransaction?.receiver ||
            '';

          // For application calls, use application ID instead of receiver address
          let applicationId: number | undefined;
          if (txn.txType === 'appl' && txn.applicationTransaction) {
            applicationId = Number(txn.applicationTransaction.applicationId);
            receiver = applicationId ? `App ${applicationId}` : 'App Call';
          }

          const amount = BigInt(
            txn.paymentTransaction?.amount ||
              txn.assetTransferTransaction?.amount ||
              0
          );

          allTransactions.push({
            id: txn.id || '',
            from: sender,
            to: receiver,
            amount,
            fee: txn.fee || 0,
            timestamp,
            type,
            assetId: txnAssetId,
            applicationId,
            isArc200: false,
            note: decodeNote(txn.note),
            confirmedRound: txn.confirmedRound || 0,
          });
        }
      }

      // Process ARC-200 transfers
      for (const transfer of arc200Response?.transfers ?? []) {
        allTransactions.push({
          id: transfer.transactionId,
          from: transfer.sender,
          to: transfer.receiver,
          amount: transfer.amount ? BigInt(transfer.amount) : 0n,
          fee: 0, // ARC-200 transfers don't have separate fees
          timestamp: transfer.timestamp * 1000, // Convert to milliseconds
          type: 'arc200-transfer' as const,
          assetId: transfer.contractId,
          contractId: transfer.contractId,
          isArc200: true,
          note: decodeNote(transfer.note),
          confirmedRound: transfer.round,
        });
      }

      // Sort all transactions by timestamp (newest first)
      const sortedTransactions = allTransactions.sort(
        (a, b) => b.timestamp - a.timestamp
      );

      // Return transactions with pagination info
      return {
        transactions: sortedTransactions,
        nextToken: encodeHistoryCursor({
          indexer: algodResponse?.nextToken,
          arc200:
            arc200 !== undefined && arc200Response?.hasMore
              ? arc200 + arc200Response.transfers.length
              : undefined,
        }),
      };
    } catch (error) {
      console.error(
        'Failed to fetch complete transaction history:',
        redactError(error)
      );
      throw new Error(
        `Failed to fetch transactions: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  getAlgodClient(): algosdk.Algodv2 {
    return this.algodClient;
  }

  getIndexerClient(): algosdk.Indexer {
    return this.indexerClient;
  }

  /**
   * The node's last committed round, read now (bounded). Throws on any
   * failure: callers deciding whether a transaction can still land must not
   * guess.
   */
  async getLastRound(): Promise<bigint> {
    const status = await this.withTimeout(
      this.algodClient.status().do(),
      'algod status'
    );
    return BigInt(status.lastRound);
  }

  /**
   * Check if an account has been rekeyed and return rekey information
   * @param skipTimestamp - Skip fetching the rekey timestamp (faster, for signing operations)
   */
  async getAccountRekeyInfo(
    address: string,
    skipTimestamp: boolean = false,
    bypassCache: boolean = false
  ): Promise<RekeyInfo> {
    try {
      if (!algosdk.isValidAddress(address)) {
        throw new Error('Invalid Algorand address');
      }

      const networkId = this.currentNetworkId;
      const cacheKey = `${networkId}:${address}`;
      const epoch = getRekeyStatusEpoch();
      if (this.rekeyCacheEpoch !== epoch) {
        this.rekeyInfoCache.clear();
        this.rekeyCacheEpoch = epoch;
      }
      // Check cache first
      const cached = this.rekeyInfoCache.get(cacheKey);
      const now = Date.now();
      if (
        !bypassCache &&
        cached &&
        now - cached.timestamp < this.rekeyInfoCacheTTL
      ) {
        return cached.info;
      }

      // Deliberately issue an INDEPENDENT accountInformation request here rather
      // than reusing a snapshot fetched elsewhere (e.g. getAccountBalance's).
      // The authAddr read below feeds canSign / authAddress that get persisted
      // to wallet metadata (DR-1) and consumed by signing, so this must observe
      // the account's authority on its own request.
      // Only the auth address is needed, so the request leaves out the holdings.
      // Reusing a shared snapshot would change which round-consistent view the
      // rekey state is read from (e.g. across a rekey confirmation), so the
      // rekey fetch is intentionally NOT deduped against the balance load.
      // TASK-440 #7: bounded like every other algod read. getAccountBalance
      // awaits this lookup, and a timeout rejects into its `unavailable` rekey
      // state (never "not rekeyed"); nothing is cached on that path.
      const observation = issueRekeyObservation();
      // TASK-458: an older request landing late must not replace a newer
      // cached answer, or the next cached read would replay it.
      const cacheIfNewest = (info: RekeyInfo) => {
        const current = this.rekeyInfoCache.get(cacheKey);
        const currentSeq = getRekeyObservation(current?.info)?.seq ?? -1;
        if (epoch === getRekeyStatusEpoch() && observation.seq > currentSeq)
          this.rekeyInfoCache.set(cacheKey, { info, timestamp: Date.now() });
      };
      const accountInfo = await this.withTimeout(
        this.algodClient.accountInformation(address).exclude('all').do(),
        'rekey account info'
      );

      // Check if account has auth-addr field (indicating it's been rekeyed)
      let authAddress: string | undefined;

      // algosdk v3+ returns authAddr as an object with publicKey bytes
      if (accountInfo.authAddr && accountInfo.authAddr.publicKey) {
        // Convert public key bytes to address string
        authAddress = algosdk.encodeAddress(
          new Uint8Array(accountInfo.authAddr.publicKey)
        );
      }

      const isRekeyed = Boolean(authAddress);

      if (!isRekeyed) {
        const result = stampRekeyInfo({ isRekeyed: false }, observation);
        cacheIfNewest(result);
        return result;
      }

      // If rekeyed, try to find when it was rekeyed by looking at recent transactions
      // Skip this for signing operations to improve performance (timestamp not needed for signing)
      let rekeyedAt: number | undefined;
      if (!skipTimestamp) {
        try {
          // TASK-440 #7: bounded; the timestamp is optional enrichment, so a
          // timeout lands in the catch below and leaves rekeyedAt undefined.
          const txnResponse = await this.withTimeout(
            this.indexerClient
              .lookupAccountTransactions(address)
              .txType('pay') // Rekey transactions are payment type with rekey-to field
              .limit(50)
              .do(),
            'rekey timestamp lookup'
          );

          // Look for the most recent transaction with a rekey-to field.
          // algosdk v3 exposes it as `rekeyTo` (string or Address), not the
          // legacy kebab-case 'rekey-to'.
          if (txnResponse.transactions) {
            for (const txn of txnResponse.transactions) {
              const rekeyTo = (txn as any).rekeyTo;
              const rekeyToAddress =
                typeof rekeyTo === 'string'
                  ? rekeyTo
                  : rekeyTo?.publicKey
                    ? algosdk.encodeAddress(new Uint8Array(rekeyTo.publicKey))
                    : undefined;
              if (rekeyToAddress && rekeyToAddress === authAddress) {
                rekeyedAt = txn.roundTime ? txn.roundTime * 1000 : undefined;
                break;
              }
            }
          }
        } catch (error) {
          console.warn('Failed to fetch rekey timestamp:', redactError(error));
        }
      }

      const result = stampRekeyInfo(
        { isRekeyed: true, authAddress, rekeyedAt },
        observation
      );

      cacheIfNewest(result);

      return result;
    } catch (error) {
      console.error('Failed to check rekey status:', redactError(error));
      throw new Error(
        `Failed to check rekey status: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Check multiple accounts for rekey status in parallel
   */
  async getMultipleAccountRekeyInfo(
    addresses: string[]
  ): Promise<Record<string, RekeyInfo>> {
    try {
      const results = await Promise.allSettled(
        addresses.map((address) => this.getAccountRekeyInfo(address))
      );

      const rekeyInfo: Record<string, RekeyInfo> = {};

      addresses.forEach((address, index) => {
        const result = results[index];
        if (result.status === 'fulfilled') {
          rekeyInfo[address] = result.value;
        } else {
          console.warn(
            `Failed to check rekey status for ${redactAddress(address)}:`,
            redactError(result.reason)
          );
          // A failed lookup is unknown, never "not rekeyed" (TASK-421).
          rekeyInfo[address] = { isRekeyed: false, unavailable: true };
        }
      });

      return rekeyInfo;
    } catch (error) {
      console.error(
        'Failed to check multiple rekey statuses:',
        redactError(error)
      );
      throw new Error(
        `Failed to check rekey statuses: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Resolve an ASA's immutable params (decimals/name/unitName), preferring the
   * process-wide assetParamsCache populated during balance refreshes. Falls back
   * to a single getAssetByID fetch and caches the result. Returns null when the
   * asset can't be resolved (not found / network error) so callers can render a
   * safe placeholder instead of assuming 0 decimals (which inflates displayed
   * amounts by up to 10^decimals).
   */
  async getCachedAssetParams(assetId: number): Promise<AssetParams | null> {
    const assetKey = String(assetId);

    const cached = this.assetParamsCache.get(assetKey);
    if (cached) {
      return cached;
    }

    const epoch = wipeEpoch();
    try {
      const assetInfo = await this.getAssetInfo(assetId);
      // Never guess decimals: the entry would be kept, and every amount of the
      // asset shown 10^N too large.
      const decimals = this.normalizeDecimals(assetInfo?.params?.decimals);
      if (decimals === null) {
        return null;
      }
      const params: AssetParams = {
        decimals,
        name: safeAssetText(assetInfo.params.name),
        unitName: safeAssetText(assetInfo.params.unitName),
      };
      if (!wipedSince(epoch)) {
        this.assetParamsCache.set(assetKey, params);
        void this.assetParamsStore?.save();
      }
      return params;
    } catch (error) {
      console.error(`Failed to resolve asset params for ${assetId}:`, error);
      return null;
    }
  }

  /**
   * Get detailed information about an asset
   */
  async getAssetInfo(assetId: number): Promise<any> {
    const controller = new AbortController();
    try {
      const assetInfo = await this.withTimeout(
        this.algodClient
          .getAssetByID(assetId)
          .do(undefined, { signal: controller.signal }),
        `asset ${assetId}`
      );
      return assetInfo;
    } catch (error) {
      controller.abort();
      console.error(
        `Failed to fetch asset info for ${assetId}:`,
        redactError(error)
      );

      if (error instanceof NetworkError) {
        throw error;
      }

      if (error instanceof Error) {
        if (
          error.message.includes('404') ||
          error.message.includes('not found')
        ) {
          return null; // Asset not found
        }
      }

      throw new Error(
        `Failed to fetch asset info: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * One indexer GET for asset search, read whole within the request deadline.
   * A custom network's goes through the no-redirect fetch with its token in
   * the indexer token header.
   */
  private indexerSearchGet(url: string): Promise<BufferedResponse> {
    if (this.config.kind !== 'custom')
      return fetchBuffered(
        url,
        { headers: { 'X-API-Key': this.indexerToken || '' } },
        NetworkService.REQUEST_TIMEOUT_MS
      );
    return this.withTimeout(
      (async (): Promise<BufferedResponse> => {
        const response = await fetchNoRedirect(url, {
          headers: this.indexerToken
            ? { 'X-Indexer-API-Token': this.indexerToken }
            : {},
        });
        const text = await response.text();
        return {
          ok: response.ok,
          status: response.status,
          statusText: response.statusText,
          json: async () => JSON.parse(text),
        };
      })(),
      'asset search'
    );
  }

  getAssetConfigTransactions(assetId: number, next?: string) {
    return this.assetConfigPage(assetId, next);
  }

  async getManagerAssetConfigTransactions(
    manager: string,
    assetId: number,
    next?: string
  ) {
    if (!algosdk.isValidAddress(manager))
      throw new Error('Invalid manager address');
    return this.assetConfigPage(assetId, next, manager);
  }

  private async assetConfigPage(
    assetId: number,
    next?: string,
    manager?: string
  ): Promise<{ transactions: ConfigTransaction[]; nextToken?: string }> {
    const path = manager
      ? `accounts/${encodeURIComponent(manager)}/transactions?asset-id=${assetId}&`
      : `assets/${assetId}/transactions?`;
    const cursor = next ? '&next=' + encodeURIComponent(next) : '';
    const response = await this.indexerSearchGet(
      `${this.config.indexer.url}/v2/${path}tx-type=acfg&limit=${ASA_NFT.NOTE_PAGE_LIMIT}${cursor}`
    );
    if (!response.ok)
      throw new Error('Asset configuration history unavailable');
    const page = await response.json();
    if (!Array.isArray(page?.transactions))
      throw new Error('Invalid asset configuration history');
    const transactions: {
      'asset-config-transaction'?: { 'asset-id'?: number };
      'created-asset-index'?: number;
      'confirmed-round'?: number;
      'intra-round-offset'?: number;
      note?: unknown;
    }[] = page.transactions;
    return {
      transactions: transactions
        // The creating transaction names the asset in created-asset-index.
        .filter(
          (tx) =>
            !manager ||
            tx?.['asset-config-transaction']?.['asset-id'] === assetId ||
            tx?.['created-asset-index'] === assetId
        )
        .map((tx) => ({
          round: Number(tx['confirmed-round'] ?? 0),
          intraRoundOffset: Number(tx['intra-round-offset'] ?? 0),
          note: typeof tx.note === 'string' ? tx.note : undefined,
        })),
      nextToken:
        typeof page['next-token'] === 'string' ? page['next-token'] : undefined,
    };
  }

  /**
   * Search for assets by name or unit name using the indexer
   */
  async searchAssets(
    query: string,
    limit = 20,
    nextToken?: string
  ): Promise<{ assets: AssetSearchResult[]; nextToken?: string }> {
    try {
      // Try to parse as asset ID first
      const assetId = parseInt(query.trim());
      if (!isNaN(assetId)) {
        const assetInfo = await this.getAssetInfo(assetId);
        return { assets: assetInfo ? [toAssetSearchResult(assetInfo)] : [] };
      }

      // Build URL parameters manually since algosdk isn't working properly
      const params = new URLSearchParams({
        'include-all': 'false',
        limit: limit.toString(),
        name: query,
      });

      if (nextToken) {
        params.set('next', nextToken);
      }

      const url = `${this.config.indexer.url}/v2/assets?${params.toString()}`;

      // Make direct HTTP request
      const response = await this.indexerSearchGet(url);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();

      // If name search didn't find anything, try unit name search
      if ((!data.assets || data.assets.length === 0) && !nextToken) {
        const unitParams = new URLSearchParams({
          'include-all': 'false',
          limit: limit.toString(),
          'unit-name': query,
        });

        const unitUrl = `${this.config.indexer.url}/v2/assets?${unitParams.toString()}`;

        const unitResponse = await this.indexerSearchGet(unitUrl);

        if (!unitResponse.ok) {
          throw new Error(
            `HTTP ${unitResponse.status}: ${unitResponse.statusText}`
          );
        }

        const unitData = await unitResponse.json();

        return {
          assets: (unitData.assets || []).map(toAssetSearchResult),
          nextToken: unitData.nextToken,
        };
      }

      return {
        assets: (data.assets || []).map(toAssetSearchResult),
        nextToken: data.nextToken,
      };
    } catch (error) {
      console.error(
        `Failed to search assets for "${redactSensitiveForLog(query)}":`,
        redactError(error)
      );
      throw new Error(
        `Failed to search assets: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Get the very first transaction for an account
   */
  async getFirstTransaction(address: string): Promise<any> {
    try {
      if (!algosdk.isValidAddress(address)) {
        throw new Error('Invalid Algorand address');
      }

      // Query with minRound=1 and limit=1 to get the earliest transaction
      const algodResponse = await this.withTimeout(
        this.indexerClient
          .lookupAccountTransactions(address)
          .minRound(1)
          .limit(1)
          .do(),
        'first transaction'
      );

      if (algodResponse.transactions && algodResponse.transactions.length > 0) {
        const txn = algodResponse.transactions[0];
        return {
          timestamp: txn.roundTime ? txn.roundTime * 1000 : Date.now(),
          round: txn.confirmedRound,
          id: txn.id,
        };
      }

      return null;
    } catch (error) {
      console.error(
        `Failed to fetch first transaction for ${redactAddress(address)}:`,
        redactError(error)
      );
      return null;
    }
  }

  /**
   * When the account was created on this network, in milliseconds, from the
   * indexer: the account's created-at round, then that block's timestamp.
   * Null when the indexer names no round or the block has no timestamp; a
   * failed read rejects.
   */
  async getAccountCreatedAt(address: string): Promise<number | null> {
    const response = await this.withTimeout(
      this.indexerClient.lookupAccountByID(address).exclude('all').do(),
      'account lookup'
    );
    const round = response.account?.createdAtRound;
    if (round === undefined || round === null) return null;
    const block = await this.withTimeout(
      this.indexerClient.lookupBlock(round).headerOnly(true).do(),
      'block lookup'
    );
    return block.timestamp ? Number(block.timestamp) * 1000 : null;
  }

  /**
   * Get account information including opted-in assets
   */
  async getAccountInfo(address: string): Promise<any> {
    try {
      if (!algosdk.isValidAddress(address)) {
        throw new Error('Invalid Algorand address');
      }

      const accountInfo = await this.withTimeout(
        this.algodClient.accountInformation(address).do(),
        'account info'
      );
      return accountInfo;
    } catch (error) {
      console.error(
        `Failed to fetch account info for ${redactAddress(address)}:`,
        redactError(error)
      );

      if (error instanceof NetworkError) {
        throw error;
      }

      throw new Error(
        `Failed to fetch account info: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * The account's balance, holding counts and auth address only
   * (`exclude=all`), for "does this address have any state" checks. Throws on
   * any failure; logs nothing, since a restore scan reads many addresses.
   */
  async getAccountStateSummary(
    address: string
  ): Promise<algosdk.modelsv2.Account> {
    if (!algosdk.isValidAddress(address)) {
      throw new Error('Invalid Algorand address');
    }
    return this.withTimeout(
      this.algodClient.accountInformation(address).exclude('all').do(),
      'account state'
    );
  }

  /**
   * Get current transaction parameters
   */
  async getTransactionParams(): Promise<algosdk.SuggestedParams> {
    try {
      return await this.fetchValidatedParams('transaction params');
    } catch (error) {
      if (error instanceof NetworkError) throw error;
      console.error('Failed to fetch transaction params:', error);
      throw new Error(
        `Failed to fetch transaction params: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Wait for transaction confirmation. Resolves with the confirmed
   * transaction's info. Throws TransactionExpiredError once it can no longer
   * land (needs `lastValid`), and otherwise TransactionPendingError: not
   * confirmed yet, may still land, never "rejected".
   */
  public async waitForConfirmation(
    txId: string,
    rounds = 4,
    lastValid?: bigint
  ): Promise<any> {
    const info = await this.confirmOrClassify(
      txId,
      Math.max(rounds, 1),
      lastValid
    );
    if (!info) {
      throw new TransactionPendingError(txId);
    }
    return info;
  }
}

// An edited or deleted custom network's cached service is dropped.
onCustomNetworksChanged(() => NetworkService.evictStaleCustomInstances());

registerWipeReset('assetParams', () => NetworkService.clearAssetParams());
