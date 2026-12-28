import React from 'react';
import { render } from '@testing-library/react-native';
import { AccountSecureStorage } from '@/services/secure';
import SignerAuthModal from '../remoteSigner/SignerAuthModal';
import UnifiedAuthModal from '../UnifiedAuthModal';

jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(),
    getPinThrottleState: jest.fn(async () => ({
      lockedUntil: null,
      attemptsRemaining: 5,
    })),
    isBiometricEnabled: jest.fn(async () => false),
    checkPin: jest.fn(async () => 'refused'),
  },
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => false),
  isEnrolledAsync: jest.fn(async () => false),
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

it.each([
  ['UnifiedAuthModal', UnifiedAuthModal],
  ['SignerAuthModal', SignerAuthModal],
] as const)(
  '%s asks for the passphrase after the PIN was changed to one',
  async (_, Prompt) => {
    const getSource = jest.mocked(AccountSecureStorage.getCredentialSource);
    const props = { onSuccess: jest.fn(), onCancel: jest.fn() };
    getSource.mockResolvedValue('pin');
    const view = await render(<Prompt {...props} visible />);
    expect(view.getAllByText(/^\d$/)).toHaveLength(10);

    await view.rerender(<Prompt {...props} visible={false} />);
    getSource.mockResolvedValue('passphrase');
    await view.rerender(<Prompt {...props} visible />);

    expect(view.getByPlaceholderText('Enter your passphrase')).toBeTruthy();
    expect(view.queryAllByText(/^\d$/)).toHaveLength(0);
  }
);
