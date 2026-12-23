/**
 * Onboarding can delete the old PIN credential while the app runs. The provider
 * hears of it, so a lock before the new PIN is set neither asks for a PIN that
 * no longer exists nor leaves the cover with nothing to show. An auth check
 * that overlaps a PIN change never puts back what it read before the change.
 *
 * Real provider, lock(), removal signal, lock signal, session vault and
 * teardown; the storage reads go through the mocked `@/services/secure` barrel.
 * SECURITY NOTE: only a fixture PIN is used, with no real key material.
 */
import React from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { AuthProvider, useAuth } from '../AuthContext';
import { AccountSecureStorage } from '@/services/secure';
import { AppLockSignal } from '@/services/secure/appLockState';
import { PinRemovedSignal } from '@/services/secure/pinRemoved';
import {
  clearPinSetupPending,
  isPinSetupPending,
} from '@/services/secure/pinSetupPending';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { MultiAccountWalletService } from '@/services/wallet';

// Minimal platform so the real teardown's AccountSecureStorage class resolves.
jest.mock('@/platform', () => ({
  crypto: {},
  secureStorage: {},
  storage: {},
  biometrics: {},
  deviceId: {},
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    hasWalletWithAccountsStrict: jest.fn(),
    hasKeyBearingAccountStrict: jest.fn(),
  },
}));
jest.mock('@/services/wallet/crossStoreReconcile', () => ({
  reconcileCrossStoreHalfState: async () => ({ phantomAccountsPruned: [] }),
}));
jest.mock('@/services/wallet/postUnlockSweep', () => ({
  runPostUnlockSweep: jest.fn(async () => {}),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    readWipeIntentStrict: jest.fn(),
    hasPinStrict: jest.fn(),
    isBiometricEnabled: async () => false,
    getPinTimeout: async () => 5,
    setupPin: jest.fn(async () => {}),
    verifyPin: jest.fn(async () => true),
    getCredentialSource: async () => 'pin',
  },
}));
jest.mock('@/services/secure/pinSetupPending', () => ({
  isPinSetupPending: jest.fn(),
  clearPinSetupPending: jest.fn(),
  isSetupResumeState: jest.requireActual('@/services/secure/pinSetupPending')
    .isSetupResumeState,
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/walletconnect/queueReviewKeys', () => ({
  openReviewKeys: () => [],
}));
jest.mock('@/services/wipe', () => ({ isWipeInFlight: () => false }));
jest.mock('@/services/wipe/notices', () => ({}));
jest.mock('@/utils/security', () => ({
  SecurityUtils: { generateSessionId: () => 'test-session-id' },
}));
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: { getInstance: () => ({ setUnlockState: jest.fn() }) },
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: async () => false,
  isEnrolledAsync: async () => false,
}));

const FIXTURE_PIN = '246810';
const MINUTE = 60 * 1000;

const readWipeIntent = jest.mocked(AccountSecureStorage.readWipeIntentStrict);
const hasPinStrict = jest.mocked(AccountSecureStorage.hasPinStrict);
const hasWallet = jest.mocked(
  MultiAccountWalletService.hasWalletWithAccountsStrict
);
const hasKeyBearing = jest.mocked(
  MultiAccountWalletService.hasKeyBearingAccountStrict
);

let appStateListeners: Set<(state: AppStateStatus) => void>;

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 60; i += 1) await Promise.resolve();
  });
};
// Also passes the strict reads' retry backoff.
const flushWithRetries = async () => {
  await act(async () => {
    for (let round = 0; round < 12; round += 1) {
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
      jest.advanceTimersByTime(500);
    }
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  });
};

/** Boots the provider; every auth check starts with one wipe-intent read, so
 *  that mock counts the checks (the boot's own is cleared here). */
async function mount() {
  const rendered = await renderHook(() => useAuth(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    ),
  });
  await flush();
  expect(rendered.result.current.authState.authChecked).toBe(true);
  expect(readWipeIntent).toHaveBeenCalledTimes(1);
  readWipeIntent.mockClear();
  return rendered;
}

type Rendered = Awaited<ReturnType<typeof mount>>;

/** No accounts, an old PIN still on the device: the unlocked setup session. */
async function mountSetupWithOldPin() {
  const rendered = await mount();
  expect(rendered.result.current.authState).toMatchObject({
    hasPin: true,
    hasWallet: false,
    isLocked: false,
    isAuthenticated: true,
  });
  expect(AppLockSignal.isUnlocked()).toBe(true);
  return rendered;
}

/** What the storage layer does: the credential is gone, then the report. */
function removePin() {
  hasPinStrict.mockResolvedValue(false);
  PinRemovedSignal.notify();
}

