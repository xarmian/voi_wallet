import { useEffect, useState } from 'react';
import {
  getPeraAssetMetadata,
  type PeraAssetDetails,
} from '@/services/assetMetadata/pera';
import type { NetworkId } from '@/types/network';

export function usePeraAssetDetails(
  networkId: NetworkId,
  assetId: number,
  enabled: boolean
): PeraAssetDetails | null | undefined {
  const service = enabled ? getPeraAssetMetadata(networkId) : undefined;
  const [result, setResult] = useState<{
    networkId: NetworkId;
    assetId: number;
    details: PeraAssetDetails | null;
  }>();

  // Clear the previous badge before a recycled row can display it.
  if (
    result &&
    (!service || result.networkId !== networkId || result.assetId !== assetId)
  ) {
    setResult(undefined);
  }

  useEffect(() => {
    if (!service) return;
    let active = true;
    service.getAssetDetails(assetId).then((details) => {
      if (active) setResult({ networkId, assetId, details });
    });
    return () => {
      active = false;
    };
  }, [service, networkId, assetId]);

  return result?.details;
}
