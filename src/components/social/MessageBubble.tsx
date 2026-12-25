import { spokenNames } from '@/utils/friendLabel';
import AccountAvatar from '@/components/account/AccountAvatar';
import { GlassSurface } from '@/components/common/GlassSurface';
import { LinearGradient } from 'expo-linear-gradient';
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
  senderAddress?: string;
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
  senderAddress,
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
      Alert.alert('Error', 'Failed to copy to clipboard');
    }
  }, [message.id]);

  const handleCopyMessage = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(message.content);
      Alert.alert('Copied', 'Message copied to clipboard');
    } catch (error) {
      console.error('Failed to copy:', error);
      Alert.alert('Error', 'Failed to copy to clipboard');
    }
  }, [message.content]);

  const formatFullDate = (timestamp: number): string => {
    return new Date(timestamp).toLocaleString();
  };

  const formatFee = (fee: number): string =>
    `${(fee / 1_000_000).toFixed(6)} VOI`;

  const timestamp = (
    <Text
      style={[
        styles.timestamp,
        group && styles.groupTime,
        isOwn ? styles.timestampOwn : styles.timestampOther,
        isOwn && isFailed && styles.timestampFailed,
      ]}
    >
      {formatTime(message.timestamp)}
    </Text>
  );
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
          style={[styles.retryButton, styles.target]}
          onPress={handleRetry}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Retry sending message"
        >
          <Ionicons name="refresh" size={18} color={errorColor} />
        </TouchableOpacity>
      )}

      <View style={[styles.bubbleWrapper, group && !isOwn && styles.received]}>
        <View style={[styles.bubbleRow, isOwn && styles.containerOwn]}>
          {group && !isOwn && senderAddress && (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <AccountAvatar
                address={senderAddress}
                size={32}
                showActiveIndicator={false}
                showRekeyIndicator={false}
                useEnvoiAvatar={false}
              />
            </View>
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
                ? `${spokenNames(senderName)}: ${message.content}, ${message.unsettled ? 'unsettled' : message.status}, ${formatTime(message.timestamp)}`
                : undefined
            }
            onPress={
              group && isFailed && canRetry ? handleRetry : handleBubblePress
            }
            style={[
              styles.bubble,
              styles.bubbleShape,
              group && styles.groupBubble,
              group && !isOwn && styles.incoming,
              isOwn ? styles.bubbleOwn : styles.bubbleOther,
              isOwn && styles.sentEdge,
              isOwn && isFailed && styles.failed,
            ]}
          >
            {isOwn ? (
              !isFailed && (
                <LinearGradient
                  colors={theme.gradients.chat}
                  style={[
                    StyleSheet.absoluteFill,
                    styles.bubbleShape,
                    styles.bubbleOwn,
                  ]}
                  pointerEvents="none"
                />
              )
            ) : (
              <GlassSurface
                level={2}
                noBlur
                style={[
                  StyleSheet.absoluteFill,
                  styles.bubbleShape,
                  styles.bubbleOther,
                ]}
                pointerEvents="none"
              />
            )}
            {group && (
              <View style={styles.byline}>
                <Text
                  style={[
                    styles.sender,
                    isOwn && styles.messageTextOwn,
                    isOwn && isFailed && styles.messageTextFailed,
                  ]}
                  numberOfLines={enlarged ? undefined : 1}
                  ellipsizeMode="head"
                >
                  {senderName}
                </Text>
                {timestamp}
              </View>
            )}
            <Text
              style={[
                styles.messageText,
                isOwn ? styles.messageTextOwn : styles.messageTextOther,
                isOwn && isFailed && styles.messageTextFailed,
              ]}
            >
              {message.content}
            </Text>
            {(!group || isOwn) && (
              <View style={styles.footer}>
                {!group && timestamp}
                {renderStatusIcon()}
              </View>
            )}
            {isFailed && isOwn && (
              <Text style={styles.failedText}>
                Failed to send.{canRetry && ' Tap to retry.'}
              </Text>
            )}
          </Pressable>
        </View>

        {/* Details panel */}
        {showDetails && isConfirmed && (
          <GlassSurface
            level={1}
            noBlur
            style={[
              styles.detailsPanel,
              group && !isOwn && styles.incomingDetails,
              isOwn ? styles.detailsPanelOwn : styles.detailsPanelOther,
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
                  styles.target,
                  { backgroundColor: theme.colors.primary + '20' },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Explorer"
                onPress={handleOpenExplorer}
              >
                <Ionicons
                  name="open-outline"
                  size={14}
                  color={theme.colors.primaryDark}
                />
                <Text
                  style={[
                    styles.detailsButtonText,
                    { color: theme.colors.primaryDark },
                  ]}
                >
                  Explorer
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.detailsButton,
                  styles.target,
                  { backgroundColor: theme.colors.primary + '20' },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Copy TX ID"
                onPress={handleCopyTxId}
              >
                <Ionicons
                  name="copy-outline"
                  size={14}
                  color={theme.colors.primaryDark}
                />
                <Text
                  style={[
                    styles.detailsButtonText,
                    { color: theme.colors.primaryDark },
                  ]}
                >
                  Copy TX ID
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.detailsButton,
                  styles.target,
                  { backgroundColor: theme.colors.primary + '20' },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Copy Text"
                onPress={handleCopyMessage}
              >
                <Ionicons
                  name="document-outline"
                  size={14}
                  color={theme.colors.primaryDark}
                />
                <Text
                  style={[
                    styles.detailsButtonText,
                    { color: theme.colors.primaryDark },
                  ]}
                >
                  Copy Text
                </Text>
              </TouchableOpacity>
            </View>
          </GlassSurface>
        )}
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      marginVertical: 5,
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
    bubbleRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
    groupBubble: { minWidth: 164 },
    received: { width: '100%', maxWidth: '100%' },
    incoming: { maxWidth: '80%' },
    byline: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: 8,
      marginBottom: 3,
    },
    sender: {
      fontSize: 13,
      fontWeight: '700',
      flexShrink: 1,
      color:
        theme.mode === 'dark' ? theme.colors.primaryDark : theme.colors.primary,
    },
    groupTime: { fontSize: 11 },
    target: {
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    bubbleWrapper: {
      maxWidth: '80%',
      flexShrink: 1,
    },
    bubble: {
      minWidth: 44,
      minHeight: 44,
      flexShrink: 1,
      overflow: 'hidden',
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    bubbleShape: { borderRadius: 20 },
    sentEdge: { borderWidth: 1, borderColor: theme.glassLevels[2].border },
    bubbleOwn: { borderBottomRightRadius: 5 },
    bubbleOther: { borderBottomLeftRadius: 5 },
    failed: { backgroundColor: theme.colors.error },
    messageText: {
      fontSize: 15,
      lineHeight: 20,
    },
    messageTextOwn: {
      color: theme.colors.buttonText,
    },
    // Use full opacity on the error fill to keep small text readable.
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
    incomingDetails: { maxWidth: '80%', marginLeft: 40 },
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
