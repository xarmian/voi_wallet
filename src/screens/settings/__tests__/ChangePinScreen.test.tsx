// TASK-455 P7 — ChangePinScreen treats "no credential" as first-time setup and
// skips the current-PIN step. A credential read that FAILS must never land
// there: that would let a PIN be set without the current one.

import { expectPrivacyProps } from '@/__tests__/fixtures/expectPrivacyProps';
import { expectPinnedAction } from '@/__tests__/fixtures/mockKeyboardAwareScrollView';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import ChangePinScreen from '../ChangePinScreen';
import { AccountSecureStorage } from '@/services/secure';
import {
  AccountKeyUnreadableError,
  AccountStorageError,
  PinChangeOutcomeUnknownError,
} from '@/types/wallet';

const mockGoBack = jest.fn();
// Stable across renders, like the real hook (the load effect depends on it).
const mockNavigation = { goBack: mockGoBack };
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
type WalletAccount = {
  id: string;
  label?: string;
  address: string;
  type: string;
};
const mockWalletState: {
  wallet: {
    accounts: WalletAccount[];
  } | null;
} = { wallet: null };
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => mockWalletState },
}));
const mockLock = jest.fn();
const mockRecheckAuthState = jest.fn();
const mockAuth = { recheckAuthState: mockRecheckAuthState, lock: mockLock };
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => mockAuth,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/KeyboardAwareScrollView', () =>
  require('@/__tests__/fixtures/mockKeyboardAwareScrollView')
);
jest.mock('@/components/common/PassphraseStrengthMeter', () => ({
  PassphraseStrengthMeter: () => null,
}));

const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  mockLock.mockReset();
  mockRecheckAuthState.mockReset();
  mockGoBack.mockReset();
  mockWalletState.wallet = null;
});

it('a failed credential read asks for nothing new: no first-time setup, an alert that leaves', async () => {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockRejectedValueOnce(new Error('keychain unavailable'));

  const view = await render(<ChangePinScreen />);
  await flush();

  expect(view.queryByText('Create PIN')).toBeNull();
  expect(Alert.alert).toHaveBeenCalledWith(
    'Unable to Read Security Settings',
    expect.any(String),
    [expect.objectContaining({ text: 'OK' })]
  );
  const [{ onPress }] = jest.mocked(Alert.alert).mock.calls[0][2] as {
    onPress: () => void;
  }[];
  onPress();
  expect(mockGoBack).toHaveBeenCalled();
});

