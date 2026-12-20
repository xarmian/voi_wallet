import {
  fetchOwnedAsaNfts,
  fetchArc69Metadata,
  __resetAsaNftForTests,
} from '..';
import { __resetPeraAssetMetadataForTests } from '@/services/assetMetadata/pera';
import { fetchBuffered } from '@/utils/fetchBuffered';
import { NetworkService } from '@/services/network';

jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: jest.fn() },
}));
jest.mock('@/utils/fetchBuffered');
const owner = 'A'.repeat(58);
const network = 'algorand-mainnet';
const cid = 'QmQZyq4b89RfaUw8GESPd2re4hJqB8bnm4kVHNtyQrHnnK';
const imageCid = 'QmfM89SDKizrDec6JoohuoZVBJGBUDCMRumJRHD5Q99Ffk';
const reserve = 'EEQYWGGBHRDAMTEVDPVOSDVX3HJQIG6K6IVNR3RXHYOHV64ZWAEISS4CTI';
const template = 'template-ipfs://{ipfscid:0:dag-pb:reserve:sha2-256}';
const gateway = 'https://ipfs.io/ipfs/';
const asset = (id: number, params: object = {}) => ({
  index: BigInt(id),
  params: {
    creator: owner,
    name: 'Chain ' + id,
    unitName: 'SPEC',
    decimals: 0,
    total: 1n,
    url: 'ipfs://' + cid + '#arc3',
    ...params,
  },
});
const holding = (id: number, amount: bigint | number = 1n) => ({
  assetId: BigInt(id),
  amount,
  isFrozen: id === 2004,
});
const account = (...assets: ReturnType<typeof holding>[]) => ({
  round: 50000000n,
  assets,
});
const getAccountInfo = jest.fn();
const getAssetInfo = jest.fn();
const getAssetConfigTransactions = jest.fn();
const originalFetch = global.fetch;
const ipfs = jest.fn();
const documentResponse = () => ({
  ok: true,
  headers: { get: () => null },
  text: async () =>
    JSON.stringify({
      name: 'MIRROR INSIDE',
      image: 'ipfs://' + imageCid,
      properties: { publisher: 'dartroom.xyz', creator: { name: 'x' } },
    }),
});
const request = jest.mocked(fetchBuffered);
const details = new Map<number, object>();
let tiers: object[];
const load = () => fetchOwnedAsaNfts(owner, network);

