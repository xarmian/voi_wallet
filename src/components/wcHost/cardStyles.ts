import { StyleSheet } from 'react-native';
import type { Theme } from '@/constants/themes';

/** What the full-screen cards of the host have in common. */
export const cardStyles = (theme: Theme) =>
  StyleSheet.create({
    card: { flex: 1, padding: 16 },
    body: { alignItems: 'center', gap: 12, paddingVertical: 24 },
    summary: {
      alignSelf: 'stretch',
      alignItems: 'center',
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      gap: 12,
    },
    icon: { padding: 12, borderRadius: theme.borderRadius.xl },
    title: {
      color: theme.colors.text,
      fontSize: 22,
      fontWeight: '700',
      textAlign: 'center',
    },
    message: {
      color: theme.colors.textSecondary,
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
    },
    button: {
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: 14,
      alignItems: 'center',
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    buttonText: {
      color: theme.colors.buttonText,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      textAlign: 'center',
      paddingHorizontal: 12,
    },
    secondaryButton: {
      borderRadius: theme.borderRadius.lg,
      paddingVertical: 14,
      marginTop: 8,
      alignItems: 'center',
      backgroundColor: theme.glassLevels[2].fill,
    },
    secondaryButtonText: {
      color: theme.colors.primaryDark,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
  });
