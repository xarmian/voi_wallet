import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  FadeOutUp,
} from 'react-native-reanimated';
import {
  GlassBanner,
  bannerTile,
  bannerControl,
} from '@/components/common/GlassBanner';
import { Theme } from '@/constants/themes';
import { useMotion } from '@/hooks/useMotion';
import { useThemedStyles } from '@/hooks/useThemedStyles';

import { formatAddress } from '@/utils/address';

interface RemovedAccountNoticeProps {
  label: string;
  address: string;
  onReimport: () => void;
  onDismiss: () => void;
}

const BODY =
  "This device could no longer read this account's key, so the account was removed from your list. Your funds on the network are not affected. Re-import the account's recovery phrase to bring it back. Without the recovery phrase, this device can't reach those funds.";

export default function RemovedAccountNotice({
  label,
  address,
  onReimport,
  onDismiss,
}: RemovedAccountNoticeProps) {
  const styles = useThemedStyles(createStyles);
  const { reduced: reducedMotion, move } = useMotion();
  const shortAddress = formatAddress(address);
  const name = label ? `${label} (${shortAddress})` : shortAddress;
  const title = `${name} was removed from your accounts`;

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
      <GlassBanner>
        <View style={styles.content}>
          <View style={styles.iconContainer}>
            <Ionicons
              name="alert-circle-outline"
              size={20}
              color={styles.icon.color}
            />
          </View>
          <View style={styles.textContainer}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.body}>{BODY}</Text>
          </View>
          <TouchableOpacity
            testID="removed-account-dismiss"
            onPress={onDismiss}
            style={styles.dismissButton}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel="Dismiss notice"
          >
            <Ionicons name="close" size={20} color={styles.dismissIcon.color} />
          </TouchableOpacity>
        </View>
        <TouchableOpacity
          onPress={onReimport}
          style={styles.reimportButton}
          accessibilityRole="button"
        >
          <Text style={styles.buttonText}>Re-import</Text>
        </TouchableOpacity>
      </GlassBanner>
    </Animated.View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { marginBottom: theme.spacing.md },
    content: { flexDirection: 'row', alignItems: 'flex-start' },
    iconContainer: bannerTile(theme, theme.colors.warning),
    icon: { color: theme.colors.warning },
    textContainer: { flex: 1 },
    title: {
      color: theme.colors.text,
      fontSize: 16,
      fontWeight: '600',
      marginBottom: 6,
    },
    body: { color: theme.colors.textSecondary, fontSize: 13, lineHeight: 19 },
    dismissButton: bannerControl,
    dismissIcon: { color: theme.colors.textMuted },
    reimportButton: {
      alignSelf: 'flex-end',
      marginTop: 12,
      ...bannerControl,
      paddingVertical: 8,
      paddingHorizontal: 14,
      borderRadius: 18,
      backgroundColor: theme.colors.primary,
    },
    buttonText: { color: theme.colors.buttonText, fontWeight: '600' },
  });
