import { safeDappText } from '@/utils/dappText';

export interface AssetSearchResult {
  assetId: number;
  name: string;
  unitName: string;
  total: bigint;
  decimals: number;
  creator: string;
}

interface AssetSearchSource {
  index: number | bigint | string;
  params?: {
    name?: string;
    unitName?: string;
    'unit-name'?: string;
    total: number | bigint | string;
    decimals: number | bigint | string;
    creator: string | { toString(): string };
  };
}

/** Give SDK models and indexer JSON the same exact-amount search shape. */
export function toAssetSearchResult(
  asset: AssetSearchSource
): AssetSearchResult {
  const { params } = asset;
  if (!params) {
    throw new Error(`Asset ${asset.index} has no parameters`);
  }
  const assetId = Number(asset.index);
  return {
    assetId,
    // Chosen by the asset's creator, so shown as safe text.
    name: safeDappText(params.name) || `Asset ${assetId}`,
    unitName:
      safeDappText(params.unitName) || safeDappText(params['unit-name']),
    total: BigInt(params.total),
    decimals: Number(params.decimals),
    creator: String(params.creator),
  };
}
