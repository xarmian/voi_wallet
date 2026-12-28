import { GlassSurface } from '@/components/common/GlassSurface';
import WholeWordText from '@/components/common/WholeWordText';
import { StatusRegion } from '@/components/common/StatusRegion';
import { LockTile } from '@/components/common/LockTile';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { PinKeypad, pinStyles } from '@/components/common/PinKeypad';
import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import {
  AppState,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Platform,
  useWindowDimensions,
} from 'react-native';

import { Ionicons } from '@/components/common/Ionicons';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import { WalletConnectV1Connections } from '@/services/walletconnect/v1';
import {
  buildWaitingSummary,
  pairingLine,
} from '@/services/walletconnect/waitingSummary';
import {
  useLockFocus,
  type LockFocusSource,
} from '@/contexts/LockFocusContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER } from '@/constants/accessibility';
import { useAuth } from '@/contexts/AuthContext';
import { AccountSecureStorage } from '@/services/secure';
import type { PinThrottleState } from '@/services/secure';
import type { SecretSource } from '@/services/secure/SessionKeyVault';
import { wipeAllLocalData } from '@/services/wipe';
import {
  StepTimeoutError,
  WIPE_SCREEN_DEADLINE_MS,
  withTimeout,
} from '@/services/wipe/deadline';
import { claimWipeOutcome } from '@/services/wipe/outcomeOwner';
import {
  isCacheOnlyWipeFailure,
  showWipeCompleteNotice,
  showWipeIncompleteNotice,
} from '@/services/wipe/notices';
import type { WipeCachesIncompleteError } from '@/types/wallet';
import { hapticNotify } from '@/utils/haptics';
import { redactError } from '@/utils/logRedaction';
import { showAlertOverLock } from '@/utils/coveredAlerts';
import { SECURITY_CONFIG, SECURITY_MESSAGES } from '@/config/security';

// Cross-platform alert helper
const showAlert = (
  title: string,
  message: string,
  buttons?: {
    text: string;
    onPress?: () => void;
    style?: 'default' | 'cancel' | 'destructive';
  }[]
) => {
  if (Platform.OS === 'web') {
    if (buttons && buttons.length > 1) {
      const confirmed = window.confirm(`${title}\n\n${message}`);
      if (confirmed) {
        const confirmButton =
          buttons.find((b) => b.style === 'destructive') ||
          buttons[buttons.length - 1];
        confirmButton?.onPress?.();
      }
    } else {
      window.alert(`${title}\n\n${message}`);
      buttons?.[0]?.onPress?.();
    }
  } else {
    showAlertOverLock(title, message, buttons);
  }
};

// One authentication (PIN, passphrase or biometric) at a time. Kept behind a
// hook so the flag is only read from event handlers and effects, never during
// render, and the compiler does not treat it as render-reachable.
function useAuthenticationGuard() {
  const active = useRef(false);
  const tryBegin = useCallback(() => {
    if (active.current) return false;
    active.current = true;
    return true;
  }, []);
  const end = useCallback(() => {
    active.current = false;
  }, []);
  return useMemo(() => ({ tryBegin, end }), [tryBegin, end]);
}

// What a credential-kind read found: the stored kind, null when there is no
// credential, 'unreadable' when the read threw or timed out, or 'unmounted'
// when the screen was gone by the time it resolved (nothing was applied).
type CredentialKindRead = SecretSource | null | 'unreadable' | 'unmounted';

