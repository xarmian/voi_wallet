/**
 * The PIN error can make the transaction sheet taller than a short window
 * with very large text. The error and keypad must scroll together while
 * Cancel stays visible above them.
 *
 * SECURITY NOTE: This test uses no key material.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/services/auth/transactionAuthController', () => ({}));
jest.mock('@/services/transactions/unifiedSigner', () => ({}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRCode: () => null,
  AnimatedQRScanner: () => null,
}));
jest.mock('@/services/remoteSigner', () => ({ RemoteSignerService: {} }));
jest.mock('@/types/remoteSigner', () => ({
  isRemoteSignerResponse: jest.fn(() => false),
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));

import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';

function scrollAncestor(node: TestInstance) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'RCTScrollView') return n;
  }
  return null;
}

test('the PIN error and keypad scroll together below Cancel after one wrong PIN', async () => {
  const controller = {
    getState: () => ({
      state: 'authenticating',
      requiresPin: true,
      biometricAvailable: false,
      pinAttempts: 1,
      maxPinAttempts: 5,
      isLocked: false,
      isLedgerFlow: false,
      isRemoteSignerFlow: false,
    }),
    subscribe: () => () => {},
  };
  const view = await render(
    <UnifiedTransactionAuthModal
      visible
      controller={controller as never}
      request={null}
      onComplete={jest.fn()}
      onCancel={jest.fn()}
    />
  );

  const scroll = scrollAncestor(view.getByText(/Incorrect PIN/));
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
