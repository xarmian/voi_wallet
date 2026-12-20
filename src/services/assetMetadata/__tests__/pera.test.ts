import { NetworkId } from '@/types/network';
import { fetchBuffered, type BufferedResponse } from '@/utils/fetchBuffered';
import {
  __resetPeraAssetMetadataForTests,
  getPeraAssetMetadata,
  isVerifiedTier,
  peraExplorerAssetUrl,
} from '../pera';

jest.mock('@/utils/fetchBuffered');
const request = jest.mocked(fetchBuffered);
const mainnet = NetworkId.ALGORAND_MAINNET;
const base = 'https://mainnet.api.perawallet.app/v1';
const list = base + '/public/verified-assets/';
const entry = (asset_id: unknown, verification_tier = 'verified') => ({
  asset_id,
  verification_tier,
});
const response = (body: unknown, status = 200): BufferedResponse => ({
  status,
  ok: status >= 200 && status < 300,
  statusText: '',
  json: async () => body,
});
const service = () => getPeraAssetMetadata(mainnet)!;

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  request.mockReset();
  __resetPeraAssetMetadataForTests();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('shares a service for the API and builds explorer links only for supported networks', () => {
  expect(service()).toBeDefined();
  expect(service()).toBe(service());
  expect(getPeraAssetMetadata(NetworkId.VOI_MAINNET)).toBeUndefined();
  expect(peraExplorerAssetUrl(mainnet, 31566704)).toBe(
    'https://explorer.perawallet.app/asset/31566704'
  );
  expect(peraExplorerAssetUrl(NetworkId.VOI_MAINNET, 31566704)).toBeUndefined();
});

