/**
 * P0 unit tests for AuthContext (TASK-160).
 *
 * Covers the session-lock security surface:
 *  - initial locked/unlocked state derivation
 *  - PIN unlock and biometric unlock (success / failure / invalidation)
 *  - inactivity-timeout lock
 *  - background -> foreground app-state lock
 *  - unmount teardown: NO leaked AppState subscription, NO leaked timers
 *
 * DR-3 / CLAUDE.md: expo-local-authentication, AppState, and every secure-store
 * leaf are mocked. No real key/mnemonic material is ever fabricated or logged —
 * the vault/teardown/lock-signal modules are mocked as opaque effect sinks and
 * the tests only assert that the wiring calls them, never that they hold a key.
 *
 * TEST-ONLY: AuthContext and the crypto/secure source are never modified.
 */
import React from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';

import { AuthProvider, useAuth } from '../AuthContext';

import { MultiAccountWalletService } from '@/services/wallet';
import { reconcileCrossStoreHalfState } from '@/services/wallet/crossStoreReconcile';
import { AccountSecureStorage } from '@/services/secure';
import { isWipeInFlight, wipeAllLocalData } from '@/services/wipe';
import { claimWipeOutcome } from '@/services/wipe/outcomeOwner';
import {
  showWipeCompleteNotice,
  showWipeIncompleteNotice,
} from '@/services/wipe/notices';
import { WipeCachesIncompleteError, WipeIncompleteError } from '@/types/wallet';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { unlockVaultWithBiometrics } from '@/services/secure/biometricUnlock';
import { enterLockedState } from '@/services/secure/sessionTeardown';
import { AppLockSignal } from '@/services/secure/appLockState';
import { UserActivitySignal } from '@/services/secure/userActivity';
import {
  isPinSetupPending,
  clearPinSetupPending,
} from '@/services/secure/pinSetupPending';
import * as LocalAuthentication from 'expo-local-authentication';

// --- Mocks: wallet + every secure-store leaf, vault, teardown, lock signal. ---
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: jest.fn(),
    // TASK-213: the STRICT, boot-only wallet-presence probe the auth-init path
    // now uses (throws on read FAILURE, resolves false only on genuine absence).
    hasWalletWithAccountsStrict: jest.fn(),
    // TASK-213 Codex round-4: does a persisted wallet hold ≥1 locally-key-bearing
    // (STANDARD) account? Used to close the Android swallow-to-null fail-open.
    hasKeyBearingAccountStrict: jest.fn(),
  },
}));

// TASK-222: the cross-store boot reconcile. Mocked so the hook's integration
// behavior (never-blocks-boot, post-phantom-prune verdict refresh, one-shot
// latch) is driven deterministically without exercising the real reconcile
// (unit-tested separately). Default (no-op success) is set in beforeEach.
jest.mock('@/services/wallet/crossStoreReconcile', () => ({
  reconcileCrossStoreHalfState: jest.fn(),
}));

jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    hasPin: jest.fn(),
    // TASK-213: the STRICT, boot-only PIN-presence probe (see wallet mock above).
    hasPinStrict: jest.fn(),
    isBiometricEnabled: jest.fn(),
    getPinTimeout: jest.fn(),
    verifyPin: jest.fn(),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
    getCredentialSource: jest.fn(),
    migrateAllAccountsToV2: jest.fn(),
    releaseWalletOwnedQuarantinedIds: jest.fn(),
    setupPin: jest.fn(),
    setBiometricSecret: jest.fn(),
    setBiometricEnabled: jest.fn(),
    clearBiometricSecret: jest.fn(),
    // TASK-469: the persisted wipe-request marker read at boot.
    readWipeIntentStrict: jest.fn(),
  },
}));

// TASK-469: the wipe orchestrator and its notices are driven by the tests.
jest.mock('@/services/wipe', () => ({
  wipeAllLocalData: jest.fn(),
  isWipeInFlight: jest.fn(),
}));
jest.mock('@/services/wipe/notices', () => ({
  showWipeCompleteNotice: jest.fn(),
  showWipeIncompleteNotice: jest.fn(),
  isCacheOnlyWipeFailure: jest.requireActual('@/services/wipe/notices')
    .isCacheOnlyWipeFailure,
}));

// TASK-213 restore-before-PIN breadcrumb. Separate submodule path (NOT the
// mocked @/services/secure barrel), so it needs its own mock. Defaults are set in
// beforeEach: ABSENT breadcrumb + a no-op clear, so the key-bearing guard behaves
// EXACTLY as before unless a test opts into a restore-in-progress state.
jest.mock('@/services/secure/pinSetupPending', () => ({
  isPinSetupPending: jest.fn(),
  clearPinSetupPending: jest.fn(),
  // The pure predicate stays real: it is the one the app and the guard share.
  isSetupResumeState: jest.requireActual('@/services/secure/pinSetupPending')
    .isSetupResumeState,
}));

jest.mock('@/services/secure/SessionKeyVault', () => ({
  SessionKeyVault: {
    set: jest.fn(),
    clear: jest.fn(),
    currentEpoch: jest.fn(() => 7),
    isUnlocked: jest.fn(() => true),
    subscribe: jest.fn(() => () => {}),
    getSecret: jest.fn(() => null),
    getSecretSource: jest.fn(() => 'pin'),
  },
}));

// The unlock mints a signing capability for the requests already waiting; this
// suite has none.
jest.mock('@/services/walletconnect/queueReviewKeys', () => ({
  openReviewKeys: jest.fn(() => []),
}));

jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));

jest.mock('@/services/secure/sessionTeardown', () => ({
  enterLockedState: jest.fn(),
}));

jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: {
    setUnlocked: jest.fn(),
    isUnlocked: jest.fn(() => true),
    subscribe: jest.fn(() => () => {}),
  },
}));

jest.mock('@/utils/security', () => ({
  SecurityUtils: { generateSessionId: jest.fn(() => 'test-session-id') },
}));

jest.mock('@/services/deeplink', () => ({
  DeepLinkService: {
    getInstance: jest.fn(() => ({ setUnlockState: jest.fn() })),
  },
}));

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
}));

// Typed handles to the mocked members we drive per-test.
const mockWallet = MultiAccountWalletService.getCurrentWallet as jest.Mock;
// STRICT boot probes (TASK-213) — these are what checkInitialAuthState reads now.
const mockHasWalletStrict =
  MultiAccountWalletService.hasWalletWithAccountsStrict as jest.Mock;
const mockHasKeyBearing =
  MultiAccountWalletService.hasKeyBearingAccountStrict as jest.Mock;
const mockHasPinStrict = AccountSecureStorage.hasPinStrict as jest.Mock;
const mockHasPin = AccountSecureStorage.hasPin as jest.Mock;
const mockIsBiometricEnabled =
  AccountSecureStorage.isBiometricEnabled as jest.Mock;
const mockGetPinTimeout = AccountSecureStorage.getPinTimeout as jest.Mock;
const mockVerifyPin = AccountSecureStorage.verifyPin as jest.Mock;
const mockGetCredentialSource =
  AccountSecureStorage.getCredentialSource as jest.Mock;
const mockMigrate = AccountSecureStorage.migrateAllAccountsToV2 as jest.Mock;
const mockRelease =
  AccountSecureStorage.releaseWalletOwnedQuarantinedIds as jest.Mock;
const mockVaultSet = SessionKeyVault.set as jest.Mock;
const mockBiometricUnlock = unlockVaultWithBiometrics as jest.Mock;
const mockEnterLocked = enterLockedState as jest.Mock;
const mockIsPinSetupPending = isPinSetupPending as jest.Mock;
const mockClearPinSetupPending = clearPinSetupPending as jest.Mock;
const mockSetUnlocked = AppLockSignal.setUnlocked as jest.Mock;
const mockReconcile = reconcileCrossStoreHalfState as jest.Mock;
const mockReadWipeIntent =
  AccountSecureStorage.readWipeIntentStrict as jest.Mock;
const mockWipeAllLocalData = wipeAllLocalData as jest.Mock;
const mockIsWipeInFlight = isWipeInFlight as jest.Mock;
const mockShowWipeComplete = showWipeCompleteNotice as jest.Mock;

// A clean, no-op reconcile result (nothing to repair).
const RECONCILE_NOOP = {
  ran: true,
  orphanSecretsDeleted: [],
  phantomAccountsPruned: [],
  staleJournalDropped: [],
};

// A non-empty account list so checkInitialAuthState treats the wallet as
// "requires auth". Address is a throwaway label, never key material.
const WALLET_WITH_ACCOUNTS = {
  accounts: [{ address: 'ACCT-PLACEHOLDER' }],
} as never;

// Not a real secret — an arbitrary 6-char string only used to exercise the
// verifyPin branch (verifyPin itself is fully mocked; nothing derives a key).
const TEST_PIN = 'abc123';

// AppState listener capture.
let appStateHandler: ((s: AppStateStatus) => void) | undefined;
let appStateRemove: jest.Mock;
let addEventListenerSpy: jest.SpyInstance;

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <AuthProvider>{children}</AuthProvider>
);

// Flush the sequential awaits inside checkInitialAuthState (and any queued
// microtasks) under fake timers.
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  });
};

// TASK-213: the strict-read retry path awaits a real setTimeout backoff between
// attempts, which never resolves under fake timers on microtask flushing alone.
// This helper interleaves microtask flushes with fake-timer advances so the
// bounded retry loop (≤3 attempts, 200ms + 400ms backoffs) can run to
// completion — used by the recovery / transient-recovery tests.
const flushWithRetries = async () => {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
    }
  });
};

const mountAuth = async () => {
  // renderHook manages its own act(); wrapping it in an outer act() leaves the
  // renderer looking unmounted. Render directly, then flush the mount effects'
  // async checkInitialAuthState chain.
  const rendered = await renderHook(() => useAuth(), { wrapper });
  await flush();
  return rendered;
};

// Like mountAuth but pumps the fake-timer backoff so a mount whose strict reads
// FAIL (and therefore retry) settles into its final state (recovery or, for a
// transient failure, the recovered lock state).
const mountAuthWithRetries = async () => {
  const rendered = await renderHook(() => useAuth(), { wrapper });
  await flushWithRetries();
  return rendered;
};

