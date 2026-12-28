import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { LockTile } from '@/components/common/LockTile';
import WholeWordText from '@/components/common/WholeWordText';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Pressable,
  Alert,
  ActivityIndicator,
} from 'react-native';

import { useNavigation } from '@react-navigation/native';
import { AccountSecureStorage } from '@/services/secure';
import type { SecretSource } from '@/services/secure/SessionKeyVault';
import UniversalHeader from '@/components/common/UniversalHeader';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { PassphraseStrengthMeter } from '@/components/common/PassphraseStrengthMeter';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemeColors, useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useAuth } from '@/contexts/AuthContext';
import {
  AccountKeyUnreadableError,
  PinChangeOutcomeUnknownError,
  accountTypeHoldsOwnKey,
} from '@/types/wallet';
import { useWalletStore } from '@/store/walletStore';
import { formatAddress } from '@/utils/address';
import { showAlertOverLock } from '@/utils/coveredAlerts';
import { pinUnreadableText, pinUnreadableTitle } from '@/utils/pinUnreadable';

const PASSPHRASE_MIN = AccountSecureStorage.PASSPHRASE_MIN_LENGTH;

type PinStep = 'current' | 'new' | 'confirm';

/** Format-valid for a kind: PIN = exactly 6 digits, passphrase = min length. */
function isValidFor(source: SecretSource, value: string): boolean {
  return source === 'passphrase'
    ? value.length >= PASSPHRASE_MIN
    : value.length === 6 && /^\d{6}$/.test(value);
}

const noun = (s: SecretSource) => (s === 'passphrase' ? 'passphrase' : 'PIN');

/**
 * The refusal, naming the account as the wallet lists it now. Only an account
 * of the wallet whose key is on this phone gets the advice on removing it: for
 * any other it could cost the person a key that is fine.
 */
function keyUnreadableText(error: AccountKeyUnreadableError): string {
  const outcome =
    "couldn't be read, so nothing was changed. Restart the app and try again.";
  const wallet = useWalletStore.getState().wallet;
  if (!wallet) return error.message;
  const account = wallet.accounts.find(({ id }) => id === error.accountId);
  if (!account)
    return `A key on this phone that isn't in your wallet ${outcome}`;
  const name = account.label?.trim() || formatAddress(account.address);
  if (!accountTypeHoldsOwnKey(account.type)) {
    return `"${name}" couldn't be checked, so nothing was changed. Restart the app and try again.`;
  }
  return `The key for "${name}" ${outcome}\n\nIf this keeps happening, make sure you have this account's recovery phrase before you remove it. Removing it deletes its key from this phone.`;
}

