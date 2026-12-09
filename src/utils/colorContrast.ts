/**
 * WCAG contrast helpers: parse a colour, composite a translucent colour over
 * an opaque one, and measure the contrast ratio between two opaque colours.
 * Pure functions, shared by the NFT theme generator and the theme tests.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * Parse `#RGB`, `#RRGGBB`, `#RRGGBBAA` (the form `${color}20` produces) or
 * `rgb()` / `rgba()`. Returns null for anything else.
 */
export function parseColor(color: string): Rgba | null {
  const value = color.trim();

  const hex = /^#?([a-f\d]{3}|[a-f\d]{6}|[a-f\d]{8})$/i.exec(value);
  if (hex) {
    const digits =
      hex[1].length === 3
        ? hex[1]
            .split('')
            .map((char) => char + char)
            .join('')
        : hex[1];
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
      a: digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1,
    };
  }

  const fn =
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(
      value
    );
  if (fn) {
    return {
      r: Number(fn[1]),
      g: Number(fn[2]),
      b: Number(fn[3]),
      a: fn[4] === undefined ? 1 : Number(fn[4]),
    };
  }

  return null;
}

function parseOrThrow(color: string): Rgba {
  const rgba = parseColor(color);
  if (!rgba) {
    throw new Error(`Unparseable colour: ${color}`);
  }
  return rgba;
}

/**
 * Composite `foreground` (any alpha) over an opaque `background`; returns
 * the resulting opaque colour as `#RRGGBB`.
 */
export function compositeOver(foreground: string, background: string): string {
  const fg = parseOrThrow(foreground);
  const bg = parseOrThrow(background);
  const mix = (f: number, b: number) => Math.round(f * fg.a + b * (1 - fg.a));
  return rgbToHex(mix(fg.r, bg.r), mix(fg.g, bg.g), mix(fg.b, bg.b));
}

/** WCAG 2 relative luminance of an opaque colour (alpha is ignored). */
export function relativeLuminance(color: string): number {
  const { r, g, b } = parseOrThrow(color);
  const [rs, gs, bs] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

/**
 * WCAG 2 contrast ratio (1..21) between two opaque colours. Alpha is
 * ignored: composite a translucent colour with `compositeOver` first.
 */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return la > lb ? (la + 0.05) / (lb + 0.05) : (lb + 0.05) / (la + 0.05);
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((x) => Math.max(0, Math.min(255, x)).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}
