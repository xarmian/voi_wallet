/**
 * TASK-435 — Theme as a pushed screen: choices apply live and the screen stays
 * open; "Change NFT" pushes the NFT Theme screen directly (no close-then-open
 * timer chain in SettingsScreen).
 */

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import { tabBarHeight } from '@/components/navigation/tabBarGeometry';
import { Alert, StyleSheet } from 'react-native';
import { lightTheme as mockLightTheme, wallpaper } from '@/constants/themes';
import ThemeSettingsScreen from '../ThemeSettingsScreen';

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: mockGoBack }),
}));
let mockNft: { imageUrl: string; contractId: number; tokenId: string } | null =
  null;
const mockSetThemeMode = jest.fn();
const mockSetNFTThemeEnabled = jest.fn();
const mockSetNFTBackgroundEnabled = jest.fn();
let mockWallpaperShown = false;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({
    theme: mockWallpaperShown
      ? {
          ...mockLightTheme,
          backgroundImageUrl: 'https://example.test/art.png',
        }
      : mockLightTheme,
    themeMode: 'light',
    setThemeMode: mockSetThemeMode,
    nftThemeData: mockNft,
    nftThemeEnabled: true,
    setNFTThemeEnabled: mockSetNFTThemeEnabled,
    nftBackgroundEnabled: mockWallpaperShown,
    setNFTBackgroundEnabled: mockSetNFTBackgroundEnabled,
  }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
  };
});
jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

beforeEach(() => {
  mockNft = null;
  mockWallpaperShown = false;
  mockNavigate.mockReset();
  mockGoBack.mockReset();
  mockSetThemeMode.mockReset();
});

it.each(['NFT Theme', 'Base Theme'])(
  'adds a halo to %s only over wallpaper',
  async (label) => {
    const view = await render(<ThemeSettingsScreen />);
    const labelStyle = () =>
      StyleSheet.flatten(view.getByText(label).props.style);
    expect(labelStyle().textShadowColor).toBeUndefined();
    expect(labelStyle().textShadowRadius).toBeUndefined();

    mockWallpaperShown = true;
    await view.rerender(<ThemeSettingsScreen />);
    expect(labelStyle().textShadowRadius).toBeGreaterThan(0);
    expect(labelStyle().textShadowColor).toBe(wallpaper.light.labelHalo);
  }
);

it('pushes the NFT Theme screen synchronously on press', async () => {
  const view = await render(<ThemeSettingsScreen />);

  await fireEvent.press(view.getByText('Select NFT'));

  // Asserted with no timer advance: the old close-then-open chain only
  // opened the NFT picker after a 300 ms setTimeout.
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith('NFTThemeSettings');
});

it('applies a base theme live and stays open', async () => {
  const view = await render(<ThemeSettingsScreen />);

  await fireEvent.press(view.getByText('Dark'));

  expect(mockSetThemeMode).toHaveBeenCalledWith('dark');
  expect(mockGoBack).not.toHaveBeenCalled();
});

describe('a choice that could not be saved', () => {
  type View = Awaited<ReturnType<typeof render>>;
  afterEach(() => jest.restoreAllMocks());
  it.each<[string, jest.Mock, (view: View) => unknown]>([
    [
      'the base theme',
      mockSetThemeMode,
      (view) => fireEvent.press(view.getByText('Dark')),
    ],
    [
      'the NFT theme switch',
      mockSetNFTThemeEnabled,
      (view) => fireEvent(view.getAllByRole('switch')[0], 'valueChange', false),
    ],
    [
      'the background switch',
      mockSetNFTBackgroundEnabled,
      (view) => fireEvent(view.getAllByRole('switch')[1], 'valueChange', true),
    ],
  ])('%s says so', async (_name, setter, choose) => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockNft = {
      imageUrl: 'https://example.test/art.png',
      contractId: 12,
      tokenId: '7',
    };
    setter.mockRejectedValueOnce(new Error('disk full'));
    const view = await render(<ThemeSettingsScreen />);
    await act(async () => {
      await choose(view);
    });
    expect(alert.mock.calls).toEqual([
      ['Error', "Couldn't save your theme. Please try again."],
    ]);
  });
});

it('offers the background toggle without palette choices for a saved pick', async () => {
  mockNft = {
    imageUrl: 'https://example.test/art.png',
    contractId: 12,
    tokenId: '7',
  };
  const view = await render(<ThemeSettingsScreen />);
  expect(view.getByText('Show Background Image')).toBeTruthy();
  expect(view.queryByText('Color Palette')).toBeNull();
});

it('clears the floating tabs once with a bottom safe area', async () => {
  const view = await render(
    <TabBarInsets bottom={34}>
      <ThemeSettingsScreen />
    </TabBarInsets>
  );
  let list = view.getByText('Base Theme').parent;
  while (list && list.type !== 'RCTScrollView') list = list.parent;
  expect(list).toBeTruthy();
  expect(
    StyleSheet.flatten(list?.props.contentContainerStyle).paddingBottom
  ).toBe(16 + tabBarHeight(34));
});
