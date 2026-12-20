import { networkCapability } from '@/services/network/config';
import type { NetworkId } from '@/types/network';
import type { AssetVerificationTier } from '@/types/wallet';
import { fetchBuffered } from '@/utils/fetchBuffered';

const REQUEST_TIMEOUT = 15_000;
const LIST_TTL = 5 * 60_000;
const DETAILS_TTL = 60 * 60_000;
const RETRY_DELAY = 30_000;
const MAX_PAGES = 20;
const MAX_DETAILS_IN_FLIGHT = 4;

export interface PeraAssetDetails {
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
  private activeDetails = 0;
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
        const response = await fetchBuffered(url, {}, REQUEST_TIMEOUT);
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

  getAssetDetails(assetId: number): Promise<PeraAssetDetails | null> {
    if (!validId(assetId)) return Promise.resolve(null);
    const cached = this.details.get(assetId);
    if (cached && Date.now() < cached.expiresAt)
      return Promise.resolve(cached.value);
    if (Date.now() < (this.retryAt.get(assetId) ?? 0))
      return Promise.resolve(null);
    const pending = this.pendingDetails.get(assetId);
    if (pending) return pending;

    const request = this.fetchDetails(assetId).finally(() => {
      this.pendingDetails.delete(assetId);
    });
    this.pendingDetails.set(assetId, request);
    return request;
  }

  private async fetchDetails(
    assetId: number
  ): Promise<PeraAssetDetails | null> {
    if (this.activeDetails < MAX_DETAILS_IN_FLIGHT) {
      this.activeDetails++;
    } else {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    try {
      const response = await fetchBuffered(
        this.apiUrl + '/public/assets/' + assetId + '/',
        {},
        REQUEST_TIMEOUT
      );
      let value: PeraAssetDetails | null = null;
      if (response.status !== 404) {
        if (!response.ok) throw new Error('Pera asset unavailable');
        const body = await response.json();
        if (body?.asset_id !== assetId || !validTier(body.verification_tier)) {
          throw new Error('Invalid Pera asset');
        }
        value = { tier: body.verification_tier };
        if (typeof body.logo === 'string' && body.logo.startsWith('https://')) {
          value.logoUrl = body.logo;
        }
      }
      this.retryAt.delete(assetId);
      this.details.set(assetId, { value, expiresAt: Date.now() + DETAILS_TTL });
      return value;
    } catch {
      this.retryAt.set(assetId, Date.now() + RETRY_DELAY);
      return null;
    } finally {
      // Hand this slot directly to the oldest waiter before admitting new work.
      const next = this.queue.shift();
      if (next) next();
      else this.activeDetails--;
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
