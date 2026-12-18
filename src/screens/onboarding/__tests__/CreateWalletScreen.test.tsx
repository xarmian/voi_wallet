// First-wallet creation keeps its phrase until quiz completion and guards
// every exit while SecuritySetup has not committed the account.

import React from 'react';
import { render, fireEvent, act } from '@testing-library/react-native';

const MOCK_MNEMONIC =
  'abandon ability able abandon absent absorb abandon abstract';

jest.mock('@/services/wallet', () => ({
  WalletService: {
    generateWallet: jest.fn(() => ({ mnemonic: MOCK_MNEMONIC })),
  },
}));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: () => null,
  }),
  { virtual: true }
);

jest.mock('@/components/common/NFTBackground', () => {
  const { View } = require('react-native');
  return { NFTBackground: ({ children }: never) => <View>{children}</View> };
});

jest.mock('@/components/common/UniversalHeader', () => {
  const { Text, TouchableOpacity } = require('react-native');
  return {
    __esModule: true,
    default: ({ onBackPress }: { onBackPress: () => void }) => (
      <TouchableOpacity testID="header-back" onPress={onBackPress}>
        <Text>back</Text>
      </TouchableOpacity>
    ),
  };
});

jest.mock('@/components/wallet/MnemonicDisplay', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({
      mnemonic,
      showCopyButton,
    }: {
      mnemonic: string;
      showCopyButton?: boolean;
    }) => (
      <Text
        testID="mnemonic-display"
        accessibilityHint={String(showCopyButton)}
      >
        {mnemonic}
      </Text>
    ),
  };
});

jest.mock('@/components/common/GlassButton', () => {
  const { Text, TouchableOpacity } = require('react-native');
  return {
    GlassButton: ({
      label,
      onPress,
    }: {
      label: string;
      onPress: () => void;
    }) => (
      <TouchableOpacity testID="saved-phrase-button" onPress={onPress}>
        <Text>{label}</Text>
      </TouchableOpacity>
    ),
  };
});

import { Alert } from 'react-native';
import CreateWalletScreen from '../CreateWalletScreen';
import {
  completeQuiz,
  pressWrongQuizOption,
} from '@/__tests__/fixtures/mnemonicQuiz';
import { MAX_MISTAKES } from '@/components/wallet/mnemonicQuiz';
import { getAccountSecret, clearAccountSecret } from '@/utils/accountQRParser';

/**
 * TASK-224: the phrase must never be a route param. Assert the exact param set
 * (an opaque `mnemonicSecretId`, no `mnemonic` key) and that the id resolves,
 * via the in-memory holder, to the phrase that was shown. Clears the entry
 * afterwards, standing in for SecuritySetup's consume/unmount clear.
 */
function expectSecuritySetupHandoff(
  navigate: jest.Mock,
  backupVerified: boolean
): string {
  const calls = navigate.mock.calls;
  const [routeName, params] = calls[calls.length - 1];
  expect(routeName).toBe('SecuritySetup');
  expect(params).toEqual({
    mnemonicSecretId: expect.any(String),
    source: 'create',
    backupVerified,
  });
  expect(params).not.toHaveProperty('mnemonic');
  expect(getAccountSecret(params.mnemonicSecretId)?.mnemonic).toBe(
    MOCK_MNEMONIC
  );
  clearAccountSecret(params.mnemonicSecretId);
  return params.mnemonicSecretId;
}

type Listener = (event: {
  preventDefault: () => void;
  data: { action: { type: string } };
}) => void;

function makeNavigation() {
  const listeners: Record<string, Listener[]> = {};
  return {
    isFocused: jest.fn(() => true),
    navigate: jest.fn(),
    goBack: jest.fn(),
    dispatch: jest.fn(),
    addListener: jest.fn((event: string, cb: Listener) => {
      (listeners[event] ??= []).push(cb);
      return () => {
        listeners[event] = listeners[event].filter((l) => l !== cb);
      };
    }),
    /** Simulate any pop path (swipe-back, hardware back, header back). */
    emitBeforeRemove(): { prevented: boolean; action: { type: string } } {
      let prevented = false;
      const action = { type: 'POP' };
      listeners.beforeRemove?.forEach((cb) =>
        cb({
          preventDefault: () => {
            prevented = true;
          },
          data: { action },
        })
      );
      return { prevented, action };
    },
    hasBeforeRemoveListener: () => (listeners.beforeRemove ?? []).length > 0,
    /** Simulate this screen becoming active again (e.g. back from SecuritySetup). */
    emitFocus(): void {
      listeners.focus?.forEach((cb) => cb(undefined as never));
    },
  };
}

const MOCK_WORDS = MOCK_MNEMONIC.split(' ');

/** Press the button with the given text in the most recent Alert.alert call. */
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
});

