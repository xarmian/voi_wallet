import { renderHook } from '@testing-library/react-native';
import { lightTheme, darkTheme } from '@/constants/themes';
import {
  useWallpaperLabelStyle,
  wallpaperLabelStyle,
} from '../useWallpaperLabelStyle';

const mockUseTheme = jest.fn();
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => mockUseTheme(),
}));

const backgroundImageUrl = 'https://example.test/art.png';

describe('wallpaperLabelStyle', () => {
  it.each(['light', 'dark'] as const)(
    'leaves %s labels alone without wallpaper',
    (mode) => {
      expect(wallpaperLabelStyle(mode, false)).toBeUndefined();
    }
  );

  it.each([
    ['light', 'rgba(255, 255, 255, 0.95)'],
    ['dark', 'rgba(1, 7, 29, 0.95)'],
  ] as const)('centers a contrasting halo in %s mode', (mode, color) => {
    const style = wallpaperLabelStyle(mode, true);
    expect(style?.textShadowColor).toBe(color);
    expect(style?.textShadowOffset).toEqual({ width: 0, height: 0 });
    expect(style?.textShadowRadius).toBeGreaterThan(0);
  });
});

describe('useWallpaperLabelStyle', () => {
  it.each([
    {
      theme: { ...lightTheme, backgroundImageUrl },
      nftBackgroundEnabled: false,
    },
    {
      theme: { ...lightTheme, backgroundImageUrl: '' },
      nftBackgroundEnabled: true,
    },
    { theme: { ...lightTheme, backgroundImageUrl } },
    { theme: lightTheme, nftBackgroundEnabled: true },
  ])('skips a disabled or missing wallpaper (case %#)', async (context) => {
    mockUseTheme.mockReturnValue(context);
    const { result } = await renderHook(() => useWallpaperLabelStyle());
    expect(result.current).toBeUndefined();
  });

  it('keeps a stable style until the wallpaper mode changes', async () => {
    mockUseTheme.mockReturnValue({
      theme: { ...lightTheme, backgroundImageUrl },
      nftBackgroundEnabled: true,
    });
    const { result, rerender } = await renderHook(() =>
      useWallpaperLabelStyle()
    );
    const style = result.current;
    expect(style).toEqual(wallpaperLabelStyle('light', true));
    await rerender(undefined);
    expect(result.current).toBe(style);

    mockUseTheme.mockReturnValue({
      theme: { ...darkTheme, backgroundImageUrl },
      nftBackgroundEnabled: true,
    });
    await rerender(undefined);
    expect(result.current).toEqual(wallpaperLabelStyle('dark', true));
  });
});
