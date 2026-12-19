/**
 * The signer PIN sheet gives the title its own line when text is enlarged.
 *
 * SECURITY NOTE: This test uses no key material.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 375,
    height: 667,
    scale: 2,
    fontScale: mockFontScale,
  }),
}));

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

function renderSheet(fontScale = 1) {
  mockFontScale = fontScale;
  return render(
    <SignerAuthModal visible onSuccess={jest.fn()} onCancel={jest.fn()} />
  );
}

test('the signer PIN sheet title shrinks to stay centered on one line', async () => {
  const view = await renderSheet();
  const title = view.getByText('Authenticate');
  expect(title.props.numberOfLines).toBe(1);
  expect(title.props.adjustsFontSizeToFit).toBe(true);
  expect(title.props.minimumFontScale).toBe(0.8);
  expect(title.props.accessibilityRole).toBe('header');

  const style = StyleSheet.flatten(title.props.style);
  expect(style.flexGrow).toBe(1);
  expect(style.width).toBe(0);
  expect(style.minWidth).toBe(0);
  expect(style.textAlign).toBe('center');
  const header = title.parent!;
  expect(StyleSheet.flatten(header.props.style).flexWrap).toBeUndefined();
  expect(header.children).toHaveLength(3);
});

test('the enlarged signer PIN sheet title fills a line below Cancel', async () => {
  const view = await renderSheet(3);
  const title = view.getByText('Authenticate');
  expect(title.props.numberOfLines).toBeUndefined();
  expect(title.props.adjustsFontSizeToFit).toBeUndefined();
  expect(title.props.minimumFontScale).toBeUndefined();
  expect(title.props.accessibilityRole).toBe('header');
  expect(StyleSheet.flatten(title.props.style)).toMatchObject({
    flexGrow: 0,
    width: '100%',
    textAlign: 'center',
    marginHorizontal: 0,
  });

  const header = title.parent!;
  const row = StyleSheet.flatten(header.props.style);
  expect(row.flexWrap).toBe('wrap');
  expect(row.rowGap).toBeGreaterThan(0);
  expect(header.children).toEqual([view.getByText('Cancel').parent, title]);
});

test('WholeWordText reduces the enlarged signer PIN message when a word splits', async () => {
  const view = await renderSheet(3);
  const message = view.getByText('Sign 1 transaction');
  await fireEvent(message, 'textLayout', {
    nativeEvent: { lines: [{ text: 'Sign 1 transac' }, { text: 'tion' }] },
  });
  expect(message.props.maxFontSizeMultiplier).toBeLessThan(3);
});
