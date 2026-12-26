import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccountSecureStorage } from '@/services/secure';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import {
  installCoveredAlerts,
  resetCoveredAlertsForTests,
} from '@/utils/coveredAlerts';
import { PinChangeOutcomeUnknownError } from '@/types/wallet';
import ChangePinScreen from '../ChangePinScreen';

const mockNavigation = { goBack: jest.fn() };
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    PASSPHRASE_MIN_LENGTH: 12,
    getCredentialSource: jest.fn(),
    verifyPin: jest.fn(),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
    getPinThrottleState: jest.fn(),
    setupPin: jest.fn(),
    changePin: jest.fn(),
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: null }) },
}));
const mockAuth = { recheckAuthState: jest.fn(), lock: jest.fn() };
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => mockAuth,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/KeyboardAwareScrollView', () =>
  require('@/__tests__/fixtures/mockKeyboardAwareScrollView')
);
jest.mock('@/components/common/PassphraseStrengthMeter', () => ({
  PassphraseStrengthMeter: () => null,
}));

const storage = jest.mocked(AccountSecureStorage);
const currentPin = '1'.repeat(6);
const newPin = '2'.repeat(6);

beforeEach(() => {
  storage.getCredentialSource.mockResolvedValue('pin');
  storage.verifyPin.mockResolvedValue(true);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => resetCoverForTests());
  jest.restoreAllMocks();
});

async function lockAndUnlock() {
  await act(async () => setCovered(true));
  await act(async () => setCovered(false));
}

const input = () => screen.getByPlaceholderText('••••••');

async function enter(value: string) {
  await fireEvent.changeText(input(), value);
  await fireEvent(input(), 'submitEditing');
}

function expectEmptyStep(title: string) {
  expect(screen.queryByText(title) !== null).toBe(true);
  expect(input().props.value === '').toBe(true);
}

it('clears a typed current PIN on lock', async () => {
  await render(<ChangePinScreen />);
  await fireEvent.changeText(input(), currentPin);
  expect(input().props.value === currentPin).toBe(true);
  await lockAndUnlock();
  expectEmptyStep('Enter Current PIN');
});

it('requires a fresh verification after locking on the new PIN step', async () => {
  await render(<ChangePinScreen />);
  await enter(currentPin);
  expectEmptyStep('Enter New PIN');
  await fireEvent.changeText(input(), newPin);
  await lockAndUnlock();

  expectEmptyStep('Enter Current PIN');
  await fireEvent(input(), 'submitEditing');
  expect(storage.verifyPin.mock.calls.length).toBe(1);
  expect(storage.changePin.mock.calls.length).toBe(0);

  await enter(currentPin);
  expect(storage.verifyPin.mock.calls.length).toBe(2);
  expectEmptyStep('Enter New PIN');
  await enter(newPin);
  expectEmptyStep('Confirm PIN');
  await enter(newPin);
  expect(storage.changePin.mock.calls.length).toBe(1);
  expect(storage.changePin.mock.calls[0][0] === currentPin).toBe(true);
});

it('restarts initial setup with both entries empty after locking on confirmation', async () => {
  storage.getCredentialSource.mockResolvedValueOnce(null);
  await render(<ChangePinScreen />);
  await enter(newPin);
  expectEmptyStep('Confirm PIN');
  await fireEvent.changeText(input(), newPin);
  await lockAndUnlock();

  expectEmptyStep('Create PIN');
  await enter(newPin);
  expectEmptyStep('Confirm PIN');
  expect(storage.setupPin.mock.calls.length).toBe(0);
});

it.each(['valid', 'invalid', 'error'])(
  'ignores a verification that finishes after a lock (%s)',
  async (outcome) => {
    const check = Promise.withResolvers<boolean>();
    storage.verifyPin.mockReturnValueOnce(check.promise);
    await render(<ChangePinScreen />);
    await enter(currentPin);
    expect(storage.verifyPin.mock.calls.length).toBe(1);
    await lockAndUnlock();
    expect(input().props.editable).toBe(false);

    await act(async () => {
      if (outcome === 'error') check.reject(new Error('Verification failed'));
      else check.resolve(outcome === 'valid');
    });
    expect(storage.getPinThrottleState.mock.calls.length).toBe(0);
    expect(jest.mocked(Alert.alert).mock.calls.length).toBe(0);
    expectEmptyStep('Enter Current PIN');
    expect(input().props.editable).toBe(true);
  }
);

