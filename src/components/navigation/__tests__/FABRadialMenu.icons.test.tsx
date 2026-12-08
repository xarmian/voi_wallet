import React from 'react';
import { processColor, StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import { FABRadialMenu } from '../FABRadialMenu';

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
  useTotalUnreadCount: () => 0,
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

describe('FABRadialMenu icons', () => {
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
