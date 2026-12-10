/**
 * UniversalHeader layout under large text.
 *
 * At the largest accessibility text sizes the title can be several times its
 * default size. It must stay clear of the back button: the back button keeps
 * its box and never gives up width, and above the default text size the
 * title wraps onto a second line rather than running into the controls
 * beside it. At the default text size the title stays on one line, as before.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import UniversalHeader from '../UniversalHeader';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: () => null,
  }),
  { virtual: true }
);

jest.mock('@/components/account/AccountSelector', () => () => null);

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

afterEach(() => {
  mockFontScale = 1;
});

const renderHeader = () =>
  render(
    <UniversalHeader
      title="Stake"
      subtitle="Validator #1"
      showBackButton
      onBackPress={() => {}}
      showAccountSelector={false}
      backButtonTestID="back"
    />
  );

describe('UniversalHeader layout', () => {
  it('never lets the back button shrink', async () => {
    const { getByTestId } = await renderHeader();

    const back = StyleSheet.flatten(getByTestId('back').props.style);
    expect(back.flexShrink).toBe(0);
  });

  it('keeps the back button a 36pt square', async () => {
    const { getByTestId } = await renderHeader();

    const inner = getByTestId('back').children[0];
    if (typeof inner === 'string') {
      throw new Error('expected the back button to wrap a view');
    }
    const box = StyleSheet.flatten(inner.props.style);
    expect(box.width).toBe(36);
    expect(box.height).toBe(36);
  });

  it('keeps the title on one line at the default text size, as before', async () => {
    const { getByText } = await renderHeader();

    const title = getByText('Stake');
    expect(title.props.numberOfLines).toBe(1);
    expect(title.props.adjustsFontSizeToFit).toBe(true);
  });

  it('lets the title wrap onto a second line above the default text size', async () => {
    mockFontScale = 3.1;
    const { getByText } = await renderHeader();

    const title = getByText('Stake');
    expect(title.props.numberOfLines).toBe(2);
    expect(title.props.adjustsFontSizeToFit).toBe(true);
  });

  it('gives the title the space left by the controls, down to zero', async () => {
    const { getByText } = await renderHeader();

    const container = StyleSheet.flatten(
      getByText('Stake').parent?.props.style
    );
    expect(container.flexShrink).toBe(1);
    expect(container.minWidth).toBe(0);
  });
});
