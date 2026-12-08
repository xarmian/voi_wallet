jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
/**
 * Font scaling: the PIN keypad keys are fixed-size circles that don't grow
 * with the system text size, so an unbounded digit is clipped by its key at
 * the largest accessibility sizes. Each digit caps its font scale at the shared
 * keypad ceiling; every other text (the title included) keeps scaling freely.
 *
 * SECURITY NOTE: no key material; storage is a mocked sink.
 */
import React from 'react';
import { act, render } from '@testing-library/react-native';
import { KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER } from '@/constants/accessibility';

jest.mock('@/services/wipe', () => ({ wipeAllLocalData: jest.fn() }));
jest.mock('@/services/wipe/notices', () => ({
  showWipeCompleteNotice: jest.fn(),
  showWipeIncompleteNotice: jest.fn(),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: { biometricEnabled: false },
    unlock: jest.fn(),
    unlockWithBiometrics: jest.fn(),
    recheckAuthState: jest.fn(async () => {}),
  }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    // No lockout: the PIN keypad is the screen's input.
    getPinThrottleState: jest.fn(async () => ({
      lockedUntil: null,
      attemptsRemaining: 5,
    })),
    getCredentialSource: jest.fn(async () => 'pin'),
    verifyPin: jest.fn(async () => false),
  },
}));
jest.mock('@react-navigation/native', () => ({
  NavigationContext: require('react').createContext({
    isFocused: () => true,
    addListener: () => () => {},
  }),
  useNavigation: () => ({ isFocused: () => true, addListener: () => () => {} }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));

import LockScreen from '../LockScreen';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

afterEach(() => jest.useRealTimers());

test('every PIN keypad digit caps its font scale; the title does not', async () => {
  jest.useFakeTimers();
  const view = await render(<LockScreen />);
  await act(async () => {});

  for (const digit of DIGITS) {
    const texts = view.getAllByText(digit);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(text.props.maxFontSizeMultiplier).toBe(
        KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER
      );
    }
  }

  expect(
    view.getByText('Wallet Locked').props.maxFontSizeMultiplier
  ).toBeUndefined();
});
