import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Share,
  Alert,
} from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { Ionicons } from '@/components/common/Ionicons';
import { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import { SafeAreaView } from 'react-native-safe-area-context';
import { debugLogger, LogEntry } from '@/services/debug/logger';
import {
  getOfflineCounters,
  type OfflineCounters,
} from '@/services/network/offline';

interface DebugLogsModalProps {
  visible: boolean;
  onClose: () => void;
}

export const DebugLogsModal: React.FC<DebugLogsModalProps> = ({
  visible,
  onClose,
}) => {
  const styles = useThemedStyles(createStyles);
  // The initial snapshot is seeded by the lazy initializer (covers a first
  // mount with visible already true, which the old effect handled post-mount).
  const [logs, setLogs] = useState<LogEntry[]>(() =>
    visible ? debugLogger.getLogs() : []
  );

  // Re-seed the current log snapshot the moment the modal transitions to
  // visible by adjusting state during render off a tracked previous value — the
  // React-canonical replacement for the old snapshot-in-effect. This re-seeds
  // on every open (catching logs that arrived while closed) at the same logical
  // moment the effect did. Only the live subscription stays in the effect.
  // TASK-191 observability. Counts only — no addresses, amounts or identifiers
  // — so this stays safe to render (and to share) in a release build, where
  // `console.log` is stripped precisely because logs can carry those.
  const [counters, setCounters] = useState<OfflineCounters>(getOfflineCounters);

  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setLogs(debugLogger.getLogs());
      setCounters(getOfflineCounters());
    }
  }

  useEffect(() => {
    if (visible) {
      // Listen for new logs while open. Counters have no listener of their own,
      // so they re-read alongside — plus once on open, above.
      const removeListener = debugLogger.addListener((next) => {
        setLogs(next);
        setCounters(getOfflineCounters());
      });
      return removeListener;
    }
  }, [visible]);

  const skippedScopes = Object.entries(counters.offlineSkipsByScope)
    .filter(([, count]) => count > 0)
    .map(([scope, count]) => `${scope} ${count}`)
    .join(', ');

  const formatTimestamp = (timestamp: string) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString();
  };

  const getLogColor = (level: 'log' | 'warn' | 'error') => {
    switch (level) {
      case 'error':
        return styles.error.color;
      case 'warn':
        return styles.warning.color;
      default:
        return styles.log.color;
    }
  };

  const handleShareLogs = async () => {
    try {
      const logText = logs
        .map(
          (log) =>
            `[${formatTimestamp(log.timestamp)}] ${log.level.toUpperCase()}: ${log.message}`
        )
        .join('\n');

      await Share.share({
        message: logText,
        title: 'Ledger Debug Logs',
      });
    } catch {
      Alert.alert('Error', 'Failed to share logs');
    }
  };

  const handleClearLogs = () => {
    Alert.alert(
      'Clear Logs',
      'Are you sure you want to clear all debug logs?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: () => debugLogger.clearLogs(),
        },
      ]
    );
  };

  return (
    <AppModal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <NFTBackground>
        <SafeAreaView style={styles.container}>
          <GlassSurface level={3} style={styles.header}>
            <Text style={styles.title}>Debug Logs</Text>
            <View style={styles.headerButtons}>
              <TouchableOpacity
                style={[styles.button, styles.shareButton]}
                onPress={handleShareLogs}
              >
                <Text style={styles.shareButtonText}>Share</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, styles.clearButton]}
                onPress={handleClearLogs}
              >
                <Text style={styles.clearButtonText}>Clear</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, styles.closeButton]}
                onPress={onClose}
              >
                <Text style={styles.closeButtonText}>Close</Text>
              </TouchableOpacity>
            </View>
          </GlassSurface>

          <ScrollView
            style={styles.logsContainer}
            contentContainerStyle={styles.logsContent}
            showsVerticalScrollIndicator={true}
          >
            <GlassSurface level={2} noBlur style={styles.group}>
              {logs.length === 0 ? (
                <View style={styles.noLogs}>
                  <View style={styles.emptyTile}>
                    <Ionicons
                      name="document-text-outline"
                      size={32}
                      color={styles.log.color}
                    />
                  </View>
                  <Text style={styles.noLogsText}>
                    No debug logs yet. Try connecting to your Ledger device.
                  </Text>
                </View>
              ) : (
                logs.map((log, index) => (
                  <View key={index} style={styles.logEntry}>
                    <View style={styles.logHeader}>
                      <Text style={styles.timestamp}>
                        {formatTimestamp(log.timestamp)}
                      </Text>
                      <Text
                        style={[
                          styles.level,
                          { color: getLogColor(log.level) },
                        ]}
                      >
                        {log.level.toUpperCase()}
                      </Text>
                    </View>
                    <Text style={styles.message}>{log.message}</Text>
                    {log.data && (
                      <Text style={styles.data}>
                        {JSON.stringify(log.data, null, 2)}
                      </Text>
                    )}
                  </View>
                ))
              )}
            </GlassSurface>
          </ScrollView>

          <GlassSurface level={3} style={styles.footer}>
            <Text style={styles.footerText}>
              Showing {logs.length} log entries
            </Text>
            <Text style={styles.footerText}>
              Offline skips: {counters.offlineSkips}
              {skippedScopes ? ` (${skippedScopes})` : ''}
            </Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    </AppModal>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    log: { color: theme.colors.textSecondary },
    warning: { color: theme.colors.warning },
    error: { color: theme.colors.error },
    group: { borderRadius: theme.borderRadius.xl },
    container: {
      flex: 1,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 12,
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      minHeight: 60, // Ensure minimum height for buttons
    },
    title: {
      ...theme.typography.heading2,
      color: theme.colors.text,
    },
    headerButtons: {
      flexDirection: 'row',
      gap: 6,
      flexWrap: 'wrap',
      maxWidth: '100%',
    },
    button: {
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: theme.borderRadius.md,
      minHeight: 44,
      minWidth: 60, // Ensure buttons are tappable
      alignItems: 'center',
      justifyContent: 'center',
    },
    shareButton: {
      backgroundColor: theme.colors.primary,
      ...theme.glowShadows.sm,
    },
    shareButtonText: {
      color: theme.colors.buttonText,
      ...theme.typography.bodySmall,
      fontWeight: '600',
    },
    clearButton: {
      backgroundColor: theme.colors.errorLight,
    },
    clearButtonText: {
      color: theme.colors.error,
      ...theme.typography.bodySmall,
      fontWeight: '600',
    },
    closeButton: {
      backgroundColor: theme.colors.primaryLight,
    },
    closeButtonText: {
      color: theme.colors.primaryDark,
      ...theme.typography.bodySmall,
      fontWeight: '600',
    },
    logsContainer: {
      flex: 1,
    },
    logsContent: {
      padding: 16,
    },
    noLogs: {
      alignItems: 'center',
      padding: theme.spacing.xl,
      gap: theme.spacing.md,
    },
    emptyTile: {
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
    },
    noLogsText: {
      ...theme.typography.body,
      textAlign: 'center',
      color: theme.colors.textSecondary,
    },
    logEntry: {
      padding: theme.spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    logHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 4,
    },
    timestamp: {
      ...theme.typography.caption,
      color: theme.colors.textSecondary,
      fontFamily: 'Courier',
    },
    level: {
      ...theme.typography.caption,
      fontWeight: '600',
      fontFamily: 'Courier',
    },
    message: {
      ...theme.typography.mono,
      color: theme.colors.text,
      fontFamily: 'Courier',
    },
    data: {
      ...theme.typography.caption,
      color: theme.colors.textSecondary,
      fontFamily: 'Courier',
      marginTop: 4,
      backgroundColor: theme.colors.surfacePressed,
      padding: 8,
      borderRadius: 4,
    },
    footer: {
      padding: 16,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
    footerText: {
      textAlign: 'center',
      ...theme.typography.caption,
      color: theme.colors.textSecondary,
    },
  });
