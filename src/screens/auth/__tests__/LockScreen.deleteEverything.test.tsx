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
 *  - TASK-597: a wipe that left only library caches (WipeCachesIncompleteError)
 *    goes on to Onboarding as success does, with the caches notice instead.
 *  - TASK-593: a wipe still running at the screen deadline shows the incomplete
 *    notice, and the screen keeps following that same wipe. The latest press
 *    (claimWipeOutcome) owns the outcome of a wipe several callers share: an
 *    owner reports it, mounted or not (an unmounted owner re-checks and shows
 *    the notice, without navigating), and a press that lost ownership to a
 *    later press, here or on the recovery screen, reports nothing.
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
  useThemeColors: () => require('@/constants/themes').lightTheme.colors,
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
import {
  WIPE_INCOMPLETE_NOTICE,
  wipeIncompleteNotice,
} from '@/services/wipe/notices';
import {
  StepTimeoutError,
  WIPE_SCREEN_DEADLINE_MS,
} from '@/services/wipe/deadline';
import { claimWipeOutcome } from '@/services/wipe/outcomeOwner';
import { WipeCachesIncompleteError, WipeIncompleteError } from '@/types/wallet';
import {
  installCoveredAlerts,
  resetCoveredAlertsForTests,
} from '@/utils/coveredAlerts';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';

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

test('both dialogs show and their buttons work while the lock cover is up', async () => {
  const native = autoConfirm();
  installCoveredAlerts();
  setCovered(true);
  try {
    await pressDeleteEverything();
    expect(native.mock.calls.map(([title]) => title)).toEqual([
      'Reset Application',
      'Final Confirmation',
    ]);
    expect(mockWipe).toHaveBeenCalledTimes(1);
  } finally {
    resetCoveredAlertsForTests();
    resetCoverForTests();
  }
});

describe('a wipe whose only failure is a library cache (TASK-597)', () => {
  const cacheOnly = () => new WipeCachesIncompleteError(['cache:web-data']);
  const pressAgain = async (view: Awaited<ReturnType<typeof render>>) => {
    await act(async () => {
      await fireEvent.press(view.getByText('Reset Application'));
    });
    await act(async () => {});
  };

  test('routes to Onboarding as success does, in the same order, with the caches notice and never the complete notice', async () => {
    autoConfirm();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const error = cacheOnly();
    mockWipe.mockRejectedValueOnce(error);
    await pressDeleteEverything();
    expect(mockToOnboarding).toHaveBeenCalledTimes(1);
    expect(mockEvents).toEqual(['onboarding', 'recheck', 'incomplete-notice']);
    expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
    expect(mockShowIncomplete).toHaveBeenCalledWith(error);
    expect(mockShowComplete).not.toHaveBeenCalled();
    // The wipe already cleared its request; nothing re-runs the cache step.
    expect(mockClearCaches).not.toHaveBeenCalled();
  });

  test.each([
    [
      'a key alongside a cache',
      () => new WipeIncompleteError(['cache:web-data', 'voi_wallet_pin']),
    ],
    [
      'a storage key that only looks like a cache name',
      () => new WipeIncompleteError(['cache:collide']),
    ],
  ])(
    'a failure outside the caches (%s) keeps the user on the lock screen with the generic notice, and Delete Everything again runs the whole wipe',
    async (_what, makeError) => {
      autoConfirm();
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const error = makeError();
      mockWipe.mockRejectedValueOnce(error);
      const view = await pressDeleteEverything();
      expect(mockEvents).toEqual(['incomplete-notice']);
      expect(mockShowIncomplete).toHaveBeenCalledWith(error);
      expect(wipeIncompleteNotice(error)).toEqual(WIPE_INCOMPLETE_NOTICE);
      expect(mockToOnboarding).not.toHaveBeenCalled();
      expect(mockRecheck).not.toHaveBeenCalled();
      expect(view.getByText('Reset Application')).toBeTruthy();
      await pressAgain(view);
      expect(mockWipe).toHaveBeenCalledTimes(2);
      expect(mockClearCaches).not.toHaveBeenCalled();
    }
  );
});

