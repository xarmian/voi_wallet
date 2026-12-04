import type { TokenMapping } from '@/services/token-mapping/types';
import type { NetworkId } from '@/types/network';

/**
 * The mapping holding a route's asset id. Asset ids repeat across networks,
 * so the id is matched on `networkId` (the route's network, else the current
 * one). Only when the route names no network (a payment request, say) may a
 * nonzero id fall back to a match on any network; the native id 0 never does,
 * since that would pick another network's native token.
 */
export function findMappingForRouteAsset(
  mappings: TokenMapping[],
  assetId: number | undefined,
  networkId: NetworkId,
  routeNamesNetwork: boolean
): TokenMapping | undefined {
  if (assetId === undefined) return undefined;
  const onNetwork = mappings.find((m) =>
    m.tokens.some((t) => t.assetId === assetId && t.networkId === networkId)
  );
  if (onNetwork || assetId === 0 || routeNamesNetwork) return onNetwork;
  return mappings.find((m) => m.tokens.some((t) => t.assetId === assetId));
}
