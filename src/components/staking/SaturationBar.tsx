import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';

/**
 * Stake against the saturation level. Full width is saturated; past it the
 * bar turns to the warning color.
 */
export function SaturationBar({ bps }: { bps: bigint }) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const capped = bps > 10_000n ? 10_000n : bps < 0n ? 0n : bps;
  // A bounded display width (0 to 100), not an amount.
  const width = Number(capped) / 100;
  const color =
    bps >= 10_000n
      ? theme.colors.error
      : bps >= 8_000n
        ? theme.colors.warning
        : theme.colors.primary;
  return (
    <View
      style={styles.track}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View
        style={[styles.fill, { width: `${width}%`, backgroundColor: color }]}
      />
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    track: {
      height: 6,
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.colors.disabled,
      overflow: 'hidden',
    },
    fill: { height: 6, borderRadius: theme.borderRadius.pill },
  });
