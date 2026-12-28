jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
import React from 'react';
import { AppState } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';

const mockBiometric = jest.fn();
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: { biometricEnabled: true },
    unlock: jest.fn(),
    unlockWithBiometrics: mockBiometric,
    recheckAuthState: jest.fn(),
    consumeUnlockRefusal: jest.fn(),
  }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getPinThrottleState: jest.fn(async () => ({
      lockedUntil: Date.now() + 5 * 60 * 1000,
      attemptsRemaining: 0,
    })),
    getCredentialSource: jest.fn(async () => 'pin'),
  },
}));
jest.mock('@/services/wipe', () => ({ wipeAllLocalData: jest.fn() }));
jest.mock('@/services/wipe/notices', () => ({
  showWipeCompleteNotice: jest.fn(),
  showWipeIncompleteNotice: jest.fn(),
}));
jest.mock('@react-navigation/native', () => ({
  NavigationContext: require('react').createContext({
    isFocused: () => true,
    addListener: () => () => {},
  }),
  useNavigation: () => ({ isFocused: () => true, addListener: () => () => {} }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) }),
  useThemeColors: () => require('@/constants/themes').lightTheme.colors,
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

afterEach(() => jest.useRealTimers());

it('biometrics can unlock during a PIN lockout', async () => {
  jest.useFakeTimers();
  AppState.currentState = 'active';
  mockBiometric.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

  const view = await render(<LockScreen />);
  expect(view.getByText('Try again in 5:00')).toBeTruthy();
  expect(mockBiometric).toHaveBeenCalledTimes(1);
  for (let digit = 0; digit <= 9; digit++) {
    expect(view.getByText(String(digit))).toBeDisabled();
  }

  await fireEvent.press(view.getByText('Use Biometric'));
  expect(mockBiometric).toHaveBeenCalledTimes(2);
});
