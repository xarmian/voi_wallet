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

describe('darkTheme semantic colors', () => {
  it('uses the night warning, error and success colors and matching tints', () => {
    expect(darkTheme.colors.warning).toBe('#ffbf77');
    expect(darkTheme.colors.error).toBe('#ffadbc');
    expect(darkTheme.colors.success).toBe('#69ecc1');
    expect(darkTheme.colors.warningLight).toBe('#ffbf7724');
    expect(darkTheme.colors.errorLight).toBe('#ffadbc24');
    expect(darkTheme.colors.successLight).toBe('#69ecc124');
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
