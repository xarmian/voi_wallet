import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  TextInput,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@/components/common/Ionicons';
import { WalletService } from '@/services/wallet';
import { AccountSecureStorage } from '@/services/secure';
import { storeMnemonicSecret } from '@/utils/accountQRParser';
import { nextNumberedAccountLabel } from '@/utils/accountLabel';
import type { RootStackParamList } from '@/navigation/AppNavigator';
import { useWalletStore } from '@/store/walletStore';
import { AccountType, backupVerifiedAtImport } from '@/types/wallet';
import MnemonicBackupFlow, {
  type MnemonicBackupResult,
} from '@/components/wallet/MnemonicBackupFlow';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { Theme } from '@/constants/themes';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { useExperimentalStore } from '@/store/experimentalStore';
import { useIsSignerMode } from '@/store/remoteSignerStore';
import { startFalconSelfTest } from '@/services/secure/falcon/falconReady';
import { useFalconReadyState } from '@/hooks/useFalconReadyState';
import {
  POST_QUANTUM_NEEDS_PIN_COPY,
  POST_QUANTUM_PHRASE_RESTORE_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
} from '@/services/secure/falcon/postQuantum';
import { redactError } from '@/utils/logRedaction';

/** The create error the user can act on, or the generic one. */
function falconCreateErrorCopy(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message.includes(POST_QUANTUM_NEEDS_PIN_COPY)) {
    return POST_QUANTUM_NEEDS_PIN_COPY;
  }
  if (message.includes(POST_QUANTUM_UNAVAILABLE_COPY)) {
    return POST_QUANTUM_UNAVAILABLE_COPY;
  }
  return 'Failed to create new account';
}

const BACKUP_SUBTITLE =
  'This is the recovery phrase for your new account. Write it down and store it safely.';

