import React from 'react';
import { processColor, StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import { lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';
import { FABRadialMenu } from '../FABRadialMenu';

let mockTheme = lightTheme;
let mockUnreadCount = 0;

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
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

jest.mock('@/store/groupsStore', () => ({
  useGroupInvites: () => [],
  useGroupUnreadCount: () => 0,
}));

jest.mock('@/store/messagesStore', () => ({
  useTotalUnreadCount: () => mockUnreadCount,
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

beforeEach(() => {
  mockTheme = lightTheme;
  mockUnreadCount = 0;
});

describe('FABRadialMenu icons', () => {
  it("draws the button's icons in the theme's button label colour", async () => {
    mockTheme = {
      ...lightTheme,
      colors: { ...lightTheme.colors, buttonText: '#0A0A0F' },
    };
    const { getByTestId } = await render(<FABRadialMenu />);
    const icons = getByTestId('fab-button').queryAll(
      (node) => node.type === 'Ionicons'
    );

    // The visible compass, the close icon and the invisible sizing compass.
    expect(icons.map((icon) => [icon.props.name, icon.props.color])).toEqual([
      ['compass', '#0A0A0F'],
      ['close', '#0A0A0F'],
      ['compass', '#0A0A0F'],
    ]);
  });

  it('never gives an icon a fully transparent colour', async () => {
    const { container } = await render(<FABRadialMenu />);
    const icons = container.queryAll((node) => node.type === 'Ionicons');

    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      const colour = icon.props.color.toLowerCase();
      expect(colour).not.toBe('transparent');
      // React Native normalizes rgba and hex colours to ARGB integers.
      const processed = processColor(colour);
      expect(typeof processed).toBe('number');
      expect((processed as number) >>> 24).toBeGreaterThan(0);
    }
  });

  it('hides the sizing compass with opacity and from accessibility', async () => {
    const { getByTestId } = await render(<FABRadialMenu />);
    const placeholder = getByTestId('fab-compass-placeholder', {
      includeHiddenElements: true,
    });

    expect(placeholder.props.name).toBe('compass');
    expect(placeholder.props.size).toBe(24);
    expect(StyleSheet.flatten(placeholder.props.style).opacity).toBe(0);
    expect(placeholder.props.accessibilityElementsHidden).toBe(true);
    expect(placeholder.props.importantForAccessibility).toBe(
      'no-hide-descendants'
    );
  });
});

it('draws the unread count in the ink for the error fill', async () => {
  mockTheme = FILL_INK_THEME;
  mockUnreadCount = 3;
  const { getByText } = await render(<FABRadialMenu />);
  const count = getByText('3', { includeHiddenElements: true });

  expect(StyleSheet.flatten(count.parent!.props.style).backgroundColor).toBe(
    FILL_INK_THEME.colors.error
  );
  expect(StyleSheet.flatten(count.props.style).color).toBe(
    FILL_INK_THEME.colors.onError
  );
});

it('centers the FAB across the full window above the tab spacer', async () => {
  const { getByTestId } = await render(<FABRadialMenu />);
  const wrapper = getByTestId('fab-button').parent!;
  expect(wrapper.parent).toHaveStyle({
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  });
});