describe('a wipe that outlasts the screen deadline (TASK-593)', () => {
  const advance = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    });
  };
  const pressAgain = async (view: Awaited<ReturnType<typeof render>>) => {
    await act(async () => {
      await fireEvent.press(view.getByText('Reset Application'));
    });
    await advance(0);
  };
  // A wipe the test settles by hand; it stays in flight until then.
  const holdWipe = () => {
    const held: {
      resolve: () => void;
      reject: (error: Error) => void;
      promise: Promise<void>;
    } = { resolve: () => {}, reject: () => {}, promise: Promise.resolve() };
    held.promise = new Promise<void>((resolve, reject) => {
      held.resolve = resolve;
      held.reject = reject;
    });
    return held;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test('wipe past the deadline shows the incomplete notice and keeps following', async () => {
    autoConfirm();
    const held = holdWipe();
    mockWipe.mockReturnValueOnce(held.promise);
    await pressDeleteEverything();

    await advance(WIPE_SCREEN_DEADLINE_MS - 1);
    expect(mockShowIncomplete).not.toHaveBeenCalled();

    await advance(1);
    expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
    expect(mockShowIncomplete.mock.calls[0][0]).toBeInstanceOf(
      StepTimeoutError
    );
    expect(mockToOnboarding).not.toHaveBeenCalled();
    expect(mockRecheck).not.toHaveBeenCalled();

    held.resolve();
    await advance(0);
    expect(mockToOnboarding).toHaveBeenCalledTimes(1);
    expect(mockRecheck).toHaveBeenCalledTimes(1);
    expect(mockShowComplete).toHaveBeenCalledTimes(1);
    expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
    expect(mockEvents).toEqual([
      'incomplete-notice',
      'onboarding',
      'recheck',
      'complete-notice',
    ]);
  });

  test('late cache-only failure finishes with the caches notice', async () => {
    autoConfirm();
    const held = holdWipe();
    mockWipe.mockReturnValueOnce(held.promise);
    await pressDeleteEverything();
    await advance(WIPE_SCREEN_DEADLINE_MS);
    expect(mockShowIncomplete).toHaveBeenCalledTimes(1);

    const error = new WipeCachesIncompleteError(['cache:web-data']);
    held.reject(error);
    await advance(0);
    expect(mockToOnboarding).toHaveBeenCalledTimes(1);
    expect(mockRecheck).toHaveBeenCalledTimes(1);
    expect(mockShowComplete).not.toHaveBeenCalled();
    expect(mockShowIncomplete).toHaveBeenCalledTimes(2);
    expect(mockShowIncomplete).toHaveBeenLastCalledWith(error);
    expect(mockEvents).toEqual([
      'incomplete-notice',
      'onboarding',
      'recheck',
      'incomplete-notice',
    ]);
  });

  test('late non-cache failure shows nothing new', async () => {
    autoConfirm();
    const held = holdWipe();
    mockWipe.mockReturnValueOnce(held.promise);
    const view = await pressDeleteEverything();
    await advance(WIPE_SCREEN_DEADLINE_MS);
    expect(mockEvents).toEqual(['incomplete-notice']);

    held.reject(new WipeIncompleteError(['voi_wallet_pin']));
    await advance(0);
    expect(mockEvents).toEqual(['incomplete-notice']);
    expect(mockToOnboarding).not.toHaveBeenCalled();
    expect(mockRecheck).not.toHaveBeenCalled();
    // The user stays on the lock screen.
    expect(view.getByText('Reset Application')).toBeTruthy();
  });

  describe('a second Delete Everything tap does not start a parallel wipe', () => {
    // Like wipeAllLocalData: a call made while a wipe runs joins that wipe.
    const joinOnRunning = (held: ReturnType<typeof holdWipe>) => {
      const runWipe = jest.fn(() => held.promise);
      let inFlight: Promise<void> | null = null;
      mockWipe.mockImplementation(() => {
        if (inFlight) return inFlight;
        const run = runWipe().finally(() => {
          inFlight = null;
        });
        inFlight = run;
        return run;
      });
      return runWipe;
    };

    test('before the deadline: one outcome, one notice', async () => {
      autoConfirm();
      const held = holdWipe();
      const runWipe = joinOnRunning(held);
      const view = await pressDeleteEverything();
      await advance(10000);
      await pressAgain(view);
      expect(mockWipe).toHaveBeenCalledTimes(2);
      expect(runWipe).toHaveBeenCalledTimes(1);

      held.resolve();
      await advance(0);
      expect(runWipe).toHaveBeenCalledTimes(1);
      expect(mockToOnboarding).toHaveBeenCalledTimes(1);
      expect(mockRecheck).toHaveBeenCalledTimes(1);
      expect(mockShowComplete).toHaveBeenCalledTimes(1);
      expect(mockShowIncomplete).not.toHaveBeenCalled();
      expect(mockEvents).toEqual(['onboarding', 'recheck', 'complete-notice']);
    });

    test('before the deadline and the wipe fails: one incomplete notice', async () => {
      autoConfirm();
      const held = holdWipe();
      joinOnRunning(held);
      const view = await pressDeleteEverything();
      await pressAgain(view);

      held.reject(new WipeIncompleteError(['voi_wallet_pin']));
      await advance(0);
      expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
      expect(mockShowComplete).not.toHaveBeenCalled();
      expect(mockToOnboarding).not.toHaveBeenCalled();
    });

    test('before the deadline and the wipe hangs: the newer attempt owns the deadline notice', async () => {
      autoConfirm();
      const held = holdWipe();
      joinOnRunning(held);
      const view = await pressDeleteEverything();
      await advance(60000);
      await pressAgain(view);

      // The first press's deadline passes: a newer press owns the outcome.
      await advance(WIPE_SCREEN_DEADLINE_MS - 60000);
      expect(mockShowIncomplete).not.toHaveBeenCalled();

      await advance(60000);
      expect(mockShowIncomplete).toHaveBeenCalledTimes(1);

      held.resolve();
      await advance(0);
      expect(mockShowComplete).toHaveBeenCalledTimes(1);
      expect(mockToOnboarding).toHaveBeenCalledTimes(1);
      expect(mockRecheck).toHaveBeenCalledTimes(1);
      expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
    });

    test('after the deadline: one outcome, one notice', async () => {
      autoConfirm();
      const held = holdWipe();
      const runWipe = joinOnRunning(held);
      const view = await pressDeleteEverything();
      await advance(WIPE_SCREEN_DEADLINE_MS);
      expect(mockShowIncomplete).toHaveBeenCalledTimes(1);

      await pressAgain(view);
      expect(mockWipe).toHaveBeenCalledTimes(2);
      expect(runWipe).toHaveBeenCalledTimes(1);

      held.resolve();
      await advance(0);
      expect(runWipe).toHaveBeenCalledTimes(1);
      expect(mockToOnboarding).toHaveBeenCalledTimes(1);
      expect(mockRecheck).toHaveBeenCalledTimes(1);
      expect(mockShowComplete).toHaveBeenCalledTimes(1);
      expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
    });
  });

  describe('the screen is unmounted while the wipe runs', () => {
    // The recovery screen replaced this one (an unlock attempt joined the wipe
    // at boot, timed out and failed closed). This press still owns the
    // outcome, so it reports it: the notice, and the re-check that nothing else
    // makes. Navigation and local state belong to the mounted screen.
    const unmountedOwner = async () => {
      autoConfirm();
      const held = holdWipe();
      mockWipe.mockReturnValueOnce(held.promise);
      const view = await pressDeleteEverything();
      await view.unmount();
      return { held, view };
    };

    test('at the deadline: the incomplete notice shows once, then the wipe is followed', async () => {
      const { held } = await unmountedOwner();

      await advance(WIPE_SCREEN_DEADLINE_MS - 1);
      expect(mockShowIncomplete).not.toHaveBeenCalled();

      await advance(1);
      expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
      expect(mockShowIncomplete.mock.calls[0][0]).toBeInstanceOf(
        StepTimeoutError
      );
      expect(mockRecheck).not.toHaveBeenCalled();

      held.resolve();
      await advance(0);
      expect(mockRecheck).toHaveBeenCalledTimes(1);
      expect(mockShowComplete).toHaveBeenCalledTimes(1);
      expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
      expect(mockToOnboarding).not.toHaveBeenCalled();
      expect(mockEvents).toEqual([
        'incomplete-notice',
        'recheck',
        'complete-notice',
      ]);
    });

    describe('the wipe finishes on time', () => {
      test('success: re-checks and shows the complete notice once, without navigating', async () => {
        const { held } = await unmountedOwner();
        await advance(10000);

        held.resolve();
        await advance(0);
        expect(mockRecheck).toHaveBeenCalledTimes(1);
        expect(mockShowComplete).toHaveBeenCalledTimes(1);
        expect(mockShowIncomplete).not.toHaveBeenCalled();
        expect(mockToOnboarding).not.toHaveBeenCalled();
        expect(mockEvents).toEqual(['recheck', 'complete-notice']);

        // Nothing is left to follow at the deadline.
        await advance(WIPE_SCREEN_DEADLINE_MS);
        expect(mockEvents).toEqual(['recheck', 'complete-notice']);
      });

      test('only caches left: re-checks and shows the caches notice once, without navigating', async () => {
        const { held } = await unmountedOwner();
        await advance(10000);

        const error = new WipeCachesIncompleteError(['cache:web-data']);
        held.reject(error);
        await advance(0);
        expect(mockRecheck).toHaveBeenCalledTimes(1);
        expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
        expect(mockShowIncomplete).toHaveBeenCalledWith(error);
        expect(mockShowComplete).not.toHaveBeenCalled();
        expect(mockToOnboarding).not.toHaveBeenCalled();
        expect(mockEvents).toEqual(['recheck', 'incomplete-notice']);
      });

      test('a failure outside the caches: the incomplete notice shows once, with no re-check', async () => {
        const { held } = await unmountedOwner();
        await advance(10000);

        const error = new WipeIncompleteError(['voi_wallet_pin']);
        held.reject(error);
        await advance(0);
        expect(mockShowIncomplete).toHaveBeenCalledTimes(1);
        expect(mockShowIncomplete).toHaveBeenCalledWith(error);
        expect(mockRecheck).not.toHaveBeenCalled();
        expect(mockShowComplete).not.toHaveBeenCalled();
        expect(mockToOnboarding).not.toHaveBeenCalled();
        expect(mockEvents).toEqual(['incomplete-notice']);

        await advance(WIPE_SCREEN_DEADLINE_MS);
        expect(mockEvents).toEqual(['incomplete-notice']);
      });
    });

    describe('the wipe finishes after the deadline', () => {
      test.each([
        [
          'before the deadline',
          async (view: Awaited<ReturnType<typeof render>>) => {
            await view.unmount();
            await advance(WIPE_SCREEN_DEADLINE_MS);
          },
        ],
        [
          'after the deadline',
          async (view: Awaited<ReturnType<typeof render>>) => {
            await advance(WIPE_SCREEN_DEADLINE_MS);
            await view.unmount();
          },
        ],
      ])(
        'unmounted %s, then the wipe completes late: re-checks and shows the complete notice once, without navigating',
        async (_when, unmountScreen) => {
          autoConfirm();
          const held = holdWipe();
          mockWipe.mockReturnValueOnce(held.promise);
          const view = await pressDeleteEverything();
          await unmountScreen(view);

          held.resolve();
          await advance(0);
          expect(mockRecheck).toHaveBeenCalledTimes(1);
          expect(mockShowComplete).toHaveBeenCalledTimes(1);
          expect(mockToOnboarding).not.toHaveBeenCalled();
          expect(mockEvents).toEqual([
            'incomplete-notice',
            'recheck',
            'complete-notice',
          ]);
        }
      );

      test('unmounted, then the wipe completes late and the re-check fails: the complete notice still shows', async () => {
        const { held } = await unmountedOwner();
        mockRecheck.mockRejectedValueOnce(new Error('recheck failed'));
        await advance(WIPE_SCREEN_DEADLINE_MS);

        held.resolve();
        await advance(0);
        expect(mockRecheck).toHaveBeenCalledTimes(1);
        expect(mockShowComplete).toHaveBeenCalledTimes(1);
        expect(mockToOnboarding).not.toHaveBeenCalled();
      });

      test('unmounted, late cache-only result: re-checks and shows the caches notice', async () => {
        const { held } = await unmountedOwner();
        await advance(WIPE_SCREEN_DEADLINE_MS);
        expect(mockShowIncomplete).toHaveBeenCalledTimes(1);

        const error = new WipeCachesIncompleteError(['cache:web-data']);
        held.reject(error);
        await advance(0);
        expect(mockRecheck).toHaveBeenCalledTimes(1);
        expect(mockShowIncomplete).toHaveBeenCalledTimes(2);
        expect(mockShowIncomplete).toHaveBeenLastCalledWith(error);
        expect(mockShowComplete).not.toHaveBeenCalled();
        expect(mockToOnboarding).not.toHaveBeenCalled();
        expect(mockEvents).toEqual([
          'incomplete-notice',
          'recheck',
          'incomplete-notice',
        ]);
      });

      test('unmounted, late non-cache failure: nothing new', async () => {
        const { held } = await unmountedOwner();
        await advance(WIPE_SCREEN_DEADLINE_MS);
        expect(mockEvents).toEqual(['incomplete-notice']);

        held.reject(new WipeIncompleteError(['voi_wallet_pin']));
        await advance(0);
        expect(mockEvents).toEqual(['incomplete-notice']);
        expect(mockRecheck).not.toHaveBeenCalled();
        expect(mockToOnboarding).not.toHaveBeenCalled();
      });
    });
  });

  // The boot (AuthContext) starts a pending wipe and claims it, then a press
  // joins it. The boot itself is not rendered here, so its claim is made by the
  // test; the boot side is covered in AuthContext.test.tsx.
  test('a press joining a boot-started wipe reports once', async () => {
    autoConfirm();
    const held = holdWipe();
    const bootClaim = claimWipeOutcome();
    mockWipe.mockReturnValueOnce(held.promise);
    await pressDeleteEverything();
    // The press claimed after the boot, so the boot reports nothing.
    expect(bootClaim()).toBe(false);

    held.resolve();
    await advance(0);
    expect(mockToOnboarding).toHaveBeenCalledTimes(1);
    expect(mockRecheck).toHaveBeenCalledTimes(1);
    expect(mockShowComplete).toHaveBeenCalledTimes(1);
    expect(mockShowIncomplete).not.toHaveBeenCalled();
    expect(mockEvents).toEqual(['onboarding', 'recheck', 'complete-notice']);
  });

  describe('another claim on the wipe outcome after this press', () => {
    // The recovery screen's Reset (or a later press elsewhere) claims the
    // outcome of the wipe this press started or joined. This press then reports
    // nothing: no notice, no re-check, no navigation, mounted or not.
    type Held = ReturnType<typeof holdWipe>;
    const settle = {
      'the wipe succeeds on time': async (held: Held) => {
        held.resolve();
        await advance(0);
      },
      'the wipe has only caches left on time': async (held: Held) => {
        held.reject(new WipeCachesIncompleteError(['cache:web-data']));
        await advance(0);
      },
      'the wipe fails on time': async (held: Held) => {
        held.reject(new WipeIncompleteError(['voi_wallet_pin']));
        await advance(0);
      },
      'the wipe reaches the deadline': async () => {
        await advance(WIPE_SCREEN_DEADLINE_MS);
      },
      'the wipe succeeds after the deadline': async (held: Held) => {
        await advance(WIPE_SCREEN_DEADLINE_MS);
        held.resolve();
        await advance(0);
      },
      'the wipe has only caches left after the deadline': async (
        held: Held
      ) => {
        await advance(WIPE_SCREEN_DEADLINE_MS);
        held.reject(new WipeCachesIncompleteError(['cache:web-data']));
        await advance(0);
      },
    };
    const cases = Object.entries(settle).flatMap(([what, run]) =>
      [true, false].map(
        (mounted) => [what, mounted ? 'mounted' : 'unmounted', run] as const
      )
    );

    test.each(cases)(
      '%s, screen %s: this press reports nothing',
      async (_what, state, run) => {
        autoConfirm();
        const held = holdWipe();
        mockWipe.mockReturnValueOnce(held.promise);
        const view = await pressDeleteEverything();
        const claimedElsewhere = claimWipeOutcome();
        if (state === 'unmounted') await view.unmount();

        await run(held);
        expect(claimedElsewhere()).toBe(true);
        expect(mockEvents).toEqual([]);
        expect(mockShowIncomplete).not.toHaveBeenCalled();
        expect(mockShowComplete).not.toHaveBeenCalled();
        expect(mockRecheck).not.toHaveBeenCalled();
        expect(mockToOnboarding).not.toHaveBeenCalled();
      }
    );

    test.each([['mounted'], ['unmounted']])(
      'claimed after the deadline notice, screen %s: a late success shows nothing new',
      async (state) => {
        autoConfirm();
        const held = holdWipe();
        mockWipe.mockReturnValueOnce(held.promise);
        const view = await pressDeleteEverything();
        await advance(WIPE_SCREEN_DEADLINE_MS);
        expect(mockEvents).toEqual(['incomplete-notice']);

        claimWipeOutcome();
        if (state === 'unmounted') await view.unmount();
        held.resolve();
        await advance(0);
        expect(mockEvents).toEqual(['incomplete-notice']);
        expect(mockRecheck).not.toHaveBeenCalled();
        expect(mockToOnboarding).not.toHaveBeenCalled();
      }
    );
  });
});