// The stored credential kind, which decides the input (keypad or passphrase
// field). A read resolving makes the kind known: a kind switches the input
// (clearEntry drops what was typed for the other one), null (no credential)
// leaves it as it is. A read that throws or times out leaves the kind unknown
// and the displayed kind as it was. The read runs on mount, again on focus and
// on AppState 'active' while the kind is unknown (so one failed read cannot
// leave the wrong input up until the app is relaunched), and on demand through
// the returned readCredentialKind (a refused entry re-reads it). A read already
// in flight is shared, and nothing is applied once the screen is gone: a read
// that resolves or fails after unmount reports 'unmounted'. Kept behind a hook,
// like useAuthenticationGuard, so its refs are only read from event handlers and
// effects, never during render.
function useCredentialKind(focus: LockFocusSource, clearEntry: () => void) {
  const [credentialSource, setCredentialSource] = useState<SecretSource>('pin');
  const [known, setKnown] = useState(false);
  const displayed = useRef<SecretSource>('pin');
  const inFlight = useRef<Promise<CredentialKindRead> | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const readCredentialKind = useCallback((): Promise<CredentialKindRead> => {
    const current = inFlight.current;
    if (current) return current;
    const read = (async (): Promise<CredentialKindRead> => {
      try {
        const source = await AccountSecureStorage.getCredentialSource();
        if (!mounted.current) return 'unmounted';
        setKnown(true);
        if (source && source !== displayed.current) {
          displayed.current = source;
          setCredentialSource(source);
          clearEntry();
        }
        return source;
      } catch {
        // A failed read that settles after the screen is gone must not be
        // reported as a read at all: the caller would go on to alert.
        return mounted.current ? 'unreadable' : 'unmounted';
      }
    })();
    inFlight.current = read;
    void read.then(() => {
      if (inFlight.current === read) inFlight.current = null;
    });
    return read;
  }, [clearEntry]);

  useEffect(() => {
    void readCredentialKind();
  }, [readCredentialKind]);

  useEffect(() => {
    if (known) return;
    const removeFocus = focus.addListener('focus', () => {
      void readCredentialKind();
    });
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void readCredentialKind();
    });
    return () => {
      removeFocus();
      appState.remove();
    };
  }, [focus, known, readCredentialKind]);

  return useMemo(
    () => ({ credentialSource, readCredentialKind }),
    [credentialSource, readCredentialKind]
  );
}

// Format a remaining-lockout duration as M:SS for the live countdown.
const formatCountdown = (ms: number): string => {
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

function useWaitingSummary(visible: boolean) {
  const queue = RequestQueue.getInstance();
  const subscribe = useCallback(
    (listener: () => void) => queue.subscribe(listener),
    [queue]
  );
  const getSnapshot = useCallback(() => queue.getSnapshot(), [queue]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) return;
    const interval = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(interval);
  }, [visible]);
  return visible ? buildWaitingSummary(snapshot, now) : null;
}

/** The line about a followed v1 link, or null when there is none to show. */
function usePairingLine(visible: boolean): string | null {
  const connections = WalletConnectV1Connections.getInstance();
  const state = useSyncExternalStore(
    connections.subscribePairing,
    connections.getPairing
  );
  return visible ? pairingLine(state) : null;
}

