// Standard creation commits only after the quiz, including the no-PIN handoff.
// Services and storage are mocked; the phrase is an inert test fixture.

import React from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';

// The experimental and signer-mode stores persist through AsyncStorage.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const MOCK_MNEMONIC =
  'abandon ability able abandon absent absorb abandon abstract';

// TASK-522: the import's own duplicate check, run before a PIN is set.
const mockAssertNotInWallet = jest.fn(async (_mnemonic: string) => {});
jest.mock('@/services/wallet', () => ({
  WalletService: {
    generateWallet: jest.fn(() => ({ mnemonic: MOCK_MNEMONIC })),
    assertMnemonicNotInWalletStrict: (mnemonic: string) =>
      mockAssertNotInWallet(mnemonic),
  },
}));

const mockImportAccount = jest.fn(async () => ({ id: 'new-account-id' }));
const mockSetActiveAccount = jest.fn(async () => {});

// TASK-586: two accounts, one already named "Account 3", so the blank-name
// default must step past 3.
const mockWallet = {
  accounts: [{ label: 'Main Account' }, { label: 'Account 3' }],
};
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({
      importAccount: mockImportAccount,
      setActiveAccount: mockSetActiveAccount,
      wallet: mockWallet,
    }),
}));

const mockNavigation =
  require('@/__tests__/fixtures/createNavigation').createNavigation();

const mockHasPin = jest.fn(async () => true);
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: { hasPin: () => mockHasPin() },
}));

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: () => {},
}));

jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: () => null,
  }),
  { virtual: true }
);

jest.mock('@/components/wallet/MnemonicDisplay', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ mnemonic }: { mnemonic: string }) => (
      <Text testID="mnemonic-display">{mnemonic}</Text>
    ),
  };
});

import { Alert, StyleSheet } from 'react-native';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import { tabBarHeight } from '@/components/navigation/tabBarGeometry';
import CreateAccountScreen from '../CreateAccountScreen';
import { completeQuiz } from '@/__tests__/fixtures/mnemonicQuiz';
import * as accountQRParser from '@/utils/accountQRParser';
import {
  clearAllAccountSecrets,
  getAccountSecret,
} from '@/utils/accountQRParser';

const MOCK_WORDS = MOCK_MNEMONIC.split(' ');

async function pressAlertButton(label: string) {
  const spy = Alert.alert as unknown as jest.Mock;
  const calls = spy.mock.calls;
  const buttons = calls[calls.length - 1][2] as {
    text: string;
    onPress?: () => void;
  }[];
  const button = buttons.find((b) => b.text === label);
  expect(button).toBeDefined();
  await act(() => {
    button!.onPress?.();
  });
}

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  mockHasPin.mockReset().mockResolvedValue(true);
  mockAssertNotInWallet.mockReset().mockResolvedValue(undefined);
  clearAllAccountSecrets();
});

/** Generate the account and advance to the backup step. */
async function renderAtBackupStep() {
  const screen = await render(<CreateAccountScreen />);
  await fireEvent.press(screen.getByText('Create Account'));
  return screen;
}

describe('CreateAccountScreen — quiz enabled (DR-2)', () => {
  it('routes the "saved it" button into the quiz instead of importing', async () => {
    const screen = await renderAtBackupStep();

    await fireEvent.press(screen.getByTestId('backup-continue'));

    // The quiz is on screen and nothing has been imported yet.
    expect(screen.getByTestId('backup-verification-root')).toBeTruthy();
    expect(mockImportAccount).not.toHaveBeenCalled();
  });
});

describe('CreateAccountScreen — inside the tabs', () => {
  it('scrolls the phrase and the quiz clear of the tab bar', async () => {
    const screen = await render(
      <TabBarInsets bottom={34}>
        <CreateAccountScreen />
      </TabBarInsets>
    );
    const expectClearOfBar = () => {
      const [scroller] = screen.container.queryAll(
        (node) => node.type === ('RCTScrollView' as never)
      );
      const { paddingBottom } = StyleSheet.flatten(
        scroller.props.contentContainerStyle
      );
      expect(paddingBottom).toBeGreaterThan(tabBarHeight(34));
    };

    await fireEvent.press(screen.getByText('Create Account'));
    expect(screen.getByTestId('mnemonic-display')).toBeTruthy();
    expectClearOfBar();

    await fireEvent.press(screen.getByTestId('backup-continue'));
    expect(screen.getByTestId('backup-verification-root')).toBeTruthy();
    expectClearOfBar();
  });
});

