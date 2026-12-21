import React from 'react';
import { Dimensions, StyleSheet, View } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { darkTheme, lightTheme } from '@/constants/themes';
import { NFTBackground } from '../NFTBackground';

const mockUseTheme = jest.fn();
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => mockUseTheme(),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  initialWindowMetrics: { insets: { top: 47, bottom: 0, left: 0, right: 0 } },
}));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('../CoastBackdrop', () => ({ CoastBackdrop: 'CoastBackdrop' }));

async function renderBackground(
  mode: 'light' | 'dark',
  {
    top = 59,
    withWallpaper = true,
  }: { top?: number | null; withWallpaper?: boolean } = {}
) {
  mockUseTheme.mockReturnValue({
    theme: {
      ...(mode === 'light' ? lightTheme : darkTheme),
      backgroundImageUrl: withWallpaper
        ? 'https://example.test/nft.png'
        : undefined,
    },
    nftBackgroundEnabled: true,
    nftOverlayIntensity: 0.5,
  });
  const background = (
    <NFTBackground>
      <View />
    </NFTBackground>
  );
  const { container } = await render(
    top === null ? (
      background
    ) : (
      <SafeAreaInsetsContext.Provider
        value={{ top, bottom: 0, left: 0, right: 0 }}
      >
        {background}
      </SafeAreaInsetsContext.Provider>
    )
  );
  const gradients = container
    .queryAll((node) => node.type === 'LinearGradient')
    .map(({ props }) => ({
      style: StyleSheet.flatten(props.style),
      colors: props.colors as string[],
      locations: props.locations,
    }));
  return { container, gradients };
}

async function lightHeaderFade(top: number | null) {
  const { gradients } = await renderBackground('light', { top });
  const fades = gradients.filter(
    ({ style }) => style.top === 0 && style.left === 0 && style.right === 0
  );
  expect(fades).toHaveLength(1);
  return fades[0];
}

describe('NFTBackground', () => {
  it('keeps dark vignettes out of the light header, including the side edges', async () => {
    const { gradients } = await renderBackground('light');
    const header = gradients.filter(({ style }) => style.top === 0);
    expect(header.length).toBeGreaterThan(0);
    for (const color of header.flatMap(({ colors }) => colors)) {
      const navy = color.match(/^rgba\(1,\s*7,\s*29,\s*([\d.]+)\)$/);
      if (navy) expect(Number(navy[1])).toBe(0);
    }
  });

  it('covers the top inset and header row with a strong light fade', async () => {
    const { style, colors, locations } = await lightHeaderFade(59);
    expect(style.height).toBeGreaterThan(59 + 56);
    const alpha = (color: string) =>
      Number(color.match(/,\s*([\d.]+)\)$/)?.[1]);
    expect(alpha(colors[0])).toBeGreaterThanOrEqual(0.8);
    expect(locations[1] * style.height).toBeGreaterThanOrEqual(59 + 64);
    expect(alpha(colors[1])).toBeGreaterThanOrEqual(0.75);
  });

  it('adds the full safe area to the light header fade', async () => {
    const flat = await lightHeaderFade(0);
    const inset = await lightHeaderFade(59);
    expect(inset.style.height).toBe(flat.style.height + 59);
  });

  it('uses the launch inset outside a navigator, as on the lock screen', async () => {
    const flat = await lightHeaderFade(0);
    const fallback = await lightHeaderFade(null);
    expect(fallback.style.height).toBe(flat.style.height + 47);
  });

  it('preserves the dark wallpaper gradients at the default intensity', async () => {
    const { gradients } = await renderBackground('dark');
    const edge = 'rgba(1, 7, 29, 0.65)';
    const middle = 'rgba(1, 7, 29, 0.195)';
    const clear = 'rgba(1, 7, 29, 0)';
    const corner = { position: 'absolute', width: 150, height: 150 };
    expect(gradients).toEqual([
      {
        style: { position: 'absolute', top: 0, left: 0, right: 0, height: 120 },
        colors: ['rgba(12, 24, 51, 0.7)', 'rgba(12, 24, 51, 0)'],
      },
      {
        style: { position: 'absolute', top: 0, left: 0, bottom: 0, width: 80 },
        colors: [edge, middle, clear],
      },
      {
        style: { position: 'absolute', top: 0, right: 0, bottom: 0, width: 80 },
        colors: [clear, middle, edge],
      },
      {
        style: {
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          height: 160,
        },
        colors: ['rgba(12, 24, 51, 0)', 'rgba(12, 24, 51, 0.9)'],
      },
      { style: { ...corner, top: 0, left: 0 }, colors: [edge, 'transparent'] },
      { style: { ...corner, top: 0, right: 0 }, colors: [edge, 'transparent'] },
      {
        style: { ...corner, bottom: 0, left: 0 },
        colors: ['transparent', edge],
      },
      {
        style: { ...corner, bottom: 0, right: 0 },
        colors: ['transparent', edge],
      },
    ]);
  });

  it.each(['light', 'dark'] as const)(
    'shows only the coast backdrop without a wallpaper in %s mode',
    async (mode) => {
      const { gradients, container } = await renderBackground(mode, {
        withWallpaper: false,
      });
      expect(gradients).toHaveLength(0);
      expect(
        container.queryAll((node) => node.type === 'CoastBackdrop')
      ).toHaveLength(1);
    }
  );
});

it('keeps the stack wallpaper full width as the screen narrows to a column', async () => {
  mockUseTheme.mockReturnValue({ theme: lightTheme });
  const original = Dimensions.get('window');
  const resize = (width: number) =>
    act(async () => {
      Dimensions.set({ window: { ...original, width } });
    });
  try {
    await resize(1032);
    const { container, getByTestId } = await render(
      <NFTBackground behindNavigator>
        <View testID="stack">
          <NFTBackground>
            <View testID="screen" />
          </NFTBackground>
        </View>
      </NFTBackground>
    );
    const backdrops = () =>
      container.queryAll((node) => node.type === 'CoastBackdrop');
    expect(backdrops()).toHaveLength(1);
    expect(
      StyleSheet.flatten(getByTestId('stack').parent!.props.style).maxWidth
    ).toBeUndefined();
    expect(getByTestId('screen').parent).toHaveStyle({
      width: '100%',
      maxWidth: 640,
      alignSelf: 'center',
    });
    await resize(390);
    expect(backdrops()).toHaveLength(2);
  } finally {
    await resize(original.width);
  }
});
