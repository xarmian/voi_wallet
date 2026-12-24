/**
 * SignerModeBanner - Prominent banner shown on HomeScreen when device is in signer mode
 *
 * Displays a visual indicator that the device is in "Signing Mode" with a primary
 * call-to-action button to scan signing requests.
 */

import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { useMotion } from '@/hooks/useMotion';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { GlassBanner, bannerTile } from '@/components/common/GlassBanner';

interface SignerModeBannerProps {
  /** Called when scan button is pressed */
  onScanPress: () => void;
}

export default function SignerModeBanner({
  onScanPress,
}: SignerModeBannerProps) {
  const styles = useThemedStyles(createStyles);
  const { reduced: reducedMotion, move } = useMotion();

  return (
    <Animated.View
      entering={
        reducedMotion ? FadeIn.duration(move) : FadeInDown.duration(move)
      }
      style={styles.container}
    >
      <GlassBanner>
        <View style={styles.content}>
          {/* Mode indicator */}
          <View style={styles.modeRow}>
            <View style={styles.iconContainer}>
              <Ionicons
                name="shield-checkmark"
                size={22}
                color={styles.icon.color}
              />
            </View>
            <View style={styles.textContainer}>
              <Text style={styles.title}>Signing Mode</Text>
              <Text style={styles.subtitle}>
                Air-gapped transaction signing
              </Text>
            </View>
          </View>

          {/* Scan button */}
          <TouchableOpacity
            style={styles.scanButton}
            onPress={onScanPress}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel="Scan signing request"
            accessibilityHint="Opens the camera to scan an air-gapped signing request"
          >
            <Ionicons
              name="scan-outline"
              size={20}
              color={styles.scanButtonText.color}
            />
            <Text style={styles.scanButtonText}>Scan Signing Request</Text>
          </TouchableOpacity>
        </View>
      </GlassBanner>
    </Animated.View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      marginBottom: theme.spacing.md,
    },
    content: {
      gap: 14,
    },
    modeRow: {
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
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    subtitle: {
      fontSize: 13,
      color: theme.colors.textSecondary,
    },
    scanButton: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: theme.colors.primary,
      paddingVertical: 14,
      paddingHorizontal: 20,
      borderRadius: theme.borderRadius.lg,
    },
    scanButtonText: {
      flexShrink: 1,
      textAlign: 'center',
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
  });
