/**
 * App root: the offline banner takes its own space under the navigator, and
 * every mount arms the splash watchdog.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import App from '../../App';
import { armSplashWatchdog } from '@/utils/splashController';

jest.mock('@/utils/splashController', () => ({
  armSplashWatchdog: jest.fn(),
  hideSplashScreen: jest.fn(),
}));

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

it('arms the splash watchdog for each app root', async () => {
  // iOS can mount a second root in the same runtime, under a new splash.
  const first = await render(<App />);
  expect(armSplashWatchdog).toHaveBeenCalledTimes(1);
  await first.rerender(<App />);
  expect(armSplashWatchdog).toHaveBeenCalledTimes(1);

  await render(<App />);
  expect(armSplashWatchdog).toHaveBeenCalledTimes(2);
});
