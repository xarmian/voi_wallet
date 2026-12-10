import {
  DARK_CARD_MAX_LUMINANCE,
  ensureSemanticTextContrast,
  generateThemeFromColors,
} from '../themeGenerator';
import { ExtractedColors } from '../colorExtraction';
import { darkTheme } from '@/constants/themes';
import {
  AA,
  semanticContrastFailures,
} from '@/__tests__/fixtures/semanticContrast';
import {
  contrastRatio,
  parseColor,
  relativeLuminance,
} from '@/utils/colorContrast';

// NFT-like inputs: [primary, dominant/background].
const INPUTS: Record<string, [string, string]> = {
  blue: ['#1E6FD9', '#E8F0FB'],
  green: ['#2E9E4F', '#EAF6EE'],
  red: ['#D32F2F', '#FBEAEA'],
  purple: ['#7B3FBF', '#F1EAF9'],
  nearBlack: ['#0B0B0F', '#0B0B0F'],
  nearWhite: ['#F4F4F2', '#F4F4F2'],
  // Unparseable primary: the generator falls back to a black/white primary.
  invalidHex: ['not-a-hex', '#808080'],
};

function extracted([primary, dominant]: [string, string]): ExtractedColors {
  return {
    primary,
    secondary: primary,
    accent: primary,
    background: dominant,
    dominant,
    vibrant: primary,
    isDark: false,
  };
}

function hue(hex: string): number {
  const { r, g, b } = parseColor(hex)!;
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d === 0) return 0;
  if (max === rn) return (((gn - bn) / d + 6) % 6) * 60;
  if (max === gn) return ((bn - rn) / d + 2) * 60;
  return ((rn - gn) / d + 4) * 60;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// Light-mode warning/error/success the generator produced before the
// contrast fix, used only to check the fix keeps their hue.
const LIGHT_BEFORE: Record<
  string,
  { warning: string; error: string; success: string }
> = {
  blue: { warning: '#85F524', error: '#F524BC', success: '#24F586' },
  green: { warning: '#C1D840', error: '#D8A940', success: '#40D84E' },
  red: { warning: '#E68633', error: '#E63333', success: '#9EE633' },
  purple: { warning: '#D24847', error: '#D24787', success: '#47D2AE' },
  nearBlack: { warning: '#A1777D', error: '#A17790', success: '#77A190' },
};

describe('generateThemeFromColors light mode: semantic text contrast', () => {
  it.each(Object.keys(INPUTS))(
    '%s: warning, error and success meet 4.5:1 on the theme surfaces and their tints',
    (name) => {
      const c = generateThemeFromColors(
        extracted(INPUTS[name]),
        'light'
      ).colors;
      const surfaces = [c.background, c.surface, c.card];
      expect([
        ...semanticContrastFailures(
          `${name} warning`,
          c.warning,
          c.warningLight,
          surfaces,
          surfaces
        ),
        ...semanticContrastFailures(
          `${name} error`,
          c.error,
          c.errorLight,
          surfaces,
          surfaces
        ),
        ...semanticContrastFailures(
          `${name} success`,
          c.success,
          c.successLight,
          surfaces,
          surfaces
        ),
      ]).toEqual([]);
    }
  );

  it.each(Object.keys(LIGHT_BEFORE))(
    '%s: darkening keeps the hue of warning, error and success',
    (name) => {
      const c = generateThemeFromColors(
        extracted(INPUTS[name]),
        'light'
      ).colors;
      expect(
        hueDistance(hue(c.warning), hue(LIGHT_BEFORE[name].warning))
      ).toBeLessThanOrEqual(3);
      expect(
        hueDistance(hue(c.error), hue(LIGHT_BEFORE[name].error))
      ).toBeLessThanOrEqual(3);
      expect(
        hueDistance(hue(c.success), hue(LIGHT_BEFORE[name].success))
      ).toBeLessThanOrEqual(3);
    }
  );

  it.each([
    ['warning fallback', '#FF9500'],
    ['error fallback', '#FF3B30'],
    ['success fallback', '#34C759'],
  ])(
    'ensureSemanticTextContrast lifts the %s (%s) to 4.5:1',
    (label, color) => {
      const surfaces = ['#FFFFFF', '#F5F5F7'];
      const fixed = ensureSemanticTextContrast(color, surfaces);
      const tint = `rgba(${Object.values(parseColor(fixed)!)
        .slice(0, 3)
        .join(', ')}, 0.14)`;
      expect(
        semanticContrastFailures(label, fixed, tint, surfaces, surfaces)
      ).toEqual([]);
      expect(hueDistance(hue(fixed), hue(color))).toBeLessThanOrEqual(3);
    }
  );

  it('ensureSemanticTextContrast leaves a colour that already passes alone', () => {
    expect(ensureSemanticTextContrast('#7A2E00', ['#FFFFFF'])).toBe('#7A2E00');
  });
});

