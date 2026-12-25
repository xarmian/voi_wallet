import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

import { FABRadialMenu } from '../FABRadialMenu';

let mockUnreadCount = 0;
let mockGroups = 0;
jest.mock('@/store/groupsStore', () => ({
  useGroupInvites: () => [],
  useGroupUnreadCount: () => mockGroups,
}));

const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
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

// The FAB's items follow the active network: Voi, which has all but Staking.
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
}));

jest.mock('@/store/messagesStore', () => ({
  useTotalUnreadCount: () => mockUnreadCount,
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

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

describe('FABRadialMenu accessibility', () => {
  beforeEach(() => {
    mockUnreadCount = 0;
    mockGroups = 0;
  });

  it.each([
    [3, 2, 5],
    [0, 2, 2],
    [0, 0, 0],
  ])(
    'combines %i direct and %i group notifications on the badge and label',
    async (direct, groups, total) => {
      mockUnreadCount = direct;
      mockGroups = groups;
      const { getByTestId, queryByText } = await render(<FABRadialMenu />);
      const badge = queryByText(/^\d+$/, { includeHiddenElements: true });
      if (total) expect(badge).toHaveTextContent(String(total));
      else expect(badge).toBeNull();
      expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
        total
          ? `Open actions menu, ${total} unread messages`
          : 'Open actions menu'
      );
    }
  );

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

describe('FABRadialMenu items', () => {
  const LABELS = [
    'Discover',
    'Swap Tokens',
    'Send Tokens',
    'Receive Tokens',
    'Claim Tokens',
    'Messages',
  ];

  beforeEach(() => {
    mockNavigate.mockClear();
  });

  afterEach(() => {
    mockFontScale = 1;
  });

  // The closed menu's cards lie invisible behind the button. At a large text
  // size they are wide enough to reach the tabs on either side of it.
  it.each(LABELS)(
    'leaves taps to the tab bar while closed: %s',
    async (label) => {
      mockFontScale = 2;
      const { getByLabelText } = await render(<FABRadialMenu />);

      await fireEvent.press(getByLabelText(label));

      expect(mockNavigate).not.toHaveBeenCalled();
    }
  );

  it.each(LABELS)(
    'opens its screen from the open menu, then takes no more taps: %s',
    async (label) => {
      const { getByTestId, getByLabelText } = await render(<FABRadialMenu />);

      await fireEvent.press(getByTestId('fab-button'));
      await fireEvent.press(getByLabelText(label));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));

      await fireEvent.press(getByLabelText(label));
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    }
  );

  // A card opens its screen only when the closing animation ends. So these open
  // the menu all the way, and let it close before they look.
  describe('while the menu closes', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const letItSettle = () =>
      act(async () => {
        jest.advanceTimersByTime(3000);
      });

    // Its animated pointerEvents stay at the closed value here, which would
    // block a press, so the tap is sent as a click.
    const tapBackdrop = (
      getByTestId: Awaited<ReturnType<typeof render>>['getByTestId']
    ) => {
      const backdrop = getByTestId('fab-backdrop', {
        includeHiddenElements: true,
      });
      return fireEvent(backdrop.children[0] as typeof backdrop, 'click', {
        stopPropagation: jest.fn(),
      });
    };

    it('leaves taps to the tab bar once the button closes it', async () => {
      const { getByTestId, getByLabelText } = await render(<FABRadialMenu />);

      await fireEvent.press(getByTestId('fab-button'));
      await letItSettle();
      await fireEvent.press(getByTestId('fab-button'));
      await fireEvent.press(getByLabelText('Receive Tokens'));
      await letItSettle();

      expect(mockNavigate).not.toHaveBeenCalled();
    });

    // The second tap of a double tap goes through the card to the backdrop.
    it('still opens the card when the next tap lands on the backdrop', async () => {
      const { getByTestId, getByLabelText } = await render(<FABRadialMenu />);

      await fireEvent.press(getByTestId('fab-button'));
      await letItSettle();
      await fireEvent.press(getByLabelText('Send Tokens'));
      await tapBackdrop(getByTestId);
      await letItSettle();

      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith(
        'Main',
        expect.objectContaining({
          params: expect.objectContaining({ screen: 'Send' }),
        })
      );
    });

    it('closes from the backdrop without opening a screen', async () => {
      const { getByTestId } = await render(<FABRadialMenu />);

      await fireEvent.press(getByTestId('fab-button'));
      await letItSettle();
      await tapBackdrop(getByTestId);
      await letItSettle();

      expect(getByTestId('fab-button').props.accessibilityLabel).toBe(
        'Open actions menu'
      );
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('opens the card that was tapped first', async () => {
      const { getByTestId, getByLabelText } = await render(<FABRadialMenu />);

      await fireEvent.press(getByTestId('fab-button'));
      await letItSettle();
      await fireEvent.press(getByLabelText('Send Tokens'));
      await fireEvent.press(getByLabelText('Receive Tokens'));
      await letItSettle();

      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith(
        'Main',
        expect.objectContaining({
          params: expect.objectContaining({ screen: 'Send' }),
        })
      );
    });
  });

  it.each([
    [1, 160, undefined, undefined],
    [2, 320, 1, true],
    [3.1, 358, 1, true],
  ])(
    'at font scale %s the card is %s wide and its label fits it',
    async (fontScale, width, flexShrink, adjustsFontSizeToFit) => {
      mockFontScale = fontScale;
      const { getByLabelText, getByText } = await render(<FABRadialMenu />);
      const label = getByText('Receive Tokens');

      expect(
        StyleSheet.flatten(getByLabelText('Receive Tokens').props.style).width
      ).toBe(width);
      expect(label.props.numberOfLines).toBe(1);
      expect(label.props.adjustsFontSizeToFit).toBe(adjustsFontSizeToFit);
      expect(StyleSheet.flatten(label.props.style).flexShrink).toBe(flexShrink);
    }
  );
});
