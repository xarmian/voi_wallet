import { ASA_NFT } from '@/constants/nft';
import {
  getPeraAssetMetadata,
  type PeraCollectible,
} from '@/services/assetMetadata/pera';
import { NetworkService } from '@/services/network';
import type { NetworkId } from '@/types/network';
import type {
  AsaNftInfo,
  AsaNftStandard,
  NFTCollectionResponse,
  NFTToken,
  NFTMetadata,
} from '@/types/nft';
import { resolveArc19Url } from '@/utils/arc19';
import { normalizeAssetImageUrl } from '@/utils/assetImages';
import { safeDappText } from '@/utils/dappText';
import { withTimeout } from '@/utils/withTimeout';
import { fetchMetadataDocument } from './fetchDocument';
import {
  type Arc69Metadata,
  type ConfigTransaction,
  httpsUrl,
  isArc3,
  latestArc69,
  parseArc3,
  plainImageUrl,
  substituteId,
} from './standards';

interface Holding {
  assetId: number | bigint;
  amount: number | bigint;
  isFrozen: boolean;
}

interface Candidate {
  name?: string;
  unitName?: string;
  total: string;
  creator: string;
  reserve?: string;
  url: string;
}

interface Media {
  metadata: Partial<NFTMetadata>;
  standards: AsaNftStandard[];
  thumbnailUrl?: string;
}

// Each network shares its slots across accounts and overlapping refreshes.
// Cache only asset data. Ownership and freeze status come from the current account.
// A lookup that found nothing gives null. With `failureTtl` one that failed does
// too, for that long; without it, the lookup rejects and the next get repeats it.
class LookupCache<T> {
  private readonly entries = new Map<
    string | number,
    { result: Promise<T | null>; expires: number }
  >();
  private readonly queue: (() => void)[] = [];
  private active = 0;
  constructor(
    private readonly limit: number,
    private readonly failureTtl?: number
  ) {}

  get(key: string | number, load: () => Promise<T | null>): Promise<T | null> {
    const existing = this.entries.get(key);
    if (existing && existing.expires > Date.now()) return existing.result;
    const entry = { result: this.run(load), expires: Infinity };
    this.entries.set(key, entry);
    entry.result = entry.result.then(
      (value) => {
        entry.expires = Date.now() + ASA_NFT.RESOLVED_TTL_MS;
        return value;
      },
      (error) => {
        if (this.failureTtl === undefined) {
          this.entries.delete(key);
          throw error;
        }
        entry.expires = Date.now() + this.failureTtl;
        return null;
      }
    );
    return entry.result;
  }

