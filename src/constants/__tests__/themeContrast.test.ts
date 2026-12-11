import { darkTheme, lightTheme } from '../themes';
import {
  AA,
  semanticContrastFailures,
} from '@/__tests__/fixtures/semanticContrast';
import { contrastRatio } from '@/utils/colorContrast';

describe('lightTheme semantic text contrast (WCAG AA)', () => {
  const c = lightTheme.colors;
  const plainSurfaces = ['#FFFFFF', c.background, c.card, c.surface];
  const tintSurfaces = ['#FFFFFF', c.background];

  it.each([
    ['warning', c.warning, c.warningLight],
    ['error', c.error, c.errorLight],
    ['success', c.success, c.successLight],
  ])(
    '%s meets 4.5:1 on surfaces and on its own tinted cards',
    (label, color, lightTint) => {
      expect(
        semanticContrastFailures(
          label,
          color,
          lightTint,
          plainSurfaces,
          tintSurfaces
        )
      ).toEqual([]);
    }
  );
});

describe('darkTheme semantic colours are unchanged', () => {
  it('keeps warning, error and success and their tints at their original values', () => {
    expect(darkTheme.colors.warning).toBe('#FF9F0A');
    expect(darkTheme.colors.error).toBe('#FF453A');
    expect(darkTheme.colors.success).toBe('#30D158');
    expect(darkTheme.colors.warningLight).toBe('rgba(255, 159, 10, 0.22)');
    expect(darkTheme.colors.errorLight).toBe('rgba(255, 69, 58, 0.22)');
    expect(darkTheme.colors.successLight).toBe('rgba(48, 209, 88, 0.22)');
  });
});

describe('ink on a solid success, error or warning fill (WCAG AA)', () => {
  it.each([
    ['lightTheme', 'onSuccess', 'success', lightTheme],
    ['lightTheme', 'onError', 'error', lightTheme],
    ['lightTheme', 'onWarning', 'warning', lightTheme],
    ['darkTheme', 'onSuccess', 'success', darkTheme],
    ['darkTheme', 'onError', 'error', darkTheme],
    ['darkTheme', 'onWarning', 'warning', darkTheme],
  ] as const)('%s: %s meets 4.5:1 on %s', (_name, ink, fill, theme) => {
    expect(typeof theme.colors[ink]).toBe('string');
    expect(
      contrastRatio(theme.colors[ink], theme.colors[fill])
    ).toBeGreaterThanOrEqual(AA);
  });
});

function isOpaque(color: string): boolean {
  if (/^#[0-9A-Fa-f]{6}$/.test(color)) {
    return true;
  }
  const rgba = color.match(
    /^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*([0-9.]+)\s*\)$/
  );
  return rgba !== null && parseFloat(rgba[1]) === 1;
}

describe('modalBackground is opaque', () => {
  it.each([
    ['lightTheme', lightTheme],
    ['darkTheme', darkTheme],
  ])('%s: modalBackground hides the screen beneath', (_name, theme) => {
    expect(isOpaque(theme.colors.modalBackground)).toBe(true);
  });
});