describe('CreateAccountScreen — backupVerified carrier (DR-11)', () => {
  it('imports with backupVerified: true after the quiz passes', async () => {
    const screen = await renderAtBackupStep();
    await fireEvent.press(screen.getByTestId('backup-continue'));

    await completeQuiz(screen, 'backup-verification', MOCK_WORDS);

    // Success is confirmed through an alert before the import runs.
    await pressAlertButton('Continue');

    await waitFor(() => expect(mockImportAccount).toHaveBeenCalledTimes(1));
    expect(mockImportAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        mnemonic: MOCK_MNEMONIC,
        backupVerified: true,
      })
    );
  });

  it('offers no Skip control in the quiz', async () => {
    const screen = await renderAtBackupStep();
    await fireEvent.press(screen.getByTestId('backup-continue'));
    expect(screen.queryByTestId('backup-verification-skip')).toBeNull();
  });
});

describe('CreateAccountScreen — a wallet with no PIN (TASK-522)', () => {
  it('routes to SecuritySetup with only a secret id and stores nothing', async () => {
    mockHasPin.mockResolvedValue(false);
    const screen = await renderAtBackupStep();
    await fireEvent.press(screen.getByTestId('backup-continue'));
    await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');

    await waitFor(() =>
      expect(mockNavigation.navigate).toHaveBeenCalledTimes(1)
    );
    const [route, params] = mockNavigation.navigate.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(route).toBe('SecuritySetup');
    expect(params).toEqual({
      source: 'create',
      addingAccount: true,
      backupVerified: true,
      mnemonicSecretId: expect.any(String),
    });
    expect(JSON.stringify(params)).not.toContain(MOCK_WORDS[0]);
    expect(getAccountSecret(params.mnemonicSecretId as string)?.mnemonic).toBe(
      MOCK_MNEMONIC
    );
    expect(mockImportAccount).not.toHaveBeenCalled();
    expect(mockSetActiveAccount).not.toHaveBeenCalled();
  });

  it('runs the duplicate check on the phrase before routing', async () => {
    mockHasPin.mockResolvedValue(false);
    const screen = await renderAtBackupStep();
    await fireEvent.press(screen.getByTestId('backup-continue'));
    await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');

    await waitFor(() =>
      expect(mockNavigation.navigate).toHaveBeenCalledTimes(1)
    );
    expect(mockAssertNotInWallet).toHaveBeenCalledTimes(1);
    expect(mockAssertNotInWallet).toHaveBeenCalledWith(MOCK_MNEMONIC);
  });

  it('a phrase already in the wallet shows the create error, routes nowhere and sets no PIN', async () => {
    mockHasPin.mockResolvedValue(false);
    mockAssertNotInWallet.mockRejectedValue(
      new Error('Account already exists in wallet')
    );
    const store = jest.spyOn(accountQRParser, 'storeMnemonicSecret');
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const screen = await renderAtBackupStep();
    await fireEvent.press(screen.getByTestId('backup-continue'));
    await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');

    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith(
        'Error',
        'Failed to create new account',
        expect.any(Array)
      )
    );
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(mockImportAccount).not.toHaveBeenCalled();
  });

  it('with a PIN imports directly, as before', async () => {
    const screen = await renderAtBackupStep();
    await fireEvent.press(screen.getByTestId('backup-continue'));
    await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');

    await waitFor(() => expect(mockImportAccount).toHaveBeenCalledTimes(1));
    expect(mockHasPin).toHaveBeenCalledTimes(1);
    expect(mockAssertNotInWallet).not.toHaveBeenCalled();
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it('a failed PIN read alerts, routes nowhere and imports nothing', async () => {
    mockHasPin.mockRejectedValue(new Error('keychain unavailable'));
    const screen = await renderAtBackupStep();
    await fireEvent.press(screen.getByTestId('backup-continue'));
    await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');

    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith(
        'Error',
        'Failed to create new account',
        expect.any(Array)
      )
    );
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(mockImportAccount).not.toHaveBeenCalled();
  });
});

import { AppLockSignal } from '@/services/secure/appLockState';
import { UserActivitySignal } from '@/services/secure/userActivity';