  private async run(load: () => Promise<T | null>) {
    if (this.active < this.limit) this.active++;
    else await new Promise<void>((resolve) => this.queue.push(resolve));
    try {
      return await load();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}

class State {
  params = new LookupCache<Candidate>(ASA_NFT.PARAMS_CONCURRENCY);
  media = new LookupCache<Media>(
    ASA_NFT.METADATA_CONCURRENCY,
    ASA_NFT.RETRY_DELAY_MS
  );
  notes = new LookupCache<Arc69Metadata>(
    ASA_NFT.NOTE_CONCURRENCY,
    ASA_NFT.RETRY_DELAY_MS
  );
}
const states = new Map<NetworkId, State>();
function stateFor(networkId: NetworkId) {
  let state = states.get(networkId);
  if (!state) {
    state = new State();
    states.set(networkId, state);
  }
  return state;
}
export function __resetAsaNftForTests() {
  states.clear();
}

async function getCandidate(
  service: NetworkService,
  id: number
): Promise<Candidate | null> {
  const asset = await service.getAssetInfo(id);
  const params = asset?.params;
  if (
    asset?.deleted ||
    params?.deleted ||
    params?.decimals !== 0 ||
    params.total == null
  )
    return null;
  const total = BigInt(params.total);
  if (total < 1n || total > ASA_NFT.MAX_TOTAL) return null;
  return {
    name: safeDappText(params.name) || undefined,
    unitName: safeDappText(params.unitName) || undefined,
    total: total.toString(),
    creator: String(params.creator ?? ''),
    reserve: params.reserve?.toString(),
    url: typeof params.url === 'string' ? params.url.trim() : '',
  };
}

function peraMedia(collectible: PeraCollectible): Media {
  return {
    metadata: {
      name: collectible.title,
      description: collectible.description,
      image: collectible.imageUrl ?? collectible.thumbnailUrl,
      properties: collectible.properties,
    },
    thumbnailUrl: collectible.thumbnailUrl,
    standards: collectible.standards.filter(
      (s): s is AsaNftStandard => s === 'arc3' || s === 'arc19' || s === 'arc69'
    ),
  };
}

async function chainMedia(
  id: number,
  url: string,
  arc3: boolean,
  arc19: boolean
): Promise<Media> {
  const doc = await fetchMetadataDocument(url);
  const standards: AsaNftStandard[] = arc19 ? ['arc19'] : [];
  if (doc.kind === 'json') {
    const metadata = parseArc3(doc.value, url, id);
    if (metadata) return { metadata, standards: [...standards, 'arc3'] };
  } else if (!arc3) {
    return {
      metadata: {
        image: doc.contentType.startsWith('image/') ? url : undefined,
      },
      standards,
    };
  }
  throw new Error('Invalid ARC-3 metadata');
}

export async function fetchOwnedAsaNfts(
  owner: string,
  networkId: NetworkId
): Promise<NFTCollectionResponse> {
  const service = NetworkService.getInstance(networkId);
  const info = await service.getAccountInfo(owner);
  const holdings: Holding[] = (info.assets ?? []).filter(
    (h: Holding) =>
      BigInt(h.amount) === 1n &&
      Number.isSafeInteger(Number(h.assetId)) &&
      Number(h.assetId) > 0
  );
  const currentRound = Number(info.round ?? 0);
  if (!holdings.length) return { currentRound, tokens: [] };

  const state = stateFor(networkId);
  const deadline = Date.now() + ASA_NFT.BUDGET_MS;
  const pera = getPeraAssetMetadata(networkId);
  const tiers = pera
    ? withTimeout(
        pera.getVerifiedTiers(),
        4000,
        () => new Error('Pera list timed out')
      ).catch(() => undefined)
    : undefined;
  const results: (NFTToken | undefined)[] = new Array(holdings.length);
  // Holdings known to be an NFT or not. The others were not looked up: the
  // lookup failed or the time ran out.
  const answered = new Set<number>();

  // Each pass stops waiting independently while shared lookups fill the caches.
  async function beforeDeadline<T>(
    promise: Promise<T>
  ): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<undefined>((finish) => {
          timer = setTimeout(
            () => finish(undefined),
            Math.max(0, deadline - Date.now())
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function resolve(holding: Holding, index: number) {
    const id = Number(holding.assetId);
    const params = await beforeDeadline(
      state.params.get(id, () => getCandidate(service, id))
    );
    if (params === null) answered.add(index);
    if (!params || Date.now() >= deadline) return;
    const tier = (await tiers)?.get(id);
    if (tier === 'suspicious') {
      answered.add(index);
      return;
    }
    const { url, name, unitName, creator, total } = params;
    const arc19 = url.startsWith('template-ipfs://');
    const arc3 = isArc3(name, url);
    const resolved = arc19 ? resolveArc19Url(url, params.reserve) : url;
    const documentUrl = resolved
      ? httpsUrl(normalizeAssetImageUrl(substituteId(resolved, id)))
      : undefined;
    const asa: AsaNftInfo = {
      assetId: id,
      unitName,
      total,
      creator,
      frozen: holding.isFrozen === true,
      source: 'chain',
      verificationTier: tier,
      standards: [],
    };
    if (arc19) asa.standards.push('arc19');
    if (arc3) asa.standards.push('arc3');
    const base: NFTToken = {
      networkId,
      owner,
      contractId: id,
      tokenId: String(id),
      metadataURI: arc3 && documentUrl ? documentUrl : url,
      approved: '',
      mintRound: 0,
      isBurned: false,
      asa,
      metadata: { name: name ?? 'Token #' + id },
    };
    // Publish the on-chain fallback before any potentially slow media request.
    if (url) {
      results[index] = base;
      answered.add(index);
    }
    const details = pera
      ? await beforeDeadline(pera.getAssetDetails(id))
      : undefined;
    // Without a URL only these details can tell that it is an NFT.
    if (Date.now() < deadline) answered.add(index);
    if (details?.tier === 'suspicious') {
      results[index] = undefined;
      return;
    }
    if (Date.now() >= deadline || (!url && !details?.collectible)) return;
    const verificationTier = details?.tier ?? tier;
    if (url && verificationTier !== tier) {
      results[index] = { ...base, asa: { ...asa, verificationTier } };
    }
    let media: Media | null | undefined;
    if (details?.collectible) {
      media = peraMedia(details.collectible);
    } else if (arc3 || arc19) {
      if (!documentUrl) return;
      media = await beforeDeadline(
        state.media.get(id + ':' + documentUrl, () =>
          chainMedia(id, documentUrl, arc3, arc19)
        )
      );
    } else {
      media = { metadata: { image: plainImageUrl(url) }, standards: [] };
    }
    if (!media) return;
    results[index] = {
      ...base,
      metadata: {
        ...media.metadata,
        name: media.metadata.name ?? base.metadata.name,
      },
      imageUrl: media.metadata.image,
      thumbnailUrl: media.thumbnailUrl,
      metadataURI:
        documentUrl && media.standards.includes('arc3')
          ? documentUrl
          : base.metadataURI,
      asa: {
        ...asa,
        verificationTier,
        source: details?.collectible ? 'pera' : 'chain',
        standards: media.standards,
      },
    };
  }

  // Take a snapshot at the deadline. In-flight reads may still warm the cache.
  const pending = Promise.allSettled(holdings.map(resolve));
  await withTimeout(
    pending,
    ASA_NFT.BUDGET_MS,
    () => new Error('Discovery deadline reached')
  ).catch(() => undefined);
  return {
    currentRound,
    tokens: results.filter((token): token is NFTToken => !!token),
    ...(answered.size < holdings.length && { incomplete: true as const }),
  };
}

export function fetchArc69Metadata(
  networkId: NetworkId,
  assetId: number
): Promise<Arc69Metadata | null> {
  return stateFor(networkId).notes.get(assetId, async () => {
    const service = NetworkService.getInstance(networkId);
    const asset = await service.getAssetInfo(assetId);
    const manager = asset?.params?.manager?.toString();
    if (manager) {
      // Account history is newest first. Filtering can leave a short page.
      const transactions: ConfigTransaction[] = [];
      let next: string | undefined;
      for (let i = 0; i < ASA_NFT.MAX_NOTE_PAGES; i++) {
        const page = await service.getManagerAssetConfigTransactions(
          manager,
          assetId,
          next
        );
        transactions.push(...page.transactions);
        const metadata = latestArc69(transactions);
        if (metadata) return metadata;
        if (!page.nextToken) break;
        next = page.nextToken;
      }
    }
    // The transaction that handed the asset to its current manager was sent by
    // the previous manager, so without a note in the manager's own history the
    // asset history (oldest first) is read instead.
    const transactions: ConfigTransaction[] = [];
    let next: string | undefined;
    for (let i = 0; i < ASA_NFT.MAX_NOTE_PAGES; i++) {
      const page = await service.getAssetConfigTransactions(assetId, next);
      transactions.push(...page.transactions);
      if (!page.nextToken || page.transactions.length < ASA_NFT.NOTE_PAGE_LIMIT)
        break;
      next = page.nextToken;
    }
    return latestArc69(transactions);
  });
}
