jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
/**
 * TASK-629: the credential kind (PIN keypad or passphrase field) is read on
 * mount, and that read can throw (read error or timeout). A throw must not pin
 * the screen to the default kind: the read is repeated on focus, on AppState
 * 'active' and after a refused entry, and a refusal caused by the wrong kind
 * (or an unreadable one) says so instead of "Incorrect <secret>, N attempts
 * remaining" with an unchanged count. Whether the entry was counted is read from
 * the throttle (before and after the entry), not only from the kind re-read.
 */
import React from 'react';
import { Alert, AppState, type AppStateStatus } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

let mockFocused = true;
const mockFocusListeners = new Set<() => void>();
const mockBlurListeners = new Set<() => void>();
const mockNavigation = {
  isFocused: () => mockFocused,
  addListener: (event: string, listener: () => void) => {
    const listeners =
      event === 'focus' ? mockFocusListeners : mockBlurListeners;
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
const mockUnlock = jest.fn();
const mockConsumeRefusal = jest.fn();
const mockGetThrottle = jest.fn();
const mockGetCredentialSource = jest.fn();
const mockHaptic = jest.fn();

jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: { biometricEnabled: false },
    unlock: (...args: unknown[]) => mockUnlock(...args),
    unlockWithBiometrics: jest.fn(),
    recheckAuthState: jest.fn(),
    consumeUnlockRefusal: () => mockConsumeRefusal(),
  }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getPinThrottleState: (...args: unknown[]) => mockGetThrottle(...args),
    getCredentialSource: (...args: unknown[]) =>
      mockGetCredentialSource(...args),
    // The same predicate the store applies: a PIN is 6 digits, a passphrase is
    // at least 12 characters.
    isSecretFormatValid: (secret: string, kind: 'pin' | 'passphrase') =>
      kind === 'passphrase' ? secret.length >= 12 : /^\d{6}$/.test(secret),
  },
}));
jest.mock('@/services/wipe', () => ({ wipeAllLocalData: jest.fn() }));
jest.mock('@/services/wipe/notices', () => ({
  showWipeCompleteNotice: jest.fn(),
  showWipeIncompleteNotice: jest.fn(),
}));
jest.mock('@react-navigation/native', () => ({
  NavigationContext: require('react').createContext({
    isFocused: () => mockNavigation.isFocused(),
    addListener: (event: string, listener: () => void) =>
      mockNavigation.addListener(event, listener),
  }),
  useNavigation: () => mockNavigation,
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) }),
  useThemeColors: () => require('@/constants/themes').lightTheme.colors,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/utils/haptics', () => ({
  hapticNotify: (...args: unknown[]) => mockHaptic(...args),
}));

import LockScreen from '../LockScreen';

const PASSPHRASE_PLACEHOLDER = 'Enter your passphrase';
const PASSPHRASE = 'correct horse battery';
const UNREADABLE_MESSAGE =
  "The wallet couldn't read its stored PIN or passphrase. Try again in a moment. If this keeps happening, close and reopen the app.";

let appStateListeners: Set<(state: AppStateStatus) => void>;
let alertSpy: jest.SpyInstance;

const settle = async () => {
  await act(async () => {});
};

const fireFocus = async () => {
  await act(async () => {
    mockFocusListeners.forEach((listener) => listener());
  });
};

const fireAppState = async (state: AppStateStatus) => {
  await act(async () => {
    [...appStateListeners].forEach((listener) => listener(state));
  });
};

const renderScreen = async () => {
  const view = await render(<LockScreen />);
  await settle();
  return view;
};

const pressPinDigits = async (view: Awaited<ReturnType<typeof render>>) => {
  for (const digit of ['1', '2', '3', '4', '5', '6']) {
    await act(async () => {
      await fireEvent.press(view.getByText(digit));
    });
  }
  await settle();
};

const submitPassphrase = async (
  view: Awaited<ReturnType<typeof render>>,
  entry: string = PASSPHRASE
) => {
  await act(async () => {
    await fireEvent.changeText(
      view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER),
      entry
    );
  });
  await act(async () => {
    await fireEvent.press(view.getByText('Unlock'));
  });
  await settle();
};

