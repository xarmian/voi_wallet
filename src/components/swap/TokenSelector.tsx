import { columnStyle } from '@/constants/layout';
import {
  networkCapability,
  DEFAULT_NETWORK_ID,
} from '@/services/network/config';
import { getActiveNetworkId } from '@/services/network/activeNetwork';
/**
 * Token Selector Component
 * Allows users to select tokens for swapping
 */

import { PeraAttribution } from '@/components/pera/PeraAttribution';
import { PeraVerificationBadge } from '@/components/pera/PeraVerificationBadge';
import { usePeraAssetDetails } from '@/hooks/usePeraAssetDetails';
import { useMotion } from '@/hooks/useMotion';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import React, {
  useCallback,
  useState,
  useEffect,
  useMemo,
  useRef,
} from 'react';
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
import { ErrorStateView } from '@/components/common/ErrorStateView';
import { StatusRegion } from '@/components/common/StatusRegion';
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
import { getUserFacingMessage } from '@/utils/errorMapping';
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

/** The provider's tokens, with the network they belong to. */
interface TokenCatalog {
  networkId: NetworkId;
  tokens: SwapToken[];
}

/** Why the provider's tokens could not be loaded, with their network. */
interface CatalogFailure {
  networkId: NetworkId;
  error: unknown;
}

/** A fetched balance, with whose it is. Null when the fetch failed. */
interface FetchedBalance {
  address: string;
  networkId: NetworkId;
  balance: AccountBalance | null;
  /** Why the fetch failed; dropped as soon as another one is due. */
  failure: { error: unknown } | null;
}

const LIST_LOAD_FAILED = "We couldn't load the token list.";
const BALANCE_LOAD_FAILED = "We couldn't load this account's balance.";

/**
 * Runs `reset` in the render in which `key` changes, before anything of that
 * render is shown. An effect would leave one frame with the old state.
 */
function useResetOnChange(key: string, reset: () => void) {
  const [prevKey, setPrevKey] = useState(key);
  if (key !== prevKey) {
    setPrevKey(key);
    reset();
  }
}

