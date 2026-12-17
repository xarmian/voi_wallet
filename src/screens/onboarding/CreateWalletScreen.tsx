import { GlassSurface } from '@/components/common/GlassSurface';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useState } from 'react';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '@/navigation/AppNavigator';
import { WalletService } from '@/services/wallet';
import { useCreateAccountDraft } from '@/hooks/useCreateAccountDraft';
import { reportUserActivity } from '@/services/secure/userActivity';
import MnemonicDisplay from '@/components/wallet/MnemonicDisplay';
import MnemonicVerification from '@/components/wallet/MnemonicVerification';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useEnlargedText, wordFitMultiplier } from '@/hooks/useEnlargedText';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { Theme } from '@/constants/themes';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassBanner } from '@/components/common/GlassBanner';
import { GlassButton } from '@/components/common/GlassButton';

type CreateWalletScreenNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'CreateWallet'
>;

interface Props {
  navigation: CreateWalletScreenNavigationProp;
}

const RECOVERY_TITLE = 'Your Recovery Phrase';

export default function CreateWalletScreen({ navigation }: Props) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { scrollY } = useHeaderFrost();
  const enlarged = useEnlargedText();
  const { width } = useWindowDimensions();

  // Block OS screenshots / screen recordings while the new wallet's recovery
  // phrase is displayed (no-op on the web/extension target).
  useSecureScreen();

  const [step, setStep] = useState<'display' | 'verify'>('display');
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
        // For confirmation dialogs
        const confirmed = window.confirm(`${title}\n\n${message}`);
        if (confirmed) {
          const confirmButton =
            buttons.find(
              (b) => b.style !== 'cancel' && b.style !== 'destructive'
            ) || buttons[buttons.length - 1];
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

  const generate = (setPhrase: (phrase: string) => void) => {
    try {
      setPhrase(WalletService.generateWallet().mnemonic);
    } catch {
      showAlert('Error', 'Failed to generate wallet');
    }
  };
  const draft = useCreateAccountDraft(
    navigation,
    () => setStep('display'),
    generate
  );
  const { mnemonic } = draft;

  React.useEffect(() => {
    generate(draft.setMnemonic);
    // Generate once on mount; a lock transition explicitly starts a fresh draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goToSecuritySetup = () => {
    if (
      !draft.current.current ||
      draft.handedOff.current ||
      draft.committed.current
    )
      return;
    navigation.navigate('SecuritySetup', {
      mnemonicSecretId: draft.handoff(),
      source: 'create',
      backupVerified: true,
    });
    // Navigation is synchronous; the focus listener re-arms after going back.
  };

  const handleContinue = () => {
    if (!mnemonic) {
      showAlert('Error', 'Please generate a wallet first');
      return;
    }
    // The quiz IS the confirmation now — the old self-attestation dialog was a
    // two-tap path to an unrecoverable wallet (U-10).
    setStep('verify');
  };

  const handleBack = () => {
    // In the quiz step, "back" returns to the phrase rather than leaving.
    if (step === 'verify') {
      setStep('display');
      return;
    }
    // Let the beforeRemove listener own the confirmation so the header button,
    // the swipe gesture and the hardware button all share one code path.
    navigation.goBack();
  };

  return (
    <NFTBackground>
      <SafeAreaView
        style={styles.container}
        edges={['top', 'bottom']}
        onTouchStart={reportUserActivity}
      >
        <UniversalHeader
          scrollY={scrollY}
          title="Create New Wallet"
          showBackButton
          onBackPress={handleBack}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
        />

        <KeyboardAwareScrollView
          scrollEventThrottle={16}
          onScroll={(event) => scrollY.set(event.nativeEvent.contentOffset.y)}
          style={styles.scrollView}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          {step === 'verify' && mnemonic ? (
            <GlassSurface level={2} style={styles.quiz}>
              <MnemonicVerification
                mnemonic={mnemonic}
                onVerified={goToSecuritySetup}
                // TASK-226: the challenge restarts itself after too many wrong
                // answers; put the phrase back on screen so the user can actually
                // write it down rather than grinding guesses against the board.
                onFailed={() => setStep('display')}
                testIDPrefix="create-wallet-verification"
              />
            </GlassSurface>
          ) : (
            <>
              <Text
                style={[styles.title, { color: theme.colors.text }]}
                maxFontSizeMultiplier={
                  enlarged
                    ? wordFitMultiplier(
                        RECOVERY_TITLE,
                        styles.title.fontSize,
                        width - 2 * styles.content.padding
                      )
                    : undefined
                }
              >
                {RECOVERY_TITLE}
              </Text>
              <Text
                style={[styles.subtitle, { color: theme.colors.textMuted }]}
              >
                Write down these 25 words in order and store them safely. This
                is the only way to recover your wallet.
              </Text>

              {mnemonic ? (
                <>
                  <MnemonicDisplay
                    mnemonic={mnemonic}
                    layout="grid"
                    showCopyButton={false}
                  />

                  <GlassBanner style={styles.warningContainer}>
                    <View
                      style={[
                        styles.warningIconContainer,
                        { backgroundColor: `${theme.colors.warning}20` },
                      ]}
                    >
                      <Ionicons
                        name="warning"
                        size={20}
                        color={theme.colors.warning}
                      />
                    </View>
                    <Text
                      style={[styles.warningText, { color: theme.colors.text }]}
                    >
                      Never share your recovery phrase with anyone. Store it
                      safely offline.
                    </Text>
                  </GlassBanner>

                  <GlassButton
                    variant="primary"
                    label="I've Saved My Recovery Phrase"
                    icon="checkmark-circle"
                    onPress={handleContinue}
                    fullWidth
                    glow
                    size="lg"
                  />
                </>
              ) : (
                <Text
                  style={[styles.loading, { color: theme.colors.textMuted }]}
                >
                  Generating your wallet...
                </Text>
              )}
            </>
          )}
        </KeyboardAwareScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    quiz: { padding: theme.spacing.md, borderRadius: theme.borderRadius.xl },
    container: {
      flex: 1,
    },
    scrollView: {
      flex: 1,
    },
    content: {
      padding: theme.spacing.lg,
      paddingBottom: 100,
    },
    title: {
      ...theme.typography.heading1,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: theme.typography.body.fontSize,
      marginBottom: theme.spacing.xl,
      textAlign: 'center',
      lineHeight: 22,
    },
    loading: {
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
      marginTop: theme.spacing.xxl,
    },
    warningContainer: {
      borderLeftWidth: 4,
      borderLeftColor: theme.colors.warning,
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.borderRadius.xl,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.xl,
    },
    warningIconContainer: {
      width: 36,
      height: 36,
      borderRadius: theme.borderRadius.md,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: theme.spacing.md,
    },
    warningText: {
      fontSize: theme.typography.bodySmall.fontSize,
      flex: 1,
      lineHeight: 18,
      fontWeight: '500',
    },
  });
