import { GlassSurface } from '@/components/common/GlassSurface';
import { PinKeypad, pinStyles } from '@/components/common/PinKeypad';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { isCovered } from '@/utils/lockCover';
import React, {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Platform,
  ScrollView,
} from 'react-native';
import { NativeModal } from '@/components/common/NativeModal';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER } from '@/constants/accessibility';
import { useAuth } from '@/contexts/AuthContext';
import { AccountSecureStorage } from '@/services/secure';
import type { SecretSource } from '@/services/secure/SessionKeyVault';
import { LedgerDeviceInfo } from '@/services/ledger/transport';
import { hapticNotify } from '@/utils/haptics';
import { SECURITY_CONFIG } from '@/config/security';
import { pinLockoutMsLeft, usePinThrottle } from '@/hooks/usePinThrottle';
import { attemptsLeftText, pinLockedText } from '@/utils/pinThrottleText';
import { pinUnreadableText, pinUnreadableTitle } from '@/utils/pinUnreadable';

// Cross-platform alert helper
const showAlert = (
  title: string,
  message: string,
  buttons?: { text: string; onPress?: () => void }[]
) => {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n\n${message}`);
    buttons?.[0]?.onPress?.();
  } else {
    Alert.alert(title, message, buttons);
  }
};

type LedgerStatus =
  | 'searching'
  | 'waiting_for_connection'
  | 'waiting_for_app'
  | 'waiting_for_confirmation'
  | 'error';

interface UnifiedAuthModalProps {
  visible: boolean;
  onSuccess: (pin?: string) => void;
  onCancel: () => void;
  title?: string;
  message?: string;
  purpose?:
    | 'sign_transaction'
    | 'export_keys'
    | 'delete_account'
    | 'access_private_key';
  biometricEnabled?: boolean;
  isProcessing?: boolean;
  isLedgerFlow?: boolean;
  ledgerStatus?: LedgerStatus;
  ledgerDevice?: LedgerDeviceInfo | null;
  onLedgerRetry?: () => void;
  /**
   * Draw over the parent instead of in a native Modal of its own. For a parent
   * that is itself a native Modal: iOS cannot dismiss two nested ones at once
   * and leaves the outer one on screen, over the lock cover. The parent fills
   * the screen and handles the Android back button.
   */
  inline?: boolean;
}

export default function UnifiedAuthModal({
  visible,
  onSuccess,
  onCancel,
  title = 'Authentication Required',
  message = 'Please authenticate to continue',
  purpose = 'sign_transaction',
  biometricEnabled,
  isProcessing = false,
  isLedgerFlow = false,
  ledgerStatus = 'searching',
  ledgerDevice = null,
  onLedgerRetry,
  inline = false,
}: UnifiedAuthModalProps) {
  const { theme } = useTheme();
  const covered = useCoverPaused();
  const styles = useThemedStyles(createStyles);
  const { authState } = useAuth();
  const [pin, setPin] = useState('');
  // The stored credential kind decides the input: numeric keypad for a PIN, a
  // masked text field for a passphrase (PR7). Defaults to 'pin' until the read
  // resolves so existing PIN wallets show the keypad immediately.
  const [credentialSource, setCredentialSource] = useState<SecretSource>('pin');
  const isPassphrase = credentialSource === 'passphrase';
  const secretNoun = isPassphrase ? 'passphrase' : 'PIN';
  const [biometricAuthenticated, setBiometricAuthenticated] = useState(false);
  const { locked, msLeft, attemptsRemaining, refresh } = usePinThrottle(
    visible && !covered
  );
  // Only next to PIN or passphrase entry, not while the accepted request runs.
  const attemptsText =
    !locked &&
    !isProcessing &&
    !biometricAuthenticated &&
    attemptsRemaining !== null &&
    attemptsRemaining < SECURITY_CONFIG.PIN_ATTEMPT_LIMIT
      ? attemptsLeftText(attemptsRemaining)
      : null;
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [biometricAttempted, setBiometricAttempted] = useState(false);
  // Bumped every time the modal closes, and when a biometric success is handed
  // on without a Confirm step. A biometric result that resolves after
  // the modal was closed (an aborted prompt, then a new one) is stale and must
  // not mark the NEW prompt as biometrically authenticated.
  const biometricRunRef = useRef(0);
  const coverEpoch = useRef(0);
  useEffect(() => {
    if (covered) {
      coverEpoch.current += 1;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The external lock must discard typed input and fresh-auth proof before the Modal reopens.
      setPin('');
      setBiometricAuthenticated(false);
    }
  }, [covered]);
  // Discard a pending result once the modal is hidden or unmounted. A layout
  // effect, so no result can settle between that commit and the discard.
  useLayoutEffect(
    () => () => {
      coverEpoch.current += 1;
      biometricRunRef.current += 1;
    },
    [visible]
  );

  // Determine if biometrics should be used
  const shouldUseBiometrics = biometricEnabled ?? authState.biometricEnabled;

  // Reset state when modal opens
  useEffect(() => {
    // Reset before the auto-prompt effect so its attempted flag is retained.
    if (visible) {
      setPin('');
      setBiometricAttempted(false);
      setBiometricAuthenticated(false);
    }
  }, [visible]);

  useEffect(() => {
    if (visible && shouldUseBiometrics && !biometricAttempted && !covered) {
      promptBiometric();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- biometric auto-prompt on open; fires on the visible/biometric/attempted/covered gates, promptBiometric is read at that commit and must not re-fire on its own identity.
  }, [visible, shouldUseBiometrics, biometricAttempted, covered]);

  // Settings can switch between a PIN and a passphrase while this prompt
  // stays mounted. Check on every open without resetting the input while we wait.
  const applyCredentialSource = useEffectEvent((source: SecretSource) => {
    if (source !== credentialSource) {
      setCredentialSource(source);
      setPin('');
    }
  });
  useLayoutEffect(() => {
    let canceled = false;
    async function readCredentialSource() {
      try {
        const source = await AccountSecureStorage.getCredentialSource();
        if (!canceled && source) applyCredentialSource(source);
      } catch {
        // Keep the last known kind and retry on the next open.
      }
    }
    void readCredentialSource();
    return () => {
      canceled = true;
    };
  }, [visible]);

  const getLedgerStatusMessage = (
    status: LedgerStatus
  ): { title: string; message: string; icon: string } => {
    switch (status) {
      case 'searching':
        return {
          title: 'Looking for Ledger Device',
          message: 'Searching for your Ledger device...',
          icon: 'search',
        };
      case 'waiting_for_connection':
        return {
          title: 'Connect Your Ledger',
          message: 'Please connect your Ledger device and unlock it.',
          icon: 'link',
        };
      case 'waiting_for_app':
        return {
          title: 'Open Algorand App',
          message:
            'Please open the Algorand application on your Ledger device.',
          icon: 'apps',
        };
      case 'waiting_for_confirmation':
        return {
          title: 'Confirm on Ledger',
          message: 'Review and approve the transaction on your Ledger device.',
          icon: 'checkmark-circle',
        };
      case 'error':
        return {
          title: 'Connection Failed',
          message: 'Unable to connect to your Ledger device.',
          icon: 'warning',
        };
      default:
        return {
          title: 'Processing Transaction',
          message: 'Please wait while your transaction is being processed...',
          icon: 'time',
        };
    }
  };

  const promptBiometric = async () => {
    if (isCovered()) return;
    const run = biometricRunRef.current;
    const epoch = coverEpoch.current;
    setBiometricAttempted(true);
    setIsAuthenticating(true);

    // Biometric auth not available on web
    if (Platform.OS === 'web') {
      console.log(
        'Biometric authentication not available on web, falling back to PIN'
      );
      setIsAuthenticating(false);
      return;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- platform-guarded: expo-local-authentication is native-only and this branch is unreachable on web (the function returns earlier there); require() keeps it out of the web bundle.
      const LocalAuthentication = require('expo-local-authentication');
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();

      if (!hasHardware || !isEnrolled) {
        console.log(
          'Biometric authentication not available, falling back to PIN'
        );
        setIsAuthenticating(false);
        return;
      }

      if (isCovered() || epoch !== coverEpoch.current) {
        setIsAuthenticating(false);
        setBiometricAttempted(false);
        return;
      }
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage:
          purpose === 'sign_transaction'
            ? 'Authenticate to sign transaction'
            : message,
        fallbackLabel: 'Use PIN',
        cancelLabel: 'Cancel',
        requireConfirmation: true,
      });

      if (epoch !== coverEpoch.current || isCovered()) {
        setPin('');
        setIsAuthenticating(false);
        return;
      }
      if (run !== biometricRunRef.current) return; // stale: the modal was reset
      if (result.success) {
        setIsAuthenticating(false);
        if (purpose === 'sign_transaction') {
          setBiometricAuthenticated(true);
        } else {
          // Nothing to confirm: go straight on. The bump makes any other result
          // still pending for this prompt stale, so this runs once.
          biometricRunRef.current += 1;
          onSuccess();
        }
      } else {
        console.log(
          'Biometric authentication failed or cancelled, showing PIN input'
        );
        setIsAuthenticating(false);
      }
    } catch (error) {
      console.error('Biometric authentication error:', error);
      setIsAuthenticating(false);
    }
  };

  const handleNumberPress = (number: string) => {
    if (locked || pin.length >= 6 || isAuthenticating) return;

    const newPin = pin + number;
    setPin(newPin);

    if (newPin.length === 6) {
      verifyPin(newPin);
    }
  };

  const handleBackspace = () => {
    if (locked || isAuthenticating) return;
    setPin(pin.slice(0, -1));
  };

  const verifyPin = async (enteredPin: string) => {
    const epoch = coverEpoch.current;
    setIsAuthenticating(true);

    try {
      const check = await AccountSecureStorage.checkPin(enteredPin);

      if (epoch !== coverEpoch.current || isCovered()) {
        setPin('');
        setIsAuthenticating(false);
        return;
      }
      if (check === 'verified') {
        setPin('');
        setIsAuthenticating(false);
        void refresh();
        onSuccess(enteredPin);
      } else if (check === 'unreadable') {
        setPin('');
        hapticNotify('error');
        showAlert(
          pinUnreadableTitle(secretNoun),
          pinUnreadableText(secretNoun)
        );
      } else {
        setPin('');
        hapticNotify('error');
        const throttle = await refresh();
        if (epoch !== coverEpoch.current || isCovered()) return;

        const remaining = pinLockoutMsLeft(throttle);
        if (remaining > 0) {
          showAlert('Too Many Attempts', pinLockedText(secretNoun, remaining));
        } else {
          showAlert(
            `Incorrect ${secretNoun}`,
            attemptsLeftText(throttle?.attemptsRemaining ?? null) ??
              'Try again.'
          );
        }
      }
    } catch (error) {
      console.error('Secret verification error:', error);
      if (epoch !== coverEpoch.current) return;
      showAlert('Error', `Failed to verify ${secretNoun}`);
    } finally {
      setIsAuthenticating(false);
    }
  };

  // Passphrase submit — reuses the same verifyPin()/verify path as the keypad;
  // it only differs in how the secret is entered (full string vs. 6 digits).
  const handlePassphraseSubmit = () => {
    if (locked || isAuthenticating || pin.length === 0) return;
    verifyPin(pin);
  };

  const handleBiometricConfirm = () => {
    console.log(
      'handleBiometricConfirm called, onSuccess is:',
      typeof onSuccess
    );
    console.log('About to call onSuccess...');
    try {
      // If parent is managing processing state, call onSuccess immediately
      // This will trigger parent to set isProcessing=true
      onSuccess(); // No PIN needed for biometric auth
      console.log('onSuccess called successfully');
    } catch (error) {
      console.error('Error calling onSuccess:', error);
    }
  };

  const handleBiometricCancel = () => {
    // Cancel the entire authentication process, don't go back to PIN
    handleCancel();
  };

  const handleCancel = () => {
    coverEpoch.current += 1;
    setPin('');
    setBiometricAttempted(false);
    setBiometricAuthenticated(false);
    onCancel();
  };

  const renderPinDots = () => {
    return (
      <View style={styles.pinContainer}>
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
    const submitDisabled = locked || isAuthenticating || pin.length === 0;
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
          editable={!locked && !isAuthenticating}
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

  const numbers = [
    ['1', '2', '3'],
    ['4', '5', '6'],
    ['7', '8', '9'],
    ['', '0', 'backspace'],
  ];

  const keypad = (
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
                  disabled={locked || isAuthenticating}
                  accessibilityRole="button"
                  accessibilityLabel="Delete last digit"
                >
                  <Ionicons
                    name="backspace-outline"
                    size={20}
                    color={locked ? theme.colors.textMuted : theme.colors.text}
                  />
                </TouchableOpacity>
              );
            }

            return (
              <TouchableOpacity
                key={itemIndex}
                style={styles.keypadButton}
                onPress={() => handleNumberPress(item)}
                disabled={locked || isAuthenticating}
              >
                <Text
                  style={[
                    styles.keypadButtonText,
                    locked && styles.numberTextDisabled,
                  ]}
                  maxFontSizeMultiplier={KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER}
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

  const content = (
    <View style={styles.overlay}>
      <GlassSurface level={3} style={styles.modal}>
        {/* Scrolls when large text makes the content taller than the card;
            the buttons below stay fixed. */}
        <ScrollView
          style={styles.scrollArea}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.header}>
            <Ionicons
              name="shield-checkmark"
              size={32}
              color={theme.colors.primary}
            />
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.message}>{message}</Text>
          </View>

          {isAuthenticating ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text style={styles.loadingText}>Authenticating...</Text>
            </View>
          ) : isProcessing ? (
            <View style={styles.processingContainer}>
              {isLedgerFlow ? (
                <>
                  <Ionicons
                    name={getLedgerStatusMessage(ledgerStatus).icon as any}
                    size={48}
                    color={
                      ledgerStatus === 'error'
                        ? theme.colors.error
                        : theme.colors.primary
                    }
                  />
                  <Text
                    style={[
                      styles.processingTitle,
                      ledgerStatus === 'error' && styles.errorTitle,
                    ]}
                  >
                    {getLedgerStatusMessage(ledgerStatus).title}
                  </Text>
                  <Text style={styles.processingMessage}>
                    {getLedgerStatusMessage(ledgerStatus).message}
                  </Text>
                  {ledgerDevice && (
                    <View style={styles.deviceStatusContainer}>
                      <View
                        style={[
                          styles.deviceStatusIndicator,
                          ledgerDevice.connected
                            ? styles.deviceConnected
                            : styles.deviceDisconnected,
                        ]}
                      />
                      <Text style={styles.deviceStatusText}>
                        {ledgerDevice.connected
                          ? `${ledgerDevice.name} connected`
                          : `${ledgerDevice.name} detected`}
                      </Text>
                    </View>
                  )}
                </>
              ) : (
                <>
                  <ActivityIndicator
                    size="large"
                    color={theme.colors.primary}
                  />
                  <Text style={styles.processingTitle}>
                    Processing Transaction
                  </Text>
                  <Text style={styles.processingMessage}>
                    Please wait while your transaction is being processed...
                  </Text>
                </>
              )}
            </View>
          ) : biometricAuthenticated ? (
            <View style={styles.confirmationContainer}>
              <Ionicons
                name="checkmark-circle"
                size={48}
                color={theme.colors.success}
              />
              <Text style={styles.confirmationTitle}>
                Authentication Successful
              </Text>
              <Text style={styles.confirmationMessage}>
                Tap &quot;Confirm&quot; to proceed with the transaction
              </Text>
            </View>
          ) : (
            <>
              {!isPassphrase && renderPinDots()}

              {/* Above the keypad: large text pushes what follows it out of view. */}
              {locked && (
                <View style={styles.lockoutContainer}>
                  <Text style={styles.lockoutText}>
                    {pinLockedText(secretNoun, msLeft)}
                  </Text>
                </View>
              )}

              {shouldUseBiometrics && (
                <TouchableOpacity
                  style={styles.biometricButton}
                  onPress={promptBiometric}
                  disabled={isAuthenticating}
                >
                  <Ionicons
                    name="finger-print"
                    size={26}
                    color={theme.colors.primaryDark}
                  />
                  <Text style={styles.biometricText}>Use Biometric</Text>
                </TouchableOpacity>
              )}

              {isPassphrase ? renderPassphraseInput() : keypad}
            </>
          )}
        </ScrollView>

        <View style={styles.buttonContainer}>
          {isProcessing ? (
            isLedgerFlow && ledgerStatus === 'error' ? (
              // Show retry and cancel buttons for Ledger errors
              <>
                <TouchableOpacity
                  style={[styles.button, styles.cancelButton]}
                  onPress={onCancel}
                >
                  <Text style={styles.cancelButtonText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.button, styles.confirmButton]}
                  onPress={onLedgerRetry || (() => {})}
                  disabled={!onLedgerRetry}
                >
                  <Text style={styles.confirmButtonText}>Try Again</Text>
                </TouchableOpacity>
              </>
            ) : (
              // No buttons during normal processing - user must wait
              <View style={styles.processingButtons}>
                <Text style={styles.processingButtonText}>
                  {isLedgerFlow ? 'Waiting for Ledger...' : 'Please wait...'}
                </Text>
              </View>
            )
          ) : biometricAuthenticated ? (
            <>
              <TouchableOpacity
                style={[styles.button, styles.cancelButton]}
                onPress={handleBiometricCancel}
                disabled={isAuthenticating}
              >
                <Text style={styles.cancelButtonText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, styles.confirmButton]}
                onPress={handleBiometricConfirm}
                disabled={isAuthenticating}
              >
                <Text style={styles.confirmButtonText}>Confirm</Text>
              </TouchableOpacity>
            </>
          ) : (
            <TouchableOpacity
              style={[styles.button, styles.cancelButton]}
              onPress={handleCancel}
              disabled={isAuthenticating}
            >
              <Text style={styles.cancelButtonText}>Cancel</Text>
            </TouchableOpacity>
          )}
        </View>

        {attemptsText && (
          <Text style={styles.attemptsText}>{attemptsText}</Text>
        )}
      </GlassSurface>
    </View>
  );

  if (inline) {
    if (!visible || covered) return null;
    return (
      <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
        {content}
      </View>
    );
  }

  return (
    <NativeModal
      visible={visible && !covered}
      transparent
      animationType="fade"
      onRequestClose={() => {
        // Don't allow closing during processing
        if (!isProcessing) {
          handleCancel();
        }
      }}
    >
      {content}
    </NativeModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...pinStyles(theme),
    overlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
    },
    modal: {
      borderRadius: theme.borderRadius.xxl,
      padding: theme.spacing.lg,
      width: '100%',
      maxWidth: 400,
      maxHeight: '92%',
      paddingVertical: theme.spacing.md,
      ...theme.shadows.lg,
    },
    // Sizes to its content when it fits; shrinks to the card's max height
    // (and scrolls) when it doesn't.
    scrollArea: {
      flexGrow: 0,
      flexShrink: 1,
    },
    header: {
      alignItems: 'center',
      marginBottom: theme.spacing.sm,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.xs,
      marginBottom: theme.spacing.xs,
      textAlign: 'center',
    },
    message: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    loadingContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xxl,
    },
    loadingText: {
      fontSize: 16,
      color: theme.colors.primary,
      marginTop: theme.spacing.md,
    },
    pinContainer: {
      marginTop: theme.spacing.sm,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: theme.spacing.sm,
      gap: theme.spacing.md,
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
      minHeight: 44,
      marginBottom: theme.spacing.sm,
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
    numberTextDisabled: {
      color: theme.colors.textMuted,
    },
    lockoutContainer: {
      marginBottom: theme.spacing.sm,
      paddingHorizontal: theme.spacing.sm,
    },
    lockoutText: {
      fontSize: 12,
      color: theme.colors.error,
      textAlign: 'center',
      lineHeight: 16,
    },
    confirmationContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xxl,
    },
    confirmationTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.success,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
    },
    confirmationMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    processingContainer: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xxl,
    },
    processingTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.primary,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
    },
    processingMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    processingButtons: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.md,
    },
    processingButtonText: {
      fontSize: 14,
      color: theme.colors.textMuted,
      fontStyle: 'italic',
    },
    buttonContainer: {
      paddingTop: theme.spacing.sm,
      marginTop: theme.spacing.sm,
      flexDirection: 'row',
      gap: theme.spacing.md,
    },
    button: {
      flex: 1,
      paddingVertical: theme.spacing.sm,
      minHeight: 44,
      justifyContent: 'center',
      borderRadius: theme.borderRadius.lg,
      alignItems: 'center',
    },
    cancelButton: {
      minHeight: 44,
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    cancelButtonText: {
      color: theme.colors.textSecondary,
      fontSize: 16,
      fontWeight: '600',
    },
    confirmButton: {
      backgroundColor: theme.colors.primary,
    },
    confirmButtonText: {
      color: theme.colors.buttonText,
      fontSize: 16,
      fontWeight: '600',
    },
    attemptsText: {
      fontSize: 12,
      color: theme.colors.error,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
    },
    errorTitle: {
      color: theme.colors.error,
    },
    deviceStatusContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      backgroundColor: theme.colors.surface,
      borderRadius: theme.borderRadius.md,
    },
    deviceStatusIndicator: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    deviceConnected: {
      backgroundColor: theme.colors.success,
    },
    deviceDisconnected: {
      backgroundColor: theme.colors.warning,
    },
    deviceStatusText: {
      fontSize: 12,
      color: theme.colors.textSecondary,
    },
  });
