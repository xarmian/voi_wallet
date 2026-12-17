import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { SailScene } from './SailScene';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

interface Props {
  walletLoadFailed: boolean;
  onGetStarted: () => void;
  onTryAgain: () => void;
}

export default function HomeEmptyState({
  walletLoadFailed,
  onGetStarted,
  onTryAgain,
}: Props) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.emptyStateContainer}>
      <GlassSurface level={2} style={styles.emptyStateCard}>
        <View style={styles.emptyStateIconContainer}>
          <SailScene />
        </View>
        <Text style={styles.emptyStateTitle}>
          {walletLoadFailed
            ? "We couldn't load your accounts. Nothing was changed."
            : 'Welcome to Voi Wallet'}
        </Text>
        {!walletLoadFailed && (
          <Text style={styles.emptyStateSubtitle}>
            Set up an account to access all wallet features including sending,
            receiving, and managing your assets.
          </Text>
        )}
        <Pressable
          style={[
            styles.emptyStateButton,
            { backgroundColor: theme.colors.primary },
          ]}
          onPress={walletLoadFailed ? onTryAgain : onGetStarted}
        >
          <Text style={styles.emptyStateButtonText}>
            {walletLoadFailed ? 'Try again' : 'Get Started'}
          </Text>
        </Pressable>
      </GlassSurface>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    emptyStateContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: theme.spacing.xxl,
    },
    emptyStateCard: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      alignItems: 'center',
      width: '100%',
    },
    emptyStateIconContainer: {
      width: 112,
      height: 112,
      borderRadius: theme.borderRadius.pill,
      overflow: 'hidden',
      marginBottom: theme.spacing.lg,
    },
    emptyStateTitle: {
      fontSize: theme.typography.heading2.fontSize,
      fontWeight: '700',
      color: theme.colors.text,
      textAlign: 'center',
      marginBottom: theme.spacing.sm,
    },
    emptyStateSubtitle: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      textAlign: 'center',
      lineHeight: 22,
      marginBottom: theme.spacing.xl,
      paddingHorizontal: theme.spacing.md,
    },
    emptyStateButton: {
      width: '100%',
      alignItems: 'center',
      minHeight: 44,
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.xxl,
      borderRadius: theme.borderRadius.lg,
    },
    emptyStateButtonText: {
      textAlign: 'center',
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
  });
