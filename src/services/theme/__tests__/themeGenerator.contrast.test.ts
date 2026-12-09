import {
  ensureSemanticTextContrast,
  generateThemeFromColors,
} from '../themeGenerator';
import { ExtractedColors } from '../colorExtraction';
import {
  AA,
  semanticContrastFailures,
} from '@/__tests__/fixtures/semanticContrast';
import { contrastRatio, parseColor } from '@/utils/colorContrast';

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

describe('generateThemeFromColors dark mode is unchanged', () => {
  // Captured from the generator before the light-mode contrast fix.
  const DARK_EXPECTED: Record<
    string,
    {
      warning: string;
      error: string;
      warningLight: string;
      errorLight: string;
      glowError: string;
      success: string;
      successLight: string;
    }
  > = {
    blue: {
      warning: '#78ED12',
      error: '#ED12B3',
      warningLight: 'rgba(120, 237, 18, 0.22)',
      errorLight: 'rgba(237, 18, 179, 0.22)',
      glowError: 'rgba(237, 18, 179, 0.45)',
      success: '#12ED78',
      successLight: 'rgba(18, 237, 120, 0.22)',
    },
    green: {
      warning: '#A6B847',
      error: '#B89547',
      warningLight: 'rgba(166, 184, 71, 0.22)',
      errorLight: 'rgba(184, 149, 71, 0.22)',
      glowError: 'rgba(184, 149, 71, 0.45)',
      success: '#47B852',
      successLight: 'rgba(71, 184, 82, 0.22)',
    },
    red: {
      warning: '#E3791C',
      error: '#E31C1C',
      warningLight: 'rgba(227, 121, 28, 0.22)',
      errorLight: 'rgba(227, 28, 28, 0.22)',
      glowError: 'rgba(227, 28, 28, 0.45)',
      success: '#93E31C',
      successLight: 'rgba(147, 227, 28, 0.22)',
    },
    purple: {
      warning: '#CB3634',
      error: '#CB3478',
      warningLight: 'rgba(203, 54, 52, 0.22)',
      errorLight: 'rgba(203, 52, 120, 0.22)',
      glowError: 'rgba(203, 52, 120, 0.45)',
      success: '#34CBA5',
      successLight: 'rgba(52, 203, 165, 0.22)',
    },
    nearBlack: {
      warning: '#817E7E',
      error: '#817E80',
      warningLight: 'rgba(129, 126, 126, 0.22)',
      errorLight: 'rgba(129, 126, 128, 0.22)',
      glowError: 'rgba(129, 126, 128, 0.45)',
      success: '#7E8180',
      successLight: 'rgba(126, 129, 128, 0.22)',
    },
    nearWhite: {
      warning: '#8C8673',
      error: '#8C7A73',
      warningLight: 'rgba(140, 134, 115, 0.22)',
      errorLight: 'rgba(140, 122, 115, 0.22)',
      glowError: 'rgba(140, 122, 115, 0.45)',
      success: '#7A8C73',
      successLight: 'rgba(122, 140, 115, 0.22)',
    },
    invalidHex: {
      warning: '#808080',
      error: '#808080',
      warningLight: 'rgba(128, 128, 128, 0.22)',
      errorLight: 'rgba(128, 128, 128, 0.22)',
      glowError: 'rgba(128, 128, 128, 0.45)',
      success: '#808080',
      successLight: 'rgba(128, 128, 128, 0.22)',
    },
  };

  it.each(Object.keys(INPUTS))('%s: semantic colours match', (name) => {
    const c = generateThemeFromColors(extracted(INPUTS[name]), 'dark').colors;
    expect({
      warning: c.warning,
      error: c.error,
      warningLight: c.warningLight,
      errorLight: c.errorLight,
      glowError: c.glowError,
      success: c.success,
      successLight: c.successLight,
    }).toEqual(DARK_EXPECTED[name]);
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
