import React from 'react';
import { AppState, StyleSheet } from 'react-native';
import { render, fireEvent, within } from '@testing-library/react-native';
import { PinKeypad } from '../common/PinKeypad';
import LockScreen from '@/screens/auth/LockScreen';
import UnifiedAuthModal from '../UnifiedAuthModal';
import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';
import SignerAuthModal from '../remoteSigner/SignerAuthModal';
import { AccountSecureStorage } from '@/services/secure';
import { authenticateAsync } from 'expo-local-authentication';

const mockUnlock = jest.fn(async () => true);
const mockBiometric = jest.fn(async () => false);
let mockHeight = 840;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 360, height: mockHeight, scale: 3, fontScale: 1 }),
}));
jest.mock('@/services/wipe', () => ({ wipeAllLocalData: jest.fn() }));
jest.mock('@/services/wipe/notices', () => ({}));
jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-navigation/native', () => ({
  NavigationContext: require('react').createContext({
    isFocused: () => true,
    addListener: () => () => {},
  }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: { biometricEnabled: true },
    unlock: mockUnlock,
    unlockWithBiometrics: mockBiometric,
    recheckAuthState: jest.fn(),
  }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    getPinThrottleState: jest.fn(async () => ({
      lockedUntil: null,
      attemptsRemaining: 5,
    })),
    isBiometricEnabled: jest.fn(async () => true),
    verifyPin: jest.fn(async () => false),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
  },
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(async () => ({
    success: false,
    error: 'user_cancel',
  })),
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('@/services/auth/transactionAuthController', () => ({}));
jest.mock('@/services/transactions/unifiedSigner', () => ({}));
jest.mock('@/components/remoteSigner', () => ({}));
jest.mock('@/services/remoteSigner', () => ({}));
jest.mock('@/types/remoteSigner', () => ({}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-blur', () => {
  const { View } = require('react-native');
  return { BlurView: () => <View testID="native-blur" /> };
});

const controller = {
  getState: () => ({
    state: 'authenticating',
    requiresPin: true,
    biometricAvailable: true,
    isLocked: false,
    pinAttempts: 0,
    maxPinAttempts: 5,
  }),
  subscribe: () => () => {},
  initializeSigningFlow: jest.fn(),
  resetAfterDismiss: jest.fn(),
  authenticateWithPin: jest.fn(async () => false),
  authenticateWithBiometrics: jest.fn(),
};
const props = { visible: true, onSuccess: jest.fn(), onCancel: jest.fn() };
const initialState = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
});
afterEach(() => {
  AppState.currentState = initialState;
  mockHeight = 840;
});

it.each([
  [600, 55],
  [640, 55],
  [720, 64],
  [740, 67],
  [840, 79],
  [915, 79],
])('sizes the keypad for a %i dp window height', async (height, side) => {
  mockHeight = height;
  const view = await render(<PinKeypad />);
  expect(view.getByTestId('pin-keypad')).toHaveStyle({
    maxWidth: 3 * side + 40,
  });
});

it.each([
  ['lock', <LockScreen key="LockScreen" />, mockUnlock, mockBiometric],
  [
    'authentication',
    <UnifiedAuthModal key="UnifiedAuthModal" {...props} />,
    AccountSecureStorage.verifyPin,
    authenticateAsync,
  ],
  [
    'transaction',
    <UnifiedTransactionAuthModal
      key="UnifiedTransactionAuthModal"
      {...props}
      controller={controller as never}
      request={{} as never}
      onComplete={jest.fn()}
    />,
    controller.authenticateWithPin,
    controller.authenticateWithBiometrics,
  ],
  [
    'signer',
    <SignerAuthModal key="SignerAuthModal" {...props} message="Sign" />,
    AccountSecureStorage.verifyPin,
    authenticateAsync,
  ],
] as const)(
  'keeps the %s keypad actions and uses one panel without native blur',
  async (kind, element, verify, biometric) => {
    const view = await render(element);
    const bio =
      kind === 'lock' || kind === 'authentication'
        ? view.getByText('Use Biometric')
        : view.getByLabelText('Use biometrics');
    jest.mocked(biometric).mockClear();
    await fireEvent.press(bio);
    expect(biometric).toHaveBeenCalledTimes(1);
    for (const sequence of ['123456', '789012']) {
      await fireEvent.press(view.getByText('9'));
      await fireEvent.press(view.getByLabelText('Delete last digit'));
      for (const digit of sequence)
        await fireEvent.press(view.getByText(digit));
      expect(jest.mocked(verify).mock.calls.at(-1)?.[0]).toBe(sequence);
    }
    const pad = within(view.getByTestId('pin-keypad'));
    for (const digit of '0123456789') {
      const label = pad.getByText(digit);
      expect(label).toHaveStyle({ fontSize: 31, lineHeight: 36 });
      const key = StyleSheet.flatten(label.parent!.props.style);
      expect(key.aspectRatio ?? key.width / key.height).toBe(1);
      expect(key.minWidth ?? key.width).toBeGreaterThanOrEqual(44);
    }
    expect(
      pad.queryByTestId('native-blur', { includeHiddenElements: true })
    ).toBeNull();
  }
);