/** The next call of a storage read (or clear) waits until it is released. */
function holdNext(mock: jest.MockedFunction<() => Promise<boolean>>) {
  let release: (value: boolean) => void = () => {};
  mock.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      release = resolve;
    })
  );
  return async (value: boolean) => {
    await act(async () => release(value));
    await flush();
  };
}

/** setupPin through the provider; from here on storage reads the new PIN. */
async function setNewPin(rendered: Rendered) {
  await act(async () => {
    hasPinStrict.mockResolvedValue(true);
    await rendered.result.current.setupPin(FIXTURE_PIN);
  });
  expect(rendered.result.current.authState.hasPin).toBe(true);
}

async function lockFirst(rendered: Rendered) {
  await act(async () => {
    rendered.result.current.lock();
  });
  expect(rendered.result.current.authState).toMatchObject({
    hasPin: true,
    isLocked: true,
  });
  expect(readWipeIntent).not.toHaveBeenCalled();
}

function expectUnlockedWithoutPin(rendered: Rendered) {
  expect(rendered.result.current.authState).toMatchObject({
    hasPin: false,
    isLocked: false,
    isAuthenticated: true,
  });
  expect(AppLockSignal.isUnlocked()).toBe(true);
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  appStateListeners = new Set();
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, listener) => {
      appStateListeners.add(listener);
      return { remove: () => appStateListeners.delete(listener) };
    });
  readWipeIntent.mockReset().mockResolvedValue(false);
  hasPinStrict.mockReset().mockResolvedValue(true);
  hasWallet.mockReset().mockResolvedValue(false);
  hasKeyBearing.mockReset().mockResolvedValue(false);
  jest.mocked(isPinSetupPending).mockReset().mockResolvedValue(false);
  jest.mocked(clearPinSetupPending).mockReset().mockResolvedValue(true);
});

