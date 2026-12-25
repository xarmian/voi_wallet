import type { NameProvider } from '@/services/names/types';
import { getNetworkConfig } from '@/services/network/config';
import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';
import { shouldSkipForOffline } from '@/services/network/offline';
import { fetchBuffered, BufferedResponse } from '@/utils/fetchBuffered';
import {
  EnvoiNameInfo,
  EnvoiTokenInfo,
  EnvoiSearchResult,
  EnvoiApiConfig,
  EnvoiApiError,
  EnvoiCache,
  EnvoiCacheEntry,
} from './types';
import { redactAddress, redactError } from '@/utils/logRedaction';

const CACHE_LIFETIME_MS = 5 * 60 * 1000;

export class EnvoiService implements NameProvider {
  readonly unresolvedMessage = 'Name not found';

  private static instances = new Map<NetworkId, EnvoiService>();
  private config: EnvoiApiConfig;
  private cache: EnvoiCache;
  private pendingNameRequests: Map<string, Promise<EnvoiNameInfo | null>>;
  private pendingAddressRequests: Map<string, Promise<EnvoiNameInfo | null>>;
  private lastSweepAt = 0;

  private constructor(baseUrl: string) {
    this.config = {
      baseUrl,
      timeout: 10000,
      retryAttempts: 3,
      retryDelay: 1000,
    };

    this.cache = {
      namesByAddress: new Map(),
      addressesByName: new Map(),
    };

    this.pendingNameRequests = new Map();
    this.pendingAddressRequests = new Map();
  }

  static forNetwork(id: NetworkId | undefined): EnvoiService | null {
    if (id === undefined) return null;
    const capability = getNetworkConfig(id).capabilities.envoi;
    if (!capability) return null;
    let instance = this.instances.get(id);
    if (!instance) {
      instance = new EnvoiService(capability.apiUrl);
      this.instances.set(id, instance);
    }
    return instance;
  }

  /**
   * Resolve VOI names for multiple addresses at once. An address whose lookup
   * failed is left out.
   */
  async getNames(
    addresses: string[]
  ): Promise<Map<string, EnvoiNameInfo | null>> {
    const results = new Map<string, EnvoiNameInfo | null>();

    if (!addresses.length) {
      return results;
    }

    this.sweepCacheIfDue();

    // Filter valid addresses and check cache
    const validAddresses: string[] = [];
    const uncachedAddresses: string[] = [];

    for (const address of addresses) {
      if (!algosdk.isValidAddress(address)) {
        results.set(address, null);
        continue;
      }

      // Check cache first
      const cached = this.cache.namesByAddress.get(address);
      if (cached && !this.isCacheExpired(cached)) {
        if (!cached.isLoading) {
          results.set(address, cached.data);
        }
        continue;
      }

      validAddresses.push(address);
      uncachedAddresses.push(address);
    }

    if (uncachedAddresses.length === 0) {
      return results;
    }

    // Mark all as loading
    for (const address of uncachedAddresses) {
      this.cache.namesByAddress.set(address, {
        data: null,
        timestamp: Date.now(),
        isLoading: true,
      });
    }

    try {
      // Create comma-separated list
      const addressList = uncachedAddresses.join(',');
      const url = `${this.config.baseUrl}/api/name/${addressList}`;

      const response = await this.fetchWithRetry(url);

      if (response.status === 404) {
        // No names found for any addresses
        for (const address of uncachedAddresses) {
          this.cache.namesByAddress.set(address, {
            data: null,
            timestamp: Date.now(),
            isLoading: false,
          });
          results.set(address, null);
        }
        return results;
      }

      if (!response.ok) {
        throw new EnvoiApiError(
          `Failed to resolve names: ${response.statusText}`,
          response.status
        );
      }

      const data = await response.json();

      const apiResults = Array.isArray(data?.results) ? data.results : [];

      const names = new Set<string>();
      const entries = uncachedAddresses.map((address) => {
        const entry = apiResults.find((item: any) => item?.address === address);
        if (entry?.name) names.add(entry.name);
        return { address, entry };
      });

      const forwardAddresses = new Map<string, string>();
      const unchecked = new Set<string>();
      await Promise.all(
        [...names].map(async (name) => {
          try {
            const forward = await this.getAddress(name);
            if (forward) forwardAddresses.set(name, forward.address);
          } catch {
            unchecked.add(name);
          }
        })
      );

      // Write the reverse results after all forward lookups update the cache.
      for (const { address, entry } of entries) {
        if (unchecked.has(entry?.name)) {
          this.dropPlaceholder(this.cache.namesByAddress, address);
          continue;
        }
        let nameInfo: EnvoiNameInfo | null = null;
        if (
          entry &&
          (!entry.name || forwardAddresses.get(entry.name) === address)
        ) {
          nameInfo = {
            name: entry.name || '',
            address: entry.address || address,
            avatar: entry.metadata?.avatar,
            bio: entry.metadata?.bio,
            socialLinks: entry.metadata,
          };
        }

        this.cache.namesByAddress.set(address, {
          data: nameInfo,
          timestamp: Date.now(),
          isLoading: false,
        });

        results.set(address, nameInfo);
      }

      return results;
    } catch (error) {
      for (const address of uncachedAddresses) {
        this.dropPlaceholder(this.cache.namesByAddress, address);
      }

      if (error instanceof EnvoiApiError) {
        console.warn('Envoi API batch error:', error.message);
      } else {
        console.error('Failed to resolve Envoi names batch:', error);
      }

      return results;
    }
  }