beforeEach(() => {
  jest.useFakeTimers();

  appStateHandler = undefined;
  appStateRemove = jest.fn();
  // Like AppState: every live listener hears each change, a removed one stops.
  const liveHandlers: ((s: AppStateStatus) => void)[] = [];
  addEventListenerSpy = jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(
      (_event: string, handler: (s: AppStateStatus) => void) => {
        liveHandlers.push(handler);
        appStateHandler = (state) =>
          [...liveHandlers].forEach((listener) => listener(state));
        return {
          remove: () => {
            appStateRemove();
            const index = liveHandlers.indexOf(handler);
            if (index >= 0) liveHandlers.splice(index, 1);
          },
        } as never;
      }
    );

  // Default baseline: a wallet that exists, has a PIN, 5-min timeout, biometrics
  // available + enabled. Individual tests override as needed. The STRICT boot
  // probes (TASK-213) drive the lock decision now, so their baseline resolves to
  // a wallet-with-accounts + PIN (⇒ LOCKED). getCurrentWallet/hasPin are kept
  // mocked for any incidental callers but no longer gate the initial lock state.
  mockHasWalletStrict.mockResolvedValue(true);
  mockHasPinStrict.mockResolvedValue(true);
  // TASK-222: default the boot reconcile to a clean no-op so it never perturbs
  // the lock verdict in tests that don't opt into a repair scenario.
  mockReconcile.mockResolvedValue(RECONCILE_NOOP);
  // Default to NO key-bearing account so the Codex round-4 guard
  // (hasKeyBearingAccount && !hasPin ⇒ recovery) never fires unless a test opts
  // in — the guard only matters for the wallet+no-PIN cases, which the existing
  // suite treats as legit watch-only/absence states.
  mockHasKeyBearing.mockResolvedValue(false);
  mockWallet.mockResolvedValue(WALLET_WITH_ACCOUNTS);
  mockHasPin.mockResolvedValue(true);
  mockIsBiometricEnabled.mockResolvedValue(true);
  mockGetPinTimeout.mockResolvedValue(5);
  mockVerifyPin.mockResolvedValue(true);
  mockGetCredentialSource.mockResolvedValue('pin');
  mockMigrate.mockResolvedValue(undefined);
  mockRelease.mockResolvedValue({ released: [], mismatched: [] });
  mockBiometricUnlock.mockResolvedValue({ status: 'unlocked' });
  // TASK-213: default to NO restore-in-progress breadcrumb so the key-bearing
  // guard stays fail-closed (recovery) exactly as before; opt-in per test.
  mockIsPinSetupPending.mockResolvedValue(false);
  mockClearPinSetupPending.mockResolvedValue(true);
  // TASK-469: no pending wipe by default; a wipe finish succeeds unless a test says otherwise.
  mockReadWipeIntent.mockResolvedValue(false);
  mockWipeAllLocalData.mockResolvedValue(undefined);
  mockIsWipeInFlight.mockReturnValue(false);
  mockShowWipeComplete.mockClear();
  (showWipeIncompleteNotice as jest.Mock).mockClear();
});