// The throttle reads in order: the mount hydration, the baseline taken before
// the entry is submitted, then the read after the refusal.
const throttleReads = (...attempts: (number | Error)[]) => {
  for (const reading of attempts) {
    if (reading instanceof Error) {
      mockGetThrottle.mockRejectedValueOnce(reading);
    } else {
      mockGetThrottle.mockResolvedValueOnce({
        lockedUntil: null,
        attemptsRemaining: reading,
      });
    }
  }
};

const alertTitles = () => alertSpy.mock.calls.map((call) => call[0] as string);
const alertTexts = () =>
  alertSpy.mock.calls.map((call) => `${call[0]}\n${call[1]}`);

beforeEach(() => {
  mockFocused = true;
  mockFocusListeners.clear();
  mockBlurListeners.clear();
  appStateListeners = new Set();
  jest.clearAllMocks();
  mockUnlock.mockReset().mockResolvedValue(false);
  mockConsumeRefusal.mockReset().mockReturnValue(null);
  mockGetThrottle.mockReset().mockResolvedValue({
    lockedUntil: null,
    attemptsRemaining: 4,
  });
  mockGetCredentialSource.mockReset().mockResolvedValue('pin');
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    value: 'active',
    writable: true,
  });
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, listener) => {
      appStateListeners.add(listener);
      return { remove: () => appStateListeners.delete(listener) };
    });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('T1: a focus event re-reads the kind after the mount read threw, and shows the passphrase field', async () => {
  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();
  expect(view.queryByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeNull();
  expect(view.getByText('1')).toBeTruthy();
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);

  mockGetCredentialSource.mockResolvedValueOnce('passphrase');
  await fireFocus();

  expect(mockGetCredentialSource).toHaveBeenCalledTimes(2);
  expect(view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeTruthy();
  expect(view.queryByText('1')).toBeNull();
});

test('T1b: AppState "active" re-reads the kind after the mount read threw, and ignores other states', async () => {
  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();
  expect(view.queryByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeNull();

  mockGetCredentialSource.mockResolvedValueOnce('passphrase');
  await fireAppState('inactive');
  await fireAppState('background');
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);

  await fireAppState('active');
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(2);
  expect(view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeTruthy();
});

test('T2: a wrong-kind entry while the kind was unknown switches the input and says so', async () => {
  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();

  mockGetCredentialSource.mockResolvedValueOnce('passphrase');
  await pressPinDigits(view);

  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(mockUnlock.mock.calls[0][0]).toBe('123456');
  expect(view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeTruthy();
  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    'Use Your Passphrase',
    'This wallet unlocks with a passphrase.',
    undefined
  );
  expect(alertTitles().some((title) => title.startsWith('Incorrect'))).toBe(
    false
  );
});

test('T2b: a passphrase typed while the screen showed the passphrase field switches to the keypad when the wallet now uses a PIN', async () => {
  mockGetCredentialSource.mockResolvedValueOnce('passphrase');
  const view = await renderScreen();
  expect(view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeTruthy();

  mockGetCredentialSource.mockResolvedValueOnce('pin');
  await submitPassphrase(view);

  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(mockUnlock.mock.calls[0][0]).toBe(PASSPHRASE);
  expect(view.queryByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeNull();
  expect(view.getByText('1')).toBeTruthy();
  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    'Use Your PIN',
    'This wallet unlocks with a 6-digit PIN.',
    undefined
  );
});

test('T3: a refusal while the kind cannot be read says so, with no attempts-remaining line', async () => {
  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();

  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  await pressPinDigits(view);

  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    "Couldn't Unlock",
    UNREADABLE_MESSAGE,
    undefined
  );
  expect(alertTexts().join('\n')).not.toMatch(/attempts? remaining/);
  expect(alertTitles().some((title) => title.startsWith('Incorrect'))).toBe(
    false
  );
  // Still the keypad: nothing proved the kind.
  expect(view.getByText('1')).toBeTruthy();
});

test('T4: a wrong PIN on a known PIN wallet still shows Incorrect PIN with the attempts remaining (regression)', async () => {
  throttleReads(5, 5, 4);
  const view = await renderScreen();

  await pressPinDigits(view);

  expect(mockGetCredentialSource).toHaveBeenCalledTimes(2);
  // Whether the entry was counted is inferred from the reads around unlock:
  // the baseline (second read) must come before it, the after-read after it.
  expect(mockGetThrottle).toHaveBeenCalledTimes(3);
  expect(mockUnlock).toHaveBeenCalledTimes(1);
  const [, baselineOrder, afterOrder] =
    mockGetThrottle.mock.invocationCallOrder;
  const unlockOrder = mockUnlock.mock.invocationCallOrder[0];
  expect(baselineOrder).toBeLessThan(unlockOrder);
  expect(afterOrder).toBeGreaterThan(unlockOrder);
  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    'Incorrect PIN',
    '4 attempts remaining',
    undefined
  );
  expect(mockHaptic).toHaveBeenCalledWith('error');
});

test('T5: a lockout wins over an unreadable kind: Too Many Attempts only', async () => {
  throttleReads(5, 5);
  mockGetThrottle.mockResolvedValue({
    lockedUntil: Date.now() + 60_000,
    attemptsRemaining: 0,
  });
  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();

  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  await pressPinDigits(view);

  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertTitles()).toEqual(['Too Many Attempts']);
});

