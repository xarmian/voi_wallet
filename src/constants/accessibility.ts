/**
 * Font-scale ceiling for a digit inside a fixed-size PIN keypad key.
 * The keys don't grow with text size, so an unbounded digit is clipped by
 * its key at accessibility sizes. 1.5 keeps the largest keypad digit
 * (28 pt in a 60 pt key) inside its key; every other text keeps scaling.
 */
export const KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER = 1.5;