afterEach(() => {
  addEventListenerSpy.mockRestore();
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('AuthContext — initial state', () => {
  it('starts LOCKED when a wallet with a PIN exists', async () => {
    const { result } = await mountAuth();

    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.hasPin).toBe(true);
    expect(result.current.authState.biometricEnabled).toBe(true);
    expect(result.current.authState.sessionId).toBeNull();
  });

  it('starts UNLOCKED (setup mode) when no wallet / no PIN exists', async () => {
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);

    const { result } = await mountAuth();

    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
    expect(result.current.authState.hasPin).toBe(false);
    expect(result.current.authState.securityUnavailable).toBe(false);
  });

  it('reports biometricEnabled=false when hardware is unavailable even if the flag is on', async () => {
    (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValueOnce(
      false
    );

    const { result } = await mountAuth();

    expect(result.current.authState.biometricEnabled).toBe(false);
  });
});

describe('slow but healthy strict reads', () => {
  const locked = {
    authChecked: true,
    isLocked: true,
    securityUnavailable: false,
  };
  const hang = () => new Promise<boolean>(() => {});
  const resolveAfter = (ms: number, value: boolean) =>
    new Promise<boolean>((resolve) => setTimeout(() => resolve(value), ms));
  const advance = async (ms: number) => {
    await act(async () => {
      // Flush promise handlers between timers, including during backoff.
      await jest.advanceTimersByTimeAsync(ms);
    });
  };

  it('boots locked when the first wallet read takes 2500 ms and later reads hang', async () => {
    mockHasWalletStrict
      .mockImplementationOnce(() => resolveAfter(2500, true))
      .mockImplementation(hang);
    mockHasKeyBearing.mockResolvedValue(true);

    const { result } = await mountAuth();
    await advance(6000);

    expect(result.current.authState).toMatchObject(locked);
    expect(mockHasWalletStrict).toHaveBeenCalledTimes(2);
  });

  it('boots locked when the first wipe marker read takes 2500 ms and later reads hang', async () => {
    mockReadWipeIntent
      .mockImplementationOnce(() => resolveAfter(2500, false))
      .mockImplementation(hang);

    const { result } = await mountAuth();
    await advance(6000);

    expect(result.current.authState).toMatchObject(locked);
    expect(mockReadWipeIntent).toHaveBeenCalledTimes(2);
  });

  it('uses a wallet read that finishes during backoff without starting another read', async () => {
    mockHasWalletStrict.mockImplementationOnce(() => resolveAfter(1600, true));

    const { result } = await mountAuth();
    await advance(1600);
    expect(result.current.authState).toMatchObject(locked);
    await advance(200);
    expect(mockHasWalletStrict).toHaveBeenCalledTimes(1);
  });

  it('boots locked when a fresh wallet read succeeds after the first hangs', async () => {
    mockHasWalletStrict.mockImplementationOnce(hang);

    const { result } = await mountAuth();
    await advance(2000);

    expect(result.current.authState).toMatchObject(locked);
    expect(mockHasWalletStrict).toHaveBeenCalledTimes(2);
  });

  it('fails closed within 6 seconds when all three lock read attempts hang', async () => {
    mockHasWalletStrict.mockImplementation(hang);
    mockHasPinStrict.mockImplementation(hang);
    mockHasKeyBearing.mockImplementation(hang);

    const { result } = await mountAuth();
    expect(mockHasWalletStrict).toHaveBeenCalledTimes(1);
    await advance(5099);
    expect(result.current.authState.authChecked).toBe(false);
    await advance(1);

    expect(result.current.authState.authChecked).toBe(true);
    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(mockHasWalletStrict).toHaveBeenCalledTimes(3);
    expect(mockHasPinStrict).toHaveBeenCalledTimes(3);
    expect(mockHasKeyBearing).toHaveBeenCalledTimes(3);
  });

  it('fails closed after three rejections without waiting out the read windows', async () => {
    mockHasWalletStrict.mockRejectedValue(new Error('wallet read failed'));
    mockHasPinStrict.mockRejectedValue(new Error('PIN read failed'));
    mockHasKeyBearing.mockRejectedValue(new Error('account read failed'));

    const { result } = await mountAuth();
    await advance(1000);

    expect(result.current.authState.authChecked).toBe(true);
    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(mockHasWalletStrict).toHaveBeenCalledTimes(3);
    expect(mockHasPinStrict).toHaveBeenCalledTimes(3);
    expect(mockHasKeyBearing).toHaveBeenCalledTimes(3);
  });

  it('unlocks with a valid PIN when the wipe marker read takes 3000 ms', async () => {
    const { result } = await mountAuth();
    expect(result.current.authState).toMatchObject(locked);
    mockReadWipeIntent.mockImplementationOnce(() => resolveAfter(3000, false));

    const attempt = result.current.unlock(TEST_PIN);
    await advance(3000);

    await expect(attempt).resolves.toBe(true);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.consumeUnlockRefusal()).toBeNull();
  });

  it('refuses unlock at the 10 second backstop when the wipe marker read never settles', async () => {
    const { result } = await mountAuth();
    expect(result.current.authState).toMatchObject(locked);
    mockReadWipeIntent.mockImplementationOnce(hang);

    const attempt = result.current.unlock(TEST_PIN);
    await advance(9999);
    expect(result.current.consumeUnlockRefusal()).toBeNull();
    await advance(1);

    await expect(attempt).resolves.toBe(false);
    expect(result.current.consumeUnlockRefusal()).toBe('wipe_pending');
    expect(mockVerifyPin).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// TASK-213: FAIL-CLOSED recovery on a secure-storage READ FAILURE at boot.
//
// checkInitialAuthState now reads the lock-determining state through the STRICT
// probes (MultiAccountWalletService.hasWalletWithAccountsStrict +
// AccountSecureStorage.hasPinStrict), which THROW on a genuine secure-storage
// read/decrypt FAILURE and resolve falsy ONLY for genuine ABSENCE. A read
// failure is therefore no longer indistinguishable from "no wallet / no PIN":
//   - a persistent strict-read FAILURE (after bounded retry) ⇒ RECOVERY state
//     (authState.securityUnavailable === true) — NOT unlocked setup, NOT the
//     normal PIN lock, ZERO wallet access;
//   - genuine ABSENCE ⇒ unlocked setup (UNCHANGED);
//   - genuine wallet+PIN ⇒ locked (UNCHANGED);
//   - a TRANSIENT failure that succeeds on retry ⇒ proceeds to its normal state
//     and NEVER shows the recovery screen.
// This closes the pre-existing fail-OPEN documented on the former F-03 tests.
// ---------------------------------------------------------------------------
describe('AuthContext — TASK-213 fail-closed recovery on storage read failure', () => {
  it('(a) enters RECOVERY (securityUnavailable) when the strict PIN read FAILS at boot — never unlocked, never normal-locked', async () => {
    // A wallet is present and the PIN read throws (keychain unreadable). The old
    // behavior swallowed this to `hasPin=false` and slipped into unlocked setup;
    // now the strict read throws, bounded retry exhausts, and we fail CLOSED.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockRejectedValue(new Error('keychain read failed'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = await mountAuthWithRetries();

    expect(result.current.authState.securityUnavailable).toBe(true);
    // Zero wallet access: not authenticated, and NOT the unlocked setup state.
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('(b) enters RECOVERY when the strict WALLET read FAILS at boot', async () => {
    mockHasWalletStrict.mockRejectedValue(
      new Error('wallet store unavailable')
    );
    mockHasPinStrict.mockResolvedValue(true);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = await mountAuthWithRetries();

    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);

    errorSpy.mockRestore();
  });

  it('(c) genuine ABSENCE (no wallet / no PIN) ⇒ unlocked setup, NOT recovery (unchanged)', async () => {
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
  });

  it('(c2) genuine wallet present but no PIN ⇒ unlocked setup, NOT recovery', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(false);

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
    expect(result.current.authState.hasPin).toBe(false);
    // Route derives from hasWallet — a wallet exists here ⇒ Main (not Onboarding).
    expect(result.current.authState.hasWallet).toBe(true);
    expect(result.current.authState.authChecked).toBe(true);
  });

  it('(d) genuine wallet+PIN ⇒ locked, NOT recovery (unchanged)', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.hasPin).toBe(true);
    expect(result.current.authState.hasWallet).toBe(true);
    expect(result.current.authState.authChecked).toBe(true);
  });

  it('(e) a TRANSIENT strict-read failure that SUCCEEDS on retry proceeds normally (LOCKED) — no recovery screen', async () => {
    // First attempt: the PIN read throws; the retry then succeeds. The app must
    // recover to its true state (wallet+PIN ⇒ LOCKED) and NEVER show recovery.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict
      .mockRejectedValueOnce(new Error('transient keychain unavailability'))
      .mockResolvedValue(true);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = await mountAuthWithRetries();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    // Retry actually happened (more than one strict-read attempt).
    expect(mockHasPinStrict.mock.calls.length).toBeGreaterThan(1);
    // A transient, recovered failure logs nothing at error level.
    expect(errorSpy).not.toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('(e2) a TRANSIENT failure that recovers into genuine ABSENCE ⇒ unlocked setup, no recovery', async () => {
    mockHasWalletStrict
      .mockRejectedValueOnce(new Error('transient wallet-store hiccup'))
      .mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);

    const { result } = await mountAuthWithRetries();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
  });

  it('(f) recovery Retry (recheckAuthState) re-runs the check and RECOVERS when storage becomes readable', async () => {
    // Boot into recovery via a persistent failure.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockRejectedValue(new Error('keychain unreadable'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = await mountAuthWithRetries();
    expect(result.current.authState.securityUnavailable).toBe(true);

    // Storage becomes readable; the Retry button calls recheckAuthState.
    mockHasPinStrict.mockReset();
    mockHasPinStrict.mockResolvedValue(true);

    await act(async () => {
      await result.current.recheckAuthState();
    });
    await flushWithRetries();

    // Recovered: no longer securityUnavailable, and now correctly LOCKED
    // (wallet+PIN). The recovery state is never permanently stuck.
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    // Codex round-2 guard: after recovery the AUTHORITATIVE hasWallet is correct
    // (true ⇒ the navigator derives route=Main, never a stale unguarded
    // Onboarding). The route is a single source of truth = this verdict.
    expect(result.current.authState.hasWallet).toBe(true);

    errorSpy.mockRestore();
  });

  it('(g) a HUNG strict read (never settles) TIMES OUT, retries, and fails CLOSED to recovery — never stuck behind the splash', async () => {
    // No-stuck regression (TASK-213 Codex round-4 P2): a strict read that never
    // resolves NOR rejects. Without bounded retries, checkInitialAuthState
    // would never reach a terminal setAuthState — authChecked stays false, the
    // navigator renders null under the splash forever, and the 10s watchdog only
    // hides the splash onto a BLANK screen. Once the last window expires,
    // boot fails CLOSED to recovery.
    mockHasWalletStrict.mockResolvedValue(true);
    // A promise that never settles, returned on every attempt.
    const neverSettles = new Promise<boolean>(() => {});
    mockHasPinStrict.mockReturnValue(neverSettles);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const rendered = await renderHook(() => useAuth(), { wrapper });
    // Pump fake timers well past the 5.1 s retry window.
    await act(async () => {
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
      }
    });

    // Settled into recovery (NOT left indeterminate behind the splash).
    expect(rendered.result.current.authState.authChecked).toBe(true);
    expect(rendered.result.current.authState.securityUnavailable).toBe(true);
    expect(rendered.result.current.authState.isAuthenticated).toBe(false);
    expect(rendered.result.current.authState.isLocked).toBe(true);
    // A fresh read was started after the first window expired.
    expect(mockHasPinStrict.mock.calls.length).toBeGreaterThan(1);
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('(h) a HUNG non-critical read (biometric/timeout) does NOT stall boot — falls back to defaults and still computes the lock verdict', async () => {
    // The non-critical biometric/isBiometricEnabled/getPinTimeout reads are on the
    // render-gating path now; a hang there must not strand boot. It times out to
    // the safe display defaults and the strict lock verdict still resolves.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    mockGetPinTimeout.mockReturnValue(new Promise<number>(() => {})); // hangs
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const rendered = await renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
      }
    });

    // Boot still reached a verdict (LOCKED wallet+PIN), NOT recovery, with the
    // default 5-min timeout after the non-critical read timed out.
    expect(rendered.result.current.authState.authChecked).toBe(true);
    expect(rendered.result.current.authState.securityUnavailable).toBe(false);
    expect(rendered.result.current.authState.isLocked).toBe(true);
    expect(rendered.result.current.authState.timeoutMinutes).toBe(5);
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('(i) Android swallow-to-null closure: a KEY-BEARING account + absent PIN ⇒ RECOVERY, never unlocked setup', async () => {
    // Codex round-4 P1: a pre-sentinel Android install whose keystore breaks on
    // its first post-upgrade boot has no presence sentinel, so hasPinStrict reads
    // the swallowed-to-null PIN as genuine ABSENCE (false). But a locally-key-
    // bearing (STANDARD) account CANNOT exist without a PIN, so this state is
    // impossible-genuine and must be a read failure ⇒ fail CLOSED to recovery
    // (NOT the unlocked setup branch that would offer to set a NEW PIN).
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(false); // swallowed-to-null on Android
    mockHasKeyBearing.mockResolvedValue(true); // durable, keystore-independent
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('(i2) a PIN-less wallet with NO key-bearing account (watch-only) ⇒ unlocked setup, NOT recovery', async () => {
    // The guard must NOT over-fire: a genuinely PIN-less watch-only wallet is a
    // legitimate boot state and must still reach the setup branch.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(false);
    mockHasKeyBearing.mockResolvedValue(false);

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
    expect(result.current.authState.hasPin).toBe(false);
  });

  // -------------------------------------------------------------------------
  // TASK-213 restore-before-PIN: the pin_setup_pending breadcrumb disambiguates
  // "key-bearing account + no readable PIN" between a genuine keystore break
  // (fail CLOSED to recovery) and a restore that persisted STANDARD accounts
  // before the PIN (route to SecuritySetup RESUME). The breadcrumb must NEVER
  // reopen the Android fail-open: a real, readable PIN self-heals any stale
  // breadcrumb, and an absent breadcrumb still routes a genuine break to recovery.
  // -------------------------------------------------------------------------
  it('(j) restore-before-PIN: key-bearing + no PIN + breadcrumb SET ⇒ resume SecuritySetup, NOT recovery/unlocked', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(false); // no PIN yet (restore not finished)
    mockHasKeyBearing.mockResolvedValue(true); // restore persisted STANDARD accounts
    mockIsPinSetupPending.mockResolvedValue(true); // durable breadcrumb present

    const { result } = await mountAuth();

    // Routes to SecuritySetup resume — never the recovery screen (whose Reset
    // would wipe the just-restored wallet).
    expect(result.current.authState.pinSetupResume).toBe(true);
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.authChecked).toBe(true);
    // AND still grants ZERO wallet access before the PIN is set (defense in depth:
    // the navigator routes to SecuritySetup, and Main stays lock-guarded).
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.hasWallet).toBe(true);
    expect(result.current.authState.hasPin).toBe(false);
  });

  it('(j2) genuine keystore break: key-bearing + no PIN + NO breadcrumb ⇒ RECOVERY (fail-closed, unchanged)', async () => {
    // The exact Android swallow-to-null scenario, breadcrumb ABSENT (default). Must
    // stay fail-closed — the breadcrumb fix must not weaken this.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(false);
    mockHasKeyBearing.mockResolvedValue(true);
    mockIsPinSetupPending.mockResolvedValue(false);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(result.current.authState.pinSetupResume).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(false);

    errorSpy.mockRestore();
  });

  it('(j3) TASK-508: key-bearing + breadcrumb SET but the strict PIN read ERRORS ⇒ RECOVERY, never a resume (a PIN that cannot be read is not a PIN that is absent)', async () => {
    // The breadcrumb is only trusted when the strict PIN read RESOLVED absent. A
    // read that throws (keychain unreadable) must fail closed even with a live
    // breadcrumb, or a real PIN that stopped reading could be set over.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockRejectedValue(new Error('keychain read failed'));
    mockHasKeyBearing.mockResolvedValue(true);
    mockIsPinSetupPending.mockResolvedValue(true);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = await mountAuthWithRetries();

    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(result.current.authState.pinSetupResume).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(false);

    errorSpy.mockRestore();
  });

  it('(k) anti-fail-open: a STALE breadcrumb + key-bearing wallet WITH a readable PIN ⇒ LOCKED (not resume), breadcrumb self-healed', async () => {
    // The dangerous case: a PIN was set (setupPin should have cleared it) but a
    // stale breadcrumb lingers. A readable PIN means the guard does NOT fire and
    // the self-heal clears the stale breadcrumb — so a LATER keystore break can
    // never later route to SecuritySetup over this protected wallet.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true); // PIN is readable
    mockHasKeyBearing.mockResolvedValue(true);
    mockIsPinSetupPending.mockResolvedValue(true); // stale breadcrumb

    const { result } = await mountAuth();

    // Normal locked boot — NOT resume, NOT recovery.
    expect(result.current.authState.pinSetupResume).toBe(false);
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.hasPin).toBe(true);
    // Self-heal fired: the stale breadcrumb was cleared on this readable-PIN boot.
    expect(mockClearPinSetupPending).toHaveBeenCalled();
  });

  it('(k2) self-heal on a normal wallet+PIN boot: a stale breadcrumb is cleared even without a key-bearing account', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    mockHasKeyBearing.mockResolvedValue(false);
    mockIsPinSetupPending.mockResolvedValue(true);

    const { result } = await mountAuth();

    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.pinSetupResume).toBe(false);
    expect(mockClearPinSetupPending).toHaveBeenCalled();
  });

  it('(l) breadcrumb does NOT perturb genuine absence: no wallet + breadcrumb SET ⇒ unlocked setup, not resume', async () => {
    // The guard requires a key-bearing account; a breadcrumb alone must never
    // force the resume/recovery path on a genuinely empty install.
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);
    mockHasKeyBearing.mockResolvedValue(false);
    mockIsPinSetupPending.mockResolvedValue(true);

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.pinSetupResume).toBe(false);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
  });

  it('(m) a HUNG breadcrumb read does NOT stall boot — times out and fails CLOSED to recovery', async () => {
    // No-stuck (Codex round-5 finding 2): isPinSetupPending is on the boot path in
    // the key-bearing guard. A read that never settles must NOT leave boot awaiting
    // forever (authChecked false behind the splash). withTimeout converts the hang
    // into `false` ⇒ the guard falls through to RECOVERY (fail-closed), never a
    // wrongful resume and never a stall.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(false);
    mockHasKeyBearing.mockResolvedValue(true);
    mockIsPinSetupPending.mockReturnValue(new Promise<boolean>(() => {})); // hangs
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const rendered = await renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
      }
    });

    expect(rendered.result.current.authState.authChecked).toBe(true);
    expect(rendered.result.current.authState.securityUnavailable).toBe(true);
    expect(rendered.result.current.authState.pinSetupResume).toBe(false);
    expect(rendered.result.current.authState.isAuthenticated).toBe(false);

    errorSpy.mockRestore();
  });

  it('(n) a HUNG self-heal clear does NOT stall boot — the verdict still settles (LOCKED)', async () => {
    // The readable-PIN self-heal clear is AWAITED (durable) but bounded, so a
    // wedged removeItem cannot strand boot. It times out and the lock verdict
    // still resolves.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    mockHasKeyBearing.mockResolvedValue(false);
    mockIsPinSetupPending.mockResolvedValue(true);
    mockClearPinSetupPending.mockReturnValue(new Promise<void>(() => {})); // hangs

    const rendered = await renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
      }
    });

    expect(rendered.result.current.authState.authChecked).toBe(true);
    expect(rendered.result.current.authState.isLocked).toBe(true);
    expect(rendered.result.current.authState.securityUnavailable).toBe(false);
  });

  it('never RETRIES a genuine absence — a false-resolving strict read reads exactly once', async () => {
    // Absence must NOT be retried (only failures are). One attempt, no backoff.
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);

    await mountAuth();

    expect(mockHasWalletStrict).toHaveBeenCalledTimes(1);
    expect(mockHasPinStrict).toHaveBeenCalledTimes(1);
  });

  it('computes LOCKED for a passphrase-protected wallet launch (timeout=never)', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    mockGetPinTimeout.mockResolvedValue('never');

    const { result } = await mountAuth();

    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.hasPin).toBe(true);
    expect(result.current.authState.timeoutMinutes).toBe('never');
    expect(result.current.authState.securityUnavailable).toBe(false);
  });

  it('stays LOCKED (not recovery) when a NON-critical read (pin-timeout) fails for a wallet+PIN', async () => {
    // getPinTimeout is display/config only: its failure must fall back to the
    // 5-min default and NOT drive the lock/recovery decision.
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    mockGetPinTimeout.mockRejectedValue(new Error('timeout read failed'));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.timeoutMinutes).toBe(5);

    warnSpy.mockRestore();
  });

  it('computes LOCKED on a biometric-invalidated launch (enrollment gone) — never unlocks, biometrics disabled', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    mockIsBiometricEnabled.mockResolvedValue(true);
    (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValueOnce(
      false
    );

    const { result } = await mountAuth();

    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.biometricEnabled).toBe(false);
    expect(result.current.authState.securityUnavailable).toBe(false);
  });

  it('computes LOCKED even when the biometric availability probe THROWS (wallet+PIN)', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    (LocalAuthentication.hasHardwareAsync as jest.Mock).mockRejectedValueOnce(
      new Error('native biometric probe failed')
    );
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const { result } = await mountAuth();

    // The biometric probe throw is swallowed to "unavailable"; it does NOT
    // trigger recovery (only the strict lock-determining reads can).
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.biometricEnabled).toBe(false);
    expect(result.current.authState.securityUnavailable).toBe(false);

    warnSpy.mockRestore();
  });

  // Parity table: the strict probe chain computes the SAME locked/unlocked
  // decision as `!hasWallet || !hasPin` ⇒ unlocked setup, and never recovery.
  const parityCases: {
    name: string;
    hasWallet: boolean;
    hasPin: boolean;
    expectedLocked: boolean;
  }[] = [
    {
      name: 'wallet + PIN',
      hasWallet: true,
      hasPin: true,
      expectedLocked: true,
    },
    {
      name: 'wallet + no PIN',
      hasWallet: true,
      hasPin: false,
      expectedLocked: false,
    },
    {
      name: 'no wallet + PIN',
      hasWallet: false,
      hasPin: true,
      expectedLocked: false,
    },
    {
      name: 'no wallet + no PIN',
      hasWallet: false,
      hasPin: false,
      expectedLocked: false,
    },
  ];

  it.each(parityCases)(
    'parity: $name ⇒ locked=$expectedLocked, recovery=false',
    async ({ hasWallet, hasPin, expectedLocked }) => {
      mockHasWalletStrict.mockResolvedValue(hasWallet);
      mockHasPinStrict.mockResolvedValue(hasPin);

      const { result } = await mountAuth();

      const unlockedSetup = !hasWallet || !hasPin;
      expect(unlockedSetup).toBe(!expectedLocked);

      expect(result.current.authState.isLocked).toBe(expectedLocked);
      expect(result.current.authState.isAuthenticated).toBe(!expectedLocked);
      expect(result.current.authState.securityUnavailable).toBe(false);
    }
  );
});