it('genuine absence is still first-time setup', async () => {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValueOnce(null);

  const view = await render(<ChangePinScreen />);
  await flush();

  expect(view.getByText('Create PIN')).toBeTruthy();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it('a stored PIN asks for the current one first', async () => {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValueOnce('pin');

  const view = await render(<ChangePinScreen />);
  await flush();

  expect(view.getByText('Enter Current PIN')).toBeTruthy();
});

it('the PIN field sets no letter spacing, which iOS would carry over to later fields', async () => {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValueOnce('pin');

  const view = await render(<ChangePinScreen />);
  const input = await view.findByPlaceholderText('••••••');

  expect(StyleSheet.flatten(input.props.style)).not.toHaveProperty(
    'letterSpacing'
  );
});

// TASK-574: a PIN change whose outcome the store could not settle. The screen
// locks the wallet first (the new secret may be live), then explains; every
// other failure keeps the plain alert and leaves the session alone.
const CURRENT_PIN = '123456';
const NEW_PIN = '654321';
const NEW_PASSPHRASE = 'correct horse battery staple';

type View = Awaited<ReturnType<typeof render>>;

async function press(view: View, text: string): Promise<void> {
  await act(async () => {
    fireEvent.press(view.getByText(text));
  });
  await flush();
}

async function type(view: View, placeholder: string, text: string) {
  await act(async () => {
    fireEvent.changeText(view.getByPlaceholderText(placeholder), text);
  });
}

it('pins Next, requires a valid PIN and blocks a second verification while busy', async () => {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValueOnce('pin');
  const view = await render(
    <TabBarInsets bottom={34}>
      <ChangePinScreen />
    </TabBarInsets>
  );
  const input = await view.findByPlaceholderText('••••••');
  const next = () => view.getByRole('button', { name: 'Next' });
  expectPinnedAction(
    input,
    view.getByTestId('change-pin-footer'),
    next(),
    undefined
  );
  expect(next()).toBeDisabled();
  await fireEvent.changeText(input, CURRENT_PIN);
  expect(next()).toBeEnabled();
  let finish!: (valid: boolean) => void;
  jest.mocked(AccountSecureStorage.verifyPin).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await act(async () => {
    void fireEvent.press(next());
  });
  expect(next()).toBeDisabled();
  await fireEvent.press(next());
  expect(AccountSecureStorage.verifyPin).toHaveBeenCalledTimes(1);
  expect(AccountSecureStorage.verifyPin).toHaveBeenCalledWith(CURRENT_PIN);
  await act(async () => finish(true));
});

/** PIN stored; walk the three steps and press Update. */
async function changeCredential(toPassphrase: boolean): Promise<void> {
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValueOnce('pin');
  jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValueOnce(true);

  const view = await render(<ChangePinScreen />);
  await flush();

  await type(view, '••••••', CURRENT_PIN);
  await press(view, 'Next');
  if (toPassphrase) {
    await press(view, 'Passphrase');
    await type(view, 'Enter passphrase', NEW_PASSPHRASE);
    await press(view, 'Next');
    await type(view, 'Enter passphrase', NEW_PASSPHRASE);
  } else {
    await type(view, '••••••', NEW_PIN);
    await press(view, 'Next');
    await type(view, '••••••', NEW_PIN);
  }
  await press(view, 'Update');
}

it('an unknown PIN change outcome locks the wallet first, then tells the user (PIN to PIN)', async () => {
  jest
    .mocked(AccountSecureStorage.changePin)
    .mockRejectedValueOnce(new PinChangeOutcomeUnknownError(new Error('x')));

  await changeCredential(false);

  expect(AccountSecureStorage.changePin).toHaveBeenCalledWith(
    CURRENT_PIN,
    NEW_PIN,
    'pin'
  );
  expect(mockLock).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    "Couldn't confirm the change",
    "We couldn't confirm whether your new PIN was saved, so the wallet is now locked. Unlock with your new PIN first. If it isn't accepted, use your old PIN. If you use biometric unlock, turn it back on in Settings after unlocking."
  );
  // The wallet is locked before the alert is shown, so dismissing it cannot
  // leave the session open.
  expect(mockLock.mock.invocationCallOrder[0]).toBeLessThan(
    jest.mocked(Alert.alert).mock.invocationCallOrder[0]
  );
  expect(mockRecheckAuthState).not.toHaveBeenCalled();
  // The screen drops its entered secrets and closes behind the lock, so no
  // stale current secret is left to submit after unlocking.
  expect(mockGoBack).toHaveBeenCalledTimes(1);
  expect(mockLock.mock.invocationCallOrder[0]).toBeLessThan(
    mockGoBack.mock.invocationCallOrder[0]
  );
});

it('an unknown outcome names each kind: a PIN to passphrase change', async () => {
  jest
    .mocked(AccountSecureStorage.changePin)
    .mockRejectedValueOnce(new PinChangeOutcomeUnknownError(new Error('x')));

  await changeCredential(true);

  expect(AccountSecureStorage.changePin).toHaveBeenCalledWith(
    CURRENT_PIN,
    NEW_PASSPHRASE,
    'passphrase'
  );
  expect(mockLock).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    "Couldn't confirm the change",
    "We couldn't confirm whether your new passphrase was saved, so the wallet is now locked. Unlock with your new passphrase first. If it isn't accepted, use your old PIN. If you use biometric unlock, turn it back on in Settings after unlocking."
  );
  expect(mockLock.mock.invocationCallOrder[0]).toBeLessThan(
    jest.mocked(Alert.alert).mock.invocationCallOrder[0]
  );
});

it('any other failure keeps the plain alert and does not lock', async () => {
  jest
    .mocked(AccountSecureStorage.changePin)
    .mockRejectedValueOnce(
      new AccountStorageError('Failed to change PIN: credential write failed')
    );

  await changeCredential(false);

  expect(mockLock).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    'Error',
    'Failed to update: Failed to change PIN: credential write failed'
  );
});

