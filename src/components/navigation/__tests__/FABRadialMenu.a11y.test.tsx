import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';

import { FABRadialMenu } from '../FABRadialMenu';

let mockUnreadCount = 0;

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('@/store/experimentalStore', () => ({
  useIsSwapEnabled: () => true,
  useIsMessagingEnabled: () => true,
}));

jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => null,
}));

jest.mock('@/store/messagesStore', () => ({
  useTotalUnreadCount: () => mockUnreadCount,
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

describe('FABRadialMenu accessibility', () => {
  beforeEach(() => {
    mockUnreadCount = 0;
  });

  it('identifies the closed actions menu button', async () => {
    const { getByTestId } = await render(<FABRadialMenu />);
    const button = getByTestId('fab-button');

    expect(button.props.accessibilityRole).toBe('button');
    expect(button.props.accessibilityLabel).toBe('Open actions menu');
    expect(button.props.accessibilityState.expanded).toBe(false);
  });

  it('updates the label and expanded state on each press', async () => {
    const { getByTestId } = await render(<FABRadialMenu />);

    await fireEvent.press(getByTestId('fab-button'));

    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Close actions menu'
    );
    expect(getByTestId('fab-button').props.accessibilityState.expanded).toBe(
      true
    );

    await fireEvent.press(getByTestId('fab-button'));

    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Open actions menu'
    );
    expect(getByTestId('fab-button').props.accessibilityState.expanded).toBe(
      false
    );
  });

  it('hides the rotating icon wrapper and all its glyphs', async () => {
    const { getByTestId } = await render(<FABRadialMenu />);
    const iconWrapper = getByTestId('fab-button').children[0];

    expect(iconWrapper).toHaveProp('accessibilityElementsHidden', true);
    expect(iconWrapper).toHaveProp(
      'importantForAccessibility',
      'no-hide-descendants'
    );
  });

  it('omits the accessibility value when there are no unread messages', async () => {
    const { getByTestId } = await render(<FABRadialMenu />);

    expect(
      getByTestId('fab-button').props.accessibilityValue?.text
    ).toBeUndefined();
  });

  it('announces unread messages through the button and hides the badge', async () => {
    mockUnreadCount = 3;
    const { getByTestId, getByText } = await render(<FABRadialMenu />);
    const badge = getByText('3', { includeHiddenElements: true }).parent;

    expect(badge).toHaveProp('accessibilityElementsHidden', true);
    expect(badge).toHaveProp(
      'importantForAccessibility',
      'no-hide-descendants'
    );
    expect(getByTestId('fab-button').props.accessibilityValue.text).toBe(
      '3 unread messages'
    );
  });

  it('uses the singular value for one unread message', async () => {
    mockUnreadCount = 1;
    const { getByTestId } = await render(<FABRadialMenu />);

    expect(getByTestId('fab-button').props.accessibilityValue.text).toBe(
      '1 unread message'
    );
  });
});
