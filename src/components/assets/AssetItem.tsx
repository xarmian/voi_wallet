import NativeTokenIcon from '@/components/common/NativeTokenIcon';
import { PeraVerificationBadge } from '@/components/pera/PeraVerificationBadge';
import { usePeraAssetDetails } from '@/hooks/usePeraAssetDetails';
import { networkCapability } from '@/services/network/config';
import React, { memo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { AssetBalance } from '@/types/wallet';
import { formatAssetBalance, formatNativeBalance } from '@/utils/bigint';
import { fiatValueOfNative } from '@/utils/fiatValue';
import { formatCurrency } from '@/utils/formatting';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { normalizeAssetImageUrl } from '@/utils/assetImages';

interface AssetItemProps {
  asset: AssetBalance;
  isNative?: boolean;
  nativePrice?: number;
  /** Shared by every row, so that a row is rendered only when it changes. */
  onPress: (asset: AssetBalance) => void;
}

function AssetItem({
  asset,
  isNative = false,
  nativePrice,
  onPress,
}: AssetItemProps) {
  const currentNetworkConfig = useCurrentNetworkConfig();
  const styles = useThemedStyles(createStyles);
  const networkId = currentNetworkConfig.id;
  const showPera =
    !isNative &&
    asset.assetId > 0 &&
    asset.assetType !== 'arc200' &&
    !!networkCapability(networkId, 'assetMetadata');
  const details = usePeraAssetDetails(networkId, asset.assetId, showPera);
  const tier = showPera ? (details?.tier ?? asset.verificationTier) : undefined;
  const normalizedImageUrl = normalizeAssetImageUrl(
    asset.imageUrl || details?.logoUrl
  );
  const [failedUrl, setFailedUrl] = useState<string>();
  if (failedUrl && failedUrl !== normalizedImageUrl) setFailedUrl(undefined);

  const formatBalance = () => {
    if (isNative) {
      return formatNativeBalance(
        asset.amount,
        currentNetworkConfig.nativeToken
      );
    }
    return formatAssetBalance(asset.amount, asset.decimals);
  };

  const getAssetName = () => {
    if (isNative) return currentNetworkConfig.nativeToken;
    return (
      asset.name || asset.unitName || asset.symbol || `Asset ${asset.assetId}`
    );
  };

  const getAssetSymbol = () => {
    if (isNative) return currentNetworkConfig.nativeToken;
    return asset.symbol || asset.unitName || `${asset.assetId}`;
  };

  const calculateAssetUsdValue = () => {
    if (!asset.usdValue || !asset.amount) return '--';

    const unitPrice = parseFloat(asset.usdValue);
    const amount =
      typeof asset.amount === 'bigint' ? Number(asset.amount) : asset.amount;
    const normalizedBalance = amount / 10 ** asset.decimals;
    const totalUsdValue = normalizedBalance * unitPrice;

    return formatCurrency(totalUsdValue);
  };

  const calculateNativeUsdValue = () => {
    const value = fiatValueOfNative(
      { amount: asset.amount, nativePrice },
      currentNetworkConfig
    );
    return value === null ? null : formatCurrency(value);
  };
  const usdValue = isNative
    ? calculateNativeUsdValue()
    : calculateAssetUsdValue();

  const renderAssetImage = () => {
    // Use network-specific native token image
    if (isNative) {
      return (
        <NativeTokenIcon
          config={currentNetworkConfig}
          style={styles.assetImage}
        />
      );
    }

    if (!normalizedImageUrl || failedUrl === normalizedImageUrl) {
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
        style={styles.assetImage}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={normalizedImageUrl}
        onError={() => setFailedUrl(normalizedImageUrl)}
      />
    );
  };

  const name = (
    <Text style={styles.assetName} numberOfLines={1}>
      {getAssetName()}
    </Text>
  );

  return (
    <TouchableOpacity style={styles.container} onPress={() => onPress(asset)}>
      {renderAssetImage()}
      <View style={styles.assetInfo}>
        {showPera ? (
          <View style={styles.nameRow}>
            {name}
            <PeraVerificationBadge tier={tier} size={14} />
          </View>
        ) : (
          name
        )}
        <Text style={styles.assetSymbol} numberOfLines={1}>
          {getAssetSymbol()}
        </Text>
      </View>
      <View style={styles.balanceColumn}>
        <Text style={styles.assetBalance} numberOfLines={1}>
          {formatBalance()}
        </Text>
        <Text
          style={styles.assetUsdValue}
          numberOfLines={1}
          accessibilityLabel={usdValue === null ? 'Price loading' : undefined}
        >
          {usdValue ?? '—'}
        </Text>
      </View>
    </TouchableOpacity>
  );
}

export default memo(AssetItem);

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      minHeight: 64,
      paddingHorizontal: theme.spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    assetImage: {
      width: 40,
      height: 40,
      borderRadius: 20,
      marginRight: 12,
    },
    placeholderIcon: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: theme.colors.surface,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: 12,
      color: theme.colors.primary,
    },
    assetInfo: {
      flex: 1,
      // Preserve the spoken name before the symbol.
      flexDirection: 'column-reverse',
      gap: 2,
      marginRight: theme.spacing.sm,
    },
    nameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    assetName: {
      flexShrink: 1,
      fontSize: 13,
      color: theme.colors.textMuted,
    },
    assetSymbol: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    balanceColumn: {
      maxWidth: '52%',
      alignItems: 'flex-end',
      gap: 2,
    },
    assetBalance: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      color: theme.colors.text,
      textAlign: 'right',
    },
    assetUsdValue: {
      fontSize: 13,
      color: theme.colors.textMuted,
      textAlign: 'right',
    },
  });
