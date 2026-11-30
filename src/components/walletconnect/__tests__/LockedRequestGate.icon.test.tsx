import React from 'react';
import { act, render } from '@testing-library/react-native';
import type { ImageProps } from 'expo-image';
import LockedRequestGate from '../LockedRequestGate';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';

jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return {
    Image: (props: ImageProps) => <View testID="expo-image" {...props} />,
  };
});
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () =>
    new Proxy({}, { get: () => ({}) }) as Record<string, object>,
}));
jest.mock('@/hooks/useSecureScreen', () => ({
  useSecureScreen: jest.fn(),
  useAppSwitcherProtection: jest.fn(),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(),
  },
}));

beforeEach(() => {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValue('pin');
});
afterEach(async () => {
  await act(async () => {});
});

const renderGate = (icon?: string) =>
  render(
    <LockedRequestGate
      requestKey="gate-key"
      dapp={{ name: 'Example', url: 'https://example.org', icon }}
      network="fixture network"
      biometricEnabled
      onReject={jest.fn()}
    />
  );

it('renders an HTTPS dApp icon with expo-image', async () => {
  const view = await renderGate('https://example.org/icon.png');

  expect(view.getAllByTestId('expo-image')).toHaveLength(1);
  expect(view.getByTestId('expo-image').props.source).toEqual({
    uri: 'https://example.org/icon.png',
  });
  expect(view.getByTestId('expo-image').props.contentFit).toBe('cover');
  expect(
    view.getByTestId('expo-image').props.accessibilityIgnoresInvertColors
  ).toBe(true);
  expect(view.container.queryAll((node) => node.type === 'Image')).toHaveLength(
    0
  );
});

it.each(['http://example.org/icon.png', undefined])(
  'renders no image for icon %s',
  async (icon) => {
    const view = await renderGate(icon);

    expect(view.queryAllByTestId('expo-image')).toHaveLength(0);
    expect(
      view.container.queryAll((node) => node.type === 'Image')
    ).toHaveLength(0);
  }
);
