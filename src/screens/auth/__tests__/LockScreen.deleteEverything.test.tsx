jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
/**
 * TASK-469: Delete Everything on the lock screen.
 *  - It resolves "Everything is deleted" ONLY after the wipe reports complete.
 *  - A complete wipe sends the root back to Onboarding (the lock screen is an
 *    overlay; the navigator under it still holds the previous wallet's routes).
 *  - An incomplete wipe (any error) shows the plain "didn't finish" message, the
 *    user stays on the screen, nothing is re-routed, and no "deleted" notice shows.
 *
 * SECURITY NOTE: no key material; the wipe is a mocked sink.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

const mockRecheck = jest.fn(async () => {});
const mockWipe = jest.fn();
const mockClearCaches = jest.fn();
const mockShowComplete = jest.fn();
const mockShowIncomplete = jest.fn();
const mockEvents: string[] = [];
const mockToOnboarding = jest.fn(() => {
  mockEvents.push('onboarding');
});

jest.mock('@/services/wipe', () => ({
  wipeAllLocalData: (...args: unknown[]) => mockWipe(...args),
  clearLibraryCaches: (...args: unknown[]) => mockClearCaches(...args),
}));
jest.mock('@/services/wipe/notices', () => ({
  ...jest.requireActual('@/services/wipe/notices'),
  showWipeCompleteNotice: () => {
    mockEvents.push('complete-notice');
    mockShowComplete();
  },
  showWipeIncompleteNotice: (...args: unknown[]) => {
    mockEvents.push('incomplete-notice');
    mockShowIncomplete(...args);
  },
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: { biometricEnabled: false },
    unlock: jest.fn(),
    unlockWithBiometrics: jest.fn(),
    recheckAuthState: () => {
      mockEvents.push('recheck');
      return mockRecheck();
    },
  }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getPinThrottleState: jest.fn(async () => ({
      lockedUntil: null,
      attemptsRemaining: 2,
    })),
    getCredentialSource: jest.fn(async () => 'pin'),
    verifyPin: jest.fn(async () => false),
  },
}));
jest.mock('@react-navigation/native', () => ({
  NavigationContext: require('react').createContext({
    isFocused: () => true,
    addListener: () => () => {},
  }),
  useNavigation: () => ({ isFocused: () => true, addListener: () => () => {} }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));

import LockScreen from '../LockScreen';
import { WipeIncompleteError } from '@/types/wallet';

// Auto-confirm the two confirmation alerts (Reset, then Delete Everything).
const autoConfirm = () =>
  jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    const destructive = buttons?.find((b) => b.style === 'destructive');
    destructive?.onPress?.();
  });

const pressDeleteEverything = async () => {
  const view = await render(
    <LockScreen onEverythingDeleted={mockToOnboarding} />
  );
  await act(async () => {});
  await act(async () => {
    await fireEvent.press(view.getByText('Reset Application'));
  });
  await act(async () => {});
  return view;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockEvents.length = 0;
  mockWipe.mockResolvedValue(undefined);
  mockClearCaches.mockResolvedValue([]);
});
afterEach(() => jest.restoreAllMocks());

test('a complete wipe sends the root to Onboarding, re-checks auth, then shows "Everything is deleted" once', async () => {
  autoConfirm();
  await pressDeleteEverything();
  expect(mockWipe).toHaveBeenCalledTimes(1);
  expect(mockToOnboarding).toHaveBeenCalledTimes(1);
  expect(mockEvents).toEqual(['onboarding', 'recheck', 'complete-notice']);
  expect(mockShowIncomplete).not.toHaveBeenCalled();
});

test.each([
  ['a WipeIncompleteError', new WipeIncompleteError(['voi_wallet_pin'])],
  ['an unexpected error', new Error('boom')],
])(
  'an incomplete wipe (%s) shows the "didn\'t finish" message and never "deleted", re-routes nothing',
  async (_name, error) => {
    autoConfirm();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockWipe.mockRejectedValue(error);
    const view = await pressDeleteEverything();
    expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
    expect(mockShowComplete).not.toHaveBeenCalled();
    expect(mockRecheck).not.toHaveBeenCalled();
    expect(mockToOnboarding).not.toHaveBeenCalled();
    expect(mockEvents).toEqual(['incomplete-notice']);
    // The user stays on the lock screen.
    expect(view.getByText('Reset Application')).toBeTruthy();
  }
);

test('the user can run Delete Everything again after an incomplete wipe', async () => {
  autoConfirm();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockWipe.mockRejectedValueOnce(new WipeIncompleteError(['k']));
  const view = await pressDeleteEverything();
  expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
  await act(async () => {
    await fireEvent.press(view.getByText('Reset Application'));
  });
  await act(async () => {});
  expect(mockWipe).toHaveBeenCalledTimes(2);
  expect(mockShowComplete).toHaveBeenCalledTimes(1);
  expect(mockToOnboarding).toHaveBeenCalledTimes(1);
});

test('the first dialog states what is deleted and what is kept; the final button is still "Delete Everything"', async () => {
  const alertSpy = autoConfirm();
  await pressDeleteEverything();
  expect(alertSpy.mock.calls[0][1]).toBe(
    'This deletes all accounts, keys, contacts, messages and connections from this device. App settings like theme and network are kept.'
  );
  const finalButtons = alertSpy.mock.calls[1][2] ?? [];
  expect(finalButtons.map((b) => b.text)).toContain('Delete Everything');
});

describe('a wipe whose only failure is a library cache (TASK-597)', () => {
  const cacheOnly = () => new WipeIncompleteError(['cache:web-data']);
  const pressAgain = async (view: Awaited<ReturnType<typeof render>>) => {
    await act(async () => {
      await fireEvent.press(view.getByText('Reset Application'));
    });
    await act(async () => {});
  };

  test('the notice is chosen from the error, and the user stays on the lock screen', async () => {
    autoConfirm();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const error = cacheOnly();
    mockWipe.mockRejectedValueOnce(error);
    const view = await pressDeleteEverything();
    expect(mockShowIncomplete).toHaveBeenCalledWith(error);
    expect(mockShowComplete).not.toHaveBeenCalled();
    expect(mockToOnboarding).not.toHaveBeenCalled();
    expect(view.getByText('Reset Application')).toBeTruthy();
  });

  test('Delete Everything again re-runs only the cache step; once it clears, the root goes to Onboarding as on success', async () => {
    autoConfirm();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockWipe.mockRejectedValueOnce(cacheOnly());
    const view = await pressDeleteEverything();
    mockEvents.length = 0;
    await pressAgain(view);
    expect(mockClearCaches).toHaveBeenCalledTimes(1);
    expect(mockWipe).toHaveBeenCalledTimes(1);
    expect(mockEvents).toEqual(['onboarding', 'recheck', 'complete-notice']);
  });

  test('a cache step that still fails shows the cache notice again, re-routes nothing, and the next try is still the cache step only', async () => {
    autoConfirm();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockWipe.mockRejectedValueOnce(cacheOnly());
    mockClearCaches.mockResolvedValueOnce(['cache:http']);
    const view = await pressDeleteEverything();
    await pressAgain(view);
    expect(mockShowIncomplete).toHaveBeenCalledTimes(2);
    const second = mockShowIncomplete.mock.calls[1][0];
    expect(second).toBeInstanceOf(WipeIncompleteError);
    expect((second as WipeIncompleteError).keys).toEqual(['cache:http']);
    expect(mockToOnboarding).not.toHaveBeenCalled();
    expect(mockShowComplete).not.toHaveBeenCalled();
    await pressAgain(view);
    expect(mockClearCaches).toHaveBeenCalledTimes(2);
    expect(mockWipe).toHaveBeenCalledTimes(1);
    expect(mockToOnboarding).toHaveBeenCalledTimes(1);
  });

  test('after a failure outside the caches, Delete Everything again runs the whole wipe', async () => {
    autoConfirm();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockWipe.mockRejectedValueOnce(
      new WipeIncompleteError(['cache:web-data', 'voi_wallet_pin'])
    );
    const view = await pressDeleteEverything();
    await pressAgain(view);
    expect(mockWipe).toHaveBeenCalledTimes(2);
    expect(mockClearCaches).not.toHaveBeenCalled();
  });
});
