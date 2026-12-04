import { NetworkId } from '@/types/network';

// Algorand ASA 2320775407 no longer represents VOI: never map it to VOI.
export const EXCLUDED_MAPPING_TOKEN = {
  networkId: NetworkId.ALGORAND_MAINNET,
  assetId: 2320775407,
} as const;

/** True for the token that must never be part of a mapping. */
export function isExcludedMappingToken(
  networkId: NetworkId | undefined,
  assetId: number | undefined
): boolean {
  return (
    networkId === EXCLUDED_MAPPING_TOKEN.networkId &&
    assetId === EXCLUDED_MAPPING_TOKEN.assetId
  );
}
