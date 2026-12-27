import React, { useState } from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { ClaimableItem, isInsufficient } from '@/types/claimable';
import { UNKNOWN_AMOUNT_TEXT } from '@/utils/unresolvedAssets';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { normalizeAssetImageUrl } from '@/utils/assetImages';
import { truncateAddress } from '@/utils/truncateAddress';
import { formatTokenAmount } from './formatTokenAmount';

interface ClaimableTokenItemProps {
  item: ClaimableItem;
  onPress: () => void;
  /** Hidden by hand, which an insufficient row need not be. */
  isHidden?: boolean;
  /** Hides or unhides the row by hand. */
  onToggleHidden?: () => void;
}

export default function ClaimableTokenItem({
  item,
  onPress,
  isHidden = false,
  onToggleHidden,
}: ClaimableTokenItemProps) {
  const [imageError, setImageError] = useState(false);
  const styles = useThemedStyles(createStyles);

  const { tokenDecimals } = item;
  const amountUnknown = tokenDecimals === undefined;
  const formattedAmount = amountUnknown
    ? UNKNOWN_AMOUNT_TEXT
    : formatTokenAmount(item.amount, tokenDecimals);
  const insufficient = isInsufficient(item);
  const claimUnavailable = !item.isClaimable && !insufficient;
  const pressable = item.isClaimable || insufficient;
  // An insufficient row is out of the list already: hiding it would do nothing.
  const canToggleHidden = !!onToggleHidden && (isHidden || !insufficient);
  const ownerDisplay = item.ownerEnvoiName || truncateAddress(item.owner);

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
      <View style={[styles.content, isHidden && styles.contentHidden]}>
        <TouchableOpacity
          style={[
            styles.container,
            canToggleHidden && styles.containerBesideButton,
            isHidden && styles.containerHidden,
          ]}
          onPress={onPress}
          disabled={!pressable}
          accessibilityRole={pressable ? 'button' : undefined}
          accessibilityHint={
            insufficient ? "Explains why it can't be claimed" : undefined
          }
        >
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
            {/* Below the name, not beside it: on a narrow screen the buttons
                would leave the two too little room. */}
            <View style={styles.amountRow}>
              <Text style={[styles.amount, isHidden && styles.textHidden]}>
                {formattedAmount}
              </Text>
              <Text
                style={[styles.symbol, isHidden && styles.textHidden]}
                numberOfLines={1}
              >
                {item.tokenSymbol}
              </Text>
            </View>
            <Text
              style={[styles.ownerText, isHidden && styles.textHidden]}
              numberOfLines={1}
            >
              From: {ownerDisplay}
            </Text>
            {/* An unknown owner balance must never read as "Insufficient": that
              tells the user a claimable token cannot be claimed on what may be a
              transient network error (TASK-188). */}
            {claimUnavailable && (
              <View style={styles.badge} testID="claimable-unknown-badge">
                <Text style={styles.badgeText}>Unavailable</Text>
              </View>
            )}
            {insufficient && (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>Insufficient</Text>
              </View>
            )}
          </View>
          {pressable && !isHidden && (
            <Ionicons
              name="chevron-forward"
              size={16}
              color={styles.chevron.color}
            />
          )}
        </TouchableOpacity>
        {canToggleHidden && (
          <TouchableOpacity
            style={styles.hideButton}
            onPress={onToggleHidden}
            accessibilityRole="button"
            accessibilityLabel={`${isHidden ? 'Unhide' : 'Hide'} ${item.tokenName}`}
          >
            <Ionicons
              name={isHidden ? 'eye-outline' : 'eye-off-outline'}
              size={20}
              color={styles.hideIcon.color}
            />
          </TouchableOpacity>
        )}
      </View>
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
    content: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    contentHidden: {
      backgroundColor: theme.colors.surfacePressed,
    },
    container: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 14,
      paddingHorizontal: 16,
    },
    containerBesideButton: {
      paddingRight: 4,
    },
    containerHidden: {
      opacity: 0.6,
    },
    hideButton: {
      width: 44,
      height: 44,
      marginRight: 4,
      alignItems: 'center',
      justifyContent: 'center',
    },
    hideIcon: { color: theme.colors.textSecondary },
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
      marginBottom: 2,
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
    amountRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'baseline',
      columnGap: 4,
      marginBottom: 2,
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
      flexShrink: 1,
    },
    badge: {
      alignSelf: 'flex-start',
      marginTop: 6,
      // A real token, not `textMuted + '20'`: `textMuted` is `rgba(...)` in the
      // dark theme, so appending an alpha suffix yields an invalid color and
      // the badge loses its background entirely.
      backgroundColor: theme.colors.surfaceAlt,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: theme.borderRadius.sm,
    },
    badgeText: {
      fontSize: 11,
      color: theme.colors.textSecondary,
      fontWeight: '500',
    },
    chevron: {
      color: theme.colors.textSecondary,
    },
  });
