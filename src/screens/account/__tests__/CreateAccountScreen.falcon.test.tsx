/**
 * The post-quantum option on Create Account. It shows only with the
 * experimental flag on and never in signer mode; it waits for the shared
 * Falcon self-test and a PIN. The account is created first, then its phrase
 * goes through the usual backup step: a passed quiz marks it verified, and
 * backing out keeps the account and points to Settings for the phrase.
 *
 * SECURITY NOTE: the phrase comes from a mocked store action; nothing real.
 */

import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const MOCK_MNEMONIC =
  'abandon ability able abandon absent absorb abandon abstract';
const MOCK_WORDS = MOCK_MNEMONIC.split(' ');

let mockFlag = true;
let mockSignerMode = false;
let mockReadyState = 'pending';
const mockReadyListeners = new Set<() => void>();

const mockCreateFalcon = jest.fn(async (_request: { label?: string }) => ({
  account: { id: 'pq-id', address: 'PQ_ADDRESS', type: 'falcon' },
  mnemonic: MOCK_MNEMONIC,
}));
const mockMarkVerified = jest.fn(async (_id: string, _address: string) => {});
const mockSetActiveAccount = jest.fn(async (_id: string) => {});
const mockImportAccount = jest.fn();
const mockHasPin = jest.fn(async () => true);
const mockStartSelfTest = jest.fn(async () => true);

jest.mock('@/services/wallet', () => ({
  WalletService: {
    generateWallet: jest.fn(() => ({ mnemonic: 'unused' })),
    assertMnemonicNotInWalletStrict: jest.fn(),
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({
      importAccount: mockImportAccount,
      createFalconAccount: mockCreateFalcon,
      markBackupVerified: mockMarkVerified,
      setActiveAccount: mockSetActiveAccount,
      wallet: { accounts: [{ label: 'Main Account' }, { label: 'Account 2' }] },
    }),
}));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: (selector: (state: unknown) => unknown) =>
    selector({ postQuantumEnabled: mockFlag }),
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useIsSignerMode: () => mockSignerMode,
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: { hasPin: () => mockHasPin() },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  startFalconSelfTest: () => mockStartSelfTest(),
  falconReadyState: () => mockReadyState,
  subscribeFalconReadyState: (listener: () => void) => {
    mockReadyListeners.add(listener);
    return () => mockReadyListeners.delete(listener);
  },
}));

// goBack runs the screen's beforeRemove listeners, as the stack does for
// every way of leaving (header back, the iOS swipe, Android back); the screen
// is left (mockLeft) only if none of them prevents it.
const mockBeforeRemove = new Set<
  (event: { preventDefault: () => void; data: { action: object } }) => void
>();
const mockLeft = jest.fn();
const mockNavigation = {
  getState: jest.fn(() => ({ type: 'stack', index: 0, routes: [] })),
  reset: jest.fn(),
  goBack: jest.fn(() => {
    let prevented = false;
    const event = {
      preventDefault: () => {
        prevented = true;
      },
      data: { action: { type: 'GO_BACK' } },
    };
    mockBeforeRemove.forEach((listener) => listener(event));
    if (!prevented) mockLeft();
  }),
  navigate: jest.fn(),
  setOptions: jest.fn(),
  addListener: jest.fn((name: string, listener: never) => {
    if (name !== 'beforeRemove') return () => {};
    mockBeforeRemove.add(listener);
    return () => mockBeforeRemove.delete(listener);
  }),
};
// A focus effect runs when the screen mounts (its first focus); a test can
// focus the screen again with focusScreen().
const mockFocusEffects = new Set<() => void | (() => void)>();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useEffect } = require('react');
    useEffect(() => {
      mockFocusEffects.add(effect);
      const cleanup = effect();
      return () => {
        mockFocusEffects.delete(effect);
        if (typeof cleanup === 'function') cleanup();
      };
    }, [effect]);
  },
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
jest.mock('@/components/wallet/MnemonicDisplay', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ mnemonic }: { mnemonic: string }) => (
      <Text testID="mnemonic-display">{mnemonic}</Text>
    ),
  };
});

import CreateAccountScreen from '../CreateAccountScreen';
import { WalletService } from '@/services/wallet';
import { completeQuiz } from '@/__tests__/fixtures/mnemonicQuiz';

const OPTION_TEXT = 'Post-quantum account';

async function setReadyState(state: string) {
  mockReadyState = state;
  await act(async () => {
    mockReadyListeners.forEach((listener) => listener());
  });
}