it('a successful change still rechecks auth and does not lock', async () => {
  jest.mocked(AccountSecureStorage.changePin).mockResolvedValueOnce(undefined);

  await changeCredential(false);

  expect(mockRecheckAuthState).toHaveBeenCalledTimes(1);
  expect(mockLock).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    'Updated',
    'Your wallet is now secured with a PIN.',
    [expect.objectContaining({ text: 'OK' })]
  );
});

it.each(['pin', 'passphrase'] as const)(
  'protects current, new and confirmation fields for %s',
  async (kind) => {
    jest
      .mocked(AccountSecureStorage.getCredentialSource)
      .mockResolvedValueOnce(kind);
    jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValueOnce(true);
    const view = await render(<ChangePinScreen />);
    await flush();
    const placeholder = kind === 'pin' ? '••••••' : 'Enter passphrase';
    const expected = {
      secureTextEntry: true,
      autoCorrect: false,
      editable: true,
      ...(kind === 'pin'
        ? {
            keyboardType: 'numeric' as const,
            maxLength: 6,
            autoCapitalize: 'sentences' as const,
          }
        : {
            keyboardType: 'default' as const,
            autoCapitalize: 'none' as const,
          }),
    };
    expectPrivacyProps(view.getByPlaceholderText(placeholder).props, expected);
    await type(
      view,
      placeholder,
      kind === 'pin' ? CURRENT_PIN : NEW_PASSPHRASE
    );
    await press(view, 'Next');
    if (kind === 'passphrase') await press(view, 'Passphrase');
    expectPrivacyProps(view.getByPlaceholderText(placeholder).props, expected);
    await type(view, placeholder, kind === 'pin' ? NEW_PIN : NEW_PASSPHRASE);
    await press(view, 'Next');
    expectPrivacyProps(view.getByPlaceholderText(placeholder).props, expected);
  }
);

describe('a current secret that could not be checked', () => {
  const getThrottle = jest.mocked(AccountSecureStorage.getPinThrottleState);

  it.each([
    [
      'pin',
      '••••••',
      CURRENT_PIN,
      "Couldn't Check Your PIN",
      "Couldn't read the stored PIN. Try again in a moment.",
      'Incorrect PIN',
    ],
    [
      'passphrase',
      'Enter passphrase',
      NEW_PASSPHRASE,
      "Couldn't Check Your Passphrase",
      "Couldn't read the stored passphrase. Try again in a moment.",
      'Incorrect passphrase',
    ],
  ] as const)(
    'says so for a %s and does not read the throttle; a wrong one is still incorrect',
    async (kind, placeholder, entry, title, text, incorrect) => {
      jest
        .mocked(AccountSecureStorage.getCredentialSource)
        .mockResolvedValueOnce(kind);
      const checkPin = jest
        .spyOn(AccountSecureStorage, 'checkPin')
        .mockResolvedValue('unreadable');
      const view = await render(<ChangePinScreen />);
      await flush();
      for (let i = 0; i < 5; i++) {
        await type(view, placeholder, entry);
        await press(view, 'Next');
        expect(view.getByPlaceholderText(placeholder).props.value).toBe('');
      }
      expect(jest.mocked(Alert.alert).mock.calls).toEqual(
        Array(5).fill([title, text])
      );
      expect(getThrottle).not.toHaveBeenCalled();
      expect(view.getByText(/^Enter Current/)).toBeTruthy();

      checkPin.mockResolvedValue('refused');
      getThrottle.mockResolvedValueOnce({
        lockedUntil: null,
        attemptsRemaining: 4,
      });
      await type(view, placeholder, entry);
      await press(view, 'Next');
      expect(Alert.alert).toHaveBeenLastCalledWith(
        incorrect,
        '4 attempts remaining.'
      );
    }
  );
});

