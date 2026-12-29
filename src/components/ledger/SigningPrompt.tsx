import { NoticeSurface } from '@/components/common/NoticeSurface';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import React from 'react';
import { GlassButton } from '@/components/common/GlassButton';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { NativeModal } from '@/components/common/NativeModal';

import { LedgerDeviceInfo } from '@/services/ledger/transport';
import { Theme } from '@/constants/themes';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';

export interface SigningPromptProps {
  visible: boolean;
  device?: LedgerDeviceInfo | null;
  onConnectDevice?: () => void;
  onCancel?: () => void;
  onRetry?: () => void;
  isAwaitingConfirmation?: boolean;
  isError?: boolean;
  title?: string;
  message?: string;
  errorMessage?: string;
  showConnectDeviceButton?: boolean;
  showRetryButton?: boolean;
  /**
   * Draw over the parent instead of in a native Modal of its own. For a parent
   * that is itself a native Modal: iOS cannot dismiss two nested ones at once
   * and leaves the outer one on screen, over the lock cover. The parent fills
   * the screen and handles the Android back button.
   */
  inline?: boolean;
}

const SigningPrompt: React.FC<SigningPromptProps> = ({
  visible,
  device,
  onConnectDevice,
  onCancel,
  onRetry,
  isAwaitingConfirmation = false,
  isError = false,
  title = 'Confirm on Ledger',
  message = 'Follow the instructions on your Ledger device to review and approve the transaction.',
  errorMessage,
  showConnectDeviceButton = false,
  showRetryButton = false,
  inline = false,
}) => {
  const covered = useCoverPaused();
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  const connectionLabel = device
    ? device.connected
      ? 'Ledger device connected'
      : 'Ledger device detected – connecting...'
    : 'Waiting for Ledger device...';

  const content = (
    <View style={styles.overlay}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
      >
        <Text style={[styles.title, isError && styles.errorTitle]}>
          {title}
        </Text>
        <Text style={styles.message}>{message}</Text>

        {isError && errorMessage ? (
          <NoticeSurface tone="error" style={styles.errorContainer}>
            <Text style={styles.errorText}>{errorMessage}</Text>
          </NoticeSurface>
        ) : (
          <View style={styles.statusContainer}>
            <View
              style={[
                styles.statusIndicator,
                device?.connected
                  ? styles.statusConnected
                  : styles.statusDisconnected,
              ]}
            />
            <Text style={styles.statusText}>{connectionLabel}</Text>
          </View>
        )}

        {isAwaitingConfirmation && !isError ? (
          <View style={styles.waitingContainer}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={styles.waitingText}>
              Waiting for confirmation on Ledger...
            </Text>
          </View>
        ) : null}

        <View style={styles.buttonRow}>
          <GlassButton
            variant="secondary"
            label="Cancel"
            onPress={onCancel ?? (() => {})}
          />

          {showRetryButton && onRetry ? (
            <GlassButton
              variant="primary"
              label="Try Again"
              onPress={onRetry}
            />
          ) : showConnectDeviceButton && onConnectDevice ? (
            <GlassButton
              variant="primary"
              label={device?.connected ? 'Reconnect' : 'Connect Device'}
              onPress={onConnectDevice}
            />
          ) : null}
        </View>
      </ScrollView>
    </View>
  );

  if (inline) {
    if (!visible || covered) return null;
    return (
      <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
        {content}
      </View>
    );
  }

  return (
    <NativeModal
      visible={visible && !covered}
      transparent
      animationType="fade"
      onRequestClose={onCancel ?? (() => {})}
    >
      {content}
    </NativeModal>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    overlay: {
      padding: theme.spacing.md,
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'center',
      alignItems: 'center',
    },
    container: {
      flexGrow: 0,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      width: '100%',
      maxWidth: 420,
      backgroundColor: theme.colors.modalBackground,
      borderRadius: theme.borderRadius.xl,
      ...theme.shadows.lg,
    },
    content: { padding: theme.spacing.md, gap: theme.spacing.md },
    title: {
      fontSize: 20,
      fontWeight: '700',
      color: theme.colors.text,
      textAlign: 'center',
    },
    message: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: theme.typography.body.lineHeight,
    },
    statusContainer: {
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
    },
    statusIndicator: {
      width: 10,
      height: 10,
      borderRadius: 5,
    },
    statusConnected: {
      backgroundColor: theme.colors.success,
    },
    statusDisconnected: {
      backgroundColor: theme.colors.warning,
    },
    statusText: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
    },
    waitingContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
    },
    waitingText: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    buttonRow: { flexDirection: 'column', gap: theme.spacing.sm },
    errorTitle: {
      color: theme.colors.error,
    },
    errorContainer: {
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.md,
      marginVertical: theme.spacing.sm,
    },
    errorText: {
      color: theme.colors.error,
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
      lineHeight: theme.typography.body.lineHeight,
    },
  });

export default SigningPrompt;
