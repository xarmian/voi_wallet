import NativeTokenIcon from '@/components/common/NativeTokenIcon';
import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  FlatList,
  Modal,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  type ImageStyle,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { NetworkId } from '@/types/network';
import { getNetworkConfig } from '@/services/network/config';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { formatAssetBalance } from '@/utils/bigint';
import { normalizeAssetImageUrl } from '@/utils/assetImages';
import { BlurredContainer } from '@/components/common/BlurredContainer';
import {
  customNetworkTagColor,
  networkMark,
} from '@/components/network/NetworkBadge';

interface AssetOption {
  networkId: NetworkId;
  assetId: number;
  balance: bigint;
  decimals: number;
  symbol: string;
  name: string;
  imageUrl?: string;
}

interface NetworkAssetSelectorProps {
  tokenName: string; // e.g., "USDC" - the general token name
  options: AssetOption[];
  selectedAssetId?: number;
  selectedNetworkId?: NetworkId;
  onSelect: (networkId: NetworkId, assetId: number) => void;
  disabled?: boolean;
}

/**
 * The options whose symbol, name or asset id contains the query, ignoring
 * case, in their original order. An empty query keeps them all.
 */
function filterAssetOptions(
  options: AssetOption[],
  query: string
): AssetOption[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return options;
  return options.filter(
    (option) =>
      option.symbol.toLowerCase().includes(needle) ||
      option.name.toLowerCase().includes(needle) ||
      String(option.assetId).includes(needle)
  );
}

type Styles = ReturnType<typeof createStyles>;

/**
 * An asset's image: the network's native token image for asset 0, otherwise
 * the asset's own image, with a generic mark when it has none or it fails to
 * load. Each icon keeps its own load-failure state.
 */
function AssetIcon({
  option,
  styles,
  imageStyle,
  placeholderStyle,
  placeholderIconSize,
}: {
  option: AssetOption;
  styles: Styles;
  imageStyle: StyleProp<ImageStyle>;
  placeholderStyle: StyleProp<ViewStyle>;
  placeholderIconSize: number;
}) {
  const [imageError, setImageError] = useState(false);

  if (option.assetId === 0) {
    return (
      <NativeTokenIcon
        config={getNetworkConfig(option.networkId)}
        style={imageStyle}
      />
    );
  }

  const normalizedImageUrl = normalizeAssetImageUrl(option.imageUrl);

  if (!normalizedImageUrl || imageError) {
    return (
      <View style={placeholderStyle}>
        <Ionicons
          name="disc"
          size={placeholderIconSize}
          color={styles.singleOptionPlaceholder.color}
        />
      </View>
    );
  }

  return (
    <Image
      source={{ uri: normalizedImageUrl }}
      style={imageStyle}
      contentFit="cover"
      cachePolicy="memory-disk"
      recyclingKey={normalizedImageUrl}
      onError={() => setImageError(true)}
    />
  );
}

