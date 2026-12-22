import { columnStyle } from '@/constants/layout';
import { ChromeGlass } from '@/components/common/ChromeGlass';
import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';

interface WaitingForConfirmationModalProps {
  visible: boolean;
  title?: string;
  message?: string;
  subMessage?: string;
}

/**
 * Displays a blocking modal while we wait for network confirmation.
 * Keeps users on the current screen but communicates that we are still submitting.
 */
export default function WaitingForConfirmationModal({
  visible,
  title = 'Waiting for confirmation',
  message = 'Your transaction has been submitted to the network.',
  subMessage = 'This may take a few seconds.',
}: WaitingForConfirmationModalProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const colors = createColors(theme);

  return (
    <AppModal
      visible={visible}
      animationType="fade"
      transparent
      statusBarTranslucent
    >
      <View style={styles.overlay}>
        <ChromeGlass level={3} solidWithoutBlur style={styles.container}>
          <View style={styles.iconTile}>
            <Ionicons name="time-outline" size={48} color={colors.iconColor} />
          </View>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.message}>{message}</Text>
          <Text style={styles.subMessage}>{subMessage}</Text>
          <ActivityIndicator
            size="large"
            color={colors.spinnerColor}
            style={styles.spinner}
          />
        </ChromeGlass>
      </View>
    </AppModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.spacing.lg,
    },
    container: {
      ...columnStyle,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.xl,
      overflow: 'hidden',
      alignItems: 'center',
    },
    iconTile: {
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
      marginBottom: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      textAlign: 'center',
      marginBottom: theme.spacing.sm,
    },
    message: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    subMessage: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.xs,
    },
    spinner: {
      marginTop: theme.spacing.lg,
    },
  });

// Raw color strings kept out of StyleSheet.create (RN NamedStyles rejects
// string values); referenced directly as color props.
const createColors = (theme: Theme) => ({
  iconColor: theme.colors.primaryDark,
  spinnerColor: theme.colors.primary,
});