beforeEach(() => {
  jest.useFakeTimers();
  __resetAsaNftForTests();
  __resetPeraAssetMetadataForTests();
  const service = { getAccountInfo, getAssetInfo, getAssetConfigTransactions };
  jest
    .mocked(NetworkService.getInstance)
    .mockReturnValue(service as unknown as NetworkService);
  getAccountInfo.mockReset().mockResolvedValue(account(holding(2001)));
  getAssetInfo.mockReset().mockImplementation(async (id: number) => asset(id));
  getAssetConfigTransactions.mockReset();
  global.fetch = ipfs.mockReset().mockResolvedValue(documentResponse());
  details.clear();
  tiers = [];
  request.mockReset().mockImplementation(async (url) => {
    const id = Number(url.split('/').at(-2));
    return {
      ok: true,
      status: 200,
      statusText: '',
      json: async () =>
        id
          ? {
              asset_id: id,
              verification_tier: 'unverified',
              collectible: null,
              ...details.get(id),
            }
          : { results: tiers },
    };
  });
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it('lists only holdings with decimals 0, a balance of 1 and a total within the cap', async () => {
  getAccountInfo.mockResolvedValue(
    account(
      holding(2003),
      holding(2001, 1),
      holding(2004),
      holding(31566704, 1000000n),
      holding(2005),
      holding(2006),
      holding(2007),
      holding(2008),
      holding(2009),
      holding(0),
      holding(2 ** 53)
    )
  );
  getAssetInfo.mockImplementation(async (id: number) => ({
    ...asset(id, {
      decimals: id === 2005 ? 6 : 0,
      total:
        ({ 2003: 1000, 2006: 0, 2007: 1001 } as Record<number, number>)[id] ??
        1n,
      url: id === 2008 ? '' : 'ipfs://cid#i',
    }),
    deleted: id === 2009,
  }));
  const result = await load();
  expect(result.currentRound).toBe(50000000);
  expect(result.tokens.map((t) => t.asa?.assetId)).toEqual([2003, 2001, 2004]);
  expect(getAssetInfo).toHaveBeenCalledTimes(8);
  expect(getAssetConfigTransactions).not.toHaveBeenCalled();
});
it('compares holdings and totals as bigint', async () => {
  getAccountInfo.mockResolvedValue(
    account(holding(1, 1n), holding(2, 2n), holding(3))
  );
  getAssetInfo.mockImplementation(async (id: number) =>
    asset(id, { total: id === 3 ? 18446744073709551615n : 1n })
  );
  expect((await load()).tokens.map((t) => t.contractId)).toEqual([1]);
});
it('propagates account lookup failures', async () => {
  getAccountInfo.mockRejectedValue(new Error('unavailable'));
  await expect(load()).rejects.toThrow('unavailable');
});
it('drops assets Pera rates suspicious without fetching their metadata', async () => {
  getAccountInfo.mockResolvedValue(account(holding(1), holding(2)));
  tiers = [{ asset_id: 1, verification_tier: 'suspicious' }];
  details.set(2, { verification_tier: 'suspicious' });
  expect((await load()).tokens).toEqual([]);
  expect(ipfs).not.toHaveBeenCalled();
});
it('takes name, image and thumbnail from Pera when Pera has a collectible', async () => {
  getAssetInfo.mockResolvedValue(asset(2001, { url: '' }));
  details.set(2001, {
    collectible: {
      title: 'Ocean',
      description: 'Sea',
      thumbnail_url: 'https://example.org/thumb',
      media: [{ type: 'image', url: 'https://example.org/image' }],
      standards: ['arc3', 'other'],
    },
  });
  expect((await load()).tokens[0]).toMatchObject({
    metadata: { name: 'Ocean', description: 'Sea' },
    thumbnailUrl: 'https://example.org/thumb',
    imageUrl: 'https://example.org/image',
    asa: {
      source: 'pera',
      standards: ['arc3'],
      verificationTier: 'unverified',
    },
  });
  expect(ipfs).not.toHaveBeenCalled();
});
it('falls back to ARC-3 metadata over IPFS when Pera has no collectible', async () => {
  expect((await load()).tokens[0]).toMatchObject({
    metadataURI: gateway + cid,
    metadata: {
      name: 'MIRROR INSIDE',
      properties: { publisher: 'dartroom.xyz' },
    },
    imageUrl: gateway + imageCid,
    asa: { source: 'chain', standards: ['arc3'] },
  });
});
it('resolves an ARC-19 template from the reserve address', async () => {
  getAssetInfo.mockResolvedValue(
    asset(2001, { url: template + '#arc3', reserve })
  );
  expect((await load()).tokens[0].imageUrl).toBe(gateway + imageCid);
  expect(ipfs.mock.calls[0][0]).toBe(gateway + cid);
});
it('uses an ARC-19 URL that serves an image as the image', async () => {
  getAssetInfo.mockResolvedValue(asset(2001, { url: template, reserve }));
  const text = jest.fn();
  ipfs.mockResolvedValue({
    ok: true,
    headers: {
      get: (key: string) => (key === 'content-type' ? 'image/png' : null),
    },
    text,
  });
  expect((await load()).tokens[0].imageUrl).toBe(gateway + cid);
  expect(text).not.toHaveBeenCalled();
});
it('keeps an asset whose metadata failed, with its on-chain name and no image', async () => {
  ipfs.mockRejectedValueOnce(new Error('offline'));
  const token = (await load()).tokens[0];
  expect(token.metadata.name).toBe('Chain 2001');
  expect(token.imageUrl).toBeUndefined();
  await load();
  expect(ipfs).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(30000);
  expect((await load()).tokens[0].imageUrl).toBe(gateway + imageCid);
});
it('never runs more than four asset lookups or four metadata fetches at once', async () => {
  const range = (start: number) =>
    account(...Array.from({ length: 10 }, (_, i) => holding(start + i)));
  getAccountInfo
    .mockResolvedValueOnce(range(1))
    .mockResolvedValueOnce(range(11));
  const peaks = [0, 0],
    active = [0, 0];
  async function track(index: number) {
    peaks[index] = Math.max(peaks[index], ++active[index]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active[index]--;
  }
  getAssetInfo.mockImplementation(async (id: number) => {
    await track(0);
    return asset(id);
  });
  ipfs.mockImplementation(async () => {
    await track(1);
    return documentResponse();
  });
  const both = Promise.all([load(), load()]);
  await jest.advanceTimersByTimeAsync(500);
  expect((await both).flatMap((r) => r.tokens)).toHaveLength(20);
  expect(peaks).toEqual([4, 4]);
});
it('caches resolved NFTs per network and asset', async () => {
  await Promise.all([load(), load()]);
  const other = await fetchOwnedAsaNfts('B'.repeat(58), network);
  expect(other.tokens[0].owner).toBe('B'.repeat(58));
  expect(ipfs).toHaveBeenCalledTimes(1);
  expect(getAssetInfo).toHaveBeenCalledTimes(1);
  await fetchOwnedAsaNfts(owner, 'second');
  expect(ipfs).toHaveBeenCalledTimes(2);
});
it('labels every token with the requested network and keeps it JSON-serializable', async () => {
  const token = (await load()).tokens[0];
  expect(JSON.parse(JSON.stringify(token))).toMatchObject({
    networkId: network,
    contractId: 2001,
    tokenId: '2001',
    asa: { total: '1' },
  });
});
it('a refresh during an earlier pass uses its own budget', async () => {
  const ids = Array.from({ length: 9 }, (_, i) => i + 1);
  getAccountInfo.mockResolvedValue(account(...ids.map((id) => holding(id))));
  getAssetInfo.mockImplementation(async (id: number) => {
    await new Promise((resolve) => setTimeout(resolve, 11000));
    return asset(id);
  });
  const first = load();
  await jest.advanceTimersByTimeAsync(15000);
  const refresh = load();
  await jest.advanceTimersByTimeAsync(5000);
  expect((await first).tokens.map((t) => t.contractId)).toEqual(
    ids.slice(0, 4)
  );
  await jest.advanceTimersByTimeAsync(13000);
  expect((await refresh).tokens.map((t) => t.contractId)).toEqual(ids);
  expect(getAssetInfo).toHaveBeenCalledTimes(ids.length);
});
it('returns every candidate when the budget runs out', async () => {
  getAccountInfo.mockResolvedValue(
    account(...Array.from({ length: 15 }, (_, i) => holding(i + 1)))
  );
  ipfs.mockImplementation(() => new Promise(() => {}));
  const result = load();
  await jest.advanceTimersByTimeAsync(20000);
  const tokens = (await result).tokens;
  expect(tokens).toHaveLength(15);
  expect(tokens.every((t) => t.asa?.source === 'chain' && !t.imageUrl)).toBe(
    true
  );
});
it('marks a frozen holding', async () => {
  getAccountInfo.mockResolvedValue(account(holding(2004)));
  expect((await load()).tokens[0].asa?.frozen).toBe(true);
});
const tx = {
  round: 20,
  intraRoundOffset: 3,
  note: Buffer.from('{"standard":"arc69","description":"Season 2"}').toString(
    'base64'
  ),
};
const note = (id = 2004) => fetchArc69Metadata(network, id);
it('loads an ARC-69 note once per asset and caches it', async () => {
  getAssetConfigTransactions.mockResolvedValue({
    transactions: [tx],
    nextToken: 'n1',
  });
  await Promise.all([note(), note()]);
  expect(await note()).toEqual({ description: 'Season 2' });
  expect(getAssetConfigTransactions).toHaveBeenCalledTimes(1);
});
it('follows indexer pages up to the page cap', async () => {
  getAssetConfigTransactions
    .mockResolvedValue({ transactions: Array(50).fill(tx), nextToken: 'n2' })
    .mockResolvedValueOnce({
      transactions: Array(50).fill({ round: 1, intraRoundOffset: 0 }),
      nextToken: 'n1',
    });
  expect(await note()).toEqual({ description: 'Season 2' });
  expect(getAssetConfigTransactions).toHaveBeenCalledTimes(3);
  expect(getAssetConfigTransactions).toHaveBeenNthCalledWith(2, 2004, 'n1');
});
it('runs one indexer lookup per network at a time', async () => {
  let active = 0,
    peak = 0;
  getAssetConfigTransactions.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return { transactions: [] };
  });
  await Promise.all([note(1), note(2), note(3)]);
  expect(peak).toBe(1);
});
it('waits before retrying a failed indexer lookup', async () => {
  getAssetConfigTransactions
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ transactions: [tx] });
  expect(await note()).toBeNull();
  expect(await note()).toBeNull();
  expect(getAssetConfigTransactions).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(30000);
  expect(await note()).toEqual({ description: 'Season 2' });
});

