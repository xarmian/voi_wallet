import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * ClaimableTokensScreen - List of tokens available for claiming
 *
 * Shows all ARC-200 tokens that have been approved for transfer to the user.
 * Supports hiding tokens, viewing hidden tokens, and claiming all at once.
 */

import { ErrorStateView } from '@/components/common/ErrorStateView';
import { GlassBanner } from '@/components/common/GlassBanner';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { GlassSurface } from '@/components/common/GlassSurface';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
} from 'react';
import {
  View,
  Text,
  StyleSheet,
  RefreshControl,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withTiming,
  cancelAnimation,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import {
  useNavigation,
  useFocusEffect,
  useRoute,
  RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
// RNGH 3 removed the legacy `Swipeable`; ReanimatedSwipeable is its drop-in
// replacement (same friction/threshold/overshoot defaults).
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import { GlassButton } from '@/components/common/GlassButton';
import { GlassCard } from '@/components/common/GlassCard';
import ClaimableTokenItem from '@/components/claimable/ClaimableTokenItem';
import InsufficientClaimSheet from '@/components/claimable/InsufficientClaimSheet';
import {
  useClaimableStore,
  useClaimableItemsForAccount,
  useClaimableError,
  useClaimablePartialFailure,
  useShowHiddenApprovals,
  useClaimableLoading,
} from '@/store/claimableStore';
import { useActiveAccount } from '@/store/walletStore';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import {
  ClaimableItem,
  isHiddenClaimable,
  isInsufficient,
  toSerializableClaimableItem,
} from '@/types/claimable';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import { CapabilityGate } from '@/components/network/CapabilityGate';

type NavigationProp = NativeStackNavigationProp<
  WalletStackParamList,
  'ClaimableTokens'
>;
type ClaimableTokensRouteProp = RouteProp<
  WalletStackParamList,
  'ClaimableTokens'
>;

const PENDING_REFRESH_DELAY = 8000; // 8 seconds
const RETRY_REFRESH_DELAY = 5000; // 5 seconds for retry if claimed items still present

/** Claims are on one network: on another the screen shows only a notice. */
export default function ClaimableTokensScreen() {
  return (
    <CapabilityGate capability="claims" title="Claimable Tokens">
      <ClaimableTokens />
    </CapabilityGate>
  );
}

function ClaimableTokens() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<ClaimableTokensRouteProp>();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isPendingRefresh, setIsPendingRefresh] = useState(false);
  const pendingRefreshHandled = useRef(false);
  const pendingRefreshTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const activeAccount = useActiveAccount();
  const showHidden = useShowHiddenApprovals();
  const isLoading = useClaimableLoading();
  const hasPartialFailure = useClaimablePartialFailure(activeAccount?.address);
  const loadError = useClaimableError(activeAccount?.address);

  // Animation for pending refresh indicator
  const reducedMotion = useReducedMotion();
  const pulseOpacity = useSharedValue(1);
  const pulseAnimatedStyle = useAnimatedStyle(() => ({
    opacity: pulseOpacity.value,
  }));

  const fetchApprovals = useClaimableStore((state) => state.fetchApprovals);
  const hideApproval = useClaimableStore((state) => state.hideApproval);
  const unhideApproval = useClaimableStore((state) => state.unhideApproval);
  const toggleShowHidden = useClaimableStore((state) => state.toggleShowHidden);
  const hiddenApprovals = useClaimableStore((state) => state.hiddenApprovals);

  // Rendering is bound to the active account: items held for any other account
  // read as an empty list rather than being shown under this account's name.
  const accountItems = useClaimableItemsForAccount(activeAccount?.address);

  const visibleItems = useMemo(
    () =>
      accountItems.filter((item) => !isHiddenClaimable(item, hiddenApprovals)),
    [accountItems, hiddenApprovals]
  );
  const displayedItems = showHidden ? accountItems : visibleItems;
  const visibleCount = visibleItems.length;
  const hiddenCount = accountItems.length - visibleCount;

  // The insufficient token being explained. Forgotten as soon as that no
  // longer fits the list (another account, a refresh), so that the sheet does
  // not open again by itself later.
  const [explainedId, setExplainedId] = useState<string | null>(null);
  const explainedItem =
    accountItems.find(
      (item) => item.id === explainedId && isInsufficient(item)
    ) ?? null;
  if (explainedId !== null && !explainedItem) setExplainedId(null);
  const closeExplanation = useCallback(() => setExplainedId(null), []);

  // Latest active account, readable from the delayed post-claim callbacks
  // without re-arming their timers.
  const activeAccountAddressRef = useRef(activeAccount?.address);
  useEffect(() => {
    activeAccountAddressRef.current = activeAccount?.address;
  }, [activeAccount?.address]);

  // Handle pending refresh after successful claim
  useEffect(() => {
    const pendingRefresh = route.params?.pendingRefresh;
    const claimedItemIds = route.params?.claimedItemIds;

    if (
      pendingRefresh &&
      !pendingRefreshHandled.current &&
      activeAccount?.address
    ) {
      pendingRefreshHandled.current = true;
      setIsPendingRefresh(true);

      // Start pulsing animation. DR-13: skipped entirely under Reduce Motion —
      // `isPendingRefresh` still drives the visible "refreshing" copy, so the
      // state remains conveyed without the loop.
      if (!reducedMotion) {
        pulseOpacity.value = withRepeat(
          withTiming(0.4, { duration: 800 }),
          -1,
          true
        );
      }

      // Clear the params immediately to prevent re-triggering
      navigation.setParams({
        pendingRefresh: undefined,
        claimedItemIds: undefined,
      });

      // The account the claim was made from. Both delayed refreshes below are
      // abandoned if the user has switched away by the time they fire: a
      // forced fetch takes ownership of the store, so refreshing a stale
      // account would wipe the now-active account's list.
      const claimAccountAddress = activeAccount.address;
      const endPendingRefresh = () => {
        setIsPendingRefresh(false);
        cancelAnimation(pulseOpacity);
        pulseOpacity.value = 1;
        pendingRefreshTimeoutRef.current = null;
      };

      // Schedule refresh after delay (store in ref so it persists across effect re-runs)
      pendingRefreshTimeoutRef.current = setTimeout(async () => {
        if (activeAccountAddressRef.current !== claimAccountAddress) {
          endPendingRefresh();
          return;
        }

        // force: a just-completed claim must be reflected even if a fetch
        // landed inside the TTL window, or the claim looks like it never
        // happened.
        await fetchApprovals(claimAccountAddress, { force: true });

        // Check if any claimed items are still present in the list
        const { claimableItems } = useClaimableStore.getState();
        const claimedStillPresent = claimedItemIds?.some((id) =>
          claimableItems.some((item) => item.id === id)
        );

        if (claimedStillPresent) {
          // Retry once after additional delay if indexer hasn't updated yet
          pendingRefreshTimeoutRef.current = setTimeout(async () => {
            if (activeAccountAddressRef.current !== claimAccountAddress) {
              endPendingRefresh();
              return;
            }
            await fetchApprovals(claimAccountAddress, { force: true });
            endPendingRefresh();
          }, RETRY_REFRESH_DELAY);
        } else {
          endPendingRefresh();
        }
      }, PENDING_REFRESH_DELAY);
    }
  }, [
    route.params?.pendingRefresh,
    route.params?.claimedItemIds,
    activeAccount?.address,
    fetchApprovals,
    navigation,
    pulseOpacity,
    reducedMotion,
  ]);

  // DR-13: the effect above is short-circuited by `pendingRefreshHandled`, so a
  // pulse that was already running when the user switched Reduce Motion ON
  // would otherwise keep looping until the delayed refresh finishes. Stop it
  // from its own effect, which has no such guard.
  useEffect(() => {
    if (!reducedMotion) return;
    cancelAnimation(pulseOpacity);
    pulseOpacity.value = 1;
  }, [reducedMotion, pulseOpacity]);

  // Cleanup timeout on unmount only (separate effect with empty deps)
  useEffect(() => {
    return () => {
      if (pendingRefreshTimeoutRef.current) {
        clearTimeout(pendingRefreshTimeoutRef.current);
      }
      cancelAnimation(pulseOpacity);
    };
  }, [pulseOpacity]);

  // Fetch claimable tokens when screen comes into focus (but not during pending refresh)
  useFocusEffect(
    useCallback(() => {
      if (activeAccount?.address && !isPendingRefresh) {
        fetchApprovals(activeAccount.address);
      }
    }, [activeAccount?.address, fetchApprovals, isPendingRefresh])
  );

  // Handle pull-to-refresh. force: an explicit refresh gesture must not be
  // answered by the TTL cache.
  const handleRefresh = useCallback(async () => {
    if (!activeAccount?.address) return;
    setIsRefreshing(true);
    try {
      await fetchApprovals(activeAccount.address, { force: true });
    } finally {
      setIsRefreshing(false);
    }
  }, [activeAccount?.address, fetchApprovals]);

  // Navigate to single claim screen, or explain why there is nothing to claim
  const handleItemPress = useCallback(
    (item: ClaimableItem) => {
      if (isInsufficient(item)) setExplainedId(item.id);
      if (!item.isClaimable) return;
      navigation.navigate('ClaimToken', {
        claimableItem: toSerializableClaimableItem(item),
      });
    },
    [navigation]
  );

  // Navigate to claim all screen
  const handleClaimAll = useCallback(() => {
    const claimableItems = displayedItems.filter(
      (item) => item.isClaimable && !hiddenApprovals.has(item.id)
    );
    if (claimableItems.length === 0) return;
    navigation.navigate('ClaimAllConfirmation', {
      items: claimableItems.map(toSerializableClaimableItem),
    });
  }, [displayedItems, hiddenApprovals, navigation]);

  // Get count of claimable (non-hidden) items
  const claimableCount = displayedItems.filter(
    (item) => item.isClaimable && !hiddenApprovals.has(item.id)
  ).length;

  const toggleHiddenByHand = useCallback(
    (item: ClaimableItem) => {
      if (hiddenApprovals.has(item.id)) {
        unhideApproval(item.id);
      } else {
        hideApproval(item.id);
      }
    },
    [hiddenApprovals, hideApproval, unhideApproval]
  );

  // Render right swipe actions (hide/unhide)
  const renderRightActions = useCallback(
    (item: ClaimableItem) => {
      const isHidden = hiddenApprovals.has(item.id);
      const ink = isHidden ? theme.colors.buttonText : theme.colors.onError;
      return (
        <TouchableOpacity
          style={[
            styles.swipeAction,
            {
              backgroundColor: isHidden
                ? theme.colors.primary
                : theme.colors.error,
            },
          ]}
          onPress={() => toggleHiddenByHand(item)}
        >
          <Ionicons
            name={isHidden ? 'eye-outline' : 'eye-off-outline'}
            size={24}
            color={ink}
          />
          <Text style={[styles.swipeActionText, { color: ink }]}>
            {isHidden ? 'Unhide' : 'Hide'}
          </Text>
        </TouchableOpacity>
      );
    },
    [
      hiddenApprovals,
      toggleHiddenByHand,
      styles,
      theme.colors.primary,
      theme.colors.buttonText,
      theme.colors.error,
      theme.colors.onError,
    ]
  );

  // Render header right action (Claim All button)
  const renderHeaderRight = () => {
    if (claimableCount === 0) return null;
    return (
      <GlassButton
        label="Claim All"
        variant="primary"
        size="sm"
        style={styles.claimAll}
        onPress={handleClaimAll}
        icon="flash"
      />
    );
  };

  const renderEmptyState = useCallback(
    () => (
      <GlassSurface level={2} noBlur style={styles.emptyContainer}>
        <View style={styles.emptyIconContainer}>
          <Ionicons
            name="gift-outline"
            size={44}
            color={styles.emptyIcon.color}
          />
        </View>
        {hiddenCount > 0 ? (
          <>
            <Text style={styles.emptyTitle}>Nothing to Claim Right Now</Text>
            <Text style={styles.emptySubtitle}>
              {hiddenCount === 1
                ? '1 token is hidden.'
                : `${hiddenCount} tokens are hidden.`}
            </Text>
            <GlassButton
              label="Show Hidden"
              onPress={toggleShowHidden}
              style={styles.showHidden}
            />
          </>
        ) : (
          <>
            <Text style={styles.emptyTitle}>No Claimable Tokens</Text>
            <Text style={styles.emptySubtitle}>
              When someone approves tokens for you to claim, they will appear
              here.
            </Text>
          </>
        )}
      </GlassSurface>
    ),
    [styles, hiddenCount, toggleShowHidden]
  );

  // Render loading state
  const renderLoadingState = useCallback(
    () => (
      <GlassSurface level={2} noBlur style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
        <Text style={styles.loadingText}>Loading claimable tokens...</Text>
      </GlassSurface>
    ),
    [styles, theme.colors.primary]
  );

  // Empty slot doubles as the initial-load placeholder so pull-to-refresh
  // stays available in both states. Memoized: an unstable component identity
  // makes VirtualizedList remount the empty subtree on every render.
  const showLoadingState = isLoading && !isRefreshing;
  const renderListEmpty = useCallback(() => {
    if (loadError) {
      return (
        <ErrorStateView
          error={loadError}
          fallbackMessage="Couldn't load claimable tokens."
          onRetry={handleRefresh}
          testID="claimable-error"
        />
      );
    }
    return showLoadingState ? renderLoadingState() : renderEmptyState();
  }, [
    loadError,
    handleRefresh,
    showLoadingState,
    renderLoadingState,
    renderEmptyState,
  ]);

  // With no rows to show, the list's empty slot reports the failed load.
  let degradedText: string | null = null;
  if (loadError) {
    if (displayedItems.length > 0) {
      degradedText = "Couldn't refresh claimable tokens.";
    }
  } else if (hasPartialFailure) {
    degradedText = "Some claim statuses couldn't be checked.";
  }

  // Summary + pending-refresh banner scroll with the list, as before.
  const renderListHeader = () => {
    if (displayedItems.length === 0) return null;

    return (
      <>
        {/* Pending refresh indicator */}
        {isPendingRefresh && (
          <Animated.View style={pulseAnimatedStyle}>
            <GlassBanner noBlur style={styles.pendingRefreshBanner}>
              <ActivityIndicator size="small" color={theme.colors.primary} />
              <Text style={styles.pendingRefreshText}>
                Updating claim status...
              </Text>
            </GlassBanner>
          </Animated.View>
        )}

        {/* Summary card */}
        <GlassCard
          variant="medium"
          noBlur
          padding="md"
          style={styles.summaryCard}
        >
          <View style={styles.summaryRow}>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryValue}>{visibleCount}</Text>
              <Text style={styles.summaryLabel}>Available</Text>
            </View>
            <View style={styles.summaryDivider} />
            <View style={styles.summaryItem}>
              <Text style={styles.summaryValue}>{claimableCount}</Text>
              <Text style={styles.summaryLabel}>Claimable</Text>
            </View>
            {hiddenCount > 0 && (
              <>
                <View style={styles.summaryDivider} />
                <View style={styles.summaryItem}>
                  <Text style={styles.summaryValue}>{hiddenCount}</Text>
                  <Text style={styles.summaryLabel}>Hidden</Text>
                </View>
              </>
            )}
          </View>
        </GlassCard>
      </>
    );
  };

  // Each row keeps its own Swipeable. FlatList keys cells by `keyExtractor`
  // and mounts/unmounts them (it does not reuse instances across items), so a
  // row's open/closed swipe state stays bound to its own item.
  const renderItem = useCallback(
    ({ item }: { item: ClaimableItem }) => {
      const isHidden = hiddenApprovals.has(item.id);
      const row = (
        <ClaimableTokenItem
          item={item}
          onPress={() => handleItemPress(item)}
          isHidden={isHidden}
          onToggleHidden={() => toggleHiddenByHand(item)}
        />
      );
      // Hidden already: a swipe to hide it would do nothing visible.
      if (isInsufficient(item) && !isHidden) return row;
      return (
        <ReanimatedSwipeable
          renderRightActions={() => renderRightActions(item)}
          overshootRight={false}
        >
          {row}
        </ReanimatedSwipeable>
      );
    },
    [hiddenApprovals, renderRightActions, handleItemPress, toggleHiddenByHand]
  );

  const keyExtractor = useCallback((item: ClaimableItem) => item.id, []);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Claimable Tokens"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
          rightAction={renderHeaderRight()}
        />

        {/* Degraded state: the rows are from an earlier load, or at least one
            owner balance could not be fetched, so some rows show an unknown
            claim status rather than a real one. */}
        {degradedText !== null && (
          <GlassBanner
            style={styles.degradedBanner}
            accessibilityRole="alert"
            testID="claimable-degraded-banner"
          >
            <Ionicons
              name="warning-outline"
              size={18}
              color={styles.degradedText.color}
            />
            <Text style={styles.degradedText}>{degradedText}</Text>
            <TouchableOpacity
              onPress={handleRefresh}
              accessibilityRole="button"
              accessibilityLabel={
                loadError
                  ? 'Retry loading claimable tokens'
                  : 'Retry loading claim statuses'
              }
              style={styles.retryButton}
              testID="claimable-degraded-retry"
            >
              <Text style={styles.degradedRetryText}>Retry</Text>
            </TouchableOpacity>
          </GlassBanner>
        )}

        {/* Hidden toggle */}
        {hiddenCount > 0 && (
          <TouchableOpacity
            style={styles.hiddenToggle}
            onPress={toggleShowHidden}
          >
            <Ionicons
              name={showHidden ? 'eye' : 'eye-off'}
              size={18}
              color={styles.hiddenToggleText.color}
            />
            <Text style={styles.hiddenToggleText}>
              {showHidden
                ? `Showing ${hiddenCount} hidden`
                : `${hiddenCount} hidden`}
            </Text>
            <Ionicons
              name={showHidden ? 'chevron-up' : 'chevron-down'}
              size={16}
              color={styles.hiddenToggleText.color}
            />
          </TouchableOpacity>
        )}

        <Animated.FlatList
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          data={displayedItems}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          contentContainerStyle={tabBar.content(
            displayedItems.length === 0
              ? styles.emptyListContent
              : styles.scrollContent
          )}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={theme.colors.primary}
            />
          }
          // Passed as an element, not a component reference: the header holds
          // a running Reanimated banner, and an unstable component identity
          // would make VirtualizedList remount it on every render.
          // `?? undefined`: RN 0.88's VirtualizedList types reject null.
          ListHeaderComponent={renderListHeader() ?? undefined}
          ListEmptyComponent={renderListEmpty}
          // Rows are variable height (token name/amount wrapping), so no
          // getItemLayout here — a wrong fixed height breaks scrolling.
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={11}
          // Left off as before: clipping detaches and reattaches native views
          // on Android (see SafeBlurView). The header and rows now mount no
          // blur view, so this is a precaution rather than a requirement.
          removeClippedSubviews={false}
        />
        <InsufficientClaimSheet
          item={explainedItem}
          onClose={closeExplanation}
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
    claimAll: { minHeight: 44 },
    showHidden: { marginTop: theme.spacing.lg },
    scrollView: {
      flex: 1,
    },
    scrollContent: {
      padding: 16,
      paddingBottom: 32,
    },
    emptyListContent: {
      flexGrow: 1,
      justifyContent: 'center',
      padding: 16,
    },
    hiddenToggle: {
      minHeight: 44,
      alignSelf: 'center',
      marginTop: theme.spacing.sm,
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.xl,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 8,
      paddingHorizontal: 16,
      gap: 6,
    },
    hiddenToggleText: {
      fontSize: 13,
      color: theme.colors.textSecondary,
    },
    degradedBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: theme.colors.warning,
      borderRadius: theme.borderRadius.md,
      marginHorizontal: 16,
      marginTop: 8,
      paddingVertical: 10,
      paddingHorizontal: 12,
      gap: 8,
    },
    degradedText: {
      flex: 1,
      fontSize: 13,
      color: theme.colors.warning,
    },
    retryButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    degradedRetryText: {
      fontSize: 13,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    pendingRefreshBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.md,
      paddingVertical: 12,
      paddingHorizontal: 16,
      marginBottom: 16,
      gap: 10,
    },
    pendingRefreshText: {
      fontSize: 14,
      color: theme.colors.primaryDark,
      fontWeight: '500',
    },
    summaryCard: {
      marginBottom: 16,
    },
    summaryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-around',
    },
    summaryItem: {
      alignItems: 'center',
      flex: 1,
    },
    summaryValue: {
      ...theme.typography.heading2,
      fontVariant: ['tabular-nums'],
      color: theme.colors.text,
    },
    summaryLabel: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    summaryDivider: {
      width: 1,
      height: 32,
      backgroundColor: theme.colors.border,
    },
    swipeAction: {
      justifyContent: 'center',
      alignItems: 'center',
      width: 80,
      marginBottom: 8,
      // The row's own radius: a smaller one shows behind the row's corners.
      borderRadius: theme.borderRadius.xl,
    },
    swipeActionText: {
      fontSize: 12,
      fontWeight: '500',
      marginTop: 4,
    },
    emptyContainer: {
      borderRadius: theme.borderRadius.xl,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.xxl,
      paddingHorizontal: 32,
    },
    emptyIconContainer: {
      width: 84,
      height: 84,
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.colors.primaryLight,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: 24,
    },
    emptyIcon: {
      color: theme.colors.primaryDark,
    },
    emptyTitle: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      marginBottom: 8,
      textAlign: 'center',
    },
    emptySubtitle: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    loadingContainer: {
      borderRadius: theme.borderRadius.xl,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.xxl,
    },
    loadingText: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginTop: 12,
    },
  });
