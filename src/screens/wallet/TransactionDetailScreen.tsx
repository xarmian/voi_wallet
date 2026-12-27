import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useState, useEffect, useMemo } from 'react';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import WholeWordText from '@/components/common/WholeWordText';
import { useRoute, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { TransactionInfo } from '@/types/wallet';
import { formatNativeBalance, formatAssetBalance } from '@/utils/bigint';
import { getActiveNameProvider, type NameInfo } from '@/services/names';
import {
  useCurrentNetwork,
  useCurrentNetworkConfig,
} from '@/store/networkStore';
import { getTransactionUrl } from '@/utils/blockExplorer';
import { hasExplorer } from '@/services/network/config';
import { copyToClipboard } from '@/utils/clipboard';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import {
  SerializableTransactionInfo,
  deserializeTransactionFromNavigation,
} from '@/utils/navigationParams';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { truncateAddress } from '@/utils/truncateAddress';

interface TransactionDetailRouteParams {
  transaction: SerializableTransactionInfo;
  assetName: string;
  assetId: number;
  accountAddress: string;
  decimals?: number;
}

export default function TransactionDetailScreen() {
  const tabBar = useTabBarLayout();
  const route = useRoute();
  const navigation = useNavigation<NativeStackNavigationProp<any>>();
  const currentNetwork = useCurrentNetwork();
  const currentNetworkConfig = useCurrentNetworkConfig();
  const { theme } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();
  const {
    transaction: serializedTransaction,
    assetName,
    assetId,
    accountAddress,
    decimals,
  } = route.params as TransactionDetailRouteParams;
  const transaction = useMemo<TransactionInfo>(
    () => deserializeTransactionFromNavigation(serializedTransaction),
    [serializedTransaction]
  );
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const transactionNote = useMemo(() => {
    if (!transaction.note) {
      return undefined;
    }

    const trimmedNote = transaction.note.trim();
    return trimmedNote.length > 0 ? trimmedNote : undefined;
  }, [transaction.note]);

  const [fromNameInfo, setFromNameInfo] = useState<NameInfo | null>(null);
  const [toNameInfo, setToNameInfo] = useState<NameInfo | null>(null);

  const formatTransactionType = (type: TransactionInfo['type']) => {
    switch (type) {
      case 'payment':
        return 'Payment';
      case 'asset-transfer':
        return 'Asset Transfer';
      case 'asset-config':
        return 'Asset Configuration';
      case 'application-call':
        return 'Application Call';
      case 'arc200-transfer':
        return 'ARC-200 Transfer';
      default:
        return 'Unknown Transaction';
    }
  };

  const formatFullTimestamp = (timestamp: number) => {
    const date = new Date(timestamp);
    return date.toLocaleString();
  };

  const shortTransactionId = (id: string) =>
    `${id.slice(0, 6)}...${id.slice(-6)}`;

  const formatFullAddress = (address: string) => {
    return address;
  };

  // Load Envoi names for transaction addresses
  useEffect(() => {
    const loadEnvoiNames = async () => {
      const nameProvider = getActiveNameProvider();

      // Load from address name
      if (transaction.from) {
        try {
          const fromName =
            (await nameProvider?.getName(transaction.from)) ?? null;
          setFromNameInfo(fromName);
        } catch (error) {
          console.warn('Failed to load from address name:', error);
        }
      }

      // Load to address name
      if (transaction.to) {
        try {
          const toName = (await nameProvider?.getName(transaction.to)) ?? null;
          setToNameInfo(toName);
        } catch (error) {
          console.warn('Failed to load to address name:', error);
        }
      }
    };

    loadEnvoiNames();
  }, [transaction.from, transaction.to]);

  const formatBalance = (amount: number | bigint) => {
    return formatNativeBalance(amount, currentNetworkConfig.nativeToken);
  };

  // TASK-400: this used to show "Address Copied" without writing to the
  // clipboard at all.
  const handleCopy = (value: string, label: string) => {
    void copyToClipboard(value, `${label} copied to clipboard`);
  };

  const handleOpenExplorer = () => {
    const explorerUrl = getTransactionUrl(transaction.id, currentNetwork);
    navigation.navigate('WebView', {
      url: explorerUrl,
      title: 'Block Explorer',
    });
  };

  const getTransactionStatus = () => {
    // In a real implementation, you might have different statuses
    return 'Confirmed';
  };

  const getTransactionDirection = () => {
    if (!accountAddress || accountAddress.trim() === '') {
      return 'Unknown';
    }

    if (transaction.from === transaction.to) {
      return 'Self';
    }

    if (transaction.from === accountAddress) {
      return 'Sent';
    } else if (transaction.to === accountAddress) {
      return 'Received';
    } else {
      return 'Unknown';
    }
  };

  const direction = getTransactionDirection();
  const isReceived = direction === 'Received';
  const isSent = direction === 'Sent';

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Transaction Details"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
          rightAction={
            // A custom network has no explorer.
            hasExplorer(currentNetwork) ? (
              <TouchableOpacity
                style={styles.explorerButton}
                onPress={handleOpenExplorer}
                accessibilityRole="button"
                accessibilityLabel="View on block explorer"
              >
                <Ionicons
                  name="open-outline"
                  size={22}
                  color={theme.colors.primaryDark}
                />
              </TouchableOpacity>
            ) : undefined
          }
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={tabBar.content(styles.content)}
        >
          {/* Status Card */}
          <GlassSurface style={styles.statusContainer} level={2}>
            <View style={styles.statusBadge}>
              <Ionicons
                name="checkmark-circle"
                size={24}
                color={themeColors.success}
              />
              <WholeWordText style={styles.statusText}>
                {getTransactionStatus()}
              </WholeWordText>
            </View>
            <Text style={styles.roundText}>
              Round: {transaction.confirmedRound?.toString() || 'Pending'}
            </Text>
          </GlassSurface>

          {/* Amount Card */}
          <GlassSurface style={styles.amountContainer} level={2}>
            <View
              style={[
                styles.directionBadge,
                isReceived && styles.receivedBadge,
                isSent && styles.sentBadge,
              ]}
            >
              <Ionicons
                name={
                  isReceived
                    ? 'arrow-down'
                    : isSent
                      ? 'arrow-up'
                      : 'swap-horizontal'
                }
                size={16}
                color={
                  isReceived
                    ? themeColors.success
                    : isSent
                      ? themeColors.error
                      : themeColors.text
                }
              />
              <Text
                style={[
                  styles.directionText,
                  isReceived && styles.receivedText,
                  isSent && styles.sentText,
                ]}
              >
                {direction}
              </Text>
            </View>
            <WholeWordText
              style={[
                styles.amount,
                isReceived && styles.receivedAmount,
                isSent && styles.sentAmount,
              ]}
              numberOfLines={2}
              adjustsFontSizeToFit={true}
              minimumFontScale={0.5}
            >
              {isReceived ? '+' : isSent ? '-' : ''}
              {assetId === 0
                ? formatBalance(transaction.amount)
                : decimals === undefined
                  ? '…'
                  : formatAssetBalance(transaction.amount, decimals)}{' '}
              {assetName}
            </WholeWordText>
          </GlassSurface>

          {/* Transaction Details Card */}
          <GlassSurface style={styles.detailsContainer} level={2}>
            <Text style={styles.sectionTitle}>Details</Text>

            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Transaction ID</Text>
              <TouchableOpacity
                style={styles.detailValueContainer}
                testID="copy-transaction-id"
                onPress={() => handleCopy(transaction.id, 'Transaction ID')}
              >
                <Text
                  style={styles.detailValue}
                  numberOfLines={1}
                  ellipsizeMode="middle"
                >
                  {shortTransactionId(transaction.id)}
                </Text>
                <Ionicons
                  name="copy-outline"
                  size={14}
                  color={theme.colors.primary}
                />
              </TouchableOpacity>
            </View>

            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Type</Text>
              <Text style={styles.detailValue}>
                {formatTransactionType(transaction.type)}
              </Text>
            </View>

            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Date & Time</Text>
              <Text style={styles.detailValue}>
                {formatFullTimestamp(transaction.timestamp)}
              </Text>
            </View>

            <View style={[styles.detailRow, styles.detailRowLast]}>
              <Text style={styles.detailLabel}>Fee</Text>
              <Text style={styles.detailValue}>
                {formatBalance(transaction.fee)}{' '}
                {currentNetworkConfig.nativeToken}
              </Text>
            </View>

            {transactionNote && (
              <View style={styles.noteSection}>
                <Text style={styles.detailLabel}>Note</Text>
                <View style={styles.noteContainer}>
                  <Text style={styles.noteValue}>{transactionNote}</Text>
                </View>
              </View>
            )}
          </GlassSurface>

          {/* Addresses Card */}
          <GlassSurface style={styles.addressesContainer} level={2}>
            <Text style={styles.sectionTitle}>Addresses</Text>

            <View style={styles.addressSection}>
              <View style={styles.addressLabelRow}>
                <Ionicons
                  name="arrow-up-circle-outline"
                  size={18}
                  color={themeColors.error}
                />
                <Text style={styles.addressLabel}>From</Text>
              </View>
              <TouchableOpacity
                style={styles.addressContainer}
                testID="copy-from"
                onPress={() => handleCopy(transaction.from, 'Address')}
              >
                <View style={styles.addressInfo}>
                  {fromNameInfo?.name && (
                    <Text
                      style={styles.envoiName}
                      numberOfLines={1}
                      ellipsizeMode="tail"
                    >
                      {fromNameInfo.name}
                    </Text>
                  )}
                  <Text style={styles.addressShort}>
                    {truncateAddress(transaction.from)}
                  </Text>
                  <Text
                    style={styles.addressFull}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                  >
                    {formatFullAddress(transaction.from)}
                  </Text>
                </View>
                <Ionicons
                  name="copy-outline"
                  size={16}
                  color={theme.colors.primary}
                />
              </TouchableOpacity>
            </View>

            <View style={[styles.addressSection, styles.addressSectionLast]}>
              <View style={styles.addressLabelRow}>
                <Ionicons
                  name="arrow-down-circle-outline"
                  size={18}
                  color={themeColors.success}
                />
                <Text style={styles.addressLabel}>To</Text>
              </View>
              <TouchableOpacity
                style={styles.addressContainer}
                testID="copy-to"
                onPress={() => handleCopy(transaction.to, 'Address')}
              >
                <View style={styles.addressInfo}>
                  {toNameInfo?.name && (
                    <Text
                      style={styles.envoiName}
                      numberOfLines={1}
                      ellipsizeMode="tail"
                    >
                      {toNameInfo.name}
                    </Text>
                  )}
                  <Text style={styles.addressShort}>
                    {truncateAddress(transaction.to)}
                  </Text>
                  <Text
                    style={styles.addressFull}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                  >
                    {formatFullAddress(transaction.to)}
                  </Text>
                </View>
                <Ionicons
                  name="copy-outline"
                  size={16}
                  color={theme.colors.primary}
                />
              </TouchableOpacity>
            </View>
          </GlassSurface>
        </Animated.ScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    explorerButton: {
      width: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[1].border,
    },
    content: {
      flexGrow: 1,
      padding: theme.spacing.md,
      paddingBottom: theme.spacing.xxl,
    },
    statusContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      alignItems: 'center',
    },
    statusBadge: {
      backgroundColor: theme.colors.successLight,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: theme.borderRadius.lg,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginBottom: 4,
    },
    statusText: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.success,
    },
    roundText: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    amountContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.xl,
      marginBottom: theme.spacing.sm,
      alignItems: 'center',
    },
    directionBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 20,
      backgroundColor: theme.colors.surfacePressed,
      marginBottom: theme.spacing.sm,
    },
    receivedBadge: {
      backgroundColor: `${theme.colors.success}20`,
    },
    sentBadge: {
      backgroundColor: `${theme.colors.error}20`,
    },
    directionText: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
    },
    receivedText: {
      color: theme.colors.success,
    },
    sentText: {
      color: theme.colors.error,
    },
    amount: {
      ...theme.typography.heading1,
      fontVariant: ['tabular-nums'],
      textAlign: 'center',
      color: theme.colors.text,
    },
    receivedAmount: {
      color: theme.colors.success,
    },
    sentAmount: {
      color: theme.colors.error,
    },
    detailsContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
    },
    sectionTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    detailRow: {
      minHeight: 48,
      gap: 8,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: theme.spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    detailRowLast: {
      borderBottomWidth: 0,
    },
    detailLabel: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    detailValue: {
      flexShrink: 1,
      textAlign: 'right',
      fontSize: 14,
      color: theme.colors.text,
      fontWeight: '500',
    },
    detailValueContainer: {
      minWidth: 44,
      minHeight: 44,
      flexShrink: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    noteSection: {
      marginTop: theme.spacing.sm,
      paddingTop: theme.spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    noteContainer: {
      marginTop: theme.spacing.sm,
      padding: theme.spacing.sm,
      backgroundColor: theme.colors.surfacePressed,
      borderRadius: theme.borderRadius.sm,
    },
    noteValue: {
      fontSize: 14,
      color: theme.colors.text,
      lineHeight: 20,
    },
    addressesContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
    },
    addressSection: {
      marginBottom: theme.spacing.lg,
    },
    addressSectionLast: {
      marginBottom: 0,
    },
    addressLabelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginBottom: theme.spacing.sm,
    },
    addressLabel: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
    },
    addressContainer: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: theme.colors.surfacePressed,
      borderRadius: theme.borderRadius.sm,
      padding: theme.spacing.sm,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    addressInfo: {
      flex: 1,
      paddingRight: 8,
    },
    addressShort: {
      fontSize: 15,
      fontWeight: '500',
      color: theme.colors.primaryDark,
      marginBottom: 2,
    },
    addressFull: {
      fontSize: 11,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
    },
    envoiName: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 4,
    },
  });