  /**
   * Resolve VOI name for a given address
   */
  getName(address: string): Promise<EnvoiNameInfo | null> {
    // The failure is logged where it happens.
    return this.lookUpName(address).catch(() => null);
  }

  async lookUpName(address: string): Promise<EnvoiNameInfo | null> {
    if (!algosdk.isValidAddress(address)) {
      return null;
    }

    this.sweepCacheIfDue();

    const cached = this.cache.namesByAddress.get(address);
    if (cached && !this.isCacheExpired(cached)) {
      if (!cached.isLoading) {
        return cached.data;
      }

      const pending = this.pendingNameRequests.get(address);
      if (pending) {
        return pending;
      }
      // Fall through to initiate a fresh request if loading state has no promise
    }

    const existingPending = this.pendingNameRequests.get(address);
    if (existingPending) {
      return existingPending;
    }

    this.cache.namesByAddress.set(address, {
      data: null,
      timestamp: Date.now(),
      isLoading: true,
    });

    const fetchPromise = this.fetchNameForAddress(address);
    this.pendingNameRequests.set(address, fetchPromise);
    return fetchPromise;
  }

  private async fetchNameForAddress(
    address: string
  ): Promise<EnvoiNameInfo | null> {
    try {
      const url = `${this.config.baseUrl}/api/name/${address}`;
      const response = await this.fetchWithRetry(url);

      if (response.status === 404) {
        // No name found for this address
        this.cache.namesByAddress.set(address, {
          data: null,
          timestamp: Date.now(),
          isLoading: false,
        });
        return null;
      }

      if (!response.ok) {
        throw new EnvoiApiError(
          `Failed to resolve name: ${response.statusText}`,
          response.status
        );
      }

      const data = await response.json();
      const results = Array.isArray(data?.results) ? data.results : [];
      const entry = results.find((item: any) => item?.address === address);

      if (!entry) {
        this.cache.namesByAddress.set(address, {
          data: null,
          timestamp: Date.now(),
          isLoading: false,
        });
        return null;
      }

      let nameInfo: EnvoiNameInfo | null = {
        name: entry.name || '',
        address,
        avatar: entry.metadata?.avatar,
        bio: entry.metadata?.bio,
        socialLinks: entry.metadata,
      };

      if (nameInfo.name) {
        const forward = await this.getAddress(nameInfo.name);
        if (forward?.address !== address) nameInfo = null;
      }

      this.cache.namesByAddress.set(address, {
        data: nameInfo,
        timestamp: Date.now(),
        isLoading: false,
      });

      return nameInfo;
    } catch (error) {
      this.dropPlaceholder(this.cache.namesByAddress, address);

      if (error instanceof EnvoiApiError) {
        console.warn('Envoi API error:', error.message);
      } else {
        console.error(
          'Failed to resolve Envoi name:',
          redactAddress(address),
          redactError(error)
        );
      }
      throw error;
    } finally {
      this.pendingNameRequests.delete(address);
    }
  }

