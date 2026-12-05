// A prepared post-quantum phrase is committed only after its backup quiz.
// Services and storage are mocked; the phrase is an inert test fixture.

import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const MOCK_MNEMONIC =
  'abandon ability able abandon absent absorb abandon abstract';
const MOCK_WORDS = MOCK_MNEMONIC.split(' ');

let mockSignerMode = false;
let mockReadyState = 'pending';
const mockReadyListeners = new Set<() => void>();

const mockPrepareFalcon = jest.fn(async (_request: { label?: string }) => ({
  account: { id: 'pq-id', address: 'PQ_ADDRESS', type: 'falcon' },
  mnemonic: MOCK_MNEMONIC,
}));
const mockImportFalcon = jest.fn(async (_request: unknown) => ({
  account: { id: 'pq-id', address: 'PQ_ADDRESS' },
}));
const mockMarkVerified = jest.fn(async (_id: string, _address: string) => {});
const mockSetActiveAccount = jest.fn(async (_id: string) => {});
const mockImportAccount = jest.fn();
const mockHasPin = jest.fn(async () => true);
const mockStartSelfTest = jest.fn(async () => true);

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    prepareFalconAccount: () => mockPrepareFalcon({}),
  },
  WalletService: {
    generateWallet: jest.fn(() => ({ mnemonic: 'unused' })),
    assertMnemonicNotInWalletStrict: jest.fn(),
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({
      importAccount: mockImportAccount,
      importFalconAccount: mockImportFalcon,
      markBackupVerified: mockMarkVerified,
      setActiveAccount: mockSetActiveAccount,
      wallet: { accounts: [{ label: 'Main Account' }, { label: 'Account 2' }] },
    }),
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

const mockNavigation =
  require('@/__tests__/fixtures/createNavigation').createNavigation();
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
  /This phrase restores a post-quantum account in Voi Wallet, on a device that supports post-quantum accounts\. Other wallets that restore it will show a different, empty account\./;

async function renderReady() {
  mockReadyState = 'ready';
  const view = await render(<CreateAccountScreen />);
  await waitFor(() => expect(option(view)).toBeEnabled());
  return view;
}

beforeEach(() => {
  mockSignerMode = false;
  mockReadyState = 'pending';
  mockReadyListeners.clear();
  mockHasPin.mockReset().mockResolvedValue(true);
  mockPrepareFalcon.mockClear();
  mockFocusEffects.clear();
  mockNavigation.reset.mockClear();
  mockNavigation.goBack.mockClear();
  jest.mocked(WalletService.generateWallet).mockClear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('CreateAccountScreen: the post-quantum option', () => {
  it('shows on a non-signer device with nothing set, and starts the self-test', async () => {
    const view = await render(<CreateAccountScreen />);
    expect(view.getByText(OPTION_TEXT)).toBeTruthy();
    expect(mockStartSelfTest).toHaveBeenCalledTimes(1);
  });

  it('is hidden in signer mode, and starts nothing', async () => {
    mockSignerMode = true;
    const view = await render(<CreateAccountScreen />);
    expect(view.queryByText(OPTION_TEXT)).toBeNull();
    expect(mockStartSelfTest).not.toHaveBeenCalled();
    expect(mockHasPin).not.toHaveBeenCalled();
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
    expect(mockPrepareFalcon).not.toHaveBeenCalled();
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
  it('prepares without importing, then commits the shown phrase after the quiz', async () => {
    const view = await renderReady();
    await fireEvent.press(option(view));

    await waitFor(() => expect(mockPrepareFalcon).toHaveBeenCalledTimes(1));
    expect(mockImportFalcon).not.toHaveBeenCalled();
    expect(mockMarkVerified).not.toHaveBeenCalled();
    expect(await view.findByTestId('mnemonic-display')).toHaveTextContent(
      MOCK_MNEMONIC
    );

    await fireEvent.press(view.getByTestId('backup-continue'));
    await completeQuiz(view, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');

    await waitFor(() =>
      expect(mockImportFalcon).toHaveBeenCalledWith({
        mnemonic: MOCK_MNEMONIC,
        label: 'Account 3',
        backupVerified: true,
      })
    );
    expect(mockSetActiveAccount).toHaveBeenCalledWith('pq-id');
    expect(mockImportAccount).not.toHaveBeenCalled();
  });

  it('offers no Skip control', async () => {
    const view = await renderReady();
    await fireEvent.press(option(view));
    await fireEvent.press(view.getByTestId('backup-continue'));
    expect(view.queryByTestId('backup-verification-skip')).toBeNull();
  });

  it.each(['phrase', 'quiz'])(
    'Keep and Discard at %s store nothing',
    async (step) => {
      const view = await renderReady();
      await fireEvent.press(option(view));
      await view.findByTestId('mnemonic-display');
      if (step === 'quiz')
        await fireEvent.press(view.getByTestId('backup-continue'));
      const event = mockNavigation.remove();
      expect(event.preventDefault).toHaveBeenCalled();
      await pressAlertButton('Keep');
      expect(mockNavigation.dispatch).not.toHaveBeenCalled();
      if (step === 'phrase')
        expect(view.getByTestId('mnemonic-display')).toHaveTextContent(
          MOCK_MNEMONIC
        );
      mockNavigation.remove();
      await pressAlertButton('Discard');
      expect(mockNavigation.dispatch).toHaveBeenCalledWith(event.data.action);
      expect(mockImportFalcon).not.toHaveBeenCalled();
      expect(mockImportAccount).not.toHaveBeenCalled();
      expect(mockMarkVerified).not.toHaveBeenCalled();
    }
  );

  it('a failed create shows its reason and stays on the screen', async () => {
    mockPrepareFalcon.mockRejectedValueOnce(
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

describe('CreateAccountScreen: what the phrase of a post-quantum account restores', () => {
  it('the backup step of a post-quantum account says other wallets restore a different account', async () => {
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
    expect(mockPrepareFalcon).toHaveBeenCalledTimes(1);
  });

  it('Generate is disabled while a post-quantum create is running', async () => {
    const pending = deferred<{
      account: { id: string; address: string; type: string };
      mnemonic: string;
    }>();
    mockPrepareFalcon.mockReturnValueOnce(pending.promise);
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
    mockPrepareFalcon.mockReturnValueOnce(pending.promise);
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
    mockPrepareFalcon.mockRejectedValueOnce(new Error('boom'));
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
    expect(view.queryByTestId('mnemonic-display')).toBeNull();
    expect(mockNavigation.reset).toHaveBeenCalledTimes(1);
  });
});

import { AppLockSignal } from '@/services/secure/appLockState';
describe('post-quantum draft retry and lock', () => {
  it('Retry imports the displayed phrase and double taps commit once', async () => {
    mockImportFalcon.mockRejectedValueOnce(new Error('write failed'));
    const view = await renderReady();
    await fireEvent.press(option(view));
    const shown = view.getByTestId('mnemonic-display').props.children;
    await fireEvent.press(view.getByTestId('backup-continue'));
    await completeQuiz(view, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');
    const retry = (Alert.alert as jest.Mock).mock.calls
      .at(-1)[2]
      .find((b: any) => b.text === 'Retry');
    expect(retry).toBeDefined();
    await act(async () => {
      retry.onPress();
      retry.onPress();
    });
    expect(mockImportFalcon).toHaveBeenCalledTimes(2);
    expect(mockImportFalcon).toHaveBeenLastCalledWith(
      expect.objectContaining({ mnemonic: shown, backupVerified: true })
    );
    expect(mockPrepareFalcon).toHaveBeenCalledTimes(1);
  });
  it.each(['phrase', 'quiz'])('lock drops the %s draft', async (step) => {
    AppLockSignal.setUnlocked(true);
    const view = await renderReady();
    await fireEvent.press(option(view));
    if (step === 'quiz')
      await fireEvent.press(view.getByTestId('backup-continue'));
    await act(() => AppLockSignal.setUnlocked(false));
    await act(() => AppLockSignal.setUnlocked(true));
    expect(view.getByText('Generate New Account')).toBeTruthy();
    expect(mockImportFalcon).not.toHaveBeenCalled();
    expect(mockMarkVerified).not.toHaveBeenCalled();
  });
});
