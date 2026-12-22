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
  // A list row mounts again each time it is scrolled back: start from the
  // details already known, so its badge and logo do not flash.
  const readCached = () => ({
    service,
    assetId,
    details: service?.getCachedAssetDetails(assetId),
  });
  const [result, setResult] = useState(readCached);

  // Never show the previous asset's badge in a recycled row.
  let current = result;
  if (result.service !== service || result.assetId !== assetId) {
    current = readCached();
    setResult(current);
  }

  useEffect(() => {
    if (!service) return;
    let active = true;
    service.getAssetDetails(assetId).then((details) => {
      if (!active) return;
      setResult((previous) =>
        previous.details === details ? previous : { service, assetId, details }
      );
    });
    return () => {
      active = false;
    };
  }, [service, assetId]);

  return current.details;
}
