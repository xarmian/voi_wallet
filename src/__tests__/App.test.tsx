/**
 * App root layout: the offline banner takes its own space under the navigator.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import App from '../../App';

jest.mock('@/navigation/AppNavigator', () => {
  const { View } = require('react-native');
  return { __esModule: true, default: () => <View testID="navigator" /> };
});

jest.mock('@/components/common/OfflineBanner', () => {
  const { View } = require('react-native');
  return { __esModule: true, default: () => <View testID="offline-banner" /> };
});

jest.mock('react-native-toast-message', () => {
  const { View } = require('react-native');
  return { __esModule: true, default: () => <View testID="toast" /> };
});

jest.mock('@/config/toastConfig', () => ({ createToastConfig: () => ({}) }));

jest.mock('@/utils/cryptoTest', () => ({ testCryptoPolyfills: () => true }));

jest.mock('@/contexts/ThemeContext', () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
  useTheme: () => ({
    theme: require('@/constants/themes').lightTheme,
    themeMode: 'light',
    isDark: false,
  }),
}));

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('places the offline banner after the flex wrapper around the navigator', async () => {
  const { getByTestId } = await render(<App />);
  const wrapper = getByTestId('navigator').parent!;
  const banner = getByTestId('offline-banner');
  const root = banner.parent!;

  expect(StyleSheet.flatten(wrapper.props.style)).toEqual({ flex: 1 });
  expect(wrapper.children).not.toContain(banner);
  expect(root.children.slice(-3)).toEqual([
    wrapper,
    banner,
    getByTestId('toast'),
  ]);
});
