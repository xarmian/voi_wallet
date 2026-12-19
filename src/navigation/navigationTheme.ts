import {
  DarkTheme,
  DefaultTheme,
  type Theme as NavigationTheme,
} from '@react-navigation/native';
import type { Theme } from '@/constants/themes';

// Navigators paint their background behind scenes. Match the wallet background
// to prevent a light frame during tab fades in dark mode.
export function buildNavigationTheme(theme: Theme): NavigationTheme {
  const dark = theme.mode === 'dark';
  const { primary, background, card, text, border, error } = theme.colors;

  return {
    ...(dark ? DarkTheme : DefaultTheme),
    dark,
    colors: { primary, background, card, text, border, notification: error },
  };
}
