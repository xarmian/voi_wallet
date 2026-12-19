/**
 * Very large text can push the signer sheet's header off a short window.
 * The PIN and passphrase controls must scroll below Cancel and keep taps
 * on Unlock while the keyboard is open.
 *
 * SECURITY NOTE: These tests use no key material.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';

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

import { AccountSecureStorage } from '@/services/secure';
import SignerAuthModal from '../SignerAuthModal';

function scrollAncestor(node: TestInstance) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'RCTScrollView') return n;
  }
  return null;
}

function renderSheet() {
  return render(
    <SignerAuthModal visible onSuccess={jest.fn()} onCancel={jest.fn()} />
  );
}

test('the signing message and PIN keypad scroll together below Cancel', async () => {
  const view = await renderSheet();
  const scroll = scrollAncestor(view.getByText('Sign 1 transaction'));
  expect(scroll).not.toBeNull();
  expect(scrollAncestor(view.getByText('1'))).toBe(scroll);
  expect(scrollAncestor(view.getByText('Cancel'))).toBeNull();
  expect(scroll!.props.keyboardShouldPersistTaps).toBe('handled');
  expect(scroll!.props.bounces).toBe(false);
  expect(scroll!.props.alwaysBounceVertical).toBe(false);

  const style = StyleSheet.flatten(scroll!.props.style);
  expect(style.flexShrink).toBe(1);
  expect(style.flexGrow).not.toBe(1);
  const sheet = StyleSheet.flatten(scroll!.parent!.props.style);
  expect(sheet.maxHeight).toBe('90%');
});

test('the passphrase input and Unlock share a ScrollView that keeps taps', async () => {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValueOnce('passphrase');
  const view = await renderSheet();
  const input = await view.findByPlaceholderText('Enter your passphrase');
  const scroll = scrollAncestor(input);
  expect(scroll).not.toBeNull();
  expect(scrollAncestor(view.getByText('Unlock'))).toBe(scroll);
  expect(scroll!.props.keyboardShouldPersistTaps).toBe('handled');
});
