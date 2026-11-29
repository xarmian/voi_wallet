import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Platform,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { redactError } from '@/utils/logRedaction';
import { wipeAllLocalData } from '@/services/wipe';
import {
  isCacheOnlyWipeFailure,
  showWipeCompleteNotice,
  showWipeIncompleteNotice,
} from '@/services/wipe/notices';
import type { WipeCachesIncompleteError } from '@/types/wallet';

// Cross-platform confirm dialog (mirrors LockScreen.showAlert): on web there is
// no native Alert, so fall back to window.confirm for the multi-button
// (destructive) case and window.alert otherwise.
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
    Alert.alert(title, message, buttons);
  }
};

// Bound the recheck after a reset, so a wedged native call leaves the reset
// retry usable. A timeout fails closed just like a rejected deletion.
const RESET_STEP_TIMEOUT_MS = 8000;

/**
 * TASK-469: the longest this screen shows "Resetting…" for one wipe. The wipe
 * bounds each of its own steps (5 s or 15 s) and runs many of them; on this
 * screen the keychain is failing, so those bounds can run out and the wipe can
 * take far longer than the step bound and still complete. So the screen never
 * calls a wipe that is merely slow incomplete before this deadline. But a few
 * waits inside the wipe have no bound (a storage read or a mutex wait in
 * clearAll), and one that never settles keeps the wipe running for good. Past
 * this deadline the screen reports the wipe incomplete and frees its buttons,
 * and keeps following the same wipe: a late success shows the complete notice
 * and re-runs the check (a late result with only library caches left does the
 * same with the caches notice, TASK-597). It is longer than the boot's 30 s
 * finish bound, so a wipe the boot gave up on gets more time here.
 */
export const RECOVERY_WIPE_DEADLINE_MS = 120000;

class StepTimeoutError extends Error {}

const withTimeout = <T,>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new StepTimeoutError(`${label} timed out after ${ms}ms`));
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

interface SecureStorageUnavailableScreenProps {
  /**
   * Re-run the auth-init check. Wired to AuthContext.recheckAuthState so a
   * transient keychain/keystore failure can recover WITHOUT a full app restart:
   * if secure storage is readable again the check clears securityUnavailable and
   * this screen unmounts; if it still fails, the recovery state is re-entered.
   */
  onRetry: () => Promise<void>;
}

/**
 * Fail-closed recovery screen (TASK-213). Rendered ONLY when the strict,
 * lock-determining secure-storage reads at boot still fail after bounded retry
 * (authState.securityUnavailable === true) — i.e. secure storage is genuinely
 * unreadable. It grants ZERO wallet access: it is neither the unlocked setup
 * state nor the normal PIN lock, and it exposes no path into the wallet.
 *
 * Two actions, in priority order:
 *  - Retry: re-run the check. Recovers a TRANSIENT failure with no data loss.
 *  - Reset & restore: the escape hatch for a PERSISTENT failure (a permanently
 *    desynced keystore or an irrecoverably corrupt local blob) that Retry can
 *    never clear. It wipes ONLY local data — the on-chain accounts are untouched
 *    and are recoverable from the user's recovery phrase — then re-runs the check
 *    so the app lands in Onboarding (restore-from-phrase). Without this the user
 *    would be permanently stranded here (Retry re-failing forever). Guarded by a
 *    double confirmation because it is destructive to un-backed-up local state.
 */