describe('standard create draft lifetime', () => {
  it.each(['phrase', 'quiz', 'security'])(
    'Keep and Discard at %s never import',
    async (step) => {
      mockHasPin.mockResolvedValue(false);
      const holder = jest.spyOn(accountQRParser, 'storeMnemonicSecret');
      const screen = await renderAtBackupStep();
      if (step !== 'phrase')
        await fireEvent.press(screen.getByTestId('backup-continue'));
      if (step === 'security') {
        await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
        await pressAlertButton('Continue');
      } else expect(holder).not.toHaveBeenCalled();
      const event = mockNavigation.remove();
      expect(event.preventDefault).toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenLastCalledWith(
        'Discard this account?',
        "Its recovery phrase won't be shown again.",
        expect.any(Array)
      );
      await pressAlertButton('Keep');
      expect(mockNavigation.dispatch).not.toHaveBeenCalled();
      if (step === 'phrase')
        expect(screen.getByTestId('mnemonic-display')).toHaveTextContent(
          MOCK_MNEMONIC
        );
      mockNavigation.remove();
      await pressAlertButton('Discard');
      expect(mockNavigation.dispatch).toHaveBeenCalledWith(event.data.action);
      expect(mockImportAccount).not.toHaveBeenCalled();
      expect(mockWallet.accounts).toEqual([
        { label: 'Main Account' },
        { label: 'Account 3' },
      ]);
      if (step === 'security')
        expect(
          getAccountSecret(
            mockNavigation.navigate.mock.calls[0][1].mnemonicSecretId
          )
        ).toBeUndefined();
    }
  );

  it('Retry commits the displayed phrase once despite double confirmation', async () => {
    mockImportAccount.mockRejectedValueOnce(new Error('write failed'));
    const screen = await renderAtBackupStep();
    const shown = screen.getByTestId('mnemonic-display').props.children;
    await fireEvent.press(screen.getByTestId('backup-continue'));
    await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
    const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)[2];
    await act(async () => {
      buttons[0].onPress();
      buttons[0].onPress();
    });
    expect(mockImportAccount).toHaveBeenCalledTimes(1);
    const retry = (Alert.alert as jest.Mock).mock.calls
      .at(-1)[2]
      .find((b: any) => b.text === 'Retry');
    expect(retry).toBeDefined();
    const event = mockNavigation.remove();
    expect(event.preventDefault).toHaveBeenCalled();
    await pressAlertButton('Keep');
    await act(async () => {
      retry.onPress();
      retry.onPress();
    });
    expect(mockImportAccount).toHaveBeenLastCalledWith(
      expect.objectContaining({ mnemonic: shown, backupVerified: true })
    );
    expect(mockImportAccount).toHaveBeenCalledTimes(2);
  });

  it.each(['phrase', 'quiz'])(
    'lock drops the %s draft and unlock restarts',
    async (step) => {
      AppLockSignal.setUnlocked(true);
      const screen = await renderAtBackupStep();
      if (step === 'quiz')
        await fireEvent.press(screen.getByTestId('backup-continue'));
      await act(() => AppLockSignal.setUnlocked(false));
      await act(() => AppLockSignal.setUnlocked(true));
      expect(screen.getByText('Create Account')).toBeTruthy();
      expect(screen.queryByTestId('mnemonic-display')).toBeNull();
      expect(mockImportAccount).not.toHaveBeenCalled();
    }
  );

  it('a write that a lock overtook does not mark the next draft committed', async () => {
    AppLockSignal.setUnlocked(true);
    let finishImport: (value: { id: string }) => void = () => {};
    mockImportAccount.mockReturnValueOnce(
      new Promise((resolve) => {
        finishImport = resolve;
      })
    );
    const screen = await renderAtBackupStep();
    await fireEvent.press(screen.getByTestId('backup-continue'));
    await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
    await pressAlertButton('Continue');
    await waitFor(() => expect(mockImportAccount).toHaveBeenCalledTimes(1));

    await act(() => AppLockSignal.setUnlocked(false));
    await act(() => AppLockSignal.setUnlocked(true));
    await fireEvent.press(screen.getByText('Create Account'));
    await act(async () => {
      finishImport({ id: 'stored-before-lock' });
    });

    expect(Alert.alert).not.toHaveBeenCalledWith(
      'Success',
      expect.anything(),
      expect.anything()
    );
    // The new phrase is still an uncommitted draft: leaving asks first.
    const event = mockNavigation.remove();
    expect(event.preventDefault).toHaveBeenCalled();
  });
});

it('a touch on the phrase step counts as activity for the auto-lock', async () => {
  const report = jest.spyOn(UserActivitySignal, 'report');
  const screen = await renderAtBackupStep();
  await fireEvent(screen.getByTestId('mnemonic-display'), 'touchStart');
  expect(report).toHaveBeenCalled();
});

it('returning to the screen during a write keeps the exit blocked until it settles', async () => {
  let finishImport: (value: { id: string }) => void = () => {};
  mockImportAccount.mockReturnValueOnce(
    new Promise((resolve) => {
      finishImport = resolve;
    })
  );
  const screen = await renderAtBackupStep();
  await fireEvent.press(screen.getByTestId('backup-continue'));
  await completeQuiz(screen, 'backup-verification', MOCK_WORDS);
  await pressAlertButton('Continue');
  await waitFor(() => expect(mockImportAccount).toHaveBeenCalledTimes(1));
  (Alert.alert as jest.Mock).mockClear();

  await act(() => mockNavigation.focus());
  const event = mockNavigation.remove();
  expect(event.preventDefault).toHaveBeenCalled();
  // In flight: no discard question, no exit.
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  await act(async () => {
    finishImport({ id: 'stored' });
  });
});

it('guards the screen on mount', async () => {
  const guard = jest.spyOn(
    jest.requireMock<typeof import('@/hooks/useSecureScreen')>(
      '@/hooks/useSecureScreen'
    ),
    'useSecureScreen'
  );
  try {
    await render(<CreateAccountScreen />);
    expect(guard).toHaveBeenCalled();
  } finally {
    guard.mockRestore();
  }
});