function enrichTokensWithBalances(
  tokens: SwapToken[],
  accountBalance: AccountBalance
): TokenWithBalance[] {
  return tokens.map((token) => {
    try {
      const tokenId = token.id;

      // For native token (VOI/ALGO - id 0)
      if (tokenId === 0) {
        const nativeBalance = accountBalance.amount
          ? String(accountBalance.amount)
          : '0';
        const balanceValue = parseFloat(nativeBalance) / Math.pow(10, 6);

        // Calculate USD value from balance and price
        const nativePrice = accountBalance.nativePrice || 0;
        const nativeUsdValue =
          nativePrice > 0 ? (balanceValue * nativePrice).toFixed(2) : undefined;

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
      if (accountBalance.assets && Array.isArray(accountBalance.assets)) {
        // Check for ASA tokens first (using assetId)
        const asaAsset = accountBalance.assets.find(
          (asset) => asset.assetId === tokenId && asset.assetType === 'asa'
        );

        // One whose details are still loading has an amount but no price.
        const asaAmount =
          asaAsset?.amount ?? unresolvedAssetAmount(accountBalance, tokenId);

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
  });
}

function buildTokenRows(
  tokens: SwapToken[],
  accountBalance: AccountBalance,
  networkId: NetworkId | undefined,
  excludeTokenId: number | undefined,
  ownedOnly: boolean
): TokenWithBalance[] {
  // A new array: the provider may return its own cached one, and the sort below
  // is in place.
  const tokensWithBalances = enrichTokensWithBalances(tokens, accountBalance);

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
  const stablecoinId = networkCapability(
    networkId ?? DEFAULT_NETWORK_ID,
    'swap'
  )?.defaultOutputAssetId;

  // Custom sort: Native token first, stablecoin second, then by balance, then alphabetically
  return filteredTokens.sort((a, b) => {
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

  const [catalog, setCatalog] = useState<TokenCatalog | null>(null);
  const [catalogFailure, setCatalogFailure] = useState<CatalogFailure | null>(
    null
  );
  // Raised by Retry, to load again.
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [balanceAttempt, setBalanceAttempt] = useState(0);
  const [loadingBalance, setLoadingBalance] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const { reduced } = useMotion();
  const [slideAnim] = useState(new Animated.Value(0));
  // The lock cover hides the Modal without closing it. The entrance follows
  // both, so it plays again after unlock.
  const covered = useCoverPaused();
  const shown = visible && !covered;
  const [fetchedBalance, setFetchedBalance] = useState<FetchedBalance | null>(
    null
  );

  // Only the newest load may write the catalog, so a slow earlier request can't
  // resolve last and overwrite the fresh list.
  const loadTokensRequestRef = useRef(0);

  // Get account address from store
  const accounts = useWalletStore((state) => state.wallet?.accounts);
  const address = accounts?.find((acc) => acc.id === accountId)?.address;

  // Default single-network balance (for VOI)
  const singleNetworkBalance = useWalletStore(
    (state) => state.accountStates[accountId]?.balance
  );

  const storeBalanceError = useWalletStore(
    (state) => state.accountStates[accountId]?.balanceError
  );
  const isStoreBalanceLoading = useWalletStore(
    (state) => state.accountStates[accountId]?.isBalanceLoading
  );
  const loadAccountBalance = useWalletStore(
    (state) => state.loadAccountBalance
  );

  // The store balance lacks the proper ASA structure for the other networks, so
  // theirs is fetched.
  const usesStoreBalance =
    !networkId || !!networkCapability(networkId, 'arc200');

  const needsStoreBalance = usesStoreBalance && !singleNetworkBalance;
  // The store keeps the error of an earlier load until the next one is under
  // way, so its error counts only once the load asked for here has ended.
  const [storeLoadEnded, setStoreLoadEnded] = useState(false);
  const storeLoadRequestRef = useRef(0);
  const awaitStoreLoad = useCallback(async (load: Promise<void>) => {
    const requestId = ++storeLoadRequestRef.current;
    await load;
    if (requestId === storeLoadRequestRef.current) setStoreLoadEnded(true);
  }, []);

  useResetOnChange(
    `${visible}:${accountId}:${address}:${needsStoreBalance}`,
    () => setStoreLoadEnded(false)
  );
  // Keyed on what is missing, not on the error, so a failure starts no loop.
  useEffect(() => {
    if (!visible || !address || !needsStoreBalance) return;
    void awaitStoreLoad(loadAccountBalance(accountId));
  }, [
    visible,
    accountId,
    address,
    needsStoreBalance,
    loadAccountBalance,
    awaitStoreLoad,
  ]);

  // A new store balance is the signal that a balance moved, so it fetches again.
  // Cancellation-guarded: a fetch for an earlier account, network or store
  // balance never writes.
  useEffect(() => {
    if (!visible || !address || !networkId || usesStoreBalance) return;
    let cancelled = false;

    const loadNetworkBalance = async () => {
      setLoadingBalance(true);
      let balance: AccountBalance | null = null;
      let failure: FetchedBalance['failure'] = null;
      try {
        balance =
          await NetworkService.getInstance(networkId).getAccountBalance(
            address
          );
      } catch (error) {
        console.error('Error loading network balance:', redactError(error));
        failure = { error };
      }
      if (cancelled) return;
      setFetchedBalance({ address, networkId, balance, failure });
      setLoadingBalance(false);
    };

    loadNetworkBalance();

    return () => {
      cancelled = true;
      setLoadingBalance(false);
    };
  }, [
    visible,
    address,
    networkId,
    usesStoreBalance,
    singleNetworkBalance,
    balanceAttempt,
  ]);

  // Only the error goes: without its balance, the store's still stands in.
  const dropFetchFailure = () =>
    setFetchedBalance((held) => held && { ...held, failure: null });
  useResetOnChange(
    `${visible}:${address}:${networkId}:${!!singleNetworkBalance}`,
    dropFetchFailure
  );

  // Checked at render: after a switch, the balance in state is still the one of
  // the previous account or network.
  const ownFetchedBalance =
    fetchedBalance?.address === address &&
    fetchedBalance?.networkId === networkId
      ? fetchedBalance
      : null;
  const accountBalance =
    usesStoreBalance || (ownFetchedBalance && !ownFetchedBalance.balance)
      ? singleNetworkBalance
      : ownFetchedBalance?.balance;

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

  const catalogNetworkId = networkId ?? getActiveNetworkId();

  // A new load follows each of these, so the last failure is no longer true.
  useResetOnChange(`${visible}:${catalogNetworkId}`, () =>
    setCatalogFailure(null)
  );

  useEffect(() => {
    if (!visible) return;
    const requestId = ++loadTokensRequestRef.current;

    const loadTokens = async () => {
      try {
        const tokens =
          await SwapService.getProvider(catalogNetworkId).getTokens();
        if (requestId !== loadTokensRequestRef.current) return;
        setCatalog({ networkId: catalogNetworkId, tokens });
      } catch (error) {
        console.error('Error loading tokens:', error);
        if (requestId !== loadTokensRequestRef.current) return;
        // A list already held for this network stays.
        setCatalogFailure({ networkId: catalogNetworkId, error });
      }
    };

    loadTokens();
  }, [visible, catalogNetworkId, catalogAttempt]);

  const catalogTokens =
    catalog?.networkId === catalogNetworkId ? catalog.tokens : null;

  // Null while there is nothing to show yet.
  const tokens = useMemo(
    () =>
      catalogTokens && accountBalance
        ? buildTokenRows(
            catalogTokens,
            accountBalance,
            networkId,
            excludeTokenId,
            ownedOnly
          )
        : null,
    [catalogTokens, accountBalance, networkId, excludeTokenId, ownedOnly]
  );

  const filteredTokens = useMemo(() => {
    if (!tokens) return [];
    if (!searchQuery.trim()) return tokens;

    const query = searchQuery.toLowerCase();
    return tokens.filter(
      (token) =>
        token.symbol.toLowerCase().includes(query) ||
        token.name.toLowerCase().includes(query) ||
        token.id.toString().includes(query)
    );
  }, [tokens, searchQuery]);

  const listFailure =
    !catalogTokens && catalogFailure?.networkId === catalogNetworkId
      ? catalogFailure
      : null;
  const storeFailure =
    needsStoreBalance &&
    storeLoadEnded &&
    !isStoreBalanceLoading &&
    storeBalanceError
      ? { error: storeBalanceError }
      : null;
  const fetchFailure =
    !usesStoreBalance && !accountBalance
      ? (ownFetchedBalance?.failure ?? null)
      : null;
  const shownFailure = listFailure ?? storeFailure ?? fetchFailure;
  const failureFallback = listFailure ? LIST_LOAD_FAILED : BALANCE_LOAD_FAILED;

  const handleRetry = () => {
    if (listFailure) {
      setCatalogFailure(null);
      setCatalogAttempt((attempt) => attempt + 1);
    }
    if (storeFailure) {
      setStoreLoadEnded(false);
      void awaitStoreLoad(loadAccountBalance(accountId, true));
    }
    if (fetchFailure) {
      dropFetchFailure();
      setBalanceAttempt((attempt) => attempt + 1);
    }
  };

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
                <StatusRegion
                  message={
                    shownFailure &&
                    getUserFacingMessage(shownFailure.error, {
                      fallbackMessage: failureFallback,
                    })
                  }
                >
                  {!!shownFailure && (
                    <ErrorStateView
                      error={shownFailure.error}
                      fallbackMessage={failureFallback}
                      onRetry={handleRetry}
                      testID="token-selector-error"
                    />
                  )}
                </StatusRegion>
                {shownFailure ? null : !tokens ? (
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
