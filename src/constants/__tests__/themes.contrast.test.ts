import { lightTheme, darkTheme } from '../themes';
import { compositeOver, contrastRatio } from '@/utils/colorContrast';

describe.each([lightTheme, darkTheme])(
  '$mode contrast',
  ({ colors, glassLevels }) => {
    function check(ink: string, fill: string) {
      const surface = compositeOver(fill, colors.background);
      expect(
        contrastRatio(compositeOver(ink, surface), surface)
      ).toBeGreaterThanOrEqual(4.5);
    }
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
