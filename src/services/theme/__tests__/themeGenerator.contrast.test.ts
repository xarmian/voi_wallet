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
  yellow: ['#FFD60A', '#3A2F00'],
  cyan: ['#4DD0E1', '#102A2E'],
  pink: ['#FF8AC4', '#2A1020'],
  orange: ['#F57C00', '#2B1600'],
  grey: ['#808080', '#808080'],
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

function isGreyscale(color: string): boolean {
  const { r, g, b } = parseColor(color)!;
  return r === g && g === b;
}

type Mode = 'light' | 'dark';

// Every input in both modes.
const INPUT_MODES = Object.keys(INPUTS).flatMap((name) =>
  (['light', 'dark'] as const).map((mode): [string, Mode] => [name, mode])
);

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
  // Dark background/surface/card for inputs whose card was already under
  // DARK_CARD_MAX_LUMINANCE: the cap leaves them byte-identical.
  const SURFACES_UNDER_CAP: Record<
    string,
    { background: string; surface: string; card: string }
  > = {
    nearBlack: { background: '#020203', surface: '#030305', card: '#040406' },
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

describe('generateThemeFromColors: ink on a solid semantic fill', () => {
  const FILL_INKS = [
    ['onSuccess', 'success'],
    ['onError', 'error'],
    ['onWarning', 'warning'],
  ] as const;

  it.each(
    INPUT_MODES.flatMap(([name, mode]) =>
      FILL_INKS.map(([ink, fill]) => [name, mode, ink, fill] as const)
    )
  )('%s (%s): %s meets 4.5:1 on %s', (name, mode, ink, fill) => {
    const c = generateThemeFromColors(extracted(INPUTS[name]), mode).colors;
    expect(typeof c[ink]).toBe('string');
    expect(contrastRatio(c[ink], c[fill])).toBeGreaterThanOrEqual(AA);
  });
});

describe('generateThemeFromColors: semantic colours keep their own hue', () => {
  // Green, orange and red, whatever the hue or saturation of the artwork.
  const TARGET_HUES = { success: 120, warning: 40, error: 0 } as const;

  it.each(INPUT_MODES)(
    '%s (%s): success is green, warning is orange and error is red',
    (name, mode) => {
      const c = generateThemeFromColors(extracted(INPUTS[name]), mode).colors;
      for (const token of ['success', 'warning', 'error'] as const) {
        const color = c[token];
        expect({ token, color, greyscale: isGreyscale(color) }).toEqual({
          token,
          color,
          greyscale: false,
        });
        expect(hueDistance(hue(color), TARGET_HUES[token])).toBeLessThanOrEqual(
          3
        );
      }
    }
  );
});

describe('generateThemeFromColors: buttonText on a solid primary fill', () => {
  const WHITE = '#FFFFFF';
  const INK = '#0A0A0F';
  const MIN_BUTTON_CONTRAST = 3;

  it.each(INPUT_MODES)(
    '%s (%s): the label is white or near-black, at least 3:1 on the fill and its gradient end',
    (name, mode) => {
      const theme = generateThemeFromColors(extracted(INPUTS[name]), mode);
      const { buttonText, primary } = theme.colors;
      expect([WHITE, INK]).toContain(buttonText);
      expect(contrastRatio(buttonText, primary)).toBeGreaterThanOrEqual(
        MIN_BUTTON_CONTRAST
      );
      expect(
        contrastRatio(buttonText, theme.gradients.primary[1])
      ).toBeGreaterThanOrEqual(MIN_BUTTON_CONTRAST);
    }
  );

  it.each(INPUT_MODES)(
    '%s (%s): the label is white exactly when white measures 3:1 on the primary',
    (name, mode) => {
      const c = generateThemeFromColors(extracted(INPUTS[name]), mode).colors;
      expect(c.buttonText).toBe(
        contrastRatio(WHITE, c.primary) >= MIN_BUTTON_CONTRAST ? WHITE : INK
      );
    }
  );

  it('keeps white on a blue primary that measures between 3:1 and 4.5:1 (dark)', () => {
    const c = generateThemeFromColors(extracted(INPUTS.blue), 'dark').colors;
    const ratio = contrastRatio(WHITE, c.primary);
    expect(ratio).toBeGreaterThanOrEqual(MIN_BUTTON_CONTRAST);
    expect(ratio).toBeLessThan(AA);
    expect(c.buttonText).toBe(WHITE);
  });

  it.each(['yellow', 'cyan', 'nearWhite'])(
    '%s (dark): a bright primary gets the near-black label',
    (name) => {
      const c = generateThemeFromColors(extracted(INPUTS[name]), 'dark').colors;
      expect(c.buttonText).toBe(INK);
    }
  );
});
