import {
  amountFontSize,
  DIGIT_WIDTH,
  MIN_AMOUNT_SIZE,
} from '../amountFontSize';

const DISPLAY = 48;
// A 337 pt row, its 8 pt gap and a 118 pt unit.
const ROOM = 337 - 8 - 118;

describe('amountFontSize', () => {
  it.each([1, 1.5, 2])(
    'keeps the display size for a short amount at font scale %s',
    (fontScale) => {
      expect(amountFontSize('1', DISPLAY, ROOM, fontScale)).toBe(DISPLAY);
    }
  );

  describe.each([
    '0.000005',
    '0.00000000',
    '52796.28672007',
    // The whole balance of a token with 18 decimals.
    '1234.123456789012345678',
  ])('%s', (text) => {
    it.each([1, 1.5, 2])('fills the room at font scale %s', (fontScale) => {
      const size = amountFontSize(text, DISPLAY, ROOM, fontScale);
      const width = text.length * DIGIT_WIDTH * size * fontScale;
      expect(size).toBeLessThan(DISPLAY);
      expect(width).toBeCloseTo(ROOM, 5);
    });
  });

  it('never goes past the display size when text is drawn smaller', () => {
    expect(amountFontSize('0.000005', DISPLAY, 1000, 0.8)).toBe(DISPLAY);
  });

  it.each([1, 1.5, 2])(
    'draws a very long amount at the floor at font scale %s',
    (fontScale) => {
      const size = amountFontSize('9'.repeat(40), DISPLAY, ROOM, fontScale);
      expect(size * fontScale).toBeCloseTo(MIN_AMOUNT_SIZE, 5);
    }
  );

  it('uses the display size until the room is known', () => {
    expect(amountFontSize('9'.repeat(40), DISPLAY, undefined, 1)).toBe(DISPLAY);
  });
});