describe('generateThemeFromColors dark mode: semantic text contrast', () => {
  type Token = 'warning' | 'error' | 'success';
  const TOKENS: Token[] = ['warning', 'error', 'success'];

  // Dark-mode warning/error/success the generator produced before the
  // contrast fix (generateSemanticColor's output), used only to check the
  // fix keeps their hue. Every one of them failed AA, so all of them change.
  const DARK_BEFORE: Record<string, Record<Token, string>> = {
    blue: { warning: '#78ED12', error: '#ED12B3', success: '#12ED78' },
    green: { warning: '#A6B847', error: '#B89547', success: '#47B852' },
    red: { warning: '#E3791C', error: '#E31C1C', success: '#93E31C' },
    purple: { warning: '#CB3634', error: '#CB3478', success: '#34CBA5' },
    nearBlack: { warning: '#817E7E', error: '#817E80', success: '#7E8180' },
    nearWhite: { warning: '#8C8673', error: '#8C7A73', success: '#7A8C73' },
    // Greyscale: the fallback primary is white, so the hue is undefined.
    invalidHex: { warning: '#808080', error: '#808080', success: '#808080' },
  };

  // Dark background/surface/card for inputs whose card was already under
  // DARK_CARD_MAX_LUMINANCE: the cap leaves them byte-identical.
  const SURFACES_UNDER_CAP: Record<
    string,
    { background: string; surface: string; card: string }
  > = {
    nearBlack: { background: '#020203', surface: '#030305', card: '#040406' },
  };

  const isGreyscale = (color: string): boolean => {
    const { r, g, b } = parseColor(color)!;
    return r === g && g === b;
  };

  it.each(Object.keys(INPUTS))(
    '%s: warning, error and success meet 4.5:1 on the theme surfaces and their tints',
    (name) => {
      const c = generateThemeFromColors(extracted(INPUTS[name]), 'dark').colors;
      const surfaces = [c.background, c.surface, c.card];
      expect([
        ...semanticContrastFailures(
          `${name} warning`,
          c.warning,
          c.warningLight,
          surfaces,
          surfaces
        ),
        ...semanticContrastFailures(
          `${name} error`,
          c.error,
          c.errorLight,
          surfaces,
          surfaces
        ),
        ...semanticContrastFailures(
          `${name} success`,
          c.success,
          c.successLight,
          surfaces,
          surfaces
        ),
      ]).toEqual([]);
    }
  );

  it.each(
    Object.keys(INPUTS).flatMap((name) =>
      TOKENS.map((token) => [name, token] as const)
    )
  )('%s %s: lightening keeps the hue', (name, token) => {
    const c = generateThemeFromColors(extracted(INPUTS[name]), 'dark').colors;
    const before = DARK_BEFORE[name][token];
    if (isGreyscale(before)) {
      expect(isGreyscale(c[token])).toBe(true);
    } else {
      expect(hueDistance(hue(c[token]), hue(before))).toBeLessThanOrEqual(3);
    }
  });

  it('DARK_CARD_MAX_LUMINANCE is the static dark theme card luminance', () => {
    expect(DARK_CARD_MAX_LUMINANCE).toBeCloseTo(
      relativeLuminance(darkTheme.colors.card),
      3
    );
  });

  it.each(Object.keys(INPUTS))(
    '%s: the card is no brighter than DARK_CARD_MAX_LUMINANCE',
    (name) => {
      const c = generateThemeFromColors(extracted(INPUTS[name]), 'dark').colors;
      expect(relativeLuminance(c.card)).toBeLessThanOrEqual(
        DARK_CARD_MAX_LUMINANCE
      );
    }
  );

  it.each(Object.keys(SURFACES_UNDER_CAP))(
    '%s: a card already under the cap leaves the surfaces unchanged',
    (name) => {
      const c = generateThemeFromColors(extracted(INPUTS[name]), 'dark').colors;
      expect({
        background: c.background,
        surface: c.surface,
        card: c.card,
      }).toEqual(SURFACES_UNDER_CAP[name]);
    }
  );

  it.each(Object.keys(INPUTS))(
    '%s: body text meets 4.5:1 on each surface',
    (name) => {
      const c = generateThemeFromColors(extracted(INPUTS[name]), 'dark').colors;
      for (const surface of [c.background, c.surface, c.card]) {
        expect(contrastRatio(c.text, surface)).toBeGreaterThanOrEqual(AA);
      }
    }
  );

  const DARK_FALLBACK_SURFACES = ['#000000', '#1C1C1E'];
  const darkTint = (color: string): string =>
    `rgba(${Object.values(parseColor(color)!).slice(0, 3).join(', ')}, 0.22)`;

  it.each([
    ['success fallback', '#30D158'],
    ['warning fallback', '#FF9F0A'],
  ])(
    'ensureSemanticTextContrast (dark) keeps the %s (%s), which meets 4.5:1',
    (label, color) => {
      const surfaces = DARK_FALLBACK_SURFACES;
      const fixed = ensureSemanticTextContrast(color, surfaces, 'dark');
      expect(fixed).toBe(color);
      expect(
        semanticContrastFailures(
          label,
          fixed,
          darkTint(fixed),
          surfaces,
          surfaces
        )
      ).toEqual([]);
    }
  );

  it('ensureSemanticTextContrast (dark) lifts the error fallback (#FF453A) to 4.5:1', () => {
    const surfaces = DARK_FALLBACK_SURFACES;
    const fixed = ensureSemanticTextContrast('#FF453A', surfaces, 'dark');
    expect(fixed).not.toBe('#FF453A');
    expect(
      semanticContrastFailures(
        'error fallback',
        fixed,
        darkTint(fixed),
        surfaces,
        surfaces
      )
    ).toEqual([]);
    expect(hueDistance(hue(fixed), hue('#FF453A'))).toBeLessThanOrEqual(3);
  });

  it('ensureSemanticTextContrast (dark) leaves a colour that already passes alone', () => {
    // #FFD60A measures 14.88:1 on #000000, and 9.44:1 at its lowest, on its
    // own 0.22 tint over #000000.
    expect(ensureSemanticTextContrast('#FFD60A', ['#000000'], 'dark')).toBe(
      '#FFD60A'
    );
  });
});

describe('generateThemeFromColors: onSuccess ink on a solid success fill', () => {
  it.each(
    Object.keys(INPUTS).flatMap((name) =>
      (['light', 'dark'] as const).map((mode) => [name, mode] as const)
    )
  )('%s (%s): onSuccess meets 4.5:1 on success', (name, mode) => {
    const c = generateThemeFromColors(extracted(INPUTS[name]), mode).colors;
    expect(typeof c.onSuccess).toBe('string');
    expect(contrastRatio(c.onSuccess, c.success)).toBeGreaterThanOrEqual(AA);
  });
});
