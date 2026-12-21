import { usePeraAssetDetails } from '@/hooks/usePeraAssetDetails';
import { networkCapability } from '@/services/network/config';
import type { NetworkId } from '@/types/network';
import { normalizeAssetImageUrl } from '@/utils/assetImages';

/**
 * The image to show for an asset: its own when it has a usable one, otherwise
 * Pera's logo on a network Pera covers. Pera is asked only when it is needed.
 */
export function useAssetImageUrl(
  networkId: NetworkId,
  asset:
    | {
        assetId: number;
        assetType?: 'asa' | 'arc200' | 'arc72';
        imageUrl?: string;
      }
    | undefined
): string | undefined {
  const ownUrl = normalizeAssetImageUrl(asset?.imageUrl);
  const assetId = asset?.assetId ?? 0;
  const askPera =
    !ownUrl &&
    assetId > 0 &&
    asset?.assetType !== 'arc200' &&
    asset?.assetType !== 'arc72' &&
    !!networkCapability(networkId, 'assetMetadata');
  const details = usePeraAssetDetails(networkId, assetId, askPera);
  return ownUrl ?? normalizeAssetImageUrl(details?.logoUrl);
}
