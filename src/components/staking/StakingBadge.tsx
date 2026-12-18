import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

export type BadgeTone = 'neutral' | 'info' | 'warning' | 'error' | 'success';

/** A small labeled pill for a validator or pool property. */
export function StakingBadge({
  label,
  tone = 'neutral',
}: {
  label: string;
  tone?: BadgeTone;
}) {
  const styles = useThemedStyles(createStyles);
  const tones = {
    neutral: { box: styles.neutral, text: styles.neutralText },
    info: { box: styles.info, text: styles.infoText },
    warning: { box: styles.warning, text: styles.warningText },
    error: { box: styles.error, text: styles.errorText },
    success: { box: styles.success, text: styles.successText },
  };
  const toneStyle = tones[tone];
  return (
    <View style={[styles.badge, toneStyle.box]}>
      <Text style={[styles.text, toneStyle.text]}>{label}</Text>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    badge: {
      borderRadius: theme.borderRadius.pill,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      maxWidth: '100%',
    },
    text: { ...theme.typography.bodySmall, fontWeight: '600' },
    neutral: { backgroundColor: theme.colors.surfaceVariant },
    neutralText: { color: theme.colors.textSecondary },
    info: { backgroundColor: theme.colors.infoLight },
    infoText: { color: theme.colors.info },
    warning: { backgroundColor: theme.colors.warningLight },
    warningText: { color: theme.colors.warning },
    error: { backgroundColor: theme.colors.errorLight },
    errorText: { color: theme.colors.error },
    success: { backgroundColor: theme.colors.successLight },
    successText: { color: theme.colors.success },
  });
