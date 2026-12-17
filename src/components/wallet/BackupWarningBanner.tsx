/**
 * BackupWarningBanner — Home banner shown while the active account's recovery
 * phrase has not been confirmed on this device (TASK-45 / DR-10).
 *
 * The active account reminds while local custody is present or unresolved,
 * its own backupVerified is not literal true, and delegation is not confirmed
 * on every configured network. Pending/error probes and UNKNOWN networks never
 * suppress it. Not dismissible; tapping opens address-only verification.
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { useMotion } from '@/hooks/useMotion';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { GlassBanner, bannerTile } from '@/components/common/GlassBanner';

interface BackupWarningBannerProps {
  /** Opens the recovery-phrase verification flow. */
  onPress: () => void;
}

export default function BackupWarningBanner({
  onPress,
}: BackupWarningBannerProps) {
  const styles = useThemedStyles(createStyles);
  const { reduced: reducedMotion, move } = useMotion();

  return (
    <Animated.View
      entering={
        reducedMotion ? FadeIn.duration(move) : FadeInDown.duration(move)
      }
    >
      <GlassBanner
        style={styles.card}
        onPress={onPress}
        testID="home-backup-warning-banner"
        accessibilityRole="button"
        accessibilityLabel="Recovery phrase not confirmed. Tap to back up this account."
      >
        <View style={styles.row}>
          <View style={styles.iconContainer}>
            <Ionicons name="warning" size={20} style={styles.icon} />
          </View>
          <View style={styles.textContainer}>
            <Text style={styles.title}>Back up your recovery phrase</Text>
            <Text style={styles.message}>
              This account is not backed up. If you lose this device, the funds
              in it are gone.
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} style={styles.chevron} />
        </View>
      </GlassBanner>
    </Animated.View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    card: {
      marginBottom: theme.spacing.md,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    iconContainer: bannerTile(theme, theme.colors.warning),
    icon: {
      color: theme.colors.warning,
    },
    textContainer: {
      flex: 1,
    },
    title: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    message: {
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.textMuted,
      lineHeight: 18,
    },
    chevron: {
      color: theme.colors.textMuted,
      marginLeft: theme.spacing.sm,
    },
  });
