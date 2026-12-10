import { useWindowDimensions, ViewStyle } from 'react-native';

const COLUMN: ViewStyle = { flex: 1 };
const WRAPPED_ROW: ViewStyle = { flexWrap: 'wrap' };
// Replaces COLUMN rather than adding to it: beside `flex: 1` the layout
// engine reads flexBasis 'auto' as 0, and the row would never wrap.
const LABEL_WIDTH: ViewStyle = {
  flexGrow: 1,
  flexShrink: 1,
  flexBasis: 'auto',
};

/**
 * Styles for a row of GlassButtons side by side: add `row` to the row's own
 * style and give each button `button`.
 *
 * At the default text size and below, the buttons are equal columns. Above it
 * the row wraps and each button is as wide as its label needs, filling its
 * line: a GlassButton fits its label to the button's width, so in a narrow
 * column larger text drew the label smaller than at the default size.
 */
export function useButtonRowStyles(): { row?: ViewStyle; button: ViewStyle } {
  return useWindowDimensions().fontScale > 1
    ? { row: WRAPPED_ROW, button: LABEL_WIDTH }
    : { button: COLUMN };
}