it('resolves the metadata URI for a Pera ARC-3 collectible without a URL fragment', async () => {
  getAssetInfo.mockResolvedValue(asset(2001, { url: 'ipfs://' + cid }));
  details.set(2001, {
    collectible: {
      standards: ['arc3'],
      thumbnail_url: 'https://example.org/thumb',
    },
  });
  expect((await load()).tokens[0]).toMatchObject({
    metadataURI: gateway + cid,
    imageUrl: 'https://example.org/thumb',
  });
  expect(ipfs).not.toHaveBeenCalled();
});
it('retains the asset verification tier when the chain document fails', async () => {
  details.set(2001, { verification_tier: 'verified' });
  ipfs.mockRejectedValue(new Error('offline'));
  expect((await load()).tokens[0].asa?.verificationTier).toBe('verified');
});
it('caches queued Pera lookups that start after the discovery deadline', async () => {
  getAccountInfo.mockResolvedValue(
    account(...Array.from({ length: 12 }, (_, i) => holding(i + 1)))
  );
  request.mockImplementation(async (url) => {
    if (!url.includes('verified-assets'))
      await new Promise((resolve) => setTimeout(resolve, 15000));
    return {
      ok: true,
      status: 200,
      statusText: '',
      json: async () => ({
        results: [],
        asset_id: Number(url.split('/').at(-2)),
        verification_tier: 'verified',
      }),
    };
  });
  const loaded = load();
  await jest.advanceTimersByTimeAsync(20000);
  expect((await loaded).tokens).toHaveLength(12);
  await jest.advanceTimersByTimeAsync(30000);
  expect(request).toHaveBeenCalledTimes(13);
  const refreshed = await load();
  expect(refreshed.tokens.map((t) => t.asa?.verificationTier)).toEqual(
    Array(12).fill('verified')
  );
  expect(request).toHaveBeenCalledTimes(13);
});

it('keeps the published snapshot stable when a late response warms the cache', async () => {
  request.mockImplementation(async (url) => {
    if (!url.includes('verified-assets'))
      await new Promise((resolve) => setTimeout(resolve, 21000));
    return {
      ok: true,
      status: 200,
      statusText: '',
      json: async () => ({
        results: [],
        asset_id: 2001,
        verification_tier: 'verified',
      }),
    };
  });
  const loaded = load();
  await jest.advanceTimersByTimeAsync(20000);
  const snapshot = await loaded;
  const before = JSON.stringify(snapshot);
  await jest.advanceTimersByTimeAsync(1000);
  expect(JSON.stringify(snapshot)).toBe(before);
  expect((await load()).tokens[0].asa?.verificationTier).toBe('verified');
});
