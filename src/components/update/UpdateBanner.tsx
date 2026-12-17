/**
 * UpdateBanner - Banner shown on HomeScreen when an OTA update is available
 */

import React, { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  type AccessibilityActionEvent,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  FadeOutUp,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useMotion } from '@/hooks/useMotion';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import {
  GlassBanner,
  bannerTile,
  bannerControl,
} from '@/components/common/GlassBanner';

interface UpdateBannerProps {
  /** Called when user taps to download and install the update */
  onInstall: () => void;
  /** Called when user dismisses the banner */
  onDismiss: () => void;
  /** Whether the update is currently being downloaded */
  isDownloading?: boolean;
  /** Whether the update is currently being installed */
  isInstalling?: boolean;
}

export default function UpdateBanner({
  onInstall,
  onDismiss,
  isDownloading = false,
  isInstalling = false,
}: UpdateBannerProps) {
  const styles = useThemedStyles(createStyles);
  const iconScale = useSharedValue(1);
  const { reduced: reducedMotion, move, hold } = useMotion();

  const isBusy = isDownloading || isInstalling;

  // Subtle pulsing animation on the icon (only when not busy).
  // DR-13: Reduce Motion suppresses the infinite loop entirely.
  useEffect(() => {
    if (!isBusy && !reducedMotion) {
      iconScale.value = withRepeat(
        withSequence(
          withTiming(1.1, { duration: hold }),
          withTiming(1, { duration: hold })
        ),
        -1,
        true
      );
    } else {
      iconScale.value = 1;
    }
  }, [iconScale, isBusy, reducedMotion, hold]);

  const iconAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconScale.value }],
  }));

  const handlePress = () => {
    if (!isBusy) {
      onInstall();
    }
  };

  const handleDismiss = () => {
    if (!isBusy) {
      onDismiss();
    }
  };

  // The whole banner is one accessibility group (a pressable banner), which
  // makes the nested dismiss button unreachable to a screen reader. Expose it
  // as a custom action on the group instead, so "Dismiss" is available from the
  // rotor / actions menu without changing the visual layout.
  const accessibilityActions = isBusy
    ? undefined
    : [{ name: 'dismiss', label: 'Dismiss update' }];

  const handleAccessibilityAction = (event: AccessibilityActionEvent): void => {
    if (event.nativeEvent.actionName === 'dismiss') handleDismiss();
  };

  // Determine title and subtitle based on state
  const getTitle = () => {
    if (isDownloading) return 'Downloading update...';
    if (isInstalling) return 'Installing update...';
    return 'Update available';
  };

  const getSubtitle = () => {
    if (isDownloading) return 'Please wait';
    if (isInstalling) return 'Restarting app';
    return 'Tap to download and install';
  };

  return (
    <Animated.View
      entering={
        reducedMotion ? FadeIn.duration(move) : FadeInDown.duration(move)
      }
      exiting={
        reducedMotion ? FadeOut.duration(move) : FadeOutUp.duration(move)
      }
      style={styles.container}
    >
      <GlassBanner
        onPress={handlePress}
        accessibilityLabel={`${getTitle()}. ${getSubtitle()}`}
        accessibilityState={{ disabled: isBusy, busy: isBusy }}
        accessibilityActions={accessibilityActions}
        onAccessibilityAction={handleAccessibilityAction}
      >
        <View style={styles.content}>
          <Animated.View style={[styles.iconContainer, iconAnimatedStyle]}>
            {isBusy ? (
              <ActivityIndicator size="small" color={styles.icon.color} />
            ) : (
              <Ionicons name="download" size={22} color={styles.icon.color} />
            )}
          </Animated.View>
          <View style={styles.textContainer}>
            <Text style={styles.title}>{getTitle()}</Text>
            <Text style={styles.subtitle}>{getSubtitle()}</Text>
          </View>
          {!isBusy && (
            <TouchableOpacity
              onPress={handleDismiss}
              style={styles.dismissButton}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              // Unreachable inside the grouped card; the equivalent screen
              // reader path is the `dismiss` accessibility action above.
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              accessibilityRole="button"
              accessibilityLabel="Dismiss update"
            >
              <Ionicons
                name="close"
                size={20}
                color={styles.dismissIcon.color}
              />
            </TouchableOpacity>
          )}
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
    iconContainer: bannerTile(theme, theme.colors.success),
    icon: {
      color: theme.colors.success,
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
    dismissButton: bannerControl,
    dismissIcon: {
      color: theme.colors.textMuted,
    },
  });
