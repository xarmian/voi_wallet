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

interface FoundAccountsNoticeProps {
  count: number;
  /** Shown when exactly one account was found and its address is known. */
  address?: string;
  /** The body text; the default offers a restore. */
  body?: string;
  /** Without it the notice has no Review button. */
  onReview?: () => void;
  onDismiss: () => void;
}

const DEFAULT_BODY =
  "Keys for accounts that aren't in your list were found on this device. You can restore them as accounts.";

export default function FoundAccountsNotice({
  count,
  address,
  body = DEFAULT_BODY,
  onReview,
  onDismiss,
}: FoundAccountsNoticeProps) {
  const styles = useThemedStyles(createStyles);
  const { reduced: reducedMotion, move } = useMotion();
  const title = `${count} account${count === 1 ? '' : 's'} found on this device`;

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
              name="wallet-outline"
              size={20}
              color={styles.icon.color}
            />
          </View>
          <View style={styles.textContainer}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.body}>{body}</Text>
            {address ? (
              <Text style={styles.address}>{formatAddress(address)}</Text>
            ) : null}
          </View>
          <TouchableOpacity
            testID="found-accounts-dismiss"
            onPress={onDismiss}
            style={styles.dismissButton}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel="Dismiss notice"
          >
            <Ionicons name="close" size={20} color={styles.dismissIcon.color} />
          </TouchableOpacity>
        </View>
        <View style={styles.actions}>
          {onReview ? (
            <TouchableOpacity
              onPress={onReview}
              style={styles.reviewButton}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>Review</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={onDismiss}
            style={onReview ? styles.laterButton : styles.laterButtonAlone}
            accessibilityRole="button"
          >
            <Text style={styles.laterText}>Not now</Text>
          </TouchableOpacity>
        </View>
      </GlassBanner>
    </Animated.View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { marginBottom: theme.spacing.md },
    content: { flexDirection: 'row', alignItems: 'flex-start' },
    iconContainer: bannerTile(theme, theme.colors.primaryDark),
    icon: { color: theme.colors.primaryDark },
    textContainer: { flex: 1 },
    title: {
      color: theme.colors.text,
      fontSize: 16,
      fontWeight: '600',
      marginBottom: 6,
    },
    body: { color: theme.colors.textSecondary, fontSize: 13, lineHeight: 19 },
    address: {
      color: theme.colors.textMuted,
      fontSize: 13,
      marginTop: 4,
    },
    dismissButton: bannerControl,
    dismissIcon: { color: theme.colors.textMuted },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      alignItems: 'center',
      marginTop: 12,
    },
    reviewButton: {
      ...bannerControl,
      paddingVertical: 8,
      paddingHorizontal: 14,
      borderRadius: 18,
      backgroundColor: theme.colors.primary,
    },
    buttonText: { color: theme.colors.buttonText, fontWeight: '600' },
    laterButton: {
      ...bannerControl,
      paddingVertical: 8,
      paddingHorizontal: 14,
      marginLeft: 8,
    },
    laterButtonAlone: {
      ...bannerControl,
      paddingVertical: 8,
      paddingHorizontal: 14,
    },
    laterText: { color: theme.colors.textSecondary, fontWeight: '600' },
  });
