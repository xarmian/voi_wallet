import { getBlockExplorerUrl } from '@/utils/blockExplorer';
import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  TouchableOpacity,
  Pressable,
  Linking,
  Alert,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@/components/common/Ionicons';
import { useEnlargedText } from '@/hooks/useEnlargedText';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { Message } from '@/services/messaging/types';

interface MessageBubbleProps {
  message: Message;
  isOwn: boolean;
  senderName?: string;
  onRetry?: (message: Message) => void;
  /** False while nothing can be sent. */
  canRetry?: boolean;
}

export default function MessageBubble({
  message,
  isOwn,
  onRetry,
  canRetry = true,
  senderName,
}: MessageBubbleProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const networkConfig = useCurrentNetworkConfig();
  const [showDetails, setShowDetails] = useState(false);

  const enlarged = useEnlargedText();
  const group = senderName !== undefined;
  const isFailed = message.status === 'failed';
  const isPending = message.status === 'pending';
  const isConfirmed = message.status === 'confirmed';
  const errorColor = theme.colors.error;

  const formatTime = (timestamp: number): string => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const renderStatusIcon = () => {
    if (!isOwn) return null;

    switch (message.status) {
      case 'pending':
        return (
          <ActivityIndicator
            size={10}
            color={theme.colors.buttonText + 'B3'}
            style={styles.statusIcon}
          />
        );
      case 'confirmed':
        return (
          <Ionicons
            name="checkmark"
            size={12}
            color={theme.colors.buttonText + 'B3'}
            style={styles.statusIcon}
          />
        );
      case 'failed':
        return (
          <Ionicons
            name="alert-circle"
            size={12}
            color={theme.colors.onError}
            style={styles.statusIcon}
          />
        );
      default:
        return null;
    }
  };

  const handleRetry = () => {
    if (onRetry) {
      onRetry(message);
    }
  };

  const handleBubblePress = useCallback(() => {
    // Don't show details for pending or failed messages
    if (isPending || isFailed) return;
    setShowDetails((prev) => !prev);
  }, [isPending, isFailed]);

  const explorerUrl = networkConfig
    ? getBlockExplorerUrl(networkConfig.id)
    : undefined;
  const handleOpenExplorer = useCallback(() => {
    if (!explorerUrl || !message.id) {
      Alert.alert('Unavailable', 'Cannot open explorer for this message.');
      return;
    }

    // Transaction ID - skip if it's a pending/temp ID
    if (message.id.startsWith('pending-')) {
      Alert.alert(
        'Unavailable',
        'This message is not yet confirmed on the blockchain.'
      );
      return;
    }

    const url = `${explorerUrl.replace(/\/$/, '')}/explorer/transaction/${message.id}`;
    Linking.openURL(url).catch((error) => {
      console.error('Failed to open explorer:', error);
      Alert.alert('Error', 'Unable to open explorer link.');
    });
  }, [explorerUrl, message.id]);

  const handleCopyTxId = useCallback(async () => {
    if (!message.id || message.id.startsWith('pending-')) {
      Alert.alert('Unavailable', 'No transaction ID available.');
      return;
    }

    try {
      await Clipboard.setStringAsync(message.id);
      Alert.alert('Copied', 'Transaction ID copied to clipboard');
    } catch (error) {
      console.error('Failed to copy:', error);
    }
  }, [message.id]);

  const handleCopyMessage = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(message.content);
      Alert.alert('Copied', 'Message copied to clipboard');
    } catch (error) {
      console.error('Failed to copy:', error);
    }
  }, [message.content]);

  const formatFullDate = (timestamp: number): string => {
    return new Date(timestamp).toLocaleString();
  };

  const formatFee = (fee: number): string =>
    `${(fee / 1_000_000).toFixed(6)} VOI`;

  return (
    <View
      style={[
        styles.container,
        isOwn ? styles.containerOwn : styles.containerOther,
      ]}
    >
      {/* Failed message indicator with retry button */}
      {isFailed && isOwn && canRetry && (
        <TouchableOpacity
          style={[styles.retryButton, group && styles.target]}
          onPress={handleRetry}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Retry sending message"
        >
          <Ionicons name="refresh" size={18} color={errorColor} />
        </TouchableOpacity>
      )}

      <View style={[styles.bubbleWrapper, group && !isOwn && styles.received]}>
        {group && !isOwn && (
          <Text
            style={styles.sender}
            numberOfLines={enlarged ? undefined : 1}
            ellipsizeMode="head"
          >
            {senderName}
          </Text>
        )}
        <Pressable
          accessibilityRole={
            group
              ? isConfirmed || (isFailed && canRetry)
                ? 'button'
                : 'text'
              : undefined
          }
          accessibilityLabel={
            group
              ? `${senderName}: ${message.content}, ${message.unsettled ? 'unsettled' : message.status}, ${formatTime(message.timestamp)}`
              : undefined
          }
          onPress={
            group && isFailed && canRetry ? handleRetry : handleBubblePress
          }
          style={[
            styles.bubble,
            group && styles.targetBubble,
            isOwn
              ? [
                  styles.bubbleOwn,
                  {
                    backgroundColor: isFailed
                      ? errorColor
                      : theme.colors.primary,
                  },
                ]
              : [
                  styles.bubbleOther,
                  { backgroundColor: theme.colors.surface + 'E0' },
                ],
          ]}
        >
          <Text
            style={[
              styles.messageText,
              isOwn ? styles.messageTextOwn : styles.messageTextOther,
              isOwn && isFailed && styles.messageTextFailed,
            ]}
          >
            {message.content}
          </Text>
          <View style={styles.footer}>
            <Text
              style={[
                styles.timestamp,
                isOwn ? styles.timestampOwn : styles.timestampOther,
                isOwn && isFailed && styles.timestampFailed,
              ]}
            >
              {formatTime(message.timestamp)}
            </Text>
            {renderStatusIcon()}
          </View>
          {isFailed && isOwn && (
            <Text style={styles.failedText}>
              Failed to send.{canRetry && ' Tap to retry.'}
            </Text>
          )}
        </Pressable>

        {/* Details panel */}
        {showDetails && isConfirmed && (
          <View
            style={[
              styles.detailsPanel,
              isOwn ? styles.detailsPanelOwn : styles.detailsPanelOther,
              { backgroundColor: theme.colors.surface + 'F0' },
            ]}
          >
            {/* Metadata */}
            <View style={styles.detailsRow}>
              <Text
                style={[styles.detailsLabel, { color: theme.colors.textMuted }]}
              >
                Time
              </Text>
              <Text style={[styles.detailsValue, { color: theme.colors.text }]}>
                {formatFullDate(message.timestamp)}
              </Text>
            </View>

            {message.fee !== undefined && (
              <View style={styles.detailsRow}>
                <Text
                  style={[
                    styles.detailsLabel,
                    { color: theme.colors.textMuted },
                  ]}
                >
                  Fee
                </Text>
                <Text
                  style={[styles.detailsValue, { color: theme.colors.text }]}
                >
                  {formatFee(message.fee)}
                </Text>
              </View>
            )}

            {message.confirmedRound && (
              <View style={styles.detailsRow}>
                <Text
                  style={[
                    styles.detailsLabel,
                    { color: theme.colors.textMuted },
                  ]}
                >
                  Block
                </Text>
                <Text
                  style={[styles.detailsValue, { color: theme.colors.text }]}
                >
                  {message.confirmedRound.toLocaleString()}
                </Text>
              </View>
            )}

            {/* Action buttons */}
            <View style={styles.detailsActions}>
              <TouchableOpacity
                style={[
                  styles.detailsButton,
                  group && styles.target,
                  { backgroundColor: theme.colors.primary + '20' },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Explorer"
                onPress={handleOpenExplorer}
              >
                <Ionicons
                  name="open-outline"
                  size={14}
                  color={theme.colors.primary}
                />
                <Text
                  style={[
                    styles.detailsButtonText,
                    { color: theme.colors.primary },
                  ]}
                >
                  Explorer
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.detailsButton,
                  group && styles.target,
                  { backgroundColor: theme.colors.primary + '20' },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Copy TX ID"
                onPress={handleCopyTxId}
              >
                <Ionicons
                  name="copy-outline"
                  size={14}
                  color={theme.colors.primary}
                />
                <Text
                  style={[
                    styles.detailsButtonText,
                    { color: theme.colors.primary },
                  ]}
                >
                  Copy TX ID
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.detailsButton,
                  group && styles.target,
                  { backgroundColor: theme.colors.primary + '20' },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Copy Text"
                onPress={handleCopyMessage}
              >
                <Ionicons
                  name="document-outline"
                  size={14}
                  color={theme.colors.primary}
                />
                <Text
                  style={[
                    styles.detailsButtonText,
                    { color: theme.colors.primary },
                  ]}
                >
                  Copy Text
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      marginVertical: 2,
      paddingHorizontal: theme.spacing.md,
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    containerOwn: {
      justifyContent: 'flex-end',
    },
    containerOther: {
      justifyContent: 'flex-start',
    },
    retryButton: {
      padding: theme.spacing.sm,
      marginRight: theme.spacing.xs,
      marginTop: theme.spacing.xs,
    },
    targetBubble: { minWidth: 44, minHeight: 44 },
    received: { width: '80%', alignItems: 'flex-start' },
    sender: {
      ...theme.typography.caption,
      maxWidth: '95%',
      color: theme.colors.textSecondary,
      marginLeft: theme.spacing.sm,
      marginBottom: theme.spacing.xs,
    },
    target: {
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    bubbleWrapper: {
      maxWidth: '80%',
    },
    bubble: {
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      borderRadius: 18,
    },
    bubbleOwn: {
      borderBottomRightRadius: 4,
    },
    bubbleOther: {
      borderBottomLeftRadius: 4,
    },
    messageText: {
      fontSize: 15,
      lineHeight: 20,
    },
    messageTextOwn: {
      color: theme.colors.buttonText,
    },
    // A failed own message sits on the error colour, not on primary. Its small
    // text uses the ink at full opacity: a faded ink falls under 4.5:1 there.
    messageTextFailed: {
      color: theme.colors.onError,
    },
    messageTextOther: {
      color: theme.colors.text,
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      marginTop: 4,
      gap: 4,
    },
    timestamp: {
      fontSize: 10,
    },
    timestampOwn: {
      // B3: 70% opacity
      color: theme.colors.buttonText + 'B3',
    },
    timestampFailed: {
      color: theme.colors.onError,
    },
    timestampOther: {
      color: theme.colors.textMuted,
    },
    statusIcon: {
      marginLeft: 2,
    },
    failedText: {
      fontSize: 10,
      color: theme.colors.onError,
      marginTop: 4,
      fontStyle: 'italic',
    },
    // Details panel styles
    detailsPanel: {
      marginTop: theme.spacing.xs,
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
    },
    detailsPanelOwn: {
      borderTopRightRadius: 4,
    },
    detailsPanelOther: {
      borderTopLeftRadius: 4,
    },
    detailsRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 4,
    },
    detailsLabel: {
      fontSize: 11,
      fontWeight: '500',
    },
    detailsValue: {
      fontSize: 11,
    },
    detailsActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: theme.spacing.xs,
      marginTop: theme.spacing.sm,
    },
    detailsButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 6,
      borderRadius: theme.borderRadius.sm,
    },
    detailsButtonText: {
      fontSize: 11,
      fontWeight: '600',
    },
  });
