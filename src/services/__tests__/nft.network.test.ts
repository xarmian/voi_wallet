import { NFTService } from '@/services/nft';

import { fetchOwnedAsaNfts } from '@/services/asaNft';
jest.mock('@/services/asaNft', () => ({ fetchOwnedAsaNfts: jest.fn() }));
let mockArc72 = false;
jest.mock('@/services/network/config', () => {
  const config = jest.requireActual('@/services/network/config');
  return {
    ...config,
    networkCapability: (id: string, capability: string) =>
      mockArc72 && id === 'algorand-mainnet' && capability === 'nfts'
        ? { provider: 'arc72', arc72IndexerUrl: 'https://algo.example/nfts' }
        : config.networkCapability(id, capability),
  };
});

const owner = 'A'.repeat(58);
const voiUrl = 'https://voi-mainnet-mimirapi.voirewards.com/nft-indexer/v1';
const realFetch = global.fetch;
const fetchMock = jest.fn();

beforeEach(() => {
  mockArc72 = false;
  global.fetch = fetchMock;
  fetchMock.mockResolvedValue({
    ok: true,
    text: async () =>
      JSON.stringify({
        currentRound: 1,
        tokens: ['1', '2'].map((tokenId) => ({
          contractId: 1,
          tokenId,
          owner,
        })),
        collections: [],
      }),
  });
});

afterEach(() => {
  global.fetch = realFetch;
});

it('loads the owner’s NFTs from Voi and labels each token with its network', async () => {
  const { tokens } = await NFTService.fetchUserNFTs(owner, 'voi-mainnet');
  expect(fetchMock.mock.calls[0][0]).toBe(`${voiUrl}/tokens?owner=${owner}`);
  expect(tokens.map((token) => token.networkId)).toEqual([
    'voi-mainnet',
    'voi-mainnet',
  ]);
});

it('uses the Algorand indexer for ownership, collections, and collection tokens', async () => {
  mockArc72 = true;
  const owned = await NFTService.fetchUserNFTs(owner, 'algorand-mainnet');
  await NFTService.fetchCollections('algorand-mainnet');
  const collection = await NFTService.fetchTokensByCollection(
    'algorand-mainnet',
    1
  );

  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    `https://algo.example/nfts/tokens?owner=${owner}`,
    'https://algo.example/nfts/collections?blacklisted=false',
    'https://algo.example/nfts/tokens?contractId=1',
  ]);
  for (const { tokens } of [owned, collection]) {
    expect(tokens.map((token) => token.networkId)).toEqual([
      'algorand-mainnet',
      'algorand-mainnet',
    ]);
  }
});

it.each([
  ['fetchUserNFTs', () => NFTService.fetchUserNFTs(owner, 'algorand-testnet')],
  ['fetchCollections', () => NFTService.fetchCollections('algorand-testnet')],
  [
    'fetchTokensByCollection',
    () => NFTService.fetchTokensByCollection('algorand-testnet', 1),
  ],
] as const)(
  '%s rejects before fetching on a network without NFTs',
  async (_, load) => {
    await expect(load()).rejects.toThrow(
      'NFTs are not available on this network'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  }
);

it('preserves Voi collection filters, encoding, and pagination', async () => {
  await NFTService.fetchCollections('voi-mainnet', {
    contractId: '7',
    name: 'Some Art',
    verified: true,
    blacklisted: false,
    creator: owner,
    limit: 20,
    nextToken: 'a+b=',
  });
  const { tokens } = await NFTService.fetchTokensByCollection(
    'voi-mainnet',
    7,
    {
      limit: 50,
      nextToken: 'a+b=',
    }
  );
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    `${voiUrl}/collections?contractId=7&name=Some+Art&verified=1&blacklisted=false&creator=${owner}&limit=20&next-token=a%2Bb%3D`,
    `${voiUrl}/tokens?contractId=7&limit=50&next-token=a%2Bb%3D`,
  ]);
  expect(tokens.map((token) => token.networkId)).toEqual([
    'voi-mainnet',
    'voi-mainnet',
  ]);
});

it('routes an ASA network to the ASA resolver and never calls the ARC-72 indexer', async () => {
  const result = { tokens: [], currentRound: 5 };
  jest.mocked(fetchOwnedAsaNfts).mockResolvedValue(result);
  expect(await NFTService.fetchUserNFTs(owner, 'algorand-mainnet')).toBe(
    result
  );
  expect(fetchOwnedAsaNfts).toHaveBeenCalledWith(owner, 'algorand-mainnet');
  expect(fetchMock).not.toHaveBeenCalled();
});
it('refuses collections and collection tokens on an ASA network', async () => {
  await expect(NFTService.fetchCollections('algorand-mainnet')).rejects.toThrow(
    'NFTs are not available'
  );
  await expect(
    NFTService.fetchTokensByCollection('algorand-mainnet', 1)
  ).rejects.toThrow('NFTs are not available');
  expect(fetchMock).not.toHaveBeenCalled();
});
