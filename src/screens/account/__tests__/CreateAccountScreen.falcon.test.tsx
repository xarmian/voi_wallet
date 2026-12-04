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

const mockNavigation = {
  getState: jest.fn(() => ({ type: 'stack', index: 0, routes: [] })),
  reset: jest.fn(),
  goBack: jest.fn(),
  navigate: jest.fn(),
};
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: () => {},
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