afterEach(() => {
  SessionKeyVault.clear();
  AppLockSignal.setUnlocked(false);
  jest.restoreAllMocks();
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('the PIN is removed during the setup session, then a lock', () => {
  it('does not lock, and changes nothing but hasPin', async () => {
    const rendered = await mountSetupWithOldPin();
    const before = rendered.result.current.authState;

    await act(async () => removePin());
    expect(rendered.result.current.authState).toEqual({
      ...before,
      hasPin: false,
    });
    await act(async () => rendered.result.current.lock());

    expectUnlockedWithoutPin(rendered);
    expect(readWipeIntent).not.toHaveBeenCalled();
  });

  it('does not lock or tear the session down when lock() runs in the same tick', async () => {
    const rendered = await mountSetupWithOldPin();
    const signalAfterLock: boolean[] = [];

    await act(async () => {
      removePin();
      rendered.result.current.lock();
      signalAfterLock.push(AppLockSignal.isUnlocked());
    });

    expect(signalAfterLock).toEqual([true]);
    expectUnlockedWithoutPin(rendered);
  });

  it('does not lock after more than 60 seconds in the background', async () => {
    const rendered = await mountSetupWithOldPin();
    await act(async () => removePin());

    await act(async () => {
      appStateListeners.forEach((listener) => listener('background'));
    });
    await act(async () => {
      jest.advanceTimersByTime(MINUTE + 1000);
    });
    expectUnlockedWithoutPin(rendered);
    await act(async () => {
      appStateListeners.forEach((listener) => listener('active'));
    });

    expectUnlockedWithoutPin(rendered);
  });

  it('does not lock when the inactivity timeout passes', async () => {
    const rendered = await mountSetupWithOldPin();
    await act(async () => removePin());

    await act(async () => {
      jest.advanceTimersByTime(6 * MINUTE);
    });

    expectUnlockedWithoutPin(rendered);
  });

  it('locks again once setupPin has set the new PIN', async () => {
    const rendered = await mountSetupWithOldPin();
    await act(async () => removePin());
    expect(rendered.result.current.authState.hasPin).toBe(false);

    await act(async () => rendered.result.current.setupPin(FIXTURE_PIN));
    expect(rendered.result.current.authState.hasPin).toBe(true);
    await act(async () => rendered.result.current.lock());

    expect(rendered.result.current.authState).toMatchObject({
      hasPin: true,
      isLocked: true,
      isAuthenticated: false,
    });
    expect(AppLockSignal.isUnlocked()).toBe(false);
    expect(readWipeIntent).not.toHaveBeenCalled();
  });
});

describe('the lock lands first, then the PIN is removed', () => {
  it('runs one auth check and returns to setup when no account holds a key', async () => {
    const rendered = await mountSetupWithOldPin();
    await lockFirst(rendered);

    await act(async () => removePin());
    await flushWithRetries();

    expect(readWipeIntent).toHaveBeenCalledTimes(1);
    expectUnlockedWithoutPin(rendered);
    expect(rendered.result.current.authState).toMatchObject({
      hasWallet: false,
      pinSetupResume: false,
      securityUnavailable: false,
    });
  });

  it('resumes PIN setup when the restored accounts are already committed', async () => {
    const rendered = await mountSetupWithOldPin();
    await lockFirst(rendered);
    hasWallet.mockResolvedValue(true);
    hasKeyBearing.mockResolvedValue(true);
    jest.mocked(isPinSetupPending).mockResolvedValue(true);

    await act(async () => removePin());
    await flushWithRetries();

    expect(readWipeIntent).toHaveBeenCalledTimes(1);
    expect(rendered.result.current.authState).toMatchObject({
      hasPin: false,
      hasWallet: true,
      isLocked: true,
      isAuthenticated: false,
      pinSetupResume: true,
      securityUnavailable: false,
    });
  });

  it('shows recovery when the strict reads fail, and does not check again on its own', async () => {
    const rendered = await mountSetupWithOldPin();
    await lockFirst(rendered);

    await act(async () => {
      hasPinStrict.mockRejectedValue(new Error('keychain unavailable'));
      PinRemovedSignal.notify();
    });
    await flushWithRetries();

    expect(rendered.result.current.authState).toMatchObject({
      isLocked: true,
      isAuthenticated: false,
      pinSetupResume: false,
      securityUnavailable: true,
    });
    await flushWithRetries();
    expect(readWipeIntent).toHaveBeenCalledTimes(1);
  });
});

describe('setupPin throws after the old PIN was removed', () => {
  const setupPinInStorage = jest.mocked(AccountSecureStorage.setupPin);

  it.each<[string, () => Promise<boolean>]>([
    ['a PIN is stored all the same', async () => true],
    [
      'the read after it fails',
      async () => {
        throw new Error('keychain unavailable');
      },
    ],
    ['the read after it never settles', () => new Promise<boolean>(() => {})],
  ])('and %s: the app locks', async (_label, readAfter) => {
    const rendered = await mountSetupWithOldPin();
    await act(async () => removePin());
    const failure = new Error('write outcome unknown');
    setupPinInStorage.mockRejectedValueOnce(failure);
    hasPinStrict.mockReset().mockImplementation(readAfter);

    let caught: unknown;
    await act(async () => {
      rendered.result.current.setupPin(FIXTURE_PIN).catch((error) => {
        caught = error;
      });
    });
    // Twice: past the read's 10 second limit.
    await flushWithRetries();
    await flushWithRetries();

    expect(caught).toBe(failure);
    expect(rendered.result.current.authState.hasPin).toBe(true);
    await act(async () => rendered.result.current.lock());
    expect(rendered.result.current.authState).toMatchObject({
      isLocked: true,
      isAuthenticated: false,
    });
    expect(AppLockSignal.isUnlocked()).toBe(false);
  });

  it('and no PIN is stored: a lock still asks for none', async () => {
    const rendered = await mountSetupWithOldPin();
    await act(async () => removePin());
    setupPinInStorage.mockRejectedValueOnce(new Error('refused'));

    await act(async () => {
      await expect(
        rendered.result.current.setupPin(FIXTURE_PIN)
      ).rejects.toThrow('refused');
    });
    await act(async () => rendered.result.current.lock());

    expectUnlockedWithoutPin(rendered);
  });
});

describe('an auth check overlaps a PIN change', () => {
  it('setupPin completes while the check waits after reading "no PIN": the PIN stays known and lock() locks', async () => {
    const rendered = await mountSetupWithOldPin();
    await lockFirst(rendered);
    const releaseWalletRead = holdNext(hasWallet);
    await act(async () => removePin());
    await flush();
    expect(readWipeIntent).toHaveBeenCalledTimes(1);
    expect(rendered.result.current.authState.isLocked).toBe(true);

    await setNewPin(rendered);
    await releaseWalletRead(false);

    expect(rendered.result.current.authState).toMatchObject({
      hasPin: true,
      isLocked: false,
      isAuthenticated: true,
    });
    expect(readWipeIntent).toHaveBeenCalledTimes(2);
    await act(async () => rendered.result.current.lock());
    expect(rendered.result.current.authState).toMatchObject({
      hasPin: true,
      isLocked: true,
      isAuthenticated: false,
    });
    expect(AppLockSignal.isUnlocked()).toBe(false);
  });

  // setupPin clears the marker, so the held read can end either way.
  it.each([
    ['still set', true],
    ['already cleared', false],
  ])(
    'setupPin completes while the check waits for the pending-PIN marker, %s: the PIN stays known and lock() locks',
    async (_label, marker) => {
      const rendered = await mountSetupWithOldPin();
      await lockFirst(rendered);
      hasWallet.mockResolvedValue(true);
      hasKeyBearing.mockResolvedValue(true);
      const releaseMarkerRead = holdNext(jest.mocked(isPinSetupPending));
      await act(async () => removePin());
      await flush();
      expect(isPinSetupPending).toHaveBeenCalledTimes(1);

      await setNewPin(rendered);
      await releaseMarkerRead(marker);

      expect(rendered.result.current.authState).toMatchObject({
        hasPin: true,
        hasWallet: true,
        isLocked: true,
        pinSetupResume: false,
        securityUnavailable: false,
      });
      expect(readWipeIntent).toHaveBeenCalledTimes(2);
      await act(async () => {
        expect(await rendered.result.current.unlock(FIXTURE_PIN)).toBe(true);
      });
      expect(rendered.result.current.authState.isLocked).toBe(false);
      await act(async () => rendered.result.current.lock());
      expect(rendered.result.current.authState).toMatchObject({
        hasPin: true,
        isLocked: true,
        isAuthenticated: false,
      });
    }
  );

  // The two places a check can wait after it has read the PIN, each ending in
  // a different verdict: setup without a wallet, locked with a key-less one.
  it.each<[string, jest.MockedFunction<() => Promise<boolean>>, boolean]>([
    ['for the wallet read, no wallet', hasWallet, false],
    ['for the wallet read, a key-less wallet', hasWallet, true],
    [
      'for the stale marker clear, no wallet',
      jest.mocked(clearPinSetupPending),
      false,
    ],
    [
      'for the stale marker clear, a key-less wallet',
      jest.mocked(clearPinSetupPending),
      true,
    ],
  ])(
    'the PIN is removed while a recheck that read it waits %s: no PIN is asked for',
    async (_label, waitsOn, walletPresent) => {
      const rendered = await mountSetupWithOldPin();
      hasWallet.mockResolvedValue(walletPresent);
      const release = holdNext(waitsOn);
      let recheck: Promise<void> = Promise.resolve();
      await act(async () => {
        recheck = rendered.result.current.recheckAuthState();
      });
      await flush();

      await act(async () => removePin());
      await release(waitsOn === hasWallet ? walletPresent : true);
      await act(async () => recheck);

      expectUnlockedWithoutPin(rendered);
      expect(rendered.result.current.authState).toMatchObject({
        hasWallet: walletPresent,
        pinSetupResume: false,
        securityUnavailable: false,
      });
      await act(async () => rendered.result.current.lock());
      expectUnlockedWithoutPin(rendered);
    }
  );

  it('with no overlap, the boot check and a recheck read each lock signal once', async () => {
    const rendered = await mount();
    for (const read of [hasWallet, hasPinStrict, hasKeyBearing]) {
      expect(read).toHaveBeenCalledTimes(1);
      read.mockClear();
    }
    await act(async () => rendered.result.current.recheckAuthState());
    for (const read of [hasWallet, hasPinStrict, hasKeyBearing]) {
      expect(read).toHaveBeenCalledTimes(1);
    }
  });
});

it('without a removal, a wallet with a PIN locks as before and no extra auth check runs', async () => {
  hasWallet.mockResolvedValue(true);
  hasKeyBearing.mockResolvedValue(true);
  const rendered = await mount();
  expect(rendered.result.current.authState.isLocked).toBe(true);
  await act(async () => {
    expect(await rendered.result.current.unlock(FIXTURE_PIN)).toBe(true);
  });
  expect(rendered.result.current.authState.isLocked).toBe(false);
  // unlock() reads the wipe intent itself; only checks are counted below.
  readWipeIntent.mockClear();

  await act(async () => rendered.result.current.lock());
  await flushWithRetries();

  expect(rendered.result.current.authState).toMatchObject({
    hasPin: true,
    isLocked: true,
    isAuthenticated: false,
    securityUnavailable: false,
  });
  expect(AppLockSignal.isUnlocked()).toBe(false);
  expect(readWipeIntent).not.toHaveBeenCalled();
});

it('does nothing on a removal after the provider unmounts', async () => {
  const heard = jest.fn();
  const realSetListener = PinRemovedSignal.setListener;
  const setListener = jest
    .spyOn(PinRemovedSignal, 'setListener')
    .mockImplementation((next) =>
      realSetListener(() => {
        heard();
        next();
      })
    );
  const rendered = await mountSetupWithOldPin();
  expect(setListener).toHaveBeenCalledTimes(1);
  const last = rendered.result.current.authState;
  await act(async () => {
    rendered.unmount();
  });

  await act(async () => removePin());
  await flush();

  expect(heard).not.toHaveBeenCalled();
  expect(rendered.result.current.authState).toBe(last);
  expect(readWipeIntent).not.toHaveBeenCalled();
});
