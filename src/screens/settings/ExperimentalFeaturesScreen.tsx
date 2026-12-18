import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Experimental Features Screen
 *
 * Allows users to enable or disable experimental features that are still in development.
 * All features default to OFF and persist across app restarts.
 */

import React, { useEffect } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ThemedSwitch } from '@/components/common/ThemedSwitch';
import WholeWordText from '@/components/common/WholeWordText';
import { GlassBanner } from '@/components/common/GlassBanner';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { GlassCard } from '@/components/common/GlassCard';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useExperimentalStore } from '@/store/experimentalStore';
import { useIsSignerMode } from '@/store/remoteSignerStore';
import type { FalconSelfTestResult } from '@/services/secure/falcon/selfTest';
import {
  falconSelfTestResult,
  startFalconSelfTest,
  type FalconReadyState,
} from '@/services/secure/falcon/falconReady';
import { useFalconReadyState } from '@/hooks/useFalconReadyState';

interface SettingToggleProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
}

function SettingToggle({
  icon,
  label,
  description,
  value,
  onValueChange,
}: SettingToggleProps) {
  const { theme } = useTheme();
  const themeColors = useThemeColors();

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: theme.spacing.md,
        paddingHorizontal: theme.spacing.md,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border,
      }}
    >
      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: theme.borderRadius.sm,
          backgroundColor: theme.colors.primaryLight,
          alignItems: 'center',
          justifyContent: 'center',
          marginRight: theme.spacing.md,
        }}
      >
        <Ionicons name={icon} size={18} color={theme.colors.primaryDark} />
      </View>
      <View style={{ flex: 1 }}>
        <WholeWordText
          style={{
            ...theme.typography.body,
            fontWeight: '600',
            color: themeColors.text,
          }}
        >
          {label}
        </WholeWordText>
        {description && (
          <WholeWordText
            style={{
              ...theme.typography.bodySmall,
              color: themeColors.textSecondary,
              marginTop: 2,
            }}
          >
            {description}
          </WholeWordText>
        )}
      </View>
      <ThemedSwitch
        value={value}
        onValueChange={onValueChange}
        hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
      />
    </View>
  );
}

/** The quantum row's status line for the shared self-test's state. */
function quantumStatusText(
  state: FalconReadyState,
  result: FalconSelfTestResult | undefined
): string {
  if (state === 'unavailable') return 'Not available on this device';
  if (state === 'ready' && result?.ok) return 'Available on this device';
  return 'Checking this device…';
}

/**
 * Read-only status row, off a signer device: whether this device can hold
 * quantum-safe (Falcon) accounts, laid out like a setting but with no switch.
 * It joins the one shared self-test run, started when the app is idle, and
 * never runs the self-test on this screen's interaction path.
 */
function FalconSelfTestRow() {
  const { theme } = useTheme();
  const themeColors = useThemeColors();
  const state = useFalconReadyState();

  useEffect(() => {
    void startFalconSelfTest();
  }, []);

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: theme.spacing.md,
        paddingHorizontal: theme.spacing.md,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border,
      }}
    >
      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: theme.borderRadius.sm,
          backgroundColor: theme.colors.primaryLight,
          alignItems: 'center',
          justifyContent: 'center',
          marginRight: theme.spacing.md,
        }}
      >
        <Ionicons
          name="shield-checkmark-outline"
          size={18}
          color={theme.colors.primaryDark}
        />
      </View>
      <View style={{ flex: 1 }}>
        <Text
          style={{
            ...theme.typography.body,
            fontWeight: '600',
            color: themeColors.text,
          }}
        >
          Quantum-safe accounts
        </Text>
        <Text
          style={{
            ...theme.typography.bodySmall,
            color: themeColors.textSecondary,
            marginTop: 2,
          }}
        >
          {quantumStatusText(state, falconSelfTestResult())}
        </Text>
      </View>
    </View>
  );
}

function SectionHeader({
  title,
  icon,
}: {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
}) {
  const { theme } = useTheme();
  const themeColors = useThemeColors();

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.sm,
        backgroundColor: theme.colors.surfacePressed,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border,
      }}
    >
      <Ionicons
        name={icon}
        size={16}
        color={theme.colors.primaryDark}
        style={{ marginRight: theme.spacing.sm }}
      />
      <Text
        style={{
          fontSize: theme.typography.caption.fontSize,
          fontWeight: '600',
          color: themeColors.textSecondary,
          textTransform: 'uppercase',
          letterSpacing: 0.5,
        }}
      >
        {title}
      </Text>
    </View>
  );
}

