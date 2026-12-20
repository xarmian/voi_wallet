import {
  NETWORK_REGISTRY,
  networkCapability,
  networksWithCapability,
} from '../config';

it('returns the NFT config for the requested network only', () => {
  expect(networkCapability('voi-mainnet', 'nfts')).toEqual({
    arc72IndexerUrl:
      'https://voi-mainnet-mimirapi.voirewards.com/nft-indexer/v1',
  });
  expect(networkCapability('algorand-mainnet', 'nfts')).toBeUndefined();
  expect(networkCapability('unknown', 'nfts')).toBeUndefined();
});

it('lists only Voi for NFTs in the built-in registry', () => {
  expect(networksWithCapability('nfts')).toEqual(['voi-mainnet']);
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
              nfts: { arc72IndexerUrl: 'https://algo.example/nfts' },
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
