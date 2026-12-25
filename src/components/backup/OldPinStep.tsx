/**
 * The old-PIN step of an onboarding restore (TASK-504, DOC-507 section 3).
 * Shown when the device has a PIN credential but no accounts, before a backup
 * file is chosen. It only collects the PIN and reports the result; the caller
 * owns the vault. While PIN entry is paused it performs NO write: it reads the
 * stored throttle, renders, and counts down to the stored end time.
 *
 * TASK-509: when the caller can offer it, a biometric button reads the old PIN
 * saved for biometric unlock (on a reinstalled phone the keychain keeps it) and
 * the caller checks it exactly as a typed PIN. The step only sees the result;
 * the secret never reaches it. The saved PIN is not read until the button is
 * tapped; opening the step reads only the flag, enrollment and wipe state.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import {
  BIOMETRIC_CANCELLED_TEXT,
  BIOMETRIC_INVALID_TEXT,
  BIOMETRIC_NO_ITEM_TEXT,
  BIOMETRIC_UNAVAILABLE_TEXT,
  BIOMETRIC_UNLOCK_LABEL,
  OLD_PIN_NORMAL_TEXT,
  OLD_PIN_UNREADABLE_TEXT,
  OLD_PIN_WRONG_TEXT,
  oldPinLockedText,
} from '@/services/backup/oldPinCopy';
import { FORGOT_LINK_TEXT } from '@/services/backup/forgottenPinCopy';
import type {
  BiometricRestoreUnlockResult,
  RestoreUnlockResult,
} from '@/contexts/AuthContext';

interface Props {
  unlock: (secret: string) => Promise<RestoreUnlockResult>;
  /** The stored lockout end (epoch ms), or null when PIN entry is open. A read
   *  of the stored throttle, never a screen counter. */
  readLockedUntil: () => Promise<number | null>;
  onVerified: (epoch: number) => void;
  /** "I don't remember it": leads only to the forgotten-PIN step, which needs a
   *  verified backup file and its password. Offered while PIN entry is paused
   *  too, so the screen never dead-ends. */
  onForgotten: () => void;
  /** Whether to show the biometric button. Run once when the step opens; it
   *  must only read, never prompt. A throw hides the button. */
  canOfferBiometric?: () => Promise<boolean>;
  /** Run on a tap of the biometric button. */
  unlockWithBiometric?: () => Promise<BiometricRestoreUnlockResult>;
  now?: () => number;
}

const BIOMETRIC_LINES: Partial<
  Record<BiometricRestoreUnlockResult['status'], string>
> = {
  no_item: BIOMETRIC_NO_ITEM_TEXT,
  biometric_cancelled: BIOMETRIC_CANCELLED_TEXT,
  invalid: BIOMETRIC_INVALID_TEXT,
  cancelled: BIOMETRIC_CANCELLED_TEXT,
  unavailable: BIOMETRIC_UNAVAILABLE_TEXT,
  // Shown only while the step is not visibly locked: when the throttle could
  // not be read, PIN entry shows as open and the tap would otherwise do
  // nothing visible. During a real lockout the countdown replaces it.
  locked: BIOMETRIC_UNAVAILABLE_TEXT,
};

// After these the button is hidden for the rest of the step: a stale saved PIN
// would cost another try, and a missing or unusable one would only prompt
// again. A cancelled prompt or check keeps the button for a retry, and so does
// `locked` (the button returns when a lockout ends).
const BIOMETRIC_HIDE_AFTER: ReadonlySet<
  BiometricRestoreUnlockResult['status']
> = new Set(['invalid', 'no_item', 'unavailable']);

