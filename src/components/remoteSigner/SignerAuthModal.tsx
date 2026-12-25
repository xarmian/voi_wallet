import { columnStyle } from '@/constants/layout';
import { PinKeypad, pinStyles } from '@/components/common/PinKeypad';
/**
 * SignerAuthModal - Authentication modal for signer device signing
 *
 * Shows PIN entry or biometric prompt to authorize signing.
 * Returns the PIN (for PIN auth) or undefined (for biometric auth) to the caller.
 * The caller can then use this to retrieve private keys and sign transactions.
 */

import { useCoverPaused } from '@/hooks/useCoverPaused';
import { isCovered } from '@/utils/lockCover';
import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  ScrollView,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import WholeWordText from '@/components/common/WholeWordText';
import * as LocalAuthentication from 'expo-local-authentication';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import {
  FIT_ONE_LINE,
  ROW_ITEM,
  useEnlargedText,
} from '@/hooks/useEnlargedText';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme, scrims, wallpaper } from '@/constants/themes';
import { KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER } from '@/constants/accessibility';
import { AccountSecureStorage } from '@/services/secure';
import type { SecretSource } from '@/services/secure/SessionKeyVault';
import { hapticNotify } from '@/utils/haptics';
import { pinUnreadableText } from '@/utils/pinUnreadable';

interface SignerAuthModalProps {
  visible: boolean;
  /** Called when auth succeeds. pin is the entered PIN or undefined for biometric auth */
  onSuccess: (pin?: string) => void;
  /** Called when user cancels */
  onCancel: () => void;
  /** Number of transactions being signed */
  transactionCount?: number;
  /**
   * Optional override for the main prompt text. Defaults to the transaction
   * signing wording ("Sign N transaction(s)"). Callers that unlock for a
   * non-signing purpose (e.g. authorizing a pairing export) pass their own.
   */
  message?: string;
  /**
   * Optional override for the biometric system prompt. Defaults to
   * "Authenticate to sign transactions".
   */
  biometricPromptMessage?: string;
}

