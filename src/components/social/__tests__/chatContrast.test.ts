import { darkTheme, lightTheme } from '@/constants/themes';
import { compositeOver, contrastRatio } from '@/utils/colorContrast';

describe.each([lightTheme, darkTheme])('$mode chat contrast', (theme) => {
  it('keeps message text and translucent time readable across the gradient', () => {
    for (const stop of theme.gradients.chat) {
      for (const ink of [
        theme.colors.buttonText,
        theme.colors.buttonText + 'B3',
      ]) {
        expect(
          contrastRatio(compositeOver(ink, stop), stop)
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it('keeps incoming text readable over the coast and glass highlight', () => {
    const glass = theme.glassLevels[2];
    const { text, textMuted, primary, primaryDark } = theme.colors;
    for (const color of Object.values(theme.backdrop)) {
      if (typeof color !== 'string') continue;
      const fill = compositeOver(glass.fill, color);
      for (const surface of [fill, compositeOver(glass.specular, fill)]) {
        for (const ink of [
          text,
          textMuted,
          compositeOver(text + 'B3', surface),
          theme.mode === 'dark' ? primaryDark : primary,
        ]) {
          expect(contrastRatio(ink, surface)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