it('ignores a throttle read that finishes after a lock', async () => {
  const read = Promise.withResolvers<{
    lockedUntil: number | null;
    attemptsRemaining: number;
  }>();
  storage.verifyPin.mockResolvedValueOnce(false);
  storage.getPinThrottleState.mockReturnValueOnce(read.promise);
  await render(<ChangePinScreen />);
  await enter(currentPin);
  expect(storage.getPinThrottleState.mock.calls.length).toBe(1);
  await lockAndUnlock();
  await act(async () =>
    read.resolve({ lockedUntil: null, attemptsRemaining: 1 })
  );
  expect(jest.mocked(Alert.alert).mock.calls.length).toBe(0);
  expectEmptyStep('Enter Current PIN');
});

it('finishes a change already in flight with the captured entries', async () => {
  const write = Promise.withResolvers<void>();
  storage.changePin.mockReturnValueOnce(write.promise);
  await render(<ChangePinScreen />);
  await enter(currentPin);
  await enter(newPin);
  await enter(newPin);
  expect(storage.changePin.mock.calls.length).toBe(1);
  await act(async () => setCovered(true));
  await act(async () => write.resolve());
  await act(async () => setCovered(false));

  expect(storage.changePin.mock.calls.length).toBe(1);
  const [previous, next, source] = storage.changePin.mock.calls[0];
  expect(previous === currentPin && next === newPin && source === 'pin').toBe(
    true
  );
  expect(mockAuth.recheckAuthState).toHaveBeenCalledTimes(1);
  expect(jest.mocked(Alert.alert).mock.calls[0]?.[0] === 'Updated').toBe(true);
});

it('says how to unlock while still covered when the outcome is unknown', async () => {
  const native = jest.mocked(Alert.alert);
  installCoveredAlerts();
  try {
    const write = Promise.withResolvers<void>();
    storage.changePin.mockReturnValueOnce(write.promise);
    await render(<ChangePinScreen />);
    await enter(currentPin);
    await enter(newPin);
    await enter(newPin);
    await act(async () => setCovered(true));
    await act(async () =>
      write.reject(new PinChangeOutcomeUnknownError(new Error('x')))
    );
    expect(native.mock.calls.map(([title]) => title)).toEqual([
      "Couldn't confirm the change",
    ]);
  } finally {
    resetCoveredAlertsForTests();
  }
});

it('says once that the first PIN is set, and OK works over the lock it causes', async () => {
  const native = jest.mocked(Alert.alert);
  installCoveredAlerts();
  try {
    storage.getCredentialSource.mockResolvedValueOnce(null);
    mockNavigation.goBack.mockClear();
    await render(<ChangePinScreen />);
    await enter(newPin);
    await enter(newPin);
    expect(native.mock.calls.map(([title]) => title)).toEqual(['Security Set']);
    // A wallet that had no PIN locks once it has one; the cover comes up
    // under the alert.
    await act(async () => setCovered(true));
    await act(async () => native.mock.calls[0][2]?.[0].onPress?.());
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
  } finally {
    resetCoveredAlertsForTests();
  }
});

it('ignores an unreadable check that finishes after a lock', async () => {
  const check = Promise.withResolvers<'unreadable'>();
  jest.spyOn(storage, 'checkPin').mockReturnValueOnce(check.promise);
  await render(<ChangePinScreen />);
  await enter(currentPin);
  await lockAndUnlock();
  await act(async () => check.resolve('unreadable'));
  expect(jest.mocked(Alert.alert).mock.calls.length).toBe(0);
  expectEmptyStep('Enter Current PIN');
});
