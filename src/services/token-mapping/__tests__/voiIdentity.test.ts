import AsyncStorage from '@react-native-async-storage/async-storage';
import tokenMappingService from '@/services/token-mapping';
import { ARAMID_TOKEN_MAPPINGS } from '@/constants/token-mappings';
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