test('T6: a refusal for a pending wipe shows nothing and does not read the kind again (regression)', async () => {
  mockConsumeRefusal.mockReturnValue('wipe_pending');
  const view = await renderScreen();
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);

  await pressPinDigits(view);

  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(alertSpy).not.toHaveBeenCalled();
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);
  // The mount hydration and the baseline taken before the entry; none after
  // the refusal.
  expect(mockGetThrottle).toHaveBeenCalledTimes(2);
  expect(mockHaptic).not.toHaveBeenCalledWith('error');
});

test('T7: once the kind is known, focus and AppState "active" do not read it again', async () => {
  mockGetCredentialSource.mockResolvedValueOnce('passphrase');
  const view = await renderScreen();
  expect(view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeTruthy();
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);

  await fireFocus();
  await fireAppState('active');

  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);
  expect(appStateListeners.size).toBe(0);
});

test('T8: a "no credential" answer counts as known, and keeps the displayed kind', async () => {
  mockGetCredentialSource.mockResolvedValueOnce(null);
  const view = await renderScreen();

  await fireFocus();
  await fireAppState('active');

  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);
  expect(view.getByText('1')).toBeTruthy();
});

test('T9: a read already in flight is shared, not repeated', async () => {
  let finishFirst!: (source: 'passphrase') => void;
  mockGetCredentialSource.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishFirst = resolve;
      })
  );
  const view = await renderScreen();
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);

  await fireFocus();
  await fireAppState('active');
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);

  await act(async () => {
    finishFirst('passphrase');
  });
  expect(view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeTruthy();
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(1);
});

test('T10: a successful read that changes the kind clears a half-typed entry', async () => {
  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();
  for (const digit of ['1', '2', '3']) {
    await act(async () => {
      await fireEvent.press(view.getByText(digit));
    });
  }

  mockGetCredentialSource.mockResolvedValueOnce('passphrase');
  await fireFocus();

  const field = view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER);
  expect(field.props.value).toBe('');
  expect(mockUnlock).not.toHaveBeenCalled();
});

test('T11: a re-read that resolves after the screen unmounted shows no alert, and the hook leaves no listeners behind', async () => {
  let finishReread!: (source: 'passphrase') => void;
  // The mount read rejects, so the kind is unknown and the hook's focus and
  // AppState listeners are live until the screen unmounts.
  mockGetCredentialSource.mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();
  expect(appStateListeners.size).toBeGreaterThan(0);
  expect(mockFocusListeners.size).toBeGreaterThan(0);
  mockGetCredentialSource.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishReread = resolve;
      })
  );
  await pressPinDigits(view);
  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(2);

  await view.unmount();
  await act(async () => {
    finishReread('passphrase');
  });

  expect(alertSpy).not.toHaveBeenCalled();
  expect(appStateListeners.size).toBe(0);
  expect(mockFocusListeners.size).toBe(0);
});

