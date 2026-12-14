import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GlassButton } from '@/components/common/GlassButton';
import { Ionicons } from '@/components/common/Ionicons';
import { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';

interface NameSearchFailedProps {
  onRetry: () => void;
}

/** Shown in place of search results when an Envoi name search failed. */
export function NameSearchFailed({ onRetry }: NameSearchFailedProps) {
  const styles = useThemedStyles(createStyles);

  return (
    <View style={styles.container}>
      <Ionicons
        name="cloud-offline-outline"
        size={64}
        color={styles.icon.color}
      />
      <View
        accessible
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <Text style={styles.title}>Couldn&apos;t Search Names</Text>
        <Text style={styles.text}>Check your connection and try again.</Text>
      </View>
      <GlassButton
        variant="secondary"
        size="sm"
        label="Retry"
        onPress={onRetry}
        style={styles.button}
      />
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flexGrow: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.xl,
      paddingVertical: theme.spacing.xxl,
    },
    icon: {
      color: theme.colors.textMuted,
    },
    title: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    text: {
      fontSize: 14,
      color: theme.colors.textMuted,
      textAlign: 'center',
      lineHeight: 20,
    },
    button: {
      minHeight: 44,
      marginTop: theme.spacing.lg,
    },
  });