it('rejects invalid IDs before fetching details or building links', async () => {
  for (const id of [0, -1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(peraExplorerAssetUrl(mainnet, id)).toBeUndefined();
    expect(await service().getAssetDetails(id)).toBeNull();
  }
  expect(request).not.toHaveBeenCalled();
});

it('counts only trusted and verified tiers as verified', () => {
  expect(isVerifiedTier('trusted')).toBe(true);
  expect(isVerifiedTier('verified')).toBe(true);
  expect(isVerifiedTier('unverified')).toBe(false);
  expect(isVerifiedTier('suspicious')).toBe(false);
  expect(isVerifiedTier(undefined)).toBe(false);
});

describe('verified assets', () => {
  it('filters malformed entries and follows only pages under the API base', async () => {
    const next = list + '?page=2';
    request
      .mockResolvedValueOnce(
        response({
          results: [
            entry(1),
            entry(2, 'trusted'),
            entry(3, 'other'),
            null,
            entry('4'),
            entry(-1),
            entry(0),
            entry(3.5),
            entry(2 ** 53),
          ],
          next,
        })
      )
      .mockResolvedValueOnce(
        response({
          results: [entry(5, 'suspicious'), entry(6, 'unverified')],
          next: 'https://example.com/v1/page3',
        })
      );
    expect([...(await service().getVerifiedTiers())]).toEqual([
      [1, 'verified'],
      [2, 'trusted'],
      [5, 'suspicious'],
      [6, 'unverified'],
    ]);
    expect(request.mock.calls).toEqual([
      [list, {}, 15000],
      [next, {}, 15000],
    ]);
  });

  it('keeps results for a malformed next page', async () => {
    request.mockResolvedValue(response({ results: [entry(1)], next: {} }));
    expect((await service().getVerifiedTiers()).get(1)).toBe('verified');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('caps pagination at 20 pages', async () => {
    request.mockResolvedValue(response({ results: [entry(1)], next: list }));
    await service().getVerifiedTiers();
    expect(request).toHaveBeenCalledTimes(20);
  });

  it('shares pending requests and caches the result for five minutes', async () => {
    request.mockResolvedValue(response({ results: [entry(1)] }));
    const [first, second] = await Promise.all([
      service().getVerifiedTiers(),
      service().getVerifiedTiers(),
    ]);
    expect(second).toBe(first);
    jest.advanceTimersByTime(299999);
    expect(await service().getVerifiedTiers()).toBe(first);
    expect(request).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    await service().getVerifiedTiers();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('retains the last complete map after a later page fails and backs off for 30 seconds', async () => {
    request
      .mockResolvedValueOnce(response({ results: [entry(1)] }))
      .mockResolvedValueOnce(
        response({ results: [entry(2)], next: list + '?page=2' })
      )
      .mockResolvedValueOnce(response(null, 503))
      .mockResolvedValueOnce(response({ results: [entry(3)] }));
    const first = await service().getVerifiedTiers();
    jest.advanceTimersByTime(300000);
    // The stale map is served while the refresh runs; it fails on page 2.
    expect(await service().getVerifiedTiers()).toBe(first);
    await jest.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(3);
    jest.advanceTimersByTime(29999);
    expect(await service().getVerifiedTiers()).toBe(first);
    expect(request).toHaveBeenCalledTimes(3);
    jest.advanceTimersByTime(1);
    expect(await service().getVerifiedTiers()).toBe(first);
    await jest.advanceTimersByTimeAsync(0);
    expect((await service().getVerifiedTiers()).get(3)).toBe('verified');
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('serves a stale map at once while a slow refresh runs', async () => {
    request.mockResolvedValueOnce(response({ results: [entry(1)] }));
    const first = await service().getVerifiedTiers();
    let finish: (value: BufferedResponse) => void = () => {};
    request.mockImplementationOnce(
      () => new Promise<BufferedResponse>((resolve) => (finish = resolve))
    );
    jest.advanceTimersByTime(300000);
    expect(await service().getVerifiedTiers()).toBe(first);
    expect(await service().getVerifiedTiers()).toBe(first);
    expect(request).toHaveBeenCalledTimes(2);
    finish(response({ results: [entry(2, 'trusted')] }));
    await jest.advanceTimersByTimeAsync(0);
    const next = await service().getVerifiedTiers();
    expect(next.get(2)).toBe('trusted');
    expect(next.has(1)).toBe(false);
  });

  it('backs off with an empty map on network and JSON errors without logging the body', async () => {
    request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      ...response(null),
      json: async () => {
        throw new SyntaxError('body contents');
      },
    });
    const empty = await service().getVerifiedTiers();
    expect(empty.size).toBe(0);
    expect(await service().getVerifiedTiers()).toBe(empty);
    expect(request).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(30000);
    expect((await service().getVerifiedTiers()).size).toBe(0);
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(jest.mocked(console.warn).mock.calls.flat().join(' ')).not.toContain(
      'body contents'
    );
  });
});

describe('asset details', () => {
  it.each([entry(2), entry(1, 'other'), null])(
    'rejects an invalid detail response %j',
    async (body) => {
      request.mockResolvedValue(response(body));
      expect(await service().getAssetDetails(1)).toBeNull();
    }
  );

  it.each(['http://example.com/logo.png', null])(
    'omits logo %s',
    async (logo) => {
      request.mockResolvedValue(response({ ...entry(1), logo }));
      expect(await service().getAssetDetails(1)).toStrictEqual({
        tier: 'verified',
      });
    }
  );

  it.each([200, 404])(
    'deduplicates and caches a %s for one hour',
    async (status) => {
      const logo = 'https://example.com/logo.png';
      request.mockResolvedValue(
        response({ ...entry(1, 'trusted'), logo }, status)
      );
      const results = await Promise.all([
        service().getAssetDetails(1),
        service().getAssetDetails(1),
      ]);
      const expected =
        status === 404 ? null : { tier: 'trusted', logoUrl: logo };
      expect(results).toEqual([expected, expected]);
      jest.advanceTimersByTime(3599999);
      expect(await service().getAssetDetails(1)).toEqual(expected);
      expect(request.mock.calls).toEqual([
        [base + '/public/assets/1/', {}, 15000],
      ]);
      jest.advanceTimersByTime(1);
      await service().getAssetDetails(1);
      expect(request).toHaveBeenCalledTimes(2);
    }
  );

  it('retries a server failure after 30 seconds', async () => {
    request
      .mockResolvedValueOnce(response(null, 500))
      .mockResolvedValueOnce(response(entry(1)));
    expect(await service().getAssetDetails(1)).toBeNull();
    jest.advanceTimersByTime(29999);
    expect(await service().getAssetDetails(1)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(await service().getAssetDetails(1)).toEqual({ tier: 'verified' });
  });

  it('a lookup joined by another caller still resolves after a discovery budget ends', async () => {
    request.mockImplementation(async (url) => {
      const id = Number(url.split('/').at(-2));
      if (id < 9) await new Promise((resolve) => setTimeout(resolve, 11000));
      return response({ ...entry(id), collectible: { title: 'Ocean' } });
    });
    const queued = Array.from({ length: 8 }, (_, i) =>
      service().getAssetDetails(i + 1)
    );
    const first = service().getAssetDetails(9);
    const joined = service().getAssetDetails(9);
    expect(request).toHaveBeenCalledTimes(4);
    await jest.advanceTimersByTimeAsync(21000);
    expect(request).toHaveBeenCalledTimes(8);
    await jest.advanceTimersByTimeAsync(1000);
    await Promise.all(queued);
    const expected = {
      tier: 'verified',
      collectible: { title: 'Ocean', standards: [] },
    };
    expect(await Promise.all([first, joined])).toEqual([expected, expected]);
    expect(await service().getAssetDetails(9)).toEqual(expected);
    expect(request).toHaveBeenCalledTimes(9);
  });

  it('runs at most four requests and starts queued IDs in order', async () => {
    const finish: (() => void)[] = [];
    request.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish.push(() => resolve(response(null, 404)));
        })
    );
    const calls = [1, 2, 3, 4, 5, 6, 5].map((id) =>
      service().getAssetDetails(id)
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(finish).toHaveLength(4);
    finish[2]();
    await calls[2];
    expect(finish).toHaveLength(5);
    expect(request.mock.calls[4][0]).toBe(base + '/public/assets/5/');
    finish[4]();
    await calls[4];
    expect(finish).toHaveLength(6);
    expect(request.mock.calls[5][0]).toBe(base + '/public/assets/6/');
    for (const i of [0, 1, 3, 5]) finish[i]();
    await Promise.all(calls);
    expect(request).toHaveBeenCalledTimes(6);
  });
});

async function collectibleDetails(collectible: unknown) {
  request.mockResolvedValue(response({ ...entry(2001), collectible }));
  return service().getAssetDetails(2001);
}
it('reads a collectible title, description, https thumbnail and first image', async () => {
  const details = await collectibleDetails({
    title: 'Sea\u200b',
    description: 'Blue\u202e',
    standards: ['arc3'],
    thumbnail_url: 'https://art/thumb',
    media: [
      { type: 'image', url: 'https://art/full' },
      { type: 'image', url: 'https://art/extra' },
    ],
    metadata: { properties: { Rank: 7, creator: { name: 'x' } } },
  });
  expect(details?.collectible).toEqual({
    title: 'Sea',
    description: 'Blue',
    standards: ['arc3'],
    thumbnailUrl: 'https://art/thumb',
    imageUrl: 'https://art/full',
    properties: { Rank: 7 },
  });
});
it('ignores collectible media that is not https or not an image', async () => {
  const details = await collectibleDetails({
    thumbnail_url: 'http://art/thumb',
    media: [
      null,
      { type: 'image', url: 'http://art/full' },
      { type: 'video', url: 'https://art/video' },
    ],
  });
  expect(details?.collectible).toEqual({ standards: [] });
});
it('still returns the tier when the collectible is malformed', async () => {
  expect(await collectibleDetails('bad')).toEqual({ tier: 'verified' });
});

it('counts a pending tier list toward the four-request limit', async () => {
  let finish!: () => void;
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(response({ results: [] }));
        })
    )
    .mockImplementation(() => new Promise(() => {}));
  const listRequest = service().getVerifiedTiers();
  for (const id of [1, 2, 3, 4]) void service().getAssetDetails(id);
  await jest.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledTimes(4);
  finish();
  await listRequest;
  expect(request).toHaveBeenCalledTimes(5);
});
