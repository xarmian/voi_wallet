import {
  httpsUrl,
  isRecord,
  primitiveProperties,
} from '@/services/asaNft/standards';
import { stripDappText } from '@/utils/dappText';
import { networkCapability } from '@/services/network/config';
import type { NetworkId } from '@/types/network';
import type { AssetVerificationTier } from '@/types/wallet';
import { fetchBuffered } from '@/utils/fetchBuffered';

const REQUEST_TIMEOUT = 15_000;
const LIST_TTL = 5 * 60_000;
const DETAILS_TTL = 60 * 60_000;
const RETRY_DELAY = 30_000;
const MAX_PAGES = 20;
const MAX_REQUESTS_IN_FLIGHT = 4;

export interface PeraCollectible {
  title?: string;
  description?: string;
  standards: string[];
  thumbnailUrl?: string;
  imageUrl?: string;
  properties?: Record<string, string | number | boolean>;
}

function parseCollectible(value: Record<string, unknown>): PeraCollectible {
  const media = Array.isArray(value.media) ? value.media : [];
  const image = media.find(
    (item) => item?.type === 'image' && httpsUrl(item.url)
  );
  return {
    title: stripDappText(value.title) || undefined,
    description: stripDappText(value.description) || undefined,
    standards: Array.isArray(value.standards)
      ? value.standards.filter((item) => typeof item === 'string')
      : [],
    thumbnailUrl: httpsUrl(value.thumbnail_url),
    imageUrl: httpsUrl(image?.url),
    properties: primitiveProperties(
      isRecord(value.metadata) ? value.metadata.properties : undefined
    ),
  };
}

export interface PeraAssetDetails {
  collectible?: PeraCollectible;
  tier: AssetVerificationTier;
  logoUrl?: string;
}

type Tiers = ReadonlyMap<number, AssetVerificationTier>;

function validId(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
}

function validTier(tier: unknown): tier is AssetVerificationTier {
  return (
    tier === 'trusted' ||
    tier === 'verified' ||
    tier === 'unverified' ||
    tier === 'suspicious'
  );
}

export function isVerifiedTier(
  tier: AssetVerificationTier | undefined
): boolean {
  return tier === 'verified' || tier === 'trusted';
}

export function peraExplorerAssetUrl(
  networkId: NetworkId,
  assetId: number
): string | undefined {
  if (!validId(assetId)) return undefined;
  return networkCapability(
    networkId,
    'assetMetadata'
  )?.explorerAssetUrl.replace('{id}', String(assetId));
}

export class PeraAssetMetadataService {
  private static readonly instances = new Map<
    string,
    PeraAssetMetadataService
  >();

  private tiers: Tiers = new Map();
  private refreshTiersAt = 0;
  private pendingTiers?: Promise<Tiers>;
  private readonly details = new Map<
    number,
    { value: PeraAssetDetails | null; expiresAt: number }
  >();
  private readonly retryAt = new Map<number, number>();
  private readonly pendingDetails = new Map<
    number,
    Promise<PeraAssetDetails | null>
  >();
  private activeRequests = 0;
  private readonly queue: (() => void)[] = [];

  private constructor(private readonly apiUrl: string) {}

  static getInstance(apiUrl: string): PeraAssetMetadataService {
    let service = this.instances.get(apiUrl);
    if (!service) {
      service = new PeraAssetMetadataService(apiUrl);
      this.instances.set(apiUrl, service);
    }
    return service;
  }

  static resetForTests(): void {
    this.instances.clear();
  }

  getVerifiedTiers(): Promise<Tiers> {
    if (Date.now() < this.refreshTiersAt) return Promise.resolve(this.tiers);
    this.pendingTiers ??= this.fetchTiers().finally(() => {
      this.pendingTiers = undefined;
    });
    // Serve a stale snapshot at once while the refresh runs, so a slow Pera
    // never holds up a balance load that already has tiers to show.
    if (this.tiers.size > 0) return Promise.resolve(this.tiers);
    return this.pendingTiers;
  }