// TASK-222 Component 3 — the boot-reconcile hook's INTEGRATION into
// checkInitialAuthState (the reconcile itself is unit-tested in
// crossStoreReconcile.test.ts). These cover the acceptance criteria a unit test
// of the pure function cannot: never blocks boot, the post-phantom-prune verdict
// refresh, fail-safe on refresh failure, and the one-shot boot latch.
describe('AuthContext — TASK-222 boot reconcile hook', () => {
  it('never blocks boot: a reconcile REJECTION is swallowed and boot still reaches a terminal verdict', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    mockReconcile.mockRejectedValue(new Error('reconcile boom'));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const { result } = await mountAuth();

    // Verdict comes from the strict reads; the reconcile failure is ignored.
    expect(result.current.authState.authChecked).toBe(true);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.hasWallet).toBe(true);

    warnSpy.mockRestore();
  });

  it('phantom prune that empties the wallet REFRESHES the verdict to onboarding', async () => {
    // Boot verdict reads wallet+PIN present (⇒ would be LOCKED); the reconcile
    // reports it pruned a phantom, so the refresh re-reads the now-empty store.
    mockHasWalletStrict.mockResolvedValueOnce(true).mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValueOnce(true).mockResolvedValue(false);
    mockReconcile.mockResolvedValue({
      ...RECONCILE_NOOP,
      phantomAccountsPruned: ['acct-1'],
    });

    const { result } = await mountAuth();

    // Refreshed signals: no wallet ⇒ unlocked onboarding, not a locked ghost.
    expect(result.current.authState.hasWallet).toBe(false);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.authChecked).toBe(true);
  });

  it('a REFRESH failure after a phantom prune keeps the prior LOCKED verdict (never falls open)', async () => {
    mockHasWalletStrict
      .mockResolvedValueOnce(true) // boot verdict: wallet present
      .mockRejectedValue(new Error('refresh read boom')); // refresh fails
    mockHasPinStrict.mockResolvedValue(true);
    mockReconcile.mockResolvedValue({
      ...RECONCILE_NOOP,
      phantomAccountsPruned: ['acct-1'],
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const { result } = await mountAuth();

    // Refresh threw ⇒ keep the pre-reconcile fail-safe verdict (LOCKED).
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.hasWallet).toBe(true);
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.authChecked).toBe(true);

    warnSpy.mockRestore();
  });

  it('runs the reconcile at boot exactly ONCE and NOT again on recheckAuthState (one-shot latch)', async () => {
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);

    const { result } = await mountAuth();
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    // Boot is the one caller that may drop completed creations' journal entries.
    expect(mockReconcile).toHaveBeenCalledWith({ dropCompletedCreates: true });

    // A mid-session recheck (as ChangePinScreen / LockScreen trigger) must NOT
    // re-arm the ownership-unchecked reconcile against a possible live creation.
    await act(async () => {
      await result.current.recheckAuthState();
    });
    await flush();

    expect(mockReconcile).toHaveBeenCalledTimes(1);
  });
});

describe('AuthContext — PIN unlock', () => {
  it('unlocks with a valid PIN and populates the session vault + lock signal', async () => {
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlock(TEST_PIN);
    });

    expect(ok).toBe(true);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
    expect(result.current.authState.sessionId).toBe('test-session-id');
    expect(mockVaultSet).toHaveBeenCalledWith(TEST_PIN, 'pin');
    expect(mockSetUnlocked).toHaveBeenCalledWith(true);
  });

  it('after the unlock, releases wallet-owned quarantine entries before the sweep', async () => {
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlock(TEST_PIN);
    });
    await flush();

    expect(ok).toBe(true);
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockMigrate).toHaveBeenCalledTimes(1);
    expect(mockRelease.mock.invocationCallOrder[0]).toBeLessThan(
      mockMigrate.mock.invocationCallOrder[0]
    );
  });

  it('a failed quarantine release neither fails the unlock nor stops the sweep', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockRelease.mockRejectedValue(new Error('registry write failed'));
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlock(TEST_PIN);
    });
    await flush();

    expect(ok).toBe(true);
    expect(result.current.authState.isLocked).toBe(false);
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockMigrate).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      '[unlock] quarantine release failed:',
      expect.anything()
    );
    warnSpy.mockRestore();
  });

  it('rejects an invalid PIN and stays locked without touching the vault', async () => {
    mockVerifyPin.mockResolvedValue(false);
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlock(TEST_PIN);
    });

    expect(ok).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(mockVaultSet).not.toHaveBeenCalled();
  });

  it('rejects an empty secret without calling verifyPin', async () => {
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlock('');
    });

    expect(ok).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(mockVerifyPin).not.toHaveBeenCalled();
  });

  it('a failed credential-kind read after a valid PIN stays locked (TASK-455)', async () => {
    // getCredentialSource() now throws on a read failure instead of resolving
    // null (which the unlock defaulted to 'pin').
    (
      AccountSecureStorage.getCredentialSource as jest.Mock
    ).mockRejectedValueOnce(new Error('keychain unavailable'));
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlock(TEST_PIN);
    });

    expect(ok).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(mockVaultSet).not.toHaveBeenCalled();
  });
});

describe('AuthContext — old-PIN verify for a restore (TASK-504)', () => {
  it('a valid PIN fills the vault and reports its epoch, with no sweep and no session change', async () => {
    const { result } = await mountAuth();
    const before = result.current.authState;

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.unlockForRestore(TEST_PIN);
    });

    expect(outcome).toEqual({ status: 'verified', epoch: 7 });
    expect(mockVaultSet).toHaveBeenCalledWith(TEST_PIN, 'pin');
    expect(AccountSecureStorage.migrateAllAccountsToV2).not.toHaveBeenCalled();
    // The app is not unlocked by this verify (boot already signalled locked).
    expect(mockSetUnlocked).not.toHaveBeenCalledWith(true);
    expect(result.current.authState.isLocked).toBe(before.isLocked);
    expect(result.current.authState.isAuthenticated).toBe(
      before.isAuthenticated
    );
    expect(result.current.authState.sessionId).toBe(before.sessionId);
  });

  it('a check that ends after the screen was left fills nothing and says cancelled', async () => {
    const { result } = await mountAuth();
    let current = true;
    let outcome: unknown;
    mockVerifyPin.mockImplementationOnce(async () => {
      // The screen is left while the PIN is being checked.
      current = false;
      return true;
    });
    await act(async () => {
      outcome = await result.current.unlockForRestore(TEST_PIN, () => current);
    });
    expect(outcome).toEqual({ status: 'cancelled' });
    expect(mockVaultSet).not.toHaveBeenCalled();
  });

  it('a wrong PIN fills nothing', async () => {
    mockVerifyPin.mockResolvedValue(false);
    const { result } = await mountAuth();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.unlockForRestore(TEST_PIN);
    });
    expect(outcome).toEqual({ status: 'invalid' });
    expect(mockVaultSet).not.toHaveBeenCalled();
  });

  it('an empty secret never reaches verifyPin', async () => {
    const { result } = await mountAuth();
    await act(async () => {
      await result.current.unlockForRestore('');
    });
    expect(mockVerifyPin).not.toHaveBeenCalled();
  });

  it('a pending wipe refuses before the PIN is checked', async () => {
    const { result } = await mountAuth();
    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockRejectedValueOnce(new WipeIncompleteError(['k']));
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.unlockForRestore(TEST_PIN);
    });
    await flush();
    mockReadWipeIntent.mockResolvedValue(false);
    expect(outcome).toEqual({ status: 'wipe_pending' });
    expect(mockVerifyPin).not.toHaveBeenCalled();
    expect(mockVaultSet).not.toHaveBeenCalled();
  });

  it('a failed credential-kind read after a valid PIN fills nothing', async () => {
    (
      AccountSecureStorage.getCredentialSource as jest.Mock
    ).mockRejectedValueOnce(new Error('keychain unavailable'));
    const { result } = await mountAuth();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.unlockForRestore(TEST_PIN);
    });
    expect(outcome).toEqual({ status: 'unreadable' });
    expect(mockVaultSet).not.toHaveBeenCalled();
  });

  it.each([
    ['reports an unreadable PIN', async () => 'unreadable' as const],
    ['throws', () => Promise.reject(new Error('keychain unavailable'))],
  ])('a check that %s says unreadable and fills nothing', async (_, check) => {
    const spy = jest
      .spyOn(AccountSecureStorage, 'checkPin')
      .mockImplementationOnce(check);
    const { result } = await mountAuth();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.unlockForRestore(TEST_PIN);
    });
    spy.mockRestore();
    expect(outcome).toEqual({ status: 'unreadable' });
    expect(mockVaultSet).not.toHaveBeenCalled();
  });

  it('clearRestoreVault keeps its identity across provider renders', async () => {
    const { result } = await mountAuth();
    const first = result.current.clearRestoreVault;
    // A timeout refresh sets auth state, so the provider renders again.
    const stateBefore = result.current.authState;
    await act(async () => {
      await result.current.updateTimeoutSetting();
    });
    expect(result.current.authState).not.toBe(stateBefore);
    await act(async () => {
      await result.current.unlockForRestore(TEST_PIN);
    });
    expect(result.current.clearRestoreVault).toBe(first);
  });

  it('clearRestoreVault empties the vault', async () => {
    const { result } = await mountAuth();
    await act(async () => {
      result.current.clearRestoreVault();
    });
    expect(SessionKeyVault.clear).toHaveBeenCalledTimes(1);
  });
});