export default function LockScreen({
  onEverythingDeleted,
}: {
  /**
   * Called once a Delete Everything has completed, before the auth re-check.
   * This screen is an overlay above a navigator that still holds the previous
   * wallet's routes, so the owner sends the root back to Onboarding.
   */
  onEverythingDeleted?: () => void;
} = {}) {
  const focus = useLockFocus();
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const {
    authState,
    unlock,
    unlockWithBiometrics,
    recheckAuthState,
    consumeUnlockRefusal,
  } = useAuth();
  const covers = authState.isLocked || !authState.isAuthenticated;
  const summary = useWaitingSummary(covers);
  const linkLine = usePairingLine(covers && !summary);
  const hasSummary = !!summary || !!linkLine;
  const [pin, setPin] = useState('');
  // The stored credential kind decides the input: numeric keypad for a PIN, a
  // masked text field for a passphrase (PR7). Defaults to 'pin' until a read
  // resolves so existing PIN wallets show the keypad immediately. A read that
  // errors leaves the kind unknown and the default displayed; it is read again
  // (TASK-629), see useCredentialKind.
  const clearEntry = useCallback(() => setPin(''), []);
  const { credentialSource, readCredentialKind } = useCredentialKind(
    focus,
    clearEntry
  );
  const isPassphrase = credentialSource === 'passphrase';
  const secretNoun = isPassphrase ? 'passphrase' : 'PIN';

  // Lockout state is now sourced from the PERSISTENT throttle in
  // AccountSecureStorage (DOC-137 §8 / TASK-26) instead of local React state, so
  // it survives an app relaunch. `nowTick` drives the live countdown.
  const [throttle, setThrottle] = useState<PinThrottleState>({
    lockedUntil: null,
    attemptsRemaining: SECURITY_CONFIG.PIN_ATTEMPT_LIMIT,
  });
  const [nowTick, setNowTick] = useState(() => Date.now());
  // Until the FIRST persisted-throttle read resolves we don't know whether the
  // wallet is locked out, so PIN entry stays disabled — the UI must never
  // momentarily look unlocked while the persisted state is actually locked
  // (Codex P2 hydration flicker).
  const [hydrated, setHydrated] = useState(false);

  const isLocked =
    throttle.lockedUntil !== null && nowTick < throttle.lockedUntil;
  const lockRemainingMs = isLocked
    ? Math.max(0, (throttle.lockedUntil ?? 0) - nowTick)
    : 0;
  // Gate all PIN input on both the lockout AND hydration.
  const inputDisabled = isLocked || !hydrated;
  const showReset = isLocked || throttle.attemptsRemaining <= 2;
  const compactHeader =
    useWindowDimensions().height < 760 && (hasSummary || showReset);

  const refreshThrottle = useCallback(async () => {
    try {
      const state = await AccountSecureStorage.getPinThrottleState();
      setThrottle(state);
    } catch (error) {
      console.error('Failed to read PIN throttle state:', redactError(error));
    } finally {
      // Hydrated regardless of success — on a read error the service still
      // fails closed, and we don't want to strand input disabled forever.
      setHydrated(true);
    }
  }, []);

  // Load persisted lockout on mount so a relaunch during a lockout stays locked.
  useEffect(() => {
    const loadThrottleState = async () => {
      await refreshThrottle();
    };
    loadThrottleState();
    // Defensive: if the throttle read hangs, don't strand PIN input disabled
    // forever. Flip hydrated after 3s regardless — the service is still the real
    // gate (verifyPin rejects a locked PIN), so failing the UI toward "enabled"
    // is safe.
    const hydrationTimeout = setTimeout(() => setHydrated(true), 3000);
    return () => clearTimeout(hydrationTimeout);
  }, [refreshThrottle]);

  // While locked, tick every second to drive the countdown and auto-unlock when
  // the window elapses (re-reading the persisted state to clear the lockout).
  useEffect(() => {
    if (throttle.lockedUntil === null) {
      return;
    }
    const interval = setInterval(() => {
      const t = Date.now();
      if (t >= (throttle.lockedUntil ?? 0)) {
        refreshThrottle();
      } else {
        setNowTick(t);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [throttle.lockedUntil, refreshThrottle]);

  // Delete Everything outlives a press: a wipe still running at the deadline is
  // followed after the screen has reported it incomplete (TASK-593). Whether
  // this screen is still mounted decides only whether it navigates and touches
  // its own state; who reports the outcome is the press's claim (performReset).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // The wipe can finish after this screen is gone, and recheckAuthState is
  // recreated on every AuthContext render, so a late finish takes the latest
  // one the screen was given.
  const recheckAuthStateRef = useRef(recheckAuthState);
  useEffect(() => {
    recheckAuthStateRef.current = recheckAuthState;
  });

  const unlockButtonRef = useRef<React.ComponentRef<typeof View>>(null);
  const authentication = useAuthenticationGuard();
  const focusGeneration = useRef(0);
  const focused = useRef(false);
  const biometricAttempted = useRef(false);
  const pendingActive = useRef<
    ReturnType<typeof AppState.addEventListener> | undefined
  >(undefined);
  const biometricAuth = useRef({
    enabled: authState.biometricEnabled,
    unlock: unlockWithBiometrics,
  });
  // Keep the latest values for the focus handler. Declared before the focus
  // effect, so both run in the same commit and the handler never reads stale ones.
  useEffect(() => {
    biometricAuth.current = {
      enabled: authState.biometricEnabled,
      unlock: unlockWithBiometrics,
    };
  }, [authState.biometricEnabled, unlockWithBiometrics]);

  const promptBiometric = useCallback(
    async (manual = false) => {
      if (
        !biometricAuth.current.enabled ||
        !focus.isFocused() ||
        AppState.currentState !== 'active' ||
        (!manual && biometricAttempted.current)
      )
        return;
      if (!authentication.tryBegin()) return;
      pendingActive.current?.remove();
      pendingActive.current = undefined;
      biometricAttempted.current = true;
      const generation = focusGeneration.current;
      const isCurrent = () =>
        generation === focusGeneration.current &&
        focus.isFocused() &&
        AppState.currentState !== 'background';
      try {
        const success = await biometricAuth.current.unlock(isCurrent);
        if (success && isCurrent()) hapticNotify('success');
      } catch (error) {
        console.error('Biometric authentication error:', redactError(error));
      } finally {
        authentication.end();
      }
    },
    [focus, authentication]
  );

  useEffect(() => {
    const onFocus = () => {
      if (focused.current) {
        if (!biometricAttempted.current) void promptBiometric();
        return;
      }
      focused.current = true;
      focusGeneration.current++;
      biometricAttempted.current = false;
      const generation = focusGeneration.current;
      if (AppState.currentState === 'active') {
        void promptBiometric();
      } else {
        pendingActive.current = AppState.addEventListener('change', (state) => {
          if (
            state !== 'active' ||
            generation !== focusGeneration.current ||
            biometricAttempted.current
          )
            return;
          pendingActive.current?.remove();
          pendingActive.current = undefined;
          void promptBiometric();
        });
      }
    };
    const onBlur = () => {
      focused.current = false;
      focusGeneration.current++;
      pendingActive.current?.remove();
      pendingActive.current = undefined;
    };
    const removeFocus = focus.addListener('focus', onFocus);
    const removeBlur = focus.addListener('blur', onBlur);
    if (focus.isFocused()) onFocus();
    return () => {
      onBlur();
      removeFocus();
      removeBlur();
    };
  }, [focus, promptBiometric]);

  const handleNumberPress = (number: string) => {
    if (inputDisabled || pin.length >= 6) return;

    const newPin = pin + number;
    setPin(newPin);

    if (newPin.length === 6) {
      verifyPin(newPin);
    }
  };

  const handleBackspace = () => {
    if (inputDisabled) return;
    setPin(pin.slice(0, -1));
  };

  const verifyPin = async (enteredPin: string) => {
    if (!authentication.tryBegin()) {
      setPin('');
      return;
    }
    // The kind on display when this entry was submitted.
    const submittedKind = credentialSource;
    try {
      // The throttle as it stood before this entry. Comparing it with the
      // throttle after the refusal says whether the entry was counted. A failed
      // read leaves the baseline unknown (null); it never stops the unlock.
      let baseline: PinThrottleState | null = null;
      try {
        baseline = await AccountSecureStorage.getPinThrottleState();
      } catch {
        baseline = null;
      }
      // unlock() -> AccountSecureStorage.verifyPin() applies the persistent
      // throttle internally (and returns a plain boolean). We read the resulting
      // lockout/remaining-attempts back via the separate throttle-state query.
      const success = await unlock(enteredPin, () => focus.isFocused());
      setPin('');
      if (!focus.isFocused()) return;

      if (success) {
        hapticNotify('success');
        setThrottle({
          lockedUntil: null,
          attemptsRemaining: SECURITY_CONFIG.PIN_ATTEMPT_LIMIT,
        });
        return;
      }

      // TASK-469: unlock refused because a wipe is pending. The PIN was never
      // checked and the attempt counter was not touched, so this is NOT an
      // incorrect PIN: say nothing here and leave the throttle as it is. The
      // auth check the refusal ran shows the right screen or notice itself.
      if (consumeUnlockRefusal() === 'wipe_pending') return;

      hapticNotify('error');
      // TASK-629: a refusal that never reached the attempt counter (no credential
      // read, or an entry in the wrong format for the stored kind) looks the same
      // as a wrong entry here, so say which it was. The kind is read again: one
      // that differs from the one on display switches the input (the read does
      // it and clears the entry). Whether the entry was counted comes from the
      // throttle: it is counted when a lockout began or the attempts remaining
      // fell below the baseline.
      const storedKind = await readCredentialKind();
      if (storedKind === 'unmounted') return;
      // getPinThrottleState() returns lockedUntil=null once a lockout has
      // elapsed, so a non-null value here means "currently locked".
      const state = await AccountSecureStorage.getPinThrottleState();
      setThrottle(state);
      // The reads above can take a while; the screen may have lost focus.
      if (!focus.isFocused()) return;

      const counted =
        baseline !== null &&
        (state.lockedUntil !== null ||
          state.attemptsRemaining < baseline.attemptsRemaining);
      const uncounted = baseline !== null && !counted;
      const readKind =
        storedKind === 'pin' || storedKind === 'passphrase' ? storedKind : null;
      // A counted entry was checked against the stored kind, so name that one
      // when the read switched the input; otherwise the kind it was entered as.
      const incorrectNoun =
        (readKind ?? submittedKind) === 'passphrase' ? 'passphrase' : 'PIN';
      const showIncorrect = () => {
        if (state.attemptsRemaining > 0) {
          showAlert(
            `Incorrect ${incorrectNoun}`,
            `${state.attemptsRemaining} attempt${
              state.attemptsRemaining === 1 ? '' : 's'
            } remaining`
          );
        } else {
          showAlert(
            `Incorrect ${incorrectNoun}`,
            SECURITY_MESSAGES.PIN_ATTEMPTS_EXCEEDED
          );
        }
      };
      const showCouldNotUnlock = () =>
        showAlert(
          "Couldn't Unlock",
          "The wallet couldn't read its stored PIN or passphrase. Try again in a moment. If this keeps happening, close and reopen the app."
        );

      if (state.lockedUntil !== null) {
        showAlert('Too Many Attempts', SECURITY_MESSAGES.PIN_ATTEMPTS_EXCEEDED);
      } else if (counted) {
        showIncorrect();
      } else if (readKind !== null && readKind !== submittedKind) {
        if (readKind === 'passphrase') {
          showAlert(
            'Use Your Passphrase',
            'This wallet unlocks with a passphrase.'
          );
        } else {
          showAlert('Use Your PIN', 'This wallet unlocks with a 6-digit PIN.');
        }
      } else if (
        uncounted &&
        AccountSecureStorage.isSecretFormatValid(enteredPin, submittedKind)
      ) {
        // Well-formed for the kind it was entered as, yet never counted: the
        // store did not check it (no credential read, or the read failed).
        showCouldNotUnlock();
      } else if (baseline === null && storedKind === 'unreadable') {
        showCouldNotUnlock();
      } else {
        showIncorrect();
      }
    } catch (error) {
      setPin('');
      console.error('Secret verification error:', redactError(error));
      hapticNotify('error');
      showAlert('Error', `Failed to verify ${secretNoun}`);
    } finally {
      authentication.end();
    }
  };

  // Passphrase submit — the local verifyPin() drives the same unlock/throttle path
  // as the keypad; it only differs in how the secret is entered.
  const handlePassphraseSubmit = () => {
    if (inputDisabled || pin.length === 0) return;
    verifyPin(pin);
  };

  const handleReset = () => {
    showAlert(
      'Reset Application',
      'This deletes all accounts, keys, contacts, messages and connections from this device. App settings like theme and network are kept.',
      [
        {
          text: 'Cancel',
          style: 'cancel',
        },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: confirmReset,
        },
      ]
    );
  };

  const confirmReset = () => {
    showAlert(
      'Final Confirmation',
      'This is your last chance. All wallet data will be permanently deleted.',
      [
        {
          text: 'Cancel',
          style: 'cancel',
        },
        {
          text: 'Delete Everything',
          style: 'destructive',
          onPress: performReset,
        },
      ]
    );
  };

  // The tail every finished wipe shares: re-check the auth state, then show the
  // notice. It touches no local state, so a finish after the screen is gone can
  // run it too.
  const recheckAndNotify = async (cachesLeft?: WipeCachesIncompleteError) => {
    // Force the AuthContext to re-check the initial state
    try {
      await recheckAuthStateRef.current();
    } catch (error) {
      console.error('Reset recheck error:', redactError(error));
    }

    // Shown only here: after the wipe reported complete, or confirmed every
    // key and storage step with only caches left.
    if (cachesLeft) showWipeIncompleteNotice(cachesLeft);
    else showWipeCompleteNotice();
  };

  // What follows a wipe that finished: everything is gone, so the routes under
  // this overlay are the previous wallet's. Send the root to Onboarding while
  // still covered, reset local state (the wipe also erased the persisted PIN
  // throttle), then re-check the auth state and show the notice.
  const finishWipe = async (cachesLeft?: WipeCachesIncompleteError) => {
    // TASK-469: the root goes back to Onboarding first.
    onEverythingDeleted?.();

    setPin('');
    setThrottle({
      lockedUntil: null,
      attemptsRemaining: SECURITY_CONFIG.PIN_ATTEMPT_LIMIT,
    });

    await recheckAndNotify(cachesLeft);
  };

  /**
   * The result of a wipe that finished, reported by the press that owns it
   * (isOwner is that press's claim, see performReset), and by no other. A
   * mounted screen goes on to Onboarding (finishWipe). An unmounted one
   * (a failed-closed boot replaced it with the recovery screen) leaves
   * navigation and local state to the screen that is gone, and only re-checks
   * and shows the notice.
   */
  const reportFinishedWipe = (
    isOwner: () => boolean,
    cachesLeft?: WipeCachesIncompleteError
  ): Promise<void> => {
    if (!isOwner()) return Promise.resolve();
    return mountedRef.current
      ? finishWipe(cachesLeft)
      : recheckAndNotify(cachesLeft);
  };

  /**
   * The screen already reported this wipe incomplete at the deadline. If the
   * wipe later completes and this press still owns its outcome, report it as an
   * on-time wipe is reported. A late result with only library caches left is
   * finished too (TASK-597), with the caches notice. Any other late failure
   * shows no new notice.
   */
  const followLateWipe = (wipe: Promise<void>, isOwner: () => boolean) => {
    const finishLate = (cachesLeft?: WipeCachesIncompleteError) => {
      reportFinishedWipe(isOwner, cachesLeft).catch((error: unknown) => {
        console.error('Late reset finish error:', redactError(error));
      });
    };
    wipe.then(
      () => finishLate(),
      (error: unknown) => {
        if (isCacheOnlyWipeFailure(error)) finishLate(error);
      }
    );
  };

  const performReset = async () => {
    // Several callers can wait on one wipe: wipeAllLocalData returns the running
    // one to a second caller, and the recovery screen's Reset and the boot's join
    // can be among them. Each press claims the outcome just before it calls the
    // wipe, and reports it (a notice, the re-check, the navigation) only while
    // no later press has claimed it, so one outcome is reported once. Whether
    // this screen is still mounted does not decide who reports: it decides only
    // whether the report navigates (reportFinishedWipe).
    const isOwner = claimWipeOutcome();
    // TASK-469: one bounded, verified wipe. It resolves ONLY when everything is
    // erased; on any failure the user stays on this screen with a plain message
    // and the wipe request stays recorded, so the next launch finishes it.
    // TASK-597: a wipe that failed ONLY on library caches is finished: every
    // key and storage step is confirmed and the wipe cleared its request, so it
    // goes on to Onboarding as success does, with the caches notice instead
    // (as the boot resume in AuthContext does).
    // TASK-593: a wipe still running at the deadline is reported incomplete
    // and then followed (followLateWipe).
    let cachesLeft: WipeCachesIncompleteError | undefined;
    let wipe: Promise<void> | undefined;
    try {
      wipe = wipeAllLocalData();
      await withTimeout(wipe, WIPE_SCREEN_DEADLINE_MS, 'wipe');
    } catch (error) {
      console.error('Reset error:', redactError(error));
      if (!isCacheOnlyWipeFailure(error)) {
        if (!isOwner()) return;
        showWipeIncompleteNotice(error);
        // Past the deadline the wipe is still running: keep following it.
        if (wipe && error instanceof StepTimeoutError)
          followLateWipe(wipe, isOwner);
        return;
      }
      cachesLeft = error;
    }

    await reportFinishedWipe(isOwner, cachesLeft);
  };

  const renderPinDots = () => {
    return (
      <View testID="pin-dots" style={styles.pinContainer}>
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <View
            key={index}
            style={[
              styles.pinDot,
              index < pin.length ? styles.pinDotFilled : null,
            ]}
          />
        ))}
      </View>
    );
  };

  const renderPassphraseInput = () => {
    return (
      <View style={styles.passphraseContainer}>
        <TextInput
          style={styles.passphraseInput}
          value={pin}
          onChangeText={setPin}
          placeholder="Enter your passphrase"
          placeholderTextColor={theme.colors.textMuted}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={!inputDisabled}
          onSubmitEditing={handlePassphraseSubmit}
          returnKeyType="go"
          autoFocus
        />
        <View ref={unlockButtonRef} collapsable={false}>
          <TouchableOpacity
            style={[
              styles.passphraseSubmit,
              (inputDisabled || pin.length === 0) &&
                styles.passphraseSubmitDisabled,
            ]}
            onPress={handlePassphraseSubmit}
            disabled={inputDisabled || pin.length === 0}
          >
            <Text style={styles.passphraseSubmitText}>Unlock</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const renderKeypad = () => {
    const numbers = [
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['7', '8', '9'],
      ['', '0', 'backspace'],
    ];

    return (
      <PinKeypad>
        {numbers.map((row, rowIndex) => (
          <View key={rowIndex} style={styles.keypadRow}>
            {row.map((item, itemIndex) => {
              if (item === '') {
                return <View key={itemIndex} style={styles.keypadSpace} />;
              }

              if (item === 'backspace') {
                return (
                  <TouchableOpacity
                    key={itemIndex}
                    style={styles.keypadButton}
                    onPress={handleBackspace}
                    disabled={inputDisabled}
                    accessibilityRole="button"
                    accessibilityLabel="Delete last digit"
                  >
                    <Ionicons
                      name="backspace-outline"
                      size={24}
                      color={theme.colors.text}
                    />
                  </TouchableOpacity>
                );
              }

              return (
                <TouchableOpacity
                  key={itemIndex}
                  style={styles.keypadButton}
                  onPress={() => handleNumberPress(item)}
                  disabled={inputDisabled}
                >
                  <Text
                    style={styles.keypadButtonText}
                    maxFontSizeMultiplier={
                      KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER
                    }
                  >
                    {item}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        ))}
      </PinKeypad>
    );
  };

  return (
    <CoastSafeArea style={styles.container} edges={['top', 'bottom']}>
      {/* Scrolls so a tall lockout layout is never clipped at either edge. Not a
          tab, but it fills the screen like one: on Android inTabScreen shrinks
          the view by the keyboard, so everything stays within reach. */}
      <KeyboardAwareScrollView
        inTabScreen
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator
        bounces={false}
        alwaysBounceVertical={false}
        keepVisibleRef={unlockButtonRef}
      >
        <View
          style={
            hasSummary
              ? [styles.header, styles.headerWithSummary]
              : styles.header
          }
        >
          {!compactHeader && <LockTile />}
          <WholeWordText style={styles.title}>Wallet Locked</WholeWordText>
          <WholeWordText style={styles.subtitle}>
            {hydrated
              ? `Enter your ${secretNoun} to unlock`
              : 'Checking status…'}
          </WholeWordText>
          {summary && (
            <GlassSurface level={2} style={styles.summary}>
              <Text style={styles.summaryTitle}>{summary.title}</Text>
              <Text style={styles.summaryLine}>{summary.dappLine}</Text>
              <Text style={styles.summaryLine} numberOfLines={1}>
                {summary.detailLine}
              </Text>
              <Text style={styles.summaryLine} numberOfLines={1}>
                {summary.ageLine}
              </Text>
              {summary.moreLine && (
                <Text style={styles.summaryLine} numberOfLines={1}>
                  {summary.moreLine}
                </Text>
              )}
            </GlassSurface>
          )}
          <StatusRegion message={linkLine} style={styles.linkRegion}>
            {linkLine && (
              <GlassSurface level={2} style={styles.summary}>
                <Text style={styles.summaryLine}>{linkLine}</Text>
              </GlassSurface>
            )}
          </StatusRegion>
        </View>

        {!isPassphrase && renderPinDots()}

        {isLocked && (
          <View style={styles.lockoutContainer}>
            <Text style={styles.lockoutText}>
              Too many wrong tries, so {secretNoun} entry is paused.
            </Text>
            <Text style={styles.lockoutCountdown}>
              Try again in {formatCountdown(lockRemainingMs)}
            </Text>
          </View>
        )}

        {authState.biometricEnabled && (
          <TouchableOpacity
            style={styles.biometricButton}
            onPress={() => promptBiometric(true)}
          >
            <Ionicons
              name="finger-print"
              size={26}
              color={theme.colors.primaryDark}
            />
            <Text style={styles.biometricText}>Use Biometric</Text>
          </TouchableOpacity>
        )}

        {isPassphrase ? renderPassphraseInput() : renderKeypad()}

        {!isLocked &&
          throttle.attemptsRemaining < SECURITY_CONFIG.PIN_ATTEMPT_LIMIT &&
          throttle.attemptsRemaining > 0 && (
            <View style={styles.attemptsContainer}>
              <Text style={styles.lockoutText}>
                {throttle.attemptsRemaining} attempt
                {throttle.attemptsRemaining === 1 ? '' : 's'} remaining
              </Text>
            </View>
          )}

        {showReset && (
          <View style={styles.resetContainer}>
            <Text style={styles.resetHelpText}>
              Forgot your PIN? You can reset the application, but this will
              delete all data.
            </Text>
            <TouchableOpacity style={styles.resetButton} onPress={handleReset}>
              <Ionicons
                name="refresh-outline"
                size={20}
                color={theme.colors.error}
              />
              <Text style={styles.resetButtonText}>Reset Application</Text>
            </TouchableOpacity>
          </View>
        )}
      </KeyboardAwareScrollView>
    </CoastSafeArea>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...pinStyles(theme),
    container: {
      flex: 1,
    },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.sm,
      justifyContent: 'center',
    },
    header: {
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading1,
      textAlign: 'center',
      color: theme.colors.text,
      marginTop: theme.spacing.sm,
      marginBottom: theme.spacing.xs,
    },
    // The waiting summary must not push the keypad off a small screen, so the
    // header gives up most of its bottom margin and the detail lines stay on
    // one row each. The dApp line may wrap, so the host stays readable.
    headerWithSummary: {
      marginBottom: theme.spacing.sm,
    },
    summary: {
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      width: '100%',
      gap: theme.spacing.xs,
      alignItems: 'center',
      marginTop: theme.spacing.sm,
    },
    linkRegion: {
      alignSelf: 'stretch',
    },
    summaryLine: {
      fontSize: 13,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    summaryTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: 16,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    pinContainer: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
      gap: 20,
    },
    passphraseContainer: {
      marginBottom: theme.spacing.lg,
      gap: theme.spacing.md,
    },
    passphraseInput: {
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      fontSize: 18,
      color: theme.colors.text,
      backgroundColor: theme.glassLevels[1].fill,
    },
    passphraseSubmit: {
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: theme.spacing.md,
      alignItems: 'center',
    },
    passphraseSubmitDisabled: {
      opacity: 0.5,
    },
    passphraseSubmitText: {
      color: theme.colors.buttonText,
      fontSize: 16,
      fontWeight: '600',
    },
    biometricButton: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minHeight: 48,
      marginBottom: theme.spacing.md,
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.lg,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
    biometricText: {
      ...theme.typography.body,
      color: theme.colors.primaryDark,
      flexShrink: 1,
    },
    lockoutContainer: {
      marginVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.sm,
    },
    attemptsContainer: {
      marginTop: theme.spacing.sm,
      paddingHorizontal: theme.spacing.sm,
    },
    lockoutText: {
      fontSize: 14,
      color: theme.colors.error,
      textAlign: 'center',
      lineHeight: 20,
    },
    lockoutCountdown: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.error,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
      fontVariant: ['tabular-nums'],
    },
    resetContainer: {
      marginTop: theme.spacing.sm,
      paddingHorizontal: theme.spacing.sm,
      alignItems: 'center',
    },
    resetHelpText: {
      fontSize: 12,
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginBottom: theme.spacing.sm,
      lineHeight: 16,
    },
    resetButton: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      paddingHorizontal: theme.spacing.lg,
      backgroundColor: theme.colors.errorLight,
      borderRadius: theme.borderRadius.lg,
      borderWidth: 1,
      borderColor: theme.colors.error,
    },
    resetButtonText: {
      fontSize: 14,
      color: theme.colors.error,
      marginLeft: theme.spacing.sm,
      fontWeight: '500',
    },
  });
