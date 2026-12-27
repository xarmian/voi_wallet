import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  useLayoutEffect,
} from 'react';
import { AppState, Platform, AppStateStatus } from 'react-native';
import { MultiAccountWalletService } from '@/services/wallet';
import { reconcileCrossStoreHalfState } from '@/services/wallet/crossStoreReconcile';
import { runPostUnlockSweep } from '@/services/wallet/postUnlockSweep';
import { AccountSecureStorage } from '@/services/secure';
import {
  isPinSetupPending,
  isSetupResumeState,
  clearPinSetupPending,
} from '@/services/secure/pinSetupPending';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import type { SecretSource } from '@/services/secure/SessionKeyVault';
import { unlockVaultWithBiometrics } from '@/services/secure/biometricUnlock';
import { enterLockedState } from '@/services/secure/sessionTeardown';
import { AppLockSignal } from '@/services/secure/appLockState';
import { PinRemovedSignal } from '@/services/secure/pinRemoved';
import { UserActivitySignal } from '@/services/secure/userActivity';
import { SecurityUtils } from '@/utils/security';
import { DeepLinkService } from '@/services/deeplink';
import { redactError } from '@/utils/logRedaction';
import { isWipeInFlight, wipeAllLocalData } from '@/services/wipe';
import { claimWipeOutcome } from '@/services/wipe/outcomeOwner';
import {
  StepTimeoutError,
  withTimeout as withWipeDeadline,
} from '@/services/wipe/deadline';
import {
  isCacheOnlyWipeFailure,
  showWipeCompleteNotice,
  showWipeIncompleteNotice,
} from '@/services/wipe/notices';

import { reviewGrant } from '@/services/auth/reviewGrant';
import { openReviewKeys } from '@/services/walletconnect/queueReviewKeys';

// Grants review permission to every request and proposal still open in the
// review queue. The queue is read synchronously, so no lock, background or
// credential rotation can interleave with the read; reviewGrant.mintForWaiting
// refuses when the wallet is locked or the app is in the background.
function mintWaitingReviewCapabilities(): void {
  try {
    reviewGrant.mintForWaiting(openReviewKeys());
  } catch {
    // An unreadable queue grants no signing permission; per-request auth remains.
    reviewGrant.revoke(false);
  }
}

// Helper to check if biometrics are available (web-safe)
const checkBiometricAvailability = async (): Promise<{
  hasHardware: boolean;
  isEnrolled: boolean;
}> => {
  if (Platform.OS === 'web') {
    // Biometrics not available on web
    return { hasHardware: false, isEnrolled: false };
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- platform-guarded (Platform.OS === 'web' returns above): expo-local-authentication is native-only; require() keeps it out of the web bundle.
    const LocalAuthentication = require('expo-local-authentication');
    // hasHardwareAsync and isEnrolledAsync are independent native reads — run
    // them concurrently (F-03) instead of serially. A rejection in either still
    // rejects the Promise.all and is caught below (→ unavailable), unchanged.
    const [hasHardware, isEnrolled] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
    ]);
    return { hasHardware, isEnrolled };
  } catch {
    return { hasHardware: false, isEnrolled: false };
  }
};

export interface AuthState {
  isLocked: boolean;
  isAuthenticated: boolean;
  sessionId: string | null;
  biometricEnabled: boolean;
  backgroundedAt: number | null;
  timeoutMinutes: number | 'never';
  hasPin: boolean;
  // Fail-closed recovery flag (TASK-213). True ONLY when the strict, lock-
  // determining secure-storage reads at boot STILL fail after bounded retry —
  // i.e. secure storage is genuinely unreadable. When true the app shows the
  // "secure storage unavailable" recovery screen (Retry re-runs the check) and
  // grants ZERO wallet access: it is neither the unlocked setup state nor the
  // normal PIN-lock. It is never set for genuine absence or a readable wallet.
  securityUnavailable: boolean;
  // True once checkInitialAuthState has produced its FIRST verdict (any branch:
  // recovery, unlocked-setup, or locked). Consumers that render UN-guarded routes
  // (the navigator's Onboarding branch, TASK-213) wait on this so a pending
  // storage FAILURE resolves to the recovery screen instead of briefly exposing
  // the unauthenticated setup flow. Starts false; only ever transitions to true.
  authChecked: boolean;
  // Authoritative "a wallet with ≥1 account exists", from the SAME strict boot
  // read that decides the lock state (TASK-213). The navigator derives its
  // initial route (Main vs Onboarding) from this single source of truth so the
  // route can never diverge from the fail-closed auth verdict (a stale route
  // must not expose the unguarded setup flow after a recovery/transient blip).
  // Meaningful only once authChecked is true and securityUnavailable is false.
  hasWallet: boolean;
  // Resume-PIN-setup flag (TASK-213 restore-before-PIN fix). True ONLY when the
  // boot verdict found a key-bearing account with no readable PIN AND the durable
  // pin_setup_pending breadcrumb was set — i.e. a restore-from-backup persisted
  // STANDARD accounts and was cold-killed before the user set a PIN. The navigator
  // routes its initial route to SecuritySetup(source:'restore') so the user
  // RESUMES PIN setup instead of hitting the recovery screen (whose Reset would
  // wipe the just-restored wallet). Without the breadcrumb the SAME key-bearing/
  // no-PIN state is a genuine keystore break and stays fail-closed to recovery.
  pinSetupResume: boolean;
}

export interface AuthContextType {
  authState: AuthState;
  unlock: (secret: string, isCurrent?: () => boolean) => Promise<boolean>;
  unlockWithBiometrics: (isCurrent?: () => boolean) => Promise<boolean>;
  lock: () => void;
  updateActivity: () => void;
  setupPin: (secret: string, source?: SecretSource) => Promise<void>;
  enableBiometrics: (enabled: boolean, secret?: string) => Promise<void>;
  /**
   * Security setup stores the biometric secret and preference itself. This only
   * tells the running session what it stored: no prompt and no storage access.
   */
  noteBiometricsStored: (enabled: boolean) => void;
  recheckAuthState: () => Promise<void>;
  updateTimeoutSetting: () => Promise<void>;
  /**
   * TASK-469: why the last unlock returned false, if it was not a wrong secret.
   * A refusal because a wipe is pending is NOT an incorrect PIN: the caller must
   * not show "Incorrect PIN" or touch the attempt counter. Read once, then
   * cleared. Synchronous (a ref), so it is never stale after the awaited unlock.
   */
  consumeUnlockRefusal: () => 'wipe_pending' | null;
  /**
   * TASK-504: verify the device's OLD PIN for a restore that runs before any
   * account exists (the onboarding restore on a device whose credential
   * survived). The same checks as `unlock` (wipe-pending refusal, `checkPin`
   * and its persistent throttle, the credential kind, the vault fill), with
   * three differences: it does NOT start the post-unlock migration sweep (a key
   * storage write outside restore), it does NOT change the session or lock
   * state, and it reports the vault epoch the verify produced so the restore can
   * prove the vault still holds what the verify put in it.
   */
  unlockForRestore: (
    secret: string,
    isCurrent?: () => boolean
  ) => Promise<RestoreUnlockResult>;
  /**
   * TASK-509: may the old-PIN step offer the biometric unlock? True only when
   * the biometric-enabled flag is ABSENT (a reinstall keeps the biometric item
   * but loses the flag), the app runs on mobile (`isMobile()`, the only
   * platform whose biometric read is gated by the OS), biometrics is enrolled
   * and no wipe is pending. Reads only; it never reads the biometric
   * item (that read is the OS prompt). Any failure is false. Stable identity.
   */
  canOfferBiometricForRestore: () => Promise<boolean>;
  /**
   * TASK-509: the old-PIN step's biometric unlock, run only on a tap. Checks,
   * in order and before any prompt: the flag is absent (and the device can
   * offer it), no wipe is pending, PIN entry is not paused, and `isCurrent()`
   * (left → `cancelled`). Then reads the biometric item (the OS prompt), checks
   * `isCurrent()` again, and passes its secret to `unlockForRestore`
   * unchanged, so the verify, its throttle, the wipe refusal, `isCurrent` and
   * the vault fill are the PIN path's own. Writes nothing to the biometric item
   * or its flag on any outcome.
   */
  unlockForRestoreWithBiometrics: (
    isCurrent?: () => boolean
  ) => Promise<BiometricRestoreUnlockResult>;
  /** Empty the session vault: the old-PIN restore calls it when the user leaves,
   *  cancels, finishes, backgrounds the app or the lock timeout fires. */
  clearRestoreVault: () => void;
  /**
   * TASK-590: set the one handler called when an auth check finishes a pending
   * wipe (completely, or with only library caches left), before the verdict
   * that follows lifts the lock cover. Not called when the wipe fails closed.
   * Returns an unregister that clears the handler only if it is still this one.
   * Stable identity.
   */
  registerWipeFinishedHandler: (handler: () => void) => () => void;
}

