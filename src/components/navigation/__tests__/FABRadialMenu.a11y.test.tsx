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
  useIsStakingEnabled: () => true,
}));

jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => null,
}));

// The FAB's items follow the active network: Voi, which has them all.
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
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
  });

  it('switches the label on each press', async () => {
    const { getByTestId } = await render(<FABRadialMenu />);

    await fireEvent.press(getByTestId('fab-button'));
    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Close actions menu'
    );

    await fireEvent.press(getByTestId('fab-button'));
    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Open actions menu'
    );
  });

  it('switches the label back when a menu item closes the menu', async () => {
    const { getByTestId, getByLabelText } = await render(<FABRadialMenu />);

    await fireEvent.press(getByTestId('fab-button'));
    await fireEvent.press(getByLabelText('Send Tokens'));

    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Open actions menu'
    );
  });

  it('hides the glyphs and the backdrop from screen readers', async () => {
    const { getByTestId, queryByTestId } = await render(<FABRadialMenu />);
    const iconWrapper = getByTestId('fab-button').children[0];

    expect(iconWrapper).toHaveProp('accessibilityElementsHidden', true);
    expect(iconWrapper).toHaveProp(
      'importantForAccessibility',
      'no-hide-descendants'
    );
    expect(queryByTestId('fab-backdrop')).toBeNull();
    expect(
      getByTestId('fab-backdrop', { includeHiddenElements: true })
    ).toHaveProp('importantForAccessibility', 'no-hide-descendants');
  });

  it('announces unread messages in the label and hides the badge', async () => {
    mockUnreadCount = 3;
    const { getByTestId, queryByText } = await render(<FABRadialMenu />);

    expect(queryByText('3')).toBeNull();
    expect(queryByText('3', { includeHiddenElements: true })).not.toBeNull();
    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Open actions menu, 3 unread messages'
    );

    await fireEvent.press(getByTestId('fab-button'));
    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Close actions menu, 3 unread messages'
    );
  });

  it('uses the singular for one unread message', async () => {
    mockUnreadCount = 1;
    const { getByTestId } = await render(<FABRadialMenu />);

    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Open actions menu, 1 unread message'
    );
  });

  it('keeps the count out of accessibilityValue and drops it at zero', async () => {
    mockUnreadCount = 2;
    const { getByTestId, rerender } = await render(<FABRadialMenu />);

    expect(
      getByTestId('fab-button').props.accessibilityValue?.text
    ).toBeUndefined();

    mockUnreadCount = 0;
    await rerender(<FABRadialMenu />);

    expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
      'Open actions menu'
    );
  });
});