describe('an account key that could not be read', () => {
  // The zero address: valid, and nobody's.
  const ADDRESS = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
  const ADVICE =
    "If this keeps happening, make sure you have this account's recovery phrase before you remove it. Removing it deletes its key from this phone.";
  const UNNAMED =
    "The key for one of your accounts couldn't be read, so nothing was changed. Restart the app and try again.";
  const named = (name: string) =>
    `The key for "${name}" couldn't be read, so nothing was changed. Restart the app and try again.\n\n${ADVICE}`;

  /** The wallet holds `accounts` only once the change is under way. */
  function refuseWith(
    operation: 'changePin' | 'setupPin',
    accounts: WalletAccount[] | null
  ): void {
    jest
      .mocked(AccountSecureStorage[operation])
      .mockImplementationOnce(async () => {
        mockWalletState.wallet = accounts && { accounts };
        throw new AccountKeyUnreadableError('acct-b');
      });
  }

  it('names the account by its current label and does not lock', async () => {
    refuseWith('changePin', [
      { id: 'acct-a', label: 'Savings', address: ADDRESS, type: 'standard' },
      { id: 'acct-b', label: 'Spending', address: ADDRESS, type: 'standard' },
    ]);

    await changeCredential(false);

    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      ['PIN not changed', named('Spending')],
    ]);
    expect(mockLock).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it.each([undefined, '', '  '])(
    'falls back to the short address for the label %p',
    async (label) => {
      refuseWith('changePin', [
        { id: 'acct-b', label, address: ADDRESS, type: 'standard' },
      ]);

      await changeCredential(false);

      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        ['PIN not changed', named('AAAAAA...HFKQ')],
      ]);
    }
  );

  it.each(['ledger', 'watch', 'remote_signer'])(
    'gives no advice on removing a %s account, which has no key here',
    async (type) => {
      refuseWith('changePin', [
        { id: 'acct-b', label: 'Spending', address: ADDRESS, type },
      ]);

      await changeCredential(false);

      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        [
          'PIN not changed',
          '"Spending" couldn\'t be checked, so nothing was changed. Restart the app and try again.',
        ],
      ]);
    }
  );

  it('blames no account of the wallet for a key that is not in it', async () => {
    refuseWith('changePin', [
      { id: 'acct-a', label: 'Savings', address: ADDRESS, type: 'standard' },
    ]);

    // PIN to passphrase: the title names the current kind.
    await changeCredential(true);

    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      [
        'PIN not changed',
        "A key on this phone that isn't in your wallet couldn't be read, so nothing was changed. Restart the app and try again.",
      ],
    ]);
  });

  it('gives the generic sentence, with no advice, when no wallet is loaded', async () => {
    refuseWith('changePin', null);

    await changeCredential(false);

    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      ['PIN not changed', UNNAMED],
    ]);
  });

  it('titles a passphrase change by the current kind', async () => {
    refuseWith('changePin', [
      { id: 'acct-b', label: 'Spending', address: ADDRESS, type: 'standard' },
    ]);
    jest
      .mocked(AccountSecureStorage.getCredentialSource)
      .mockResolvedValueOnce('passphrase');
    jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValueOnce(true);
    const view = await render(<ChangePinScreen />);
    await flush();
    await type(view, 'Enter passphrase', NEW_PASSPHRASE);
    await press(view, 'Next');
    await press(view, '6-digit PIN');
    await type(view, '••••••', NEW_PIN);
    await press(view, 'Next');
    await type(view, '••••••', NEW_PIN);
    await press(view, 'Update');

    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      ['Passphrase not changed', named('Spending')],
    ]);
  });

  it.each([
    ['PIN not set', '••••••', NEW_PIN],
    ['Passphrase not set', 'Enter passphrase', NEW_PASSPHRASE],
  ])('on initial setup says "%s"', async (title, placeholder, entry) => {
    refuseWith('setupPin', [
      { id: 'acct-b', label: 'Spending', address: ADDRESS, type: 'standard' },
    ]);
    jest
      .mocked(AccountSecureStorage.getCredentialSource)
      .mockResolvedValueOnce(null);
    const view = await render(<ChangePinScreen />);
    await flush();
    if (entry === NEW_PASSPHRASE) await press(view, 'Passphrase');
    await type(view, placeholder, entry);
    await press(view, 'Next');
    await type(view, placeholder, entry);
    await press(view, 'Set');

    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      [title, named('Spending')],
    ]);
  });
});
