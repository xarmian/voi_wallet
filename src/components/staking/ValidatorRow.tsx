import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GlassCard } from '@/components/common/GlassCard';
import { useEnlargedText } from '@/hooks/useEnlargedText';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import type { Constraints, Validator } from '@/services/reti/decode';
import { saturationBps, validatorBadges } from '@/services/reti/rules';
import { StakingBadge } from './StakingBadge';
import { useCardWordFit } from './useCardWordFit';
import { SaturationBar } from './SaturationBar';
import { formatBaseUnits, formatBps, formatCommission } from './format';

interface ValidatorRowProps {
  validator: Validator;
  name?: string;
  constraints: Constraints | null;
  nativeToken: string;
  nowSeconds: bigint;
  locale?: string;
  onPress: (validator: Validator) => void;
}

/** One validator in the list: name, commission, minimum, saturation, badges. */
export const ValidatorRow = memo(function ValidatorRow({
  validator,
  name,
  constraints,
  nativeToken,
  nowSeconds,
  locale,
  onPress,
}: ValidatorRowProps) {
  const styles = useThemedStyles(createStyles);
  const enlarged = useEnlargedText();
  const wordFit = useCardWordFit();
  const figureLines = enlarged ? undefined : 1;
  const title = name ?? `Validator #${validator.id}`;
  const badges = constraints
    ? validatorBadges(validator, constraints, nowSeconds)
    : null;
  const saturation = constraints ? saturationBps(validator, constraints) : null;
  const commission = formatCommission(
    validator.config.percentToValidator,
    locale
  );
  const minimum = `${formatBaseUnits(validator.config.minEntryStake, 6, 2, locale)} ${nativeToken}`;
  return (
    <GlassCard
      variant="medium"
      noBlur
      animated={false}
      padding="none"
      style={styles.card}
    >
      <Pressable
        style={({ pressed }) => [styles.pressTarget, pressed && styles.pressed]}
        onPress={() => onPress(validator)}
        accessibilityRole="button"
        accessibilityLabel={`${title}, commission ${commission}, minimum ${minimum}`}
        testID={`validator-row-${validator.id}`}
      >
        <View style={styles.header}>
          <Text style={styles.title}>{title}</Text>
          {name ? (
            <Text style={styles.id}>#{validator.id.toString()}</Text>
          ) : null}
        </View>
        <View style={[styles.figures, enlarged && styles.figuresWrapped]}>
          <Text style={styles.figure} numberOfLines={figureLines}>
            Commission <Text style={styles.value}>{commission}</Text>
          </Text>
          <Text
            style={styles.figure}
            numberOfLines={figureLines}
            maxFontSizeMultiplier={wordFit(minimum, styles.figure.fontSize)}
          >
            Min <Text style={styles.value}>{minimum}</Text>
          </Text>
        </View>
        {saturation !== null && (
          <View style={styles.saturation}>
            <SaturationBar bps={saturation} />
            <Text style={styles.saturationText}>
              {formatBps(saturation, locale)} of saturation
            </Text>
          </View>
        )}
        {badges && (
          <View style={styles.badges}>
            {badges.gated && <StakingBadge label="Gated" tone="info" />}
            {badges.rewardToken && (
              <StakingBadge label="Reward token" tone="success" />
            )}
            {badges.sunsetting && (
              <StakingBadge label="Sunsetting" tone="warning" />
            )}
            {badges.full && <StakingBadge label="Full" tone="error" />}
            {badges.capped && <StakingBadge label="Capped" tone="error" />}
          </View>
        )}
      </Pressable>
    </GlassCard>
  );
});

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    card: { marginBottom: theme.spacing.md, ...theme.shadows.sm },
    pressTarget: { padding: theme.spacing.md },
    pressed: { opacity: 0.85 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    title: { flex: 1, ...theme.typography.heading3, color: theme.colors.text },
    id: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    // Stack the two single-line figures by default. With enlarged text,
    // let them share a row when they fit and wrap when they need more room.
    figures: {
      marginTop: theme.spacing.sm,
      gap: theme.spacing.sm,
    },
    figuresWrapped: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 2 },
    figure: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    value: { color: theme.colors.text, fontWeight: '600' },
    saturation: { marginTop: theme.spacing.md, gap: theme.spacing.sm },
    saturationText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  });