describe('CreateWalletScreen — verification carrier (DR-11)', () => {
  it('navigates with backupVerified: true after passing the quiz', async () => {
    const navigation = makeNavigation();
    const screen = await render(
      <CreateWalletScreen navigation={navigation as never} />
    );

    // Step 1: the phrase is shown; there is no direct route onward.
    expect(screen.getByTestId('mnemonic-display')).toHaveTextContent(
      MOCK_MNEMONIC
    );
    expect(navigation.navigate).not.toHaveBeenCalled();

    // Step 2: enter the quiz. The old self-attestation dialog is gone.
    await fireEvent.press(screen.getByTestId('saved-phrase-button'));
    expect(navigation.navigate).not.toHaveBeenCalled();

    // Answer the directed challenge the way a user with a written copy would
    // (TASK-226: there is no "fill any slot from any chip" board any more).
    await completeQuiz(screen, 'create-wallet-verification', MOCK_WORDS);

    expect(navigation.navigate).toHaveBeenCalledTimes(1);
    expectSecuritySetupHandoff(navigation.navigate, true);
  });

  it('offers no Skip control', async () => {
    const navigation = makeNavigation();
    const screen = await render(
      <CreateWalletScreen navigation={navigation as never} />
    );
    await fireEvent.press(screen.getByTestId('saved-phrase-button'));
    expect(screen.queryByTestId('create-wallet-verification-skip')).toBeNull();
  });

  it('never navigates on wrong answers, and sends the user back to the phrase', async () => {
    // TASK-226: a wrong pick is a real failure. Exhausting the mistake budget
    // returns the user to the phrase rather than letting them grind guesses,
    // and nothing is ever marked verified along the way.
    const navigation = makeNavigation();
    const screen = await render(
      <CreateWalletScreen navigation={navigation as never} />
    );

    await fireEvent.press(screen.getByTestId('saved-phrase-button'));
    for (let mistake = 0; mistake <= MAX_MISTAKES; mistake++) {
      await pressWrongQuizOption(
        screen,
        'create-wallet-verification',
        MOCK_WORDS
      );
    }

    expect(navigation.navigate).not.toHaveBeenCalled();
    // Back on the phrase step, with the quiz gone.
    expect(screen.queryByTestId('create-wallet-verification-root')).toBeNull();
    expect(screen.getByTestId('mnemonic-display')).toHaveTextContent(
      MOCK_MNEMONIC
    );

    // ...and the legitimate user can still get through afterwards.
    await fireEvent.press(screen.getByTestId('saved-phrase-button'));
    await completeQuiz(screen, 'create-wallet-verification', MOCK_WORDS);
    expectSecuritySetupHandoff(navigation.navigate, true);
  });
});

describe('CreateWalletScreen — back-path guard (U-10)', () => {
  it('registers a beforeRemove listener so every pop path is covered', async () => {
    const navigation = makeNavigation();
    await render(<CreateWalletScreen navigation={navigation as never} />);

    expect(navigation.hasBeforeRemoveListener()).toBe(true);
  });

  it('blocks a swipe-back / hardware-back and asks for confirmation', async () => {
    const navigation = makeNavigation();
    await render(<CreateWalletScreen navigation={navigation as never} />);

    const { prevented } = navigation.emitBeforeRemove();

    expect(prevented).toBe(true);
    expect(Alert.alert).toHaveBeenCalled();
    expect(navigation.dispatch).not.toHaveBeenCalled();
  });

  it('lets the pop through only after the user confirms', async () => {
    const navigation = makeNavigation();
    await render(<CreateWalletScreen navigation={navigation as never} />);

    const { action } = navigation.emitBeforeRemove();
    await pressAlertButton('Discard');

    expect(navigation.dispatch).toHaveBeenCalledWith(action);
  });

  it('guards a pop past SecuritySetup and clears its secret on discard', async () => {
    const navigation = makeNavigation();
    const screen = await render(
      <CreateWalletScreen navigation={navigation as never} />
    );
    await fireEvent.press(screen.getByTestId('saved-phrase-button'));
    await completeQuiz(screen, 'create-wallet-verification', MOCK_WORDS);
    const id = navigation.navigate.mock.calls[0][1].mnemonicSecretId;
    expect(getAccountSecret(id)?.mnemonic).toBe(MOCK_MNEMONIC);
    expect(navigation.emitBeforeRemove().prevented).toBe(true);
    await pressAlertButton('Keep');
    expect(getAccountSecret(id)?.mnemonic).toBe(MOCK_MNEMONIC);
    navigation.emitBeforeRemove();
    await pressAlertButton('Discard');
    expect(getAccountSecret(id)).toBeUndefined();
  });

  it('keeps the user on screen when the confirmation is cancelled', async () => {
    const navigation = makeNavigation();
    await render(<CreateWalletScreen navigation={navigation as never} />);

    navigation.emitBeforeRemove();
    await pressAlertButton('Keep');

    expect(navigation.dispatch).not.toHaveBeenCalled();
  });

  it('header back returns to the phrase from the quiz instead of leaving', async () => {
    const navigation = makeNavigation();
    const screen = await render(
      <CreateWalletScreen navigation={navigation as never} />
    );

    await fireEvent.press(screen.getByTestId('saved-phrase-button'));
    expect(screen.getByTestId('create-wallet-verification-root')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('header-back'));

    expect(screen.queryByTestId('create-wallet-verification-root')).toBeNull();
    expect(screen.getByTestId('mnemonic-display')).toBeTruthy();
    expect(navigation.goBack).not.toHaveBeenCalled();
  });
});