  private async fetchTiers(): Promise<Tiers> {
    const tiers = new Map<number, AssetVerificationTier>();
    let url = this.apiUrl + '/public/verified-assets/';
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const response = await this.request(url);
        if (!response.ok) throw new Error('Pera list unavailable');
        const body = await response.json();
        if (!Array.isArray(body?.results)) throw new Error('Invalid Pera list');
        for (const item of body.results) {
          if (validId(item?.asset_id) && validTier(item.verification_tier)) {
            tiers.set(item.asset_id, item.verification_tier);
          }
        }
        if (
          typeof body.next !== 'string' ||
          !body.next.startsWith(this.apiUrl + '/')
        )
          break;
        url = body.next;
      }
      this.tiers = tiers;
      this.refreshTiersAt = Date.now() + LIST_TTL;
    } catch {
      // Keep the last complete snapshot even if a later page failed.
      console.warn('Failed to refresh Pera asset verification tiers');
      this.refreshTiersAt = Date.now() + RETRY_DELAY;
    }
    return this.tiers;
  }

  getAssetDetails(
    assetId: number,
    deadline = Infinity
  ): Promise<PeraAssetDetails | null> {
    if (!validId(assetId)) return Promise.resolve(null);
    const cached = this.details.get(assetId);
    if (cached && Date.now() < cached.expiresAt)
      return Promise.resolve(cached.value);
    if (Date.now() < (this.retryAt.get(assetId) ?? 0))
      return Promise.resolve(null);
    const pending = this.pendingDetails.get(assetId);
    if (pending) return pending;

    const request = this.fetchDetails(assetId, deadline).finally(() => {
      this.pendingDetails.delete(assetId);
    });
    this.pendingDetails.set(assetId, request);
    return request;
  }

  private async request(url: string, deadline = Infinity) {
    if (this.activeRequests < MAX_REQUESTS_IN_FLIGHT) {
      this.activeRequests++;
    } else {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    try {
      // A discovery pass can expire while waiting for a slot.
      if (Date.now() >= deadline) throw new Error('Pera lookup expired');
      return await fetchBuffered(url, {}, REQUEST_TIMEOUT);
    } finally {
      // Hand this slot directly to the oldest waiter before admitting new work.
      const next = this.queue.shift();
      if (next) next();
      else this.activeRequests--;
    }
  }

  private async fetchDetails(
    assetId: number,
    deadline: number
  ): Promise<PeraAssetDetails | null> {
    try {
      const response = await this.request(
        this.apiUrl + '/public/assets/' + assetId + '/',
        deadline
      );
      let value: PeraAssetDetails | null = null;
      if (response.status !== 404) {
        if (!response.ok) throw new Error('Pera asset unavailable');
        const body = await response.json();
        if (body?.asset_id !== assetId || !validTier(body.verification_tier)) {
          throw new Error('Invalid Pera asset');
        }
        value = { tier: body.verification_tier };
        if (isRecord(body.collectible))
          value.collectible = parseCollectible(body.collectible);
        if (typeof body.logo === 'string' && body.logo.startsWith('https://')) {
          value.logoUrl = body.logo;
        }
      }
      this.retryAt.delete(assetId);
      this.details.set(assetId, { value, expiresAt: Date.now() + DETAILS_TTL });
      return value;
    } catch {
      if (Date.now() < deadline)
        this.retryAt.set(assetId, Date.now() + RETRY_DELAY);
      return null;
    }
  }
}

export function getPeraAssetMetadata(
  networkId: NetworkId
): PeraAssetMetadataService | undefined {
  const metadata = networkCapability(networkId, 'assetMetadata');
  return metadata && PeraAssetMetadataService.getInstance(metadata.apiUrl);
}

export function __resetPeraAssetMetadataForTests(): void {
  PeraAssetMetadataService.resetForTests();
}
