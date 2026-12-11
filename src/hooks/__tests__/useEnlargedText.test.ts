/**
 * The shared pieces of large-text layout: whether the text is enlarged, and
 * how far a text can be enlarged before its longest word is wider than its
 * line.
 */

import { renderHook } from '@testing-library/react-native';

import {
  FIT_ONE_LINE,
  ROW_ITEM,
  WRAPPED_ROW_ITEM,
  useEnlargedText,
  wordFitMultiplier,
} from '../useEnlargedText';

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 390,
    height: 844,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

it.each([
  [0.85, false],
  [1, false],
  [1.118, true],
  [3.571, true],
])('useEnlargedText at font scale %s is %s', async (fontScale, enlarged) => {
  mockFontScale = fontScale;
  const { result } = await renderHook(() => useEnlargedText());
  expect(result.current).toBe(enlarged);
});

it('the shared props and styles cannot be changed by a user of them', () => {
  expect(FIT_ONE_LINE).toStrictEqual({
    numberOfLines: 1,
    adjustsFontSizeToFit: true,
  });
  expect(Object.isFrozen(FIT_ONE_LINE)).toBe(true);
  // No flexShrink: with both, the layout engine reads the basis of a row's
  // only flexible item as 0, and the row never wraps.
  expect(WRAPPED_ROW_ITEM).toStrictEqual({
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 'auto',
    maxWidth: '100%',
  });
  expect(Object.isFrozen(WRAPPED_ROW_ITEM)).toBe(true);
});

it('a row item has no flex or flexBasis, whose measured value would be kept', () => {
  // The width of 0 is its basis; `flex: 1` or a flexBasis is only read while
  // the layout engine has no measured basis from the large-text style.
  expect(ROW_ITEM).toStrictEqual({ flexGrow: 1, width: 0 });
  expect(Object.isFrozen(ROW_ITEM)).toBe(true);
});

describe('wordFitMultiplier', () => {
  it('is the multiplier at which the longest word is as wide as the line', () => {
    // 'Connections' is 11 characters of 0.62 x 20 each: 136.4 wide.
    expect(wordFitMultiplier('Active Connections (2)', 20, 272.8)).toBeCloseTo(
      2,
      5
    );
  });

  it('counts words, not the whole text, across any whitespace', () => {
    expect(wordFitMultiplier('aaaa\nbbbbbbbb\tcc  dd', 10, 99.2)).toBeCloseTo(
      2,
      5
    );
  });

  it.each([
    ['a word that does not fit even unscaled', 'x'.repeat(80), 300],
    ['a container without width', 'word', 0],
  ])('never goes below 1: %s', (_case, text, width) => {
    expect(wordFitMultiplier(text, 20, width)).toBe(1);
  });

  it.each(['', '   '])('is finite for text without a word (%j)', (text) => {
    expect(Number.isFinite(wordFitMultiplier(text, 20, 300))).toBe(true);
  });
});
