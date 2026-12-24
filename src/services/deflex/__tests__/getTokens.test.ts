import { NetworkId } from '@/types/network';
import { PeraAssetMetadataService } from '@/services/assetMetadata/pera';
import { fetchBuffered } from '@/utils/fetchBuffered';
import { DeflexSwapService } from '..';

jest.mock('@/utils/fetchBuffered');
const service = DeflexSwapService.getInstance(NetworkId.ALGORAND_MAINNET);
const logo = 'https://example.com/token.png';

beforeEach(() => {
  service.clearCache();
  const token = {
    unit_name: 'A',
    name: 'Token A',
    decimals: 6,
    logo: { png: logo },
  };
  jest.mocked(fetchBuffered).mockResolvedValue({
    ok: true,
    status: 200,
    statusText: '',
    json: async () => ({
      1: token,
      2: token,
      3: token,
      4: token,
      5: token,
      6: { ...token, deleted: true },
    }),
  });
});
afterEach(() => jest.restoreAllMocks());

it('uses only Pera tiers for verification and retains Tinyman icons', async () => {
  jest
    .spyOn(PeraAssetMetadataService.prototype, 'getVerifiedTiers')
    .mockResolvedValue(
      new Map([
        [1, 'trusted'],
        [2, 'verified'],
        [3, 'unverified'],
        [4, 'suspicious'],
      ] as const)
    );
  const tokens = await service.getTokens(true);
  expect(tokens.map((t) => [t.id, t.verificationTier, t.verified])).toEqual([
    [1, 'trusted', true],
    [2, 'verified', true],
    [3, 'unverified', false],
    [4, 'suspicious', false],
    [5, undefined, false],
  ]);
  expect(tokens[0].logoUrl).toBe(logo);
});

it('loads the directory without verification when Pera fails', async () => {
  jest
    .spyOn(PeraAssetMetadataService.prototype, 'getVerifiedTiers')
    .mockRejectedValue(new Error('offline'));
  const tokens = await service.getTokens(true);
  expect(tokens).toHaveLength(5);
  expect(
    tokens.every(
      (t) => t.verified === false && t.verificationTier === undefined
    )
  ).toBe(true);
});

describe('when the directory cannot be loaded', () => {
  const offline = new Error('offline');

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest
      .spyOn(PeraAssetMetadataService.prototype, 'getVerifiedTiers')
      .mockResolvedValue(new Map());
  });

  it('rejects with the original error when nothing is cached', async () => {
    jest.mocked(fetchBuffered).mockRejectedValue(offline);
    await expect(service.getTokens()).rejects.toBe(offline);
  });

  it('rejects with the status of an error response', async () => {
    jest.mocked(fetchBuffered).mockResolvedValue({
      ok: false,
      status: 503,
      statusText: '',
      json: async () => ({}),
    });
    await expect(service.getTokens()).rejects.toMatchObject({
      name: 'DeflexApiError',
      statusCode: 503,
    });
  });

  it('answers the cached list, also an expired one', async () => {
    const cached = await service.getTokens();
    expect(cached).toHaveLength(5);
    jest.mocked(fetchBuffered).mockRejectedValue(offline);

    await expect(service.getTokens(true)).resolves.toBe(cached);

    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 3600 * 1000);
    await expect(service.getTokens()).resolves.toBe(cached);
    expect(fetchBuffered).toHaveBeenCalledTimes(3);
  });

  it('answers lookups without an error', async () => {
    jest.mocked(fetchBuffered).mockRejectedValue(offline);
    await expect(service.isTokenSwappable(1)).resolves.toBe(false);
    await expect(service.getTokenById(1)).resolves.toBeUndefined();
    await expect(service.searchTokens('A')).resolves.toEqual([]);
  });
});

it('answers a directory that is really empty', async () => {
  jest
    .spyOn(PeraAssetMetadataService.prototype, 'getVerifiedTiers')
    .mockResolvedValue(new Map());
  jest.mocked(fetchBuffered).mockResolvedValue({
    ok: true,
    status: 200,
    statusText: '',
    json: async () => ({}),
  });
  await expect(service.getTokens()).resolves.toEqual([]);
});