export type RestoreUnlockResult =
  | { status: 'verified'; epoch: number }
  | { status: 'invalid' }
  /** The PIN could not be checked, so it is not known to be wrong. */
  | { status: 'unreadable' }
  | { status: 'wipe_pending' }
  /** The screen left or the app backgrounded while the PIN was being checked:
   *  nothing was put in the vault. */
  | { status: 'cancelled' };

export type BiometricRestoreUnlockResult =
  | RestoreUnlockResult
  /** Not offered here: the flag is present, the platform or enrollment does not
   *  allow it, or the check could not be read. Nothing was read. */
  | { status: 'unavailable' }
  /** PIN entry is paused (or the throttle could not be read). No prompt. */
  | { status: 'locked' }
  /** The prompt succeeded but no usable biometric item is saved. */
  | { status: 'no_item' }
  /** The person cancelled the OS prompt or it failed. */
  | { status: 'biometric_cancelled' };

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const ACTIVITY_CHECK_INTERVAL = 30 * 1000; // 30 seconds
const BACKGROUND_GRACE_PERIOD = 60 * 1000; // 60 seconds

// TASK-213: bounded retry for the STRICT, lock-determining secure-storage reads
// at boot. A transient keychain/keystore unavailability (common at cold boot) is
// retried a few times with a short linear backoff before the app fails CLOSED to
// the recovery state — so a transient hiccup recovers silently and never strands
// a legitimate user, while a persistent failure never falls open to setup state.
const STRICT_READ_MAX_ATTEMPTS = 3;
const STRICT_READ_BACKOFF_MS = 200;

// 1500 ms is one attempt's window. strictReadWithRetry keeps timed-out reads
// in the race, giving the first read up to 5.1 s to finish across retries
// (less where the read applies its own shorter bound, such as the wipe
// marker's 5 s keychain bound).
// If the marker arrives at its limit and the remaining reads hang, boot takes
// 5100 ms (wipe intent) + 1500 ms (non-critical) + 5100 ms (lock) = 11.7 s.
// The 10 s splash watchdog then exposes the navigator's empty pre-auth frame
// for about 1.7 s before recovery paints. This is acceptable for a hung store.
const STRICT_READ_TIMEOUT_MS = 1500;

// No splash watchdog applies after PIN entry, and a premature timeout refuses
// a legitimate unlock, so this check does not use the boot window. The marker
// read bounds its own keychain read at 5 s, so a slow or wedged store is
// refused then; this longer bound is only a backstop if that read ever stops
// settling on its own.
const UNLOCK_STRICT_READ_TIMEOUT_MS = 10_000;

// TASK-469: finishing an interrupted wipe at boot runs several bounded 5 s
// deletes; allow for them, then fail closed to the recovery screen.
const WIPE_FINISH_TIMEOUT_MS = 30000;

// Each attempt starts a fresh read. Earlier reads can still win during a
// later window or backoff. A single timer controls whichever phase is active.
const strictReadWithRetry = <T,>(
  read: () => Promise<T>,
  label: string
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    let attempt = 0;
    let pending = 0;
    let lastFailure: { error: unknown } | undefined;
    let phase: 'reading' | 'backoff' | 'settled' = 'reading';
    let timer: ReturnType<typeof setTimeout>;

    const endAttempt = () => {
      clearTimeout(timer);
      if (attempt === STRICT_READ_MAX_ATTEMPTS) {
        phase = 'settled';
        reject(
          lastFailure
            ? lastFailure.error
            : new Error(
                `${label} timed out after ${STRICT_READ_MAX_ATTEMPTS} attempts`
              )
        );
        return;
      }
      phase = 'backoff';
      timer = setTimeout(startAttempt, STRICT_READ_BACKOFF_MS * attempt);
    };

    const onSuccess = (value: T) => {
      if (phase === 'settled') return;
      phase = 'settled';
      clearTimeout(timer);
      resolve(value);
    };

    const onFailure = (error: unknown) => {
      if (phase === 'settled') return;
      lastFailure = { error };
      pending -= 1;
      if (pending === 0 && phase === 'reading') endAttempt();
    };

    function startAttempt() {
      phase = 'reading';
      attempt += 1;
      pending += 1;
      timer = setTimeout(endAttempt, STRICT_READ_TIMEOUT_MS);
      try {
        read().then(onSuccess, onFailure);
      } catch (error) {
        onFailure(error);
      }
    }

    startAttempt();
  });

// Reject if `promise` has not settled within `ms`. On timeout the underlying
// read is abandoned (its eventual settlement is ignored) and a labelled Error is
// thrown so the caller can retry / fail closed. The timer is always cleared so no
// stray handle survives once the promise settles first.
const withTimeout = <T,>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
};

// The session teardown for every path that locks (lock signal to locked, then
// vault, 60 s cache and messaging cache cleared), run synchronously before the
// locked state is set. A throwing teardown step (a cache clear) does not cut
// the teardown short (enterLockedState runs every step, then rethrows); the
// error is logged through redactError, as elsewhere in this file, and the
// caller still sets the locked state, so a failure can never leave the UI
// unlocked. Lock and vault listener throws are contained by their notifiers.
const runLockTeardown = () => {
  try {
    enterLockedState();
  } catch (error) {
    console.error('Session teardown failed while locking:', redactError(error));
  }
};

