import algosdk from 'algosdk';
import { getNetworkConfig } from '@/services/network/config';
import { shouldSkipForOffline } from '@/services/network/offline';
import { nfdGetJson } from '@/services/nfd/request';
import type { NetworkId } from '@/types/network';
import type { NameInfo, NameProvider, NameSearchResult } from './types';

const CACHE_MS = 5 * 60 * 1000;
const BATCH_SIZE = 20;

// Allow one optional segment and a root ending in .algo. Each label has 1–27
// characters (a-z, 0-9, or whole emoji, each counting as one).
//
// Each emoji has exactly one accepted spelling, so two names can't look
// identical while resolving to different accounts:
// - a pictograph must be an assigned emoji: unassigned code points all show
//   as the same missing-glyph box;
// - a pictograph shown as emoji by default takes no variation selector, and
//   one shown as text by default needs it;
// - a skin tone follows only a character that takes one;
// - a keycap needs its variation selector;
// - tag characters are invisible, so only the three subdivision flags Unicode
//   defines (England, Scotland, Wales) may carry them;
// - joined (ZWJ) sequences are refused: an undefined join shows as the
//   separate emoji, so it would look like the unjoined name;
// - regional-indicator flags are refused: several codes show the same flag
//   (the US Outlying Islands and the US, for example), depending on the
//   platform.
const ASCII = '[a-z0-9]';
const PICT = String.raw`(?=\p{Emoji})(?:\p{Emoji_Modifier_Base}\p{Emoji_Modifier}|(?=\p{Emoji_Presentation})\p{Extended_Pictographic}|(?!\p{Emoji_Presentation})\p{Extended_Pictographic}\uFE0F)`;
const TAG_FLAG = String.raw`\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}`;
const EMOJI = String.raw`(?:${TAG_FLAG}|${PICT}|[0-9#*]\uFE0F\u20E3)`;
const UNIT = `(?:${EMOJI}|${ASCII})`;
const LABEL = `${UNIT}{1,27}`;
const NFD_NAME = new RegExp(String.raw`^(?:${LABEL}\.)?${LABEL}\.algo$`, 'u');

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
    return NFD_NAME.test(input.trim().toLowerCase());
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
    console.warn('NFDomains lookup failed.');
    return undefined;
  }

  async getAddress(name: string): Promise<NameInfo | null> {
    const normalized = name.trim().toLowerCase();
    if (!this.isValidNameFormat(normalized)) return null;
    const cached = this.byName.get(normalized);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const record = await this.lookup(
      `${this.apiUrl}/nfd/${encodeURIComponent(normalized)}?view=brief`
    );
    if (record === undefined) return null;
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
        if (body !== undefined)
          this.byAddress.set(address, {
            value,
            expiresAt: Date.now() + CACHE_MS,
          });
      }
    }
    return results;
  }

  getName(address: string): Promise<NameInfo | null> {
    const existing = this.pending.get(address);
    if (existing) return existing;
    const request = this.getNames([address])
      .then((results) => results.get(address) ?? null)
      .finally(() => this.pending.delete(address));
    this.pending.set(address, request);
    return request;
  }

  async searchNames(pattern: string): Promise<NameSearchResult[]> {
    const label = pattern.trim().toLowerCase();
    if (label.length < 2) return [];
    const candidate = label.includes('.') ? label : `${label}.algo`;
    if (!this.isValidNameFormat(candidate)) return [];
    const result = await this.getAddress(candidate);
    return result ? [result] : [];
  }

  async getAvatarUrl(
    address: string,
    _fullSize?: boolean
  ): Promise<string | null> {
    return (await this.getName(address))?.avatar ?? null;
  }
}
