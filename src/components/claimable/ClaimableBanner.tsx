/**
 * ClaimableBanner - Banner shown on HomeScreen when claimable tokens are available
 */

import React, { useEffect } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, {
  FadeIn,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useMotion } from '@/hooks/useMotion';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { GlassBanner, bannerTile } from '@/components/common/GlassBanner';

interface ClaimableBannerProps {
  /** Number of claimable tokens */
  count: number;
  /** Called when banner is pressed */
  onPress: () => void;
}

export default function ClaimableBanner({
  count,
  onPress,
}: ClaimableBannerProps) {
  const styles = useThemedStyles(createStyles);
  const iconScale = useSharedValue(1);
  const { reduced: reducedMotion, move, hold } = useMotion();

  // Subtle pulsing animation on the icon
  useEffect(() => {
    // DR-13: the loop must stop entirely under Reduce Motion, not just shorten.
    if (reducedMotion) {
      iconScale.value = 1;
      return;
    }
    iconScale.value = withRepeat(
      withSequence(
        withTiming(1.1, { duration: hold }),
        withTiming(1, { duration: hold })
      ),
      -1, // Repeat indefinitely
      true // Reverse each cycle
    );
  }, [iconScale, reducedMotion, hold]);

  const iconAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconScale.value }],
  }));

  const getMessage = () => {
    if (count === 1) {
      return 'You have 1 token to claim';
    }
    return `You have ${count} tokens to claim`;
  };

  return (
    <Animated.View
      entering={
        reducedMotion ? FadeIn.duration(move) : FadeInDown.duration(move)
      }
      style={styles.container}
    >
      <GlassBanner
        onPress={onPress}
        accessibilityLabel={getMessage()}
        accessibilityHint="Opens the claimable tokens list"
      >
        <View style={styles.content}>
          <Animated.View style={[styles.iconContainer, iconAnimatedStyle]}>
            <Ionicons name="gift" size={22} color={styles.icon.color} />
          </Animated.View>
          <View style={styles.textContainer}>
            <Text style={styles.title}>{getMessage()}</Text>
            <Text style={styles.subtitle}>Tap to view and claim</Text>
          </View>
          <Ionicons
            name="chevron-forward"
            size={20}
            color={styles.chevron.color}
          />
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
      flexDirection: 'row',
      alignItems: 'center',
    },
    iconContainer: bannerTile(theme, theme.colors.primaryDark),
    icon: {
      color: theme.colors.primaryDark,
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
    chevron: {
      color: theme.colors.textMuted,
    },
  });
