// A prepared post-quantum phrase is committed only after its backup quiz.
// Services and storage are mocked; the phrase is an inert test fixture.

import { expectPinnedAction } from '@/__tests__/fixtures/mockKeyboardAwareScrollView';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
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

jest.mock('react-native-keyboard-aware-scroll-view', () => ({
  KeyboardAwareScrollView: require('react-native').ScrollView,
}));

import CreateAccountScreen from '../CreateAccountScreen';
import { WalletService } from '@/services/wallet';
import { completeQuiz } from '@/__tests__/fixtures/mnemonicQuiz';

import {
  FALCON_FEE_MULTIPLIER,
  POST_QUANTUM_LIMITS_COPY,
  POST_QUANTUM_NEEDS_PIN_COPY,
  POST_QUANTUM_PHRASE_RESTORE_COPY,
  POST_QUANTUM_SUMMARY_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
  REGULAR_ACCOUNT_SUMMARY_COPY,
} from '@/services/secure/falcon/postQuantum';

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

const createButton = (view: Awaited<ReturnType<typeof render>>) =>
  view.getByTestId('create-account-button');
const selectPostQuantum = (view: Awaited<ReturnType<typeof render>>) =>
  fireEvent.press(view.getByTestId('account-type-post-quantum'));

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

const PHRASE_ONLY_NOTE = POST_QUANTUM_PHRASE_RESTORE_COPY;

async function renderReady() {
  mockReadyState = 'ready';
  const view = await render(<CreateAccountScreen />);
  await waitFor(() => expect(createButton(view)).toBeEnabled());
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
    expect(view.getByLabelText('Account type')).toHaveProp(
      'accessibilityRole',
      'radiogroup'
    );
    expect(view.getByRole('radio', { name: 'Regular account' })).toBeEnabled();
    expect(
      view.getByRole('radio', { name: 'Post-quantum account' })
    ).toBeEnabled();
    expect(mockStartSelfTest).toHaveBeenCalledTimes(1);
  });

  it('is hidden in signer mode, and starts nothing', async () => {
    mockSignerMode = true;
    const view = await render(<CreateAccountScreen />);
    expect(view.queryByLabelText('Account type')).toBeNull();
    expect(view.queryByTestId('account-type-regular')).toBeNull();
    expect(view.queryByTestId('account-type-post-quantum')).toBeNull();
    expect(view.queryByTestId('account-type-description')).toBeNull();
    expect(mockStartSelfTest).not.toHaveBeenCalled();
    expect(mockHasPin).not.toHaveBeenCalled();
    expect(createButton(view)).toBeEnabled();
    await fireEvent.press(createButton(view));
    expect(WalletService.generateWallet).toHaveBeenCalledTimes(1);
    expect(mockPrepareFalcon).not.toHaveBeenCalled();
  });

  it('shows a spinner while the self-test is pending, then enables', async () => {
    const view = await render(<CreateAccountScreen />);
    expect(view.getByLabelText('Account type')).toHaveProp(
      'accessibilityRole',
      'radiogroup'
    );
    expect(view.getByRole('radio', { name: 'Regular account' })).toBeEnabled();
    expect(
      view.getByRole('radio', { name: 'Post-quantum account' })
    ).toBeEnabled();
    expect(mockStartSelfTest).toHaveBeenCalledTimes(1);
    await selectPostQuantum(view);
    expect(view.getByTestId('post-quantum-checking')).toBeTruthy();
    expect(createButton(view)).toHaveProp(
      'accessibilityState',
      expect.objectContaining({
        disabled: true,
        busy: true,
      })
    );
    expect(createButton(view)).toBeDisabled();

    await setReadyState('ready');
    await waitFor(() => expect(createButton(view)).toBeEnabled());
    expect(view.queryByTestId('post-quantum-checking')).toBeNull();
    expect(createButton(view)).toHaveProp(
      'accessibilityState',
      expect.objectContaining({
        disabled: false,
        busy: false,
      })
    );
  });

  it('is disabled with "Set a PIN first" when the wallet has no PIN', async () => {
    mockReadyState = 'ready';
    mockHasPin.mockResolvedValue(false);
    const view = await render(<CreateAccountScreen />);
    await selectPostQuantum(view);
    expect(await view.findByText(POST_QUANTUM_NEEDS_PIN_COPY)).toBeTruthy();
    expect(createButton(view)).toBeDisabled();
    await fireEvent.press(createButton(view));
    expect(mockPrepareFalcon).not.toHaveBeenCalled();
    await fireEvent.press(view.getByTestId('account-type-regular'));
    expect(view.queryByText(POST_QUANTUM_NEEDS_PIN_COPY)).toBeNull();
    expect(createButton(view)).toBeEnabled();
    await fireEvent.press(createButton(view));
    expect(WalletService.generateWallet).toHaveBeenCalledTimes(1);
  });

  it('is disabled with the unavailable copy when the self-test failed', async () => {
    mockReadyState = 'unavailable';
    const view = await render(<CreateAccountScreen />);
    expect(view.queryByText(POST_QUANTUM_UNAVAILABLE_COPY)).toBeNull();
    await selectPostQuantum(view);
    expect(await view.findByText(POST_QUANTUM_UNAVAILABLE_COPY)).toBeTruthy();
    expect(createButton(view)).toBeDisabled();
  });
});

