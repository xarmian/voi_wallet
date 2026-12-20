import { NetworkId } from '@/types/network';
import { PeraAssetMetadataService } from '@/services/assetMetadata/pera';
import { fetchBuffered } from '@/utils/fetchBuffered';
import { DeflexSwapService } from '..';

jest.mock('@/utils/fetchBuffered');
const service = DeflexSwapService.getInstance(NetworkId.ALGORAND_MAINNET);
const logo = 'https://example.com/token.png';

beforeEach(() => {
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
