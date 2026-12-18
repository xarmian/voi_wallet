import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GlassSurface } from '@/components/common/GlassSurface';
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
    <GlassSurface level={2} noBlur style={styles.container}>
      <View style={styles.iconTile}>
        <Ionicons
          name="cloud-offline-outline"
          size={40}
          color={styles.icon.color}
        />
      </View>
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
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    iconTile: {
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
    },
    container: {
      borderRadius: theme.borderRadius.xl,
      flexGrow: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.xl,
      paddingVertical: theme.spacing.xxl,
    },
    icon: {
      color: theme.colors.primaryDark,
    },
    title: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    text: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    button: {
      minHeight: 44,
      marginTop: theme.spacing.lg,
    },
  });
