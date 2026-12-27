/**
 * UniversalHeader under large text.
 *
 * The title shrinks to fit its line. Beside a wide network chip that line was
 * a few points long, so the title shrank to nothing and the chip ran off the
 * screen. Above the default text size the row wraps instead: the back button
 * and the title stay together on the first line and whatever doesn't fit
 * beside them moves below, right-aligned.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { render } from '@testing-library/react-native';

import { lightTheme } from '@/constants/themes';
import UniversalHeader from '../UniversalHeader';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
jest.mock('@/components/account/AccountSelector', () => ({
  __esModule: true,
  default: () => null,
  ACCOUNT_SELECTOR_WIDTH: 58,
}));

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

const styleOf = (node: { props: { style?: unknown } }) =>
  StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;

const renderHeader = async (floating: boolean) => {
  const view = await render(
    <UniversalHeader
      title="Receive ALGO"
      showBackButton
      backButtonTestID="back"
      floating={floating}
      onAccountSelectorPress={jest.fn()}
      rightAction={<Text>chip</Text>}
    />
  );
  const titleContainer = view.getByText('Receive ALGO').parent!;
  const group = titleContainer.parent!;
  const row = group.parent!;
  const rightAction = view.getByText('chip').parent!;
  const selector = view.getByTestId('header-account-selector');
  // The back button is in the title's group, never on a line of its own; the
  // selector and the right action are beside it.
  expect(view.getByTestId('back').parent).toBe(group);
  expect(row.children.slice(-3)).toEqual([group, selector, rightAction]);
  return {
    titleContainer: styleOf(titleContainer),
    group: styleOf(group),
    row: styleOf(row),
    rightAction: styleOf(rightAction),
  };
};

describe.each([
  ['plain', false],
  ['glass', true],
])('UniversalHeader, %s', (_variant, floating) => {
  it.each([1, 0.85])(
    'is one line whose title takes the room left at font scale %s',
    async (fontScale) => {
      mockFontScale = fontScale;
      const { titleContainer, group, row, rightAction } =
        await renderHeader(floating);

      expect(row).toMatchObject({
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
      });
      expect(row).not.toHaveProperty('flexWrap');
      expect(row).not.toHaveProperty('rowGap');
      expect(group).toStrictEqual({
        flexDirection: 'row',
        alignItems: 'center',
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 'auto',
        minWidth: 0,
      });
      expect(titleContainer).toStrictEqual({
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 'auto',
        minWidth: 0,
        paddingRight: lightTheme.spacing.sm,
      });
      expect(rightAction).toStrictEqual({
        flexDirection: 'row',
        alignItems: 'center',
        marginLeft: lightTheme.spacing.sm,
      });
    }
  );

  it.each([2, 3.1])(
    'wraps what does not fit, right-aligned, at font scale %s',
    async (fontScale) => {
      mockFontScale = fontScale;
      const { titleContainer, group, row, rightAction } =
        await renderHeader(floating);

      expect(row).toMatchObject({
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        rowGap: lightTheme.spacing.sm,
      });
      expect(group).toMatchObject({
        flexGrow: 1,
        flexShrink: 0,
        flexBasis: 'auto',
        maxWidth: '100%',
      });
      // The group is as wide as its title needs, so the selector can stay.
      expect(titleContainer.flexGrow).toBe(0);
      expect(titleContainer.flexShrink).toBe(1);
      expect(rightAction).toMatchObject({ flexShrink: 1, maxWidth: '100%' });
    }
  );
});