describe('AuthContext — enabling biometrics (TASK-455)', () => {
  it('a failed PIN presence read refuses: nothing is stored or enabled', async () => {
    const { result } = await mountAuth();
    mockHasPin.mockRejectedValueOnce(new Error('keychain unavailable'));

    await act(async () => {
      await expect(result.current.enableBiometrics(true)).rejects.toThrow(
        'keychain unavailable'
      );
    });

    expect(AccountSecureStorage.setBiometricSecret).not.toHaveBeenCalled();
    expect(AccountSecureStorage.setBiometricEnabled).not.toHaveBeenCalled();
  });
});

describe('AuthContext — biometric unlock', () => {
  it('unlocks on biometric success', async () => {
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlockWithBiometrics();
    });

    expect(ok).toBe(true);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
    // The unlock MUST route through the biometric gate + vault-population path,
    // not just flip flags — otherwise a regression could "unlock" without ever
    // authenticating or loading the session vault.
    expect(mockBiometricUnlock).toHaveBeenCalledWith('Unlock your wallet');
    expect(mockSetUnlocked).toHaveBeenCalledWith(true);
  });

  it('after a biometric unlock, releases wallet-owned quarantine entries before the sweep', async () => {
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlockWithBiometrics();
    });
    await flush();

    expect(ok).toBe(true);
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockMigrate).toHaveBeenCalledTimes(1);
    expect(mockRelease.mock.invocationCallOrder[0]).toBeLessThan(
      mockMigrate.mock.invocationCallOrder[0]
    );
  });

  it('a failed quarantine release neither fails a biometric unlock nor stops the sweep', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockRelease.mockRejectedValue(new Error('registry write failed'));
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlockWithBiometrics();
    });
    await flush();

    expect(ok).toBe(true);
    expect(result.current.authState.isLocked).toBe(false);
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockMigrate).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      '[unlock] quarantine release failed:',
      expect.anything()
    );
    warnSpy.mockRestore();
  });

  it('stays locked when biometric auth is cancelled', async () => {
    mockBiometricUnlock.mockResolvedValue({ status: 'cancelled' });
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlockWithBiometrics();
    });

    expect(ok).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    // Went through the biometric gate, and a cancel must NOT flip the lock
    // signal to unlocked.
    expect(mockBiometricUnlock).toHaveBeenCalledWith('Unlock your wallet');
    expect(mockSetUnlocked).not.toHaveBeenCalledWith(true);
  });

  it('disables biometrics on an invalidation and stays locked (never asks for the mnemonic)', async () => {
    mockBiometricUnlock.mockResolvedValue({ status: 'invalidated' });
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlockWithBiometrics();
    });

    expect(ok).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.biometricEnabled).toBe(false);
    // The gate ran and the lock signal was never flipped to unlocked.
    expect(mockBiometricUnlock).toHaveBeenCalledWith('Unlock your wallet');
    expect(mockSetUnlocked).not.toHaveBeenCalledWith(true);
  });

  it('refuses biometric unlock when biometrics are not enabled', async () => {
    mockIsBiometricEnabled.mockResolvedValue(false);
    const { result } = await mountAuth();

    let ok!: boolean;
    await act(async () => {
      ok = await result.current.unlockWithBiometrics();
    });

    expect(ok).toBe(false);
    expect(mockBiometricUnlock).not.toHaveBeenCalled();
    expect(result.current.authState.isLocked).toBe(true);
  });
});

describe('AuthContext — inactivity timeout lock', () => {
  it('locks the session and runs teardown after the inactivity window elapses', async () => {
    const { result } = await mountAuth();

    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });
    expect(result.current.authState.isLocked).toBe(false);

    mockEnterLocked.mockClear();

    // Advance past the 5-minute timeout; the session timer + activity interval
    // both route inactivity through lock().
    await act(async () => {
      jest.advanceTimersByTime(5 * 60 * 1000 + 1000);
      await Promise.resolve();
    });

    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.sessionId).toBeNull();
    // Single teardown path must have fired (session vault / caches).
    expect(mockEnterLocked).toHaveBeenCalled();
  });

  it('a touch reported by a create screen is activity', async () => {
    UserActivitySignal.resetForTests();
    const { result } = await mountAuth();
    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });

    // Four minutes writing a phrase, then a touch on the screen.
    await act(async () => {
      jest.advanceTimersByTime(4 * 60 * 1000);
      UserActivitySignal.report();
      await Promise.resolve();
    });
    // Six minutes after unlock, two after the touch: still unlocked.
    await act(async () => {
      jest.advanceTimersByTime(2 * 60 * 1000);
      await Promise.resolve();
    });
    expect(result.current.authState.isLocked).toBe(false);

    // With no further touch, the timeout runs out from the last one.
    await act(async () => {
      jest.advanceTimersByTime(3 * 60 * 1000 + 31 * 1000);
      await Promise.resolve();
    });
    expect(result.current.authState.isLocked).toBe(true);
  });

  it('setting the first PIN after a long setup is activity, so it does not lock at once', async () => {
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);
    const { result } = await mountAuth();
    expect(result.current.authState.isAuthenticated).toBe(true);

    // A slow onboarding: the phrase is written down for longer than the
    // 5-minute timeout while no PIN exists, so nothing can lock yet.
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.setupPin(TEST_PIN);
    });
    // The next activity checks run with a PIN set; the timeout starts now.
    await act(async () => {
      jest.advanceTimersByTime(60 * 1000);
      await Promise.resolve();
    });

    expect(result.current.authState.hasPin).toBe(true);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
  });

  it('does NOT lock while activity keeps getting refreshed', async () => {
    const { result } = await mountAuth();

    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });

    // Repeatedly poke activity every 2 minutes across a 6-minute span.
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        jest.advanceTimersByTime(2 * 60 * 1000);
        result.current.updateActivity();
        await Promise.resolve();
      });
    }

    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
  });
});

describe('AuthContext — activity renders nothing', () => {
  const MINUTE = 60 * 1000;

  // An unlocked session whose consumer reports each of its renders.
  const countedSession = async () => {
    UserActivitySignal.resetForTests();
    const onRender = jest.fn();
    const rendered = await renderHook(
      () => {
        onRender();
        return useAuth();
      },
      { wrapper }
    );
    await flush();
    onRender.mockClear();
    await act(async () => {
      await rendered.result.current.unlock(TEST_PIN);
    });
    // The counter does see a state change.
    expect(onRender).toHaveBeenCalled();
    expect(rendered.result.current.authState.isLocked).toBe(false);
    return { ...rendered, onRender };
  };

  it.each([
    [
      'updateActivity()',
      (auth: ReturnType<typeof useAuth>) => auth.updateActivity(),
    ],
    ['a reported touch', () => UserActivitySignal.report()],
  ])('%s does not render a useAuth() consumer', async (_name, touch) => {
    const { result, onRender } = await countedSession();
    await act(async () => {
      jest.advanceTimersByTime(4 * MINUTE);
      await Promise.resolve();
    });
    onRender.mockClear();
    const stateBefore = result.current.authState;

    await act(async () => {
      touch(result.current);
    });

    expect(onRender).not.toHaveBeenCalled();
    expect(result.current.authState).toBe(stateBefore);

    // The touch still counted: six minutes after the unlock, two after it.
    await act(async () => {
      jest.advanceTimersByTime(2 * MINUTE);
      await Promise.resolve();
    });
    expect(result.current.authState.isLocked).toBe(false);
  });
});