export default function SignerAuthModal({
  visible,
  onSuccess,
  onCancel,
  transactionCount = 1,
  message,
  biometricPromptMessage,
}: SignerAuthModalProps) {
  const { theme } = useTheme();
  const covered = useCoverPaused();
  const styles = useThemedStyles(createStyles);
  const enlarged = useEnlargedText();

  const [pin, setPin] = useState('');
  const coverEpoch = useRef(0);
  useEffect(() => {
    if (covered) {
      coverEpoch.current += 1;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The external lock must discard typed input before the Modal reopens.
      setPin('');
    }
  }, [covered]);
  // The stored credential kind decides the input: numeric keypad for a PIN, a
  // masked text field for a passphrase (PR7). Defaults to 'pin' until the read
  // resolves so existing PIN wallets show the keypad immediately.
  const [credentialSource, setCredentialSource] = useState<SecretSource>('pin');
  const isPassphrase = credentialSource === 'passphrase';
  const secretNoun = isPassphrase ? 'passphrase' : 'PIN';
  const [error, setError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [pinAttempts, setPinAttempts] = useState(0);
  const [isLocked, setIsLocked] = useState(false);
  const [lockUntil, setLockUntil] = useState<number | null>(null);

  const MAX_ATTEMPTS = 5;
  const LOCKOUT_DURATION = 30000; // 30 seconds

  // Check biometric availability on mount
  useEffect(() => {
    const checkBiometric = async () => {
      try {
        const compatible = await LocalAuthentication.hasHardwareAsync();
        const enrolled = await LocalAuthentication.isEnrolledAsync();
        const biometricEnabled =
          await AccountSecureStorage.isBiometricEnabled();
        setBiometricAvailable(compatible && enrolled && biometricEnabled);
      } catch {
        setBiometricAvailable(false);
      }
    };

    if (visible) {
      checkBiometric();
      setPin('');
      setError(null);
      setPinAttempts(0);
      setIsLocked(false);
      setLockUntil(null);
    }
  }, [visible]);

  // Read the stored credential kind once on mount so the correct input renders.
  useEffect(() => {
    let cancelled = false;
    AccountSecureStorage.getCredentialSource()
      .then((source) => {
        if (!cancelled && source) {
          setCredentialSource(source);
        }
      })
      .catch(() => {
        // Keep the default ('pin') — the keypad still works for a PIN wallet, and
        // a passphrase wallet's verifyPin rejects a wrong-format entry safely.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-prompt for biometric auth when modal opens
  useEffect(() => {
    if (
      visible &&
      biometricAvailable &&
      !isVerifying &&
      !covered &&
      !isLocked
    ) {
      handleBiometricAuth();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- biometric auto-prompt on open; keyed on visible/biometricAvailable/covered. handleBiometricAuth, isVerifying and isLocked are read at that commit; verification completion and lockout expiry must not re-prompt.
  }, [visible, biometricAvailable, covered]);

  // Handle lockout timer
  useEffect(() => {
    if (lockUntil) {
      const remaining = lockUntil - Date.now();
      if (remaining > 0) {
        const timer = setTimeout(() => {
          setIsLocked(false);
          setLockUntil(null);
          setPinAttempts(0);
        }, remaining);
        return () => clearTimeout(timer);
      } else {
        setIsLocked(false);
        setLockUntil(null);
        setPinAttempts(0);
      }
    }
  }, [lockUntil]);

  const handleNumberPress = (number: string) => {
    if (isLocked || pin.length >= 6 || isVerifying) return;

    const newPin = pin + number;
    setPin(newPin);
    setError(null);

    if (newPin.length === 6) {
      handlePinSubmit(newPin);
    }
  };

  const handleBackspace = () => {
    if (isLocked || isVerifying) return;
    setPin(pin.slice(0, -1));
    setError(null);
  };

  const handlePinSubmit = async (enteredPin: string) => {
    const epoch = coverEpoch.current;
    setIsVerifying(true);
    setError(null);

    try {
      const check = await AccountSecureStorage.checkPin(enteredPin);

      if (epoch !== coverEpoch.current || isCovered()) {
        setPin('');
        return;
      }
      if (check === 'verified') {
        onSuccess(enteredPin);
      } else if (check === 'unreadable') {
        setPin('');
        hapticNotify('error');
        setError(pinUnreadableText(secretNoun));
      } else {
        const attempts = pinAttempts + 1;
        setPinAttempts(attempts);
        setPin('');
        hapticNotify('error');

        if (attempts >= MAX_ATTEMPTS) {
          setIsLocked(true);
          // eslint-disable-next-line react-hooks/purity -- False positive: this Date.now() runs inside handlePinSubmit, an async event handler invoked on submit (after `await checkPin`), NOT during render. Reading the wall clock at call time to stamp the lockout expiry is correct here. No biometric/auth behavior changed.
          setLockUntil(Date.now() + LOCKOUT_DURATION);
          setError('Too many attempts. Try again in 30 seconds.');
        } else {
          setError(
            `Incorrect ${secretNoun}. ${MAX_ATTEMPTS - attempts} attempts remaining.`
          );
        }
      }
    } catch (error) {
      console.error('Secret verification error:', error);
      setError(`Failed to verify ${secretNoun}`);
      setPin('');
    } finally {
      setIsVerifying(false);
    }
  };

  // Passphrase submit — reuses the same handlePinSubmit()/verify path as the
  // keypad; it only differs in how the secret is entered (full string vs. digits).
  const handlePassphraseSubmit = () => {
    if (isLocked || isVerifying || pin.length === 0) return;
    handlePinSubmit(pin);
  };

  const handleBiometricAuth = async () => {
    const epoch = coverEpoch.current;
    if (isCovered() || isVerifying || isLocked) return;
    setIsVerifying(true);
    setError(null);

    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage:
          biometricPromptMessage ?? 'Authenticate to sign transactions',
        fallbackLabel: 'Use PIN',
        cancelLabel: 'Cancel',
        requireConfirmation: true,
      });

      if (epoch !== coverEpoch.current || isCovered()) {
        setPin('');
        return;
      }
      if (result.success) {
        onSuccess(undefined); // No PIN needed for biometric
      } else if (result.error === 'user_fallback') {
        // User chose to use PIN instead
        setError(null);
      } else if (result.error === 'user_cancel') {
        // User cancelled - don't show error
        setError(null);
      }
    } catch (error) {
      console.error('Biometric auth error:', error);
      setError('Biometric authentication failed');
    } finally {
      setIsVerifying(false);
    }
  };

  const getMessage = () => {
    if (message) {
      return message;
    }
    if (transactionCount === 1) {
      return 'Sign 1 transaction';
    }
    return `Sign ${transactionCount} transactions`;
  };

  const renderPinDots = () => (
    <View style={styles.pinDots}>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <View
          key={i}
          style={[
            styles.pinDot,
            i < pin.length && styles.pinDotFilled,
            {
              backgroundColor:
                i < pin.length ? theme.colors.primaryDark : wallpaper.clear,
            },
          ]}
        />
      ))}
    </View>
  );

  const renderPassphraseInput = () => {
    const submitDisabled = isLocked || isVerifying || pin.length === 0;
    return (
      <View style={styles.passphraseContainer}>
        <TextInput
          style={styles.passphraseInput}
          value={pin}
          onChangeText={(text) => {
            setPin(text);
            setError(null);
          }}
          placeholder="Enter your passphrase"
          placeholderTextColor={theme.colors.textMuted}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={!isLocked && !isVerifying}
          onSubmitEditing={handlePassphraseSubmit}
          returnKeyType="go"
          autoFocus
        />
        <TouchableOpacity
          style={[
            styles.passphraseSubmit,
            submitDisabled && styles.passphraseSubmitDisabled,
          ]}
          onPress={handlePassphraseSubmit}
          disabled={submitDisabled}
        >
          <Text style={styles.passphraseSubmitText}>Unlock</Text>
        </TouchableOpacity>
      </View>
    );
  };

  const numberPad = (
    <PinKeypad>
      {[
        ['1', '2', '3'],
        ['4', '5', '6'],
        ['7', '8', '9'],
        ['bio', '0', 'del'],
      ].map((row, rowIndex) => (
        <View key={rowIndex} style={styles.keypadRow}>
          {row.map((key) => {
            if (key === 'bio') {
              if (!biometricAvailable) {
                return <View key={key} style={styles.keypadSpace} />;
              }
              return (
                <TouchableOpacity
                  key={key}
                  style={styles.keypadButton}
                  onPress={handleBiometricAuth}
                  disabled={isVerifying || isLocked}
                  accessibilityRole="button"
                  accessibilityLabel="Use biometrics"
                >
                  <Ionicons
                    name="finger-print"
                    size={28}
                    color={
                      isLocked
                        ? theme.colors.textMuted
                        : theme.colors.primaryDark
                    }
                  />
                </TouchableOpacity>
              );
            }

            if (key === 'del') {
              return (
                <TouchableOpacity
                  key={key}
                  style={styles.keypadButton}
                  onPress={handleBackspace}
                  disabled={isVerifying || isLocked}
                  accessibilityRole="button"
                  accessibilityLabel="Delete last digit"
                >
                  <Ionicons
                    name="backspace-outline"
                    size={24}
                    color={
                      isLocked ? theme.colors.textMuted : theme.colors.text
                    }
                  />
                </TouchableOpacity>
              );
            }

            return (
              <TouchableOpacity
                key={key}
                style={styles.keypadButton}
                onPress={() => handleNumberPress(key)}
                disabled={isVerifying || isLocked}
              >
                <Text
                  style={[
                    styles.keypadButtonText,
                    (isVerifying || isLocked) && styles.numberTextDisabled,
                  ]}
                  maxFontSizeMultiplier={KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER}
                >
                  {key}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      ))}
    </PinKeypad>
  );

  return (
    <Modal
      visible={visible && !covered}
      animationType="slide"
      transparent={true}
      onRequestClose={() => {
        coverEpoch.current += 1;
        onCancel();
      }}
    >
      <View style={styles.overlay}>
        <View style={styles.container}>
          {/* Header */}
          <View style={[styles.header, enlarged && styles.headerWrapped]}>
            <TouchableOpacity
              style={styles.cancelButton}
              onPress={() => {
                coverEpoch.current += 1;
                onCancel();
              }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
            <WholeWordText
              style={[styles.title, enlarged && styles.titleEnlarged]}
              {...(!enlarged && { ...FIT_ONE_LINE, minimumFontScale: 0.8 })}
              accessibilityRole="header"
            >
              Authenticate
            </WholeWordText>
            {!enlarged && <View style={styles.placeholder} />}
          </View>

          {/* Scrolls so very large text on a short window never pushes the sheet's top off screen. */}
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            bounces={false}
            alwaysBounceVertical={false}
          >
            <View style={styles.iconContainer}>
              <Ionicons
                name="lock-closed-outline"
                size={36}
                color={theme.colors.primaryDark}
              />
            </View>

            <WholeWordText style={styles.message}>{getMessage()}</WholeWordText>

            {isVerifying && (
              <ActivityIndicator
                size="small"
                color={theme.colors.primary}
                style={styles.verifying}
              />
            )}

            {!isPassphrase && renderPinDots()}

            {error && (
              <WholeWordText style={styles.error}>{error}</WholeWordText>
            )}

            {isPassphrase ? renderPassphraseInput() : numberPad}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...pinStyles(theme),
    overlay: {
      flex: 1,
      backgroundColor: scrims.medium,
      justifyContent: 'flex-end',
    },
    container: {
      ...columnStyle,
      maxHeight: '90%',
      backgroundColor: theme.glassLevels[3].fill,
      borderColor: theme.glassLevels[3].border,
      borderWidth: 1,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      ...theme.shadows.lg,
      paddingBottom: Platform.OS === 'ios' ? 34 : 20,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    // Give the enlarged title its own line so Cancel cannot squeeze it.
    headerWrapped: {
      flexWrap: 'wrap',
      rowGap: theme.spacing.xs,
    },
    cancelButton: {
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    cancelText: { ...theme.typography.body, color: theme.colors.primaryDark },
    // ROW_ITEM, not flex: 1, so the title gives back its full-row width when the
    // text size goes back down with the sheet open.
    title: {
      ...ROW_ITEM,
      minWidth: 0,
      textAlign: 'center',
      marginHorizontal: theme.spacing.xs,
      fontSize: 17,
      fontWeight: '600',
      color: theme.colors.text,
    },
    titleEnlarged: {
      flexGrow: 0,
      width: '100%',
      marginHorizontal: 0,
    },
    placeholder: {
      width: 60,
    },
    scroll: {
      flexGrow: 0,
      flexShrink: 1,
    },
    content: {
      alignItems: 'center',
      paddingTop: 12,
      paddingHorizontal: 20,
    },
    iconContainer: {
      width: 60,
      height: 60,
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.glassLevels[2].fill,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: 10,
    },
    message: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 12,
    },
    verifying: {
      marginBottom: 8,
    },
    pinDots: {
      flexDirection: 'row',
      gap: 20,
      marginBottom: 12,
    },
    passphraseContainer: {
      width: '100%',
      maxWidth: 300,
      marginBottom: 24,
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
    error: {
      fontSize: 14,
      color: theme.colors.error,
      textAlign: 'center',
      marginBottom: 16,
    },
    numberTextDisabled: {
      color: theme.colors.textMuted,
    },
  });