export function AuthProvider({ children }: { children: React.ReactNode }) {
  // Lazy initializer: the seed is built once, on the first render, instead of
  // as an object literal re-created and discarded every render.
  const [authState, setAuthState] = useState<AuthState>(() => ({
    isLocked: true,
    isAuthenticated: false,
    sessionId: null,
    biometricEnabled: false,
    backgroundedAt: null,
    timeoutMinutes: 5,
    hasPin: false,
    securityUnavailable: false,
    authChecked: false,
    hasWallet: false,
    pinSetupResume: false,
  }));

  // WHEN the user was last active, for the inactivity interval below. A ref and
  // not auth state: every touch writes it, no component renders it, and a state
  // update would re-render every useAuth() consumer. Written synchronously, so
  // the interval never reads a time older than the last activity. Seeded to
  // mount time through a lazy useState initializer, so the clock is read once and
  // not on every render; useRef ignores its argument after the first one.
  const [mountedAt] = useState(() => Date.now());
  const lastActivityRef = useRef<number>(mountedAt);

  const activityTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  const sessionTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  const backgroundTimer = useRef<NodeJS.Timeout | undefined>(undefined);

  // Synchronous, render-independent record of WHEN the app was backgrounded.
  // The AppState handler must decide lock-vs-unlock on foreground from a value
  // written the instant we background — NOT from React state, whose commit can
  // be skipped entirely if the OS suspends the JS runtime before the render
  // lands (that stale-null read was the lock-BYPASS this ref closes). authState
  // .backgroundedAt is kept in sync for any external observer, but THIS ref is
  // the source of truth for the grace-window decision.
  const backgroundedAtRef = useRef<number | null>(null);

  // Always-fresh mirror of authState so the inactivity interval can read the
  // latest auth flags and route through lock() (below) rather than mutating
  // state inline (needed so the session teardown runs). The auth-check verdicts
  // that land locked run the same teardown through landLocked(). The activity
  // time is not here: it lives in lastActivityRef (above).
  const authStateRef = useRef(authState);
  // eslint-disable-next-line react-hooks/refs -- HT-250 (Option A): the mirror is written in the render body ON PURPOSE. This ref is the inactivity lock's source of truth for the auth flags (ACTIVITY_CHECK_INTERVAL reads authStateRef.current). Deferring the write into an effect flushes it AFTER paint, reopening exactly the suspend-before-commit lock-BYPASS window the :186-193 ref comment documents (a commit skipped by the OS suspending the JS runtime would leave the interval reading stale auth flags). Must NOT be relocated to useEffect/useLayoutEffect. TASK-248 carries this one documented refs exception when promoting the rule to error.
  authStateRef.current = authState;

  // Counts the PIN changes made while the provider runs: a PIN set (setupPin)
  // or removed (PinRemovedSignal). An auth check compares it before it writes
  // the hasPin it read, so an overlapping change is never undone.
  const pinChangesRef = useRef(0);

  // TASK-222: one-shot latch for the cross-store boot reconcile. checkInitialAuthState
  // is ALSO invoked by recheckAuthState() (ChangePinScreen, LockScreen, recovery),
  // i.e. on a LIVE, possibly-unlocked wallet — not only at boot. The reconcile's
  // destructive primitives are ownership-UNCHECKED (they infer delete from absence),
  // which is only safe when no account-creation can be in-flight — true at the first
  // boot check, NOT on a mid-session recheck. This latch guarantees the reconcile
  // runs at most ONCE per app launch (the first successful auth check), so a recheck
  // can never arm it against a concurrent creation. It resets on remount (next launch),
  // so a boot where the reconcile could not run (strict reads failed) retries next boot.
  const bootReconcileDoneRef = useRef(false);

  // TASK-590: the handler an auth check calls once it has finished a pending
  // wipe, while the auth state is still the locked state the check started from.
  const wipeFinishedHandlerRef = useRef<(() => void) | null>(null);
  const registerWipeFinishedHandler = useCallback((handler: () => void) => {
    wipeFinishedHandlerRef.current = handler;
    return () => {
      if (wipeFinishedHandlerRef.current === handler) {
        wipeFinishedHandlerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    checkInitialAuthState();
    // Capture the subscription remover so the effect cleanup can tear the
    // AppState listener down — otherwise it leaks across every mount. The
    // remover is callable on both native (subscription.remove()) and web
    // (no-op) paths.
    const removeAppStateListener = setupAppStateListener();

    return () => {
      if (activityTimer.current) clearInterval(activityTimer.current);
      if (sessionTimer.current) clearTimeout(sessionTimer.current);
      if (backgroundTimer.current) clearTimeout(backgroundTimer.current);
      removeAppStateListener();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-once boot: checkInitialAuthState() + setupAppStateListener() run once per launch. The AppState handler reads backgroundedAtRef.current (not closed-over state) by design (see ref comment above), so this must NOT re-subscribe on render; the cleanup captured here is the correct one-per-mount teardown.
  }, []);

  // Sync auth state to DeepLinkService for pending notification handling, and to
  // the AppLockSignal so non-React services (the messaging poll) can defer while
  // locked (DOC-137 §6.5 / Codex P1-E).
  useEffect(() => {
    const isUnlocked = authState.isAuthenticated && !authState.isLocked;
    console.log(
      `[AuthContext] Syncing unlock state: isAuthenticated=${authState.isAuthenticated}, isLocked=${authState.isLocked}, isUnlocked=${isUnlocked}`
    );
    DeepLinkService.getInstance().setUnlockState(isUnlocked);
    AppLockSignal.setUnlocked(isUnlocked);
  }, [authState.isAuthenticated, authState.isLocked]);

  useEffect(() => {
    // Update activity monitoring when timeout setting changes
    if (activityTimer.current) {
      clearInterval(activityTimer.current);
    }

    // A pending one-shot session timer was armed with the previous timeout. A
    // timeout change must not leave it armed: the interval below locks on the
    // new value from lastActivityRef, and 'never' must not lock at all.
    if (sessionTimer.current) {
      clearTimeout(sessionTimer.current);
      sessionTimer.current = undefined;
    }

    // Don't set up timeout monitoring if timeout is set to 'never'
    if (authState.timeoutMinutes === 'never') {
      return;
    }

    const timeoutMs = authState.timeoutMinutes * 60 * 1000;

    activityTimer.current = setInterval(() => {
      // Read the latest state from the refs (the interval closure is stale) and
      // route inactivity locking through the single lock() so its session
      // teardown (vault + 60 s cache + messaging cache) always runs.
      const currentState = authStateRef.current;

      // Don't lock if no PIN is set - user won't be able to unlock
      if (!currentState.hasPin || !currentState.isAuthenticated) {
        return;
      }

      const timeSinceLastActivity = Date.now() - lastActivityRef.current;
      if (timeSinceLastActivity > timeoutMs) {
        lock();
      }
    }, ACTIVITY_CHECK_INTERVAL);

    return () => {
      if (activityTimer.current) {
        clearInterval(activityTimer.current);
      }
    };
  }, [authState.timeoutMinutes]);

  // TASK-557: every checkInitialAuthState verdict that lands LOCKED runs the
  // same teardown as lock(), on boot and on every recheckAuthState(). No await
  // and no storage read, so the boot verdict is unchanged, and authChecked
  // always arrives. Like lock(), it nulls the sessionId (TASK-560): a locked
  // verdict ends the session, so no later recheck can take the old id for a
  // live one. A recheck from a live unlocked session whose vault was left
  // filled and unchanged during the check (after a PIN or passphrase change)
  // does not land locked (TASK-560; the guard is at the wallet + PIN verdict).
  const landLocked = (
    fields: Partial<AuthState> & { isLocked: true; isAuthenticated: false }
  ) => {
    runLockTeardown();
    setAuthState((prev) => ({ ...prev, ...fields, sessionId: null }));
  };

  const checkInitialAuthState = async () => {
    // The vault epoch this check started under (TASK-560). Every vault set,
    // rotate and clear bumps it, so the kept-session branch below can tell a
    // vault left alone during this check's awaits from one cleared and refilled.
    const vaultEpochAtStart = SessionKeyVault.currentEpoch();
    // A PIN set or removed during this check's awaits makes the hasPin it read
    // stale: hasPin false with a PIN set would never lock, and hasPin true with
    // none would lock behind a PIN that no longer exists. Compared with no
    // await before the verdict; on a change the check runs again from the start.
    const pinChangesAtStart = pinChangesRef.current;
    const pinChangedSinceStart = () =>
      pinChangesRef.current !== pinChangesAtStart;
    try {
      // ── Interrupted wipe (TASK-469) ────────────────────────────────────────
      // A persisted wipe request means Delete Everything started and did not
      // finish (a crash, a timeout, or an incomplete wipe). The state it left can
      // route to onboarding as if it had succeeded (phantom accounts pruned, PIN
      // gone), so finish it BEFORE reading the lock state.
      //
      // Read on EVERY check, not only the first of a launch: a wipe started this
      // session that did not finish leaves the marker set, and the recovery
      // screen's Retry (recheckAuthState) must find it, or the recheck would route
      // to onboarding with the marker still set and a later boot would wipe the
      // new wallet.
      //
      // Fails CLOSED: if the marker cannot be read (after the same bounded retries
      // as the lock reads) or the wipe cannot finish, go to the recovery screen
      // (zero wallet access; its Retry runs this again); never onboarding. The
      // "deleted" notice is shown only after the wipe reports complete, and only
      // by the caller that started it, while no later press has claimed the
      // outcome (a wipe already running is joined, not duplicated). A wipe the
      // boot started and stopped waiting on at its 30 s bound is still followed:
      // when it finishes, the boot re-checks and shows the notice while it
      // still owns the outcome.
      // A wipe that finished here (completely, or with only caches left) calls
      // the registered wipe-finished handler (TASK-590) before any lock read,
      // while the auth state is still locked, so the navigator under the cover
      // is reset to Onboarding before the setup verdict below lifts the cover.
      // A wipe that fails closed does not call it: the recovery screen replaces
      // the navigator, and its Retry remounts it at its initial route.
      // Skipped on a LIVE unlocked session (a recheck after ChangePin etc.): unlock
      // refuses while a wipe is pending (below) and wipes start from the lock and
      // recovery screens, so an unlocked session cannot have one pending, and a
      // slow marker read must not lock a healthy session out.
      const sessionIsLive =
        authStateRef.current.isAuthenticated && !authStateRef.current.isLocked;
      if (!sessionIsLive) {
        const failClosed = () =>
          landLocked({
            isLocked: true,
            isAuthenticated: false,
            securityUnavailable: true,
            authChecked: true,
            pinSetupResume: false,
            biometricEnabled: false,
            backgroundedAt: null,
          });
        let wipePending: boolean;
        try {
          wipePending = await strictReadWithRetry(
            () => AccountSecureStorage.readWipeIntentStrict(),
            'wipe intent read'
          );
        } catch (error) {
          console.error(
            'Wipe-intent read failed; failing closed:',
            redactError(error)
          );
          failClosed();
          return;
        }
        if (wipePending) {
          const startedHere = !isWipeInFlight();
          let finished = false;
          // The boot claims only a wipe it starts, so a later press that joins
          // it reports the outcome instead.
          const isOwner = startedHere ? claimWipeOutcome() : () => false;
          // TASK-632: the boot failed closed at its bound while the wipe it
          // started still runs. When that wipe finishes (or leaves only
          // caches) and the boot still owns its outcome, re-check, then show
          // the notice, as an on-time finish does. Any other late failure
          // adds nothing: the recovery screen is already up.
          const followAbandonedWipe = (wipe: Promise<void>) => {
            const reportLate = async (notify: () => void) => {
              if (!isOwner()) return;
              try {
                await checkInitialAuthState();
              } catch (error) {
                console.error(
                  'Late wipe finish re-check error:',
                  redactError(error)
                );
              }
              if (isOwner()) notify();
            };
            wipe
              .then(
                () => reportLate(showWipeCompleteNotice),
                (error: unknown) =>
                  isCacheOnlyWipeFailure(error)
                    ? reportLate(() => showWipeIncompleteNotice(error))
                    : undefined
              )
              .catch((error: unknown) => {
                console.error(
                  'Late wipe finish report error:',
                  redactError(error)
                );
              });
          };
          const wipe = wipeAllLocalData();
          try {
            await withWipeDeadline(
              wipe,
              WIPE_FINISH_TIMEOUT_MS,
              'interrupted wipe finish'
            );
            finished = true;
          } catch (error) {
            // TASK-597: only library caches left means every key and storage
            // step is confirmed and the wipe cleared its request, so boot goes
            // on (to Onboarding) and says what is left. Anything else fails
            // closed until the wipe finishes.
            if (!isCacheOnlyWipeFailure(error)) {
              console.error(
                'Interrupted wipe could not be finished; failing closed:',
                redactError(error)
              );
              failClosed();
              if (startedHere && error instanceof StepTimeoutError) {
                followAbandonedWipe(wipe);
              }
              return;
            }
            console.error(
              'Interrupted wipe left library caches:',
              redactError(error)
            );
            if (startedHere && isOwner()) showWipeIncompleteNotice(error);
          }
          if (finished && startedHere && isOwner()) showWipeCompleteNotice();
          try {
            wipeFinishedHandlerRef.current?.();
          } catch (error) {
            console.error('Wipe-finished handler error:', redactError(error));
          }
        }
      }

      // ── Non-lock-determining reads (display/config only) ───────────────────
      // Biometric availability, the biometric-enabled flag, and the PIN timeout
      // do NOT gate wallet access, so a failure here falls back to safe display
      // defaults (no biometrics, 5-min timeout) and NEVER drives the lock
      // decision. Only the STRICT reads below decide locked/unlocked/recovery.
      let biometricEnabled = false;
      let biometricAvailable = false;
      let timeoutMinutes: number | 'never' = 5;
      let nonCriticalReadsOk = false;
      try {
        // Wrapped in a timeout (no-stuck): these non-critical reads are NEWLY on
        // the app-render-gating path, so a hang here would stall boot just like a
        // strict-read hang. On timeout the catch below falls back to safe display
        // defaults — it NEVER drives the lock decision.
        const [biometric, isBiometricEnabled, pinTimeout] = await withTimeout(
          Promise.all([
            checkBiometricAvailability(),
            AccountSecureStorage.isBiometricEnabled(),
            AccountSecureStorage.getPinTimeout(),
          ]),
          STRICT_READ_TIMEOUT_MS,
          'Non-critical auth-init reads'
        );
        biometricAvailable = biometric.hasHardware && biometric.isEnrolled;
        biometricEnabled = isBiometricEnabled;
        timeoutMinutes = pinTimeout;
        nonCriticalReadsOk = true;
      } catch (error) {
        // Non-security-critical — this must NOT affect the fail-closed lock
        // decision, so keep the safe display defaults and continue.
        console.warn(
          'Non-critical auth-init reads failed; using display defaults',
          redactError(error)
        );
      }

      // ── Lock-determining reads (STRICT, bounded retry, fail-closed) ─────────
      // TASK-213: the STRICT variants THROW on a genuine secure-storage read/
      // decrypt FAILURE and resolve falsy ONLY for genuine ABSENCE. That is what
      // lets boot fail CLOSED: a read failure can no longer masquerade as "no
      // wallet / no PIN" and slip into the unlocked setup state (the fail-OPEN
      // this closes). The prior code used the error-SWALLOWING getCurrentWallet()
      // / hasPin(), which resolved falsy on failure and dropped straight into the
      // `!hasPin` unlocked branch.
      //
      // Promise.all keeps the three signals from the same pass together.
      // Any failure rejects that pass. Genuine absence fulfills with false.
      let lockState: {
        hasWallet: boolean;
        hasPin: boolean;
        hasKeyBearingAccount: boolean;
      };
      try {
        // The Android swallow-to-null guard below needs the durable,
        // keystore-independent hasKeyBearingAccount signal from this pass.
        const [hasWallet, hasPin, hasKeyBearingAccount] =
          await strictReadWithRetry(
            () =>
              Promise.all([
                MultiAccountWalletService.hasWalletWithAccountsStrict(),
                AccountSecureStorage.hasPinStrict(),
                MultiAccountWalletService.hasKeyBearingAccountStrict(),
              ]),
            'Strict lock-determining auth reads'
          );
        lockState = { hasWallet, hasPin, hasKeyBearingAccount };
      } catch (error) {
        // FAIL CLOSED (TASK-213): the strict lock-determining reads STILL failed
        // after retry, so secure storage is genuinely unreadable. Do NOT grant
        // setup access and do NOT show the normal PIN lock (which cannot recover
        // a broken store). Enter the recovery state — zero wallet access; its
        // Retry re-runs this check and recovers if storage becomes readable.
        console.error(
          'Secure storage unavailable at auth init after retries:',
          redactError(error)
        );
        landLocked({
          isLocked: true,
          isAuthenticated: false,
          securityUnavailable: true,
          authChecked: true,
          pinSetupResume: false,
          biometricEnabled: false,
          backgroundedAt: null,
        });
        return;
      }

      // BOOT RECONCILE (TASK-222, Component 3 of DOC-221): repair cross-store
      // secret/metadata half-state left by a crash mid-storeAccount or a
      // partially-completed reset — an orphaned secret (no wallet-blob account)
      // or a phantom account (blob STANDARD entry whose secret is gone). Runs
      // AFTER the strict lock reads succeed so it never fires on an unreadable
      // store, and it is FAIL-CLOSED end to end: it aborts (repairs nothing) on
      // any strict read/probe failure. Bounded by withTimeout and best-effort
      // (a failure is swallowed) so a wedged read or a repair error degrades to
      // "no repair this boot" and never stalls the splash.
      //
      // LATCHED to run at most ONCE per app launch (bootReconcileDoneRef): this
      // function is reused by recheckAuthState() on a live/unlocked wallet, where
      // the reconcile's ownership-unchecked deletes would be unsafe against a
      // concurrent creation. The latch is set only once we reach here (after the
      // strict reads succeeded), so a failed-strict-reads boot retries next launch.
      //
      // Residual (accepted): the outer withTimeout can, on a wedged store, abandon
      // Phase 2 mid-flight and skip the refresh below, routing on the stale verdict
      // while the abandoned prune later empties the wallet. This is fail-SAFE (still
      // locked, never falls open) and self-heals next boot; Phase 1 now probes
      // concurrently and the prune runs first, so the window is small.
      if (!bootReconcileDoneRef.current) {
        bootReconcileDoneRef.current = true;

        // Boot only: no creation starts before this check finishes, so a
        // still-journaled consistent id is a completed creation. Under the
        // residual above, an abandoned pass that outlives the timeout can drop
        // a new creation's entry; its commit then reports false and the
        // account keeps its key, missing only the scheduled v2 upgrade.
        const reconcileOutcome = await withTimeout(
          reconcileCrossStoreHalfState({ dropCompletedCreates: true }),
          STRICT_READ_TIMEOUT_MS,
          'cross-store boot reconcile'
        ).catch((error) => {
          // ids/status only upstream; here we log the failure class, not contents.
          console.warn(
            'Cross-store boot reconcile skipped:',
            redactError(error)
          );
          return null;
        });

        // If the reconcile PRUNED a phantom account it may have emptied the wallet
        // (pruneStandardAccounts → clearAllWallets), which invalidates the
        // pre-reconcile lock signals — routing on the stale `hasWallet=true` would
        // land the user in Main with no wallet after PIN entry instead of
        // onboarding (Codex P2). Refresh the three strict signals ONCE so the
        // verdict reflects the repair. Best-effort + bounded: on any failure keep
        // the pre-reconcile FAIL-SAFE (locked) verdict — never fall open. Orphan
        // deletion never affects these blob-derived signals, so this only runs on
        // the rare phantom-prune path.
        if (
          reconcileOutcome &&
          reconcileOutcome.phantomAccountsPruned.length > 0
        ) {
          try {
            const [freshWallet, freshPin, freshKeyBearing] = await withTimeout(
              Promise.all([
                MultiAccountWalletService.hasWalletWithAccountsStrict(),
                AccountSecureStorage.hasPinStrict(),
                MultiAccountWalletService.hasKeyBearingAccountStrict(),
              ]),
              STRICT_READ_TIMEOUT_MS,
              'post-reconcile lock-read refresh'
            );
            lockState = {
              hasWallet: freshWallet,
              hasPin: freshPin,
              hasKeyBearingAccount: freshKeyBearing,
            };
          } catch (error) {
            console.warn(
              'Post-reconcile lock refresh failed; keeping prior verdict:',
              redactError(error)
            );
          }
        }
      }

      const { hasWallet, hasPin, hasKeyBearingAccount } = lockState;

      // SELF-HEAL (TASK-213, anti-fail-open): a readable PIN proves setup
      // completed, so any lingering pin_setup_pending breadcrumb is stale. Clear
      // it on EVERY readable-PIN boot so it can never later route a genuine
      // keystore break to SecuritySetup (a lock-takeover fail-OPEN). This is the
      // "clear whenever the strict PIN read confirms a PIN exists" guarantee;
      // hasPinStrict is kept a pure read, so the clear lives here at the sole read
      // site. AWAITED (not fire-and-forget) so the breadcrumb is DURABLY gone
      // before this boot's verdict — closing the window where a killed
      // fire-and-forget clear could leave it for a later keystore-break boot. The
      // primary clear is still in setupPin; this is the belt-and-suspenders that
      // makes lingering impossible for realistic failure modes. Bounded by
      // withTimeout so a wedged removeItem cannot stall boot, and its result is
      // swallowed (best-effort) so it never perturbs the lock verdict. When hasPin
      // is true the key-bearing guard below cannot fire, so this never races the
      // breadcrumb READ.
      if (hasPin) {
        await withTimeout(
          clearPinSetupPending(),
          STRICT_READ_TIMEOUT_MS,
          'pin_setup_pending self-heal clear'
        ).catch(() => {});
      }

      if (hasKeyBearingAccount && !hasPin) {
        // A locally-key-bearing (STANDARD) account with NO readable PIN. Two very
        // different causes, disambiguated by the durable plaintext breadcrumb:
        //
        //  (1) RESTORE-BEFORE-PIN (breadcrumb SET): restore-from-backup persists
        //      STANDARD accounts BEFORE the user sets a PIN, then routes to
        //      SecuritySetup. A cold-kill in that window leaves this exact on-disk
        //      state on a HEALTHY wallet. Route to SecuritySetup to RESUME PIN
        //      setup — NOT recovery, whose Reset would wipe the restored wallet.
        //
        //  (2) GENUINE KEYSTORE BREAK (breadcrumb ABSENT): an Android
        //      swallow-to-null PIN read on a wallet whose keystore desynced. Here
        //      "key-bearing + no PIN" is an IMPOSSIBLE genuine state and falling
        //      into the setup branch would be a fail-OPEN (offering a NEW PIN over
        //      a real wallet). Fail CLOSED to recovery.
        //
        // WHY A STALE BREADCRUMB CANNOT FAIL OPEN HERE (see pinSetupPending.ts):
        //  - This branch is reached only when the strict PIN read RESOLVED false.
        //    A PIN committed via secureStorage records a durable presence sentinel,
        //    so a later keystore break makes that read THROW (present-but-unreadable)
        //    and trigger recovery above. Reaching this guard means no such
        //    committed-PIN sentinel exists (genuine absence or a
        //    pre-sentinel install with no PIN of its own) — a resume is correct.
        //  - isPinSetupPending fails CLOSED (a breadcrumb read error resolves
        //    absent), so a broken store — the only state where a stale marker could
        //    survive un-cleared — takes the RECOVERY path, never a resume.
        // Bounded by withTimeout so a HUNG breadcrumb read (a promise that never
        // settles) cannot strand boot here after the strict probes succeeded — a
        // timeout resolves to `false` (fail CLOSED to recovery), never a hang and
        // never a wrongful resume.
        const restoreInProgress = await withTimeout(
          isPinSetupPending(),
          STRICT_READ_TIMEOUT_MS,
          'pin_setup_pending read'
        ).catch(() => false);
        // Covers both verdicts below. setupPin clears the breadcrumb, so without
        // this a PIN set meanwhile would read as a keystore break.
        if (pinChangedSinceStart()) {
          await checkInitialAuthState();
          return;
        }
        if (
          isSetupResumeState({
            pending: restoreInProgress,
            hasKeyBearingAccount,
            hasPin,
          })
        ) {
          // Resume PIN setup. isLocked/isAuthenticated are set to the FAIL-CLOSED
          // pair (locked, not authenticated) as defense in depth: the navigator
          // routes the initial route to SecuritySetup (never Main) off
          // pinSetupResume, and Main stays lock-guarded even if it were reached
          // before a PIN is set. hasWallet reflects the on-disk reality (true).
          landLocked({
            isLocked: true,
            isAuthenticated: false,
            securityUnavailable: false,
            authChecked: true,
            pinSetupResume: true,
            hasWallet: true,
            hasPin: false,
            biometricEnabled: false,
            backgroundedAt: null,
          });
          return;
        }
        console.error(
          'Key-bearing account present but PIN read resolved absent — treating as a ' +
            'secure-storage read failure and failing closed to recovery.'
        );
        landLocked({
          isLocked: true,
          isAuthenticated: false,
          securityUnavailable: true,
          authChecked: true,
          pinSetupResume: false,
          biometricEnabled: false,
          backgroundedAt: null,
        });
        return;
      }

      // Covers the three verdicts below (setup, kept session, locked): nothing
      // is awaited from here on.
      if (pinChangedSinceStart()) {
        await checkInitialAuthState();
        return;
      }

      if (!hasWallet || !hasPin) {
        // Genuine ABSENCE of a wallet or PIN — allow access for setup (UNCHANGED
        // behavior). securityUnavailable is cleared: a transient failure that
        // recovered on retry lands here and never shows the recovery screen.
        // The setup session has no sessionId (TASK-560): an id left from an
        // earlier session (a live session whose recheck failed, then Retry and
        // Delete Everything) is cleared, so the kept-session guard never takes
        // the setup session for an unlocked one.
        setAuthState((prev) => ({
          ...prev,
          isLocked: false,
          isAuthenticated: true,
          securityUnavailable: false,
          authChecked: true,
          pinSetupResume: false,
          hasWallet,
          biometricEnabled: biometricEnabled && biometricAvailable,
          backgroundedAt: null,
          timeoutMinutes,
          hasPin,
          sessionId: null,
        }));
        return;
      }

      // Wallet exists and has a PIN. A live session is kept (TASK-560): a PIN
      // or passphrase change rotates the vault and then rechecks, and the
      // session survives the change. Every part of the guard is required:
      //  - Authenticated, unlocked, and holding a sessionId: only unlock and
      //    unlockWithBiometrics set a sessionId, and lock(), every locked
      //    verdict (landLocked) and the setup verdict null it, so this is a
      //    real unlocked session. The unlocked setup session (no PIN yet) can
      //    hold a vault filled by unlockForRestore but has no sessionId, and is
      //    not kept. Liveness is read again here, not taken from sessionIsLive
      //    above: a lock that landed during this check's awaits (inactivity,
      //    background, explicit) flipped the state and cleared the vault, so
      //    that session stays locked and is not resurrected.
      //  - The vault is filled. Restore clears it before its onboarding recheck
      //    and lands locked. First-time PIN setup itself never fills the vault.
      //    Onboarding then calls unlock to start the session, or rechecks and
      //    lands locked if unlock fails.
      //  - The vault epoch is the one this check started under: the change
      //    rotates the vault BEFORE it rechecks, so a legitimate kept session
      //    has an unchanged epoch, and a clear and refill during this check's
      //    awaits lands locked.
      // The updater checks the session again: a lock whose state update is
      // still queued wins, and the state is left as it is (never unlocked).
      // biometricEnabled and timeoutMinutes come from this pass's reads, so a
      // biometric disable made by the change shows on the kept session. When
      // those display reads failed, the session keeps its own settings rather
      // than the display defaults (5 min, no biometrics).
      const stillLive =
        authStateRef.current.isAuthenticated &&
        !authStateRef.current.isLocked &&
        authStateRef.current.sessionId !== null &&
        SessionKeyVault.isUnlocked() &&
        SessionKeyVault.currentEpoch() === vaultEpochAtStart;
      if (stillLive) {
        setAuthState((prev) => {
          if (prev.isLocked || !prev.isAuthenticated || prev.sessionId === null)
            return prev;
          return {
            ...prev,
            isLocked: false,
            isAuthenticated: true,
            securityUnavailable: false,
            authChecked: true,
            pinSetupResume: false,
            hasWallet,
            hasPin,
            biometricEnabled: nonCriticalReadsOk
              ? biometricEnabled && biometricAvailable
              : prev.biometricEnabled,
            timeoutMinutes: nonCriticalReadsOk
              ? timeoutMinutes
              : prev.timeoutMinutes,
          };
        });
        return;
      }

      // Otherwise require authentication.
      landLocked({
        isLocked: true,
        isAuthenticated: false,
        securityUnavailable: false,
        authChecked: true,
        pinSetupResume: false,
        hasWallet,
        biometricEnabled: biometricEnabled && biometricAvailable,
        backgroundedAt: null,
        timeoutMinutes,
        hasPin,
      });
    } catch (error) {
      // Defensive: any UNEXPECTED failure in the auth-init path fails CLOSED to
      // the recovery state rather than leaving the app indeterminate (possibly
      // unlocked). Retry re-runs this check.
      console.error(
        'Unexpected failure during auth init; failing closed:',
        redactError(error)
      );
      landLocked({
        isLocked: true,
        isAuthenticated: false,
        securityUnavailable: true,
        authChecked: true,
        pinSetupResume: false,
        biometricEnabled: false,
        backgroundedAt: null,
      });
    }
  };

  const setupAppStateListener = () => {
    // Skip AppState listener on web - it doesn't work correctly and can cause
    // unexpected lock behavior when switching tabs
    if (Platform.OS === 'web') {
      return () => {};
    }

    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      const now = Date.now();

      if (nextAppState === 'background') {
        // Ignore duplicate background events while a background is already
        // pending: iOS can emit several, and resetting the timestamp/timer on a
        // later one would extend an already-backgrounded session past the grace
        // window (e.g. a second 'background' at 59s → ~119s of unlocked grace).
        // The FIRST background starts the window; subsequent ones are no-ops.
        if (backgroundedAtRef.current !== null) {
          return;
        }

        // App is going to background - start grace period timer.
        // Record the background timestamp SYNCHRONOUSLY in the ref (before the
        // async setAuthState) so a foreground return can compute the true
        // elapsed time even if the OS suspends JS before React commits.
        backgroundedAtRef.current = now;
        setAuthState((prev) => ({
          ...prev,
          backgroundedAt: now,
        }));

        // Clear any existing background timer
        if (backgroundTimer.current) {
          clearTimeout(backgroundTimer.current);
        }

        // Set timer to lock after grace period
        backgroundTimer.current = setTimeout(() => {
          lock();
        }, BACKGROUND_GRACE_PERIOD);
      } else if (
        nextAppState === 'active' &&
        backgroundedAtRef.current !== null
      ) {
        // Returning to foreground after a background. Gate on the ref being set
        // (NOT previousAppState === 'background'): iOS returns via
        // background -> inactive -> active, and an intervening 'inactive' would
        // otherwise make the subsequent 'active' skip the expiry check entirely
        // — re-opening the suspend bypass and leaving the ref/timer dangling.
        // Read the synchronous ref (not the closed-over React state, stale for a
        // listener created once at mount) so a return AFTER the grace window
        // locks even when the 60s JS timer never fired because JS was suspended.
        const backgroundedAt = backgroundedAtRef.current;

        // Clear the background timer
        if (backgroundTimer.current) {
          clearTimeout(backgroundTimer.current);
          backgroundTimer.current = undefined;
        }

        // Check if grace period has expired
        if (now - backgroundedAt > BACKGROUND_GRACE_PERIOD) {
          // Grace period expired - lock the app (lock() clears the ref)
          lock();
        } else {
          // Within grace period - update activity and keep unlocked. The
          // activity time is written before the state update, so no commit shows
          // the cleared background time beside an old one.
          lastActivityRef.current = now;
          backgroundedAtRef.current = null;
          setAuthState((prev) => ({
            ...prev,
            backgroundedAt: null,
          }));
        }
      }
    };

    const subscription = AppState.addEventListener(
      'change',
      handleAppStateChange
    );
    return () => subscription?.remove();
  };

  const updateActivity = () => {
    // No state update: activity must not re-render the useAuth() consumers.
    lastActivityRef.current = Date.now();

    // Clear existing session timer
    if (sessionTimer.current) {
      clearTimeout(sessionTimer.current);
    }

    // Read the current setting from the ref, not the closed-over authState: a
    // caller holding an older updateActivity must not arm a timer on a stale
    // timeout.
    const timeoutMinutes = authStateRef.current.timeoutMinutes;

    // Don't set a new timer if timeout is 'never'
    if (timeoutMinutes === 'never') {
      return;
    }

    const timeoutMs = timeoutMinutes * 60 * 1000;

    sessionTimer.current = setTimeout(() => {
      lock();
    }, timeoutMs);
  };

  // Touches reported by screens without tab presses (the create flows) count
  // as activity while unlocked. The listener is registered once and calls the
  // latest updateActivity through a ref.
  const updateActivityRef = useRef(updateActivity);
  useLayoutEffect(() => {
    updateActivityRef.current = updateActivity;
  });
  useEffect(
    () =>
      UserActivitySignal.setListener(() => {
        if (AppLockSignal.isUnlocked()) updateActivityRef.current();
      }),
    []
  );

  // Onboarding deleted the old PIN credential (the forgotten-PIN step or the
  // orphan PIN cleanup), so nothing can unlock with it any more. The ref is
  // written in the same call: a lock() that runs before the next render must
  // already see no PIN, or it would tear the session down while its state
  // update declines to lock.
  useEffect(
    () =>
      PinRemovedSignal.setListener(() => {
        pinChangesRef.current += 1;
        authStateRef.current = { ...authStateRef.current, hasPin: false };
        setAuthState((prev) => ({ ...prev, hasPin: false }));
      }),
    []
  );

  // A lock can land before the removal finishes (a restore runs on under the
  // lock cover). Locked with no PIN, the cover has neither a PIN pad nor PIN
  // setup to show, so the auth check decides, as it would at the next launch.
  // None of its verdicts is this combination, so it runs once.
  const lockedWithoutPin =
    authState.authChecked &&
    authState.isLocked &&
    !authState.hasPin &&
    !authState.pinSetupResume &&
    !authState.securityUnavailable;
  useEffect(() => {
    if (lockedWithoutPin) void checkInitialAuthState();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the combination appears, not on every render: checkInitialAuthState is a new function each render and reads the live state through refs.
  }, [lockedWithoutPin]);

  // TASK-469: a pending wipe request blocks EVERY unlock. Without this the user
  // could unlock the half-wiped wallet a failed Delete Everything leaves behind,
  // create or import new data, and have a later boot (which finishes the wipe)
  // erase it. If a wipe is pending, run the same finish the boot does and
  // refuse. On success the finish resets the navigator to Onboarding through
  // the registered wipe-finished handler while the cover is still up
  // (TASK-590), then lands on setup; on failure it lands on the recovery
  // screen. An unreadable marker refuses too: fail closed.
  const unlockRefusalRef = useRef<'wipe_pending' | null>(null);
  const consumeUnlockRefusal = (): 'wipe_pending' | null => {
    const reason = unlockRefusalRef.current;
    unlockRefusalRef.current = null;
    return reason;
  };

  const refuseUnlockWhilePendingWipe = async (): Promise<boolean> => {
    unlockRefusalRef.current = null;
    let pending = true;
    try {
      pending = await withTimeout(
        AccountSecureStorage.readWipeIntentStrict(),
        UNLOCK_STRICT_READ_TIMEOUT_MS,
        'wipe intent read (unlock)'
      );
    } catch (error) {
      console.error(
        'Wipe-intent read failed at unlock; refusing:',
        redactError(error)
      );
    }
    if (!pending) return false;
    unlockRefusalRef.current = 'wipe_pending';
    await checkInitialAuthState();
    return true;
  };

  const unlock = async (
    secret: string,
    isCurrent = () => true
  ): Promise<boolean> => {
    try {
      // PR7: accept a PIN or a passphrase — verifyPin validates the format
      // against the STORED credential kind, so no 6-digit gate here (that would
      // reject a passphrase). An empty secret can never be valid.
      unlockRefusalRef.current = null;
      if (!secret) {
        return false;
      }

      if (await refuseUnlockWhilePendingWipe()) return false;

      const isValid = await AccountSecureStorage.verifyPin(secret);

      if (isValid) {
        // Populate the session vault with the verified secret AND its kind
        // (DOC-137 §6.3), read from the stored credential so a passphrase session
        // is tagged 'passphrase'. The vault is load-bearing for v2 reads.
        const source =
          (await AccountSecureStorage.getCredentialSource()) ?? 'pin';
        // A WalletConnect request may have taken focus during PIN verification.
        if (!isCurrent()) return false;
        SessionKeyVault.set(secret, source);
        // Flip the lock signal to UNLOCKED synchronously (mirrors lock()) so the
        // messaging poll/cache-write guard resumes immediately, not only after
        // the React effect below runs.
        AppLockSignal.setUnlocked(true);
        // Unlock notification ends the old gate sitting before minting its replacement.
        mintWaitingReviewCapabilities();

        const sessionId = SecurityUtils.generateSessionId();
        setAuthState((prev) => ({
          ...prev,
          isLocked: false,
          isAuthenticated: true,
          sessionId,
        }));
        updateActivity();
        // Fire-and-forget post-unlock work: release the quarantine entries a
        // wallet account owns (TASK-690), then the migration sweep (DOC-137
        // §4.5 trigger 2, PR5), which upgrades idle device-key (Format A)
        // accounts to the user-secret v2 wrap under the just-verified secret.
        // Sequential + vault-fresh per account; NEVER blocks the unlock, all
        // failures swallowed internally.
        void runPostUnlockSweep();
        return true;
      }

      return false;
    } catch (error) {
      console.error('Failed to unlock with PIN:', redactError(error));
      return false;
    }
  };

  const unlockForRestore = async (
    secret: string,
    isCurrent: () => boolean = () => true
  ): Promise<RestoreUnlockResult> => {
    // A lock clears the vault and bumps its epoch synchronously, before the
    // screen hears about it. A verify that started before then must not fill
    // the vault after the lock.
    const startEpoch = SessionKeyVault.currentEpoch();
    const stillCurrent = () =>
      isCurrent() && SessionKeyVault.currentEpoch() === startEpoch;
    try {
      unlockRefusalRef.current = null;
      if (!secret) return { status: 'invalid' };
      if (await refuseUnlockWhilePendingWipe()) {
        return { status: 'wipe_pending' };
      }
      const check = await AccountSecureStorage.checkPin(secret);
      if (check === 'unreadable') return { status: 'unreadable' };
      if (check !== 'verified') return { status: 'invalid' };
      const source =
        (await AccountSecureStorage.getCredentialSource()) ?? 'pin';
      // The verify is asynchronous. If the screen was left, the app went to
      // the background or the wallet locked meanwhile, the vault must not be
      // filled now. No await sits between this check and the set.
      if (!stillCurrent()) return { status: 'cancelled' };
      SessionKeyVault.set(secret, source);
      return { status: 'verified', epoch: SessionKeyVault.currentEpoch() };
    } catch (error) {
      console.error('Failed to verify the old PIN:', redactError(error));
      return { status: 'unreadable' };
    }
  };

  // Stable across provider renders: the restore screen puts it in the deps of
  // an effect whose cleanup ends the old-PIN session, so a new identity on every
  // render would end a live session (and cancel a PIN check) at each re-render.
  const clearRestoreVault = useCallback(() => {
    SessionKeyVault.clear();
  }, []);

  // TASK-509. Stable across provider renders: the old-PIN step runs it once when
  // it opens, from an effect keyed on its identity.
  const canOfferBiometricForRestore =
    useCallback(async (): Promise<boolean> => {
      try {
        if (!(await AccountSecureStorage.isBiometricRestoreAvailable())) {
          return false;
        }
        return !(await AccountSecureStorage.readWipeIntentStrict());
      } catch {
        return false;
      }
    }, []);

  const unlockForRestoreWithBiometrics = async (
    isCurrent: () => boolean = () => true
  ): Promise<BiometricRestoreUnlockResult> => {
    // As in unlockForRestore: a lock during the checks or the prompt bumps the
    // vault epoch, and the attempt stops.
    const startEpoch = SessionKeyVault.currentEpoch();
    const stillCurrent = () =>
      isCurrent() && SessionKeyVault.currentEpoch() === startEpoch;
    // Every check below runs BEFORE the item is read, so none of them prompts.
    if (!(await AccountSecureStorage.isBiometricRestoreAvailable())) {
      return { status: 'unavailable' };
    }
    if (await refuseUnlockWhilePendingWipe()) {
      return { status: 'wipe_pending' };
    }
    try {
      // The stored throttle, the same read the step shows its countdown from.
      const { lockedUntil } = await AccountSecureStorage.getPinThrottleState();
      if (lockedUntil !== null) return { status: 'locked' };
    } catch (error) {
      console.error(
        'PIN throttle read failed before biometric unlock:',
        redactError(error)
      );
      return { status: 'locked' };
    }
    // The step may have been left during the checks above (the forgotten link
    // stays pressable) or the wallet locked: then no prompt.
    if (!stillCurrent()) return { status: 'cancelled' };
    // The secret lives only in this local, for the one unlockForRestore call.
    let saved: Awaited<
      ReturnType<typeof AccountSecureStorage.getBiometricSecret>
    >;
    try {
      saved = await AccountSecureStorage.getBiometricSecret(
        'Unlock to restore your backup'
      );
    } catch {
      // The OS prompt was cancelled or failed. Nothing is cleared.
      return { status: 'biometric_cancelled' };
    }
    if (!saved) return { status: 'no_item' };
    // Left while the prompt was up: no verify (no throttle write, no counted
    // try). unlockForRestore checks again after its verify.
    if (!stillCurrent()) return { status: 'cancelled' };
    return unlockForRestore(saved.secret, stillCurrent);
  };

  const unlockWithBiometrics = async (
    isCurrent = () => true
  ): Promise<boolean> => {
    try {
      if (!authState.biometricEnabled || !isCurrent()) {
        return false;
      }

      if (await refuseUnlockWhilePendingWipe()) return false;

      // Read the biometric-convenience secret behind the OS biometric gate and,
      // on success, populate the SessionKeyVault (DOC-137 §3.3, PR6). The single
      // getItemWithAuth inside is BOTH the biometric prompt AND the
      // vault-populating read — no separate LocalAuthentication prompt (that
      // would double-prompt). This is THE fix that makes a biometric-unlocked
      // session hold the vault secret, so future v2 keys read under pin=undefined
      // (prerequisite for PR4).
      const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

      if (outcome.status === 'unlocked') {
        // Discard a LockScreen prompt that finished underneath a WC request.
        if (!isCurrent()) {
          lock();
          return false;
        }
        // Flip the lock signal to UNLOCKED synchronously (mirrors the PIN path
        // and lock()) so the messaging poll/cache-write guard resumes at once.
        AppLockSignal.setUnlocked(true);
        // Unlock notification ends the old gate sitting before minting its replacement.
        mintWaitingReviewCapabilities();

        const sessionId = SecurityUtils.generateSessionId();
        setAuthState((prev) => ({
          ...prev,
          isLocked: false,
          isAuthenticated: true,
          sessionId,
        }));
        updateActivity();
        // Fire-and-forget post-unlock work: release the quarantine entries a
        // wallet account owns (TASK-690), then the migration sweep (DOC-137
        // §4.5 trigger 2, PR5): the vault was just populated from the
        // biometric-convenience secret, so idle Format-A accounts can be
        // upgraded to v2 under it. NEVER blocks the unlock; failures swallowed
        // internally.
        void runPostUnlockSweep();
        return true;
      }

      if (outcome.status === 'invalidated') {
        // THE INVARIANT (DOC-137 §3.4): a biometric / enrollment-change
        // invalidation NEVER requires the mnemonic. The convenience item is gone
        // and its enabled flag has already been cleared in storage; reflect that
        // in React state so the LockScreen stops prompting biometrics and the
        // user falls back to PIN/passphrase entry — never the mnemonic.
        setAuthState((prev) => ({ ...prev, biometricEnabled: false }));
      }

      // 'cancelled' (user cancelled / OS auth failed) or 'invalidated': not
      // unlocked. Biometrics stays enabled on a cancel so the user can retry.
      return false;
    } catch (error) {
      console.error('Failed to unlock with biometrics:', redactError(error));
      return false;
    }
  };

  const lock = () => {
    // A no-PIN wallet cannot lock (the user could not unlock again), so it is
    // left untouched — including its always-unlocked AppLockSignal.
    if (authStateRef.current.hasPin) {
      // FIRST action, synchronous, before the React state update: flip the lock
      // signal to LOCKED and run the SINGLE session-security teardown for EVERY
      // lock path (explicit, inactivity-timeout, background-grace all route
      // here) — session vault (epoch bump, Codex P1-D), the legacy 60 s cache,
      // and the ~30 min messaging cache (Codex P1-E). Doing this synchronously
      // (not via the effect below) closes the post-lock re-cache race: an
      // in-flight key derivation resolving during teardown sees the locked
      // signal and refuses to repopulate the messaging cache. A throwing
      // teardown step is logged and the state update below still runs
      // (TASK-557).
      runLockTeardown();
    }

    setAuthState((prev) => {
      // Don't lock if user hasn't set up a PIN - they won't be able to unlock
      if (!prev.hasPin) {
        return prev;
      }

      return {
        ...prev,
        isLocked: true,
        isAuthenticated: false,
        sessionId: null,
        backgroundedAt: null,
      };
    });

    if (sessionTimer.current) {
      clearTimeout(sessionTimer.current);
    }

    if (backgroundTimer.current) {
      clearTimeout(backgroundTimer.current);
      backgroundTimer.current = undefined;
    }

    // Keep the synchronous background marker in lockstep with the state reset
    // above so a subsequent foreground return can't re-read a stale timestamp.
    backgroundedAtRef.current = null;
  };

  const setupPin = async (
    secret: string,
    source: SecretSource = 'pin'
  ): Promise<void> => {
    // PR7: format is validated per-kind inside AccountSecureStorage.setupPin
    // (validateSecret): PIN = 6 digits, passphrase = min length. Empty is never
    // valid.
    if (!secret) {
      throw new Error('A PIN or passphrase is required');
    }

    // Use the atomic first-secret setup flow (DOC-137 §5.4), NOT a bare hash
    // persist: it re-wraps any pre-existing device-key accounts under the new
    // secret (verify-before-delete) so first-time setup can never strand keys.
    let failure: { error: unknown } | null = null;
    try {
      await AccountSecureStorage.setupPin(secret, source);
    } catch (error) {
      // The PIN can be stored although this threw. Unless a strict read finds
      // none, take it as set: without that the app would not lock behind it.
      const maybeStored = await withTimeout(
        AccountSecureStorage.hasPinStrict(),
        UNLOCK_STRICT_READ_TIMEOUT_MS,
        'PIN read after a failed setup'
      ).catch(() => true);
      if (!maybeStored) throw error;
      failure = { error };
    }
    // An auth check still running may have read "no PIN" before this one.
    pinChangesRef.current += 1;
    // Setting the first PIN is activity: without this the inactivity check
    // measures from app launch and can lock mid-setup, which discards a
    // create flow's phrase before its account is stored. Written before the
    // state update, so no commit shows hasPin beside an old activity time.
    lastActivityRef.current = Date.now();
    setAuthState((prev) => ({
      ...prev,
      hasPin: true,
    }));
    if (failure) throw failure.error;
  };

  const enableBiometrics = async (
    enabled: boolean,
    secret?: string
  ): Promise<void> => {
    if (enabled) {
      const { hasHardware, isEnrolled } = await checkBiometricAvailability();

      if (!hasHardware || !isEnrolled) {
        throw new Error(
          'Biometric authentication not available or not enrolled'
        );
      }

      // Enable flow (DOC-137 §3.3): capture the user secret behind the write-time
      // auth gate, then set the enabled flag. Biometrics NEVER captures a secret
      // it was not explicitly given: use an explicitly-supplied secret (verified
      // here) or the secret the user already entered to unlock THIS session (the
      // SessionKeyVault, populated + verified at unlock). A key-bearing wallet
      // with no available secret refuses rather than storing nothing.
      const hasPin = await AccountSecureStorage.hasPin();
      if (hasPin) {
        let secretToStore = secret;
        let source: SecretSource = 'pin';

        if (secretToStore != null) {
          const ok = await AccountSecureStorage.verifyPin(secretToStore);
          if (!ok) {
            throw new Error('Incorrect PIN');
          }
        } else {
          // The session secret is already verified (it unlocked this session).
          secretToStore = SessionKeyVault.getSecret() ?? undefined;
          source = SessionKeyVault.getSecretSource();
          if (secretToStore == null) {
            throw new Error(
              'Unlock with your PIN before enabling biometric unlock'
            );
          }
        }

        await AccountSecureStorage.setBiometricSecret(
          secretToStore,
          source,
          'Enable biometric unlock'
        );
      }

      await AccountSecureStorage.setBiometricEnabled(true);
    } else {
      // Disable: drop the auth-gated convenience secret, then clear the flag.
      await AccountSecureStorage.clearBiometricSecret();
      await AccountSecureStorage.setBiometricEnabled(false);
    }

    setAuthState((prev) => ({
      ...prev,
      biometricEnabled: enabled,
    }));
  };

  const noteBiometricsStored = (enabled: boolean) => {
    setAuthState((prev) => ({ ...prev, biometricEnabled: enabled }));
  };

  const recheckAuthState = async () => {
    await checkInitialAuthState();
  };

  const updateTimeoutSetting = async () => {
    try {
      const timeoutMinutes = await AccountSecureStorage.getPinTimeout();
      setAuthState((prev) => ({
        ...prev,
        timeoutMinutes,
      }));
    } catch (error) {
      console.error('Failed to update timeout setting:', redactError(error));
    }
  };

  const contextValue: AuthContextType = {
    authState,
    unlock,
    unlockWithBiometrics,
    lock,
    updateActivity,
    setupPin,
    enableBiometrics,
    noteBiometricsStored,
    recheckAuthState,
    updateTimeoutSetting,
    consumeUnlockRefusal,
    unlockForRestore,
    canOfferBiometricForRestore,
    unlockForRestoreWithBiometrics,
    clearRestoreVault,
    registerWipeFinishedHandler,
  };

  return (
    <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