describe('AuthContext — changing the auto-lock timeout', () => {
  const MINUTE = 60 * 1000;
  // Mirrors ACTIVITY_CHECK_INTERVAL in AuthContext.
  const CHECK_INTERVAL = 30 * 1000;

  // Boot with the given stored timeout, then unlock with the PIN.
  const unlockedSession = async (initialTimeout: number | 'never') => {
    mockGetPinTimeout.mockResolvedValue(initialTimeout);
    const rendered = await mountAuth();
    await act(async () => {
      await rendered.result.current.unlock(TEST_PIN);
    });
    expect(rendered.result.current.authState.isLocked).toBe(false);
    expect(rendered.result.current.authState.timeoutMinutes).toBe(
      initialTimeout
    );
    return rendered;
  };

  const advance = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
      await Promise.resolve();
    });
  };

  const changeTimeoutTo = async (
    rendered: Awaited<ReturnType<typeof unlockedSession>>,
    next: number | 'never'
  ) => {
    mockGetPinTimeout.mockResolvedValue(next);
    await act(async () => {
      await rendered.result.current.updateTimeoutSetting();
    });
    expect(rendered.result.current.authState.timeoutMinutes).toBe(next);
  };

  it('timeoutRaisedAfterActivity_locksOnNewTimeout', async () => {
    const rendered = await unlockedSession(1);

    await act(async () => {
      rendered.result.current.updateActivity();
    });
    await changeTimeoutTo(rendered, 5);

    // The old one-minute timer must not fire.
    await advance(90 * 1000);
    expect(rendered.result.current.authState.isLocked).toBe(false);

    // Still inside the new five-minute window.
    await advance(3 * MINUTE);
    expect(rendered.result.current.authState.isLocked).toBe(false);

    // Past five minutes after the activity, plus one check interval.
    await advance(5 * MINUTE + CHECK_INTERVAL - (90 * 1000 + 3 * MINUTE));
    expect(rendered.result.current.authState.isLocked).toBe(true);
    expect(rendered.result.current.authState.isAuthenticated).toBe(false);
  });

  it('timeoutSetToNeverAfterActivity_neverLocks', async () => {
    const rendered = await unlockedSession(1);

    await act(async () => {
      rendered.result.current.updateActivity();
    });
    await changeTimeoutTo(rendered, 'never');

    await advance(10 * MINUTE);
    expect(rendered.result.current.authState.isLocked).toBe(false);
    expect(rendered.result.current.authState.isAuthenticated).toBe(true);
  });

  it('staleUpdateActivityReference_usesCurrentTimeout', async () => {
    const rendered = await unlockedSession(1);

    // A caller that captured updateActivity while the timeout was one minute.
    const staleUpdateActivity = rendered.result.current.updateActivity;

    await changeTimeoutTo(rendered, 5);

    await act(async () => {
      staleUpdateActivity();
    });

    await advance(90 * 1000);
    expect(rendered.result.current.authState.isLocked).toBe(false);
  });

  it('timeoutLoweredAfterActivity_locksOnNewTimeout', async () => {
    const rendered = await unlockedSession(5);

    await act(async () => {
      rendered.result.current.updateActivity();
    });
    await changeTimeoutTo(rendered, 1);

    // One minute after the activity plus one check interval.
    await advance(MINUTE + CHECK_INTERVAL);
    expect(rendered.result.current.authState.isLocked).toBe(true);
    expect(rendered.result.current.authState.isAuthenticated).toBe(false);
  });

  // The idle deadline of the periodic check alone. A timeout change clears the
  // one-shot session timer and restarts the check, so from there only the check
  // can lock. It locks on its first run past the deadline.
  describe('the periodic check', () => {
    const expectLocksAfter = async (
      rendered: Awaited<ReturnType<typeof unlockedSession>>,
      remaining: number
    ) => {
      await advance(remaining);
      expect(rendered.result.current.authState.isLocked).toBe(false);
      await advance(CHECK_INTERVAL);
      expect(rendered.result.current.authState.isLocked).toBe(true);
      expect(rendered.result.current.authState.isAuthenticated).toBe(false);
    };

    it('measures from the last updateActivity()', async () => {
      const rendered = await unlockedSession(10);
      await advance(4 * MINUTE);
      await act(async () => {
        rendered.result.current.updateActivity();
      });
      await changeTimeoutTo(rendered, 5);

      await expectLocksAfter(rendered, 5 * MINUTE);
    });

    it('measures from a return within the background grace period', async () => {
      const rendered = await unlockedSession(10);
      await advance(4 * MINUTE);
      await act(async () => {
        appStateHandler!('background');
      });
      await advance(30 * 1000);
      await act(async () => {
        appStateHandler!('active');
      });
      await changeTimeoutTo(rendered, 5);

      await expectLocksAfter(rendered, 5 * MINUTE);
    });

    it('is not moved by a recheck of a live session', async () => {
      const rendered = await unlockedSession(10);
      await advance(3 * MINUTE);
      await changeTimeoutTo(rendered, 5);
      await advance(MINUTE);
      const { sessionId } = rendered.result.current.authState;
      await act(async () => {
        await rendered.result.current.recheckAuthState();
      });
      // The recheck kept the session.
      expect(rendered.result.current.authState.isLocked).toBe(false);
      expect(rendered.result.current.authState.sessionId).toBe(sessionId);

      // Four of the five minutes since the unlock are gone.
      await expectLocksAfter(rendered, MINUTE);
    });

    it('measures from mount before any activity, whatever renders since', async () => {
      // A PIN left without a wallet: setup access, with no unlock and no touch.
      mockHasWalletStrict.mockResolvedValue(false);
      mockGetPinTimeout.mockResolvedValue(10);
      const rendered = await mountAuth();
      expect(rendered.result.current.authState).toMatchObject({
        isLocked: false,
        isAuthenticated: true,
        hasPin: true,
      });
      await advance(4 * MINUTE);
      await changeTimeoutTo(rendered, 5);

      await expectLocksAfter(rendered, MINUTE);
    });
  });
});

describe('AuthContext — unlocking after a long time on the lock screen', () => {
  const MINUTE = 60 * 1000;

  it.each([
    ['a PIN', (auth: ReturnType<typeof useAuth>) => auth.unlock(TEST_PIN)],
    [
      'biometrics',
      (auth: ReturnType<typeof useAuth>) => auth.unlockWithBiometrics(),
    ],
  ])('%s starts a fresh idle window', async (_name, unlockWith) => {
    const { result } = await mountAuth();
    const advance = async (ms: number) => {
      await act(async () => {
        jest.advanceTimersByTime(ms);
        await Promise.resolve();
      });
    };
    // Four times the five-minute timeout.
    await advance(20 * MINUTE);
    await act(async () => {
      await unlockWith(result.current);
    });
    expect(result.current.authState.isLocked).toBe(false);

    // The next check does not lock, nor does any other inside the window.
    await advance(30 * 1000);
    expect(result.current.authState.isLocked).toBe(false);
    await advance(4 * MINUTE + 29 * 1000);
    expect(result.current.authState.isLocked).toBe(false);

    await advance(31 * 1000);
    expect(result.current.authState.isLocked).toBe(true);
  });
});

describe('AuthContext — background/foreground app-state lock', () => {
  it('locks after the background grace period expires', async () => {
    const { result } = await mountAuth();

    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });
    expect(result.current.authState.isLocked).toBe(false);
    expect(appStateHandler).toBeDefined();

    // App backgrounds -> a 60s grace timer is armed.
    await act(async () => {
      appStateHandler!('background');
      await Promise.resolve();
    });

    mockEnterLocked.mockClear();

    // Grace period elapses without returning -> auto-lock.
    await act(async () => {
      jest.advanceTimersByTime(60 * 1000 + 1000);
      await Promise.resolve();
    });

    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(mockEnterLocked).toHaveBeenCalled();
  });

  it('stays unlocked when returning to foreground within the grace period', async () => {
    const { result } = await mountAuth();

    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });

    await act(async () => {
      appStateHandler!('background');
      await Promise.resolve();
    });

    // Return well within the 60s grace window.
    await act(async () => {
      jest.advanceTimersByTime(10 * 1000);
      appStateHandler!('active');
      await Promise.resolve();
    });

    // And let more (formerly-grace) time pass to prove the timer was cancelled.
    await act(async () => {
      jest.advanceTimersByTime(60 * 1000);
      await Promise.resolve();
    });

    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.isAuthenticated).toBe(true);
  });

  // FIXED (TASK-165): Lock-BYPASS on a suspended app. The AppState 'change'
  // handler used to close over a STALE `authState.backgroundedAt` (null from the
  // first render); the only thing that locked after backgrounding was the 60s JS
  // setTimeout. If the OS suspended the JS runtime (common on real devices) that
  // timer never fired, and on a post-grace foreground return the handler read the
  // stale null so the `now - backgroundedAt > grace` branch was skipped and the
  // wallet stayed UNLOCKED. The handler now reads a synchronous `backgroundedAtRef`
  // written the instant we background (render-independent), so a post-grace
  // foreground return locks even when the timer never fired.
  it('locks on foreground return after the grace window when the background timer never fired (suspended app)', async () => {
    const { result } = await mountAuth();

    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });
    expect(result.current.authState.isLocked).toBe(false);

    const t0 = Date.now();

    // App backgrounds; a 60s JS lock timer is armed.
    await act(async () => {
      appStateHandler!('background');
      await Promise.resolve();
    });

    // Model a SUSPENDED app: the JS runtime was frozen so the armed background
    // timer never ran, yet real wall-clock time advanced well past the grace
    // window. setSystemTime moves Date.now WITHOUT firing any pending timer.
    await act(async () => {
      jest.setSystemTime(t0 + 60 * 1000 + 5000);
      appStateHandler!('active');
      await Promise.resolve();
    });

    // SECURITY EXPECTATION: must be locked. Currently stays unlocked (bug).
    expect(result.current.authState.isLocked).toBe(true);
  });

  // FIXED (TASK-165, Codex diff-review P1): iOS returns to the foreground via
  // background -> inactive -> active. The foreground decision must NOT gate on
  // `previousAppState === 'background'` — an intervening 'inactive' would make
  // the 'active' event skip the expiry check, re-opening the suspend bypass on
  // iOS. Gating on the synchronous `backgroundedAtRef` instead means any
  // 'active' with a pending background marker is evaluated.
  it('locks on an iOS background -> inactive -> active return after the grace window', async () => {
    const { result } = await mountAuth();

    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });
    expect(result.current.authState.isLocked).toBe(false);

    const t0 = Date.now();

    await act(async () => {
      appStateHandler!('background');
      await Promise.resolve();
    });

    // Suspended past the grace window, then the iOS wake sequence: an 'inactive'
    // event precedes 'active'. The armed 60s timer never fired (JS was frozen).
    await act(async () => {
      jest.setSystemTime(t0 + 60 * 1000 + 5000);
      appStateHandler!('inactive');
      appStateHandler!('active');
      await Promise.resolve();
    });

    expect(result.current.authState.isLocked).toBe(true);
  });

  // FIXED (TASK-165, Codex diff-review P2): the grace window is measured from
  // the FIRST background event. A duplicate 'background' (iOS emits several)
  // must NOT reset the timestamp/timer, or an attacker/flaky OS could extend an
  // already-backgrounded unlocked session indefinitely.
  it('does not extend the grace window when a duplicate background event fires', async () => {
    const { result } = await mountAuth();

    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });
    expect(result.current.authState.isLocked).toBe(false);

    const t0 = Date.now();

    // First background starts the 60s window.
    await act(async () => {
      appStateHandler!('background');
      await Promise.resolve();
    });

    // A second background at 59s must be ignored (no timestamp/timer reset).
    await act(async () => {
      jest.setSystemTime(t0 + 59 * 1000);
      appStateHandler!('background');
      await Promise.resolve();
    });

    // Foreground at 61s — past grace measured from the FIRST background. If the
    // duplicate had reset the marker, elapsed would read 2s and stay unlocked.
    await act(async () => {
      jest.setSystemTime(t0 + 61 * 1000);
      appStateHandler!('active');
      await Promise.resolve();
    });

    expect(result.current.authState.isLocked).toBe(true);
  });
});

describe('AuthContext — unmount teardown (no leaks)', () => {
  it('clears its activity interval and session timeout on unmount', async () => {
    const rendered = await mountAuth();

    await act(async () => {
      await rendered.result.current.unlock(TEST_PIN);
    });

    // Sanity: an unlocked session has live timers (activity interval + session
    // timeout) — otherwise the cleanup assertion below would be vacuous.
    // (Absolute getTimerCount()===0 is NOT asserted: React's own scheduler
    // leaves framework timers behind on unmount that AuthContext neither owns
    // nor should clear.)
    expect(jest.getTimerCount()).toBeGreaterThan(0);

    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');

    await act(async () => {
      await rendered.unmount();
    });

    // The mount-effect cleanup clears the activity interval and the session
    // timeout it owns — the concrete no-leak guarantee for its own handles.
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(clearTimeoutSpy).toHaveBeenCalled();

    clearIntervalSpy.mockRestore();
    clearTimeoutSpy.mockRestore();
  });

  // FIXED (TASK-165): the mount useEffect used to call setupAppStateListener()
  // and discard its returned `() => subscription.remove()` cleanup — its own
  // cleanup only cleared timers, so the AppState subscription leaked on every
  // unmount. The effect now captures the remover and invokes it in its teardown.
  it('removes the AppState subscription on unmount (LEAK: remove() never called)', async () => {
    const rendered = await mountAuth();

    expect(appStateRemove).not.toHaveBeenCalled();

    await act(async () => {
      await rendered.unmount();
    });

    // Currently receives 0 calls — the subscription is leaked.
    expect(appStateRemove).toHaveBeenCalledTimes(1);
  });

  it('does not fire a lock after unmount even once the timeout window passes', async () => {
    const rendered = await mountAuth();

    await act(async () => {
      await rendered.result.current.unlock(TEST_PIN);
    });

    await act(async () => {
      await rendered.unmount();
    });

    mockEnterLocked.mockClear();

    // Advancing past the timeout must NOT trigger teardown — the timers are gone.
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
      await Promise.resolve();
    });

    expect(mockEnterLocked).not.toHaveBeenCalled();
  });

  it('does not fire the armed background-grace lock after unmount', async () => {
    const rendered = await mountAuth();

    await act(async () => {
      await rendered.result.current.unlock(TEST_PIN);
    });

    // Background the app so the 60s grace timer is ARMED before we unmount —
    // this is the timer the mount-effect cleanup must clear (regression guard:
    // dropping the backgroundTimer cleanup would let it fire post-unmount).
    await act(async () => {
      appStateHandler!('background');
      await Promise.resolve();
    });

    await act(async () => {
      await rendered.unmount();
    });

    mockEnterLocked.mockClear();

    // Grace window elapses after unmount — the cleared timer must never fire.
    await act(async () => {
      jest.advanceTimersByTime(60 * 1000 + 5000);
      await Promise.resolve();
    });

    expect(mockEnterLocked).not.toHaveBeenCalled();
  });
});

