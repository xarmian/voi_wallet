/**
 * UniversalHeader picks the account selector's form from the width its slot
 * gets: full (name and address) with room, icon only when the title needs
 * the space. The title shrinks a little rather than truncate.
 */
import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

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

jest.mock(
  '@/components/account/AccountSelector',
  () =>
    function MockAccountSelector({ iconOnly }: { iconOnly?: boolean }) {
      const { Text } = require('react-native');
      return <Text>{iconOnly ? 'selector:icon' : 'selector:full'}</Text>;
    }
);

const layout = (width: number) => ({
  nativeEvent: { layout: { x: 0, y: 0, width, height: 40 } },
});

// A 411 dp phone at the default font size (RN's jest mock says fontScale 2).
const setFontScale = (fontScale: number) =>
  Dimensions.set({
    window: { width: 411, height: 914, scale: 2.625, fontScale },
    screen: { width: 411, height: 914, scale: 2.625, fontScale },
  });

beforeEach(() => setFontScale(1));

const renderHeader = (title = 'Settings') =>
  render(
    <UniversalHeader title={title} showBackButton onBackPress={() => {}} />
  );

describe('UniversalHeader account selector form', () => {
  it('shows the full selector until its slot is measured', async () => {
    const view = await renderHeader();
    expect(view.getByText('selector:full')).toBeTruthy();
  });

  it('keeps the full selector when its slot holds name and address', async () => {
    const view = await renderHeader();
    await act(async () => {
      fireEvent(
        view.getByTestId('header-account-selector'),
        'layout',
        layout(200)
      );
    });
    expect(view.getByText('selector:full')).toBeTruthy();
  });

  it('switches to the icon form when the title leaves too little room', async () => {
    const view = await renderHeader('Confirm Transaction');
    await act(async () => {
      fireEvent(
        view.getByTestId('header-account-selector'),
        'layout',
        layout(89)
      );
    });
    expect(view.getByText('selector:icon')).toBeTruthy();
    expect(view.queryByText('selector:full')).toBeNull();
  });

  it('goes back to the full form when the slot widens', async () => {
    const view = await renderHeader();
    const slot = view.getByTestId('header-account-selector');
    await act(async () => {
      fireEvent(slot, 'layout', layout(72));
    });
    expect(view.getByText('selector:icon')).toBeTruthy();
    await act(async () => {
      fireEvent(slot, 'layout', layout(180));
    });
    expect(view.getByText('selector:full')).toBeTruthy();
  });

  it('needs a wider slot for the full form at a larger font size', async () => {
    setFontScale(2);
    const view = await renderHeader();
    await act(async () => {
      fireEvent(
        view.getByTestId('header-account-selector'),
        'layout',
        layout(200)
      );
    });
    expect(view.getByText('selector:icon')).toBeTruthy();
  });

  it('sizes the slot from the row, not from the form it shows', async () => {
    const view = await renderHeader();
    const style = StyleSheet.flatten(
      view.getByTestId('header-account-selector').props.style
    );
    // Basis 0 and fixed bounds: the slot's width never depends on its
    // content, so switching forms can't change the measurement.
    expect(style.flexBasis).toBe(0);
    expect(style.minWidth).toBe(58);
    expect(style.maxWidth).toBe(200);
  });

  it('shrinks a long title a little instead of truncating it', async () => {
    const view = await renderHeader('Confirm Transaction');
    const title = view.getByText('Confirm Transaction');
    expect(title.props.numberOfLines).toBe(1);
    expect(title.props.adjustsFontSizeToFit).toBe(true);
    expect(title.props.minimumFontScale).toBe(0.8);
  });
});
