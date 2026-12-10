/**
 * The styles a row of side-by-side buttons shares. At the default text size
 * and below the buttons are equal columns; above it each keeps its label's
 * width and moves to a new line when it doesn't fit.
 */

import { StyleSheet } from 'react-native';
import { renderHook } from '@testing-library/react-native';

import { useButtonRowStyles } from '../useButtonRowStyles';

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

it.each([0.85, 1])(
  'keeps equal columns on one line at font scale %s',
  async (fontScale) => {
    mockFontScale = fontScale;
    const { result } = await renderHook(() => useButtonRowStyles());

    expect(result.current.row).toBeUndefined();
    expect(StyleSheet.flatten(result.current.button)).toEqual({
      flexGrow: 1,
      width: 0,
    });
  }
);

// 1.118 is the first iOS text size above the default, 3.571 the largest.
it.each([1.118, 1.786, 3.571])(
  'wraps and sizes each button from its label at font scale %s',
  async (fontScale) => {
    mockFontScale = fontScale;
    const { result } = await renderHook(() => useButtonRowStyles());

    expect(result.current.row).toEqual({ flexWrap: 'wrap' });
    // No `flex` key: flex: 1 makes the basis 0 even beside flexBasis 'auto',
    // so the row would never be too full to wrap.
    expect(StyleSheet.flatten(result.current.button)).toStrictEqual({
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 'auto',
    });
  }
);