export default function NetworkAssetSelector({
  tokenName,
  options,
  selectedAssetId,
  selectedNetworkId,
  onSelect,
  disabled = false,
}: NetworkAssetSelectorProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const matchingOptions = useMemo(
    () => filterAssetOptions(options, query),
    [options, query]
  );

  if (options.length === 0) {
    return null;
  }

  // The chip names the asset's network (never its native token, which would
  // read as the asset itself on a USDC card), and marks a test network
  // TESTNET and a custom one UNVERIFIED.
  const renderNetworkMark = (networkId: NetworkId) => {
    const kind = getNetworkConfig(networkId).kind;
    const mark = networkMark(kind);
    return mark ? (
      <Text
        style={[
          styles.testnetMark,
          kind === 'custom' ? styles.customMark : { color: mark.color },
        ]}
      >
        {mark.label}
      </Text>
    ) : null;
  };

  // If only one option, show enhanced card
  if (options.length === 1) {
    const option = options[0];
    const config = getNetworkConfig(option.networkId);

    return (
      <BlurredContainer
        variant="light"
        borderRadius={styles.singleOptionCard.borderRadius}
        style={styles.singleOptionCard}
      >
        <AssetIcon
          option={option}
          styles={styles}
          imageStyle={styles.singleOptionImage}
          placeholderStyle={styles.singleOptionPlaceholder}
          placeholderIconSize={24}
        />
        <View style={styles.singleOptionContent}>
          <View style={styles.singleOptionHeader}>
            <Text style={styles.singleOptionName}>{option.name}</Text>
            <View style={styles.singleOptionNetworkBadge}>
              <View
                style={[styles.networkDot, { backgroundColor: config.color }]}
              />
              <Text style={styles.singleOptionNetworkName}>
                {config.shortName}
              </Text>
              {renderNetworkMark(option.networkId)}
            </View>
          </View>
          <View style={styles.singleOptionBalanceRow}>
            <Text style={styles.singleOptionSymbol}>{option.symbol}</Text>
            <Text style={styles.singleOptionBalance}>
              {formatAssetBalance(option.balance, option.decimals)}{' '}
              {option.symbol}
            </Text>
          </View>
          {option.assetId !== 0 && (
            <Text style={styles.singleOptionAssetId}>ID: {option.assetId}</Text>
          )}
        </View>
      </BlurredContainer>
    );
  }

  // The selection is shown whatever opened Send: a token preselected from an
  // asset page or a link is never off screen in a list.
  const selected = options.find(
    (option) =>
      option.assetId === selectedAssetId &&
      option.networkId === selectedNetworkId
  );
  const selectedConfig = selected
    ? getNetworkConfig(selected.networkId)
    : undefined;

  const openPicker = () => {
    if (disabled) return;
    setQuery('');
    setPickerOpen(true);
  };
  const closePicker = () => {
    Keyboard.dismiss();
    setPickerOpen(false);
  };
  const choose = (option: AssetOption) => {
    if (disabled) return;
    closePicker();
    onSelect(option.networkId, option.assetId);
  };

  // The balance shares the symbol's line and is never cut with an ellipsis: the
  // symbol gives way to it, and a balance too wide for the line on its own
  // scales down instead.
  const renderBalance = (balance: string) => (
    <Text
      style={styles.rowBalance}
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.6}
    >
      {balance}
    </Text>
  );

  const renderPickerRow = ({ item }: { item: AssetOption }) => {
    const isSelected =
      item.assetId === selectedAssetId && item.networkId === selectedNetworkId;
    const balance = formatAssetBalance(item.balance, item.decimals);
    return (
      <TouchableOpacity
        onPress={() => choose(item)}
        activeOpacity={0.7}
        style={[styles.pickerRow, isSelected && styles.pickerRowSelected]}
        accessibilityRole="radio"
        accessibilityLabel={`${item.symbol}, ${item.name}, balance ${balance}`}
        // A radio reports its chosen state through `checked`.
        accessibilityState={{ checked: isSelected }}
      >
        <AssetIcon
          option={item}
          styles={styles}
          imageStyle={styles.rowImage}
          placeholderStyle={styles.rowPlaceholder}
          placeholderIconSize={20}
        />
        <View style={styles.rowText}>
          <View style={styles.rowTitleLine}>
            <Text
              style={styles.rowSymbol}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {item.symbol}
            </Text>
            {renderBalance(balance)}
          </View>
          <View style={styles.rowNameLine}>
            <Text style={styles.rowName} numberOfLines={1} ellipsizeMode="tail">
              {item.name}
            </Text>
            {item.assetId !== 0 && (
              <Text style={styles.rowAssetId} numberOfLines={1}>
                {`ID ${item.assetId}`}
              </Text>
            )}
          </View>
        </View>
        <View style={styles.checkSlot}>
          {isSelected && (
            <Ionicons
              name="checkmark-circle"
              size={22}
              color={theme.colors.primary}
            />
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.container}>
      <Text style={styles.label}>Select Asset</Text>
      <TouchableOpacity
        onPress={openPicker}
        disabled={disabled}
        activeOpacity={0.7}
        style={disabled ? styles.cardDisabled : undefined}
        accessibilityRole="button"
        accessibilityLabel={
          selected
            ? `${selected.symbol}, ${selected.name}, change token`
            : 'No token selected, change token'
        }
        accessibilityState={{ disabled }}
      >
        <BlurredContainer
          variant="light"
          borderRadius={styles.selectedRow.borderRadius}
          style={styles.selectedRow}
        >
          {selected ? (
            <AssetIcon
              // A new selection starts without the previous image's failure.
              key={`${selected.networkId}-${selected.assetId}`}
              option={selected}
              styles={styles}
              imageStyle={styles.rowImage}
              placeholderStyle={styles.rowPlaceholder}
              placeholderIconSize={20}
            />
          ) : (
            <View style={styles.rowPlaceholder}>
              <Ionicons
                name="disc"
                size={20}
                color={styles.singleOptionPlaceholder.color}
              />
            </View>
          )}
          <View style={styles.rowText}>
            {selected && selectedConfig ? (
              <>
                <View style={styles.rowTitleLine}>
                  <Text
                    style={styles.rowSymbol}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                  >
                    {selected.symbol}
                  </Text>
                  <View style={styles.rowNetworkChip}>
                    <View
                      style={[
                        styles.networkDot,
                        { backgroundColor: selectedConfig.color },
                      ]}
                    />
                    <Text style={styles.singleOptionNetworkName}>
                      {selectedConfig.shortName}
                    </Text>
                    {renderNetworkMark(selected.networkId)}
                  </View>
                  {renderBalance(
                    formatAssetBalance(selected.balance, selected.decimals)
                  )}
                </View>
                <View style={styles.rowNameLine}>
                  <Text
                    style={styles.rowName}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                  >
                    {selected.name}
                  </Text>
                  {selected.assetId !== 0 && (
                    <Text style={styles.rowAssetId} numberOfLines={1}>
                      {`ID ${selected.assetId}`}
                    </Text>
                  )}
                </View>
              </>
            ) : (
              <Text style={styles.rowSymbol} numberOfLines={1}>
                Choose a token
              </Text>
            )}
          </View>
          <Ionicons
            name="chevron-down"
            size={20}
            color={theme.colors.textSecondary}
          />
        </BlurredContainer>
      </TouchableOpacity>

      <Modal
        visible={pickerOpen}
        transparent
        animationType="fade"
        onRequestClose={closePicker}
      >
        <KeyboardAvoidingView
          style={styles.keyboardView}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.overlay}>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={closePicker}
              accessible={false}
            />
            <View style={styles.sheet}>
              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle}>Select Token</Text>
                <TouchableOpacity
                  onPress={closePicker}
                  style={styles.closeButton}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  accessibilityRole="button"
                  accessibilityLabel="Close"
                >
                  <Ionicons name="close" size={24} color={theme.colors.text} />
                </TouchableOpacity>
              </View>

              <View style={styles.searchContainer}>
                <Ionicons
                  name="search"
                  size={20}
                  color={theme.colors.textMuted}
                  style={styles.searchIcon}
                />
                <TextInput
                  style={styles.searchInput}
                  placeholder="Search by symbol, name or ID"
                  placeholderTextColor={theme.colors.textMuted}
                  value={query}
                  onChangeText={setQuery}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  accessibilityLabel="Search tokens"
                />
                {query.length > 0 && (
                  <TouchableOpacity
                    onPress={() => setQuery('')}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    accessibilityRole="button"
                    accessibilityLabel="Clear search"
                  >
                    <Ionicons
                      name="close-circle"
                      size={20}
                      color={theme.colors.textMuted}
                    />
                  </TouchableOpacity>
                )}
              </View>

              {matchingOptions.length === 0 ? (
                <View style={styles.emptyContainer}>
                  <Text style={styles.emptyText}>No tokens match</Text>
                </View>
              ) : (
                <FlatList
                  style={styles.pickerList}
                  data={matchingOptions}
                  renderItem={renderPickerRow}
                  keyExtractor={(item) => `${item.networkId}-${item.assetId}`}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  ItemSeparatorComponent={() => (
                    <View style={styles.separator} />
                  )}
                />
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      marginBottom: theme.spacing.lg,
    },
    label: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      // Text shadow for readability over NFT backgrounds
      textShadowColor:
        theme.mode === 'dark'
          ? 'rgba(0, 0, 0, 0.8)'
          : 'rgba(255, 255, 255, 0.9)',
      textShadowOffset: { width: 0, height: 0 },
      textShadowRadius: 10,
    },
    cardDisabled: {
      opacity: 0.5,
    },
    networkDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    // The selected-token row
    selectedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.borderRadius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      minHeight: 64,
      gap: theme.spacing.md,
    },
    rowImage: {
      width: 40,
      height: 40,
      borderRadius: 20,
    },
    rowPlaceholder: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor:
        theme.mode === 'dark'
          ? 'rgba(255, 255, 255, 0.12)'
          : 'rgba(255, 255, 255, 0.6)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    rowText: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    rowTitleLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    rowSymbol: {
      flexShrink: 1,
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    rowNetworkChip: {
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 0,
      gap: theme.spacing.xs,
      backgroundColor:
        theme.mode === 'dark'
          ? 'rgba(255, 255, 255, 0.12)'
          : 'rgba(255, 255, 255, 0.6)',
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.sm,
    },
    rowNameLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    rowName: {
      flexShrink: 1,
      fontSize: 13,
      color: theme.colors.textSecondary,
    },
    rowAssetId: {
      flexShrink: 0,
      fontSize: 11,
      color: theme.colors.textMuted,
    },
    // Right-aligned on the symbol's line; it keeps its width for the symbol,
    // and is never wider than the line (it scales down instead).
    rowBalance: {
      flexShrink: 0,
      marginLeft: 'auto',
      fontSize: 15,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'right',
    },
    // The picker
    keyboardView: {
      flex: 1,
    },
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0, 0, 0, 0.5)',
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: theme.colors.modalBackground,
      borderTopLeftRadius: theme.borderRadius.xl,
      borderTopRightRadius: theme.borderRadius.xl,
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.lg,
      paddingBottom: theme.spacing.xxl,
      height: '80%',
      borderTopWidth: 1,
      borderLeftWidth: 1,
      borderRightWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    sheetHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    sheetTitle: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
    },
    closeButton: {
      padding: theme.spacing.xs,
    },
    searchContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.glass.light.backgroundColor,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.md,
      marginBottom: theme.spacing.md,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    searchIcon: {
      marginRight: theme.spacing.sm,
    },
    searchInput: {
      flex: 1,
      fontSize: 16,
      color: theme.colors.text,
      paddingVertical: theme.spacing.sm,
    },
    pickerList: {
      flex: 1,
    },
    pickerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      gap: theme.spacing.md,
    },
    pickerRowSelected: {
      backgroundColor: `${theme.colors.primary}14`,
    },
    checkSlot: {
      width: 22,
      alignItems: 'center',
    },
    separator: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.colors.border,
      marginLeft: 56 + theme.spacing.sm,
    },
    emptyContainer: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: theme.spacing.xxl,
    },
    emptyText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.textSecondary,
    },
    // Single option card styles
    singleOptionCard: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.lg,
      gap: theme.spacing.md,
    },
    singleOptionImage: {
      width: 48,
      height: 48,
      borderRadius: 24,
    },
    singleOptionPlaceholder: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor:
        theme.mode === 'dark'
          ? 'rgba(255, 255, 255, 0.12)'
          : 'rgba(255, 255, 255, 0.6)',
      justifyContent: 'center',
      alignItems: 'center',
      color: theme.colors.primary,
    },
    singleOptionContent: {
      flex: 1,
    },
    singleOptionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.xs,
    },
    singleOptionName: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      flex: 1,
    },
    singleOptionNetworkBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      backgroundColor:
        theme.mode === 'dark'
          ? 'rgba(255, 255, 255, 0.12)'
          : 'rgba(255, 255, 255, 0.6)',
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 4,
      borderRadius: theme.borderRadius.sm,
    },
    singleOptionNetworkName: {
      fontSize: 10,
      fontWeight: '600',
      color: theme.colors.textSecondary,
    },
    testnetMark: {
      fontSize: 10,
      fontWeight: '700',
    },
    // UNVERIFIED follows the theme, as the network badge's does.
    customMark: {
      color: customNetworkTagColor(theme),
    },
    singleOptionBalanceRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 4,
    },
    singleOptionSymbol: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    singleOptionBalance: {
      fontSize: 16,
      fontWeight: 'bold',
      color: theme.colors.text,
    },
    singleOptionAssetId: {
      fontSize: 10,
      color: theme.colors.textMuted,
    },
  });