describe('CreateAccountScreen: account type explanation', () => {
  it('defaults to Regular and creates a standard phrase', async () => {
    const view = await render(<CreateAccountScreen />);
    expect(view.getByTestId('account-type-regular')).toHaveProp(
      'accessibilityState',
      expect.objectContaining({
        selected: true,
        disabled: false,
      })
    );
    expect(view.getByTestId('account-type-post-quantum')).toHaveProp(
      'accessibilityState',
      expect.objectContaining({ selected: false, disabled: false })
    );
    expect(view.getByTestId('account-type-description')).toHaveTextContent(
      REGULAR_ACCOUNT_SUMMARY_COPY
    );
    expect(view.queryByTestId('post-quantum-details-toggle')).toBeNull();
    expect(view.queryByTestId('post-quantum-checking')).toBeNull();
    expect(view.getByRole('button', { name: 'Create Account' })).toBeEnabled();
    await fireEvent.press(createButton(view));
    expect(WalletService.generateWallet).toHaveBeenCalledTimes(1);
    expect(mockPrepareFalcon).not.toHaveBeenCalled();
  });

  it('shows the post-quantum summary and expands and hides its limits', async () => {
    const view = await renderReady();
    await selectPostQuantum(view);
    expect(view.getByTestId('account-type-post-quantum')).toHaveProp(
      'accessibilityState',
      expect.objectContaining({ selected: true })
    );
    expect(view.getByTestId('account-type-regular')).toHaveProp(
      'accessibilityState',
      expect.objectContaining({
        selected: false,
      })
    );
    expect(view.getByTestId('account-type-description')).toHaveTextContent(
      POST_QUANTUM_SUMMARY_COPY
    );
    expect(view.queryByText(REGULAR_ACCOUNT_SUMMARY_COPY)).toBeNull();
    expect(view.queryByTestId('post-quantum-limits')).toBeNull();
    expect(view.getByRole('button', { name: 'More details' })).toBeTruthy();
    await fireEvent.press(view.getByTestId('post-quantum-details-toggle'));
    for (const copy of POST_QUANTUM_LIMITS_COPY) {
      expect(view.getByText(copy, { exact: false })).toBeTruthy();
    }
    expect(view.getByTestId('post-quantum-limits')).toHaveTextContent(
      `at least ${FALCON_FEE_MULTIPLIER.toString()}x`,
      { exact: false }
    );
    await fireEvent.press(view.getByRole('button', { name: 'Hide details' }));
    expect(view.queryByTestId('post-quantum-limits')).toBeNull();
    for (const copy of POST_QUANTUM_LIMITS_COPY) {
      expect(view.queryByText(copy, { exact: false })).toBeNull();
    }
  });

  it('never shows the stale sending restriction', async () => {
    const view = await renderReady();
    const staleCopy = /Sending from it isn't available yet/;
    expect(view.queryByText(staleCopy)).toBeNull();
    await selectPostQuantum(view);
    expect(view.queryByText(staleCopy)).toBeNull();
    await fireEvent.press(view.getByTestId('post-quantum-details-toggle'));
    expect(view.queryByText(staleCopy)).toBeNull();
  });
});

describe('CreateAccountScreen: creating a post-quantum account', () => {
  it('prepares without importing, then commits the shown phrase after the quiz', async () => {
    const view = await renderReady();
    await selectPostQuantum(view);
    await fireEvent.press(createButton(view));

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
    await selectPostQuantum(view);
    await fireEvent.press(createButton(view));
    await fireEvent.press(view.getByTestId('backup-continue'));
    expect(view.queryByTestId('backup-verification-skip')).toBeNull();
  });

  it.each(['phrase', 'quiz'])(
    'Keep and Discard at %s store nothing',
    async (step) => {
      const view = await renderReady();
      await selectPostQuantum(view);
      await fireEvent.press(createButton(view));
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
    await selectPostQuantum(view);
    await fireEvent.press(createButton(view));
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
    await selectPostQuantum(view);
    await fireEvent.press(createButton(view));
    await view.findByTestId('mnemonic-display');
    expect(view.getByText(PHRASE_ONLY_NOTE, { exact: false })).toBeTruthy();
  });

  it('the backup step of a standard account does not', async () => {
    const view = await renderReady();
    await fireEvent.press(createButton(view));
    await view.findByTestId('mnemonic-display');
    expect(view.queryByText(PHRASE_ONLY_NOTE, { exact: false })).toBeNull();
  });
});