  /**
   * Resolve address for a given VOI name. Null means that the name does not
   * exist; a failed lookup rejects.
   */
  async getAddress(name: string): Promise<EnvoiNameInfo | null> {
    if (typeof name !== 'string' || !name.trim()) {
      return null;
    }

    this.sweepCacheIfDue();

    const normalizedName = name.toLowerCase().trim();
    const pending = this.pendingAddressRequests.get(normalizedName);
    if (pending) {
      return pending;
    }

    const cached = this.cache.addressesByName.get(normalizedName);
    if (cached && !cached.isLoading && !this.isCacheExpired(cached)) {
      return cached.data;
    }

    this.cache.addressesByName.set(normalizedName, {
      data: null,
      timestamp: Date.now(),
      isLoading: true,
    });

    const fetchPromise = this.fetchAddressForName(normalizedName);
    this.pendingAddressRequests.set(normalizedName, fetchPromise);
    try {
      return await fetchPromise;
    } finally {
      this.pendingAddressRequests.delete(normalizedName);
    }
  }

  private async fetchAddressForName(
    normalizedName: string
  ): Promise<EnvoiNameInfo | null> {
    try {
      const url = `${this.config.baseUrl}/api/address/${encodeURIComponent(normalizedName)}`;
      const response = await this.fetchWithRetry(url);

      if (response.status === 404) {
        // No address found for this name
        this.cache.addressesByName.set(normalizedName, {
          data: null,
          timestamp: Date.now(),
          isLoading: false,
        });
        return null;
      }

      if (!response.ok) {
        throw new EnvoiApiError(
          `Failed to resolve address: ${response.statusText}`,
          response.status
        );
      }

      const data = await response.json();

      const results = Array.isArray(data?.results) ? data.results : [];
      const entry = results.find(
        (item: any) => (item?.name || '').toLowerCase() === normalizedName
      );

      if (!entry?.address || !algosdk.isValidAddress(entry.address)) {
        console.warn('Envoi has no usable address for a name');
        this.cache.addressesByName.set(normalizedName, {
          data: null,
          timestamp: Date.now(),
          isLoading: false,
        });
        return null;
      }

      const nameInfo: EnvoiNameInfo = {
        name: entry.name,
        address: entry.address,
        avatar: entry.metadata?.avatar,
        bio: entry.metadata?.bio,
        socialLinks: entry.metadata,
      };

      // Cache the result
      this.cache.addressesByName.set(normalizedName, {
        data: nameInfo,
        timestamp: Date.now(),
        isLoading: false,
      });

      // Also cache the reverse lookup
      this.cache.namesByAddress.set(nameInfo.address, {
        data: nameInfo,
        timestamp: Date.now(),
        isLoading: false,
      });

      return nameInfo;
    } catch (error) {
      this.dropPlaceholder(this.cache.addressesByName, normalizedName);

      if (error instanceof EnvoiApiError) {
        console.warn('Envoi API error:', error.message);
      } else {
        console.error('Failed to resolve Envoi address:', redactError(error));
      }
      throw error;
    }
  }

  /**
   * Get token information by token ID
   */
  async getTokenInfo(tokenId: number): Promise<EnvoiTokenInfo | null> {
    try {
      const url = `${this.config.baseUrl}/api/token/${tokenId}`;
      const response = await this.fetchWithRetry(url);

      if (response.status === 404) {
        return null;
      }

      if (!response.ok) {
        throw new EnvoiApiError(
          `Failed to get token info: ${response.statusText}`,
          response.status
        );
      }

      const data = await response.json();

      return {
        name: data.name || '',
        owner: data.owner || '',
        metadata: data.metadata,
      };
    } catch (error) {
      if (error instanceof EnvoiApiError) {
        console.warn('Envoi API error:', error.message);
        return null;
      }

      console.error('Failed to get Envoi token info:', error);
      return null;
    }
  }

