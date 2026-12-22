/**
 * An authentication result that settles after the modal unmounted is dropped:
 * no onSuccess, no alert and no OS prompt.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AccountSecureStorage } from '@/services/secure';
import { resetCoverForTests } from '@/utils/lockCover';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    verifyPin: jest.fn(),
  },
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(),
  isEnrolledAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));

import UnifiedAuthModal from '../UnifiedAuthModal';

const verifyPin = jest.mocked(AccountSecureStorage.verifyPin);
const hasHardware = jest.mocked(LocalAuthentication.hasHardwareAsync);
const isEnrolled = jest.mocked(LocalAuthentication.isEnrolledAsync);
const authenticate = jest.mocked(LocalAuthentication.authenticateAsync);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const onSuccess = jest.fn();
const open = (biometricEnabled: boolean) =>
  render(
    <UnifiedAuthModal
      visible
      biometricEnabled={biometricEnabled}
      onSuccess={onSuccess}
      onCancel={jest.fn()}
    />
  );

async function openWithPendingPin() {
  const check = deferred<boolean>();
  verifyPin.mockReturnValueOnce(check.promise);
  const view = await open(false);
  for (const digit of ['1', '2', '3', '4', '5', '6'])
    await fireEvent.press(view.getByText(digit));
  expect(verifyPin).toHaveBeenCalledTimes(1);
  return { view, check };
}

let alert: jest.SpyInstance;
beforeEach(() => {
  resetCoverForTests();
  hasHardware.mockResolvedValue(true);
  isEnrolled.mockResolvedValue(true);
  authenticate.mockResolvedValue({ success: false, error: 'user_cancel' });
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  alert.mockRestore();
  jest.mocked(console.log).mockRestore();
  jest.mocked(console.error).mockRestore();
});

describe.each([
  ['while mounted', false],
  ['after an unmount', true],
] as const)('a result that settles %s', (_when, unmount) => {
  it('a valid PIN', async () => {
    const { view, check } = await openWithPendingPin();
    if (unmount) await view.unmount();
    await act(async () => check.resolve(true));
    expect(onSuccess).toHaveBeenCalledTimes(unmount ? 0 : 1);
    if (!unmount) expect(onSuccess).toHaveBeenCalledWith('123456');
  });

  it('a wrong PIN', async () => {
    const { view, check } = await openWithPendingPin();
    if (unmount) await view.unmount();
    await act(async () => check.resolve(false));
    expect(alert).toHaveBeenCalledTimes(unmount ? 0 : 1);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('a failed PIN check', async () => {
    const { view, check } = await openWithPendingPin();
    if (unmount) await view.unmount();
    await act(async () => check.reject(new Error('storage')));
    expect(alert).toHaveBeenCalledTimes(unmount ? 0 : 1);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('a biometric prompt', async () => {
    const prompt = deferred<LocalAuthentication.LocalAuthenticationResult>();
    authenticate.mockReturnValueOnce(prompt.promise);
    const view = await open(true);
    expect(authenticate).toHaveBeenCalledTimes(1);
    if (unmount) await view.unmount();
    await act(async () => prompt.resolve({ success: true }));
    if (!unmount) await fireEvent.press(view.getByText('Confirm'));
    expect(onSuccess).toHaveBeenCalledTimes(unmount ? 0 : 1);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([
    ['hardware', hasHardware],
    ['enrollment', isEnrolled],
  ] as const)('a biometric %s check', async (_name, step) => {
    const check = deferred<boolean>();
    step.mockReturnValueOnce(check.promise);
    const view = await open(true);
    expect(authenticate).not.toHaveBeenCalled();
    if (unmount) await view.unmount();
    await act(async () => check.resolve(true));
    expect(authenticate).toHaveBeenCalledTimes(unmount ? 0 : 1);
    expect(onSuccess).not.toHaveBeenCalled();
  });
});
