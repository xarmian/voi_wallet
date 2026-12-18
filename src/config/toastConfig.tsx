import React from 'react';
import { View, StyleSheet } from 'react-native';
import { BaseToast, ErrorToast, InfoToast } from 'react-native-toast-message';
import { Ionicons } from '@/components/common/Ionicons';
import type { Theme } from '../constants/themes';

/**
 * Build the react-native-toast-message config for the active theme.
 *
 * It is a factory of the current Theme; App.tsx memoizes it on `theme`, so
 * toasts shown after a theme change pick up the correct palette
 * (react-native-toast-message reads the config when a toast is displayed).
 */
export const createToastConfig = (theme: Theme) => {
  const { colors } = theme;
  const styles = createStyles(theme);

  return {
    success: (props: any) => (
      <BaseToast
        {...props}
        style={styles.successToast}
        contentContainerStyle={styles.contentContainer}
        text1Style={styles.text1}
        text2Style={styles.text2}
        text1NumberOfLines={2}
        text2NumberOfLines={3}
        renderLeadingIcon={() => (
          <View style={styles.iconContainer}>
            <Ionicons
              name="checkmark-circle"
              size={32}
              color={colors.success}
            />
          </View>
        )}
      />
    ),

    error: (props: any) => (
      <ErrorToast
        {...props}
        style={styles.errorToast}
        contentContainerStyle={styles.contentContainer}
        text1Style={styles.text1}
        text2Style={styles.text2}
        text1NumberOfLines={2}
        text2NumberOfLines={3}
        renderLeadingIcon={() => (
          <View style={styles.iconContainer}>
            <Ionicons name="close-circle" size={32} color={colors.error} />
          </View>
        )}
      />
    ),

    info: (props: any) => (
      <InfoToast
        {...props}
        style={styles.infoToast}
        contentContainerStyle={styles.contentContainer}
        text1Style={styles.text1}
        text2Style={styles.text2}
        text1NumberOfLines={2}
        text2NumberOfLines={3}
        renderLeadingIcon={() => (
          <View style={styles.iconContainer}>
            <Ionicons name="information-circle" size={32} color={colors.info} />
          </View>
        )}
      />
    ),
  };
};

const createStyles = (theme: Theme) => {
  const { colors } = theme;

  const glass = theme.glassLevels[3];
  const card = {
    ...theme.shadows.lg,
    // Opaque: toasts mount no blur view and sit over any screen.
    backgroundColor: colors.card,
    borderColor: glass.border,
    borderTopColor: glass.highlight,
    borderWidth: 1,
    borderLeftWidth: 4,
    height: 'auto' as const,
    minHeight: 76,
    width: '90%' as const,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.borderRadius.xl,
  };

  return StyleSheet.create({
    successToast: { ...card, borderLeftColor: colors.success },
    errorToast: { ...card, borderLeftColor: colors.error },
    infoToast: { ...card, borderLeftColor: colors.info },
    contentContainer: {
      paddingHorizontal: 16,
      paddingVertical: 4,
    },
    iconContainer: {
      justifyContent: 'center',
      alignItems: 'center',
      paddingLeft: 16,
    },
    text1: {
      ...theme.typography.heading3,
      color: colors.text,
      marginBottom: 4,
    },
    text2: {
      ...theme.typography.bodySmall,
      color: colors.textSecondary,
    },
  });
};
