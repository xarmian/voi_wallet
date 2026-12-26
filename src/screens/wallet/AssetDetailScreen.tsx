import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import NativeTokenIcon from '@/components/common/NativeTokenIcon';
import WholeWordText from '@/components/common/WholeWordText';
import { useAddressNames } from '@/hooks/useAddressNames';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  RefreshControl,
  FlatList,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useRoute, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import {
  FIT_ONE_LINE,
  ROW_ITEM,
  WRAPPED_ROW_ITEM,
  useEnlargedText,
} from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import { AccountBalance, TransactionInfo, AssetBalance } from '@/types/wallet';
import { useAuth } from '@/contexts/AuthContext';
import {
  assetTransactionsScope,
  useWalletStore,
  useAccountState,
  useAccountBalance,
  useAccounts,
} from '@/store/walletStore';
import { formatNativeBalance, formatAssetBalance } from '@/utils/bigint';
import { fiatValueOfAsset, fiatValueOfNative } from '@/utils/fiatValue';
import {
  isAssetListIncomplete,
  TOKENS_UNAVAILABLE_TEXT,
  UNKNOWN_AMOUNT_TEXT,
} from '@/utils/unresolvedAssets';
import { formatCurrency } from '@/utils/formatting';
import {
  ASSET_NOT_EMPTY_MESSAGE,
  mapError,
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import TransactionAddressDisplay from '@/components/transaction/TransactionAddressDisplay';
import {
  useCurrentNetwork,
  useCurrentNetworkConfig,
} from '@/store/networkStore';
import { getNetworkConfig, networkCapability } from '@/services/network/config';
import { usePeraAssetDetails } from '@/hooks/usePeraAssetDetails';
import { peraExplorerAssetUrl } from '@/services/assetMetadata/pera';
import { normalizeAssetImageUrl } from '@/utils/assetImages';
import { PeraAttribution } from '@/components/pera/PeraAttribution';
import { PeraVerificationBadge } from '@/components/pera/PeraVerificationBadge';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { NetworkId } from '@/types/network';
import { serializeTransactionForNavigation } from '@/utils/navigationParams';
import {
  submitAsaOptOut,
  validateAsaOptOut,
} from '@/services/transactions/asa';
import { MultiAccountWalletService } from '@/services/wallet';
import { NetworkService } from '@/services/network';
import UnifiedAuthModal from '@/components/UnifiedAuthModal';
import { BalanceRefreshIndicator } from '@/components/common/BalanceRefreshIndicator';
import { GlassSurface } from '@/components/common/GlassSurface';
import { GlassCard } from '@/components/common/GlassCard';
import { ListEmptyState } from '@/components/common/ListEmptyState';
import { ListFooterSpinner } from '@/components/common/ListFooterSpinner';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import { NFTBackground } from '@/components/common/NFTBackground';
import { useTheme } from '@/contexts/ThemeContext';
import { SwapService } from '@/services/swap';
import { GlassButton } from '@/components/common/GlassButton';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { useIsSwapEnabled } from '@/store/experimentalStore';
import { redactError } from '@/utils/logRedaction';

interface AssetDetailRouteParams {
  assetName: string;
  assetId: number;
  accountId: string;
  // The network the asset belongs to. Asset ids repeat across networks, so a
  // screen opened for one that isn't active offers the switch first.
  networkId?: string;
}

// Stable empty reference so a scope mismatch does not churn list identity.
const EMPTY_TRANSACTIONS: TransactionInfo[] = [];
/** Shown for a held token without a usable price, as in the asset list. */
const NO_PRICE = '--';

/**
 * An asset on the active network. Opened for another network (from a link, or
 * left open behind a switch made in another flow), it offers the switch in
 * place of the asset; the content is keyed on the network, so it starts again
 * on a switch.
 */
export default function AssetDetailScreen() {
  const route = useRoute();
  const { assetName, networkId } = route.params as AssetDetailRouteParams;
  const currentNetwork = useCurrentNetwork();
  return (
    <RouteNetworkGate
      networkId={networkId as NetworkId | undefined}
      title={assetName}
      cancelLabel="Cancel"
    >
      <AssetDetailContent key={currentNetwork} />
    </RouteNetworkGate>
  );
}

function AssetDetailContent() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY } = useHeaderFrost();
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const themeColors = useThemeColors();
  const { theme } = useTheme();
  const [refreshing, setRefreshing] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string>();
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [optingOut, setOptingOut] = useState(false);
  const [isSwappable, setIsSwappable] = useState(false);
  const loadMoreInFlightRef = React.useRef(false);
  const route = useRoute();
  const navigation = useNavigation<NativeStackNavigationProp<any>>();
  const isSwapEnabled = useIsSwapEnabled();
  const { assetName, assetId, accountId } =
    route.params as AssetDetailRouteParams;
  const currentNetworkConfig = useCurrentNetworkConfig();
  const currentNetwork = useCurrentNetwork();

  const { updateActivity } = useAuth();
  // NOTE: `loadAllTransactions` / `loadMoreTransactions` used to be selected
  // here too. They were left behind by the FlatList conversion (TASK-39) and
  // were never called — dead store subscriptions that re-rendered the screen
  // for nothing. This screen paginates via `loadMoreAssetTransactions`.
  const loadAssetTransactions = useWalletStore(
    (state) => state.loadAssetTransactions
  );
  const loadMoreAssetTransactions = useWalletStore(
    (state) => state.loadMoreAssetTransactions
  );
  const loadAccountBalance = useWalletStore(
    (state) => state.loadAccountBalance
  );
  const accountBalance = useAccountBalance(accountId);
  const accountState = useAccountState(accountId);
  const allAccounts = useAccounts();
  const currentAccount = allAccounts.find((acc) => acc.id === accountId);

  // Distinguishes "this screen has not fetched yet" from "this asset has no
  // activity". The scope gate below starts the list empty, and the store only
  // flips `isTransactionsLoading` after an await, so without this the
  // definitive empty state would flash before the fetch even registers.
  //
  // Stored as the resource that was attempted rather than a boolean, and
  // compared during render: resetting a boolean from an effect would leave one
  // frame in which a newly-selected asset still looked "already loaded".
  const [attemptedLoadKey, setAttemptedLoadKey] = useState<string | null>(null);

  // Check if the token is swappable on the active network's swap provider
  useEffect(() => {
    const checkSwappable = async () => {
      try {
        // A network without a swap capability offers no Swap
        if (!SwapService.isSwapAvailable(currentNetwork)) {
          setIsSwappable(false);
          return;
        }

        // Deflex routes most ASAs: every token is offered without a lookup
        if (
          getNetworkConfig(currentNetwork).capabilities.swap?.provider ===
          'deflex'
        ) {
          setIsSwappable(true);
          return;
        }

        // Otherwise ask the provider (SnowballSwap)
        const provider = SwapService.getProvider(currentNetwork);
        const swappable = await provider.isTokenSwappable(assetId);
        setIsSwappable(swappable);
      } catch (error) {
        console.error('Error checking token swappability:', error);
        setIsSwappable(false);
      }
    };

    checkSwappable();
  }, [assetId, currentNetwork]);

  // The account's balance on the active network
  const effectiveBalance = accountBalance.balance;

  // Identity of what this screen is currently showing (the content is keyed
  // on the network).
  const loadKey = `${accountId}|${assetId}`;
  const hasAttemptedLoad = attemptedLoadKey === loadKey;

  const loadTransactions = React.useCallback(async () => {
    try {
      // Determine if this is an ARC-200 token
      const asset = effectiveBalance?.assets?.find(
        (a) =>
          a.assetId === assetId ||
          (a.assetType === 'arc200' && a.contractId === assetId)
      );
      const isArc200 = asset?.assetType === 'arc200';

      // The wallet store loads them on the active network (and records its
      // own error)
      await loadAssetTransactions(accountId, assetId, isArc200);
    } catch (error) {
      console.error('Failed to load transactions:', redactError(error));
    } finally {
      // Always set, even on failure, so a spinner can never wedge.
      setAttemptedLoadKey(loadKey);
    }
  }, [accountId, assetId, effectiveBalance, loadAssetTransactions, loadKey]);

  useEffect(() => {
    loadTransactions();
    updateActivity();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps hand-mirror loadTransactions' inputs (accountId, assetId, effectiveBalance) plus currentAccount; loadTransactions & updateActivity are read at the current commit, so listing them would only re-run on their identity. Mirror any new read added to loadTransactions here.
  }, [accountId, assetId, effectiveBalance, currentAccount]);

  const onRefresh = async () => {
    setRefreshing(true);
    const refreshPromises: Promise<any>[] = [];

    refreshPromises.push(accountBalance.reload());

    // Determine if this is an ARC-200 token
    const asset = effectiveBalance?.assets?.find(
      (a) =>
        a.assetId === assetId ||
        (a.assetType === 'arc200' && a.contractId === assetId)
    );
    const isArc200 = asset?.assetType === 'arc200';

    // Use loadAssetTransactions for all assets (including native VOI)
    refreshPromises.push(loadAssetTransactions(accountId, assetId, isArc200));

    await Promise.allSettled(refreshPromises);
    setRefreshing(false);
    updateActivity();
  };

  const handleTransactionPress = async (transaction: TransactionInfo) => {
    // Undefined while the asset's details are missing: the detail screen then
    // shows a placeholder instead of base units.
    const decimals = effectiveBalance?.assets?.find(
      (a) =>
        a.assetId === assetId ||
        (transaction.isArc200 && a.contractId === assetId)
    )?.decimals;
    try {
      // Get the account address from the wallet service
      const account = await MultiAccountWalletService.getAccount(accountId);

      navigation.navigate('TransactionDetail', {
        transaction: serializeTransactionForNavigation(transaction),
        assetName,
        assetId,
        accountAddress: account.address,
        decimals,
      });
    } catch (error) {
      console.error('Failed to get account address:', error);
      // Fallback to empty string if we can't get the address
      navigation.navigate('TransactionDetail', {
        transaction: serializeTransactionForNavigation(transaction),
        assetName,
        assetId,
        accountAddress: '',
        decimals,
      });
    }
  };

  const formatTransactionType = (type: TransactionInfo['type']) => {
    switch (type) {
      case 'payment':
        return 'Payment';
      case 'asset-transfer':
        return 'Asset Transfer';
      case 'asset-config':
        return 'Asset Config';
      case 'application-call':
        return 'App Call';
      case 'arc200-transfer':
        return 'ARC-200 Transfer';
      default:
        return 'Unknown';
    }
  };

  const getTransactionTypeIcon = (type: TransactionInfo['type']) => {
    switch (type) {
      case 'payment':
        return 'arrow-forward';
      case 'asset-transfer':
        return 'arrow-forward';
      case 'asset-config':
        return 'settings';
      case 'application-call':
        return 'cube';
      case 'arc200-transfer':
        return 'arrow-forward';
      default:
        return 'help-circle';
    }
  };

  const getTransactionTypeColor = (
    type: TransactionInfo['type'],
    isOutgoing: boolean
  ) => {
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
    return new Date(timestamp).toLocaleDateString();
  };

  const formatBalance = (amount: number | bigint) => {
    return formatNativeBalance(amount, currentNetworkConfig.nativeToken);
  };

  const getAsset = (): AssetBalance | null => {
    if (assetId === 0) {
      return null; // VOI doesn't have enhanced asset data
    }

    const assets = effectiveBalance?.assets;
    if (!assets) {
      return null;
    }

    return (
      assets.find((asset) => {
        const resolvedId = Number(asset.assetId);
        if (Number.isFinite(resolvedId) && resolvedId === assetId) {
          return true;
        }

        if (
          asset.assetType === 'arc200' &&
          typeof asset.contractId === 'number'
        ) {
          return asset.contractId === assetId;
        }

        return false;
      }) ?? null
    );
  };

  // The asset may be one of those that are not loaded: its amount is then
  // unknown, not 0.
  const mayBeUnresolved =
    assetId !== 0 && isAssetListIncomplete(effectiveBalance) && !getAsset();
  // Without its row the token's kind is unknown, so an empty history says
  // nothing about it.
  const tokenUnavailable =
    mayBeUnresolved && !!effectiveBalance?.tokensUnavailable;

  // Drawn only with a loaded balance, like the USD values below.
  const getAssetBalance = (loaded: AccountBalance) => {
    if (assetId === 0) return formatBalance(loaded.amount);

    const asset = getAsset();
    if (asset) {
      return formatAssetBalance(asset.amount, asset.decimals);
    }
    return mayBeUnresolved ? '—' : '0';
  };

  const calculateAssetUsdValue = () => {
    if (mayBeUnresolved) return null;
    const asset = getAsset();
    if (!asset?.amount) return formatCurrency(0);

    const value = fiatValueOfAsset(asset);
    return value === null ? NO_PRICE : formatCurrency(value);
  };

  const calculateNativeUsdValue = () => {
    if (!effectiveBalance) return null;
    const value = fiatValueOfNative(effectiveBalance, currentNetworkConfig);
    return value === null ? null : formatCurrency(value);
  };
  const usdValue =
    assetId === 0 ? calculateNativeUsdValue() : calculateAssetUsdValue();

  const getFilteredTransactions = (scope: string) => {
    // Transactions from the wallet store. The store keeps ONE array
    // shared with the account-wide history, so only read it while it actually
    // holds THIS asset's transactions — otherwise Home's account-wide history
    // would render here as if it were the asset's, and a failed asset fetch
    // would look like a partially-successful one (TASK-40).
    // Transactions are already filtered by the NetworkService at the API level
    // when the scope matches, so no client-side filtering is needed.
    return accountState.recentTransactionsScope === scope
      ? accountState.recentTransactions || []
      : EMPTY_TRANSACTIONS;
  };

  // Tokens arrived since the balance on screen was read, so load it again.
  const showAssetNotEmpty = () => {
    void loadAccountBalance(accountId, true);
    Alert.alert('Cannot Opt Out', ASSET_NOT_EMPTY_MESSAGE);
  };

  const handleOptOut = async () => {
    if (!currentAccount) return;

    const asset = getAsset();
    if (!asset || asset.assetType !== 'asa') {
      return;
    }

    const validation = await validateAsaOptOut(
      currentAccount.address,
      assetId,
      currentNetwork
    );
    if (validation.error === ASSET_NOT_EMPTY_MESSAGE) {
      showAssetNotEmpty();
      return;
    }
    if (!validation.valid) {
      Alert.alert(
        'Cannot Opt Out',
        validation.error || 'Unable to opt out of this asset'
      );
      return;
    }

    Alert.alert(
      'Remove Asset',
      `Are you sure you want to remove ${assetName} from your wallet?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => setShowAuthModal(true),
        },
      ]
    );
  };

  const handleAuthSuccess = async (pin?: string) => {
    setShowAuthModal(false);
    setOptingOut(true);

    try {
      if (!currentAccount) {
        throw new Error('No active account');
      }

      // On the active network only: submitAsaOptOut refuses if it changed
      // before signing or before submitting.
      const txId = await submitAsaOptOut(
        assetId,
        currentAccount.address,
        currentNetwork,
        pin
      );

      // Wait for confirmation on the network the opt-out was submitted to.
      await NetworkService.getInstance(currentNetwork).waitForConfirmation(
        txId,
        4
      );

      const { refreshAllBalances } = useWalletStore.getState();
      await Promise.all([
        refreshAllBalances({ force: true }),
        accountBalance.reload(),
      ]);

      Alert.alert(
        'Success',
        `Successfully removed ${assetName} from your wallet`,
        [{ text: 'OK', onPress: () => navigation.goBack() }]
      );
    } catch (error: any) {
      // Submitted but not confirmed is not a failure (TASK-447).
      const unsettled = toUnsettledTransactionAlert(error);
      if (unsettled) {
        Alert.alert(unsettled.title, unsettled.message);
        return;
      }
      if (mapError(error).type === 'asset_not_empty') {
        showAssetNotEmpty();
        return;
      }
      // TASK-41: this was the literal `Failed to opt out: ${error.message}`
      // called out by the audit — an opt-out that trips the minimum balance
      // showed raw algod text.
      const { message } = toErrorAlert(error, {
        fallbackMessage: "We couldn't remove this asset from your wallet.",
      });
      Alert.alert('Opt-Out Failed', message);
    } finally {
      setOptingOut(false);
    }
  };

  const handleAuthCancel = () => {
    if (!optingOut) {
      setShowAuthModal(false);
    }
  };

  const canOptOut = () => {
    const asset = getAsset();
    if (!asset || asset.assetType !== 'asa' || assetId === 0) {
      return false;
    }

    const amount = asset.amount as unknown;
    if (typeof amount === 'bigint') {
      return amount === 0n;
    }

    if (typeof amount === 'number') {
      return amount === 0;
    }

    if (typeof amount === 'string') {
      const parsed = Number(amount);
      return Number.isFinite(parsed) && parsed === 0;
    }

    return false;
  };

  const asset = getAsset();
  const isArc200 = asset?.assetType === 'arc200';
  const showPera =
    assetId > 0 &&
    !isArc200 &&
    !!networkCapability(currentNetwork, 'assetMetadata');
  const details = usePeraAssetDetails(currentNetwork, assetId, showPera);
  const tier = showPera
    ? (details?.tier ?? asset?.verificationTier)
    : undefined;
  const imageUrl = showPera
    ? normalizeAssetImageUrl(asset?.imageUrl || details?.logoUrl)
    : asset?.imageUrl;
  if (failedUrl && failedUrl !== imageUrl) setFailedUrl(undefined);
  const assetKey = assetTransactionsScope(assetId, isArc200);
  const pagination = accountState.assetTransactionsPagination?.[assetKey];

  const filteredTransactions = getFilteredTransactions(assetKey);
  const counterpartyAddresses = React.useMemo(
    () =>
      filteredTransactions.map((tx) =>
        tx.from === currentAccount?.address ? tx.to : tx.from
      ),
    [filteredTransactions, currentAccount?.address]
  );
  const names = useAddressNames(counterpartyAddresses);

  const isLoadingTransactions =
    !hasAttemptedLoad || accountState.isTransactionsLoading;

  const handleLoadMore = React.useCallback(() => {
    // The store only flips `isLoadingMore` after an await, so guard on an
    // in-flight ref as well — otherwise two `onEndReached` events fired in the
    // same tick would both pass the store-side check and double-fetch a page.
    if (loadMoreInFlightRef.current) {
      return;
    }

    if (!pagination || !pagination.hasMore || pagination.isLoadingMore) {
      return;
    }

    loadMoreInFlightRef.current = true;
    void loadMoreAssetTransactions(accountId, assetId, isArc200).finally(() => {
      loadMoreInFlightRef.current = false;
    });
  }, [assetId, accountId, pagination, isArc200, loadMoreAssetTransactions]);

  // The store error, only when it belongs to THIS asset — the account-wide
  // history loader writes into the same field, and rendering its failure here
  // would blame the wrong list (TASK-40).
  const transactionsError =
    accountState.transactionsError?.scope === assetKey
      ? accountState.transactionsError.message
      : null;

  // "Try again" on a failed page loads that page again.
  const retryMoreTransactions = handleLoadMore;

  // Index-suffixed for the same reason as TransactionHistoryScreen: indexer
  // payloads can repeat an id, and duplicate keys drop rows from a FlatList.
  const keyExtractor = React.useCallback(
    (item: TransactionInfo, index: number) => `${item.id}-${index}`,
    []
  );

  const renderTransactionItem = ({ item: tx }: { item: TransactionInfo }) => {
    const isOutgoing = tx.from === currentAccount?.address;

    return (
      <GlassSurface
        noBlur
        level={2}
        style={[
          styles.transactionItem,
          isOutgoing ? styles.outgoingTransaction : styles.incomingTransaction,
        ]}
      >
        <TouchableOpacity
          style={styles.transactionButton}
          onPress={() => handleTransactionPress(tx)}
        >
          <View>
            <View style={styles.transactionHeader}>
              <View style={styles.transactionInfo}>
                <View
                  style={[
                    styles.transactionTypeRow,
                    enlarged && styles.rowWrapped,
                  ]}
                >
                  {/* The type keeps its icon beside it on its line */}
                  <View
                    style={[
                      styles.transactionTypeGroup,
                      enlarged ? WRAPPED_ROW_ITEM : ROW_ITEM,
                    ]}
                  >
                    <Ionicons
                      name={getTransactionTypeIcon(tx.type) as any}
                      size={16}
                      color={getTransactionTypeColor(tx.type, isOutgoing)}
                      style={{ marginRight: 4 }}
                    />
                    <Text
                      style={[
                        styles.transactionType,
                        enlarged ? styles.shrink : ROW_ITEM,
                      ]}
                    >
                      {formatTransactionType(tx.type)}
                    </Text>
                  </View>
                  {tx.type !== 'application-call' && (
                    <View
                      style={[
                        styles.statusBadge,
                        isOutgoing
                          ? styles.outgoingStatus
                          : styles.incomingStatus,
                      ]}
                    >
                      <Text style={styles.statusText}>
                        {isOutgoing ? 'Sent' : 'Received'}
                      </Text>
                    </View>
                  )}
                </View>
                <TransactionAddressDisplay
                  address={
                    tx.from === currentAccount?.address ? tx.to : tx.from
                  }
                  isOutgoing={tx.from === currentAccount?.address}
                  names={names}
                  style={styles.transactionAddress}
                  nameStyle={styles.transactionName}
                  addressStyle={styles.transactionAddressText}
                />
              </View>
              <View style={styles.transactionRightInfo}>
                <Ionicons
                  name="chevron-forward"
                  size={16}
                  color={themeColors.textMuted}
                />
              </View>
            </View>
            <View
              style={[
                styles.transactionAmountContainer,
                enlarged && styles.rowWrapped,
              ]}
            >
              <View style={enlarged ? WRAPPED_ROW_ITEM : ROW_ITEM}>
                <Text
                  style={[
                    styles.transactionAmountText,
                    {
                      color: isOutgoing
                        ? themeColors.error
                        : themeColors.success,
                    },
                  ]}
                  {...(enlarged
                    ? FIT_ONE_LINE
                    : ({ numberOfLines: 1, ellipsizeMode: 'tail' } as const))}
                >
                  {(() => {
                    const sign = isOutgoing ? '-' : '+';
                    if (assetId === 0) {
                      return `${sign}${formatBalance(tx.amount)} ${assetName}`;
                    } else {
                      const txAsset = effectiveBalance?.assets?.find(
                        (a) =>
                          a.assetId === assetId ||
                          (tx.isArc200 && a.contractId === assetId)
                      );
                      if (txAsset?.decimals === undefined) {
                        return UNKNOWN_AMOUNT_TEXT;
                      }
                      return `${sign}${formatAssetBalance(tx.amount, txAsset.decimals)} ${txAsset.symbol || assetName}`;
                    }
                  })()}
                </Text>
              </View>
              <Text style={styles.transactionDate}>
                {formatTimestamp(tx.timestamp)}
              </Text>
            </View>
          </View>
        </TouchableOpacity>
      </GlassSurface>
    );
  };

  const renderListHeader = () => (
    <>
      <GlassCard style={styles.balanceContainer} variant="medium">
        <View style={styles.assetHeader}>
          {assetId === 0 ? (
            <NativeTokenIcon
              config={currentNetworkConfig}
              style={styles.assetImage}
            />
          ) : imageUrl && failedUrl !== imageUrl ? (
            <Image
              source={{ uri: imageUrl }}
              style={styles.assetImage}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={imageUrl}
              onError={() => setFailedUrl(imageUrl)}
            />
          ) : (
            <View style={styles.placeholderIcon}>
              <Ionicons name="disc" size={32} color={themeColors.primary} />
            </View>
          )}
          <View style={styles.assetTitleSection}>
            <View style={styles.assetNameRow}>
              <Text style={styles.assetTitle}>{asset?.name || assetName}</Text>
              {tier !== undefined ? (
                <PeraVerificationBadge tier={tier} size={18} />
              ) : (
                asset?.verified === 1 && (
                  <View style={styles.verifiedBadge}>
                    <Ionicons
                      name="checkmark-circle"
                      size={18}
                      color={themeColors.success}
                    />
                  </View>
                )
              )}
            </View>
            {asset?.symbol && (
              <Text style={styles.assetSymbol}>{asset.symbol}</Text>
            )}
            {asset?.assetType === 'arc200' && (
              <View style={styles.arc200Badge}>
                <Text style={styles.arc200Text}>ARC-200 Token</Text>
              </View>
            )}
          </View>
        </View>

        {tier === 'suspicious' && (
          <NoticeSurface
            tone="danger"
            testID="pera-suspicious-notice"
            style={styles.suspiciousNotice}
          >
            <View style={styles.noticeHeading}>
              <PeraVerificationBadge tier={tier} size={18} />
              <Text style={styles.noticeTitle}>Suspicious asset</Text>
            </View>
            <Text style={styles.noticeBody}>
              Pera flags this asset as suspicious. It may copy the name or logo
              of another asset. Check the asset ID before you send, swap or
              accept it.
            </Text>
          </NoticeSurface>
        )}
        <View style={styles.balanceLabelRow}>
          <Text style={styles.balanceLabel}>Balance</Text>
          {accountBalance.isRefreshingStale && <BalanceRefreshIndicator />}
        </View>
        {effectiveBalance ? (
          <>
            <Text style={styles.balance} {...(enlarged && FIT_ONE_LINE)}>
              {getAssetBalance(effectiveBalance)} {asset?.symbol || assetName}
            </Text>
            <Text
              style={styles.balanceUsd}
              accessibilityLabel={
                usdValue === null
                  ? 'Price loading'
                  : usdValue === NO_PRICE
                    ? 'No price available'
                    : undefined
              }
            >
              {usdValue === null
                ? '—'
                : usdValue === NO_PRICE
                  ? NO_PRICE
                  : `${usdValue} USD`}
            </Text>
          </>
        ) : accountBalance.isLoading ? (
          <View style={styles.loadingBalance}>
            <ActivityIndicator size="small" color={themeColors.primary} />
            <Text style={styles.loadingBalanceText}>Loading balance...</Text>
          </View>
        ) : (
          <WholeWordText style={styles.balance}>—</WholeWordText>
        )}

        {asset?.contractId !== undefined && asset.assetType === 'arc200' && (
          <View style={styles.contractInfo}>
            <Text style={styles.contractLabel}>Contract ID:</Text>
            <Text style={styles.contractId}>{asset.contractId}</Text>
          </View>
        )}
        {asset?.assetType === 'asa' && (
          <View style={styles.contractInfo}>
            <Text style={styles.contractLabel}>Asset ID:</Text>
            <Text style={styles.contractId}>{asset.assetId}</Text>
          </View>
        )}
        {asset?.decimals !== undefined && (
          <View style={styles.decimalsInfo}>
            <Text style={styles.decimalsLabel}>Decimals:</Text>
            <Text style={styles.decimalsId}>{asset.decimals}</Text>
          </View>
        )}
      </GlassCard>
      {showPera && (
        <PeraAttribution
          explorerUrl={peraExplorerAssetUrl(currentNetwork, assetId)}
          style={styles.attribution}
        />
      )}

      <View style={[styles.actionButtonsContainer, buttonRow.row]}>
        <GlassButton
          variant="primary"
          size="action"
          icon="send"
          label="Send"
          onPress={() =>
            navigation.navigate('Send', {
              assetName,
              assetId,
              accountId,
              networkId: currentNetwork,
            })
          }
          style={buttonRow.button}
        />

        {isSwappable && isSwapEnabled && (
          <GlassButton
            variant="secondary"
            size="action"
            icon="swap-horizontal"
            label="Swap"
            tint={theme.colors.swapAccent}
            onPress={() =>
              navigation.navigate('Swap', {
                assetName,
                assetId,
                accountId,
                networkId: currentNetwork,
              })
            }
            style={buttonRow.button}
          />
        )}

        <GlassButton
          variant="secondary"
          size="action"
          icon="download"
          label="Receive"
          tint={themeColors.success}
          onPress={() =>
            navigation.navigate('Receive', {
              assetName,
              assetId,
              accountId,
            })
          }
          style={buttonRow.button}
        />
      </View>

      {canOptOut() && (
        <TouchableOpacity
          style={styles.optOutButton}
          onPress={handleOptOut}
          disabled={optingOut}
        >
          <Ionicons
            name="remove-circle-outline"
            size={20}
            color={themeColors.error}
          />
          <Text style={styles.optOutButtonText}>
            {optingOut ? 'Removing...' : 'Remove Asset'}
          </Text>
        </TouchableOpacity>
      )}

      <View style={styles.transactionsHeader}>
        <Text style={styles.transactionsTitle}>Transactions</Text>
      </View>
    </>
  );

  // All assets now use assetTransactionsPagination (including native VOI).
  // Memoized: an unstable component identity makes VirtualizedList remount the
  // footer/empty subtree on every render.
  const renderListFooter = React.useCallback(() => {
    // A failed next page used to end pagination silently.
    if (transactionsError && filteredTransactions.length > 0) {
      return (
        <ErrorStateView
          variant="inline"
          error={transactionsError}
          fallbackMessage="Couldn't load more transactions."
          onRetry={retryMoreTransactions}
          style={styles.transactionsFooterError}
          testID="asset-transactions-footer-error"
        />
      );
    }

    return (
      <ListFooterSpinner
        visible={!!pagination?.hasMore && !!pagination?.isLoadingMore}
      />
    );
  }, [
    pagination?.hasMore,
    pagination?.isLoadingMore,
    transactionsError,
    filteredTransactions.length,
    retryMoreTransactions,
    styles.transactionsFooterError,
  ]);

  // Never render the "no transactions yet" empty state for a FAILED fetch —
  // it is indistinguishable from an asset with no activity (TASK-40 / U-03) —
  // and never for an IN-FLIGHT one either, now that the list is scope-gated and
  // starts empty until this asset's own transactions land.
  const renderListEmpty = React.useCallback(() => {
    if (transactionsError) {
      return (
        <ErrorStateView
          error={transactionsError}
          fallbackMessage="Couldn't load transactions for this asset."
          onRetry={loadTransactions}
          style={styles.emptyTransactions}
          testID="asset-transactions-error"
        />
      );
    }

    if (tokenUnavailable && !isLoadingTransactions) {
      return (
        <ErrorStateView
          error={TOKENS_UNAVAILABLE_TEXT}
          fallbackMessage="Couldn't load this token."
          onRetry={() => void loadAccountBalance(accountId, true)}
          style={styles.emptyTransactions}
          testID="asset-token-unavailable"
        />
      );
    }

    if (isLoadingTransactions) {
      return (
        <ListFooterSpinner
          text="Loading transactions..."
          style={styles.emptyTransactions}
        />
      );
    }

    return (
      <ListEmptyState
        icon="receipt-outline"
        title="No transactions yet"
        subtitle="Transactions for this asset will appear here when they occur."
        style={styles.emptyTransactions}
      />
    );
  }, [
    transactionsError,
    tokenUnavailable,
    isLoadingTransactions,
    loadAccountBalance,
    accountId,
    loadTransactions,
    styles.emptyTransactions,
  ]);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={assetName}
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
          rightAction={<NetworkBadge compact />}
        />

        <FlatList
          onScroll={(event) => {
            scrollY.set(event.nativeEvent.contentOffset.y);
          }}
          scrollEventThrottle={16}
          data={filteredTransactions}
          renderItem={renderTransactionItem}
          keyExtractor={keyExtractor}
          contentContainerStyle={tabBar.content(styles.content)}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          }
          // Passed as an element, not a component reference: the header is
          // large and interactive, and an unstable component identity would
          // make VirtualizedList remount the whole subtree on every render.
          ListHeaderComponent={renderListHeader()}
          ListEmptyComponent={renderListEmpty}
          ListFooterComponent={renderListFooter}
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.5}
          // Rows are variable height (address/label wrapping), so no
          // getItemLayout here — a wrong fixed height breaks scrolling.
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={11}
          // Keep the glass header attached during list recycling.
          removeClippedSubviews={false}
        />

        {/* PIN Entry Modal */}
        <UnifiedAuthModal
          visible={showAuthModal}
          onSuccess={handleAuthSuccess}
          onCancel={handleAuthCancel}
          title="Confirm Asset Removal"
          message={`Authenticate to remove ${assetName} from your wallet`}
          purpose="sign_transaction"
          isProcessing={optingOut}
        />
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.sm,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xl,
    },
    balanceContainer: { marginBottom: theme.spacing.md },
    attribution: { paddingTop: 0, marginBottom: theme.spacing.sm },
    suspiciousNotice: {
      alignSelf: 'stretch',
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
      marginBottom: theme.spacing.md,
      gap: theme.spacing.xs,
    },
    noticeHeading: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    noticeTitle: {
      ...theme.typography.body,
      color: theme.colors.text,
      fontWeight: '700',
      flexShrink: 1,
    },
    noticeBody: { ...theme.typography.bodySmall, color: theme.colors.text },
    assetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.spacing.lg,
      alignSelf: 'stretch',
    },
    assetImage: {
      width: 50,
      height: 50,
      borderRadius: 25,
      marginRight: theme.spacing.md,
    },
    placeholderIcon: {
      width: 50,
      height: 50,
      borderRadius: 25,
      backgroundColor: theme.colors.primaryLight,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: theme.spacing.md,
    },
    assetTitleSection: {
      flex: 1,
    },
    assetNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 4,
    },
    assetTitle: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      flex: 1,
    },
    verifiedBadge: {
      marginLeft: theme.spacing.xs,
    },
    assetSymbol: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: 4,
    },
    arc200Badge: {
      backgroundColor: theme.colors.primaryLight,
      paddingHorizontal: theme.spacing.xs,
      paddingVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.sm,
      alignSelf: 'flex-start',
    },
    arc200Text: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    balanceLabelRow: {
      justifyContent: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    loadingBalance: {
      justifyContent: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    loadingBalanceText: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    balanceLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs,
    },
    balance: {
      ...theme.typography.heading1,
      color: theme.colors.text,
      marginBottom: theme.spacing.xs,
      textAlign: 'center',
      fontVariant: ['tabular-nums'],
    },
    balanceUsd: {
      textAlign: 'center',
      marginBottom: theme.spacing.sm,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    contractInfo: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: theme.spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    contractLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginRight: theme.spacing.xs,
    },
    contractId: {
      marginLeft: 'auto',
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.text,
      fontFamily: 'monospace',
    },
    decimalsInfo: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: theme.spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    decimalsLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginRight: theme.spacing.xs,
    },
    decimalsId: {
      marginLeft: 'auto',
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.text,
      fontFamily: 'monospace',
    },
    actionButtonsContainer: {
      flexDirection: 'row',
      marginBottom: theme.spacing.lg,
      gap: theme.spacing.sm,
    },
    optOutButton: {
      minHeight: 48,
      backgroundColor: theme.colors.card,
      borderColor: theme.colors.error,
      borderWidth: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
      marginBottom: theme.spacing.sm,
      gap: theme.spacing.xs,
    },
    optOutButtonText: {
      flexShrink: 1,
      color: theme.colors.error,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    transactionsHeader: {
      marginVertical: theme.spacing.md,
      alignSelf: 'flex-start',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.glassLevels[2].fill,
    },
    transactionsTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
    },
    emptyTransactions: {
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.glassLevels[2].fill,
      paddingVertical: theme.spacing.xl,
    },
    transactionsFooterError: {
      marginVertical: theme.spacing.sm,
    },
    transactionItem: {
      padding: theme.spacing.md,
      marginBottom: theme.spacing.sm,
      borderWidth: 1,
      borderRadius: theme.borderRadius.lg,
    },
    outgoingTransaction: {
      borderColor: theme.colors.error,
    },
    incomingTransaction: {
      borderColor: theme.colors.success,
    },
    transactionButton: { minHeight: 44 },
    transactionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      marginBottom: theme.spacing.sm,
    },
    transactionInfo: {
      flex: 1,
      minWidth: 0,
      paddingRight: theme.spacing.sm,
    },
    // Above the default text size the badge and the date move to a line of
    // their own when they don't fit beside the type and the amount.
    rowWrapped: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
    },
    shrink: {
      flexShrink: 1,
    },
    transactionTypeGroup: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    transactionTypeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 2,
    },
    transactionType: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '700',
      color: theme.colors.text,
    },
    statusBadge: {
      paddingHorizontal: theme.spacing.xs,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.sm,
      marginLeft: theme.spacing.xs,
    },
    outgoingStatus: {
      backgroundColor: theme.colors.error + '20',
    },
    incomingStatus: {
      backgroundColor: theme.colors.success + '20',
    },
    statusText: {
      fontSize: theme.typography.caption.fontSize,
      fontWeight: '600',
      textTransform: 'uppercase',
      color: theme.colors.text,
    },
    transactionAddress: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: 2,
    },
    transactionRightInfo: {
      alignItems: 'center',
      justifyContent: 'flex-start',
      minHeight: 40,
    },
    transactionDate: {
      fontSize: theme.typography.caption.fontSize,
      color: theme.colors.textMuted,
      fontWeight: '500',
      marginTop: theme.spacing.xs,
    },
    transactionAmountContainer: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-end',
    },
    transactionAmountText: {
      fontSize: 18,
      fontWeight: '700',
      textAlign: 'left',
    },
    transactionName: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
      fontWeight: '600',
    },
    transactionAddressText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      fontFamily: 'monospace',
    },
  });
