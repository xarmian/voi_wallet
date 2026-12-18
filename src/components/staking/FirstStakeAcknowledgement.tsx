/**
 * The notes shown once, before the first stake on this install. It takes the
 * place of the review's actions until the person taps I understand; Cancel
 * leaves it unanswered and signs nothing.
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { GlassButton } from '@/components/common/GlassButton';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

const POINTS = [
  "Pools are run by independent validators, not by Voi Wallet. Voi Wallet does not vet them and can't recover funds from one.",
  'Rewards come from the pool, depend on its validator, and are not guaranteed.',
  "Your ALGO stays in the pool's on-chain contract until you withdraw it. Staking and withdrawing cost network fees.",
  'Nothing here is financial, investment or tax advice.',
];

interface Props {
  onAcknowledge: () => void;
  onCancel: () => void;
  onAbout: () => void;
}

export function FirstStakeAcknowledgement({
  onAcknowledge,
  onCancel,
  onAbout,
}: Props) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.container} testID="stake-acknowledgement">
      <Text style={styles.title} accessibilityRole="header">
        Before you stake
      </Text>
      {POINTS.map((point) => (
        <View key={point} style={styles.point}>
          <Text
            style={styles.bullet}
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {'•'}
          </Text>
          <Text style={styles.text}>{point}</Text>
        </View>
      ))}
      <TouchableOpacity
        onPress={onAbout}
        accessibilityRole="button"
        accessibilityHint="Opens About staking"
        style={styles.link}
        testID="stake-ack-about"
      >
        <Text style={styles.linkText}>About staking</Text>
      </TouchableOpacity>
      <View style={styles.actions}>
        <GlassButton
          label="I understand"
          variant="primary"
          fullWidth
          onPress={onAcknowledge}
          testID="stake-ack-confirm"
        />
        <GlassButton
          label="Cancel"
          variant="secondary"
          fullWidth
          onPress={onCancel}
          testID="stake-ack-cancel"
        />
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      marginTop: theme.spacing.md,
      gap: theme.spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      paddingTop: theme.spacing.md,
    },
    title: { ...theme.typography.heading3, color: theme.colors.text },
    point: { flexDirection: 'row', gap: 8 },
    bullet: { ...theme.typography.body, color: theme.colors.primaryDark },
    text: {
      flex: 1,
      ...theme.typography.body,
      color: theme.colors.textSecondary,
    },
    link: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      alignSelf: 'flex-start',
    },
    linkText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
      textDecorationLine: 'underline',
    },
    actions: { gap: 8, marginTop: 4 },
  });
