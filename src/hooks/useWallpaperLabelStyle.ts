import { useMemo } from 'react';
import type { TextStyle } from 'react-native';
import { wallpaper, type Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';

export function wallpaperLabelStyle(
  mode: Theme['mode'],
  shown: boolean
): TextStyle | undefined {
  if (!shown) return undefined;

  return {
    textShadowColor: wallpaper[mode].labelHalo,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 3,
  };
}

export function useWallpaperLabelStyle(): TextStyle | undefined {
  const { theme, nftBackgroundEnabled } = useTheme();
  const shown = !!theme.backgroundImageUrl && !!nftBackgroundEnabled;
  return useMemo(
    () => wallpaperLabelStyle(theme.mode, shown),
    [theme.mode, shown]
  );
}
