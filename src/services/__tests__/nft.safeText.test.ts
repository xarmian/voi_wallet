import { NFTService } from '@/services/nft';
import { NFTToken } from '@/types/nft';

// Token metadata and collection names are chosen by the token creator. Bidi
// overrides, control characters, line separators and zero-width characters in
// them can reorder or hide text on screen (including the Ledger verification
// view), so the service hands them out as safe text.

const OWNER = 'A'.repeat(58);

const jsonResponse = (body: unknown) =>
  Promise.resolve({
    ok: true,
    status: 200,
    statusText: 'OK',
    text: () => Promise.resolve(JSON.stringify(body)),
    json: () => Promise.resolve(body),
  });

const token = (tokenId: string, metadata: Record<string, unknown>) => ({
  contractId: 1,
  tokenId,
  owner: OWNER,
  metadataURI: '',
  metadata: JSON.stringify(metadata),
  approved: '',
  'mint-round': 1,
  isBurned: false,
});

describe('NFT metadata and collection names are safe text', () => {
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock = jest.fn();
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    (global as unknown as { fetch: unknown }).fetch = realFetch;
  });

  const fetchTokens = async (tokens: unknown[]) => {
    fetchMock.mockImplementationOnce(() =>
      jsonResponse({ currentRound: 1, tokens })
    );
    const result = await NFTService.fetchUserNFTs(OWNER, 'voi-mainnet');
    return result.tokens;
  };

  it('strips bidi overrides and zero-width characters from a token name', async () => {
    const [nft] = await fetchTokens([
      token('7', { name: 'Good\u202eName\u200bX' }),
    ]);
    expect(nft.metadata.name).toBe('Good NameX');
    expect(NFTService.getDisplayName(nft)).toBe('Good NameX');
  });

  it('falls back to the token number when the name is only invisible characters', async () => {
    const [nft] = await fetchTokens([token('8', { name: '\u200b\u2066' })]);
    expect(nft.metadata.name).toBe('Token #8');
    expect(NFTService.getDisplayName(nft)).toBe('Token #8');
  });

  it('falls back to the token number when the name is not a string', async () => {
    const [nft] = await fetchTokens([token('9', { name: 42 })]);
    expect(nft.metadata.name).toBe('Token #9');
  });

  it('turns line breaks and separators in a description into spaces', async () => {
    const [nft] = await fetchTokens([
      token('10', {
        name: 'n',
        description: 'line1\nline2\u2028end',
      }),
    ]);
    expect(nft.metadata.description).toBe('line1 line2 end');
  });

  it('drops a description made only of invisible characters', async () => {
    const [nft] = await fetchTokens([
      token('11', { name: 'n', description: '\u200b\ufeff\u202e' }),
    ]);
    expect(nft.metadata.description).toBeUndefined();
  });

  it('cuts a long display name to 60 characters', async () => {
    const [nft] = await fetchTokens([token('12', { name: 'A'.repeat(100) })]);
    expect(nft.metadata.name).toHaveLength(100);
    expect(NFTService.getDisplayName(nft)).toBe('A'.repeat(60));
  });

  it('sanitizes a token name that did not come through the parser', () => {
    const nft = {
      contractId: 1,
      tokenId: '13',
      metadata: { name: 'x\u202ey' },
    } as unknown as NFTToken;
    expect(NFTService.getDisplayName(nft)).toBe('x y');
    const blank = {
      contractId: 1,
      tokenId: '14',
      metadata: { name: '\u200b' },
    } as unknown as NFTToken;
    expect(NFTService.getDisplayName(blank)).toBe('Token #14');
  });

  it('strips collection names and keeps a null name null', async () => {
    fetchMock.mockImplementationOnce(() =>
      jsonResponse({
        'current-round': 1,
        'total-count': 2,
        collections: [
          { contractId: 1, name: 'Evil\u202eColl\u200bection', totalSupply: 1 },
          { contractId: 2, name: null, totalSupply: 1 },
        ],
      })
    );
    const result = await NFTService.fetchCollections('voi-mainnet');
    expect(result.collections[0].name).toBe('Evil Collection');
    expect(result.collections[1].name).toBeNull();
  });

  it('strips property keys and values, and drops a property whose key is invisible', () => {
    const nft = {
      contractId: 1,
      tokenId: '15',
      metadata: {
        name: 'n',
        properties: {
          'rar\u202eity': 'Le\u200bgend\u2028ary',
          '\u200b\u2066': 'hidden',
          level: 3,
        },
      },
    } as unknown as NFTToken;
    expect(NFTService.formatProperties(nft)).toEqual([
      { key: 'Rar ity', value: 'Legend ary' },
      { key: 'Level', value: '3' },
    ]);
  });

  it('turns a non-string collection name into null', async () => {
    fetchMock.mockImplementationOnce(() =>
      jsonResponse({
        'current-round': 1,
        'total-count': 2,
        collections: [
          { contractId: 3, name: { evil: true }, totalSupply: 1 },
          { contractId: 4, name: 42, totalSupply: 1 },
        ],
      })
    );
    const result = await NFTService.fetchCollections('voi-mainnet');
    expect(result.collections[0].name).toBeNull();
    expect(result.collections[1].name).toBeNull();
  });

  it('does not throw on a property value whose conversion to text throws', () => {
    const nft = {
      contractId: 1,
      tokenId: '16',
      metadata: {
        name: 'n',
        properties: JSON.parse(
          '{"rarity":{"toString":"bad"},"tags":["a","b"],"ok":true}'
        ),
      },
    } as unknown as NFTToken;
    expect(NFTService.formatProperties(nft)).toEqual([
      { key: 'Rarity', value: '' },
      { key: 'Tags', value: 'a,b' },
      { key: 'Ok', value: 'true' },
    ]);
  });
});
