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

/**
 * The network holding a route's exact asset. A request names an exact asset,
 * and ids repeat across networks, so prefer the given network when it holds
 * the id. Only when the route names no network may a nonzero id resolve to
 * another network in the mapping; native id 0 stays on the given network.
 */
export function findRouteAssetNetwork(
  mapping: TokenMapping | undefined,
  assetId: number | undefined,
  networkId: NetworkId,
  routeNamesNetwork: boolean
): NetworkId {
  if (
    routeNamesNetwork ||
    assetId === undefined ||
    assetId === 0 ||
    !mapping ||
    mapping.tokens.some(
      (t) => t.networkId === networkId && t.assetId === assetId
    )
  ) {
    return networkId;
  }
  return (
    mapping.tokens.find((t) => t.assetId === assetId)?.networkId ?? networkId
  );
}
