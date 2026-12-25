import algosdk from 'algosdk';
import { getNetworkConfig } from '@/services/network/config';
import { shouldSkipForOffline } from '@/services/network/offline';
import { nfdGetJson } from '@/services/nfd/request';
import type { NetworkId } from '@/types/network';
import type { NameInfo, NameProvider, NameSearchResult } from './types';

const CACHE_MS = 5 * 60 * 1000;
const BATCH_SIZE = 20;
const LOOKUP_FAILED = 'NFDomains lookup failed.';
// The API refuses a longer search prefix.
const MAX_PREFIX = 32;
const NAME_START = /^[a-z0-9]{1,27}(?:\.[a-z0-9]{0,27}){0,2}$/;

type CacheEntry = { value: NameInfo | null; expiresAt: number };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOwned(
  record: unknown
): record is Record<string, unknown> & { name: string } {
  return (
    isObject(record) &&
    record.state === 'owned' &&
    record.expired !== true &&
    typeof record.name === 'string'
  );
}

function avatarOf(properties: unknown): string | undefined {
  if (!isObject(properties)) return;
  const { verified, userDefined } = properties;
  const avatar =
    (isObject(verified) ? verified.avatar : undefined) ??
    (isObject(userDefined) ? userDefined.avatar : undefined);
  if (typeof avatar !== 'string') return;
  try {
    const url = new URL(avatar);
    if (url.protocol === 'https:' && url.hostname === 'images.nf.domains')
      return avatar;
  } catch {
    // An invalid avatar does not invalidate the name.
  }
}

export class NfdNameService implements NameProvider {
  readonly unresolvedMessage =
    "Name not found, or it can't receive payments (expired or for sale)";
  private static readonly instances = new Map<NetworkId, NfdNameService>();
  private readonly byName = new Map<string, CacheEntry>();
  private readonly byAddress = new Map<string, CacheEntry>();
  private readonly pending = new Map<string, Promise<NameInfo | null>>();

  constructor(
    private readonly apiUrl: string,
    private readonly fetchImpl?: typeof fetch
  ) {}

  static forNetwork(id: NetworkId | undefined): NfdNameService | null {
    if (id === undefined) return null;
    const { names } = getNetworkConfig(id).capabilities;
    if (names?.provider !== 'nfd') return null;
    let instance = this.instances.get(id);
    if (!instance) {
      instance = new NfdNameService(names.apiUrl);
      this.instances.set(id, instance);
    }
    return instance;
  }

  isValidNameFormat(input: string): boolean {
    return /^(?:[a-z0-9]{1,27}\.)?[a-z0-9]{1,27}\.algo$/.test(
      input.trim().toLowerCase()
    );
  }

  // A 404 is a cacheable miss. A failed request must leave the cache alone.
  private async lookup(
    url: string
  ): Promise<Record<string, unknown> | null | undefined> {
    if (!shouldSkipForOffline('nfd')) {
      try {
        const { status, ok, body } = await nfdGetJson(url, {
          timeoutMs: 10000,
          fetchImpl: this.fetchImpl,
        });
        if (status === 404) return null;
        if (ok && isObject(body)) return body;
      } catch {
        // Never log the request or error, which can include a name or address.
      }
    }
    console.warn(LOOKUP_FAILED);
    return undefined;
  }

  async getAddress(name: string): Promise<NameInfo | null> {
    const value = await this.resolve(name);
    if (value === undefined) throw new Error(LOOKUP_FAILED);
    return value;
  }

  /** Undefined only when the request failed. */
  private async resolve(name: string): Promise<NameInfo | null | undefined> {
    const normalized = name.trim().toLowerCase();
    if (!this.isValidNameFormat(normalized)) return null;
    const cached = this.byName.get(normalized);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const record = await this.lookup(
      `${this.apiUrl}/nfd/${encodeURIComponent(normalized)}?view=brief`
    );
    if (record === undefined) return undefined;
    let value: NameInfo | null = null;
    if (record !== null) {
      if (
        !isOwned(record) ||
        record.name.toLowerCase() !== normalized ||
        typeof record.depositAccount !== 'string' ||
        !algosdk.isValidAddress(record.depositAccount)
      )
        return null;
      value = {
        name: record.name,
        address: record.depositAccount,
        avatar: avatarOf(record.properties),
      };
    }
    this.byName.set(normalized, { value, expiresAt: Date.now() + CACHE_MS });
    return value;
  }

