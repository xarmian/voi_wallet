import AsyncStorage from '@react-native-async-storage/async-storage';
import tokenMappingService from '@/services/token-mapping';
import { ARAMID_TOKEN_MAPPINGS } from '@/constants/token-mappings';
import type { TokenMapping } from '@/services/token-mapping/types';
import { NetworkId } from '@/types/network';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const cacheKey = '@voi_wallet_token_mappings';
const versionKey = '@voi_wallet_token_mappings_version';

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await tokenMappingService.clearCache();
  await AsyncStorage.clear();
  tokenMappingService.updateConfig({ apiUrl: '' });
});

afterEach(() => jest.restoreAllMocks());

it('contains no source, destination or converted token for ASA 2320775407', () => {
  const mappings = tokenMappingService.getCachedMappings();
  expect(mappings.flatMap((mapping) => mapping.tokens)).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ assetId: 2320775407 })])
  );
  for (const destinations of Object.values(ARAMID_TOKEN_MAPPINGS)) {
    for (const mapping of Object.values(destinations)) {
      expect(mapping.sourceToken).not.toBe('2320775407');
      expect(mapping.destinationToken).not.toBe('2320775407');
    }
  }
});

it('saves converted mappings under cache version 9', async () => {
  await tokenMappingService.getTokenMappings();
  expect(await AsyncStorage.getItem(versionKey)).toBe('9');
});

it('discards a version 8 cache containing the aVOI mapping on load', async () => {
  const stale = [
    {
      mappingId: 'voi-voi',
      name: 'VOI',
      verified: true,
      tokens: [
        {
          networkId: NetworkId.VOI_MAINNET,
          assetId: 0,
          symbol: 'VOI',
          decimals: 6,
        },
        {
          networkId: NetworkId.ALGORAND_MAINNET,
          assetId: 2320775407,
          symbol: 'VOI',
          decimals: 6,
        },
      ],
    },
  ];
  await AsyncStorage.setItem(cacheKey, JSON.stringify(stale));
  await AsyncStorage.setItem(`${cacheKey}_timestamp`, String(Date.now()));
  await AsyncStorage.setItem(versionKey, '8');

  const mappings = await tokenMappingService.getTokenMappings();
  expect(mappings).not.toEqual(stale);
  expect(
    mappings
      .flatMap((mapping) => mapping.tokens)
      .some((token) => token.assetId === 2320775407)
  ).toBe(false);
  expect(await AsyncStorage.getItem(versionKey)).toBe('9');
});

const nativeVoi = {
  networkId: NetworkId.VOI_MAINNET,
  assetId: 0,
  symbol: 'VOI',
  decimals: 6,
};
const avoi = {
  networkId: NetworkId.ALGORAND_MAINNET,
  assetId: 2320775407,
  symbol: 'VOI',
  decimals: 6,
};
const oldVoi: TokenMapping = {
  mappingId: 'voi-voi',
  name: 'VOI',
  verified: true,
  tokens: [avoi, nativeVoi],
  bridgeInfo: { bridgeProvider: 'Aramid' },
};
const other: TokenMapping = {
  mappingId: 'other',
  name: 'Other',
  verified: false,
  tokens: [
    { ...nativeVoi, assetId: 123 },
    { ...avoi, assetId: 456 },
  ],
};

function expectNativeVoi(mappings: TokenMapping[]) {
  const voi = mappings.filter((mapping) => mapping.mappingId === 'voi-voi');
  expect(voi).toEqual([
    {
      mappingId: 'voi-voi',
      name: 'VOI',
      tokens: [nativeVoi],
      verified: true,
      metadata: { description: 'Native VOI on Voi' },
    },
  ]);
  expect(
    mappings
      .flatMap((mapping) => mapping.tokens)
      .filter(
        (token) =>
          token.networkId === NetworkId.VOI_MAINNET && token.assetId === 0
      )
  ).toEqual([nativeVoi]);
  expect(mappings.flatMap((mapping) => mapping.tokens)).not.toContainEqual(
    avoi
  );
}

it('always supplies the single-token native VOI mapping from bundled mappings', async () => {
  expectNativeVoi(tokenMappingService.getCachedMappings());
  expectNativeVoi(await tokenMappingService.getTokenMappings());
});

it('normalises an API VOI bridge group while preserving the other mapping', async () => {
  tokenMappingService.updateConfig({
    apiUrl: 'https://mappings.example.test',
    retryAttempts: 1,
  });
  const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ mappings: [oldVoi, other] }),
  } as Response);
  const mappings = await tokenMappingService.getTokenMappings();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expectNativeVoi(mappings);
  expect(mappings.filter((mapping) => mapping.mappingId !== 'voi-voi')).toEqual(
    [other]
  );
  expect(JSON.parse((await AsyncStorage.getItem(cacheKey))!)).toEqual(mappings);
});

it('normalises a version 9 cache containing the old VOI bridge group', async () => {
  await AsyncStorage.setItem(cacheKey, JSON.stringify([other, oldVoi]));
  await AsyncStorage.setItem(`${cacheKey}_timestamp`, String(Date.now()));
  await AsyncStorage.setItem(versionKey, '9');
  const fetchMock = jest.spyOn(global, 'fetch');
  const mappings = await tokenMappingService.getTokenMappings();
  expectNativeVoi(mappings);
  expect(mappings.filter((mapping) => mapping.mappingId !== 'voi-voi')).toEqual(
    [other]
  );
  expect(tokenMappingService.getCachedMappings()).toEqual(mappings);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('removes duplicate native references and excluded-only groups without reordering other tokens', async () => {
  tokenMappingService.updateConfig({
    apiUrl: 'https://mappings.example.test',
    retryAttempts: 1,
  });
  jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        mappings: [
          {
            ...other,
            tokens: [other.tokens[0], nativeVoi, avoi, other.tokens[1]],
          },
          { ...oldVoi, mappingId: 'excluded', tokens: [avoi, avoi] },
          oldVoi,
          { ...oldVoi, mappingId: 'duplicate' },
          { ...other, mappingId: 'last' },
        ],
      }),
  } as Response);
  const mappings = await tokenMappingService.getTokenMappings();
  expectNativeVoi(mappings);
  expect(mappings.filter((mapping) => mapping.mappingId !== 'voi-voi')).toEqual(
    [other, { ...other, mappingId: 'last' }]
  );
});

it('drops an API mapping left with a single token once 2320775407 is removed', async () => {
  tokenMappingService.updateConfig({
    apiUrl: 'https://mappings.example.test',
    retryAttempts: 1,
  });
  jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        mappings: [
          { ...other, mappingId: 'half', tokens: [other.tokens[0], avoi] },
          other,
        ],
      }),
  } as Response);
  const mappings = await tokenMappingService.getTokenMappings();
  expectNativeVoi(mappings);
  expect(mappings.map((mapping) => mapping.mappingId)).not.toContain('half');
  expect(mappings.filter((mapping) => mapping.mappingId !== 'voi-voi')).toEqual(
    [other]
  );
});
