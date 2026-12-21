import { useContentWidth } from '@/hooks/useContentWidth';
import { useMotion } from '@/hooks/useMotion';
import { CoastBackdrop } from '@/components/common/CoastBackdrop';
import WholeWordText from '@/components/common/WholeWordText';
import React, { useCallback } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import { RootStackParamList } from '@/navigation/AppNavigator';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useEnlargedText, wordFitMultiplier } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import RemovedAccountNoticeHost from '@/components/account/RemovedAccountNoticeHost';
import FoundAccountsOnboardingNotice from '@/components/account/FoundAccountsOnboardingNotice';
import { springConfigs, getStaggerDelay } from '@/utils/animations';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

// Animated option card with staggered entrance
interface OptionCardWithAnimationProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle: string;
  onPress: () => void;
  theme: Theme;
  styles: ReturnType<typeof createStyles>;
  index: number;
}

function OptionCardWithAnimation({
  icon,
  title,
  subtitle,
  onPress,
  theme,
  styles,
  index,
}: OptionCardWithAnimationProps) {
  const { reduced } = useMotion();
  const primary = index === 0;
  const ink = primary ? theme.colors.buttonText : theme.colors.text;
  const scale = useSharedValue(1);
  const opacity = useSharedValue(0);
  const translateY = useSharedValue(20);

  const handlePressIn = useCallback(() => {
    scale.set(withSpring(0.97, springConfigs.snappy));
  }, [scale]);

  const handlePressOut = useCallback(() => {
    scale.set(withSpring(1, springConfigs.snappy));
  }, [scale]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: reduced
      ? []
      : [{ scale: scale.value }, { translateY: translateY.value }],
    opacity: reduced ? 1 : opacity.value,
  }));

  // Trigger entrance animation on mount with staggered delay
  React.useEffect(() => {
    const delay = getStaggerDelay(index, 80, 400);
    setTimeout(() => {
      opacity.value = withTiming(1, {
        duration: 400,
        easing: Easing.out(Easing.ease),
      });
      translateY.value = withSpring(0, springConfigs.smooth);
    }, delay);
  }, [index, opacity, translateY]);

  return (
    <AnimatedPressable
      onPress={onPress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      style={[primary && theme.glowShadows.md, animatedStyle]}
    >
      <GlassSurface level={2} noBlur style={styles.optionCard}>
        <View style={[styles.optionButton, primary && styles.primaryOption]}>
          <View
            style={[
              styles.optionIcon,
              {
                backgroundColor: primary
                  ? `${theme.colors.buttonText}24`
                  : theme.colors.primaryLight,
              },
            ]}
          >
            <Ionicons
              name={icon}
              size={24}
              color={primary ? ink : theme.colors.primaryDark}
            />
          </View>
          <View style={styles.optionContent}>
            <Text style={[styles.optionTitle, { color: ink }]}>{title}</Text>
            <Text
              style={[
                styles.optionSubtitle,
                { color: primary ? ink : theme.colors.textSecondary },
              ]}
            >
              {subtitle}
            </Text>
          </View>
          <View style={styles.optionChevron}>
            <Ionicons
              name="chevron-forward"
              size={20}
              color={primary ? ink : theme.colors.textMuted}
            />
          </View>
        </View>
      </GlassSurface>
    </AnimatedPressable>
  );
}

type OnboardingScreenNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'Onboarding'
>;

interface Props {
  navigation: OnboardingScreenNavigationProp;
}

const WELCOME_TITLE = 'Welcome to Voi Wallet';

