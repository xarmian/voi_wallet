import { Appearance } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getColors } from 'react-native-image-colors';
import { darkTheme, lightTheme } from '@/constants/themes';
import {
  key,
  legacy,
  nftData,
  pick,
} from '@/services/theme/__tests__/wallpaperFixtures';
import { ThemeProvider, useTheme } from '../ThemeContext';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-image-colors', () => ({ getColors: jest.fn() }));

const mount = () => renderHook(useTheme, { wrapper: ThemeProvider });

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('light');
  jest.mocked(getColors).mockRejectedValue(new Error('Offline'));
});
afterEach(() => {
  jest.restoreAllMocks();
  expect(getColors).not.toHaveBeenCalled();
});

async function seed(
  data: unknown = legacy,
  enabled = 'true',
  background = 'true'
) {
  await AsyncStorage.multiSet([
    [key, JSON.stringify(data)],
    [key + '_enabled', enabled],
    [key + '_background_enabled', background],
  ]);
}

it.each([lightTheme, darkTheme])(
  'uses the $mode system colors with a legacy wallpaper',
  async (base) => {
    jest.mocked(Appearance.getColorScheme).mockReturnValue(base.mode);
    await seed();
    const { result } = await mount();
    const { theme } = result.current;
    expect(theme.colors).toEqual(base.colors);
    expect(theme.backgroundImageUrl).toBe(nftData.imageUrl);
    await act(() => result.current.setNFTOverlayIntensity(0.2));
    expect(result.current.theme).toBe(theme);
  }
);

it('keeps a legacy pick without palettes while offline', async () => {
  await seed({ ...legacy, palettes: undefined });
  const { result } = await mount();
  expect(result.current.theme.backgroundImageUrl).toBe(nftData.imageUrl);
  expect(result.current.theme.colors).toEqual(lightTheme.colors);
  expect(await AsyncStorage.getItem(key)).not.toBeNull();
});

it.each([
  ['true', 'false', undefined],
  ['true', 'true', false],
  ['false', 'true', true],
])(
  'respects enabled=%s, background key=%s and saved preference=%s',
  async (enabled, background, saved) => {
    await seed(
      { ...legacy, backgroundImageEnabled: saved },
      enabled,
      background
    );
    const { result } = await mount();
    expect(result.current.nftThemeData).toEqual(nftData);
    expect(result.current.theme.backgroundImageUrl).toBeUndefined();
    expect(result.current.theme).toBe(lightTheme);
  }
);

it('keeps showing a pick saved with the background on after an older toggle', async () => {
  // An older version saved the pick with the background on and ignored the
  // separate key at launch, so the wallpaper showed.
  await seed(legacy, 'true', 'false');
  const { result } = await mount();
  expect(result.current.theme.backgroundImageUrl).toBe(nftData.imageUrl);
});

it('remembers turning the background off across launches', async () => {
  await seed();
  const first = await mount();
  await act(() => first.result.current.setNFTBackgroundEnabled(false));
  expect(first.result.current.theme.backgroundImageUrl).toBeUndefined();
  await first.unmount();
  const { result } = await mount();
  expect(result.current.nftBackgroundEnabled).toBe(false);
  expect(result.current.theme.backgroundImageUrl).toBeUndefined();
});

it('migrates nft mode to the preferred base mode', async () => {
  await seed({ ...legacy, preferredMode: 'dark' }, 'false');
  await AsyncStorage.setItem('@voi_wallet_theme_mode', 'nft');
  const { result } = await mount();
  expect(await AsyncStorage.getItem('@voi_wallet_theme_mode')).toBe('dark');
  expect(result.current.theme.colors).toEqual(darkTheme.colors);
  expect(result.current.theme.backgroundImageUrl).toBe(nftData.imageUrl);
});

it('saves and enables a new wallpaper across launches', async () => {
  await seed(legacy, 'false', 'false');
  const { result, unmount } = await mount();
  await act(() => result.current.setNFTTheme(nftData));
  expect(JSON.parse((await AsyncStorage.getItem(key))!)).toEqual({
    ...pick,
    timestamp: expect.any(Number),
  });
  expect(await AsyncStorage.getItem(key + '_enabled')).toBe('true');
  expect(result.current.nftThemeEnabled).toBe(true);
  expect(result.current.theme.backgroundImageUrl).toBe(nftData.imageUrl);
  expect(result.current.theme.colors).toEqual(lightTheme.colors);
  await unmount();
  expect((await mount()).result.current.theme.backgroundImageUrl).toBe(
    nftData.imageUrl
  );
});

it('rejects an empty image URL without saving', async () => {
  const { result } = await mount();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await expect(
    result.current.setNFTTheme({ ...nftData, imageUrl: '' })
  ).rejects.toThrow('image URL');
  expect(await AsyncStorage.getAllKeys()).toEqual([]);
});

describe('a choice that cannot be saved', () => {
  const failWritesTo = (failing: (written: string) => boolean) => {
    const setItem = jest.mocked(AsyncStorage.setItem);
    const write = setItem.getMockImplementation()!;
    setItem.mockImplementation(async (written, value) => {
      if (failing(written)) throw new Error('disk full');
      return write(written, value);
    });
    return () => setItem.mockImplementation(write);
  };

  it('is rejected and not applied', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await seed();
    const { result } = await mount();
    const before = { ...result.current };
    const restore = failWritesTo(() => true);
    try {
      for (const choose of [
        () => result.current.setThemeMode('dark'),
        () => result.current.setNFTThemeEnabled(false),
        () => result.current.setNFTBackgroundEnabled(false),
      ])
        await act(() => expect(choose()).rejects.toThrow('disk full'));
      // The slider writes at every step, so it only logs.
      await act(() => result.current.setNFTOverlayIntensity(0.2));
    } finally {
      restore();
    }
    expect(result.current).toMatchObject({
      themeMode: before.themeMode,
      nftThemeEnabled: true,
      nftBackgroundEnabled: true,
      nftOverlayIntensity: before.nftOverlayIntensity,
    });
  });

  it('is rejected when a pick is saved but could not be turned on', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = await mount();
    const restore = failWritesTo((written) => written === key + '_enabled');
    try {
      await act(() =>
        expect(result.current.setNFTTheme(nftData)).rejects.toThrow('disk full')
      );
    } finally {
      restore();
    }
    expect(result.current.nftThemeEnabled).toBe(false);
  });
});