  async getNames(addresses: string[]): Promise<Map<string, NameInfo | null>> {
    const results = new Map<string, NameInfo | null>();
    const missing: string[] = [];
    for (const address of new Set(addresses)) {
      const cached = this.byAddress.get(address);
      if (!algosdk.isValidAddress(address)) results.set(address, null);
      else if (cached && cached.expiresAt > Date.now())
        results.set(address, cached.value);
      else missing.push(address);
    }

    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
      const batch = missing.slice(i, i + BATCH_SIZE);
      const url = new URL('/nfd/lookup', this.apiUrl);
      for (const address of batch) url.searchParams.append('address', address);
      url.searchParams.set('view', 'thumbnail');
      const body = await this.lookup(url.toString());
      if (body === undefined) continue;
      for (const address of batch) {
        const record = body?.[address];
        let value: NameInfo | null = null;
        if (
          isOwned(record) &&
          this.isValidNameFormat(record.name) &&
          (record.depositAccount === address ||
            (Array.isArray(record.caAlgo) && record.caAlgo.includes(address)))
        ) {
          value = {
            name: record.name,
            address,
            avatar: avatarOf(record.properties),
          };
        }
        results.set(address, value);
        this.byAddress.set(address, {
          value,
          expiresAt: Date.now() + CACHE_MS,
        });
      }
    }
    return results;
  }

  /**
   * Maps each address to the name it has now, or to null when its saved name is
   * definitely no longer its own. An address left out is unknown: keep its name.
   */
  async checkNames(
    saved: { address: string; name?: string }[]
  ): Promise<Map<string, NameInfo | null>> {
    const results = await this.getNames(saved.map(({ address }) => address));
    let failed = false;
    for (const { address, name } of saved) {
      if (!name || results.get(address) !== null) continue;
      // The reverse lookup finds only linked addresses, so a name it misses can
      // still belong to this one. A failure (offline, rate limit) ends the checks.
      const current = failed ? undefined : await this.resolve(name);
      if (current === undefined) {
        failed = true;
        results.delete(address);
      } else if (current?.address === address) {
        results.set(address, current);
      }
    }
    return results;
  }

  getName(address: string): Promise<NameInfo | null> {
    return this.lookUpName(address).catch(() => null);
  }

  lookUpName(address: string): Promise<NameInfo | null> {
    const existing = this.pending.get(address);
    if (existing) return existing;
    const request = this.getNames([address])
      .then((results) => {
        const value = results.get(address);
        if (value === undefined) throw new Error(LOOKUP_FAILED);
        return value;
      })
      .finally(() => this.pending.delete(address));
    this.pending.set(address, request);
    return request;
  }

  async searchNames(pattern: string): Promise<NameSearchResult[]> {
    const text = pattern.trim().toLowerCase();
    if (text.length < 2 || !NAME_START.test(text)) return [];

    // Anyone's segment can look like a main name (alice.other.algo), so
    // segments are offered only once the text can't become <label>.algo.
    const [label] = text.split('.');
    const mainOnly = `${label}.algo`.startsWith(text);
    // A .voi name is not an NFD one, and alice.voi.algo can be anyone's.
    if (!mainOnly && `${label}.voi`.startsWith(text)) return [];

    const url = new URL('/nfd/v2/search', this.apiUrl);
    url.searchParams.set('prefix', text.slice(0, MAX_PREFIX));
    url.searchParams.set('state', 'owned');
    url.searchParams.set('sort', 'nameAsc');
    url.searchParams.set('limit', '20');
    url.searchParams.set('view', 'thumbnail');
    if (mainOnly) url.searchParams.set('segmentRoot', 'true');

    const nfds: unknown = (await this.lookup(url.toString()))?.nfds;
    // Reject, so that callers can tell a failed search from one with no match.
    if (!Array.isArray(nfds)) throw new Error('NFDomains search failed.');

    const results: NameSearchResult[] = [];
    for (const record of nfds as unknown[]) {
      if (
        isOwned(record) &&
        this.isValidNameFormat(record.name) &&
        record.name.toLowerCase().startsWith(text) &&
        typeof record.depositAccount === 'string' &&
        algosdk.isValidAddress(record.depositAccount)
      ) {
        const value = {
          name: record.name,
          address: record.depositAccount,
          avatar: avatarOf(record.properties),
        };
        results.push(value);
        // Resolving a listed name must give the address that was listed, not
        // one from an older lookup.
        this.byName.set(record.name.toLowerCase(), {
          value,
          expiresAt: Date.now() + CACHE_MS,
        });
      }
    }
    return results;
  }

  async getAvatarUrl(
    address: string,
    _fullSize?: boolean
  ): Promise<string | null> {
    return (await this.getName(address))?.avatar ?? null;
  }
}
