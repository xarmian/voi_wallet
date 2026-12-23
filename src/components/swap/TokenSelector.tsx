import { columnStyle } from '@/constants/layout';
import {
  getNetworkConfig,
  networkCapability,
  DEFAULT_NETWORK_ID,
} from '@/services/network/config';
/**
 * Token Selector Component
 * Allows users to select tokens for swapping
 */

import { PeraAttribution } from '@/components/pera/PeraAttribution';
import { PeraVerificationBadge } from '@/components/pera/PeraVerificationBadge';
import { usePeraAssetDetails } from '@/hooks/usePeraAssetDetails';
import { useMotion } from '@/hooks/useMotion';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  TextInput,
  StyleSheet,
  TouchableWithoutFeedback,
  Animated,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
} from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '../../contexts/ThemeContext';
import { Theme } from '../../constants/themes';
import { SwapService, SwapToken } from '../../services/swap';
import { NetworkId } from '../../types/network';
import { useWalletStore } from '../../store/walletStore';
import { NetworkService } from '../../services/network';
import { AccountBalance } from '../../types/wallet';
import {
  getTokenImageSource,
  type TokenImageSource,
} from '../../utils/tokenImages';
import { redactError } from '@/utils/logRedaction';
import { unresolvedAssetAmount } from '@/utils/unresolvedAssets';

interface TokenSelectorProps {
  visible: boolean;
  accountId: string;
  networkId?: NetworkId;
  selectedTokenId?: number;
  excludeTokenId?: number;
  /** If true, only show tokens the user owns (for "From" token selection) */
  ownedOnly?: boolean;
  onClose: () => void;
  onSelect: (token: SwapToken) => void;
}

interface TokenWithBalance extends SwapToken {
  balance?: string;
  balanceFormatted?: string;
  usdValue?: string;
}

function TokenRow({
  item,
  isSelected,
  onPress,
  styles,
  theme,
  networkId,
}: {
  item: TokenWithBalance;
  isSelected: boolean;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
  theme: Theme;
  networkId?: NetworkId;
}) {
  const hasBalance = parseFloat(item.balance || '0') > 0;
  const peraEnabled =
    item.id > 0 &&
    !!networkCapability(networkId ?? DEFAULT_NETWORK_ID, 'assetMetadata');
  const details = usePeraAssetDetails(
    networkId ?? DEFAULT_NETWORK_ID,
    item.id,
    peraEnabled
  );
  const imageSource: TokenImageSource = details?.logoUrl
    ? { type: 'uri', uri: details.logoUrl }
    : getTokenImageSource(item, networkId);
  const tier = details?.tier ?? item.verificationTier;

  return (
    <TouchableOpacity
      style={[styles.tokenItem, isSelected && styles.tokenItemSelected]}
      onPress={onPress}
      activeOpacity={0.7}
    >
      {/* Token Icon */}
      <View style={styles.tokenIconContainer}>
        {imageSource ? (
          imageSource.type === 'uri' ? (
            <Image
              source={{ uri: imageSource.uri }}
              style={styles.tokenIcon}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={imageSource.uri}
              placeholder={require('../../../assets/icon.png')}
            />
          ) : (
            <Image source={imageSource.source} style={styles.tokenIcon} />
          )
        ) : (
          <View style={styles.tokenIconPlaceholder}>
            <Text style={styles.tokenIconText}>{item.symbol[0]}</Text>
          </View>
        )}
      </View>

      {/* Token Info */}
      <View style={styles.tokenInfo}>
        <View style={styles.tokenNameRow}>
          <Text style={styles.tokenSymbol}>{item.symbol}</Text>
          {tier !== undefined ? (
            <PeraVerificationBadge tier={tier} size={16} />
          ) : (
            item.verified && (
              <Ionicons
                name="checkmark-circle"
                size={16}
                color={theme.colors.success}
              />
            )
          )}
        </View>
        <Text style={styles.tokenName} numberOfLines={2}>
          {item.name}
        </Text>
        <Text style={styles.tokenId}>ID: {item.id}</Text>
      </View>

      {/* Balance */}
      <View style={styles.balanceContainer}>
        {hasBalance ? (
          <>
            <Text style={styles.balanceAmount}>{item.balanceFormatted}</Text>
            {item.usdValue && parseFloat(item.usdValue) > 0 && (
              <Text style={styles.balanceUsd}>${item.usdValue}</Text>
            )}
          </>
        ) : (
          <Text style={styles.noBalance}>-</Text>
        )}
      </View>

      {/* Selection Indicator */}
      {isSelected && (
        <View style={styles.selectedIndicator}>
          <Ionicons
            name="checkmark"
            size={20}
            color={theme.colors.buttonText}
          />
        </View>
      )}
    </TouchableOpacity>
  );
}

