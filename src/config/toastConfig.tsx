import React from 'react';
import { View, StyleSheet } from 'react-native';
import { BaseToast, ErrorToast, InfoToast } from 'react-native-toast-message';
import { Ionicons } from '@/components/common/Ionicons';
import type { Theme } from '../constants/themes';

/**
 * Build the react-native-toast-message config for the active theme.
 *
 * Previously this was a static object with hardcoded light-mode colors
 * (#FFFFFF backgrounds, #1F2937/#4B5563 text, #EFF6FF badge), so every toast
 * rendered as a bright white card in dark mode. It is now a factory of the
 * current Theme; App.tsx memoizes it on `theme`, so toasts shown after a theme
 * change pick up the correct palette (react-native-toast-message reads the
 * config when a toast is displayed).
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

  return StyleSheet.create({
    successToast: {
      backgroundColor: colors.card,
      borderLeftColor: colors.success,
      borderLeftWidth: 6,
      height: 'auto',
      minHeight: 80,
      width: '90%',
      paddingVertical: 16,
      borderRadius: 12,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.15,
      shadowRadius: 8,
      elevation: 6,
    },
    errorToast: {
      backgroundColor: colors.card,
      borderLeftColor: colors.error,
      borderLeftWidth: 6,
      height: 'auto',
      minHeight: 80,
      width: '90%',
      paddingVertical: 16,
      borderRadius: 12,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.15,
      shadowRadius: 8,
      elevation: 6,
    },
    infoToast: {
      backgroundColor: colors.card,
      borderLeftColor: colors.info,
      borderLeftWidth: 6,
      height: 'auto',
      minHeight: 80,
      width: '90%',
      paddingVertical: 16,
      borderRadius: 12,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.15,
      shadowRadius: 8,
      elevation: 6,
    },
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
      fontSize: 18,
      fontWeight: '700',
      color: colors.text,
      marginBottom: 4,
    },
    text2: {
      fontSize: 15,
      fontWeight: '500',
      color: colors.textSecondary,
      lineHeight: 20,
    },
  });
};