import { AppLockSignal } from '@/services/secure/appLockState';
import { WalletService } from '@/services/wallet';
it.each(['phrase', 'quiz'])(
  'onboarding lock discards at %s and regenerates only after unlock',
  async (step) => {
    AppLockSignal.setUnlocked(true);
    const navigation = makeNavigation();
    const screen = await render(
      <CreateWalletScreen navigation={navigation as never} />
    );
    if (step === 'quiz')
      await fireEvent.press(screen.getByTestId('saved-phrase-button'));
    const count = jest.mocked(WalletService.generateWallet).mock.calls.length;
    await act(() => AppLockSignal.setUnlocked(false));
    expect(screen.queryByTestId('mnemonic-display')).toBeNull();
    expect(WalletService.generateWallet).toHaveBeenCalledTimes(count);
    await act(() => AppLockSignal.setUnlocked(true));
    expect(screen.getByTestId('mnemonic-display')).toBeTruthy();
    expect(WalletService.generateWallet).toHaveBeenCalledTimes(count + 1);
    expect(navigation.navigate).not.toHaveBeenCalled();
  }
);

it('an unlock under SecuritySetup waits for focus to start a new phrase, so the commit reset is not blocked', async () => {
  AppLockSignal.setUnlocked(true);
  const navigation = makeNavigation();
  const screen = await render(
    <CreateWalletScreen navigation={navigation as never} />
  );
  await fireEvent.press(screen.getByTestId('saved-phrase-button'));
  await completeQuiz(screen, 'create-wallet-verification', MOCK_WORDS);
  expect(navigation.navigate).toHaveBeenCalledWith(
    'SecuritySetup',
    expect.objectContaining({ source: 'create' })
  );
  // SecuritySetup is on top, its import in flight, when a lock lands.
  navigation.isFocused.mockReturnValue(false);
  const count = jest.mocked(WalletService.generateWallet).mock.calls.length;
  await act(() => AppLockSignal.setUnlocked(false));
  await act(() => AppLockSignal.setUnlocked(true));
  expect(WalletService.generateWallet).toHaveBeenCalledTimes(count);
  // The stack reset after that import's commit removes CreateWallet freely.
  expect(navigation.emitBeforeRemove().prevented).toBe(false);

  // Back on this screen instead, the fresh phrase is made then.
  navigation.isFocused.mockReturnValue(true);
  await act(() => navigation.emitFocus());
  expect(WalletService.generateWallet).toHaveBeenCalledTimes(count + 1);
  expect(screen.getByTestId('mnemonic-display')).toBeTruthy();
});

it.each(['phrase', 'quiz'])(
  'onboarding Keep and Discard at %s never hand off a phrase',
  async (step) => {
    const navigation = makeNavigation();
    const screen = await render(
      <CreateWalletScreen navigation={navigation as never} />
    );
    if (step === 'quiz')
      await fireEvent.press(screen.getByTestId('saved-phrase-button'));
    navigation.emitBeforeRemove();
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Discard this account?',
      "Its recovery phrase won't be shown again.",
      expect.any(Array)
    );
    await pressAlertButton('Keep');
    expect(navigation.dispatch).not.toHaveBeenCalled();
    if (step === 'phrase')
      expect(screen.getByTestId('mnemonic-display')).toHaveTextContent(
        MOCK_MNEMONIC
      );
    navigation.emitBeforeRemove();
    await pressAlertButton('Discard');
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
  }
);

it('does not offer copying the uncommitted onboarding phrase', async () => {
  const navigation = makeNavigation();
  const screen = await render(
    <CreateWalletScreen navigation={navigation as never} />
  );
  expect(screen.getByTestId('mnemonic-display').props.accessibilityHint).toBe(
    'false'
  );
});

const mockQuizVerified: { current?: () => void } = {};
jest.mock('@/components/wallet/MnemonicVerification', () => {
  const Actual = jest.requireActual(
    '@/components/wallet/MnemonicVerification'
  ).default;
  return {
    __esModule: true,
    default: (props: { onVerified: () => void }) => {
      mockQuizVerified.current = props.onVerified;
      return <Actual {...props} />;
    },
  };
});
it('a repeated quiz completion hands off one phrase', async () => {
  const navigation = makeNavigation();
  const screen = await render(
    <CreateWalletScreen navigation={navigation as never} />
  );
  await fireEvent.press(screen.getByTestId('saved-phrase-button'));
  const verified = mockQuizVerified.current!;
  await act(() => {
    verified();
    verified();
  });
  expect(navigation.navigate).toHaveBeenCalledTimes(1);
  expectSecuritySetupHandoff(navigation.navigate, true);
});

it('guards the screen on mount', async () => {
  const guard = jest.spyOn(
    jest.requireMock<typeof import('@/hooks/useSecureScreen')>(
      '@/hooks/useSecureScreen'
    ),
    'useSecureScreen'
  );
  try {
    await render(<CreateWalletScreen navigation={makeNavigation() as never} />);
    expect(guard).toHaveBeenCalled();
  } finally {
    guard.mockRestore();
  }
});