it.each(['PIN', 'biometrics'])(
  'discards %s unlock when WalletConnect takes focus during authentication (TASK-437)',
  async (method) => {
    const { result } = await mountAuth();
    let focused = true;
    let finish!: (value: any) => void;
    const deferred = new Promise<any>((resolve) => {
      finish = resolve;
    });
    if (method === 'PIN') mockVerifyPin.mockReturnValueOnce(deferred);
    else mockBiometricUnlock.mockReturnValueOnce(deferred);
    let pending!: Promise<boolean>;
    await act(async () => {
      pending =
        method === 'PIN'
          ? (result.current.unlock as any)(TEST_PIN, () => focused)
          : (result.current.unlockWithBiometrics as any)(() => focused);
      await Promise.resolve();
    });
    focused = false;
    await act(async () => {
      finish(method === 'PIN' ? true : { status: 'unlocked' });
      expect(await pending).toBe(false);
    });
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(mockSetUnlocked).not.toHaveBeenCalledWith(true);
  }
);

// ── TASK-469: an interrupted wipe is finished before anything is routed ──────
describe('interrupted wipe (wipe-intent marker)', () => {
  test('with no marker nothing is wiped and no notice is shown', async () => {
    await mountAuth();
    expect(mockReadWipeIntent).toHaveBeenCalledTimes(1);
    expect(mockWipeAllLocalData).not.toHaveBeenCalled();
    expect(mockShowWipeComplete).not.toHaveBeenCalled();
  });

  test('a marker is finished BEFORE the lock reads, then the notice shows once and boot continues', async () => {
    mockReadWipeIntent.mockResolvedValue(true);
    // After the finished wipe there is no wallet and no PIN: fresh install.
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);
    const order: string[] = [];
    mockWipeAllLocalData.mockImplementation(async () => {
      order.push('wipe');
    });
    mockHasWalletStrict.mockImplementation(async () => {
      order.push('lock-read');
      return false;
    });
    mockShowWipeComplete.mockImplementation(() => {
      order.push('notice');
    });

    const { result } = await mountAuth();

    expect(order[0]).toBe('wipe');
    expect(order.indexOf('notice')).toBeGreaterThan(order.indexOf('wipe'));
    expect(order.filter((e) => e === 'notice')).toHaveLength(1);
    expect(order.indexOf('lock-read')).toBeGreaterThan(order.indexOf('wipe'));
    expect(result.current.authState.authChecked).toBe(true);
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.hasWallet).toBe(false);
  });

  test('an incomplete finish fails closed: recovery screen, no notice, no lock reads, no onboarding', async () => {
    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockRejectedValue(new WipeIncompleteError(['k']));

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(result.current.authState.authChecked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(mockShowWipeComplete).not.toHaveBeenCalled();
    expect(mockHasWalletStrict).not.toHaveBeenCalled();
    expect(mockHasPinStrict).not.toHaveBeenCalled();
  });

  test('a finish that left only library caches boots normally with the caches notice, never the recovery screen', async () => {
    mockReadWipeIntent.mockResolvedValue(true);
    const error = new WipeCachesIncompleteError([
      'cache:web-data',
      'cache:http',
    ]);
    mockWipeAllLocalData.mockRejectedValue(error);
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(result.current.authState.authChecked).toBe(true);
    expect(result.current.authState.hasWallet).toBe(false);
    expect(mockHasWalletStrict).toHaveBeenCalled();
    expect(mockShowWipeComplete).not.toHaveBeenCalled();
    expect(showWipeIncompleteNotice).toHaveBeenCalledTimes(1);
    expect(showWipeIncompleteNotice).toHaveBeenCalledWith(error);
  });

  test.each([
    ['a cache AND anything else', ['cache:http', 'k']],
    ['a storage key that only looks like a cache name', ['cache:http']],
  ])('a finish that left %s still fails closed', async (_what, names) => {
    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockRejectedValue(new WipeIncompleteError(names));

    const { result } = await mountAuth();

    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(mockShowWipeComplete).not.toHaveBeenCalled();
    expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
    expect(mockHasWalletStrict).not.toHaveBeenCalled();
  });

  test('a timed-out finish fails closed with no notice', async () => {
    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockImplementation(() => new Promise<void>(() => {}));
    const { result } = await renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await Promise.resolve();
      jest.advanceTimersByTime(31000);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(mockShowWipeComplete).not.toHaveBeenCalled();
    expect(mockHasWalletStrict).not.toHaveBeenCalled();
  });

  test('an unreadable marker fails closed: it is never read as "no wipe pending"', async () => {
    mockReadWipeIntent.mockRejectedValue(new Error('read failed'));
    const { result } = await mountAuthWithRetries();
    // Retried like the lock reads before giving up.
    expect(mockReadWipeIntent).toHaveBeenCalledTimes(3);
    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(mockWipeAllLocalData).not.toHaveBeenCalled();
    expect(mockShowWipeComplete).not.toHaveBeenCalled();
    expect(mockHasWalletStrict).not.toHaveBeenCalled();
  });

  test('Retry from the recovery screen runs the finish again and, once complete, boots normally', async () => {
    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockRejectedValueOnce(new WipeIncompleteError(['k']));
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);
    const { result } = await mountAuth();
    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(mockShowWipeComplete).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.recheckAuthState();
    });
    await flush();

    expect(mockWipeAllLocalData).toHaveBeenCalledTimes(2);
    expect(mockShowWipeComplete).toHaveBeenCalledTimes(1);
    expect(result.current.authState.securityUnavailable).toBe(false);
  });

  test('a transient marker read failure is retried and does not send a healthy user to recovery', async () => {
    mockReadWipeIntent
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValue(false);
    const { result } = await mountAuthWithRetries();
    expect(mockReadWipeIntent).toHaveBeenCalledTimes(2);
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(mockWipeAllLocalData).not.toHaveBeenCalled();
  });

  test('a wipe that fails AFTER boot saw no marker is found and finished by the recheck (no onboarding with a stale marker)', async () => {
    // Boot: no marker, the app is healthy.
    mockReadWipeIntent.mockResolvedValue(false);
    const { result } = await mountAuth();
    expect(mockWipeAllLocalData).not.toHaveBeenCalled();

    // The user ran a wipe from the recovery screen; it set the marker and did not
    // finish. Retry re-checks: the marker must be seen NOW, not skipped because
    // boot already looked.
    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockRejectedValueOnce(new WipeIncompleteError(['k']));
    await act(async () => {
      await result.current.recheckAuthState();
    });
    await flush();
    expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1);
    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(mockShowWipeComplete).not.toHaveBeenCalled();
    // And no lock-state read happened for the failed pass, so no onboarding.
    const readsAfterFailedFinish = mockHasWalletStrict.mock.calls.length;

    // Retry again: the finish completes and routing proceeds.
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);
    await act(async () => {
      await result.current.recheckAuthState();
    });
    await flush();
    expect(mockWipeAllLocalData).toHaveBeenCalledTimes(2);
    expect(mockShowWipeComplete).toHaveBeenCalledTimes(1);
    expect(result.current.authState.securityUnavailable).toBe(false);
    expect(mockHasWalletStrict.mock.calls.length).toBeGreaterThan(
      readsAfterFailedFinish
    );
  });

  test('a wipe already running is joined, not duplicated, and its notice is left to whoever started it', async () => {
    mockReadWipeIntent.mockResolvedValue(true);
    mockIsWipeInFlight.mockReturnValue(true);
    mockHasWalletStrict.mockResolvedValue(false);
    mockHasPinStrict.mockResolvedValue(false);
    const { result } = await mountAuth();
    expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1); // the join
    expect(mockShowWipeComplete).not.toHaveBeenCalled();
    expect(result.current.authState.securityUnavailable).toBe(false);
  });

  // TASK-593: the boot reports the outcome of a wipe only when it started that
  // wipe, and only while no press has claimed it since.
  describe('who reports the outcome of the boot finish', () => {
    // A wipe the test settles by hand: it stays in flight until then.
    const holdWipe = () => {
      const held: {
        resolve: () => void;
        reject: (error: Error) => void;
      } = { resolve: () => {}, reject: () => {} };
      mockWipeAllLocalData.mockReturnValue(
        new Promise<void>((resolve, reject) => {
          held.resolve = resolve;
          held.reject = reject;
        })
      );
      return held;
    };
    const settle = async (run: () => void) => {
      await act(async () => {
        run();
      });
      await flush();
    };

    beforeEach(() => {
      mockReadWipeIntent.mockResolvedValue(true);
      mockHasWalletStrict.mockResolvedValue(false);
      mockHasPinStrict.mockResolvedValue(false);
    });

    test('boot starts the wipe and no press claims it: the boot shows the complete notice once', async () => {
      const held = holdWipe();
      const earlier = claimWipeOutcome();
      const { result } = await mountAuth();
      expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1);
      // Starting the wipe is a claim of its own: it supersedes an earlier one.
      expect(earlier()).toBe(false);
      expect(mockShowWipeComplete).not.toHaveBeenCalled();

      await settle(() => held.resolve());

      expect(mockShowWipeComplete).toHaveBeenCalledTimes(1);
      expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
      expect(result.current.authState.authChecked).toBe(true);
      expect(result.current.authState.securityUnavailable).toBe(false);
    });

    test('boot starts the wipe and no press claims it: a caches-only result shows the caches notice once', async () => {
      const held = holdWipe();
      const error = new WipeCachesIncompleteError(['cache:web-data']);
      const { result } = await mountAuth();
      expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1);

      await settle(() => held.reject(error));

      expect(showWipeIncompleteNotice).toHaveBeenCalledTimes(1);
      expect(showWipeIncompleteNotice).toHaveBeenCalledWith(error);
      expect(mockShowWipeComplete).not.toHaveBeenCalled();
      expect(result.current.authState.securityUnavailable).toBe(false);
    });

    test('boot starts the wipe, a press claims it before it settles: the boot shows no notice (success)', async () => {
      const held = holdWipe();
      const { result } = await mountAuth();
      expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1);
      const press = claimWipeOutcome();

      await settle(() => held.resolve());

      expect(press()).toBe(true);
      expect(mockShowWipeComplete).not.toHaveBeenCalled();
      expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
      // The boot still goes on: only the report is the press's.
      expect(result.current.authState.authChecked).toBe(true);
      expect(result.current.authState.securityUnavailable).toBe(false);
      expect(mockHasWalletStrict).toHaveBeenCalled();
    });

    test('boot starts the wipe, a press claims it before it settles: the boot shows no notice (caches only)', async () => {
      const held = holdWipe();
      const { result } = await mountAuth();
      expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1);
      const press = claimWipeOutcome();

      await settle(() =>
        held.reject(new WipeCachesIncompleteError(['cache:web-data']))
      );

      expect(press()).toBe(true);
      expect(mockShowWipeComplete).not.toHaveBeenCalled();
      expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
      expect(result.current.authState.authChecked).toBe(true);
      expect(result.current.authState.securityUnavailable).toBe(false);
      expect(mockHasWalletStrict).toHaveBeenCalled();
    });

    test('boot starts the wipe, a press claims it, the wipe fails: the boot still fails closed', async () => {
      const held = holdWipe();
      const errorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      const { result } = await mountAuth();
      claimWipeOutcome();

      await settle(() => held.reject(new WipeIncompleteError(['k'])));

      expect(result.current.authState.securityUnavailable).toBe(true);
      expect(mockHasWalletStrict).not.toHaveBeenCalled();
      expect(mockShowWipeComplete).not.toHaveBeenCalled();
      expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    test('boot joins a wipe already in flight: no claim and no notice', async () => {
      mockIsWipeInFlight.mockReturnValue(true);
      const held = holdWipe();
      const earlier = claimWipeOutcome();
      const { result } = await mountAuth();
      expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1); // the join
      // The join claims nothing: the earlier claim stays the owner.
      expect(earlier()).toBe(true);

      await settle(() => held.resolve());

      expect(earlier()).toBe(true);
      expect(mockShowWipeComplete).not.toHaveBeenCalled();
      expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
      expect(result.current.authState.securityUnavailable).toBe(false);
    });

    test('boot joins a wipe already in flight: a caches-only result shows no notice and keeps the earlier claim', async () => {
      mockIsWipeInFlight.mockReturnValue(true);
      const held = holdWipe();
      const earlier = claimWipeOutcome();
      const { result } = await mountAuth();

      await settle(() =>
        held.reject(new WipeCachesIncompleteError(['cache:web-data']))
      );

      expect(earlier()).toBe(true);
      expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
      expect(mockShowWipeComplete).not.toHaveBeenCalled();
      expect(result.current.authState.securityUnavailable).toBe(false);
    });

    // TASK-632: the boot's 30 s bound passes while the wipe it started is
    // still running. The boot fails closed, and still reports that wipe when it
    // settles, while it owns the outcome.
    describe('a wipe the boot started outlives its 30 s bound', () => {
      const passBound = async () => {
        await act(async () => {
          await Promise.resolve();
          jest.advanceTimersByTime(31000);
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
        });
      };
      // A wipe that finished (or left only caches) cleared its request.
      const markerCleared = () => mockReadWipeIntent.mockResolvedValue(false);
      let errorSpy: jest.SpyInstance;

      beforeEach(() => {
        errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      });
      afterEach(() => {
        errorSpy.mockRestore();
      });

      const mountPastBound = async () => {
        const held = holdWipe();
        const rendered = await mountAuth();
        await passBound();
        expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1);
        expect(rendered.result.current.authState.securityUnavailable).toBe(
          true
        );
        expect(mockShowWipeComplete).not.toHaveBeenCalled();
        expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
        expect(mockHasWalletStrict).not.toHaveBeenCalled();
        return { held, ...rendered };
      };

      test('a late success re-checks, then shows the complete notice once', async () => {
        const { held, result } = await mountPastBound();
        markerCleared();
        const order: string[] = [];
        mockHasWalletStrict.mockImplementation(async () => {
          order.push('lock-read');
          return false;
        });
        mockShowWipeComplete.mockImplementation(() => {
          order.push('notice');
        });

        await settle(() => held.resolve());
        await flush();

        expect(mockShowWipeComplete).toHaveBeenCalledTimes(1);
        expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
        expect(order.indexOf('lock-read')).toBeGreaterThanOrEqual(0);
        expect(order.indexOf('notice')).toBeGreaterThan(
          order.indexOf('lock-read')
        );
        expect(result.current.authState.securityUnavailable).toBe(false);
      });

      test('a late caches-only result re-checks, then shows the caches notice once', async () => {
        const { held, result } = await mountPastBound();
        markerCleared();
        const error = new WipeCachesIncompleteError(['cache:web-data']);

        await settle(() => held.reject(error));
        await flush();

        expect(showWipeIncompleteNotice).toHaveBeenCalledTimes(1);
        expect(showWipeIncompleteNotice).toHaveBeenCalledWith(error);
        expect(mockShowWipeComplete).not.toHaveBeenCalled();
        expect(mockHasWalletStrict).toHaveBeenCalled();
        expect(result.current.authState.securityUnavailable).toBe(false);
      });

      test('a late incomplete result shows no notice and leaves the recovery screen up', async () => {
        const { held, result } = await mountPastBound();

        await settle(() => held.reject(new WipeIncompleteError(['k'])));
        await flush();

        expect(mockShowWipeComplete).not.toHaveBeenCalled();
        expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
        expect(mockHasWalletStrict).not.toHaveBeenCalled();
        expect(result.current.authState.securityUnavailable).toBe(true);
      });

      test('a press that claims the wipe after the bound takes the report: the boot neither re-checks nor notifies', async () => {
        const { held } = await mountPastBound();
        markerCleared();
        const press = claimWipeOutcome();

        await settle(() => held.resolve());
        await flush();

        expect(press()).toBe(true);
        expect(mockShowWipeComplete).not.toHaveBeenCalled();
        expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
        expect(mockHasWalletStrict).not.toHaveBeenCalled();
      });

      test('a Retry that joins the still-running wipe leaves the report to the boot: one notice in total', async () => {
        const { held, result } = await mountPastBound();
        // Retry while the wipe still runs: the check joins it.
        mockIsWipeInFlight.mockReturnValue(true);
        let retry: Promise<void> = Promise.resolve();
        await act(async () => {
          retry = result.current.recheckAuthState();
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
        });
        expect(mockWipeAllLocalData).toHaveBeenCalledTimes(2); // the join
        markerCleared();

        await settle(() => held.resolve());
        await act(async () => {
          await retry;
        });
        await flush();

        expect(mockShowWipeComplete).toHaveBeenCalledTimes(1);
        expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
        expect(result.current.authState.securityUnavailable).toBe(false);
      });

      test('a boot that joined the wipe never follows it past the bound', async () => {
        mockIsWipeInFlight.mockReturnValue(true);
        const held = holdWipe();
        const earlier = claimWipeOutcome();
        const { result } = await mountAuth();
        await passBound();
        expect(result.current.authState.securityUnavailable).toBe(true);
        markerCleared();

        await settle(() => held.resolve());
        await flush();

        expect(earlier()).toBe(true);
        expect(mockShowWipeComplete).not.toHaveBeenCalled();
        expect(showWipeIncompleteNotice).not.toHaveBeenCalled();
        expect(mockHasWalletStrict).not.toHaveBeenCalled();
        expect(result.current.authState.securityUnavailable).toBe(true);
      });
    });
  });

  // The half-wiped wallet a failed Delete Everything leaves must not be unlockable:
  // the user could create data that a later boot would then wipe.
  test('unlock is refused while a wipe is pending; the finish runs instead and the PIN is never verified', async () => {
    const { result } = await mountAuth();
    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockRejectedValueOnce(new WipeIncompleteError(['k']));
    mockVerifyPin.mockClear();

    let unlocked = true;
    await act(async () => {
      unlocked = await result.current.unlock(TEST_PIN);
    });
    await flush();

    expect(unlocked).toBe(false);
    expect(mockVerifyPin).not.toHaveBeenCalled();
    expect(mockWipeAllLocalData).toHaveBeenCalledTimes(1);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(result.current.authState.securityUnavailable).toBe(true);
  });

  test('biometric unlock is refused while a wipe is pending', async () => {
    const { result } = await mountAuth();
    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockRejectedValueOnce(new WipeIncompleteError(['k']));
    mockBiometricUnlock.mockClear();

    let unlocked = true;
    await act(async () => {
      unlocked = await result.current.unlockWithBiometrics();
    });
    await flush();

    expect(unlocked).toBe(false);
    expect(mockBiometricUnlock).not.toHaveBeenCalled();
    expect(result.current.authState.isAuthenticated).toBe(false);
  });

  test('an unreadable marker at unlock refuses the unlock (fail closed)', async () => {
    const { result } = await mountAuth();
    mockReadWipeIntent.mockRejectedValue(new Error('read failed'));
    mockVerifyPin.mockClear();
    let unlocked = true;
    await act(async () => {
      // The refusal re-runs the boot check, whose marker read retries with
      // backoff: pump the fake timers.
      const attempt = result.current.unlock(TEST_PIN).then((value) => {
        unlocked = value;
      });
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
      }
      await attempt;
    });
    expect(unlocked).toBe(false);
    expect(mockVerifyPin).not.toHaveBeenCalled();
    expect(result.current.authState.isAuthenticated).toBe(false);
  });

  test('with no pending wipe unlock works as before', async () => {
    const { result } = await mountAuth();
    let unlocked = false;
    await act(async () => {
      unlocked = await result.current.unlock(TEST_PIN);
    });
    expect(unlocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(true);
  });

  test('a recheck on a live unlocked session does not read the marker', async () => {
    const { result } = await mountAuth();
    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });
    expect(result.current.authState.isAuthenticated).toBe(true);
    mockReadWipeIntent.mockClear();
    // Even an unreadable marker must not lock a healthy live session out.
    mockReadWipeIntent.mockRejectedValue(new Error('slow store'));
    await act(async () => {
      await result.current.recheckAuthState();
    });
    await flush();
    expect(mockReadWipeIntent).not.toHaveBeenCalled();
    expect(result.current.authState.securityUnavailable).toBe(false);
  });

  // LockScreen must be able to tell a refusal from a wrong PIN.
  test('a refused unlock records why (wipe_pending), readable once; a wrong PIN records nothing', async () => {
    const { result } = await mountAuth();

    mockReadWipeIntent.mockResolvedValue(true);
    mockWipeAllLocalData.mockRejectedValueOnce(new WipeIncompleteError(['k']));
    await act(async () => {
      await result.current.unlock(TEST_PIN);
    });
    await flush();
    expect(result.current.consumeUnlockRefusal()).toBe('wipe_pending');
    expect(result.current.consumeUnlockRefusal()).toBeNull();

    // A wrong PIN is not a refusal.
    mockReadWipeIntent.mockResolvedValue(false);
    mockVerifyPin.mockResolvedValue(false);
    await act(async () => {
      await result.current.unlock('wrong1');
    });
    await flush();
    expect(result.current.consumeUnlockRefusal()).toBeNull();
  });

  test('an unreadable marker at unlock also records wipe_pending, and the PIN counter is never touched', async () => {
    const { result } = await mountAuth();
    mockReadWipeIntent.mockRejectedValue(new Error('read failed'));
    mockVerifyPin.mockClear();
    await act(async () => {
      const attempt = result.current.unlock(TEST_PIN);
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
      }
      await attempt;
    });
    expect(result.current.consumeUnlockRefusal()).toBe('wipe_pending');
    expect(mockVerifyPin).not.toHaveBeenCalled();
  });
});