  /**
   * Search for VOI names using a pattern. Resolves to an empty list when
   * nothing matches or the pattern is under 2 characters, and rejects when the
   * search fails.
   */
  async searchNames(pattern: string): Promise<EnvoiSearchResult[]> {
    if (!pattern || pattern.trim().length < 2) {
      return [];
    }

    const searchTerm = encodeURIComponent(pattern.trim());
    const url = `${this.config.baseUrl}/api/search?pattern=${searchTerm}`;

    const response = await this.fetchWithRetry(url);

    if (!response.ok) {
      throw new EnvoiApiError(
        `Failed to search names: ${response.statusText}`,
        response.status
      );
    }

    const data = await response.json();

    const results = Array.isArray(data?.results)
      ? data.results
      : Array.isArray(data)
        ? data
        : [];

    return results
      .map((item: any) => ({
        name: item.name || '',
        address: item.address || '',
        avatar: item.metadata?.avatar || item.avatar,
      }))
      .filter(
        (item: EnvoiSearchResult) =>
          item.name && algosdk.isValidAddress(item.address)
      );
  }

  /**
   * Get avatar URL for an address, with optional size control
   */
  async getAvatarUrl(
    address: string,
    fullSize = false
  ): Promise<string | null> {
    const nameInfo = await this.getName(address);
    if (!nameInfo?.avatar) {
      return null;
    }

    // If full size is requested and avatar doesn't already include size param
    if (fullSize && !nameInfo.avatar.includes('avatar=full')) {
      const url = new URL(nameInfo.avatar);
      url.searchParams.set('avatar', 'full');
      const fullUrl = url.toString();
      return fullUrl;
    }

    return nameInfo.avatar;
  }

  /**
   * After a failed lookup: without the entry written before the request, the
   * next one asks again. An answer that arrived meanwhile stays.
   */
  private dropPlaceholder(
    entries: Map<string, EnvoiCacheEntry>,
    key: string
  ): void {
    if (entries.get(key)?.isLoading) entries.delete(key);
  }

  /**
   * Runs on every lookup, so it only compares times until a sweep is due.
   */
  private sweepCacheIfDue(): void {
    const now = Date.now();
    if (now - this.lastSweepAt < CACHE_LIFETIME_MS) return;
    this.lastSweepAt = now;
    this.clearExpiredCache();
  }

  private clearExpiredCache(): void {
    for (const entries of [
      this.cache.namesByAddress,
      this.cache.addressesByName,
    ]) {
      for (const [key, entry] of entries) {
        if (this.isCacheExpired(entry)) {
          entries.delete(key);
        }
      }
    }
  }

  /**
   * Validate if a string could be an Envoi name (ends with .voi or similar pattern)
   */
  static isValidNameFormat(input: string): boolean {
    const trimmed = input.trim().toLowerCase();
    return /^[a-z0-9-_]+(\.[a-z]+)?$/.test(trimmed) && trimmed.length >= 3;
  }

  isValidNameFormat(input: string): boolean {
    return EnvoiService.isValidNameFormat(input);
  }

  private async fetchWithRetry(url: string): Promise<BufferedResponse> {
    // TASK-191: offline → skip the ladder instead of burning every attempt and
    // its backoff. A plain Error matches what the exhausted ladder throws, so
    // callers treat it as the same failure — just sooner.
    if (shouldSkipForOffline('envoi')) {
      throw new Error(
        'Offline: skipped request without attempting the network'
      );
    }

    let lastError: Error | null = null;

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
          await this.delay(this.config.retryDelay * attempt);
        }
      }
    }

    throw lastError || new Error('All retry attempts failed');
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private isCacheExpired(entry: EnvoiCacheEntry): boolean {
    return Date.now() - entry.timestamp > CACHE_LIFETIME_MS;
  }
}

export * from './types';
