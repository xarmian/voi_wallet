import { compositeOver, contrastRatio } from '@/utils/colorContrast';

// WCAG AA for body text.
export const AA = 4.5;

// Hex alpha suffixes the app appends to a semantic colour for tinted card
// backgrounds (`${colors.warning}20` etc.). 0x40 is only used for borders.
export const TINT_SUFFIXES = ['10', '12', '15', '20', '25'];

/**
 * Measure `color` drawn as text/icon on each of `plainSurfaces`, and on each
 * of `tintSurfaces` overlaid with the colour's own hex-suffixed tints and
 * with `lightTint` (the theme's `<token>Light` rgba). Returns one line per
 * measurement below AA, with the ratio, so a failure names every site.
 */
export function semanticContrastFailures(
  label: string,
  color: string,
  lightTint: string,
  plainSurfaces: string[],
  tintSurfaces: string[]
): string[] {
  const out: string[] = [];
  const check = (what: string, bg: string) => {
    const ratio = contrastRatio(color, bg);
    if (ratio < AA) {
      out.push(`${label} ${color} on ${what}: ${ratio.toFixed(2)}:1`);
    }
  };
  for (const surface of plainSurfaces) {
    check(surface, surface);
  }
  for (const surface of tintSurfaces) {
    for (const suffix of TINT_SUFFIXES) {
      check(
        `${color}${suffix} over ${surface}`,
        compositeOver(`${color}${suffix}`, surface)
      );
    }
    check(`${lightTint} over ${surface}`, compositeOver(lightTint, surface));
  }
  return out;
}