export const TokenSelector: React.FC<TokenSelectorProps> = ({
  visible,
  accountId,
  networkId,
  selectedTokenId,
  excludeTokenId,
  ownedOnly = false,
  onClose,
  onSelect,
}) => {
  const { theme } = useTheme();
  const styles = createStyles(theme);

  const [tokens, setTokens] = useState<TokenWithBalance[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingBalance, setLoadingBalance] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const { reduced } = useMotion();
  const [slideAnim] = useState(new Animated.Value(0));
  // The lock cover hides the Modal without closing it. The entrance follows
  // both, so it plays again after unlock.
  const covered = useCoverPaused();
  const shown = visible && !covered;
  const [networkBalance, setNetworkBalance] = useState<AccountBalance | null>(
    null
  );

  // Monotonic id for the token load: a config change starts a newer load, and
  // only the newest load is allowed to write `tokens` / clear `loading`, so a
  // slow earlier request can't resolve last and overwrite the fresh list.
  const loadTokensRequestRef = useRef(0);

  // Get account address from store
  const accounts = useWalletStore((state) => state.wallet?.accounts);
  const currentAccount = accounts?.find((acc) => acc.id === accountId);

  // Default single-network balance (for VOI)
  const singleNetworkBalance = useWalletStore(
    (state) => state.accountStates[accountId]?.balance
  );

  // Load balance for the specific network when modal opens. Cancellation-guarded
  // so that when the account or network changes mid-fetch, the prior fetch cannot
  // resolve last and write a stale prior-account/prior-network balance into
  // networkBalance (which would then feed a stale token list via loadTokens).
  useEffect(() => {
    let cancelled = false;

    const loadNetworkBalance = async () => {
      if (!visible || !currentAccount?.address) return;

      setLoadingBalance(true);

      try {
        // For non-VOI networks, always fetch directly from NetworkService
        // This ensures we get the proper ASA balance structure
        if (networkId && !getNetworkConfig(networkId).capabilities.arc200) {
          const networkService = NetworkService.getInstance(networkId);
          const balance = await networkService.getAccountBalance(
            currentAccount.address
          );
          if (cancelled) return;
          setNetworkBalance(balance);
        } else {
          // For VOI network, use the store balance
          if (cancelled) return;
          setNetworkBalance(singleNetworkBalance || null);
        }
      } catch (error) {
        console.error('Error loading network balance:', redactError(error));
        if (!cancelled) setNetworkBalance(singleNetworkBalance || null);
      } finally {
        if (!cancelled) setLoadingBalance(false);
      }
    };

    loadNetworkBalance();

    return () => {
      cancelled = true;
    };
  }, [visible, currentAccount?.address, networkId, singleNetworkBalance]);

  // Use network-specific balance or fallback to single network balance
  const accountBalance = networkBalance || singleNetworkBalance;

  // Clear the search box the moment the modal transitions to hidden by
  // adjusting state during render off the tracked previous visibility — the
  // React-canonical replacement for the old clear-in-effect. Clears at the same
  // logical moment the effect did, without the extra post-paint render pass.
  // The open/close animation stays in the effect below (imperative).
  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (!visible) {
      setSearchQuery('');
    }
  }

  useEffect(() => {
    if (shown) {
      Animated.spring(slideAnim, {
        toValue: 1,
        useNativeDriver: true,
        tension: 65,
        friction: 11,
      }).start();
    } else {
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }).start();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open/close animation keyed on shown; slideAnim is a stable Animated ref that never changes identity.
  }, [shown]);

  // Load tokens when the modal opens, the balance arrives, OR the config that
  // shapes the list changes while the modal stays open (TASK-246 bug fix):
  // networkId picks the token universe/provider, excludeTokenId hides the paired
  // token, and ownedOnly filters to held tokens — a change to any of these must
  // rebuild the list. loadTokens is intentionally omitted: it is a plain
  // render-scope function (new identity every render) read at the current commit,
  // so listing it would re-fire the load on every render. All listed deps are
  // props / derived-stable values that do not change as a result of the load, so
  // there is no reload loop.
  useEffect(() => {
    if (visible && accountBalance) {
      loadTokens();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on visible + the config that shapes the list (accountBalance, networkId, excludeTokenId, ownedOnly); loadTokens is a plain render-scope function read at the current commit and omitted on purpose so its per-render identity can't retrigger the load.
  }, [visible, accountBalance, networkId, excludeTokenId, ownedOnly]);

  const loadTokens = async () => {
    const requestId = ++loadTokensRequestRef.current;
    setLoading(true);
    try {
      const provider = SwapService.getProvider(networkId);
      const availableTokens = await provider.getTokens();

      // Enrich tokens with user balances
      const tokensWithBalances =
        await enrichTokensWithBalances(availableTokens);

      // Filter out excluded token
      let filteredTokens = excludeTokenId
        ? tokensWithBalances.filter((t) => t.id !== excludeTokenId)
        : tokensWithBalances;

      // If ownedOnly, filter to only tokens with balance > 0
      if (ownedOnly) {
        filteredTokens = filteredTokens.filter(
          (t) => parseFloat(t.balance || '0') > 0
        );
      }

      // Determine special token IDs based on network
      // VOI network: VOI (0) first, aUSDC (302190) second
      // Algorand: ALGO (0) first, USDC (31566704) second
      const nativeTokenId = 0;
      const stablecoinId = getNetworkConfig(networkId ?? DEFAULT_NETWORK_ID)
        .capabilities.swap?.defaultOutputAssetId;

      // Custom sort: Native token first, stablecoin second, then by balance, then alphabetically
      const sorted = filteredTokens.sort((a, b) => {
        const aId = a.id;
        const bId = b.id;

        // Native token always first
        if (aId === nativeTokenId) return -1;
        if (bId === nativeTokenId) return 1;

        // Stablecoin always second
        if (aId === stablecoinId) return -1;
        if (bId === stablecoinId) return 1;

        // For remaining tokens, sort by balance first, then alphabetically
        const balanceA = parseFloat(a.balance || '0');
        const balanceB = parseFloat(b.balance || '0');

        if (balanceA > 0 && balanceB === 0) return -1;
        if (balanceA === 0 && balanceB > 0) return 1;
        if (balanceA > 0 && balanceB > 0) return balanceB - balanceA;

        // Both zero balance - sort alphabetically
        return a.symbol.localeCompare(b.symbol);
      });

      // A newer config load has superseded this one — don't overwrite its list.
      if (requestId !== loadTokensRequestRef.current) return;
      setTokens(sorted);
    } catch (error) {
      console.error('Error loading tokens:', error);
    } finally {
      // Only the newest load owns the spinner, so a bailed stale load can't flip
      // loading off under the newer one.
      if (requestId === loadTokensRequestRef.current) {
        setLoading(false);
      }
    }
  };

  const enrichTokensWithBalances = async (
    tokens: SwapToken[]
  ): Promise<TokenWithBalance[]> => {
    return Promise.all(
      tokens.map(async (token) => {
        try {
          const tokenId = token.id;

          // For native token (VOI/ALGO - id 0)
          if (tokenId === 0) {
            const nativeBalance = accountBalance?.amount
              ? String(accountBalance.amount)
              : '0';
            const balanceValue = parseFloat(nativeBalance) / Math.pow(10, 6);

            // Calculate USD value from balance and price
            const nativePrice = accountBalance?.nativePrice || 0;
            const nativeUsdValue =
              nativePrice > 0
                ? (balanceValue * nativePrice).toFixed(2)
                : undefined;

            return {
              ...token,
              balance: nativeBalance,
              balanceFormatted: balanceValue.toLocaleString(undefined, {
                minimumFractionDigits: 0,
                maximumFractionDigits: 6,
              }),
              usdValue: nativeUsdValue,
            };
          }

          // For ASA and ARC-200 tokens - check if user has balance
          if (accountBalance?.assets && Array.isArray(accountBalance.assets)) {
            // Check for ASA tokens first (using assetId)
            const asaAsset = accountBalance.assets.find(
              (asset) => asset.assetId === tokenId && asset.assetType === 'asa'
            );

            // One whose details are still loading has an amount but no price.
            const asaAmount =
              asaAsset?.amount ??
              unresolvedAssetAmount(accountBalance, tokenId);

            if (asaAmount !== undefined) {
              const balanceValue =
                parseFloat(asaAmount.toString()) / Math.pow(10, token.decimals);

              // Format USD value
              const assetUsdValue = asaAsset?.usdValue
                ? parseFloat(asaAsset.usdValue).toFixed(2)
                : undefined;

              return {
                ...token,
                balance: asaAmount.toString(),
                balanceFormatted: balanceValue.toLocaleString(undefined, {
                  minimumFractionDigits: 0,
                  maximumFractionDigits: Math.min(token.decimals, 6),
                }),
                usdValue: assetUsdValue,
              };
            }

            // Check for ARC-200 tokens (using contractId)
            const arc200Asset = accountBalance.assets.find(
              (asset) =>
                asset.contractId === tokenId && asset.assetType === 'arc200'
            );

            if (arc200Asset) {
              const balanceValue =
                parseFloat(arc200Asset.amount.toString()) /
                Math.pow(10, token.decimals);

              // Format USD value
              const assetUsdValue = arc200Asset.usdValue
                ? parseFloat(arc200Asset.usdValue).toFixed(2)
                : undefined;

              return {
                ...token,
                balance: arc200Asset.amount.toString(),
                balanceFormatted: balanceValue.toLocaleString(undefined, {
                  minimumFractionDigits: 0,
                  maximumFractionDigits: Math.min(token.decimals, 6),
                }),
                usdValue: assetUsdValue,
              };
            }
          }

          // No balance
          return {
            ...token,
            balance: '0',
            balanceFormatted: '0',
          };
        } catch (error) {
          console.error(
            `Error getting balance for token ${token.symbol}:`,
            redactError(error)
          );
          return {
            ...token,
            balance: '0',
            balanceFormatted: '0',
          };
        }
      })
    );
  };

  const filteredTokens = useMemo(() => {
    if (!searchQuery.trim()) return tokens;

    const query = searchQuery.toLowerCase();
    return tokens.filter(
      (token) =>
        token.symbol.toLowerCase().includes(query) ||
        token.name.toLowerCase().includes(query) ||
        token.id.toString().includes(query)
    );
  }, [tokens, searchQuery]);

  const handleSelectToken = (token: SwapToken) => {
    Keyboard.dismiss();
    onSelect(token);
    onClose();
  };

  const renderTokenItem = ({ item }: { item: TokenWithBalance }) => (
    <TokenRow
      item={item}
      isSelected={item.id === selectedTokenId}
      onPress={() => handleSelectToken(item)}
      styles={styles}
      theme={theme}
      networkId={networkId}
    />
  );

  const translateY = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [600, 0],
  });

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.keyboardView}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <TouchableWithoutFeedback onPress={onClose} accessible={false}>
          <View style={styles.overlay}>
            <TouchableWithoutFeedback
              onPress={Keyboard.dismiss}
              accessible={false}
            >
              <Animated.View
                style={[
                  styles.modalContainer,
                  !reduced && { transform: [{ translateY }] },
                ]}
              >
                {/* Header */}
                <View style={styles.header}>
                  <Text style={styles.title}>
                    {ownedOnly ? 'Select Token to Swap' : 'Select Token'}
                  </Text>
                  <TouchableOpacity
                    onPress={onClose}
                    style={styles.closeButton}
                    accessibilityRole="button"
                    accessibilityLabel="Close"
                  >
                    <Ionicons
                      name="close"
                      size={24}
                      color={theme.colors.text}
                    />
                  </TouchableOpacity>
                </View>

                {/* Search */}
                <View style={styles.searchContainer}>
                  <Ionicons
                    name="search"
                    size={20}
                    color={theme.colors.textMuted}
                    style={styles.searchIcon}
                  />
                  <TextInput
                    style={styles.searchInput}
                    placeholder="Search by name, symbol, or ID..."
                    placeholderTextColor={theme.colors.textMuted}
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="search"
                  />
                  {searchQuery.length > 0 && (
                    <TouchableOpacity
                      onPress={() => setSearchQuery('')}
                      accessibilityRole="button"
                      accessibilityLabel="Clear search"
                      style={styles.closeButton}
                    >
                      <Ionicons
                        name="close-circle"
                        size={20}
                        color={theme.colors.textMuted}
                      />
                    </TouchableOpacity>
                  )}
                </View>

                {/* Token List */}
                {loading || loadingBalance ? (
                  <View style={styles.loadingContainer}>
                    <ActivityIndicator
                      size="large"
                      color={theme.colors.primary}
                    />
                    <Text style={styles.loadingText}>
                      {loadingBalance
                        ? 'Loading balances...'
                        : 'Loading tokens...'}
                    </Text>
                  </View>
                ) : filteredTokens.length === 0 ? (
                  <View style={styles.emptyContainer}>
                    <View style={styles.emptyIcon}>
                      <Ionicons
                        name="search"
                        size={32}
                        color={theme.colors.primaryDark}
                      />
                    </View>
                    <Text style={styles.emptyText}>No tokens found</Text>
                    <Text style={styles.emptySubtext}>
                      {searchQuery
                        ? 'Try a different search term'
                        : ownedOnly
                          ? "You don't have any tokens to swap"
                          : 'No swappable tokens available'}
                    </Text>
                  </View>
                ) : (
                  <FlatList
                    style={styles.tokenList}
                    data={filteredTokens}
                    // Rows fetch Pera details when rendered: keep the
                    // pre-rendered window near the screen.
                    windowSize={5}
                    ListFooterComponent={
                      networkCapability(
                        networkId ?? DEFAULT_NETWORK_ID,
                        'assetMetadata'
                      ) ? (
                        <PeraAttribution />
                      ) : undefined
                    }
                    renderItem={renderTokenItem}
                    keyExtractor={(item) => item.id.toString()}
                    contentContainerStyle={styles.listContent}
                    showsVerticalScrollIndicator={false}
                    ItemSeparatorComponent={() => (
                      <View style={styles.separator} />
                    )}
                    keyboardShouldPersistTaps="handled"
                  />
                )}
              </Animated.View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </KeyboardAvoidingView>
    </AppModal>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    keyboardView: {
      flex: 1,
    },
    overlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'flex-end',
    },
    modalContainer: {
      ...columnStyle,
      backgroundColor: theme.colors.modalBackground,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.lg,
      paddingBottom: theme.spacing.xxl,
      height: '80%',
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      ...theme.shadows.lg,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading2,
      flexShrink: 1,
      color: theme.colors.text,
    },
    closeButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.surfaceAlt,
      borderRadius: theme.borderRadius.pill,
    },
    searchContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.surfaceAlt,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.md,
      marginBottom: theme.spacing.md,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.inputBorder,
    },
    searchIcon: {
      marginRight: theme.spacing.sm,
    },
    searchInput: {
      minHeight: 44,
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      paddingVertical: theme.spacing.sm,
    },
    loadingContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.xxl,
      gap: theme.spacing.md,
    },
    loadingText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    emptyContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.xxl,
      gap: theme.spacing.sm,
    },
    emptyIcon: {
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.lg,
      width: 64,
      height: 64,
      backgroundColor: theme.colors.primaryLight,
    },
    emptyText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.md,
    },
    emptySubtext: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    tokenList: {
      backgroundColor: theme.colors.surfaceAlt,
      borderRadius: theme.borderRadius.lg,
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      flex: 1,
    },
    listContent: {
      paddingBottom: theme.spacing.md,
    },
    tokenItem: {
      flexWrap: 'wrap',
      paddingHorizontal: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    tokenItemSelected: { backgroundColor: theme.colors.primaryLight },
    tokenIconContainer: {
      width: 40,
      height: 40,
    },
    tokenIcon: {
      width: 40,
      height: 40,
      borderRadius: 20,
    },
    tokenIconPlaceholder: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: `${theme.colors.primary}20`,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tokenIconText: {
      fontSize: 18,
      fontWeight: '700',
      color: theme.colors.primaryDark,
    },
    tokenInfo: { flexGrow: 1, flexBasis: 112, gap: 2 },
    tokenNameRow: {
      flexWrap: 'wrap',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    tokenSymbol: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    tokenName: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    tokenId: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    balanceContainer: {
      flexShrink: 1,
      marginLeft: 'auto',
      alignItems: 'flex-end',
      gap: 2,
    },
    balanceAmount: {
      textAlign: 'right',
      fontVariant: ['tabular-nums'],
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    balanceUsd: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    noBalance: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    selectedIndicator: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: theme.colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: theme.spacing.sm,
    },
    separator: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.colors.border,
      marginLeft: 56,
    },
  });
