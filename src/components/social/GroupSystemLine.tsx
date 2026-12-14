import React from 'react';
import { Text, StyleSheet } from 'react-native';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { Theme } from '@/constants/themes';

export function GroupSystemLine({
  children,
  singleLine,
}: {
  children: string;
  singleLine?: boolean;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <Text
      numberOfLines={singleLine ? 1 : undefined}
      ellipsizeMode="middle"
      style={styles.line}
    >
      {children}
    </Text>
  );
}
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    line: {
      ...theme.typography.caption,
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginVertical: theme.spacing.sm,
      marginHorizontal: theme.spacing.lg,
    },
  });