test('T12: a refusal that was not counted, with no credential read back, says "Couldn\'t Unlock"', async () => {
  throttleReads(5, 5, 5);
  mockGetCredentialSource
    .mockResolvedValueOnce('pin')
    .mockResolvedValueOnce(null);
  const view = await renderScreen();

  await pressPinDigits(view);

  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    "Couldn't Unlock",
    UNREADABLE_MESSAGE,
    undefined
  );
  expect(alertTitles().some((title) => title.startsWith('Incorrect'))).toBe(
    false
  );
});

test('T13: a refusal that was not counted says "Couldn\'t Unlock" even when the store has recovered by the re-read', async () => {
  throttleReads(5, 5, 5);
  mockGetCredentialSource
    .mockResolvedValueOnce('pin')
    .mockResolvedValueOnce('pin');
  const view = await renderScreen();

  await pressPinDigits(view);

  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    "Couldn't Unlock",
    UNREADABLE_MESSAGE,
    undefined
  );
});

test('T14: a counted wrong PIN stays "Incorrect PIN" when only the re-read fails', async () => {
  throttleReads(5, 5, 4);
  mockGetCredentialSource
    .mockResolvedValueOnce('pin')
    .mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();

  await pressPinDigits(view);

  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    'Incorrect PIN',
    '4 attempts remaining',
    undefined
  );
  expect(alertTexts().join('\n')).not.toMatch(/Couldn't Unlock/);
});

test('T15: a counted entry that switches the input still reports the attempts, named for the stored kind', async () => {
  throttleReads(5, 5, 4);
  mockGetCredentialSource
    .mockResolvedValueOnce('passphrase')
    .mockResolvedValueOnce('pin');
  const view = await renderScreen();
  expect(view.getByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeTruthy();

  await submitPassphrase(view, '123456');

  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(mockUnlock.mock.calls[0][0]).toBe('123456');
  expect(view.queryByPlaceholderText(PASSPHRASE_PLACEHOLDER)).toBeNull();
  expect(view.getByText('1')).toBeTruthy();
  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    'Incorrect PIN',
    '4 attempts remaining',
    undefined
  );
  expect(alertTitles()).not.toContain('Use Your PIN');
});

test('T16: a re-read that rejects after the screen unmounted shows no alert', async () => {
  let failReread!: (error: Error) => void;
  const view = await renderScreen();
  mockGetCredentialSource.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        failReread = reject;
      })
  );
  await pressPinDigits(view);
  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(2);

  await view.unmount();
  await act(async () => {
    failReread(new Error('read timeout'));
  });

  expect(alertSpy).not.toHaveBeenCalled();
});

test('T17: losing focus while the re-read is pending shows no alert', async () => {
  let finishReread!: (source: 'pin') => void;
  const view = await renderScreen();
  mockGetCredentialSource.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishReread = resolve;
      })
  );
  await pressPinDigits(view);
  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(mockGetCredentialSource).toHaveBeenCalledTimes(2);

  mockFocused = false;
  await act(async () => {
    finishReread('pin');
  });

  expect(alertSpy).not.toHaveBeenCalled();
});

test('T18: an uncounted passphrase shorter than the minimum is still "Incorrect passphrase"', async () => {
  throttleReads(5, 5, 5);
  mockGetCredentialSource.mockResolvedValue('passphrase');
  const view = await renderScreen();

  await submitPassphrase(view, 'abcd1234');

  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    'Incorrect passphrase',
    '5 attempts remaining',
    undefined
  );
});

test('T19: with no baseline, an unreadable re-read says "Couldn\'t Unlock"', async () => {
  throttleReads(5, new Error('throttle read failed'), 4);
  mockGetCredentialSource
    .mockResolvedValueOnce('pin')
    .mockRejectedValueOnce(new Error('read timeout'));
  const view = await renderScreen();

  await pressPinDigits(view);

  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    "Couldn't Unlock",
    UNREADABLE_MESSAGE,
    undefined
  );
});

test('T19b: with no baseline, a re-read that returns the same kind keeps "Incorrect PIN"', async () => {
  throttleReads(5, new Error('throttle read failed'), 4);
  mockGetCredentialSource.mockResolvedValue('pin');
  const view = await renderScreen();

  await pressPinDigits(view);

  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledTimes(1);
  expect(alertSpy).toHaveBeenCalledWith(
    'Incorrect PIN',
    '4 attempts remaining',
    undefined
  );
});
