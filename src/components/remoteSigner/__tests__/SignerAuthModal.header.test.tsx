/**
 * The signer PIN sheet keeps its title on one line at large text sizes.
 *
 * SECURITY NOTE: This test uses no key material.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => false),
  isEnrolledAsync: jest.fn(async () => false),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    isBiometricEnabled: jest.fn(async () => false),
  },
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));

import SignerAuthModal from '../SignerAuthModal';

test('the signer PIN sheet title shrinks to stay centered on one line', async () => {
  const view = await render(
    <SignerAuthModal visible onSuccess={jest.fn()} onCancel={jest.fn()} />
  );
  const title = view.getByText('Authenticate');
  expect(title.props.numberOfLines).toBe(1);
  expect(title.props.adjustsFontSizeToFit).toBe(true);
  expect(title.props.minimumFontScale).toBe(0.8);
  expect(title.props.accessibilityRole).toBe('header');

  const style = StyleSheet.flatten(title.props.style);
  expect(style.flex).toBe(1);
  expect(style.minWidth).toBe(0);
  expect(style.textAlign).toBe('center');
});
