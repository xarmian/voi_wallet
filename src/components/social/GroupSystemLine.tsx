import { MemberText } from '@/components/social/MemberText';
import { GlassSurface } from '@/components/common/GlassSurface';
import React from 'react';
import { StyleSheet } from 'react-native';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { Theme } from '@/constants/themes';

export function GroupSystemLine({ children }: { children: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <GlassSurface level={1} noBlur style={styles.capsule}>
      <MemberText style={styles.line}>{children}</MemberText>
    </GlassSurface>
  );
}
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    line: {
      ...theme.typography.caption,
      color: theme.colors.textMuted,
      textAlign: 'center',
    },
    capsule: {
      alignSelf: 'center',
      borderRadius: theme.borderRadius.pill,
      paddingVertical: 4,
      paddingHorizontal: 12,
      marginVertical: theme.spacing.sm,
      marginHorizontal: theme.spacing.lg,
    },
  });