export default function CreateAccountScreen() {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  // Block OS screenshots / screen recordings while creating a new account (the
  // backup step displays the recovery phrase). No-op on web/extension.
  useSecureScreen();

  const [step, setStep] = useState<'generate' | 'backup'>('generate');
  const [mnemonic, setMnemonic] = useState<string>('');
  const [accountLabel, setAccountLabel] = useState('');
  const importAccount = useWalletStore((state) => state.importAccount);
  const setActiveAccount = useWalletStore((state) => state.setActiveAccount);
  const accounts = useWalletStore((state) => state.wallet?.accounts);
  const createFalconAccount = useWalletStore(
    (state) => state.createFalconAccount
  );
  const markBackupVerified = useWalletStore(
    (state) => state.markBackupVerified
  );

  // The post-quantum option: behind the experimental flag, and never on a
  // signer (airgap) device. It needs a PIN and a device that passed the
  // shared Falcon self-test, which starts when the app is idle, never in a
  // tap handler.
  const postQuantumEnabled = useExperimentalStore(
    (state) => state.postQuantumEnabled
  );
  const isSignerMode = useIsSignerMode();
  const showPostQuantum = postQuantumEnabled && !isSignerMode;
  const falconState = useFalconReadyState();
  const [pinSet, setPinSet] = useState<boolean | null>(null);
  const [creatingFalcon, setCreatingFalcon] = useState(false);
  // Set synchronously at the top of a create, before any await: two presses
  // in one frame both see the state from before either ran, so the state
  // alone can't stop a second create.
  const falconCreateInFlight = useRef(false);
  // Set once a standard phrase is generated, cleared when the user goes back
  // from its backup step, so a post-quantum create can't replace it.
  const standardPhraseShown = useRef(false);
  // Set once a post-quantum account exists: the backup step then shows its
  // phrase, and the quiz result marks this account.
  const [falconAccount, setFalconAccount] = useState<{
    id: string;
    address: string;
  } | null>(null);

  useEffect(() => {
    if (!showPostQuantum) return;
    void startFalconSelfTest();
  }, [showPostQuantum]);

  // No leaving while a post-quantum create runs: the account would be stored
  // with its phrase never shown. beforeRemove covers the back button, Android
  // Back and any other pop; native-stack can't cancel a native swipe that
  // way, so the gesture is off for the same window. The listener reads the
  // ref, set before the create's first await.
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !creatingFalcon });
  }, [navigation, creatingFalcon]);

  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (falconCreateInFlight.current) event.preventDefault();
      }),
    [navigation]
  );

  // Read on every focus, so a PIN set elsewhere enables the option on return.
  useFocusEffect(
    useCallback(() => {
      if (!showPostQuantum) return undefined;
      let live = true;
      AccountSecureStorage.hasPin().then(
        (has) => {
          if (live) setPinSet(has);
        },
        () => {
          if (live) setPinSet(false);
        }
      );
      return () => {
        live = false;
      };
    }, [showPostQuantum])
  );

  const falconOption: 'checking' | 'needs-pin' | 'unavailable' | 'ready' =
    falconState === 'unavailable'
      ? 'unavailable'
      : pinSet === false
        ? 'needs-pin'
        : pinSet === null || falconState !== 'ready'
          ? 'checking'
          : 'ready';
  const falconOptionDisabled = falconOption !== 'ready' || creatingFalcon;

  useFocusEffect(
    useCallback(() => {
      const state = navigation.getState() as
        | {
            type?: string;
            index?: number;
            routes?: { name: string; params?: unknown }[];
          }
        | undefined;

      if (
        state?.type === 'stack' &&
        state.routes?.length === 1 &&
        state.routes[0]?.name === 'CreateAccount'
      ) {
        const currentParams = state.routes[0]?.params as Readonly<
          object | undefined
        >;

        navigation.reset({
          index: 1,
          routes: [
            { name: 'SettingsMain' as never },
            { name: 'CreateAccount' as never, params: currentParams },
          ],
        });
      }

      return undefined;
    }, [navigation])
  );

  const generateWallet = () => {
    // A post-quantum create in flight owns the backup step.
    if (falconCreateInFlight.current) return;
    try {
      const wallet = WalletService.generateWallet();
      standardPhraseShown.current = true;
      setMnemonic(wallet.mnemonic);
      setStep('backup');
    } catch {
      Alert.alert('Error', 'Failed to generate wallet');
    }
  };

  const handleBackupConfirmed = async (result: MnemonicBackupResult) => {
    try {
      // Import the account with the generated mnemonic
      const normalizedLabel = accountLabel.trim();

      // TASK-522: a wallet with no PIN sets one before any key is stored.
      // SecuritySetup gets an opaque id for the phrase, never the phrase; the
      // phrase stays here, so going back from SecuritySetup loses nothing.
      // A failed read lands in the catch below: nothing routed or stored.
      // The import's own duplicate check runs first, so a phrase already in
      // the wallet fails here, as the import would, and sets no PIN.
      if (!(await AccountSecureStorage.hasPin())) {
        await WalletService.assertMnemonicNotInWalletStrict(mnemonic);
        navigation.navigate('SecuritySetup', {
          mnemonicSecretId: storeMnemonicSecret(mnemonic),
          source: 'create',
          addingAccount: true,
          accountLabel: normalizedLabel || undefined,
          backupVerified: result.verified,
        });
        return;
      }

      // TASK-45 / DR-11: add-account does NOT route through SecuritySetup, so the
      // quiz outcome is carried on the import request itself. `verified` is true
      // only when the user completed the word quiz; skipping persists the account
      // as un-backed-up and the Home banner keeps prompting.
      const newAccount = await importAccount({
        type: AccountType.STANDARD,
        label:
          normalizedLabel ||
          nextNumberedAccountLabel((accounts ?? []).map((a) => a.label)),
        mnemonic,
        backupVerified: backupVerifiedAtImport('quiz', result.verified),
      });

      // Set the new account as active
      await setActiveAccount(newAccount.id);

      Alert.alert('Success', 'New account created successfully!', [
        {
          text: 'OK',
          onPress: () => {
            // Navigate to Home tab
            navigation.reset({
              index: 0,
              routes: [
                { name: 'Main' as never, params: { screen: 'Home' } as any },
              ],
            });
          },
        },
      ]);
    } catch (error) {
      console.error('Failed to create account:', error);
      Alert.alert('Error', 'Failed to create new account');
    }
  };

  const nextLabel = () =>
    accountLabel.trim() ||
    nextNumberedAccountLabel((accounts ?? []).map((a) => a.label));

  // The account is created first (the service generates and stores its key),
  // then its phrase goes through the same backup step as a standard account.
  const createPostQuantumAccount = async () => {
    if (
      falconOptionDisabled ||
      falconCreateInFlight.current ||
      standardPhraseShown.current
    ) {
      return;
    }
    falconCreateInFlight.current = true;
    setCreatingFalcon(true);
    try {
      const created = await createFalconAccount({ label: nextLabel() });
      setFalconAccount({
        id: created.account.id,
        address: created.account.address,
      });
      setMnemonic(created.mnemonic);
      setStep('backup');
    } catch (error) {
      console.error(
        'Failed to create post-quantum account:',
        redactError(error)
      );
      Alert.alert('Error', falconCreateErrorCopy(error));
    } finally {
      falconCreateInFlight.current = false;
      setCreatingFalcon(false);
    }
  };

  const goHome = () => {
    navigation.reset({
      index: 0,
      routes: [{ name: 'Main' as never, params: { screen: 'Home' } as any }],
    });
  };

  const handleFalconBackupConfirmed = async (
    created: { id: string; address: string },
    result: MnemonicBackupResult
  ) => {
    // The account already exists; only the quiz result is recorded here.
    let verificationSaved = true;
    if (result.verified) {
      try {
        await markBackupVerified(created.id, created.address);
      } catch (error) {
        verificationSaved = false;
        console.error(
          'Failed to record the backup verification:',
          redactError(error)
        );
      }
    }
    try {
      await setActiveAccount(created.id);
    } catch (error) {
      console.error('Failed to switch account:', redactError(error));
    }
    // The phrase is cleared when the alert is dismissed, not before: the
    // screen behind the alert must not change while it is up.
    Alert.alert(
      'Success',
      verificationSaved
        ? 'New account created successfully!'
        : "New account created. Its backup couldn't be marked as verified; you can verify it later in Settings.",
      [
        {
          text: 'OK',
          onPress: () => {
            setMnemonic('');
            goHome();
          },
        },
      ]
    );
  };

  const handleBack = () => {
    if (step === 'backup' && falconAccount) {
      // Going back can't undo the account: say where the phrase is.
      Alert.alert(
        'Your account is saved',
        'Your post-quantum account was created. You can view its recovery phrase later in Settings.',
        [
          { text: 'Stay', style: 'cancel' },
          {
            text: 'Leave',
            onPress: () => {
              setMnemonic('');
              navigation.goBack();
            },
          },
        ]
      );
    } else if (step === 'backup') {
      Alert.alert(
        'Warning',
        'If you go back now, you will lose this recovery phrase. Are you sure?',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Go Back',
            style: 'destructive',
            onPress: () => {
              standardPhraseShown.current = false;
              setStep('generate');
            },
          },
        ]
      );
    } else {
      navigation.goBack();
    }
  };

  if (step === 'backup') {
    return (
      <MnemonicBackupFlow
        mnemonic={mnemonic}
        onBackupConfirmed={(result) => {
          if (falconAccount) {
            void handleFalconBackupConfirmed(falconAccount, result);
          } else {
            void handleBackupConfirmed(result);
          }
        }}
        title="Backup New Account"
        subtitle={
          falconAccount
            ? `${BACKUP_SUBTITLE}\n\n${POST_QUANTUM_PHRASE_RESTORE_COPY}`
            : BACKUP_SUBTITLE
        }
        showCopyOption={true}
        // TASK-45 / DR-2: the quiz was fully built but dead — every consumer
        // passed false. Enabled here (after the DR-12 duplicate-word fix), with
        // an explicit skip escape rather than a hard gate.
        requireVerification={true}
        allowSkipVerification={true}
        onBack={handleBack}
      />
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={24} color={themeColors.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Create New Account</Text>
        <View style={styles.placeholder} />
      </View>

      <KeyboardAwareScrollView
        style={styles.scrollContainer}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.iconContainer}>
          <Ionicons name="add-circle" size={80} color={themeColors.primary} />
        </View>

        <Text style={styles.title}>Create New Account</Text>
        <Text style={styles.subtitle}>
          Generate a new account with its own unique recovery phrase. Each
          account has independent assets and transaction history.
        </Text>

        <View style={styles.infoContainer}>
          <View style={styles.infoItem}>
            <Ionicons
              name="shield-checkmark"
              size={24}
              color={themeColors.success}
            />
            <View style={styles.infoTextContainer}>
              <Text style={styles.infoTitle}>Secure Generation</Text>
              <Text style={styles.infoText}>
                Your account will be generated using cryptographically secure
                methods
              </Text>
            </View>
          </View>

          <View style={styles.infoItem}>
            <Ionicons name="key" size={24} color={themeColors.primary} />
            <View style={styles.infoTextContainer}>
              <Text style={styles.infoTitle}>Unique Recovery Phrase</Text>
              <Text style={styles.infoText}>
                You&apos;ll receive a unique 25-word recovery phrase for this
                account
              </Text>
            </View>
          </View>

          <View style={styles.infoItem}>
            <Ionicons name="archive" size={24} color={themeColors.warning} />
            <View style={styles.infoTextContainer}>
              <Text style={styles.infoTitle}>Backup Required</Text>
              <Text style={styles.infoText}>
                You must backup your recovery phrase to secure your account
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.nameInputSection}>
          <Text style={styles.nameInputLabel}>Account Name (optional)</Text>
          <TextInput
            style={styles.nameInput}
            value={accountLabel}
            onChangeText={setAccountLabel}
            placeholder="New account name"
            placeholderTextColor={themeColors.placeholder}
            autoCapitalize="words"
            autoCorrect={false}
            returnKeyType="done"
          />
        </View>

        <TouchableOpacity
          style={[
            styles.generateButton,
            creatingFalcon && styles.optionCardDisabled,
          ]}
          onPress={generateWallet}
          disabled={creatingFalcon}
          accessibilityRole="button"
          accessibilityState={{ disabled: creatingFalcon }}
        >
          <Text style={styles.generateButtonText}>Generate New Account</Text>
        </TouchableOpacity>

        {showPostQuantum && (
          <TouchableOpacity
            style={[
              styles.infoContainer,
              styles.optionCard,
              falconOptionDisabled && styles.optionCardDisabled,
            ]}
            onPress={createPostQuantumAccount}
            disabled={falconOptionDisabled}
            accessibilityRole="button"
            accessibilityLabel="Post-quantum account"
            accessibilityState={{
              disabled: falconOptionDisabled,
              busy: falconOption === 'checking' || creatingFalcon,
            }}
            testID="post-quantum-option"
          >
            <View style={[styles.infoItem, styles.optionRow]}>
              <Ionicons
                name="shield-half"
                size={24}
                color={themeColors.primary}
              />
              <View style={styles.infoTextContainer}>
                <Text style={styles.infoTitle}>Post-quantum account</Text>
                <Text style={styles.infoText}>
                  Signs with Falcon, a post-quantum scheme. Sending from it
                  isn&apos;t available yet.
                </Text>
                {falconOption === 'needs-pin' && (
                  <Text style={styles.optionStatus}>
                    {POST_QUANTUM_NEEDS_PIN_COPY}
                  </Text>
                )}
                {falconOption === 'unavailable' && (
                  <Text style={styles.optionStatus}>
                    {POST_QUANTUM_UNAVAILABLE_COPY}
                  </Text>
                )}
              </View>
              {(falconOption === 'checking' || creatingFalcon) && (
                <ActivityIndicator
                  testID="post-quantum-checking"
                  color={themeColors.primary}
                />
              )}
            </View>
          </TouchableOpacity>
        )}

        <View style={styles.warningContainer}>
          <Ionicons
            name="information-circle"
            size={20}
            color={themeColors.primary}
          />
          <Text style={styles.warningText}>
            This will create a completely new account separate from your
            existing accounts. Make sure to backup the recovery phrase that will
            be shown next.
          </Text>
        </View>
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 15,
      backgroundColor: theme.colors.card,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    backButton: {
      padding: theme.spacing.sm,
    },
    headerTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
    },
    placeholder: {
      width: 40,
    },
    scrollContainer: {
      flex: 1,
    },
    content: {
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 40,
      paddingBottom: 60,
    },
    iconContainer: {
      alignItems: 'center',
      marginBottom: 30,
    },
    title: {
      fontSize: 28,
      fontWeight: 'bold',
      color: theme.colors.text,
      marginBottom: 10,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: 16,
      color: theme.colors.textSecondary,
      marginBottom: 40,
      textAlign: 'center',
      lineHeight: 22,
    },
    infoContainer: {
      backgroundColor: theme.colors.card,
      borderRadius: 15,
      padding: theme.spacing.lg,
      marginBottom: 30,
    },
    infoItem: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      marginBottom: theme.spacing.lg,
    },
    infoTextContainer: {
      flex: 1,
      marginLeft: 15,
    },
    infoTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 4,
    },
    infoText: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      lineHeight: 20,
    },
    nameInputSection: {
      width: '100%',
      marginBottom: theme.spacing.lg,
      gap: theme.spacing.xs,
    },
    nameInputLabel: {
      fontSize: 14,
      fontWeight: '500',
      color: theme.colors.textSecondary,
    },
    nameInput: {
      width: '100%',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.borderLight,
      backgroundColor: theme.colors.surface,
      fontSize: 16,
      color: theme.colors.text,
    },
    generateButton: {
      backgroundColor: theme.colors.primary,
      paddingVertical: 15,
      paddingHorizontal: 30,
      borderRadius: theme.borderRadius.md,
      marginBottom: theme.spacing.lg,
    },
    generateButtonText: {
      color: theme.colors.buttonText,
      fontSize: 18,
      fontWeight: '600',
      textAlign: 'center',
    },
    optionCard: {
      marginBottom: theme.spacing.lg,
    },
    optionCardDisabled: {
      opacity: 0.6,
    },
    optionRow: {
      alignItems: 'center',
      marginBottom: 0,
    },
    optionStatus: {
      fontSize: 14,
      color: theme.colors.warning,
      marginTop: theme.spacing.xs,
    },
    warningContainer: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      backgroundColor: theme.colors.surface,
      padding: 15,
      borderRadius: theme.borderRadius.md,
      borderLeftWidth: 4,
      borderLeftColor: theme.colors.primary,
    },
    warningText: {
      flex: 1,
      marginLeft: 10,
      fontSize: 14,
      color: theme.colors.primary,
      lineHeight: 20,
    },
    // no non-style color constants here; use themeColors in component where needed
  });
