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

describe('onSuccess ink on a solid success fill (WCAG AA)', () => {
  it.each([
    ['lightTheme', lightTheme],
    ['darkTheme', darkTheme],
  ])('%s: onSuccess meets 4.5:1 on success', (_name, theme) => {
    const { onSuccess, success } = theme.colors;
    expect(typeof onSuccess).toBe('string');
    expect(contrastRatio(onSuccess, success)).toBeGreaterThanOrEqual(AA);
  });
});
