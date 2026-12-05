import algosdk from 'algosdk';
import { NetworkService, toAssetSearchResult } from '../index';
import { NetworkId } from '@/types/network';

const creator = algosdk.encodeAddress(new Uint8Array(32));
const sdkAsset = new algosdk.modelsv2.Asset({
  index: 31566704n,
  params: new algosdk.modelsv2.AssetParams({
    total: 18446744073709551615n,
    decimals: 6,
    unitName: 'USDC',
    name: 'USDC',
    creator,
  }),
});
const jsonAsset = {
  index: 302190,
  params: {
    total: 10000000000,
    decimals: 6,
    'unit-name': 'aUSDC',
    name: 'Wrapped USDC',
    creator,
  },
};
const expectedSdk = {
  assetId: 31566704,
  name: 'USDC',
  unitName: 'USDC',
  total: 18446744073709551615n,
  decimals: 6,
  creator,
};
const expectedJson = {
  assetId: 302190,
  name: 'Wrapped USDC',
  unitName: 'aUSDC',
  total: 10000000000n,
  decimals: 6,
  creator,
};

afterEach(() => jest.restoreAllMocks());

describe('asset search normalisation', () => {
  it('preserves the exact u64 total from the SDK model', () => {
    expect(typeof sdkAsset.params!.creator).toBe('string');
    expect(toAssetSearchResult(sdkAsset)).toEqual(expectedSdk);
  });

  it('normalises indexer JSON numbers and the hyphenated unit name', () => {
    expect(toAssetSearchResult(jsonAsset)).toEqual(expectedJson);
  });

  it('accepts numeric strings and an Address object, with unnamed defaults', () => {
    expect(
      toAssetSearchResult({
        index: '31566704',
        params: {
          total: '18446744073709551615',
          decimals: '6',
          creator: algosdk.Address.fromString(creator),
        },
      })
    ).toEqual({ ...expectedSdk, name: 'Asset 31566704', unitName: '' });
  });

  it('normalises ID searches without changing getAssetInfo', async () => {
    const service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
    jest.spyOn(service.getAlgodClient(), 'getAssetByID').mockReturnValue({
      do: async () => sdkAsset,
    } as ReturnType<algosdk.Algodv2['getAssetByID']>);
    expect(await service.getAssetInfo(31566704)).toBe(sdkAsset);
    expect(await service.searchAssets('31566704')).toEqual({
      assets: [expectedSdk],
    });
  });

  it.each([false, true])(
    'normalises indexer results and retains pagination (unit fallback: %s)',
    async (fallback) => {
      const fetch = jest.spyOn(global, 'fetch');
      const response = (body: unknown) =>
        ({ ok: true, text: async () => JSON.stringify(body) }) as Response;
      if (fallback) fetch.mockResolvedValueOnce(response({ assets: [] }));
      fetch.mockResolvedValueOnce(
        response({ assets: [jsonAsset], nextToken: 'next-page' })
      );
      const service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
      expect(await service.searchAssets('USDC')).toEqual({
        assets: [expectedJson],
        nextToken: 'next-page',
      });
      expect(fetch).toHaveBeenCalledTimes(fallback ? 2 : 1);
    }
  );
});
