import { useAssetImageUrl } from '@/hooks/useAssetImageUrl';
import { useContentWidth } from '@/hooks/useContentWidth';
import NativeTokenIcon from '@/components/common/NativeTokenIcon';
import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { TransactionInfo, AssetBalance, AssetParams } from '@/types/wallet';
import { Arc200TokenMetadata } from '@/services/mimir';
import type { NameInfo } from '@/services/names';
import { formatNativeBalance, formatAssetBalance } from '@/utils/bigint';
import TransactionAddressDisplay from './TransactionAddressDisplay';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import {
  FIT_ONE_LINE,
  ROW_ITEM,
  WRAPPED_ROW_ITEM,
  useEnlargedText,
  wordFitMultiplier,
} from '@/hooks/useEnlargedText';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useTheme } from '@/contexts/ThemeContext';

interface TransactionListItemProps {
  transaction: TransactionInfo;
  activeAccountAddress: string;
  names?: ReadonlyMap<string, NameInfo | null>;
  assets?: AssetBalance[];
  tokenMetadata?: Arc200TokenMetadata | null;
  /** Resolved ASA params for assets not in the active account's holdings. */
  assetMetadata?: AssetParams | null;
  onPress: (transaction: TransactionInfo) => void;
}

const TransactionListItem = React.memo(
  ({
    transaction,
    activeAccountAddress,
    names,
    assets,
    tokenMetadata,
    assetMetadata,
    onPress,
  }: TransactionListItemProps) => {
    const currentNetworkConfig = useCurrentNetworkConfig();
    const asaId = transaction.isArc200 ? undefined : transaction.assetId;
    const asaImageUrl = useAssetImageUrl(
      currentNetworkConfig.id,
      asaId
        ? {
            assetId: asaId,
            assetType: 'asa',
            // An asset that isn't held has no image of its own here.
            imageUrl: assets?.find(
              (a) => a.assetType === 'asa' && a.assetId === asaId
            )?.imageUrl,
          }
        : undefined
    );
    // For ARC-200 tokens, prefer cached metadata
    const imageUrl =
      transaction.isArc200 && transaction.contractId
        ? tokenMetadata?.imageUrl ||
          assets?.find(
            (a) =>
              a.assetType === 'arc200' &&
              a.contractId === transaction.contractId
          )?.imageUrl
        : asaImageUrl;
    const [failedUrl, setFailedUrl] = useState<string>();
    if (failedUrl && failedUrl !== imageUrl) setFailedUrl(undefined);
    const styles = useThemedStyles(createStyles);
    const themeColors = useThemeColors();
    const { theme } = useTheme();
    const enlarged = useEnlargedText();
    const columnWidth = useContentWidth();
    // The type's line: the column less the list's padding (spacing.md) and the
    // row's (spacing.lg) on each side, the status stripe (3), the asset icon and
    // its margin (48 + spacing.md), the type's icon (20) and the chevron (20).
    const typeWidth =
      columnWidth - 3 * theme.spacing.md - 2 * theme.spacing.lg - 91;

    const isOutgoing = transaction.from === activeAccountAddress;

    const formatTransactionType = (type: TransactionInfo['type']) => {
      switch (type) {
        case 'payment':
          return isOutgoing ? 'Sent' : 'Received';
        case 'asset-transfer':
          return isOutgoing ? 'Sent' : 'Received';
        case 'asset-config':
          return 'Asset Config';
        case 'application-call':
          return 'App Call';
        case 'arc200-transfer':
          return isOutgoing ? 'Sent' : 'Received';
        default:
          return 'Unknown';
      }
    };

    const getTransactionTypeIcon = (type: TransactionInfo['type']) => {
      switch (type) {
        case 'payment':
          return isOutgoing ? 'arrow-up' : 'arrow-down';
        case 'asset-transfer':
          return isOutgoing ? 'arrow-up' : 'arrow-down';
        case 'asset-config':
          return 'settings';
        case 'application-call':
          return 'cube';
        case 'arc200-transfer':
          return isOutgoing ? 'arrow-up' : 'arrow-down';
        default:
          return 'help-circle';
      }
    };

    const getTransactionTypeColor = (type: TransactionInfo['type']) => {
      switch (type) {
        case 'payment':
        case 'asset-transfer':
        case 'arc200-transfer':
          return isOutgoing ? themeColors.error : themeColors.success;
        case 'application-call':
          return themeColors.appCall;
        case 'asset-config':
          return themeColors.warning;
        default:
          return themeColors.textSecondary;
      }
    };

    const formatTimestamp = (timestamp: number) => {
      const date = new Date(timestamp);
      const now = new Date();
      const diffInHours = (now.getTime() - date.getTime()) / (1000 * 60 * 60);

      if (diffInHours < 24) {
        return date.toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
      } else if (diffInHours < 24 * 7) {
        return date.toLocaleDateString([], {
          weekday: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
      } else {
        return date.toLocaleDateString();
      }
    };

    // Render an asset amount only when decimals are known. Falling back to 0
    // decimals renders raw base units as whole tokens (a 10^decimals display
    // error), so when decimals are unresolved we show a placeholder instead.
    const formatKnownAmount = (
      sign: string,
      decimals: number | undefined,
      symbol: string
    ) => {
      if (decimals === undefined) {
        return `${sign}… ${symbol}`;
      }
      return `${sign}${formatAssetBalance(transaction.amount, decimals)} ${symbol}`;
    };

    const getTransactionAmount = () => {
      const sign = isOutgoing ? '-' : '+';

      if (transaction.isArc200 && transaction.contractId) {
        // For ARC-200 tokens, prefer cached metadata, fallback to assets
        let decimals: number | undefined;
        let symbol = 'TOKEN';

        if (tokenMetadata) {
          decimals = tokenMetadata.decimals;
          symbol = tokenMetadata.symbol;
        } else {
          const asset = assets?.find(
            (a) =>
              a.assetType === 'arc200' &&
              a.contractId === transaction.contractId
          );
          decimals = asset?.decimals;
          symbol = asset?.symbol || 'TOKEN';
        }

        return formatKnownAmount(sign, decimals, symbol);
      } else if (transaction.assetId && transaction.assetId !== 0) {
        // For ASA tokens: prefer holdings, fall back to resolved asset params.
        // Use ?? so a legitimately 0-decimals asset is preserved (not treated
        // as unknown).
        const asset = assets?.find(
          (a) => a.assetType === 'asa' && a.assetId === transaction.assetId
        );
        const decimals = asset?.decimals ?? assetMetadata?.decimals;
        const symbol = asset?.symbol || assetMetadata?.unitName || 'TOKEN';
        return formatKnownAmount(sign, decimals, symbol);
      } else {
        // For native token
        return `${sign}${formatNativeBalance(transaction.amount, currentNetworkConfig.nativeToken)} ${currentNetworkConfig.nativeToken}`;
      }
    };

    const getTransactionStatus = () => {
      // For now, we'll assume all transactions are confirmed
      // In a real implementation, you'd check the transaction's confirmation status
      return 'confirmed';
    };

    const renderAssetIcon = () => {
      // For native token, use network-specific image
      if (
        !transaction.isArc200 &&
        (!transaction.assetId || transaction.assetId === 0)
      ) {
        return (
          <NativeTokenIcon
            config={currentNetworkConfig}
            style={styles.assetIcon}
          />
        );
      }

      // If we have an image URL that hasn't failed to load, show it
      if (imageUrl && failedUrl !== imageUrl) {
        return (
          <Image
            source={{ uri: imageUrl }}
            style={styles.assetIcon}
            contentFit="cover"
            cachePolicy="memory-disk"
            recyclingKey={imageUrl}
            onError={() => setFailedUrl(imageUrl)}
          />
        );
      }

      // Fallback icons based on asset type
      let iconName: keyof typeof Ionicons.glyphMap;
      let iconColor = themeColors.primary;

      if (transaction.isArc200) {
        iconName = 'contract';
        iconColor = themeColors.appCall;
      } else if (transaction.assetId && transaction.assetId !== 0) {
        iconName = 'diamond';
        iconColor = themeColors.warning; // Amber for ASA
      } else {
        // This shouldn't happen for VOI since we have the image above
        iconName = 'logo-bitcoin';
        iconColor = themeColors.primary;
      }

      return (
        <View style={styles.fallbackIcon}>
          <Ionicons name={iconName} size={28} color={iconColor} />
        </View>
      );
    };

    const status = getTransactionStatus();

    const rowStyle = [
      styles.row,
      isOutgoing ? styles.outgoingContainer : styles.incomingContainer,
      status === 'pending' && styles.pendingContainer,
    ];

    const amountStyle = [
      styles.transactionAmount,
      enlarged && styles.transactionAmountEnlarged,
      isOutgoing ? styles.outgoingAmount : styles.incomingAmount,
      status === 'pending' && styles.pendingAmount,
    ];

    return (
      <GlassSurface level={2} noBlur style={styles.container}>
        <TouchableOpacity onPress={() => onPress(transaction)} style={rowStyle}>
          <View style={styles.iconContainer}>
            {renderAssetIcon()}
            {status === 'pending' && (
              <View style={styles.pendingBadge}>
                <Ionicons name="time" size={10} color={themeColors.onWarning} />
              </View>
            )}
          </View>

          <View style={styles.details}>
            <View style={[styles.header, enlarged && styles.headerWrapped]}>
              <View
                style={[
                  styles.typeGroup,
                  enlarged ? WRAPPED_ROW_ITEM : ROW_ITEM,
                ]}
              >
                <Ionicons
                  name={getTransactionTypeIcon(transaction.type) as any}
                  size={16}
                  color={getTransactionTypeColor(transaction.type)}
                  style={{ marginRight: 4 }}
                />
                <Text
                  style={[
                    styles.transactionType,
                    enlarged ? styles.shrink : ROW_ITEM,
                  ]}
                  maxFontSizeMultiplier={
                    enlarged
                      ? wordFitMultiplier(
                          formatTransactionType(transaction.type),
                          16,
                          typeWidth
                        )
                      : undefined
                  }
                >
                  {formatTransactionType(transaction.type)}
                </Text>
                {status !== 'confirmed' && (
                  <View
                    style={[
                      styles.statusBadge,
                      status === 'pending'
                        ? styles.pendingStatus
                        : status === 'failed'
                          ? styles.failedStatus
                          : styles.confirmedStatus,
                    ]}
                  >
                    <Text style={styles.statusText}>{status}</Text>
                  </View>
                )}
              </View>
              <Text style={styles.transactionDate}>
                {formatTimestamp(transaction.timestamp)}
              </Text>
            </View>

            {transaction.type === 'application-call' ? (
              <Text
                style={styles.applicationCall}
                maxFontSizeMultiplier={
                  enlarged
                    ? wordFitMultiplier(
                        String(transaction.applicationId ?? ''),
                        14,
                        typeWidth
                      )
                    : undefined
                }
              >
                {transaction.applicationId
                  ? `App ${transaction.applicationId}`
                  : 'App Call'}
              </Text>
            ) : (
              <TransactionAddressDisplay
                address={isOutgoing ? transaction.to : transaction.from}
                names={names}
                isOutgoing={isOutgoing}
                style={styles.transactionAddress}
                nameStyle={styles.transactionName}
                addressStyle={styles.transactionAddressText}
              />
            )}

            <Text style={amountStyle} {...(enlarged && FIT_ONE_LINE)}>
              {getTransactionAmount()}
            </Text>
          </View>

          <Ionicons
            name="chevron-forward"
            size={20}
            color={styles.chevronIcon.color}
          />
        </TouchableOpacity>
      </GlassSurface>
    );
  }
);

TransactionListItem.displayName = 'TransactionListItem';

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      borderRadius: theme.borderRadius.xl,
      paddingLeft: theme.spacing.sm,
      paddingRight: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      marginBottom: theme.spacing.sm,
      flexDirection: 'row',
    },
    // Keep the status stripe inside the rounded glass edge.
    row: {
      flex: 1,
      paddingLeft: theme.spacing.lg - theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      borderLeftWidth: 3,
    },
    outgoingContainer: {
      borderLeftColor: theme.colors.error,
    },
    incomingContainer: {
      borderLeftColor: theme.colors.success,
    },
    pendingContainer: {
      borderLeftColor: theme.colors.warning,
    },
    iconContainer: {
      marginRight: theme.spacing.md,
      position: 'relative',
    },
    assetIcon: {
      width: 48,
      height: 48,
      borderRadius: 24,
    },
    fallbackIcon: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: theme.colors.primaryLight,
      justifyContent: 'center',
      alignItems: 'center',
    },
    pendingBadge: {
      position: 'absolute',
      top: -2,
      right: -2,
      backgroundColor: theme.colors.warning,
      borderRadius: 8,
      width: 16,
      height: 16,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 2,
      borderColor: theme.colors.card,
    },
    details: {
      flex: 1,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      marginBottom: theme.spacing.xs,
    },
    // Above the default text size the date moves to a line of its own when it
    // doesn't fit beside the type.
    headerWrapped: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
    },
    typeGroup: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    transactionType: {
      fontSize: 16,
      fontWeight: '700',
      color: theme.colors.text,
    },
    shrink: {
      flexShrink: 1,
    },
    transactionAmount: {
      fontVariant: ['tabular-nums'],
      fontSize: 18,
      fontWeight: '700',
      marginTop: theme.spacing.xs,
      alignSelf: 'flex-start',
    },
    // The amount is fitted to its box, which is all the width beside the icon.
    transactionAmountEnlarged: {
      alignSelf: 'stretch',
    },
    outgoingAmount: {
      color: theme.colors.error,
    },
    incomingAmount: {
      color: theme.colors.success,
    },
    pendingAmount: {
      color: theme.colors.warning,
    },
    transactionAddress: {
      marginBottom: theme.spacing.xs,
      color: theme.colors.textSecondary,
    },
    transactionName: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    transactionAddressText: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
    },
    transactionDate: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      fontWeight: '500',
    },
    applicationCall: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.appCall,
      marginBottom: theme.spacing.xs,
    },
    chevronIcon: {
      color: theme.colors.textSecondary,
      marginLeft: theme.spacing.sm,
    },
    statusBadge: {
      paddingHorizontal: theme.spacing.xs,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.sm,
      marginLeft: theme.spacing.xs,
      alignSelf: 'flex-start',
    },
    pendingStatus: {
      backgroundColor: theme.colors.warning + '20',
    },
    confirmedStatus: {
      backgroundColor: theme.colors.success + '20',
    },
    failedStatus: {
      backgroundColor: theme.colors.error + '20',
    },
    statusText: {
      fontSize: 10,
      fontWeight: '600',
      textTransform: 'uppercase',
    },
  });

export default TransactionListItem;