export default function OnboardingScreen({ navigation }: Props) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const enlarged = useEnlargedText();
  const width = useContentWidth();
  const { reduced } = useMotion();

  // Header entrance animation
  const headerOpacity = useSharedValue(0);
  const headerTranslateY = useSharedValue(-20);

  const headerAnimatedStyle = useAnimatedStyle(() => ({
    opacity: reduced ? 1 : headerOpacity.value,
    transform: reduced ? [] : [{ translateY: headerTranslateY.value }],
  }));

  React.useEffect(() => {
    headerOpacity.set(
      withTiming(1, {
        duration: 500,
        easing: Easing.out(Easing.ease),
      })
    );
    headerTranslateY.set(withSpring(0, springConfigs.smooth));
  }, [headerOpacity, headerTranslateY]);

  const accountOptions = [
    {
      id: 'create',
      title: 'Create New Account',
      subtitle: 'Generate a new account and backup its recovery phrase',
      icon: 'add-circle-outline' as const,
      onPress: () => navigation.navigate('CreateWallet'),
    },
    {
      id: 'import',
      title: 'Import Account',
      subtitle: 'Import existing account with seed phrase',
      icon: 'download-outline' as const,
      onPress: () =>
        navigation.navigate('MnemonicImport', { isOnboarding: true }),
    },
    {
      id: 'ledger',
      title: 'Connect Ledger',
      subtitle: 'Import accounts secured with your Ledger hardware wallet',
      icon: 'hardware-chip-outline' as const,
      onPress: () =>
        navigation.navigate('LedgerAccountImport', { isOnboarding: true }),
    },
    {
      id: 'importQR',
      title: 'Import via QR Code',
      subtitle: 'Scan QR codes to import multiple accounts',
      icon: 'qr-code-outline' as const,
      onPress: () =>
        navigation.navigate('QRAccountImport', { isOnboarding: true }),
    },
    {
      id: 'watch',
      title: 'Add Watch Account',
      subtitle: 'Monitor an account without private key access',
      icon: 'eye-outline' as const,
      onPress: () =>
        navigation.navigate('AddWatchAccount', { isOnboarding: true }),
    },
  ];

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          <View
            testID="welcome-scene"
            pointerEvents="none"
            accessibilityElementsHidden
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            style={[styles.scene, enlarged && styles.smallScene]}
          >
            <CoastBackdrop variant="wide" fit="slice" />
          </View>
          <Animated.View style={[styles.header, headerAnimatedStyle]}>
            <WholeWordText
              style={[styles.title, { color: theme.colors.text }]}
              maxFontSizeMultiplier={
                enlarged
                  ? wordFitMultiplier(
                      WELCOME_TITLE,
                      styles.title.fontSize,
                      width - 2 * styles.content.padding
                    )
                  : undefined
              }
            >
              {WELCOME_TITLE}
            </WholeWordText>
            <Text
              style={[styles.subtitle, { color: theme.colors.textSecondary }]}
            >
              Your secure gateway to the Voi Network. Choose how you want to get
              started.
            </Text>
          </Animated.View>

          {/* TASK-477: when the only account was removed on boot the wallet is
              empty and we land here, where Home's card never mounts. Re-import
              goes straight to import; only dismiss/re-import clear the record. */}
          <RemovedAccountNoticeHost
            onReimport={() =>
              navigation.navigate('MnemonicImport', { isOnboarding: true })
            }
          />

          <FoundAccountsOnboardingNotice />

          <View style={styles.optionsContainer}>
            {accountOptions.map((option, index) => (
              <OptionCardWithAnimation
                key={option.id}
                icon={option.icon}
                title={option.title}
                subtitle={option.subtitle}
                onPress={option.onPress}
                theme={theme}
                styles={styles}
                index={index}
              />
            ))}
          </View>

          <View style={styles.bottomLinks}>
            <Pressable
              onPress={() => navigation.navigate('Main')}
              style={styles.skipButton}
            >
              <Text
                style={[styles.skipText, { color: theme.colors.textMuted }]}
              >
                Continue without account
              </Text>
            </Pressable>
            <Pressable
              onPress={() =>
                navigation.navigate('RestoreWallet', { isOnboarding: true })
              }
              style={styles.restoreButton}
            >
              <Text
                style={[
                  styles.restoreText,
                  { color: theme.colors.primaryDark },
                ]}
              >
                or restore from backup
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    content: {
      flexGrow: 1,
      padding: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xxl,
    },
    scene: {
      alignSelf: 'center',
      width: '100%',
      maxWidth: 340,
      height: 256,
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      overflow: 'hidden',
    },
    smallScene: { maxWidth: 132, height: 100 },
    optionCard: { borderRadius: theme.borderRadius.lg },
    header: {
      alignItems: 'center',
      marginBottom: theme.spacing.lg,
    },
    title: {
      ...theme.typography.heading1,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
      lineHeight: 24,
    },
    optionsContainer: {
      gap: 10,
    },
    optionButton: {
      padding: theme.spacing.md,
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.borderRadius.lg,
    },
    primaryOption: {
      backgroundColor: theme.colors.primary,
      borderWidth: 1,
      borderColor: theme.glassLevels[1].border,
    },
    optionIcon: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.lg,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: theme.spacing.md,
      marginTop: 2,
    },
    optionContent: {
      flex: 1,
      flexShrink: 1,
    },
    optionTitle: {
      ...theme.typography.heading3,
      fontWeight: '600',
      marginBottom: 4,
    },
    optionSubtitle: {
      fontSize: theme.typography.bodySmall.fontSize,
      lineHeight: 18,
    },
    optionChevron: {
      flexShrink: 0,
      marginLeft: theme.spacing.sm,
      alignSelf: 'center',
    },
    bottomLinks: {
      alignItems: 'center',
      marginTop: theme.spacing.xl,
    },
    skipButton: {
      paddingVertical: theme.spacing.md,
    },
    skipText: {
      textAlign: 'center',
      fontSize: theme.typography.bodySmall.fontSize,
    },
    restoreButton: {
      minHeight: 44,
      justifyContent: 'center',
      paddingVertical: theme.spacing.sm,
    },
    restoreText: {
      textAlign: 'center',
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '500',
    },
  });
