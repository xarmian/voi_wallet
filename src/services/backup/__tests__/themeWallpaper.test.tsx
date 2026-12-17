import AsyncStorage from '@react-native-async-storage/async-storage';
import { renderHook } from '@testing-library/react-native';
import { ThemeProvider, useTheme } from '@/contexts/ThemeContext';
import { lightTheme } from '@/constants/themes';
import {
  key,
  legacy,
  nftData,
} from '@/services/theme/__tests__/wallpaperFixtures';
import {
  loadNFTTheme,
  saveNFTTheme,
  saveNFTThemeEnabled,
} from '@/services/theme/themeStorage';
import { collectSettings } from '../collectors';
import { restoreSettings } from '../restorers';
import type { BackupNFTTheme } from '../types';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
beforeEach(async () => {
  await AsyncStorage.clear();
});
afterEach(() => jest.restoreAllMocks());

it('restores all six legacy preferences and displays the image with base colors', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  const settings = await collectSettings();
  settings.theme = {
    mode: 'light',
    // The backup transports the stored JSON verbatim.
    nftTheme: legacy as unknown as BackupNFTTheme,
    selectedPaletteIndex: 2,
    overlayIntensity: 0.3,
    nftThemeEnabled: true,
    backgroundImageEnabled: true,
  };
  await restoreSettings(settings);
  const entries = [
    ['@voi_wallet_theme_mode', 'light'],
    [key, JSON.stringify(legacy)],
    [key + '_enabled', 'true'],
    [key + '_palette_index', '2'],
    [key + '_background_enabled', 'true'],
    [key + '_overlay_intensity', '0.3'],
  ];
  expect(await AsyncStorage.multiGet(entries.map(([name]) => name))).toEqual(
    entries
  );
  expect((await collectSettings()).theme).toEqual(settings.theme);
  const { result } = await renderHook(useTheme, { wrapper: ThemeProvider });
  expect(result.current.theme.colors).toEqual(lightTheme.colors);
  expect(result.current.theme.backgroundImageUrl).toBe(nftData.imageUrl);
  expect(result.current.nftOverlayIntensity).toBe(0.3);
  expect(error).not.toHaveBeenCalled();
});

it('round-trips a new wallpaper through backup', async () => {
  await saveNFTTheme(nftData, 'light', true);
  await saveNFTThemeEnabled(true);
  const settings = await collectSettings();
  await AsyncStorage.clear();
  await restoreSettings(settings);
  expect((await loadNFTTheme())?.nftData.imageUrl).toBe(nftData.imageUrl);
  expect(settings.theme.nftTheme).not.toHaveProperty('theme');
  const { result } = await renderHook(useTheme, { wrapper: ThemeProvider });
  expect(result.current.theme.backgroundImageUrl).toBe(nftData.imageUrl);
});