export default function ExperimentalFeaturesScreen() {
  const tabBar = useTabBarLayout();
  const navigation = useNavigation();
  const { theme } = useTheme();
  const themeColors = useThemeColors();
  const { scrollY, onScroll } = useHeaderFrost();
  const styles = useThemedStyles(createStyles);

  const swapEnabled = useExperimentalStore((state) => state.swapEnabled);
  const messagingEnabled = useExperimentalStore(
    (state) => state.messagingEnabled
  );
  const stakingEnabled = useExperimentalStore((state) => state.stakingEnabled);
  const allowUnsupportedNetworks = useExperimentalStore(
    (state) => state.allowUnsupportedNetworks
  );
  const setSwapEnabled = useExperimentalStore((state) => state.setSwapEnabled);
  const setMessagingEnabled = useExperimentalStore(
    (state) => state.setMessagingEnabled
  );
  const setStakingEnabled = useExperimentalStore(
    (state) => state.setStakingEnabled
  );
  const setAllowUnsupportedNetworks = useExperimentalStore(
    (state) => state.setAllowUnsupportedNetworks
  );
  // Signer mode offers no post-quantum features, so there is no quantum row,
  // though the wallet may still hold a post-quantum account there.
  const isSignerMode = useIsSignerMode();

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Experimental Features"
          showBackButton
          onBackPress={() => navigation.goBack()}
        />
        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={tabBar.content(styles.content)}
          showsVerticalScrollIndicator={false}
        >
          {/* Warning Banner */}
          <GlassBanner style={styles.warningCard}>
            <View style={styles.warningContent}>
              <Ionicons
                name="warning-outline"
                size={24}
                color={theme.colors.warning}
                style={{ marginRight: theme.spacing.sm }}
              />
              <Text style={[styles.warningText, { color: themeColors.text }]}>
                These features are still in development and may not work as
                expected. Enable at your own discretion.
              </Text>
            </View>
          </GlassBanner>

          {/* Experimental Features */}
          <GlassCard variant="medium" style={styles.section} padding="none">
            <SectionHeader title="Features" icon="flask-outline" />
            <SettingToggle
              icon="swap-horizontal"
              label="DEX Swapping"
              description="Swap tokens directly within the wallet using decentralized exchanges"
              value={swapEnabled}
              onValueChange={setSwapEnabled}
            />
            <SettingToggle
              icon="chatbubbles"
              label="Encrypted Messaging"
              description="Send and receive end-to-end encrypted messages with other wallet users"
              value={messagingEnabled}
              onValueChange={setMessagingEnabled}
            />
            <SettingToggle
              icon="layers-outline"
              label="Staking"
              description="Stake ALGO on Algorand with independent Réti staking pools. Pools are run by their operators, not by Voi Wallet."
              value={stakingEnabled}
              onValueChange={setStakingEnabled}
            />
            <SettingToggle
              icon="globe-outline"
              label="Allow unsupported networks"
              description="Let WalletConnect connect and sign on networks this wallet doesn't recognize (e.g. a local devnet). For development only; leave off unless you know what you're doing."
              value={allowUnsupportedNetworks}
              onValueChange={setAllowUnsupportedNetworks}
            />
            {!isSignerMode && <FalconSelfTestRow />}
          </GlassCard>

          {/* Info Card */}
          <GlassBanner style={styles.infoCard}>
            <View style={styles.infoContent}>
              <Ionicons
                name="information-circle-outline"
                size={24}
                color={theme.colors.primaryDark}
                style={{ marginRight: theme.spacing.sm }}
              />
              <Text
                style={[styles.infoText, { color: themeColors.textSecondary }]}
              >
                Experimental features will graduate to full features once they
                are stable and thoroughly tested. Feedback is welcome!
              </Text>
            </View>
          </GlassBanner>
        </Animated.ScrollView>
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
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.xxl,
    },
    section: {
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      overflow: 'hidden',
    },
    warningCard: {
      marginBottom: theme.spacing.md,
      borderWidth: 1,
      borderColor: `${theme.colors.warning}40`,
      backgroundColor: `${theme.colors.warning}10`,
    },
    warningContent: {
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    warningText: {
      flex: 1,
      fontSize: theme.typography.bodySmall.fontSize,
      lineHeight: 20,
    },
    infoCard: {
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.xl,
    },
    infoContent: {
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    infoText: {
      flex: 1,
      fontSize: theme.typography.bodySmall.fontSize,
      lineHeight: 18,
    },
  });