describe('CreateAccountScreen: one create at a time', () => {
  it('two presses in the same frame create one post-quantum account', async () => {
    const view = await renderReady();
    await selectPostQuantum(view);
    const target = createButton(view);
    await act(async () => {
      fireEvent.press(target);
      fireEvent.press(target);
    });
    await view.findByTestId('mnemonic-display');
    expect(mockPrepareFalcon).toHaveBeenCalledTimes(1);
  });

  it('pins Create above the bar and starts a regular backup with the warning in the scroll', async () => {
    const view = await render(
      <TabBarInsets bottom={34}>
        <CreateAccountScreen />
      </TabBarInsets>
    );
    expectPinnedAction(
      view.getByText(/This will create a completely new account/),
      view.getByTestId('create-account-footer'),
      createButton(view),
      60
    );
    expect(createButton(view)).toBeEnabled();
    await fireEvent.press(createButton(view));
    expect(WalletService.generateWallet).toHaveBeenCalledTimes(1);
    expect(await view.findByTestId('mnemonic-display')).toBeTruthy();
  });

  it('both segments and Create are disabled while a post-quantum create is running', async () => {
    mockReadyState = 'ready';
    const view = await render(
      <TabBarInsets bottom={34}>
        <CreateAccountScreen />
      </TabBarInsets>
    );
    expect(view.getByTestId('create-account-footer')).toContainElement(
      createButton(view)
    );
    expect(createButton(view)).toBeEnabled();
    await selectPostQuantum(view);
    const pending = deferred<{
      account: { id: string; address: string; type: string };
      mnemonic: string;
    }>();
    mockPrepareFalcon.mockReturnValueOnce(pending.promise);
    // Not awaited: the press handler waits on the pending create.
    await act(async () => {
      fireEvent.press(createButton(view));
    });
    expect(createButton(view)).toBeDisabled();
    expect(createButton(view)).toHaveProp(
      'accessibilityState',
      expect.objectContaining({
        disabled: true,
        busy: true,
      })
    );
    expect(view.getByTestId('account-type-regular')).toBeDisabled();
    expect(view.getByTestId('account-type-post-quantum')).toBeDisabled();
    expect(view.getByTestId('post-quantum-checking')).toBeTruthy();
    await fireEvent.press(createButton(view));
    expect(WalletService.generateWallet).not.toHaveBeenCalled();
    expect(mockPrepareFalcon).toHaveBeenCalledTimes(1);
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

  it('switching to Regular and pressing Create in the same frame cannot replace a post-quantum create', async () => {
    const pending = deferred<{
      account: { id: string; address: string; type: string };
      mnemonic: string;
    }>();
    mockPrepareFalcon.mockReturnValueOnce(pending.promise);
    const view = await renderReady();
    await selectPostQuantum(view);
    const target = createButton(view);
    const regular = view.getByTestId('account-type-regular');
    // All presses before any re-render: the controls are still enabled,
    // so only the handler's own guard can stop a second create.
    await act(async () => {
      fireEvent.press(target);
      fireEvent.press(regular);
      fireEvent.press(target);
    });
    expect(WalletService.generateWallet).not.toHaveBeenCalled();
    expect(mockPrepareFalcon).toHaveBeenCalledTimes(1);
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

  it('a failed create enables Create and the segments again', async () => {
    mockPrepareFalcon.mockRejectedValueOnce(new Error('boom'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const view = await renderReady();
    await selectPostQuantum(view);
    await fireEvent.press(createButton(view));
    await waitFor(() => expect(createButton(view)).toBeEnabled());
    expect(view.getByTestId('account-type-regular')).toBeEnabled();
    expect(view.getByTestId('account-type-post-quantum')).toBeEnabled();
  });
});

describe('CreateAccountScreen: the PIN is read again on focus', () => {
  it('setting a PIN elsewhere and coming back enables the option', async () => {
    mockReadyState = 'ready';
    mockHasPin.mockResolvedValue(false);
    const view = await render(<CreateAccountScreen />);
    await selectPostQuantum(view);
    expect(await view.findByText(POST_QUANTUM_NEEDS_PIN_COPY)).toBeTruthy();
    expect(createButton(view)).toBeDisabled();

    mockHasPin.mockResolvedValue(true);
    await focusScreen();
    await waitFor(() => expect(createButton(view)).toBeEnabled());
    expect(view.queryByText(POST_QUANTUM_NEEDS_PIN_COPY)).toBeNull();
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
    await selectPostQuantum(view);
    await fireEvent.press(createButton(view));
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
    await selectPostQuantum(view);
    await fireEvent.press(createButton(view));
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
    await selectPostQuantum(view);
    await fireEvent.press(createButton(view));
    if (step === 'quiz')
      await fireEvent.press(view.getByTestId('backup-continue'));
    await act(() => AppLockSignal.setUnlocked(false));
    await act(() => AppLockSignal.setUnlocked(true));
    expect(view.getByText('Create Account')).toBeTruthy();
    expect(view.getByTestId('account-type-post-quantum')).toHaveProp(
      'accessibilityState',
      expect.objectContaining({ selected: true })
    );
    expect(mockImportFalcon).not.toHaveBeenCalled();
    expect(mockMarkVerified).not.toHaveBeenCalled();
  });
});