export default function SecureStorageUnavailableScreen({
  onRetry,
}: SecureStorageUnavailableScreenProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [isRetrying, setIsRetrying] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  // Type-RESET friction (Dave's decision, TASK-213): the destructive wipe stays
  // disabled until the user types the exact word RESET — stronger intent than a
  // checkbox, ON TOP OF the existing double confirmation.
  const [resetConfirmText, setResetConfirmText] = useState('');
  // FIX 3(a): "reset didn't resolve it" signal. Set when a reset attempt starts.
  // On a SUCCESSFUL reset the recheck clears securityUnavailable and this screen
  // UNMOUNTS, destroying this state — so the message never shows. If the reset
  // does NOT resolve the failure the screen stays mounted, this stays true, and
  // the guidance renders (no silent loop). This survives-by-unmount design needs
  // no fragile post-await timing check.
  const [resetAttempted, setResetAttempted] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const RESET_CONFIRM_WORD = 'RESET';
  const canReset = resetConfirmText === RESET_CONFIRM_WORD;
  // Avoid a setState-after-unmount warning: on a SUCCESSFUL retry/reset this
  // screen unmounts (securityUnavailable cleared) before the handler resumes.
  const mountedRef = useRef(true);
  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Each reset press is one attempt. A wipe that outlived the deadline is
  // followed only while its attempt is the latest: a second press joins the
  // same wipe (wipeAllLocalData returns the running one) and owns its outcome,
  // so one outcome shows one notice.
  const attemptRef = useRef(0);

  const busy = isRetrying || isResetting;

  const handleRetry = async () => {
    if (busy) return;
    setIsRetrying(true);
    try {
      await onRetry();
    } catch (error) {
      // recheckAuthState fails closed internally; nothing to surface here.
      console.error('Retry of auth-init check failed:', error);
    } finally {
      if (mountedRef.current) {
        setIsRetrying(false);
      }
    }
  };

  // Re-run the auth check: with local data wiped it resolves to genuine
  // absence ⇒ unlocked setup ⇒ Onboarding (restore-from-recovery-phrase).
  // Bounded too, so a recheck that never settles can't strand "Resetting…".
  const recheckAfterWipe = () =>
    withTimeout(onRetry(), RESET_STEP_TIMEOUT_MS, 'recheck');

  /**
   * The screen already reported this wipe incomplete at the deadline. If it
   * later completes while this screen is mounted and no later press took it
   * over, show the complete notice and re-run the check, as the success path
   * does. A late result with only library caches left is finished too
   * (TASK-597): the same steps with the caches notice instead. Any other late
   * failure shows no new notice.
   */
  const followLateWipe = (wipe: Promise<void>, attempt: number) => {
    const current = () => mountedRef.current && attemptRef.current === attempt;
    const finishLate = async (cachesLeft?: WipeCachesIncompleteError) => {
      if (!current()) return;
      setResetError(null);
      setIsResetting(true);
      if (cachesLeft) showWipeIncompleteNotice(cachesLeft);
      else showWipeCompleteNotice();
      try {
        await recheckAfterWipe();
      } catch (error) {
        console.error('Recheck after a late reset failed:', redactError(error));
      } finally {
        if (mountedRef.current) {
          setIsResetting(false);
        }
      }
    };
    wipe.then(
      () => finishLate(),
      (error: unknown) => {
        if (isCacheOnlyWipeFailure(error)) return finishLate(error);
      }
    );
  };

  const performReset = async () => {
    attemptRef.current += 1;
    const attempt = attemptRef.current;
    setIsResetting(true);
    // Mark the attempt BEFORE the wipe. A SUCCESSFUL reset unmounts this screen
    // (securityUnavailable cleared), discarding this flag; if we stay mounted the
    // reset did NOT resolve the failure and the guidance below renders.
    setResetAttempted(true);
    setResetError(null);
    try {
      let wipe: Promise<void> | undefined;
      // TASK-597: a result with only library caches left is finished. Every
      // key and storage step is confirmed and the wipe cleared its request,
      // so it moves on exactly as a complete wipe does, with the caches notice
      // instead of the complete one. This matches LockScreen's reset and the
      // boot resume in AuthContext; a later press runs the whole wipe again.
      let cachesLeft: WipeCachesIncompleteError | undefined;
      try {
        // TASK-415 / TASK-469: reset fails closed when key material can't be
        // verifiably erased. wipeAllLocalData records the wipe request first, then
        // erases secure storage, the wallet blob and every other local record
        // not on the allow-list, and clears the request only when all of it is
        // complete; an incomplete wipe is finished by the next
        // launch. A keychain that fails every read can't support wallet setup
        // either; wiping metadata here would recreate TASK-413's orphan-PIN state.
        wipe = wipeAllLocalData();
        await withTimeout(wipe, RECOVERY_WIPE_DEADLINE_MS, 'wipe');
      } catch (error) {
        if (isCacheOnlyWipeFailure(error)) {
          console.error('Reset left library caches:', redactError(error));
          cachesLeft = error;
        } else {
          if (mountedRef.current) {
            setResetError(
              "Couldn't erase all wallet data from secure storage. Restart your device and try again. If your device is low on storage, free some up first."
            );
          }
          // The same message as the lock screen; the user stays on this
          // screen, and the next reset runs the whole wipe.
          showWipeIncompleteNotice(error);
          // Past the deadline the wipe is still running: keep following it.
          if (wipe && error instanceof StepTimeoutError)
            followLateWipe(wipe, attempt);
          throw error;
        }
      }
      // Only after the wipe reported complete, or confirmed every key and
      // storage step with only caches left.
      if (cachesLeft) showWipeIncompleteNotice(cachesLeft);
      else showWipeCompleteNotice();
      await recheckAfterWipe();
    } catch (error) {
      // A throw here (or a recheck that re-lands on recovery without throwing)
      // leaves this screen mounted; resetAttempted stays true and the inline
      // "reset didn't resolve it" guidance renders — no silent loop.
      console.error(
        'Reset of secure storage state failed:',
        redactError(error)
      );
    } finally {
      if (mountedRef.current) {
        setIsResetting(false);
      }
    }
  };

  const confirmReset = () => {
    // Gate on both the typed-RESET word and the not-busy state, so this can never
    // be triggered before the friction is satisfied.
    if (busy || !canReset) return;
    showAlert(
      'Reset and start over?',
      'This deletes all accounts, keys, contacts, messages and connections from this device. App settings like theme and network are kept.\n\n' +
        'Only accounts backed by a recovery phrase you personally hold can be restored — each from its own phrase. Watch-only, Ledger, and remote-signer accounts must be re-added manually. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Continue',
          style: 'destructive',
          onPress: () =>
            showAlert(
              'Are you sure?',
              'Make sure you have EVERY recovery phrase before continuing. All local wallet data on this device will be permanently erased.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Erase and restore',
                  style: 'destructive',
                  onPress: () => {
                    void performReset();
                  },
                },
              ]
            ),
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Scrolls so long text never clips the header or the reset button. */}
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        bounces={false}
        alwaysBounceVertical={false}
      >
        <View style={styles.header}>
          <Ionicons
            name="warning-outline"
            size={48}
            color={theme.colors.error}
          />
          <Text style={styles.title}>Secure storage unavailable</Text>
          <Text style={styles.subtitle}>
            Your device&apos;s secure storage could not be read, so the wallet
            was kept locked to protect your accounts. This is often temporary —
            try again first.
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.retryButton, busy && styles.buttonDisabled]}
          onPress={handleRetry}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Retry secure storage check"
        >
          <Ionicons
            name="refresh-outline"
            size={20}
            color={theme.colors.buttonText}
          />
          <Text style={styles.retryButtonText}>
            {isRetrying ? 'Checking…' : 'Retry'}
          </Text>
        </TouchableOpacity>

        <Text style={styles.hint}>
          If retrying doesn&apos;t help, your device&apos;s secure storage may
          be permanently reset (for example after changing your device passcode
          or restoring your phone from a backup). Resetting erases ALL local
          wallet data on this device. Only accounts you hold a recovery phrase
          for can be restored — each from its own phrase. Watch-only, Ledger,
          and remote-signer accounts, and account names, are not covered by a
          recovery phrase and must be re-added manually. Make sure you have
          every recovery phrase before continuing.
        </Text>

        <Text style={styles.resetPrompt}>
          Type {RESET_CONFIRM_WORD} below to enable erasing all local data.
        </Text>
        <TextInput
          style={styles.resetInput}
          value={resetConfirmText}
          onChangeText={setResetConfirmText}
          editable={!busy}
          autoCapitalize="characters"
          autoCorrect={false}
          placeholder={RESET_CONFIRM_WORD}
          placeholderTextColor={theme.colors.textMuted}
          accessibilityLabel="Type RESET to enable erasing all local data"
        />

        {resetAttempted && !busy ? (
          <Text
            style={styles.resetFailedNotice}
            accessibilityLiveRegion="polite"
          >
            {resetError ??
              "Reset didn't resolve the problem. Fully restart your device and reopen the app. If it keeps happening, contact support."}
          </Text>
        ) : null}

        <TouchableOpacity
          style={[
            styles.resetButton,
            (busy || !canReset) && styles.buttonDisabled,
          ]}
          onPress={confirmReset}
          disabled={busy || !canReset}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy || !canReset }}
          accessibilityLabel="Reset app and restore from recovery phrase"
        >
          <Ionicons name="trash-outline" size={18} color={theme.colors.error} />
          <Text style={styles.resetButtonText}>
            {isResetting
              ? 'Resetting…'
              : 'Reset & restore from recovery phrase'}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background,
    },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.lg,
      justifyContent: 'center',
      alignItems: 'center',
    },
    header: {
      alignItems: 'center',
      marginBottom: theme.spacing.xxl,
    },
    title: {
      fontSize: 24,
      fontWeight: 'bold',
      color: theme.colors.text,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: 16,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 22,
    },
    retryButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.xxl,
      gap: theme.spacing.sm,
      minWidth: 180,
    },
    buttonDisabled: {
      opacity: 0.6,
    },
    retryButtonText: {
      color: theme.colors.buttonText,
      fontSize: 16,
      fontWeight: '600',
    },
    hint: {
      fontSize: 13,
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginTop: theme.spacing.xl,
      lineHeight: 18,
      paddingHorizontal: theme.spacing.lg,
    },
    resetButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: theme.colors.error,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.lg,
      gap: theme.spacing.sm,
      marginTop: theme.spacing.lg,
    },
    resetButtonText: {
      color: theme.colors.error,
      fontSize: 14,
      fontWeight: '600',
    },
    resetPrompt: {
      fontSize: 13,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.xl,
      marginBottom: theme.spacing.sm,
      paddingHorizontal: theme.spacing.lg,
    },
    resetInput: {
      alignSelf: 'stretch',
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.md,
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      marginHorizontal: theme.spacing.lg,
      color: theme.colors.text,
      fontSize: 16,
      textAlign: 'center',
      letterSpacing: 2,
    },
    resetFailedNotice: {
      fontSize: 13,
      color: theme.colors.error,
      textAlign: 'center',
      marginTop: theme.spacing.lg,
      lineHeight: 18,
      paddingHorizontal: theme.spacing.lg,
    },
  });
