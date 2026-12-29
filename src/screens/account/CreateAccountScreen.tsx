import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassSurface } from '@/components/common/GlassSurface';
import WholeWordText from '@/components/common/WholeWordText';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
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

import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@/components/common/Ionicons';
import { MultiAccountWalletService, WalletService } from '@/services/wallet';
import { AccountSecureStorage } from '@/services/secure';
import { useCreateAccountDraft } from '@/hooks/useCreateAccountDraft';
import { reportUserActivity } from '@/services/secure/userActivity';
import { nextNumberedAccountLabel } from '@/utils/accountLabel';
import type { RootStackParamList } from '@/navigation/AppNavigator';
import { useWalletStore } from '@/store/walletStore';
import { AccountType, backupVerifiedAtImport } from '@/types/wallet';
import MnemonicBackupFlow, {
  type MnemonicBackupResult,
} from '@/components/wallet/MnemonicBackupFlow';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useFullWidthBar } from '@/hooks/useContentWidth';
import { useTheme } from '@/contexts/ThemeContext';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { Theme } from '@/constants/themes';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { useIsSignerMode } from '@/store/remoteSignerStore';
import { startFalconSelfTest } from '@/services/secure/falcon/falconReady';
import { useFalconReadyState } from '@/hooks/useFalconReadyState';
import {
  POST_QUANTUM_LIMITS_COPY,
  POST_QUANTUM_NEEDS_PIN_COPY,
  POST_QUANTUM_PHRASE_RESTORE_COPY,
  POST_QUANTUM_SUMMARY_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
  REGULAR_ACCOUNT_SUMMARY_COPY,
} from '@/services/secure/falcon/postQuantum';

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
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const fullWidthBar = useFullWidthBar(theme.spacing.lg);
  const themeColors = useThemeColors();
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  // Block OS screenshots / screen recordings while creating a new account (the
  // backup step displays the recovery phrase). No-op on web/extension.
  useSecureScreen();

  const [step, setStep] = useState<'generate' | 'backup'>('generate');
  const [accountLabel, setAccountLabel] = useState('');
  const [accountType, setAccountType] = useState<'regular' | 'post-quantum'>(
    'regular'
  );
  const [showPostQuantumDetails, setShowPostQuantumDetails] = useState(false);
  const importAccount = useWalletStore((state) => state.importAccount);
  const setActiveAccount = useWalletStore((state) => state.setActiveAccount);
  const accounts = useWalletStore((state) => state.wallet?.accounts);
  const importFalconAccount = useWalletStore(
    (state) => state.importFalconAccount
  );

  // The post-quantum option: on every device but a signer (airgap) device. It
  // needs a PIN and a device that passed the shared Falcon self-test, which
  // starts when the app is idle, never in a tap handler.
  const isSignerMode = useIsSignerMode();
  const showPostQuantum = !isSignerMode;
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
  const [isFalcon, setIsFalcon] = useState(false);
  const draft = useCreateAccountDraft(navigation, () => {
    standardPhraseShown.current = false;
    setIsFalcon(false);
    setStep('generate');
  });
  const { mnemonic, setMnemonic } = draft;

  useEffect(() => {
    if (!showPostQuantum) return;
    void startFalconSelfTest();
  }, [showPostQuantum]);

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
  const postQuantumSelected = showPostQuantum && accountType === 'post-quantum';
  const createDisabled = postQuantumSelected
    ? falconOptionDisabled
    : creatingFalcon;
  const createBusy =
    creatingFalcon || (postQuantumSelected && falconOption === 'checking');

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
    if (
      !result.verified ||
      !mnemonic ||
      draft.current.current !== mnemonic ||
      draft.inFlight.current ||
      draft.handedOff.current ||
      draft.committed.current
    )
      return;
    draft.beginCommit();
    const generation = draft.generation.current;
    const stillCurrent = () => draft.generation.current === generation;
    try {
      const normalizedLabel = accountLabel.trim();
      if (!isFalcon && !(await AccountSecureStorage.hasPin())) {
        if (!stillCurrent()) return;
        await WalletService.assertMnemonicNotInWalletStrict(mnemonic);
        if (!stillCurrent()) return;
        navigation.navigate('SecuritySetup', {
          mnemonicSecretId: draft.handoff(),
          source: 'create',
          addingAccount: true,
          accountLabel: normalizedLabel || undefined,
          backupVerified: true,
        });
        return;
      }
      if (!stillCurrent()) return;
      const label =
        normalizedLabel ||
        nextNumberedAccountLabel((accounts ?? []).map((a) => a.label));
      const newAccount = isFalcon
        ? (await importFalconAccount({ mnemonic, label, backupVerified: true }))
            .account
        : await importAccount({
            type: AccountType.STANDARD,
            label,
            mnemonic,
            backupVerified: backupVerifiedAtImport('quiz', true),
          });
      // A lock or unmount during the write dropped this draft. The account
      // passed its quiz and is stored; a later draft must not inherit it.
      if (!stillCurrent()) return;
      draft.markCommitted();
      // A switch failure cannot turn a committed account into a second import.
      try {
        await setActiveAccount(newAccount.id);
      } catch {
        /* Account is stored. */
      }
      Alert.alert('Success', 'New account created successfully!', [
        {
          text: 'OK',
          onPress: () => {
            draft.clear();
            goHome();
          },
        },
      ]);
    } catch {
      if (stillCurrent())
        Alert.alert('Error', 'Failed to create new account', [
          { text: 'Keep', style: 'cancel' },
          {
            text: 'Retry',
            onPress: () => {
              void handleBackupConfirmed({ verified: true });
            },
          },
        ]);
    } finally {
      // A lock already released an overtaken commit; a later one keeps its guard.
      if (stillCurrent()) draft.finishCommit();
    }
  };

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
    const generation = draft.generation.current;
    try {
      const created = await MultiAccountWalletService.prepareFalconAccount();
      if (draft.generation.current !== generation) return;
      setIsFalcon(true);
      setMnemonic(created.mnemonic);
      setStep('backup');
    } catch (error) {
      Alert.alert('Error', falconCreateErrorCopy(error));
    } finally {
      falconCreateInFlight.current = false;
      setCreatingFalcon(false);
    }
  };

  const onCreate = () =>
    accountType === 'post-quantum' && showPostQuantum
      ? createPostQuantumAccount()
      : generateWallet();

  const goHome = () => {
    navigation.reset({
      index: 0,
      routes: [{ name: 'Main' as never, params: { screen: 'Home' } as any }],
    });
  };

  const handleBack = () => navigation.goBack();

  if (step === 'backup') {
    return (
      <View style={styles.touchArea} onTouchStart={reportUserActivity}>
        <MnemonicBackupFlow
          mnemonic={mnemonic}
          onBackupConfirmed={handleBackupConfirmed}
          title="Backup New Account"
          subtitle={
            isFalcon
              ? `${BACKUP_SUBTITLE}\n\n${POST_QUANTUM_PHRASE_RESTORE_COPY}`
              : BACKUP_SUBTITLE
          }
          requireVerification={true}
          allowSkipVerification={false}
          onBack={handleBack}
          bottomInset={tabBar.inset}
        />
      </View>
    );
  }

  return (
    <CoastSafeArea
      style={styles.container}
      edges={['top']}
      onTouchStart={reportUserActivity}
    >
      <View style={[styles.header, fullWidthBar]}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons
            name="arrow-back"
            size={24}
            color={themeColors.primaryDark}
          />
        </TouchableOpacity>
        <WholeWordText style={styles.headerTitle}>
          Create New Account
        </WholeWordText>
        <View style={styles.placeholder} />
      </View>

      <KeyboardAwareScrollView
        inTabScreen={tabBar.inTabs}
        style={styles.scrollContainer}
        contentContainerStyle={styles.content}
        footer={
          <TouchableOpacity
            style={[
              styles.generateButton,
              createDisabled && styles.buttonDisabled,
            ]}
            onPress={onCreate}
            disabled={createDisabled}
            accessibilityRole="button"
            accessibilityLabel="Create Account"
            accessibilityState={{ disabled: createDisabled, busy: createBusy }}
            testID="create-account-button"
          >
            {createBusy ? (
              <ActivityIndicator
                testID="post-quantum-checking"
                color={themeColors.buttonText}
              />
            ) : (
              <Text style={styles.generateButtonText}>Create Account</Text>
            )}
          </TouchableOpacity>
        }
        footerStyle={styles.footer}
        footerTestID="create-account-footer"
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.iconContainer}>
          <Ionicons
            name="add-circle"
            size={80}
            color={themeColors.primaryDark}
          />
        </View>

        <WholeWordText style={styles.title}>Create New Account</WholeWordText>
        <Text style={styles.subtitle}>
          Generate a new account with its own unique recovery phrase. Each
          account has independent assets and transaction history.
        </Text>

        <GlassSurface level={2} style={styles.infoContainer}>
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
            <Ionicons name="key" size={24} color={themeColors.primaryDark} />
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
        </GlassSurface>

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

        {showPostQuantum && (
          <View style={styles.accountTypeSection}>
            <Text style={styles.nameInputLabel}>Account type</Text>
            <View
              style={styles.accountTypeToggle}
              accessibilityRole="radiogroup"
              accessibilityLabel="Account type"
            >
              {(['regular', 'post-quantum'] as const).map((type) => {
                const selected = accountType === type;
                const label = type === 'regular' ? 'Regular' : 'Post-quantum';
                return (
                  <TouchableOpacity
                    key={type}
                    style={[
                      styles.accountTypeSegment,
                      selected && styles.accountTypeSegmentSelected,
                    ]}
                    onPress={() => setAccountType(type)}
                    disabled={creatingFalcon}
                    accessibilityRole="radio"
                    accessibilityState={{ selected, disabled: creatingFalcon }}
                    accessibilityLabel={`${label} account`}
                    testID={`account-type-${type}`}
                  >
                    <Text
                      style={[
                        styles.accountTypeText,
                        selected && styles.accountTypeTextSelected,
                      ]}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <View>
              <Text style={styles.infoText} testID="account-type-description">
                {postQuantumSelected
                  ? POST_QUANTUM_SUMMARY_COPY
                  : REGULAR_ACCOUNT_SUMMARY_COPY}
              </Text>
              {postQuantumSelected && (
                <>
                  <TouchableOpacity
                    style={styles.detailsToggle}
                    onPress={() => setShowPostQuantumDetails((shown) => !shown)}
                    accessibilityRole="button"
                    accessibilityLabel={
                      showPostQuantumDetails ? 'Hide details' : 'More details'
                    }
                    accessibilityState={{ expanded: showPostQuantumDetails }}
                    testID="post-quantum-details-toggle"
                  >
                    <Text style={styles.detailsToggleText}>
                      {showPostQuantumDetails ? 'Hide details' : 'More details'}
                    </Text>
                    <Ionicons
                      name={
                        showPostQuantumDetails ? 'chevron-up' : 'chevron-down'
                      }
                      size={16}
                      color={themeColors.primaryDark}
                    />
                  </TouchableOpacity>
                  {showPostQuantumDetails && (
                    <View style={styles.limits} testID="post-quantum-limits">
                      {POST_QUANTUM_LIMITS_COPY.map((copy) => (
                        <Text key={copy} style={styles.infoText}>
                          {`• ${copy}`}
                        </Text>
                      ))}
                    </View>
                  )}
                </>
              )}
            </View>
            {postQuantumSelected && falconOption === 'needs-pin' && (
              <Text style={styles.optionStatus}>
                {POST_QUANTUM_NEEDS_PIN_COPY}
              </Text>
            )}
            {postQuantumSelected && falconOption === 'unavailable' && (
              <Text style={styles.optionStatus}>
                {POST_QUANTUM_UNAVAILABLE_COPY}
              </Text>
            )}
          </View>
        )}
        <View style={styles.warningContainer}>
          <Ionicons
            name="information-circle"
            size={20}
            color={themeColors.warning}
          />
          <Text style={styles.warningText}>
            This will create a completely new account separate from your
            existing accounts. Make sure to backup the recovery phrase that will
            be shown next.
          </Text>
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
    touchArea: {
      flex: 1,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 15,
      backgroundColor: theme.glassLevels[1].fill,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    backButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.pill,
    },
    headerTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
    },
    placeholder: { width: 44 },
    scrollContainer: {
      flex: 1,
    },
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
    },
    content: {
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.lg,
      paddingBottom: 60,
    },
    iconContainer: {
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading1,
      color: theme.colors.text,
      marginBottom: 10,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: 16,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.lg,
      textAlign: 'center',
      lineHeight: 22,
    },
    infoContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      marginBottom: theme.spacing.md,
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
      minHeight: 48,
      justifyContent: 'center',
      width: '100%',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.borderLight,
      backgroundColor: theme.glassLevels[2].fill,
      fontSize: 16,
      color: theme.colors.text,
    },
    generateButton: {
      ...theme.glowShadows.md,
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
    accountTypeSection: {
      marginBottom: theme.spacing.lg,
      gap: theme.spacing.sm,
    },
    accountTypeToggle: {
      flexDirection: 'row',
      backgroundColor: theme.glassLevels[2].fill,
      borderColor: theme.colors.borderLight,
      borderWidth: 1,
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.xs,
    },
    accountTypeSegment: {
      minHeight: 48,
      justifyContent: 'center',
      flex: 1,
      alignItems: 'center',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
    },
    accountTypeSegmentSelected: {
      backgroundColor: theme.colors.primary,
    },
    accountTypeText: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
    },
    accountTypeTextSelected: {
      color: theme.colors.buttonText,
    },
    detailsToggle: {
      minHeight: 48,
      justifyContent: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: theme.spacing.xs,
      paddingVertical: theme.spacing.sm,
    },
    detailsToggleText: {
      fontSize: 14,
      color: theme.colors.primaryDark,
    },
    limits: {
      gap: theme.spacing.xs,
    },
    buttonDisabled: {
      opacity: 0.6,
    },
    optionStatus: {
      fontSize: 14,
      color: theme.colors.warning,
      marginTop: theme.spacing.xs,
    },
    warningContainer: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      backgroundColor: theme.glassLevels[2].fill,
      padding: 15,
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.warning,
    },
    warningText: {
      flex: 1,
      marginLeft: 10,
      fontSize: 14,
      color: theme.colors.warning,
      lineHeight: 20,
    },
    // no non-style color constants here; use themeColors in component where needed
  });