export default function OldPinStep({
  unlock,
  readLockedUntil,
  onVerified,
  onForgotten,
  canOfferBiometric,
  unlockWithBiometric,
  now = Date.now,
}: Props) {
  const covered = useCoverPaused();
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();
  const [pin, setPin] = useState('');
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [biometricOffered, setBiometricOffered] = useState(false);
  const [biometricLine, setBiometricLine] = useState<string | null>(null);
  // One check at a time, PIN or biometric. Set before the first await, so a
  // second tap or submit that lands before React re-renders with `busy`
  // cannot start a second check (or a second prompt).
  const checkInFlight = useRef(false);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [tick, setTick] = useState(now());

  useEffect(() => {
    if (covered) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A lock must discard the typed restore PIN.
      setPin('');
    }
  }, [covered]);

  const refresh = useCallback(async () => {
    try {
      setLockedUntil(await readLockedUntil());
    } catch {
      // An unreadable throttle is shown as open: verifyPin itself refuses while
      // locked, without hashing or counting.
      setLockedUntil(null);
    }
  }, [readLockedUntil]);

  // The first read of the stored throttle, when the step opens.
  useEffect(() => {
    let cancelled = false;
    readLockedUntil()
      .then((value) => {
        if (!cancelled) setLockedUntil(value);
      })
      .catch(() => {
        if (!cancelled) setLockedUntil(null);
      });
    return () => {
      cancelled = true;
    };
  }, [readLockedUntil]);

  // Whether the biometric button is offered, read once when the step opens.
  useEffect(() => {
    if (!canOfferBiometric) return;
    let cancelled = false;
    canOfferBiometric()
      .then((value) => {
        if (!cancelled) setBiometricOffered(value === true);
      })
      .catch(() => {
        if (!cancelled) setBiometricOffered(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canOfferBiometric]);

  // Live countdown to the STORED end time; at the end the step returns to its
  // normal state without a relaunch.
  useEffect(() => {
    if (lockedUntil === null) return;
    const id = setInterval(() => {
      const t = now();
      setTick(t);
      if (t >= lockedUntil) {
        clearInterval(id);
        void refresh();
      }
    }, 1000);
    return () => clearInterval(id);
  }, [lockedUntil, now, refresh]);

  const locked = lockedUntil !== null && tick < lockedUntil;

  // The throttle is not re-read here: its read may fail too, and that arms a
  // lockout which would replace this line with "Too many wrong tries".
  const showUnreadable = useCallback(() => {
    setPin('');
    setBiometricLine(OLD_PIN_UNREADABLE_TEXT);
  }, []);

  const submit = useCallback(async () => {
    if (checkInFlight.current || busy || locked || !pin) return;
    checkInFlight.current = true;
    setBusy(true);
    setWrong(false);
    setBiometricLine(null);
    try {
      const result = await unlock(pin);
      if (result.status === 'verified') {
        setPin('');
        onVerified(result.epoch);
        return;
      }
      setPin('');
      if (result.status === 'unreadable') {
        showUnreadable();
        return;
      }
      if (result.status === 'invalid') setWrong(true);
      await refresh();
    } finally {
      checkInFlight.current = false;
      setBusy(false);
    }
  }, [busy, locked, pin, unlock, onVerified, refresh, showUnreadable]);

  // One check at a time: shares `checkInFlight` (and `busy`) with the PIN
  // submit. The forgotten link does not wait on it.
  const submitBiometric = useCallback(async () => {
    if (checkInFlight.current || busy || locked || !unlockWithBiometric) {
      return;
    }
    checkInFlight.current = true;
    setBusy(true);
    setWrong(false);
    setBiometricLine(null);
    try {
      const result = await unlockWithBiometric();
      if (result.status === 'verified') {
        setPin('');
        onVerified(result.epoch);
        return;
      }
      if (result.status === 'unreadable') {
        showUnreadable();
        return;
      }
      // A stale saved PIN counts as a wrong try, so the throttle is re-read
      // after every other outcome, as after a PIN submit.
      const line = BIOMETRIC_LINES[result.status];
      if (line) setBiometricLine(line);
      if (BIOMETRIC_HIDE_AFTER.has(result.status)) setBiometricOffered(false);
      await refresh();
    } catch {
      setBiometricLine(BIOMETRIC_CANCELLED_TEXT);
    } finally {
      checkInFlight.current = false;
      setBusy(false);
    }
  }, [busy, locked, unlockWithBiometric, onVerified, refresh, showUnreadable]);

  return (
    <View style={styles.container}>
      <Text style={styles.text}>
        {locked
          ? oldPinLockedText((lockedUntil ?? 0) - tick)
          : OLD_PIN_NORMAL_TEXT}
      </Text>
      {!locked && wrong && (
        <Text style={styles.error}>{OLD_PIN_WRONG_TEXT}</Text>
      )}
      {!locked && !wrong && biometricLine && (
        <Text style={styles.error}>{biometricLine}</Text>
      )}
      {!locked && (
        <>
          <TextInput
            style={styles.input}
            value={pin}
            onChangeText={setPin}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="PIN"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Old PIN"
            editable={!busy}
            onSubmitEditing={submit}
          />
          <TouchableOpacity
            style={styles.button}
            onPress={submit}
            disabled={busy || !pin}
            accessibilityRole="button"
          >
            <Text style={styles.buttonText}>Continue</Text>
          </TouchableOpacity>
          {biometricOffered && unlockWithBiometric && (
            <TouchableOpacity
              style={styles.biometricButton}
              onPress={submitBiometric}
              disabled={busy}
              accessibilityRole="button"
            >
              <Ionicons name="finger-print" size={24} color={colors.primary} />
              <Text style={styles.biometricText}>{BIOMETRIC_UNLOCK_LABEL}</Text>
            </TouchableOpacity>
          )}
        </>
      )}
      <TouchableOpacity
        onPress={onForgotten}
        style={styles.link}
        accessibilityRole="button"
      >
        <Text style={styles.linkText}>{FORGOT_LINK_TEXT}</Text>
      </TouchableOpacity>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      marginBottom: theme.spacing.lg,
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
    text: {
      fontSize: 15,
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
    },
    error: {
      fontSize: 14,
      color: theme.colors.error,
      marginBottom: theme.spacing.sm,
    },
    input: {
      backgroundColor: theme.glassLevels[1].fill,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.borderLight,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
    },
    button: {
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      alignItems: 'center',
    },
    biometricButton: {
      marginTop: theme.spacing.md,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      borderWidth: 1,
      borderColor: theme.colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
    },
    biometricText: {
      color: theme.colors.primaryDark,
      fontWeight: '600',
      marginLeft: theme.spacing.sm,
    },
    link: {
      marginTop: theme.spacing.md,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    linkText: { color: theme.colors.primaryDark },
    buttonText: { color: theme.colors.buttonText, fontWeight: '600' },
  });