export default function ChangePinScreen() {
  const covered = useCoverPaused();
  const coverGeneration = useRef(0);
  const tabBar = useTabBarLayout();
  const navigation = useNavigation();
  const { theme } = useTheme();
  const themeColors = useThemeColors();
  const styles = useThemedStyles(createStyles);
  const { scrollY } = useHeaderFrost();
  const { recheckAuthState, lock } = useAuth();
  const [currentStep, setCurrentStep] = useState<PinStep>('current');
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isInitialSetup, setIsInitialSetup] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  // The EXISTING credential kind (drives the 'current' step input) and the kind
  // the user is switching TO (drives 'new'/'confirm'). Default both to 'pin'.
  const [currentSource, setCurrentSource] = useState<SecretSource>('pin');
  const [newSource, setNewSource] = useState<SecretSource>('pin');

  useEffect(() => {
    if (covered) {
      coverGeneration.current += 1;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A lock must discard all entries and restart credential verification.
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
      setCurrentStep(isInitialSetup ? 'new' : 'current');
    }
  }, [covered, isInitialSetup]);

  // On mount: is there a credential yet, and of what kind?
  useEffect(() => {
    const load = async () => {
      try {
        const source = await AccountSecureStorage.getCredentialSource();
        if (!source) {
          setIsInitialSetup(true);
          setCurrentStep('new'); // Skip the 'current' step
        } else {
          setCurrentSource(source);
          setNewSource(source); // default: keep the same kind
        }
      } catch {
        // TASK-455: an unreadable credential is never "no credential" (that
        // would skip the current-PIN step). Leave rather than guess.
        Alert.alert(
          'Unable to Read Security Settings',
          'Your PIN settings could not be read. Please try again.',
          [{ text: 'OK', onPress: () => navigation.goBack() }]
        );
      } finally {
        setIsLoading(false);
      }
    };
    load();
  }, [navigation]);

  // Which kind the ACTIVE step's input is for.
  const stepSource: SecretSource =
    currentStep === 'current' ? currentSource : newSource;
  const isPassphraseStep = stepSource === 'passphrase';

  const getCurrentPinValue = () => {
    switch (currentStep) {
      case 'current':
        return currentPin;
      case 'new':
        return newPin;
      case 'confirm':
        return confirmPin;
      default:
        return '';
    }
  };

  const setCurrentPinValue = (value: string) => {
    switch (currentStep) {
      case 'current':
        setCurrentPin(value);
        break;
      case 'new':
        setNewPin(value);
        break;
      case 'confirm':
        setConfirmPin(value);
        break;
    }
  };

  const getStepTitle = () => {
    switch (currentStep) {
      case 'current':
        return `Enter Current ${noun(currentSource) === 'PIN' ? 'PIN' : 'Passphrase'}`;
      case 'new':
        return isInitialSetup
          ? `Create ${isPassphraseStep ? 'Passphrase' : 'PIN'}`
          : `Enter New ${isPassphraseStep ? 'Passphrase' : 'PIN'}`;
      case 'confirm':
        return `Confirm ${isPassphraseStep ? 'Passphrase' : 'PIN'}`;
      default:
        return '';
    }
  };

  const getStepMessage = () => {
    switch (currentStep) {
      case 'current':
        return `Enter your current ${noun(currentSource)} to verify your identity`;
      case 'new':
        return isPassphraseStep
          ? `Choose a passphrase (at least ${PASSPHRASE_MIN} characters). Longer is stronger.`
          : 'Choose a 6-digit PIN for your wallet';
      case 'confirm':
        return `Re-enter your ${isPassphraseStep ? 'passphrase' : 'PIN'} to confirm`;
      default:
        return '';
    }
  };

  const handleNext = async () => {
    const value = getCurrentPinValue();

    if (!isValidFor(stepSource, value)) {
      Alert.alert(
        'Error',
        isPassphraseStep
          ? `Passphrase must be at least ${PASSPHRASE_MIN} characters`
          : 'PIN must be 6 digits'
      );
      return;
    }

    if (currentStep === 'current') {
      const generation = coverGeneration.current;
      setIsSubmitting(true);
      try {
        const check = await AccountSecureStorage.checkPin(value);
        if (coverGeneration.current !== generation) return;
        if (check === 'unreadable') {
          // Before the throttle read: that read may fail too, and it would then
          // report a lockout.
          setCurrentPin('');
          Alert.alert(
            pinUnreadableTitle(noun(currentSource)),
            pinUnreadableText(noun(currentSource))
          );
        } else if (check === 'verified') {
          setCurrentStep('new');
        } else {
          setCurrentPin('');
          // checkPin enforces the PERSISTENT throttle (TASK-26); read it so the
          // lockout is real and survives reopening this screen (a local counter
          // would reset and grant free guesses — Codex P2). The service is the
          // source of truth for both the remaining-attempts copy and the lockout.
          const throttle = await AccountSecureStorage.getPinThrottleState();
          if (coverGeneration.current !== generation) return;
          if (
            throttle.lockedUntil !== null &&
            Date.now() < throttle.lockedUntil
          ) {
            Alert.alert(
              'Too Many Attempts',
              'Too many failed attempts. Please try again later.',
              [{ text: 'OK', onPress: () => navigation.goBack() }]
            );
          } else {
            Alert.alert(
              `Incorrect ${noun(currentSource)}`,
              `${throttle.attemptsRemaining} attempt${
                throttle.attemptsRemaining === 1 ? '' : 's'
              } remaining.`
            );
          }
        }
      } catch {
        if (coverGeneration.current !== generation) return;
        Alert.alert('Error', 'Failed to verify. Please try again.');
        setCurrentPin('');
      } finally {
        setIsSubmitting(false);
      }
    } else if (currentStep === 'new') {
      if (!isInitialSetup && value === currentPin) {
        Alert.alert(
          'Error',
          `New ${noun(newSource)} must be different from the current one`
        );
        setNewPin('');
        return;
      }
      setCurrentStep('confirm');
    } else if (currentStep === 'confirm') {
      if (value !== newPin) {
        Alert.alert('Error', 'Entries do not match. Please try again.');
        setConfirmPin('');
        return;
      }

      setIsSubmitting(true);
      try {
        if (isInitialSetup) {
          // First-secret setup — atomic rewrap of any pre-existing device-key
          // accounts under the new secret (DOC-137 §5.4).
          await AccountSecureStorage.setupPin(newPin, newSource);
        } else {
          // Change / convert — re-wraps every account from the OLD secret to the
          // NEW secret+kind byte-identically (DOC-137 §5.3); a PIN↔passphrase
          // switch keeps every account's key bytes (and Algorand address) intact.
          await AccountSecureStorage.changePin(currentPin, newPin, newSource);
        }

        await recheckAuthState();

        // Each outcome shows even over the lock screen: it says which secret
        // unlocks the wallet, and a first PIN locks it at once.
        showAlertOverLock(
          isInitialSetup ? 'Security Set' : 'Updated',
          isInitialSetup
            ? `Your ${noun(newSource)} has been set up.`
            : `Your wallet is now secured with a ${noun(newSource)}.`,
          [{ text: 'OK', onPress: () => navigation.goBack() }]
        );
      } catch (error) {
        if (!isInitialSetup && error instanceof PinChangeOutcomeUnknownError) {
          // TASK-574: the store could not say whether the new secret was
          // saved, so it may be the live one. Lock FIRST so the session is not
          // left open on the old secret even if the alert is dismissed; the
          // user then unlocks with whichever secret the store accepts. Then drop
          // the entered secrets and close, so no stale current secret is left
          // on a live form behind the lock.
          lock();
          setCurrentPin('');
          setNewPin('');
          setConfirmPin('');
          navigation.goBack();
          showAlertOverLock(
            "Couldn't confirm the change",
            `We couldn't confirm whether your new ${noun(newSource)} was saved, so the wallet is now locked. Unlock with your new ${noun(newSource)} first. If it isn't accepted, use your old ${noun(currentSource)}. If you use biometric unlock, turn it back on in Settings after unlocking.`
          );
        } else if (error instanceof AccountKeyUnreadableError) {
          const kind = noun(isInitialSetup ? newSource : currentSource);
          showAlertOverLock(
            `${kind === 'PIN' ? 'PIN' : 'Passphrase'} not ${isInitialSetup ? 'set' : 'changed'}`,
            keyUnreadableText(error)
          );
        } else {
          showAlertOverLock(
            'Error',
            `Failed to update: ${error instanceof Error ? error.message : 'Unknown error'}`
          );
        }
      } finally {
        setIsSubmitting(false);
      }
    }
  };

  const handleBack = () => {
    if (currentStep === 'current') {
      navigation.goBack();
    } else if (currentStep === 'new') {
      if (isInitialSetup) {
        navigation.goBack();
      } else {
        setCurrentStep('current');
        setNewPin('');
      }
    } else if (currentStep === 'confirm') {
      setCurrentStep('new');
      setConfirmPin('');
    }
  };

  const getProgress = () => {
    if (isInitialSetup) {
      return currentStep === 'new'
        ? '1 of 2'
        : currentStep === 'confirm'
          ? '2 of 2'
          : '';
    }
    switch (currentStep) {
      case 'current':
        return '1 of 3';
      case 'new':
        return '2 of 3';
      case 'confirm':
        return '3 of 3';
      default:
        return '';
    }
  };

  const value = getCurrentPinValue();
  const canProceed = isValidFor(stepSource, value) && !isSubmitting;

  if (isLoading) {
    return (
      <CoastSafeArea
        style={[styles.container, tabBar.aboveBar]}
        edges={['top']}
      >
        <UniversalHeader
          title="Security"
          showBackButton
          onBackPress={() => navigation.goBack()}
        />
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
        </View>
      </CoastSafeArea>
    );
  }

  return (
    <CoastSafeArea style={styles.container} edges={['top']}>
      <UniversalHeader
        scrollY={scrollY}
        title={isInitialSetup ? 'Set Up Security' : 'Change PIN / Passphrase'}
        showBackButton
        onBackPress={handleBack}
      />

      <KeyboardAwareScrollView
        inTabScreen={tabBar.inTabs}
        scrollEventThrottle={16}
        onScroll={(event) => scrollY.set(event.nativeEvent.contentOffset.y)}
        style={styles.scrollView}
        contentContainerStyle={styles.content}
        footer={
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={
              currentStep === 'confirm'
                ? isInitialSetup
                  ? 'Set'
                  : 'Update'
                : 'Next'
            }
            accessibilityState={{ busy: isSubmitting }}
            style={[styles.nextButton, { opacity: canProceed ? 1 : 0.5 }]}
            onPress={handleNext}
            disabled={!canProceed}
          >
            {isSubmitting ? (
              <ActivityIndicator size="small" color={theme.colors.buttonText} />
            ) : (
              <Text style={styles.nextButtonText}>
                {currentStep === 'confirm'
                  ? isInitialSetup
                    ? 'Set'
                    : 'Update'
                  : 'Next'}
              </Text>
            )}
          </TouchableOpacity>
        }
        footerStyle={styles.footer}
        footerTestID="change-pin-footer"
      >
        <View style={styles.progressContainer}>
          <Text style={styles.progressText}>Step {getProgress()}</Text>
        </View>

        <View style={styles.headerContainer}>
          <LockTile />
          <WholeWordText style={styles.title}>{getStepTitle()}</WholeWordText>
          <WholeWordText style={styles.message}>
            {getStepMessage()}
          </WholeWordText>
        </View>

        {/* Choose the NEW credential kind at the 'new' step. Switching clears the
            in-progress entries so a half-typed PIN can't leak into a passphrase. */}
        {currentStep === 'new' && (
          <View style={styles.modeToggle}>
            {(['pin', 'passphrase'] as const).map((m) => {
              const active = newSource === m;
              return (
                <Pressable
                  key={m}
                  onPress={() => {
                    if (newSource === m) return;
                    setNewSource(m);
                    setNewPin('');
                    setConfirmPin('');
                  }}
                  style={[
                    styles.modeOption,
                    active && { backgroundColor: theme.colors.primary },
                  ]}
                >
                  <Text
                    style={[
                      styles.modeOptionText,
                      {
                        color: active
                          ? theme.colors.buttonText
                          : theme.colors.text,
                      },
                    ]}
                  >
                    {m === 'pin' ? '6-digit PIN' : 'Passphrase'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        <View style={styles.inputContainer}>
          <TextInput
            style={isPassphraseStep ? styles.passphraseInput : styles.pinInput}
            value={value}
            onChangeText={setCurrentPinValue}
            keyboardType={isPassphraseStep ? 'default' : 'numeric'}
            maxLength={isPassphraseStep ? undefined : 6}
            secureTextEntry
            autoCapitalize={isPassphraseStep ? 'none' : 'sentences'}
            autoCorrect={false}
            placeholder={isPassphraseStep ? 'Enter passphrase' : '••••••'}
            placeholderTextColor={themeColors.placeholder}
            editable={!isSubmitting}
            onSubmitEditing={() => {
              if (canProceed) handleNext();
            }}
            returnKeyType={currentStep === 'confirm' ? 'go' : 'next'}
            autoFocus
          />
          {isPassphraseStep && currentStep === 'new' && (
            <PassphraseStrengthMeter
              secret={value}
              minLength={PASSPHRASE_MIN}
            />
          )}
        </View>
      </KeyboardAwareScrollView>
    </CoastSafeArea>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    scrollView: {
      flex: 1,
    },
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
    },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.lg,
      alignItems: 'center',
    },
    progressContainer: {
      alignSelf: 'stretch',
      alignItems: 'center',
      marginBottom: theme.spacing.xl,
    },
    progressText: {
      fontSize: 14,
      color: theme.colors.textMuted,
      fontWeight: '500',
    },
    headerContainer: {
      alignItems: 'center',
      marginBottom: theme.spacing.lg,
    },
    title: {
      ...theme.typography.heading1,
      marginTop: theme.spacing.md,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    message: {
      fontSize: 16,
      color: theme.colors.textMuted,
      textAlign: 'center',
      lineHeight: 22,
    },
    modeToggle: {
      flexDirection: 'row',
      gap: theme.spacing.xs,
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[1].border,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.xs,
      width: '100%',
      maxWidth: 300,
      marginBottom: theme.spacing.lg,
    },
    modeOption: {
      minHeight: 44,
      justifyContent: 'center',
      flex: 1,
      paddingVertical: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
      alignItems: 'center',
    },
    modeOptionText: {
      textAlign: 'center',
      fontSize: 15,
      fontWeight: '600',
    },
    inputContainer: {
      width: '100%',
      maxWidth: 300,
      marginBottom: theme.spacing.xl,
    },
    pinInput: {
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      fontSize: 28,
      textAlign: 'center',
      // No letterSpacing: iOS reuses the native field and would carry the
      // spacing over to fields opened later.
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      fontWeight: '600',
      color: theme.colors.text,
    },
    passphraseInput: {
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      fontSize: 18,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      fontWeight: '500',
      color: theme.colors.text,
    },
    nextButton: {
      alignSelf: 'stretch',
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.xxl,
      borderRadius: theme.borderRadius.lg,
      minWidth: 120,
      alignItems: 'center',
      marginBottom: theme.spacing.lg,
    },
    nextButtonText: {
      color: theme.colors.buttonText,
      fontSize: 18,
      fontWeight: '600',
    },
    attemptsText: {
      fontSize: 14,
      color: theme.colors.error,
      textAlign: 'center',
      marginBottom: theme.spacing.lg,
    },
  });
