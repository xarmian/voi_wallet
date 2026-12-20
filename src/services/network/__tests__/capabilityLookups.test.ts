import {
  NETWORK_REGISTRY,
  isFeatureAvailable,
  networkCapability,
  networksWithCapability,
} from '../config';

it('returns the NFT config for the requested network only', () => {
  expect(networkCapability('voi-mainnet', 'nfts')).toEqual({
    provider: 'arc72',
    arc72IndexerUrl:
      'https://voi-mainnet-mimirapi.voirewards.com/nft-indexer/v1',
  });
  expect(networkCapability('algorand-mainnet', 'nfts')).toEqual({
    provider: 'asa',
  });
  expect(networkCapability('algorand-testnet', 'nfts')).toBeUndefined();
  expect(networkCapability('unknown', 'nfts')).toBeUndefined();
});

it('lists both NFT providers in the built-in registry', () => {
  expect(networksWithCapability('nfts')).toEqual([
    'voi-mainnet',
    'algorand-mainnet',
  ]);
});

it.each(['nfts', 'discover'] as const)(
  'lists all networks with %s in the supplied registry order',
  (capability) => {
    const registry = NETWORK_REGISTRY.map((network) =>
      network.id === 'algorand-mainnet'
        ? {
            ...network,
            capabilities: {
              ...network.capabilities,
              nfts: {
                provider: 'arc72' as const,
                arc72IndexerUrl: 'https://algo.example/nfts',
              },
              discover: { url: 'https://algo.example/discover' },
            },
          }
        : network
    );
    expect(networksWithCapability(capability, registry)).toEqual([
      'voi-mainnet',
      'algorand-mainnet',
    ]);
    expect(networksWithCapability(capability, registry.reverse())).toEqual([
      'algorand-mainnet',
      'voi-mainnet',
    ]);
  }
);

it('reports ARC-72 only where the NFT provider is arc72', () => {
  expect(isFeatureAvailable('voi-mainnet', 'arc72')).toBe(true);
  expect(isFeatureAvailable('algorand-mainnet', 'arc72')).toBe(false);
});
