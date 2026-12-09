import { darkTheme, lightTheme } from '../themes';
import { semanticContrastFailures } from '@/__tests__/fixtures/semanticContrast';

describe('lightTheme semantic text contrast (WCAG AA)', () => {
  const c = lightTheme.colors;
  const plainSurfaces = ['#FFFFFF', c.background, c.card, c.surface];
  const tintSurfaces = ['#FFFFFF', c.background];

  it.each([
    ['warning', c.warning, c.warningLight],
    ['error', c.error, c.errorLight],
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
  it('keeps warning and error and their tints at their original values', () => {
    expect(darkTheme.colors.warning).toBe('#FF9F0A');
    expect(darkTheme.colors.error).toBe('#FF453A');
    expect(darkTheme.colors.warningLight).toBe('rgba(255, 159, 10, 0.22)');
    expect(darkTheme.colors.errorLight).toBe('rgba(255, 69, 58, 0.22)');
  });
});
