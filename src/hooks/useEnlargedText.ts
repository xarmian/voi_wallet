import { useWindowDimensions, type ViewStyle } from 'react-native';

/**
 * Whether text is drawn larger than the default size. Layout changes for
 * large text apply only then, so nothing moves at the default size or below.
 */
export function useEnlargedText(): boolean {
  return useWindowDimensions().fontScale > 1;
}

/**
 * Text props that shrink a text onto one line instead of splitting or
 * truncating it, for an amount. Only the line count is checked, so with more
 * lines an amount could still split inside its digits. Android shrinks the
 * text as far as it takes: give the text a box about as wide as its card, not
 * the space left beside something else.
 */
export const FIT_ONE_LINE = Object.freeze({
  numberOfLines: 1,
  adjustsFontSizeToFit: true,
} as const);

/**
 * A row item that takes the space its siblings leave, as `flex: 1` does, for
 * one that becomes a WRAPPED_ROW_ITEM when the text is enlarged. The layout
 * engine keeps a measured flex basis when the style changes to a definite one
 * (`flex: 1` is a basis of 0), so after the text size went back down with the
 * app open the item kept its large-text width and pushed its siblings off the
 * row. A width of 0 lays out the same and always replaces the measured one.
 */
export const ROW_ITEM = Object.freeze({
  flexGrow: 1,
  width: 0,
} as const) satisfies ViewStyle;

/**
 * The item of a `flexWrap: 'wrap'` row that fills its line: what doesn't fit
 * beside it moves to the next line, and it is never wider than the row. It
 * replaces ROW_ITEM, whose basis is 0, and has no flexShrink: the layout
 * engine reads the basis of a row's only item that both grows and shrinks as
 * 0 too, and either way the row would never wrap.
 */
export const WRAPPED_ROW_ITEM = Object.freeze({
  flexGrow: 1,
  flexShrink: 0,
  flexBasis: 'auto',
  maxWidth: '100%',
} as const) satisfies ViewStyle;

/** A generous average character width, as a fraction of the font size. */
const CHARACTER_WIDTH = 0.62;

/**
 * The largest font multiplier at which the longest word of `text` still fits
 * in `width`, and at least 1. Pass it as `maxFontSizeMultiplier` when the text
 * is enlarged, for a text that may wrap between words: fitting it to a number
 * of lines would not notice a word split across two of them.
 */
export function wordFitMultiplier(
  text: string,
  fontSize: number,
  width: number
): number {
  const longest = Math.max(1, ...text.split(/\s+/).map((word) => word.length));
  return Math.max(1, width / (longest * fontSize * CHARACTER_WIDTH));
}