async function pressAlertButton(label: string) {
  const calls = (Alert.alert as unknown as jest.Mock).mock.calls;
  const buttons = calls[calls.length - 1][2] as {
    text: string;
    onPress?: () => void;
  }[];
  const button = buttons.find((b) => b.text === label);
  expect(button).toBeDefined();
  await act(async () => {
    await button!.onPress?.();
  });
}

const option = (view: Awaited<ReturnType<typeof render>>) =>
  view.getByTestId('post-quantum-option');
const generate = (view: Awaited<ReturnType<typeof render>>) =>
  view.getByRole('button', { name: 'Generate New Account' });

async function focusScreen() {
  await act(async () => {
    mockFocusEffects.forEach((effect) => effect());
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const PHRASE_ONLY_NOTE =
  /This app can't restore a post-quantum account from its phrase yet\. Keep a file backup too \(Settings > Backup Wallet\)\./;

async function renderReady() {
  mockReadyState = 'ready';
  const view = await render(<CreateAccountScreen />);
  await waitFor(() => expect(option(view)).toBeEnabled());
  return view;
}

beforeEach(() => {
  mockFlag = true;
  mockSignerMode = false;
  mockReadyState = 'pending';
  mockReadyListeners.clear();
  mockHasPin.mockReset().mockResolvedValue(true);
  mockCreateFalcon.mockClear();
  mockFocusEffects.clear();
  mockNavigation.reset.mockClear();
  mockNavigation.goBack.mockClear();
  mockNavigation.setOptions.mockClear();
  mockLeft.mockClear();
  jest.mocked(WalletService.generateWallet).mockClear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('CreateAccountScreen: the post-quantum option', () => {
  it('is hidden while the flag is off, and starts nothing', async () => {
    mockFlag = false;
    const view = await render(<CreateAccountScreen />);
    expect(view.queryByText(OPTION_TEXT)).toBeNull();
    expect(mockStartSelfTest).not.toHaveBeenCalled();
    expect(mockHasPin).not.toHaveBeenCalled();
  });

  it('is hidden in signer mode', async () => {
    mockSignerMode = true;
    const view = await render(<CreateAccountScreen />);
    expect(view.queryByText(OPTION_TEXT)).toBeNull();
    expect(mockStartSelfTest).not.toHaveBeenCalled();
  });

  it('shows a spinner while the self-test is pending, then enables', async () => {
    const view = await render(<CreateAccountScreen />);
    expect(view.getByText(OPTION_TEXT)).toBeTruthy();
    expect(mockStartSelfTest).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('post-quantum-checking')).toBeTruthy();
    expect(option(view)).toBeDisabled();

    await setReadyState('ready');
    await waitFor(() => expect(option(view)).toBeEnabled());
    expect(view.queryByTestId('post-quantum-checking')).toBeNull();
  });

  it('is disabled with "Set a PIN first" when the wallet has no PIN', async () => {
    mockReadyState = 'ready';
    mockHasPin.mockResolvedValue(false);
    const view = await render(<CreateAccountScreen />);
    expect(await view.findByText('Set a PIN first')).toBeTruthy();
    expect(option(view)).toBeDisabled();
    await fireEvent.press(option(view));
    expect(mockCreateFalcon).not.toHaveBeenCalled();
  });

  it('is disabled with the unavailable copy when the self-test failed', async () => {
    mockReadyState = 'unavailable';
    const view = await render(<CreateAccountScreen />);
    expect(
      await view.findByText("This device can't use post-quantum accounts.")
    ).toBeTruthy();
    expect(option(view)).toBeDisabled();
  });
});

describe('CreateAccountScreen: creating a post-quantum account', () => {
  it('creates it, shows its phrase, and a passed quiz marks it verified', async () => {
    const view = await renderReady();
    await fireEvent.press(option(view));

    await waitFor(() => expect(mockCreateFalcon).toHaveBeenCalledTimes(1));
    expect(mockCreateFalcon).toHaveBeenCalledWith({ label: 'Account 3' });
    expect(await view.findByTestId('mnemonic-display')).toHaveTextContent(
      MOCK_MNEMONIC
    );

    await fireEvent.press(view.getByTestId('backup-continue'));
    await completeQuiz(view, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');

    await waitFor(() =>
      expect(mockMarkVerified).toHaveBeenCalledWith('pq-id', 'PQ_ADDRESS')
    );
    expect(mockSetActiveAccount).toHaveBeenCalledWith('pq-id');
    expect(mockImportAccount).not.toHaveBeenCalled();
  });

  it('a skipped quiz leaves it unverified', async () => {
    const view = await renderReady();
    await fireEvent.press(option(view));
    await view.findByTestId('mnemonic-display');
    await fireEvent.press(view.getByTestId('backup-continue'));
    await fireEvent.press(view.getByTestId('backup-verification-skip'));
    await pressAlertButton('Skip for now');

    await waitFor(() =>
      expect(mockSetActiveAccount).toHaveBeenCalledWith('pq-id')
    );
    expect(mockMarkVerified).not.toHaveBeenCalled();
  });

  it('backing out keeps the account and says the phrase is in Settings', async () => {
    const view = await renderReady();
    await fireEvent.press(option(view));
    await view.findByTestId('mnemonic-display');

    await fireEvent.press(view.getByLabelText('Go back'));
    const calls = (Alert.alert as unknown as jest.Mock).mock.calls;
    const [, message] = calls[calls.length - 1] as [string, string];
    expect(message).toContain(
      'You can view its recovery phrase later in Settings.'
    );
    await pressAlertButton('Leave');
    expect(mockNavigation.goBack).toHaveBeenCalled();
    expect(mockCreateFalcon).toHaveBeenCalledTimes(1);
  });

  it('a failed create shows its reason and stays on the screen', async () => {
    mockCreateFalcon.mockRejectedValueOnce(
      new Error(
        "Failed to create account: This device can't use post-quantum accounts."
      )
    );
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const view = await renderReady();
    await fireEvent.press(option(view));
    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith(
        'Error',
        "This device can't use post-quantum accounts."
      )
    );
    expect(view.queryByTestId('mnemonic-display')).toBeNull();
  });
});

describe('CreateAccountScreen: the phrase is not enough to restore here yet', () => {
  it('the backup step of a post-quantum account says a file backup is needed', async () => {
    const view = await renderReady();
    await fireEvent.press(option(view));
    await view.findByTestId('mnemonic-display');
    expect(view.getByText(PHRASE_ONLY_NOTE)).toBeTruthy();
  });

  it('the backup step of a standard account does not', async () => {
    const view = await renderReady();
    await fireEvent.press(generate(view));
    await view.findByTestId('mnemonic-display');
    expect(view.queryByText(PHRASE_ONLY_NOTE)).toBeNull();
  });
});

describe('CreateAccountScreen: one create at a time', () => {
  it('two presses in the same frame create one post-quantum account', async () => {
    const view = await renderReady();
    const target = option(view);
    await act(async () => {
      fireEvent.press(target);
      fireEvent.press(target);
    });
    await view.findByTestId('mnemonic-display');
    expect(mockCreateFalcon).toHaveBeenCalledTimes(1);
  });

  it('Generate is disabled while a post-quantum create is running', async () => {
    const pending = deferred<{
      account: { id: string; address: string; type: string };
      mnemonic: string;
    }>();
    mockCreateFalcon.mockReturnValueOnce(pending.promise);
    const view = await renderReady();
    expect(generate(view)).toBeEnabled();
    // Not awaited: the press handler waits on the pending create.
    await act(async () => {
      fireEvent.press(option(view));
    });
    expect(generate(view)).toBeDisabled();
    await fireEvent.press(generate(view));
    expect(view.queryByTestId('mnemonic-display')).toBeNull();

    await act(async () =>
      pending.resolve({
        account: { id: 'pq-id', address: 'PQ_ADDRESS', type: 'falcon' },
        mnemonic: MOCK_MNEMONIC,
      })
    );
    expect(await view.findByTestId('mnemonic-display')).toHaveTextContent(
      MOCK_MNEMONIC
    );
  });

  it('Generate pressed in the same frame as a post-quantum create does nothing', async () => {
    const pending = deferred<{
      account: { id: string; address: string; type: string };
      mnemonic: string;
    }>();
    mockCreateFalcon.mockReturnValueOnce(pending.promise);
    const view = await renderReady();
    const pqOption = option(view);
    const generateButton = generate(view);
    // Both presses before any re-render: Generate is still enabled when it is
    // pressed, so only the handler's own guard can stop it.
    await act(async () => {
      fireEvent.press(pqOption);
      fireEvent.press(generateButton);
    });
    expect(WalletService.generateWallet).not.toHaveBeenCalled();
    expect(view.queryByTestId('mnemonic-display')).toBeNull();

    await act(async () =>
      pending.resolve({
        account: { id: 'pq-id', address: 'PQ_ADDRESS', type: 'falcon' },
        mnemonic: MOCK_MNEMONIC,
      })
    );
    expect(await view.findByTestId('mnemonic-display')).toHaveTextContent(
      MOCK_MNEMONIC
    );
    expect(WalletService.generateWallet).not.toHaveBeenCalled();
  });

  it('a failed create enables Generate again', async () => {
    mockCreateFalcon.mockRejectedValueOnce(new Error('boom'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const view = await renderReady();
    await fireEvent.press(option(view));
    await waitFor(() => expect(generate(view)).toBeEnabled());
    await waitFor(() => expect(option(view)).toBeEnabled());
  });
});

describe('CreateAccountScreen: the PIN is read again on focus', () => {
  it('setting a PIN elsewhere and coming back enables the option', async () => {
    mockReadyState = 'ready';
    mockHasPin.mockResolvedValue(false);
    const view = await render(<CreateAccountScreen />);
    expect(await view.findByText('Set a PIN first')).toBeTruthy();
    expect(option(view)).toBeDisabled();

    mockHasPin.mockResolvedValue(true);
    await focusScreen();
    await waitFor(() => expect(option(view)).toBeEnabled());
    expect(view.queryByText('Set a PIN first')).toBeNull();
  });
});

describe('CreateAccountScreen: the phrase stays behind the success alert', () => {
  const NOT_AVAILABLE = /not available to confirm right now/;

  async function successAlertShown() {
    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith(
        'Success',
        expect.any(String),
        expect.any(Array)
      )
    );
  }

  it('after a passed quiz, the phrase is cleared only when OK is pressed', async () => {
    const view = await renderReady();
    await fireEvent.press(option(view));
    await view.findByTestId('mnemonic-display');
    await fireEvent.press(view.getByTestId('backup-continue'));
    await completeQuiz(view, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');
    await successAlertShown();

    // Nothing changes behind the alert.
    expect(view.queryByText(NOT_AVAILABLE)).toBeNull();
    expect(mockNavigation.reset).not.toHaveBeenCalled();

    await pressAlertButton('OK');
    expect(view.getByText(NOT_AVAILABLE)).toBeTruthy();
    expect(mockNavigation.reset).toHaveBeenCalledTimes(1);
  });

  it('after a skipped quiz, the phrase is cleared only when OK is pressed', async () => {
    const view = await renderReady();
    await fireEvent.press(option(view));
    await view.findByTestId('mnemonic-display');
    await fireEvent.press(view.getByTestId('backup-continue'));
    await fireEvent.press(view.getByTestId('backup-verification-skip'));
    await pressAlertButton('Skip for now');
    await successAlertShown();

    expect(view.queryByText(NOT_AVAILABLE)).toBeNull();
    expect(mockNavigation.reset).not.toHaveBeenCalled();

    await pressAlertButton('OK');
    expect(view.getByText(NOT_AVAILABLE)).toBeTruthy();
    expect(mockNavigation.reset).toHaveBeenCalledTimes(1);
  });
});

describe('CreateAccountScreen: no leaving during a post-quantum create', () => {
  it('back does not leave while the create runs, and does once it settles', async () => {
    const pending = deferred<{
      account: { id: string; address: string; type: string };
      mnemonic: string;
    }>();
    mockCreateFalcon.mockReturnValueOnce(pending.promise);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const view = await renderReady();
    expect(mockNavigation.setOptions).toHaveBeenLastCalledWith({
      gestureEnabled: true,
    });
    await act(async () => {
      fireEvent.press(option(view));
    });
    // The swipe is off while the create runs.
    expect(mockNavigation.setOptions).toHaveBeenLastCalledWith({
      gestureEnabled: false,
    });

    await fireEvent.press(view.getByLabelText('Go back'));
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    expect(mockLeft).not.toHaveBeenCalled();

    // Settled (here it fails, so the screen stays on its first step).
    await act(async () => {
      pending.reject(new Error('boom'));
    });
    await waitFor(() => expect(option(view)).toBeEnabled());
    expect(mockNavigation.setOptions).toHaveBeenLastCalledWith({
      gestureEnabled: true,
    });
    await fireEvent.press(view.getByLabelText('Go back'));
    expect(mockLeft).toHaveBeenCalledTimes(1);
  });

  it('a create that succeeds lets the backup step be left as before', async () => {
    const pending = deferred<{
      account: { id: string; address: string; type: string };
      mnemonic: string;
    }>();
    mockCreateFalcon.mockReturnValueOnce(pending.promise);
    const view = await renderReady();
    await act(async () => {
      fireEvent.press(option(view));
    });
    await fireEvent.press(view.getByLabelText('Go back'));
    expect(mockLeft).not.toHaveBeenCalled();

    await act(async () =>
      pending.resolve({
        account: { id: 'pq-id', address: 'PQ_ADDRESS', type: 'falcon' },
        mnemonic: MOCK_MNEMONIC,
      })
    );
    await view.findByTestId('mnemonic-display');
    await fireEvent.press(view.getByLabelText('Go back'));
    await pressAlertButton('Leave');
    expect(mockLeft).toHaveBeenCalledTimes(1);
  });
});
