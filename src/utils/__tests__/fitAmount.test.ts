import { fitAmount, MIN_AMOUNT_SIZE } from '../fitAmount';

const DISPLAY = 48;
// A 337 pt row, its 8 pt gap and a 118 pt unit.
const ROOM = 337 - 8 - 118;

// The widths of the bold iOS system font at its widest, with letter spacing.
const drawnWidth = (text: string, size: number) =>
  size *
  [...text].reduce((sum, c) => sum + (c === '.' ? 0.348 : 0.694) - 1.5 / 48, 0);

describe('fitAmount', () => {
  it.each([1, 1.5, 2])(
    'keeps the display size for a short amount at font scale %s',
    (fontScale) => {
      const { fontSize, width } = fitAmount('1', DISPLAY, ROOM, fontScale);
      expect(fontSize).toBe(DISPLAY);
      expect(width).toBeGreaterThan(drawnWidth('1', DISPLAY * fontScale));
      expect(width).toBeLessThan(ROOM);
    }
  );

  describe.each([
    '0.000005',
    '0.00000000',
    '52796.28672007',
    '9999985103.506748',
    // The whole balance of a token with 18 decimals.
    '1234.123456789012345678',
  ])('%s', (text) => {
    it.each([1, 1.5, 2])('fits the room at font scale %s', (fontScale) => {
      const { fontSize, width } = fitAmount(text, DISPLAY, ROOM, fontScale);
      expect(fontSize).toBeLessThan(DISPLAY);
      expect(fontSize * fontScale).toBeGreaterThanOrEqual(MIN_AMOUNT_SIZE);
      expect(width).toBeCloseTo(ROOM, 5);
      expect(width! - drawnWidth(text, fontSize * fontScale)).toBeGreaterThan(
        4
      );
    });
  });

  it('gives a long amount more width than a short one', () => {
    const short = fitAmount('0.0005', DISPLAY, 260, 1);
    const long = fitAmount('9999985103.506748', DISPLAY, 260, 1);
    expect(short.fontSize).toBe(DISPLAY);
    expect(short.width).toBeLessThan(long.width!);
    expect(long.width).toBeCloseTo(260, 5);
  });

  it('never goes past the display size when text is drawn smaller', () => {
    expect(fitAmount('0.000005', DISPLAY, 1000, 0.8).fontSize).toBe(DISPLAY);
  });

  it.each([1, 1.5, 2])(
    'draws a very long amount at the floor, within the room, at font scale %s',
    (fontScale) => {
      const { fontSize, width } = fitAmount(
        '9'.repeat(40),
        DISPLAY,
        ROOM,
        fontScale
      );
      expect(fontSize * fontScale).toBeCloseTo(MIN_AMOUNT_SIZE, 5);
      expect(width).toBe(ROOM);
    }
  );

  it('uses the display size and sets no width until the room is known', () => {
    expect(fitAmount('9'.repeat(40), DISPLAY, undefined, 1)).toEqual({
      fontSize: DISPLAY,
    });
  });
});
