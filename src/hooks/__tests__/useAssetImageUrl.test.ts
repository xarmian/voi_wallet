import { act, renderHook } from '@testing-library/react-native';
import { __resetPeraAssetMetadataForTests } from '@/services/assetMetadata/pera';
import { NetworkId } from '@/types/network';
import { fetchBuffered } from '@/utils/fetchBuffered';
import { useAssetImageUrl } from '../useAssetImageUrl';

jest.mock('@/utils/fetchBuffered');

const ALGO = NetworkId.ALGORAND_MAINNET;
const LOGO = 'https://example.com/logo.png';

type Asset = Parameters<typeof useAssetImageUrl>[1];
const imageUrlOf = async (asset: Asset, networkId: NetworkId = ALGO) => {
  const { result } = await renderHook(() => useAssetImageUrl(networkId, asset));
  await act(async () => {});
  return result.current;
};

beforeEach(() => {
  __resetPeraAssetMetadataForTests();
  jest.mocked(fetchBuffered).mockResolvedValue({
    ok: true,
    status: 200,
    statusText: '',
    json: async () => ({
      asset_id: 7,
      verification_tier: 'verified',
      logo: LOGO,
    }),
  });
});

it.each([undefined, '', 'not a url'])(
  "falls back to Pera's logo when the asset's image is %p",
  async (imageUrl) => {
    expect(await imageUrlOf({ assetId: 7, imageUrl })).toBe(LOGO);
  }
);

it("normalizes the asset's own image and makes no request", async () => {
  expect(await imageUrlOf({ assetId: 7, imageUrl: 'ipfs://cid#arc3' })).toBe(
    'https://ipfs.io/ipfs/cid'
  );
  expect(fetchBuffered).not.toHaveBeenCalled();
});

it.each<[string, Asset, NetworkId]>([
  ['no asset', undefined, ALGO],
  ['the native token', { assetId: 0 }, ALGO],
  ['an ARC-200 token', { assetId: 7, assetType: 'arc200' }, ALGO],
  ['an ARC-72 token', { assetId: 7, assetType: 'arc72' }, ALGO],
  ['a network without Pera', { assetId: 7 }, NetworkId.VOI_MAINNET],
])('has no image and makes no request for %s', async (_, asset, networkId) => {
  expect(await imageUrlOf(asset, networkId)).toBeUndefined();
  expect(fetchBuffered).not.toHaveBeenCalled();
});
