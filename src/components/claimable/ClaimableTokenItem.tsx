import React, { useState } from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { ClaimableItem } from '@/types/claimable';
import { UNKNOWN_AMOUNT_TEXT } from '@/utils/unresolvedAssets';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { normalizeAssetImageUrl } from '@/utils/assetImages';

interface ClaimableTokenItemProps {
  item: ClaimableItem;
  onPress: () => void;
  isHidden?: boolean;
}

/**
 * Formats a bigint token amount for display with proper decimals
 */
function formatTokenAmount(amount: bigint, decimals: number): string {
  const divisor = BigInt(10 ** decimals);
  const wholePart = amount / divisor;
  const fractionalPart = amount % divisor;

  if (fractionalPart === 0n) {
    return wholePart.toLocaleString();
  }

  // Pad fractional part with leading zeros if needed
  const fractionalStr = fractionalPart.toString().padStart(decimals, '0');
  // Trim trailing zeros
  const trimmedFractional = fractionalStr.replace(/0+$/, '');
  // Limit to 6 decimal places for display
  const displayFractional = trimmedFractional.slice(0, 6);

  return `${wholePart.toLocaleString()}.${displayFractional}`;
}

/**
 * Abbreviates an address for display (first 6 + last 4 chars)
 */
function abbreviateAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export default function ClaimableTokenItem({
  item,
  onPress,
  isHidden = false,
}: ClaimableTokenItemProps) {
  const [imageError, setImageError] = useState(false);
  const styles = useThemedStyles(createStyles);

  const { tokenDecimals } = item;
  const amountUnknown = tokenDecimals === undefined;
  const formattedAmount = amountUnknown
    ? UNKNOWN_AMOUNT_TEXT
    : formatTokenAmount(item.amount, tokenDecimals);
  const claimUnavailable =
    item.ownerBalanceUnknown ||
    (amountUnknown && item.ownerBalance >= item.amount);
  const ownerDisplay = item.ownerEnvoiName || abbreviateAddress(item.owner);

  const renderTokenImage = () => {
    const normalizedImageUrl = normalizeAssetImageUrl(item.tokenImageUrl);

    if (!normalizedImageUrl || imageError) {
      return (
        <View style={styles.placeholderIcon}>
          <Ionicons
            name="disc"
            size={24}
            color={styles.placeholderIcon.color}
          />
        </View>
      );
    }

    return (
      <Image
        source={{ uri: normalizedImageUrl }}
        style={styles.tokenImage}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={normalizedImageUrl}
        onError={() => setImageError(true)}
      />
    );
  };

  return (
    <GlassSurface level={2} noBlur style={styles.row}>
      <TouchableOpacity
        style={[styles.container, isHidden && styles.containerHidden]}
        onPress={onPress}
        disabled={!item.isClaimable}
      >
        <View style={styles.leftSection}>
          <View style={styles.imageContainer}>
            {renderTokenImage()}
            {isHidden && (
              <View style={styles.hiddenOverlay}>
                <Ionicons
                  name="eye-off"
                  size={16}
                  color={styles.hiddenIcon.color}
                />
              </View>
            )}
          </View>
          <View style={styles.tokenInfo}>
            <View style={styles.tokenNameRow}>
              <Text
                style={[styles.tokenName, isHidden && styles.textHidden]}
                numberOfLines={1}
              >
                {item.tokenName}
              </Text>
              {item.tokenVerified && (
                <Ionicons
                  name="checkmark-circle"
                  size={14}
                  color={styles.verifiedIcon.color}
                  style={styles.verifiedIcon}
                />
              )}
            </View>
            <Text
              style={[styles.ownerText, isHidden && styles.textHidden]}
              numberOfLines={1}
            >
              From: {ownerDisplay}
            </Text>
          </View>
        </View>

        <View style={styles.rightSection}>
          <View style={styles.amountContainer}>
            <Text
              style={[styles.amount, isHidden && styles.textHidden]}
              numberOfLines={1}
            >
              {formattedAmount}
            </Text>
            <Text
              style={[styles.symbol, isHidden && styles.textHidden]}
              numberOfLines={1}
            >
              {item.tokenSymbol}
            </Text>
          </View>
          {/* An unknown owner balance must never read as "Insufficient": that
            tells the user a claimable token cannot be claimed on what may be a
            transient network error (TASK-188). */}
          {claimUnavailable && (
            <View style={styles.unknownBadge} testID="claimable-unknown-badge">
              <Text style={styles.unknownText}>Unavailable</Text>
            </View>
          )}
          {!item.isClaimable && !claimUnavailable && (
            <View style={styles.insufficientBadge}>
              <Text style={styles.insufficientText}>Insufficient</Text>
            </View>
          )}
          {item.isClaimable && !isHidden && (
            <Ionicons
              name="chevron-forward"
              size={16}
              color={styles.chevron.color}
            />
          )}
        </View>
      </TouchableOpacity>
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    hiddenIcon: { color: theme.colors.buttonText },
    row: {
      borderRadius: theme.borderRadius.xl,
      marginBottom: 8,
      backgroundColor: theme.colors.surfaceElevated,
    },
    container: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 14,
      paddingHorizontal: 16,
    },
    containerHidden: {
      backgroundColor: theme.colors.surfacePressed,
      opacity: 0.6,
    },
    leftSection: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
    },
    imageContainer: {
      position: 'relative',
    },
    tokenImage: {
      width: 44,
      height: 44,
      borderRadius: 22,
      marginRight: 12,
    },
    placeholderIcon: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: theme.colors.primaryLight,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: 12,
      color: theme.colors.primary,
    },
    hiddenOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: theme.colors.scrim + '99',
      justifyContent: 'center',
      alignItems: 'center',
    },
    tokenInfo: {
      flex: 1,
      marginRight: 8,
    },
    tokenNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 4,
    },
    tokenName: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      flexShrink: 1,
    },
    verifiedIcon: {
      marginLeft: 4,
      color: theme.colors.success,
    },
    ownerText: {
      fontSize: 13,
      color: theme.colors.textSecondary,
    },
    textHidden: {
      color: theme.colors.textMuted,
    },
    rightSection: {
      alignItems: 'flex-end',
      flexDirection: 'row',
      gap: 8,
    },
    amountContainer: {
      alignItems: 'flex-end',
    },
    amount: {
      fontVariant: ['tabular-nums'],
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    symbol: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    insufficientBadge: {
      backgroundColor: theme.colors.errorLight,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: theme.borderRadius.sm,
    },
    insufficientText: {
      fontSize: 11,
      color: theme.colors.error,
      fontWeight: '500',
    },
    unknownBadge: {
      // A real token, not `textMuted + '20'`: `textMuted` is `rgba(...)` in the
      // dark theme, so appending an alpha suffix yields an invalid color and
      // the badge loses its background entirely.
      backgroundColor: theme.colors.surfaceAlt,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: theme.borderRadius.sm,
    },
    unknownText: {
      fontSize: 11,
      color: theme.colors.textSecondary,
      fontWeight: '500',
    },
    chevron: {
      color: theme.colors.textSecondary,
    },
  });
