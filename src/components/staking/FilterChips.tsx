import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import type {
  CommissionFilter,
  GatingFilter,
  RewardTokenFilter,
  ValidatorFilters,
  ValidatorSort,
} from './validatorFilters';

const GATING: { value: GatingFilter; label: string }[] = [
  { value: 'any', label: 'Any gating' },
  { value: 'none', label: 'Not gated' },
  { value: 'asset', label: 'Asset gated' },
  { value: 'nfd', label: 'NFD gated' },
];
const REWARD: { value: RewardTokenFilter; label: string }[] = [
  { value: 'any', label: 'Any reward' },
  { value: 'yes', label: 'Reward token' },
  { value: 'no', label: 'No reward token' },
];
const COMMISSION: { value: CommissionFilter; label: string }[] = [
  { value: 'any', label: 'Any commission' },
  { value: 'le5', label: 'Commission ≤5%' },
  { value: 'le10', label: 'Commission ≤10%' },
];
export const SORTS: { value: ValidatorSort; label: string }[] = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'commission', label: 'Commission ↑' },
  { value: 'saturation', label: 'Saturation ↑' },
  { value: 'minStake', label: 'Minimum stake ↑' },
  { value: 'name', label: 'Name A–Z' },
  { value: 'totalStaked', label: 'Total staked ↓' },
  { value: 'apy', label: 'APY ↓' },
];

function cycle<T>(options: { value: T }[], current: T): T {
  const i = options.findIndex((o) => o.value === current);
  return options[(i + 1) % options.length].value;
}
function labelOf<T>(options: { value: T; label: string }[], current: T) {
  return options.find((o) => o.value === current)?.label ?? '';
}

interface FilterChipsProps {
  filters: ValidatorFilters;
  onChange: (filters: ValidatorFilters) => void;
  /** The minimum-stake limit's label, or null when none is set. */
  minStakeLabel: string | null;
  onMinStakePress: () => void;
}

/** One row of chips; each press moves a filter or the sort to its next value. */
export function FilterChips({
  filters,
  onChange,
  minStakeLabel,
  onMinStakePress,
}: FilterChipsProps) {
  const styles = useThemedStyles(createStyles);
  const chip = (
    key: string,
    label: string,
    active: boolean,
    onPress: () => void,
    hint: string
  ) => (
    <TouchableOpacity
      key={key}
      style={[styles.chip, active && styles.chipActive]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ selected: active }}
      testID={`staking-filter-${key}`}
    >
      <Text
        style={[styles.chipText, active && styles.chipTextActive]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      keyboardShouldPersistTaps="handled"
    >
      {chip(
        'sort',
        `Sort: ${labelOf(SORTS, filters.sort)}`,
        filters.sort !== 'recommended',
        () => onChange({ ...filters, sort: cycle(SORTS, filters.sort) }),
        'Changes the sort order'
      )}
      {chip(
        'open',
        'Open for staking',
        filters.openOnly,
        () => onChange({ ...filters, openOnly: !filters.openOnly }),
        'Shows only validators taking new stake'
      )}
      {chip(
        'gating',
        labelOf(GATING, filters.gating),
        filters.gating !== 'any',
        () => onChange({ ...filters, gating: cycle(GATING, filters.gating) }),
        'Changes the gating filter'
      )}
      {chip(
        'reward',
        labelOf(REWARD, filters.rewardToken),
        filters.rewardToken !== 'any',
        () =>
          onChange({
            ...filters,
            rewardToken: cycle(REWARD, filters.rewardToken),
          }),
        'Changes the reward token filter'
      )}
      {chip(
        'commission',
        labelOf(COMMISSION, filters.commission),
        filters.commission !== 'any',
        () =>
          onChange({
            ...filters,
            commission: cycle(COMMISSION, filters.commission),
          }),
        'Changes the commission filter'
      )}
      {chip(
        'minStake',
        minStakeLabel ?? 'Any minimum',
        minStakeLabel !== null,
        onMinStakePress,
        'Sets the largest minimum stake to show'
      )}
    </ScrollView>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      paddingVertical: theme.spacing.xs,
      gap: 8,
    },
    chip: {
      borderRadius: theme.borderRadius.pill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      borderTopColor: theme.glassLevels[2].highlight,
      backgroundColor: theme.glassLevels[2].fill,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    chipActive: {
      borderColor: theme.colors.primary,
      backgroundColor: theme.colors.primary,
      borderTopColor: theme.colors.buttonHighlight,
    },
    chipText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    chipTextActive: { color: theme.colors.buttonText, fontWeight: '600' },
  });
