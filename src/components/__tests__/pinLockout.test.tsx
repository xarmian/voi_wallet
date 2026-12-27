import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { AccountSecureStorage } from '@/services/secure';
import SignerAuthModal from '../remoteSigner/SignerAuthModal';
import UnifiedAuthModal from '../UnifiedAuthModal';
import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';

jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    getPinThrottleState: jest.fn(),
    isBiometricEnabled: jest.fn(async () => false),
    checkPin: jest.fn(async () => 'refused'),
  },
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => false),
  isEnrolledAsync: jest.fn(async () => false),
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

const getThrottle = jest.mocked(AccountSecureStorage.getPinThrottleState);
const duration = 5 * 60_000;
const paused =
  'Too many wrong tries, so PIN entry is paused. Try again in 5 min.';
const props = { visible: true, onSuccess: jest.fn(), onCancel: jest.fn() };

function transactionSheet() {
  let state = { state: 'authenticating', pinRefused: false };
  let publish: (next: typeof state) => void;
  const controller = {
    getState: () => state,
    subscribe: (listener: typeof publish) => {
      publish = listener;
      return () => {};
    },
    authenticateWithPin: async (pin: string) => {
      const result = await AccountSecureStorage.checkPin(pin);
      state = { ...state, pinRefused: result === 'refused' };
      publish(state);
      return result === 'verified';
    },
  };
  return (
    <UnifiedTransactionAuthModal
      visible
      controller={controller as never}
      request={null}
      onComplete={jest.fn()}
      onCancel={jest.fn()}
    />
  );
}

async function enterPin(view: Awaited<ReturnType<typeof render>>) {
  for (const digit of '123456') await fireEvent.press(view.getByText(digit));
}

describe.each([
  ['UnifiedTransactionAuthModal', transactionSheet],
  ['SignerAuthModal', () => <SignerAuthModal {...props} />],
  ['UnifiedAuthModal', () => <UnifiedAuthModal {...props} />],
] as const)('%s', (name, modal) => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    getThrottle.mockResolvedValue({
      lockedUntil: Date.now() + duration,
      attemptsRemaining: 0,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('keeps PIN entry paused until the stored lockout ends', async () => {
    const view = await render(modal());
    expect(view.getByText(paused)).toBeTruthy();
    expect(view.getByText('1')).toBeDisabled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(31_000);
    });
    expect(view.getByText(paused)).toBeTruthy();
    expect(view.getByText('1')).toBeDisabled();

    getThrottle.mockResolvedValue({ lockedUntil: null, attemptsRemaining: 0 });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(duration - 31_000);
    });
    expect(getThrottle).toHaveBeenCalledTimes(2);
    expect(view.queryByText(/entry is paused/)).toBeNull();
    expect(view.getByText('1')).toBeEnabled();
    await enterPin(view);
    expect(AccountSecureStorage.checkPin).toHaveBeenCalledTimes(1);
  });

  it('shows the stored lockout after the entry that starts it', async () => {
    getThrottle.mockResolvedValueOnce({
      lockedUntil: null,
      attemptsRemaining: 1,
    });
    const view = await render(modal());
    await enterPin(view);
    expect(AccountSecureStorage.checkPin).toHaveBeenCalledTimes(1);
    expect(view.getByText(paused)).toBeTruthy();
    expect(view.queryByText(/Incorrect/)).toBeNull();
    if (name === 'UnifiedAuthModal') {
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        ['Too Many Attempts', paused, undefined],
      ]);
    }
  });
});
