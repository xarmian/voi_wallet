/**
 * The widest digit of the bold iOS system font as a fraction of the font size
 * (0.675 at 16 pt), rounded up.
 */
export const DIGIT_WIDTH = 0.68;

/**
 * The smallest an amount is drawn, in points on screen. An amount too long for
 * the room even at this size is still cut off.
 */
export const MIN_AMOUNT_SIZE = 12;

/**
 * The font size at which every digit of an amount fits in `room`, at most
 * `displaySize` and drawn no smaller than MIN_AMOUNT_SIZE. A text input clips
 * what it has no room for, and a clipped amount reads as a different one.
 * `room` is undefined until it has been measured.
 */
export function amountFontSize(
  text: string,
  displaySize: number,
  room: number | undefined,
  fontScale: number
): number {
  if (room === undefined) return displaySize;
  const drawn = Math.max(MIN_AMOUNT_SIZE, room / (text.length * DIGIT_WIDTH));
  return Math.min(displaySize, drawn / fontScale);
}
