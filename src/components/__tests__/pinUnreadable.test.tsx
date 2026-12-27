/**
 * A PIN check that could not read the stored PIN is not a wrong PIN: each
 * prompt says so, asks again, and leaves its attempt counter alone.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { AccountSecureStorage } from '@/services/secure';
import { hapticNotify } from '@/utils/haptics';

jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(),
    getPinThrottleState: jest.fn(),
    isBiometricEnabled: jest.fn(async () => false),
    verifyPin: jest.fn(async () => false),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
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

import SignerAuthModal from '../remoteSigner/SignerAuthModal';
import UnifiedAuthModal from '../UnifiedAuthModal';
import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';

const PIN_TEXT = "Couldn't read the stored PIN. Try again in a moment.";
const PASSPHRASE_TEXT =
  "Couldn't read the stored passphrase. Try again in a moment.";
const PASSPHRASE = 'a throwaway test phrase';
type View = Awaited<ReturnType<typeof render>>;

const onSuccess = jest.fn();
let alert: jest.SpyInstance;
let checkPin: jest.SpyInstance;
beforeEach(() => {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValue('pin');
  jest.mocked(AccountSecureStorage.getPinThrottleState).mockResolvedValue({
    lockedUntil: null,
    attemptsRemaining: 5,
  });
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  checkPin = jest.spyOn(AccountSecureStorage, 'checkPin');
});
afterEach(() => jest.restoreAllMocks());

async function enterPin(view: View) {
  for (const digit of '123456') await fireEvent.press(view.getByText(digit));
}

describe('UnifiedAuthModal', () => {
  const modal = (visible = true) => (
    <UnifiedAuthModal
      visible={visible}
      onSuccess={onSuccess}
      onCancel={jest.fn()}
    />
  );

  it('says so each time and never locks; a wrong PIN then counts from the first', async () => {
    checkPin.mockResolvedValue('unreadable');
    const view = await render(modal());
    for (let i = 0; i < 5; i++) await enterPin(view);
    expect(alert.mock.calls).toEqual(
      Array(5).fill(["Couldn't Check Your PIN", PIN_TEXT])
    );
    expect(hapticNotify).toHaveBeenCalledTimes(5);
    expect(hapticNotify).toHaveBeenCalledWith('error');

    jest.mocked(AccountSecureStorage.getPinThrottleState).mockResolvedValue({
      lockedUntil: null,
      attemptsRemaining: 4,
    });
    checkPin.mockResolvedValue('refused');
    await enterPin(view);
    expect(alert).toHaveBeenLastCalledWith(
      'Incorrect PIN',
      '4 attempts remaining',
      undefined
    );
    checkPin.mockResolvedValue('verified');
    await enterPin(view);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('names a passphrase and clears the entry', async () => {
    jest
      .mocked(AccountSecureStorage.getCredentialSource)
      .mockResolvedValue('passphrase');
    checkPin.mockResolvedValue('unreadable');
    const view = await render(modal());
    const input = () => view.getByPlaceholderText('Enter your passphrase');
    await fireEvent.changeText(input(), PASSPHRASE);
    await fireEvent.press(view.getByText('Unlock'));
    expect(alert.mock.calls).toEqual([
      ["Couldn't Check Your Passphrase", PASSPHRASE_TEXT],
    ]);
    expect(input().props.value).toBe('');
  });

  it('says nothing once the modal was hidden', async () => {
    let finish!: (result: 'unreadable') => void;
    checkPin.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const view = await render(modal());
    await enterPin(view);
    await view.rerender(modal(false));
    await act(async () => finish('unreadable'));
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('SignerAuthModal', () => {
  const modal = (
    <SignerAuthModal visible {...{ onSuccess }} onCancel={jest.fn()} />
  );

  it('says so each time and never locks; a wrong PIN then counts from the first', async () => {
    checkPin.mockResolvedValue('unreadable');
    const view = await render(modal);
    for (let i = 0; i < 5; i++) {
      await enterPin(view);
      expect(view.getByText(PIN_TEXT)).toBeTruthy();
      expect(view.queryByText(/Incorrect|Too many/)).toBeNull();
    }
    expect(hapticNotify).toHaveBeenCalledTimes(5);
    expect(hapticNotify).toHaveBeenCalledWith('error');

    jest.mocked(AccountSecureStorage.getPinThrottleState).mockResolvedValue({
      lockedUntil: null,
      attemptsRemaining: 4,
    });
    checkPin.mockResolvedValue('refused');
    await enterPin(view);
    expect(view.getByText('Incorrect PIN. 4 attempts remaining.')).toBeTruthy();
    checkPin.mockResolvedValue('verified');
    await enterPin(view);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('names a passphrase and clears the entry', async () => {
    jest
      .mocked(AccountSecureStorage.getCredentialSource)
      .mockResolvedValue('passphrase');
    checkPin.mockResolvedValue('unreadable');
    const view = await render(modal);
    const input = () => view.getByPlaceholderText('Enter your passphrase');
    await fireEvent.changeText(input(), PASSPHRASE);
    await fireEvent.press(view.getByText('Unlock'));
    expect(view.getByText(PASSPHRASE_TEXT)).toBeTruthy();
    expect(input().props.value).toBe('');
  });
});

describe('the transaction PIN sheet', () => {
  const INCORRECT = /Incorrect PIN/;
  const LOCKED = /Too many wrong tries/;
  it.each([
    [{ pinUnreadable: true, pinRefused: false }, 5, PIN_TEXT],
    [{ pinUnreadable: true, pinRefused: false }, 3, PIN_TEXT],
    [{ pinUnreadable: false, pinRefused: true }, 3, INCORRECT],
    [{ pinUnreadable: true, pinRefused: false }, 0, LOCKED],
  ] as const)(
    '%j with %i left shows only %s',
    async (state, attemptsRemaining, shown) => {
      jest.mocked(AccountSecureStorage.getPinThrottleState).mockResolvedValue({
        lockedUntil: attemptsRemaining === 0 ? Date.now() + 300_000 : null,
        attemptsRemaining,
      });
      const controller = {
        getState: () => ({
          state: 'authenticating',
          ...state,
        }),
        subscribe: () => () => {},
        resetAfterDismiss: jest.fn(),
      };
      const view = await render(
        <UnifiedTransactionAuthModal
          visible
          controller={controller as never}
          request={null as never}
          onComplete={jest.fn()}
          onCancel={jest.fn()}
        />
      );
      for (const text of [PIN_TEXT, INCORRECT, LOCKED]) {
        expect(view.queryByText(text) !== null).toBe(text === shown);
      }
    }
  );
});
