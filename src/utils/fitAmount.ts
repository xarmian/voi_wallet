/**
 * The widest digit and the point of the bold iOS system font as fractions of
 * the font size, rounded up.
 */
const DIGIT_WIDTH = 0.68;
const POINT_WIDTH = 0.35;

/** Room for the field's border, its default padding and the cursor. */
const FIELD_EDGES = 8;

/**
 * The smallest an amount is drawn, in points on screen. An amount too long for
 * the room even at this size is still cut off.
 */
export const MIN_AMOUNT_SIZE = 12;

/**
 * The font size and field width at which every digit of an amount fits in
 * `room`: at most `displaySize`, and drawn no smaller than MIN_AMOUNT_SIZE. A
 * text input clips what it has no room for, and a clipped amount reads as a
 * different one. The width is explicit because React Native sizes a text input
 * by its previous text when its value is set from code.
 * `room` is undefined until it has been measured.
 */
export function fitAmount(
  text: string,
  displaySize: number,
  room: number | undefined,
  fontScale: number
): { fontSize: number; width?: number } {
  if (room === undefined) return { fontSize: displaySize };
  const points = text.split('.').length - 1;
  const widthPerPt =
    (text.length - points) * DIGIT_WIDTH + points * POINT_WIDTH;
  const drawn = Math.max(MIN_AMOUNT_SIZE, (room - FIELD_EDGES) / widthPerPt);
  const fontSize = Math.min(displaySize, drawn / fontScale);
  return {
    fontSize,
    width: Math.min(room, fontSize * fontScale * widthPerPt + FIELD_EDGES),
  };
}
