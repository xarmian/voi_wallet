import { NFTService } from '@/services/nft';

jest.mock('@/services/network/config', () => {
  const config = jest.requireActual('@/services/network/config');
  return {
    ...config,
    networkCapability: (id: string, capability: string) =>
      id === 'algorand-mainnet' && capability === 'nfts'
        ? { arc72IndexerUrl: 'https://algo.example/nfts' }
        : config.networkCapability(id, capability),
  };
});

const owner = 'A'.repeat(58);
const voiUrl = 'https://voi-mainnet-mimirapi.voirewards.com/nft-indexer/v1';
const realFetch = global.fetch;
const fetchMock = jest.fn();

beforeEach(() => {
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
