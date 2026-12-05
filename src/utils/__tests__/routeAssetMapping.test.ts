import {
  findMappingForRouteAsset,
  findRouteAssetNetwork,
} from '../routeAssetMapping';
import type { TokenMapping } from '@/services/token-mapping/types';
import { NetworkId } from '@/types/network';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;

const mapping = (
  mappingId: string,
  tokens: [NetworkId, number][]
): TokenMapping => ({
  mappingId,
  name: mappingId,
  verified: true,
  tokens: tokens.map(([networkId, assetId]) => ({
    networkId,
    assetId,
    symbol: mappingId,
    decimals: 6,
  })),
});

// 302190 is a Voi token in "usdc"; an Algorand asset can carry the same id.
const usdc = mapping('usdc', [
  [ALGO, 31566704],
  [VOI, 302190],
]);
const algoNative = mapping('algo', [
  [ALGO, 0],
  [VOI, 302189],
]);
const mappings = [algoNative, usdc];

describe('findMappingForRouteAsset', () => {
  it('matches the id on the given network', () => {
    expect(findMappingForRouteAsset(mappings, 302190, VOI, true)).toBe(usdc);
    expect(findMappingForRouteAsset(mappings, 31566704, ALGO, true)).toBe(usdc);
  });

  it('never falls back to another network when the route names its network', () => {
    // An Algorand asset 302190 is not Voi's 302190.
    expect(
      findMappingForRouteAsset(mappings, 302190, ALGO, true)
    ).toBeUndefined();
  });

  it('falls back to any network for a nonzero id when the route names none', () => {
    expect(findMappingForRouteAsset(mappings, 31566704, VOI, false)).toBe(usdc);
  });

  it('never falls back for the native id 0', () => {
    expect(findMappingForRouteAsset(mappings, 0, VOI, false)).toBeUndefined();
    expect(findMappingForRouteAsset(mappings, 0, VOI, true)).toBeUndefined();
    expect(findMappingForRouteAsset(mappings, 0, ALGO, false)).toBe(algoNative);
  });

  it('returns nothing without an asset id', () => {
    expect(
      findMappingForRouteAsset(mappings, undefined, VOI, false)
    ).toBeUndefined();
  });
});

describe('findRouteAssetNetwork', () => {
  it('uses the network holding the exact requested id when the route names none', () => {
    expect(findRouteAssetNetwork(usdc, 31566704, VOI, false)).toBe(ALGO);
  });

  it('keeps the explicitly named network even when the id lives elsewhere', () => {
    expect(findRouteAssetNetwork(usdc, 31566704, VOI, true)).toBe(VOI);
  });

  it('keeps the given network when it holds the requested id', () => {
    expect(findRouteAssetNetwork(usdc, 302190, VOI, false)).toBe(VOI);
  });

  it('keeps the given network for the native id', () => {
    expect(findRouteAssetNetwork(algoNative, 0, VOI, false)).toBe(VOI);
  });

  it('keeps the given network without an asset id', () => {
    expect(findRouteAssetNetwork(usdc, undefined, VOI, false)).toBe(VOI);
  });

  it('keeps the given network without a mapping', () => {
    expect(findRouteAssetNetwork(undefined, 31566704, VOI, false)).toBe(VOI);
  });

  it('keeps the given network when the id is not in the mapping', () => {
    expect(findRouteAssetNetwork(usdc, 7, VOI, false)).toBe(VOI);
  });
});
