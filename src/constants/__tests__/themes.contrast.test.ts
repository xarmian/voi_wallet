import { lightTheme, darkTheme } from '../themes';
import {
  compositeOver,
  contrastRatio,
  parseColor,
} from '@/utils/colorContrast';

describe.each([lightTheme, darkTheme])(
  '$mode contrast',
  ({ colors, glassLevels }) => {
    function check(ink: string, fill: string) {
      const surface = compositeOver(fill, colors.background);
      expect(
        contrastRatio(compositeOver(ink, surface), surface)
      ).toBeGreaterThanOrEqual(4.5);
    }
    it('keeps error text legible on the danger tint', () => {
      check(colors.error, compositeOver(colors.dangerLight, colors.surface));
    });
    it('distinguishes the off track from the surface and level 2 glass', () => {
      const glass = compositeOver(glassLevels[2].fill, colors.background);
      for (const fill of [colors.surface, glass]) {
        expect(
          contrastRatio(colors.switchTrackOff, fill)
        ).toBeGreaterThanOrEqual(3);
      }
    });
    describe.each(['text', 'textSecondary', 'textMuted'] as const)(
      '%s',
      (ink) => {
        it.each(['surface', 'card', 'background'] as const)(
          'on %s',
          (surface) => check(colors[ink], colors[surface])
        );
        it.each([1, 2, 3] as const)('on glass %i', (level) =>
          check(colors[ink], glassLevels[level].fill)
        );
        it.each([1, 2, 3] as const)('on solid glass %i', (level) =>
          check(colors[ink], glassLevels[level].solidFill)
        );
      }
    );
    it.each([
      ['buttonText', 'primary'],
      ['onSuccess', 'success'],
      ['onWarning', 'warning'],
      ['onError', 'error'],
    ] as const)('%s on %s', (ink, fill) => check(colors[ink], colors[fill]));
  }
);

it('paints more red than blue in the dark danger tint', () => {
  const { dangerLight, surface } = darkTheme.colors;
  const tint = parseColor(compositeOver(dangerLight, surface))!;
  expect(tint.r).toBeGreaterThan(tint.b);
});

it('keeps headings legible over the moon and leaves the sun opaque', () => {
  const { colors, backdrop } = darkTheme;
  const { r, g, b } = parseColor(backdrop.sun)!;
  const moon = compositeOver(
    `rgba(${r}, ${g}, ${b}, ${backdrop.sunOpacity})`,
    backdrop.horizon
  );
  expect(contrastRatio(colors.text, moon)).toBeGreaterThanOrEqual(3);
  expect(lightTheme.backdrop.sunOpacity).toBe(1);
});
