import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadNFTTheme, saveNFTTheme } from '../themeStorage';
import { key, legacy, pick, nftData } from './wallpaperFixtures';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

it.each([
  ['legacy', legacy],
  ['minimal', pick],
] as const)('loads a %s wallpaper', async (_, data) => {
  await AsyncStorage.setItem(key, JSON.stringify(data));
  expect((await loadNFTTheme())?.nftData.imageUrl).toBe(nftData.imageUrl);
});

it.each([
  '{',
  'null',
  '42',
  '{}',
  ...['', '   ', 42, undefined].map((imageUrl) =>
    JSON.stringify({ ...legacy, nftData: { ...nftData, imageUrl } })
  ),
])('ignores malformed wallpaper %#', async (raw) => {
  await AsyncStorage.setItem(key, raw);
  await expect(loadNFTTheme()).resolves.toBeNull();
});

it('saves only the pick and its display preferences', async () => {
  await saveNFTTheme(nftData, 'dark', false);
  expect(JSON.parse((await AsyncStorage.getItem(key))!)).toEqual({
    nftData,
    timestamp: expect.any(Number),
    preferredMode: 'dark',
    backgroundImageEnabled: false,
  });
});
