import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import HomeEmptyState from '@/components/wallet/HomeEmptyState';
import WalletLoadFailedBanner from '@/components/wallet/WalletLoadFailedBanner';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  RefreshControl,
  Pressable,
  Alert,
  ActivityIndicator,
  BackHandler,
  type ListRenderItemInfo,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import {
  useNavigation,
  CommonActions,
  CompositeNavigationProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type {
  WalletStackParamList,
  RootStackParamList,
} from '@/navigation/AppNavigator';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withDelay,
  withSpring,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import { AssetBalance } from '@/types/wallet';
import { useAuth } from '@/contexts/AuthContext';
import {
  useActiveAccount,
  useWalletStore,
  useActiveAccountBalance,
  useAccountEnvoiName,
} from '@/store/walletStore';
import { NetworkService, NetworkStatus } from '@/services/network';
import { shouldSkipForOffline } from '@/services/network/offline';
import { fiatValueOfBalance } from '@/utils/fiatValue';
import { unresolvedAssetsText } from '@/utils/unresolvedAssets';
import { formatCurrency } from '@/utils/formatting';
import {
  useCurrentNetwork,
  useCurrentNetworkConfig,
  useIsNetworkSwitching,
} from '@/store/networkStore';
import { NetworkId } from '@/types/network';
import AccountListModal from '@/components/account/AccountListModal';
import UniversalHeader from '@/components/common/UniversalHeader';
import AddAccountModal from '@/components/account/AddAccountModal';
import { PeraAttribution } from '@/components/pera/PeraAttribution';
import { networkCapability } from '@/services/network/config';
import AssetItem from '@/components/assets/AssetItem';
import AccountAvatar from '@/components/account/AccountAvatar';
import AccountAddressLine from '@/components/wallet/AccountAddressLine';
import {
  AssetsCard,
  AssetsCardBottom,
  useContentHeight,
} from '@/components/wallet/AssetsCard';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import { FIT_ONE_LINE, useEnlargedText } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import AssetOptInModal from '@/components/assets/AssetOptInModal';
import AssetFilterModal from '@/components/assets/AssetFilterModal';
import type { AssetFilterSettings } from '@/components/assets/AssetFilterModal';
import { GlassSurface } from '@/components/common/GlassSurface';
import { SailScene } from '@/components/wallet/SailScene';
import {
  balanceDecimalSeparator,
  splitBalanceForDisplay,
} from '@/utils/splitBalanceForDisplay';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { useMotion } from '@/hooks/useMotion';
import { GlassButton } from '@/components/common/GlassButton';
import { NFTBackground } from '@/components/common/NFTBackground';
import { useTheme } from '@/contexts/ThemeContext';
import { springConfigs } from '@/utils/animations';
import ClaimableBanner from '@/components/claimable/ClaimableBanner';
import NetworkPill from '@/components/network/NetworkPill';
import {
  useClaimableStore,
  useVisibleClaimableCountForAccount,
} from '@/store/claimableStore';
import UpdateBanner from '@/components/update/UpdateBanner';
import RemovedAccountNoticeHost from '@/components/account/RemovedAccountNoticeHost';
import FoundAccountsNoticeHost from '@/components/account/FoundAccountsNoticeHost';
import { useUpdateStore } from '@/store/updateStore';
import { useUpdates } from 'expo-updates';
import OnboardingOptionsModal from '@/components/onboarding/OnboardingOptionsModal';
import SignerModeBanner from '@/components/remoteSigner/SignerModeBanner';
import { useHomeBackupReminder } from '@/store/useHomeBackupReminder';
import BackupWarningBanner from '@/components/wallet/BackupWarningBanner';
import RestoreResultNotice from '@/components/wallet/RestoreResultNotice';
import NotificationsOfferBanner from '@/components/notifications/NotificationsOfferBanner';
import { useNotificationsOffer } from '@/hooks/useNotificationsOffer';
import ControlledByNotice from '@/components/wallet/ControlledByNotice';
import { useAppMode, useRemoteSignerStore } from '@/store/remoteSignerStore';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import { StatusRegion } from '@/components/common/StatusRegion';
import { BalanceRefreshIndicator } from '@/components/common/BalanceRefreshIndicator';
import {
  getUserFacingMessage,
  mapError,
  toErrorAlert,
} from '@/utils/errorMapping';
import { useConnectivity } from '@/hooks/useConnectivity';
import { useHomeBalanceAutoRefresh } from '@/hooks/useHomeBalanceAutoRefresh';
import {
  refreshCrossNetworkTotal,
  useCrossNetworkTotal,
} from '@/hooks/useCrossNetworkTotal';
import { useCrossNetworkTotalStore } from '@/store/crossNetworkTotalStore';

// Rows are at least 64 high: these fill a tall phone below the shortest header.
const INITIAL_ROWS = 10;
const NO_ASSETS: AssetBalance[] = [];
const assetKey = (asset: AssetBalance) =>
  `${asset.assetType || 'asa'}-${asset.assetId}`;

const BALANCE_LOAD_FAILED = "Couldn't load your balance.";
const BALANCE_REFRESH_FAILED = "Couldn't refresh your balance.";

/**
 * TASK-318: extracted from the account-change effect inside HomeScreen. The
 * React Compiler cannot lower conditionals inside try/catch ("Support value
 * blocks within a try/catch statement"), and any unsupported syntax anywhere in
 * the component bails compilation of the whole component — module scope is
 * outside the compiler's purview. The refs are the component's live
 * activeAccountIdRef/networkRef, re-checked after every await so a stale run
 * (another account, or a network switch) can never write to the wrong view.
 */
async function loadHomeAccountData({
  accountId,
  networkId,
  activeAccountIdRef,
  networkRef,
  setNetworkStatus,
  setNetworkStatusError,
  loadAccountBalance,
  loadAccountTransactions,
  loadEnvoiName,
}: {
  accountId: string;
  networkId: NetworkId;
  activeAccountIdRef: { current: string | undefined };
  networkRef: { current: NetworkId };
  setNetworkStatus: (status: NetworkStatus) => void;
  setNetworkStatusError: (error: unknown) => void;
  loadAccountBalance: (accountId: string) => Promise<unknown>;
  loadAccountTransactions: (accountId: string) => Promise<unknown>;
  loadEnvoiName: (accountId: string) => Promise<unknown>;
}): Promise<void> {
  const isCurrent = () =>
    networkRef.current === networkId &&
    activeAccountIdRef.current === accountId;
  try {
    // Kick the health check off CONCURRENTLY with the balance load instead of
    // awaiting it first. The service dedups/caches by NetworkId within a short
    // TTL, so on cold boot this reuses the status networkStore already fetched
    // during init (or shares its in-flight probe) rather than issuing a
    // duplicate ~15s request, and never delays the first balance.
    const networkHealthPromise = NetworkService.getInstance()
      .checkNetworkHealth()
      .then((status) => {
        if (isCurrent()) {
          setNetworkStatus(status);
          setNetworkStatusError(null);
        }
      })
      .catch((error) => {
        console.warn('[HomeScreen] Network health check failed:', error);
        if (isCurrent()) {
          setNetworkStatusError(error);
        }
      });

    // Trigger cache-first balance loading (will use cached data if available)
    // This will show cached data immediately and refresh in background if needed
    await loadAccountBalance(accountId);

    // Check before loading additional data
    if (!isCurrent()) {
      console.log(
        '[HomeScreen] Network or account changed after balance, aborting'
      );
      return;
    }

    await Promise.all([
      loadAccountTransactions(accountId),
      loadEnvoiName(accountId),
      // Already running concurrently (self-handles state + errors); await it
      // here only so it settles within loadData rather than dangling.
      networkHealthPromise,
    ]);
  } catch (error) {
    // The store loaders record their own per-account error, so this outer
    // catch only ever sees failures outside them. It used to be console-only;
    // surface it so the screen is never silent.
    console.error('Failed to load account data:', error);
    if (isCurrent()) {
      setNetworkStatusError(error);
    }
  }
}

export default function HomeScreen() {
  const tabBar = useTabBarLayout();
  // `networkStatus` used to be written twice and read nowhere (TASK-40 / R-03).
  // It, and the health-check failure below, now drive the network notice.
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(
    null
  );
  const [networkStatusError, setNetworkStatusError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isAccountModalVisible, setIsAccountModalVisible] = useState(false);
  const [isAddAccountModalVisible, setIsAddAccountModalVisible] =
    useState(false);
  const [isAssetOptInModalVisible, setIsAssetOptInModalVisible] =
    useState(false);
  const [isAssetFilterModalVisible, setIsAssetFilterModalVisible] =
    useState(false);
  const [isOnboardingModalVisible, setIsOnboardingModalVisible] =
    useState(false);

  const navigation =
    useNavigation<
      CompositeNavigationProp<
        NativeStackNavigationProp<WalletStackParamList>,
        NativeStackNavigationProp<RootStackParamList>
      >
    >();
  const { updateActivity } = useAuth();
  const activeAccount = useActiveAccount();
  const currentNetwork = useCurrentNetwork();
  const currentNetworkConfig = useCurrentNetworkConfig();
  const styles = useThemedStyles(createStyles);
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const { scrollY, onScroll } = useHeaderFrost();
  const contentHeight = useContentHeight();
  const { reduced, move, tap } = useMotion();
  const { theme } = useTheme();

  // The optional total across the mainnets ("Show total across networks").
  const crossNetworkTotalEnabled = useCrossNetworkTotalStore(
    (state) => state.enabled
  );

  // Claimable tokens. The count is bound to the active account so the banner
  // never shows one account's claimable total under another's name during a
  // switch.
  const visibleClaimableCount = useVisibleClaimableCountForAccount(
    activeAccount?.address
  );
  const fetchApprovals = useClaimableStore((state) => state.fetchApprovals);

  // Latest active account, readable from async refresh callbacks without
  // re-arming them.
  const activeAccountAddressRef = React.useRef(activeAccount?.address);
  React.useEffect(() => {
    activeAccountAddressRef.current = activeAccount?.address;
  }, [activeAccount?.address]);

  // Remote signer mode
  const appMode = useAppMode();
  const isRemoteSignerInitialized = useRemoteSignerStore(
    (state) => state.isInitialized
  );
  const initializeRemoteSigner = useRemoteSignerStore(
    (state) => state.initialize
  );
  // OTA Updates
  const isUpdateAvailable = useUpdateStore((state) => state.isUpdateAvailable);
  const isDownloading = useUpdateStore((state) => state.isDownloading);
  const isInstalling = useUpdateStore((state) => state.isInstalling);
  const downloadAndInstall = useUpdateStore(
    (state) => state.downloadAndInstall
  );
  const dismissUpdate = useUpdateStore((state) => state.dismissUpdate);
  const setUpdateAvailable = useUpdateStore(
    (state) => state.setUpdateAvailable
  );
  const checkForUpdate = useUpdateStore((state) => state.checkForUpdate);

  // Use expo-updates hook to detect when update is pending (already downloaded by Expo)
  const { isUpdatePending, downloadedUpdate } = useUpdates();

  // Sync expo-updates state with our store
  // Note: isUpdatePending means Expo has already downloaded an update
  useEffect(() => {
    if (!__DEV__) {
      const updateId = downloadedUpdate?.updateId || null;
      if (isUpdatePending && updateId) {
        // Pass true for isDownloaded since Expo has already downloaded it
        setUpdateAvailable(updateId, true);
      }
    }
  }, [isUpdatePending, downloadedUpdate, setUpdateAvailable]);

  // Check for updates on app startup (silent - no toasts, just show banner if
  // available). TASK-318: run-once is enforced by the ref instead of an empty
  // dep array + exhaustive-deps suppression — ANY exhaustive-deps suppression
  // makes the React Compiler skip optimizing the entire component.
  const updateCheckRanRef = React.useRef(false);
  useEffect(() => {
    if (updateCheckRanRef.current) return;
    updateCheckRanRef.current = true;
    if (!__DEV__) {
      checkForUpdate({ silent: true });
    }
  }, [checkForUpdate]);

  // Entrance animations
  const balanceOpacity = useSharedValue(0);
  const balanceTranslateY = useSharedValue(reduced ? 0 : 20);
  const actionsOpacity = useSharedValue(0);
  const actionsTranslateY = useSharedValue(reduced ? 0 : 20);
  const assetsOpacity = useSharedValue(0);
  const assetsTranslateY = useSharedValue(reduced ? 0 : 20);

  // Trigger entrance animations. TASK-318: this effect sits ABOVE the
  // useAnimatedStyle calls and writes the shared values directly in its body
  // (formerly an inner `animateEntrance` closure below the style hooks). The
  // React Compiler's flow analysis freezes a value once a hook closure
  // captures it, so writes that came AFTER the useAnimatedStyle captures —
  // or from a nested closure — were compilation bailouts for this whole
  // component. (AirgapHomeScreen has always used this order.)
  useEffect(() => {
    // Balance card - immediate
    balanceOpacity.value = withTiming(1, {
      duration: move,
      easing: Easing.out(Easing.ease),
    });
    balanceTranslateY.value = reduced ? 0 : withSpring(0, springConfigs.smooth);

    // Actions - slight delay; assets - more delay. TASK-318: withDelay
    // replaces the setTimeout staggering — mutating a shared value from a
    // closure nested inside the effect was the last React Compiler bailout in
    // this component, and withDelay runs the stagger on the UI thread instead
    // of a JS timer (same visual result, no timer on the JS thread).
    actionsOpacity.value = withDelay(
      reduced ? 0 : tap,
      withTiming(1, {
        duration: move,
        easing: Easing.out(Easing.ease),
      })
    );
    actionsTranslateY.value = reduced
      ? 0
      : withDelay(tap, withSpring(0, springConfigs.smooth));
    assetsOpacity.value = withDelay(
      reduced ? 0 : tap * 2,
      withTiming(1, {
        duration: move,
        easing: Easing.out(Easing.ease),
      })
    );
    assetsTranslateY.value = reduced
      ? 0
      : withDelay(tap * 2, withSpring(0, springConfigs.smooth));
  }, [
    reduced,
    move,
    tap,
    balanceOpacity,
    balanceTranslateY,
    actionsOpacity,
    actionsTranslateY,
    assetsOpacity,
    assetsTranslateY,
  ]);

  const balanceAnimatedStyle = useAnimatedStyle(() => ({
    opacity: balanceOpacity.value,
    transform: [{ translateY: balanceTranslateY.value }],
  }));

  const actionsAnimatedStyle = useAnimatedStyle(() => ({
    opacity: actionsOpacity.value,
    transform: [{ translateY: actionsTranslateY.value }],
  }));

  const assetsAnimatedStyle = useAnimatedStyle(() => ({
    opacity: assetsOpacity.value,
    transform: [{ translateY: assetsTranslateY.value }],
  }));

  const initialize = useWalletStore((state) => state.initialize);
  const walletLoadFailed = useWalletStore((state) => state.walletLoadFailed);
  const walletLoadFailures = useWalletStore(
    (state) => state.walletLoadFailures
  );
  // Wallet-store hydration flag (F-48, TASK-182). This is the SAME signal the
  // splash readiness owner (AppStack) gates on, so the "Loading wallet..."
  // placeholder and the splash hide stay in lockstep. Once the store is
  // initialized its cached balances are already in `accountStates`, so real
  // content is renderable — never show the placeholder then, even while the
  // local `loading` flag is mid-flight on a redundant re-init. This closes the
  // gap where the splash could lift onto (or a redundant re-init could re-show)
  // the placeholder despite cached content being ready.
  const isWalletInitialized = useWalletStore((state) => state.isInitialized);
  const loadAccountTransactions = useWalletStore(
    (state) => state.loadAccountTransactions
  );
  const {
    balance: accountBalance,
    isLoading: isBalanceLoading,
    isMissing: isBalanceMissing,
    isRefreshingStale,
    // Exposed by the store since forever but destructured by no consumer, so
    // balance failures rendered as "no balance" (TASK-40 / U-03).
    error: balanceError,
  } = useActiveAccountBalance();
  // The network the balance was read on, as the store recorded it, so a
  // network switch can never file one network's value under another's.
  const activeBalanceNetworkId = useWalletStore(
    (state) =>
      state.accountStates[state.wallet?.activeAccountId ?? '']?.balanceNetworkId
  );
  // Only a balance whose first load has not finished has no time of its own.
  const activeBalanceIsPartial = useWalletStore((state) => {
    const active = state.accountStates[state.wallet?.activeAccountId ?? ''];
    return active?.balance && active.balanceLastUpdated === 0
      ? true
      : undefined;
  });
  const crossNetworkTotal = useCrossNetworkTotal(activeAccount?.address, {
    networkId: activeBalanceNetworkId,
    balance: accountBalance,
    partial: activeBalanceIsPartial,
  });
  const {
    nameInfo: envoiNameInfo,
    isLoading: isEnvoiLoading,
    reload: reloadEnvoiName,
  } = useAccountEnvoiName(activeAccount?.id || '');
  const loadEnvoiName = useWalletStore((state) => state.loadEnvoiName);

  // Retry must FORCE: the hook's `reload` is unforced and `loadAccountBalance`
  // returns early on a fresh cached balance, so after a failed forced refresh
  // (e.g. post-transaction) an unforced retry would be a silent no-op.
  const loadAccountBalance = useWalletStore(
    (state) => state.loadAccountBalance
  );

  // Asset filter settings - use individual hooks to avoid unnecessary re-renders
  const assetSortBy = useWalletStore((state) => state.assetSortBy);
  const assetSortOrder = useWalletStore((state) => state.assetSortOrder);
  const assetFilterBalanceThreshold = useWalletStore(
    (state) => state.assetFilterBalanceThreshold
  );
  const assetFilterValueThreshold = useWalletStore(
    (state) => state.assetFilterValueThreshold
  );
  const assetNativeTokensFirst = useWalletStore(
    (state) => state.assetNativeTokensFirst
  );
  const setAssetSortBy = useWalletStore((state) => state.setAssetSortBy);
  const setAssetSortOrder = useWalletStore((state) => state.setAssetSortOrder);
  const setAssetFilterBalanceThreshold = useWalletStore(
    (state) => state.setAssetFilterBalanceThreshold
  );
  const setAssetFilterValueThreshold = useWalletStore(
    (state) => state.setAssetFilterValueThreshold
  );
  const setAssetNativeTokensFirst = useWalletStore(
    (state) => state.setAssetNativeTokensFirst
  );
  const resetAssetFilterSettings = useWalletStore(
    (state) => state.resetAssetFilterSettings
  );

  // Combined settings object for modal (memoized to prevent re-renders)
  const assetFilterSettings = React.useMemo(
    () => ({
      sortBy: assetSortBy,
      sortOrder: assetSortOrder,
      balanceThreshold: assetFilterBalanceThreshold,
      valueThreshold: assetFilterValueThreshold,
      nativeTokensFirst: assetNativeTokensFirst,
    }),
    [
      assetSortBy,
      assetSortOrder,
      assetFilterBalanceThreshold,
      assetFilterValueThreshold,
      assetNativeTokensFirst,
    ]
  );

  // Connectivity (TASK-40). The app-wide OfflineBanner already owns the "you
  // are offline" message, so Home only uses this to avoid stacking a redundant
  // second notice for the same condition.
  const { isOffline } = useConnectivity();

  // The node/indexer being down while the device is online is a distinct
  // failure from being offline, and was previously invisible: `networkStatus`
  // was written twice and read nowhere.
  //
  // `fallbackMessage` carries the wording for the derived (non-thrown) cases —
  // the mapper owns the phrasing whenever there is a real error to classify,
  // and falls back to this sentence when there is nothing to classify.
  const currentNetworkName = currentNetworkConfig.name;
  const networkNotice = React.useMemo((): {
    error: unknown;
    fallbackMessage: string;
  } | null => {
    if (isOffline) return null;
    const unreachable = `Can't reach ${currentNetworkName} right now.`;
    if (networkStatusError) {
      return {
        error: networkStatusError,
        fallbackMessage: unreachable,
      };
    }
    if (!networkStatus) return null;
    if (!networkStatus.isConnected) {
      return { error: unreachable, fallbackMessage: unreachable };
    }
    if (!networkStatus.indexerHealth) {
      const message =
        'The transaction indexer is unavailable, so balances and history may be out of date.';
      return { error: message, fallbackMessage: message };
    }
    return null;
  }, [isOffline, networkStatus, networkStatusError, currentNetworkName]);

  const activeBalanceError = balanceError;
  const hasBalanceData = !!accountBalance;
  // What each notice shows, for a screen reader.
  const networkNoticeMessage = networkNotice
    ? mapError(networkNotice.error, {
        fallbackMessage: networkNotice.fallbackMessage,
      }).message
    : null;
  const loadFailedMessage =
    activeBalanceError && !hasBalanceData
      ? getUserFacingMessage(activeBalanceError, {
          fallbackMessage: BALANCE_LOAD_FAILED,
        })
      : null;
  const staleBalanceMessage =
    activeBalanceError && hasBalanceData
      ? mapError(activeBalanceError, {
          fallbackMessage: BALANCE_REFRESH_FAILED,
        }).message
      : null;
  // TASK-318: depend on a plain local rather than `activeAccount?.id` so the
  // React Compiler's inferred deps match the manual list — the mismatch made it
  // skip compiling (auto-memoizing) this entire component.
  const activeAccountId = activeAccount?.id;
  useHomeBalanceAutoRefresh(activeAccountId, appMode !== 'signer');
  // An account can be left with no balance, no error and no load to bring one
  // (its state was rebuilt while its result was dropped), which would show as
  // loading for good. Load it; a failure sets an error, which ends this. A load
  // that has not raised its flag yet is joined, not repeated.
  useEffect(() => {
    if (activeAccountId && isBalanceMissing) {
      void loadAccountBalance(activeAccountId);
    }
  }, [activeAccountId, isBalanceMissing, loadAccountBalance]);
  const retryBalance = React.useCallback(() => {
    if (activeAccountId) {
      void loadAccountBalance(activeAccountId, true);
    }
  }, [loadAccountBalance, activeAccountId]);

  // TASK-318: declared ABOVE the mount effect that calls it (was below, which
  // the React Compiler reports as use-before-declare and refuses to reason
  // about). Body unchanged.
  const initializeWallet = async () => {
    try {
      // NOTE: no setLoading(true) here. `loading` initializes to true and this
      // function's single caller is the mount effect, so the set was a no-op —
      // and a synchronous setState inside an effect is a React Compiler
      // bailout for this whole component (TASK-318).
      await initialize();
    } catch (error) {
      console.error('Failed to initialize wallet:', error);
      // Was a hardcoded generic alert; now routed through the central mapper
      // (TASK-41) so the user gets a real reason and a next step.
      const { title, message } = toErrorAlert(error, {
        fallbackMessage: 'Failed to load wallet data.',
        fallbackTitle: 'Error',
      });
      Alert.alert(title, message);
    }
    // Was a `finally` — the React Compiler cannot lower try/finally yet
    // (TASK-318). The catch above never rethrows, so clearing the flag after
    // the try block is equivalent.
    setLoading(false);
  };

  // Load wallet data and mark activity once when Home mounts. Kept separate from
  // the remote-signer effect below so that the remote-signer store flipping
  // isInitialized false→true does not re-trigger walletStore.initialize() (a
  // redundant accountStates rebuild + balance refetch/flicker on cold start).
  //
  // TASK-318: gated on the store NOT already being hydrated. serviceBootstrap
  // (F-03) always kicks off walletStore.initialize() well before Home mounts,
  // and the store's coalescer only dedupes calls while that pass is IN FLIGHT.
  // On a cold start the bootstrap pass completes (~1.4s) before this effect
  // fires (~3.3s, delayed by Home's own first render), so an unconditional
  // call here re-ran the ENTIRE init — every persisted key re-read,
  // accountStates rebuilt, extra renders — on every cold start. When the
  // bootstrap pass is still in flight, isInitialized is false and the call
  // below joins it via the coalescer; if it never ran, this path self-heals.
  // (AirgapHomeScreen has carried this same guard all along.)
  //
  // Run-once is enforced by the ref, not an empty dep array — an
  // exhaustive-deps suppression here made the React Compiler skip this whole
  // component (TASK-318). The listed deps may churn identity; the ref makes
  // re-runs no-ops, preserving the original once-on-mount semantics.
  const mountInitRanRef = React.useRef(false);
  useEffect(() => {
    if (mountInitRanRef.current) return;
    mountInitRanRef.current = true;
    if (!useWalletStore.getState().isInitialized) {
      initializeWallet();
    }
    updateActivity();
  }, [initializeWallet, updateActivity]);

  // Initialize the remote-signer store (used to resolve app mode) once it is not
  // yet initialized. This runs independently of the wallet init above.
  useEffect(() => {
    if (!isRemoteSignerInitialized) {
      initializeRemoteSigner();
    }
  }, [isRemoteSignerInitialized, initializeRemoteSigner]);

  // Handle Android back button for local modals
  useEffect(() => {
    const backHandler = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        // Close modals in order of priority (most recently likely opened first)
        if (isAssetFilterModalVisible) {
          setIsAssetFilterModalVisible(false);
          return true;
        }
        if (isAssetOptInModalVisible) {
          setIsAssetOptInModalVisible(false);
          return true;
        }
        if (isAddAccountModalVisible) {
          setIsAddAccountModalVisible(false);
          return true;
        }
        if (isAccountModalVisible) {
          setIsAccountModalVisible(false);
          return true;
        }
        return false; // Let default back behavior happen
      }
    );

    return () => backHandler.remove();
  }, [
    isAccountModalVisible,
    isAddAccountModalVisible,
    isAssetOptInModalVisible,
    isAssetFilterModalVisible,
  ]);

  // Track the current network and account to prevent race conditions
  const networkRef = React.useRef(currentNetwork);
  const activeAccountIdRef = React.useRef(activeAccount?.id);

  // Update refs when dependencies change
  React.useEffect(() => {
    networkRef.current = currentNetwork;
    activeAccountIdRef.current = activeAccount?.id;
  }, [currentNetwork, activeAccount?.id]);

  // Load data when the active account or the network changes. A switch
  // clears the previous network's balances and history, so this reloads them
  // on the new one. TASK-318: the body lives in module-scope
  // loadHomeAccountData — the React Compiler cannot lower conditionals inside
  // try/catch, so keeping the try inline was a whole-component compilation
  // bailout. All reactive inputs are passed explicitly; the stale-closure
  // protections (networkRef/activeAccountIdRef re-checks after every await)
  // ride along inside the extracted function.
  useEffect(() => {
    if (!activeAccountId) return;

    void loadHomeAccountData({
      accountId: activeAccountId,
      networkId: currentNetwork,
      activeAccountIdRef,
      networkRef,
      setNetworkStatus,
      setNetworkStatusError,
      loadAccountBalance,
      loadAccountTransactions,
      loadEnvoiName,
    });
    // TASK-318: the dep list is honest (a suppression here made the React
    // Compiler skip this whole component). The loader fns are all zustand
    // store selections — stable identities by construction — so listing them
    // cannot loop. The reload key is activeAccountId + currentNetwork.
  }, [
    activeAccountId,
    currentNetwork,
    loadAccountBalance,
    loadAccountTransactions,
    loadEnvoiName,
  ]);

  const handleUserInteraction = () => {
    updateActivity();
  };

  const filterAndSortSingleNetworkAssets = React.useCallback(
    (assets: AssetBalance[]) => {
      let filtered = [...assets];

      // Apply balance threshold filter
      if (
        assetFilterBalanceThreshold !== null &&
        assetFilterBalanceThreshold > 0
      ) {
        filtered = filtered.filter((asset) => {
          const amount =
            typeof asset.amount === 'bigint'
              ? Number(asset.amount)
              : asset.amount;
          const normalizedBalance = amount / 10 ** asset.decimals;
          return normalizedBalance >= assetFilterBalanceThreshold!;
        });
      }

      // Apply value threshold filter (USD)
      if (assetFilterValueThreshold !== null && assetFilterValueThreshold > 0) {
        filtered = filtered.filter((asset) => {
          if (!asset.usdValue || !asset.amount) return false;

          const unitPrice = parseFloat(asset.usdValue);
          const amount =
            typeof asset.amount === 'bigint'
              ? Number(asset.amount)
              : asset.amount;
          const normalizedBalance = amount / 10 ** asset.decimals;
          const totalUsdValue = normalizedBalance * unitPrice;

          return totalUsdValue >= assetFilterValueThreshold!;
        });
      }

      // Sort assets
      filtered.sort((a, b) => {
        // If nativeTokensFirst is enabled, always put native tokens (assetId 0) first
        if (assetNativeTokensFirst) {
          const aIsNative = a.assetId === 0;
          const bIsNative = b.assetId === 0;

          if (aIsNative && !bIsNative) return -1;
          if (!aIsNative && bIsNative) return 1;
          // If both are native or both are non-native, continue with normal sorting
        }

        let compareValue = 0;

        if (assetSortBy === 'name') {
          const nameA = (
            a.name ||
            a.unitName ||
            a.symbol ||
            `Asset ${a.assetId}`
          ).toLowerCase();
          const nameB = (
            b.name ||
            b.unitName ||
            b.symbol ||
            `Asset ${b.assetId}`
          ).toLowerCase();
          compareValue = nameA.localeCompare(nameB);
        } else if (assetSortBy === 'balance') {
          const amountA =
            typeof a.amount === 'bigint' ? Number(a.amount) : a.amount;
          const normalizedBalanceA = amountA / 10 ** a.decimals;

          const amountB =
            typeof b.amount === 'bigint' ? Number(b.amount) : b.amount;
          const normalizedBalanceB = amountB / 10 ** b.decimals;

          compareValue = normalizedBalanceA - normalizedBalanceB;
        } else if (assetSortBy === 'value') {
          let valueA = 0;
          if (a.usdValue && a.amount) {
            const unitPrice = parseFloat(a.usdValue);
            const amount =
              typeof a.amount === 'bigint' ? Number(a.amount) : a.amount;
            const normalizedBalance = amount / 10 ** a.decimals;
            valueA = normalizedBalance * unitPrice;
          }

          let valueB = 0;
          if (b.usdValue && b.amount) {
            const unitPrice = parseFloat(b.usdValue);
            const amount =
              typeof b.amount === 'bigint' ? Number(b.amount) : b.amount;
            const normalizedBalance = amount / 10 ** b.decimals;
            valueB = normalizedBalance * unitPrice;
          }

          compareValue = valueA - valueB;
        }

        return assetSortOrder === 'asc' ? compareValue : -compareValue;
      });

      return filtered;
    },
    [
      assetSortBy,
      assetSortOrder,
      assetFilterBalanceThreshold,
      assetFilterValueThreshold,
      assetNativeTokensFirst,
    ]
  );

  const handleAssetPress = useCallback(
    (asset: AssetBalance) => {
      if (!activeAccountId) return;
      // The asset's network: should it stop being the active one before the
      // screen opens, AssetDetail offers the switch instead of showing another
      // network's asset under the same id.
      navigation.navigate('AssetDetail', {
        assetName:
          asset.name ||
          asset.symbol ||
          asset.unitName ||
          `Asset ${asset.assetId}`,
        assetId: asset.assetId,
        accountId: activeAccountId,
        networkId: currentNetwork,
      });
    },
    [activeAccountId, navigation, currentNetwork]
  );

  // Built apart from the list, so that its row is rendered only when the native
  // balance or price changes.
  const nativeAmount = accountBalance?.amount;
  const nativePrice = accountBalance?.nativePrice;
  const nativeAsset = React.useMemo(
    (): AssetBalance | null =>
      nativeAmount === undefined
        ? null
        : {
            assetId: 0,
            amount: nativeAmount,
            decimals: currentNetworkConfig.nativeDecimals,
            name: currentNetworkConfig.nativeToken,
            symbol: currentNetworkConfig.nativeToken,
            assetType: 'asa',
            usdValue: nativePrice?.toString(),
          },
    [nativeAmount, nativePrice, currentNetworkConfig]
  );

  // The native token and all other assets, filtered and sorted.
  const heldAssets = accountBalance?.assets;
  const singleNetworkAssets = React.useMemo(
    () =>
      nativeAsset
        ? filterAndSortSingleNetworkAssets([nativeAsset, ...(heldAssets || [])])
        : NO_ASSETS,
    [nativeAsset, heldAssets, filterAndSortSingleNetworkAssets]
  );
  const showAssets =
    !!activeAccount &&
    !(activeBalanceError && !hasBalanceData) &&
    !isBalanceLoading;
  const listedAssets = showAssets ? singleNetworkAssets : NO_ASSETS;
  const showPera =
    !!networkCapability(currentNetwork, 'assetMetadata') &&
    listedAssets.some((asset) => asset.assetId !== 0);

  const renderAsset = useCallback(
    ({ item }: ListRenderItemInfo<AssetBalance>) => {
      const isNative = item.assetId === 0;
      return (
        <AssetItem
          asset={item}
          isNative={isNative}
          nativePrice={isNative ? nativePrice : undefined}
          onPress={handleAssetPress}
        />
      );
    },
    [nativePrice, handleAssetPress]
  );

  const loadAccountData = async () => {
    if (!activeAccount) return;
    // TASK-318: plain locals read OUTSIDE the try — conditional/logical
    // expressions inside a try/catch are a React Compiler whole-component
    // bailout ("Support value blocks within a try/catch statement").
    const accountId = activeAccount.id;

    try {
      const [networkHealth] = await Promise.allSettled([
        // Explicit refresh (pull-to-refresh) must reflect current connectivity,
        // so bypass the short-TTL cache.
        NetworkService.getInstance().checkNetworkHealth({ force: true }),
      ]);

      if (networkHealth.status === 'fulfilled') {
        setNetworkStatus(networkHealth.value);
        setNetworkStatusError(null);
      } else {
        // Previously there was no else branch at all, so a failed health probe
        // during pull-to-refresh was discarded entirely (TASK-40 / U-03).
        console.warn(
          '[HomeScreen] Network health refresh failed:',
          networkHealth.reason
        );
        setNetworkStatusError(networkHealth.reason);
      }

      // Load balance and transactions through the store. Forced and keyed on
      // the account resolved above: pull-to-refresh must never be a fresh-cache
      // no-op, nor reload a previously active account (GH #12 / TASK-390).
      await loadAccountBalance(accountId, true);
      await Promise.all([
        loadAccountTransactions(accountId),
        loadEnvoiName(accountId),
      ]);
    } catch (error) {
      console.error('Failed to load account data:', error);
      setNetworkStatusError(error);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    handleUserInteraction();

    // TASK-318: resolved OUTSIDE the try (conditional expressions inside
    // try/catch are a React Compiler bailout); the offline check stays inside
    // the try as its own if so a throw from it still clears the spinner.
    const refreshedAddress = activeAccount ? activeAccount.address : null;

    try {
      // TASK-191: a pull-to-refresh fired while the device is definitely
      // offline can only fail, so skip the fan-out rather than making the user
      // watch several retry ladders time out. The spinner still clears below.
      if (refreshedAddress !== null) {
        if (!shouldSkipForOffline('home-refresh')) {
          // The total across networks, read again in the background (it
          // reads nothing while its setting is off).
          void refreshCrossNetworkTotal(refreshedAddress);
          // Only refresh the current account, not all accounts
          await loadAccountData();
          // Also refresh claimable tokens. force: pull-to-refresh must bypass
          // the per-account TTL, otherwise the gesture silently does nothing.
          //
          // Re-checked against the live account: `loadAccountData` is awaited,
          // and a forced fetch takes ownership of the claimable store, so
          // refreshing a stale account here would discard the account the user
          // switched to.
          if (activeAccountAddressRef.current === refreshedAddress) {
            await fetchApprovals(refreshedAddress, { force: true });
          }
        }
      }
    } catch (error) {
      // Was a `finally` — the React Compiler cannot lower try/finally yet
      // (TASK-318). Preserve its exact semantics: never wedge the spinner
      // (clear it on the throw path too), then rethrow so the promise still
      // rejects exactly as before.
      setRefreshing(false);
      throw error;
    }
    setRefreshing(false);
  };

  useEffect(() => {
    if (!activeAccount?.id) return;
    void reloadEnvoiName();
  }, [activeAccount?.id, reloadEnvoiName]);

  // Fetch claimable tokens when the account changes, and again once a network
  // switch has finished: the switch resets the claimables session (dropping
  // any fetch in flight) after the new network is published, so a fetch begun
  // mid-switch would be lost.
  const isSwitchingNetwork = useIsNetworkSwitching();
  useEffect(() => {
    if (!activeAccount?.address || isSwitchingNetwork) return;
    fetchApprovals(activeAccount.address);
  }, [
    activeAccount?.address,
    currentNetwork,
    isSwitchingNetwork,
    fetchApprovals,
  ]);

  const showBackupWarning = useHomeBackupReminder();

  const handleBackupBannerPress = useCallback(() => {
    if (!activeAccount) return;
    // Address only — the phrase is loaded on the target screen behind the
    // existing PIN/biometric gate, never carried through navigation (DR-9).
    navigation.navigate('RecoveryPhrase', {
      accountAddress: activeAccount.address,
    });
  }, [activeAccount, navigation]);

  const handleClaimableBannerPress = useCallback(() => {
    navigation.navigate('ClaimableTokens');
  }, [navigation]);

  const notificationsOffer = useNotificationsOffer();

  const handleNotificationsOfferPress = useCallback(() => {
    navigation.dispatch(
      CommonActions.navigate({
        name: 'Settings',
        params: { screen: 'NotificationSettings' },
      })
    );
  }, [navigation]);

  // Navigate to sign request scanner (signer mode)
  const handleScanSigningRequest = useCallback(() => {
    navigation.navigate('SignRequestScanner');
  }, [navigation]);

  const handleAccountSelectorPress = () => {
    setIsAccountModalVisible(true);
  };

  const handleAccountModalClose = () => {
    setIsAccountModalVisible(false);
  };

  const handleAddAccount = () => {
    setIsAccountModalVisible(false);
    setIsAddAccountModalVisible(true);
  };

  const handleQRScan = () => {
    navigation.navigate('QRScanner');
  };

  const handleSend = () => {
    navigation.navigate('Send');
  };

  const handleReceive = () => {
    navigation.navigate('Receive');
  };

  const handleHistory = () => {
    navigation.navigate('TransactionHistory');
  };

  const handleAddAsset = () => {
    setIsAssetOptInModalVisible(true);
  };

  const handleAssetOptInSuccess = () => {
    // Refresh balances after successful opt-in
    onRefresh();
  };

  const handleAccountInfo = () => {
    navigation.navigate('AccountInfo');
  };

  const handleOpenAssetFilter = () => {
    setIsAssetFilterModalVisible(true);
  };

  const handleCloseAssetFilter = () => {
    setIsAssetFilterModalVisible(false);
  };

  const handleApplyAssetFilter = async (settings: AssetFilterSettings) => {
    await Promise.all([
      setAssetSortBy(settings.sortBy),
      setAssetSortOrder(settings.sortOrder),
      setAssetFilterBalanceThreshold(settings.balanceThreshold),
      setAssetFilterValueThreshold(settings.valueThreshold),
      setAssetNativeTokensFirst(settings.nativeTokensFirst),
    ]);
  };

  const handleResetAssetFilter = async () => {
    await resetAssetFilterSettings();
  };

  const formatAddress = (address: string) => {
    return `${address.slice(0, 6)}...${address.slice(-6)}`;
  };

  const totalUsdValue = React.useMemo(
    () =>
      accountBalance
        ? fiatValueOfBalance(accountBalance, currentNetworkConfig)
        : null,
    [accountBalance, currentNetworkConfig]
  );
  // Not a live region: the count changes as assets load, and each change
  // would be read aloud.
  const unresolvedText = unresolvedAssetsText(accountBalance);
  const unresolvedLine = unresolvedText && (
    <Text style={styles.valueNote} testID="home-unresolved-assets">
      {unresolvedText}
    </Text>
  );
  const formattedBalance =
    totalUsdValue === null ? '' : formatCurrency(totalUsdValue);
  const { whole, fraction } = splitBalanceForDisplay(
    formattedBalance,
    balanceDecimalSeparator(formattedBalance)
  );
  const subduedScene =
    enlarged || formattedBalance.length > 7 || !!activeBalanceError;

  // Show the placeholder only while the wallet store has NOT yet hydrated its
  // cached balances. Once `isWalletInitialized` is true the cached balances are
  // in state and real content is renderable, so we skip the placeholder even if
  // the local `loading` flag is still mid-flight (F-48, TASK-182) — keeping this
  // in lockstep with the splash readiness gate.
  if (loading && !isWalletInitialized) {
    return (
      <SafeAreaView style={[styles.container, tabBar.aboveBar]} edges={['top']}>
        <View style={styles.loadingContainer}>
          <Text style={styles.loadingText}>Loading wallet...</Text>
        </View>
      </SafeAreaView>
    );
  }

  // With an account the content is only as tall as what it holds: the card is
  // measured from it, and must not reach down to the tab bar under a few rows.
  const contentStyle = tabBar.content([
    styles.content,
    !activeAccount && styles.fillScreen,
  ]);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Voi Wallet"
          onAccountSelectorPress={handleAccountSelectorPress}
          rightAction={<NetworkPill />}
        />

        <Animated.FlatList
          data={listedAssets}
          renderItem={renderAsset}
          keyExtractor={assetKey}
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={contentStyle}
          onContentSizeChange={(_width, height) =>
            contentHeight.setState(height, true)
          }
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          }
          onScrollBeginDrag={handleUserInteraction}
          initialNumToRender={INITIAL_ROWS}
          windowSize={7}
          // Keep the cells when only Home is rendered again.
          strictMode
          // The card's background is in the header and reaches behind the rows.
          // Clipping, on by default on Android, would remove it together with
          // the header once that is scrolled off.
          removeClippedSubviews={false}
          // The rows of the first render fade in with the card. Later ones are
          // built off screen, so they are spared an animated style each.
          CellRendererComponentStyle={({ index }) =>
            index < INITIAL_ROWS ? assetsAnimatedStyle : undefined
          }
          // An element, not a component: a new component on each render would
          // remount the header, losing its announcements and state.
          ListHeaderComponent={
            <>
              {/* Signer Mode Banner */}
              {appMode === 'signer' && (
                <SignerModeBanner onScanPress={handleScanSigningRequest} />
              )}

              {activeAccount && (
                <>
                  <RemovedAccountNoticeHost
                    onReimport={() =>
                      navigation.navigate('MnemonicImport', {
                        isOnboarding: false,
                      })
                    }
                  />
                  <FoundAccountsNoticeHost
                    onReview={() =>
                      navigation.dispatch(
                        CommonActions.navigate({
                          name: 'Settings',
                          params: { screen: 'FoundAccounts' },
                        })
                      )
                    }
                  />
                  {/* Update Available Banner */}
                  {isUpdateAvailable && (
                    <UpdateBanner
                      onInstall={downloadAndInstall}
                      onDismiss={dismissUpdate}
                      isDownloading={isDownloading}
                      isInstalling={isInstalling}
                    />
                  )}

                  {/* Network health notice — the device is online but the node or
                      indexer is not answering. Suppressed while offline, where the
                      app-wide OfflineBanner already says it better. */}
                  <StatusRegion message={networkNoticeMessage}>
                    {!!networkNotice && (
                      <ErrorStateView
                        variant="inline"
                        error={networkNotice.error}
                        fallbackMessage={networkNotice.fallbackMessage}
                        onRetry={onRefresh}
                        style={styles.networkNotice}
                        testID="home-network-notice"
                      />
                    )}
                  </StatusRegion>

                  <Animated.View
                    style={[
                      styles.balanceContainerWrapper,
                      balanceAnimatedStyle,
                    ]}
                  >
                    <GlassSurface
                      level={2}
                      style={[
                        styles.balanceContainer,
                        !subduedScene && styles.besideSails,
                      ]}
                    >
                      <SailScene subdued={subduedScene} />
                      <View
                        style={[
                          styles.balanceHeader,
                          subduedScene && styles.clearQrButton,
                        ]}
                      >
                        <View style={styles.balanceHeaderLeft}>
                          <Text style={styles.balanceLabel}>Account Value</Text>
                          <Pressable
                            onPress={handleAccountInfo}
                            style={styles.infoButtonInline}
                            accessibilityRole="button"
                            accessibilityLabel="Show account info"
                          >
                            <Ionicons
                              name="information-circle-outline"
                              size={18}
                              color={theme.colors.primaryDark}
                            />
                          </Pressable>
                          {isRefreshingStale && <BalanceRefreshIndicator />}
                        </View>
                      </View>
                      <StatusRegion message={loadFailedMessage}>
                        {!!loadFailedMessage && (
                          // A failed balance load used to render as a plain
                          // "$0.00", which in a wallet reads as lost funds
                          // (TASK-40 / U-03).
                          <ErrorStateView
                            error={activeBalanceError}
                            fallbackMessage={BALANCE_LOAD_FAILED}
                            onRetry={retryBalance}
                            style={styles.balanceErrorState}
                            testID="home-balance-error"
                          />
                        )}
                      </StatusRegion>
                      {loadFailedMessage ? null : isBalanceLoading ||
                        (hasBalanceData && totalUsdValue === null) ? (
                        appMode === 'signer' ? (
                          // In signer mode, show offline fallback instead of spinner
                          <View style={styles.loadingBalance}>
                            <Ionicons
                              name="cloud-offline-outline"
                              size={16}
                              color={theme.colors.textMuted}
                            />
                            <Text style={styles.loadingText}>Offline</Text>
                          </View>
                        ) : (
                          <>
                            <View style={styles.loadingBalance}>
                              <ActivityIndicator
                                size="small"
                                color={theme.colors.primary}
                              />
                              <Text style={styles.loadingText}>
                                Loading balance...
                              </Text>
                            </View>
                            {unresolvedLine}
                          </>
                        )
                      ) : totalUsdValue === null ? null : (
                        <>
                          <Text style={styles.balance} {...FIT_ONE_LINE}>
                            {whole}
                            <Text style={styles.fraction}>{fraction}</Text>
                          </Text>
                          {unresolvedLine}
                          {crossNetworkTotalEnabled &&
                            (crossNetworkTotal.total !== null ? (
                              <Text
                                style={styles.valueNote}
                                testID="home-cross-network-total"
                              >
                                {`All networks ≈ ${formatCurrency(crossNetworkTotal.total)}`}
                                {crossNetworkTotal.unavailable.length > 0 &&
                                  ` · ${crossNetworkTotal.unavailable.join(', ')} unavailable`}
                                {crossNetworkTotal.incomplete &&
                                  ' · still loading'}
                              </Text>
                            ) : crossNetworkTotal.pending ? (
                              <Text
                                style={styles.valueNote}
                                testID="home-cross-network-total-loading"
                              >
                                All networks · Loading…
                              </Text>
                            ) : null)}
                        </>
                      )}
                      {/* Under the value, whatever the balance's state: it stays
                          mounted as the balance loads, so a post-quantum
                          account's check is not run again. */}
                      <AccountAddressLine account={activeAccount} />
                      <StatusRegion message={staleBalanceMessage}>
                        {!!activeBalanceError && hasBalanceData && (
                          // Data on screen is cached and a refresh failed — say
                          // so rather than presenting stale numbers as current.
                          <ErrorStateView
                            variant="inline"
                            error={activeBalanceError}
                            fallbackMessage={BALANCE_REFRESH_FAILED}
                            onRetry={retryBalance}
                            style={styles.balanceStaleNotice}
                            testID="home-balance-stale"
                          />
                        )}
                      </StatusRegion>
                    </GlassSurface>
                    <Pressable
                      accessibilityRole="button"
                      onPress={handleQRScan}
                      accessibilityLabel="Scan QR code"
                      style={styles.qrButtonTopRight}
                    >
                      <GlassSurface level={2} style={styles.qrButtonInner}>
                        <Ionicons
                          name="qr-code-outline"
                          size={20}
                          color={theme.colors.text}
                        />
                      </GlassSurface>
                    </Pressable>
                  </Animated.View>

                  {false && (
                    <View style={styles.addressContainer}>
                      <Text style={styles.addressLabel}>Your Address</Text>
                      <View style={styles.addressHeader}>
                        <AccountAvatar
                          address={activeAccount?.address || ''}
                          size={56}
                        />
                        <View style={styles.addressDetails}>
                          {isEnvoiLoading ? (
                            <View style={styles.envoiLoading}>
                              <ActivityIndicator
                                size="small"
                                color={theme.colors.info}
                              />
                              <Text style={styles.loadingText}>
                                Looking up name...
                              </Text>
                            </View>
                          ) : envoiNameInfo?.name ? (
                            <Text style={styles.envoiName}>
                              {envoiNameInfo?.name}
                            </Text>
                          ) : (
                            <Text style={styles.address}>
                              {formatAddress(activeAccount?.address || '')}
                            </Text>
                          )}
                          <Text style={styles.fullAddress}>
                            {activeAccount?.address}
                          </Text>
                        </View>
                      </View>
                    </View>
                  )}

                  <Animated.View
                    style={[
                      styles.actionButtonsRow,
                      buttonRow.row,
                      actionsAnimatedStyle,
                    ]}
                  >
                    <GlassButton
                      variant="primary"
                      size="action"
                      icon="send"
                      label="Send"
                      onPress={handleSend}
                      style={buttonRow.button}
                    />
                    <GlassButton
                      variant="secondary"
                      size="action"
                      icon="download"
                      label="Receive"
                      onPress={handleReceive}
                      style={buttonRow.button}
                    />
                    <GlassButton
                      variant="secondary"
                      size="action"
                      icon="time"
                      label="History"
                      onPress={handleHistory}
                      style={buttonRow.button}
                    />
                  </Animated.View>

                  {/* Un-backed-up account warning (TASK-45) */}
                  {showBackupWarning && (
                    <BackupWarningBanner onPress={handleBackupBannerPress} />
                  )}

                  {/* What a post-quantum restore added and found */}
                  <RestoreResultNotice />

                  <ControlledByNotice />

                  {/* A failed wallet read while accounts are on screen (TASK-514) */}
                  <WalletLoadFailedBanner
                    walletLoadFailed={walletLoadFailed}
                    failureCount={walletLoadFailures}
                    onTryAgain={() => {
                      void useWalletStore.getState().refresh();
                    }}
                  />

                  {/* Claimable Tokens Banner: only on a network with claims */}
                  {visibleClaimableCount > 0 &&
                    !!currentNetworkConfig.capabilities.claims && (
                      <ClaimableBanner
                        count={visibleClaimableCount}
                        onPress={handleClaimableBannerPress}
                      />
                    )}

                  {/* Offer to turn on notifications (TASK-565) */}
                  {notificationsOffer.visible && (
                    <NotificationsOfferBanner
                      onPress={handleNotificationsOfferPress}
                      onDismiss={notificationsOffer.dismiss}
                    />
                  )}

                  <AssetsCard
                    contentHeight={contentHeight}
                    contentStyle={contentStyle}
                    style={assetsAnimatedStyle}
                  >
                    <View style={styles.assetsHeader}>
                      <View style={styles.assetsHeaderLeft}>
                        <Text style={styles.assetsTitle}>Assets</Text>
                      </View>
                      <View style={styles.assetsHeaderCenter} />
                      <View style={styles.assetsHeaderRight}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={handleOpenAssetFilter}
                          accessibilityLabel="Filter assets"
                          style={({ pressed }) => [
                            styles.headerIconButton,
                            pressed && styles.headerIconPressed,
                          ]}
                        >
                          <Ionicons
                            name="filter-outline"
                            size={22}
                            color={theme.colors.primaryDark}
                          />
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          onPress={handleAddAsset}
                          accessibilityLabel="Add asset"
                          style={({ pressed }) => [
                            styles.headerIconButton,
                            pressed && styles.headerIconPressed,
                          ]}
                        >
                          <Ionicons
                            name="add-circle-outline"
                            size={22}
                            color={theme.colors.primaryDark}
                          />
                        </Pressable>
                      </View>
                    </View>

                    {activeBalanceError && !hasBalanceData ? (
                      // Never show "No assets found" for a FAILED load — that is
                      // indistinguishable from an empty account (TASK-40 / U-03).
                      <ErrorStateView
                        error={activeBalanceError}
                        fallbackMessage="Couldn't load your assets."
                        onRetry={retryBalance}
                        testID="home-assets-error"
                      />
                    ) : isBalanceLoading ? (
                      <View style={styles.loadingAssets}>
                        <ActivityIndicator
                          size="small"
                          color={theme.colors.primary}
                        />
                        <Text style={styles.loadingText}>
                          Loading assets...
                        </Text>
                      </View>
                    ) : null}
                  </AssetsCard>
                </>
              )}
            </>
          }
          ListEmptyComponent={
            activeAccount ? undefined : (
              <HomeEmptyState
                walletLoadFailed={walletLoadFailed}
                onGetStarted={() => setIsOnboardingModalVisible(true)}
                onTryAgain={() => {
                  void useWalletStore.getState().refresh();
                }}
              />
            )
          }
          ListFooterComponent={
            activeAccount ? (
              <AssetsCardBottom style={assetsAnimatedStyle}>
                {showPera && <PeraAttribution />}
              </AssetsCardBottom>
            ) : undefined
          }
        />

        {/* Account List Modal */}
        <AccountListModal
          isVisible={isAccountModalVisible}
          onClose={handleAccountModalClose}
          onAddAccount={handleAddAccount}
        />

        {/* Add Account Modal */}
        <AddAccountModal
          isVisible={isAddAccountModalVisible}
          onClose={() => setIsAddAccountModalVisible(false)}
          onCreateAccount={() => {
            console.log('HomeScreen: onCreateAccount called');
            setIsAddAccountModalVisible(false);
            console.log(
              'HomeScreen: navigating to Settings then CreateAccount'
            );
            // Navigate to Settings stack, then to CreateAccount
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: {
                  screen: 'CreateAccount',
                },
              })
            );
            console.log(
              'HomeScreen: navigation dispatched to Settings->CreateAccount'
            );
          }}
          onImportAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: {
                  screen: 'MnemonicImport',
                },
              })
            );
          }}
          onImportQRAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('QRAccountImport');
          }}
          onImportLedgerAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('LedgerAccountImport');
          }}
          onAddWatchAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: {
                  screen: 'AddWatchAccount',
                },
              })
            );
          }}
        />

        {/* Asset Opt-In Modal */}
        <AssetOptInModal
          visible={isAssetOptInModalVisible}
          onClose={() => setIsAssetOptInModalVisible(false)}
          onSuccess={handleAssetOptInSuccess}
        />

        {/* Asset Filter Modal */}
        <AssetFilterModal
          visible={isAssetFilterModalVisible}
          currentSettings={assetFilterSettings}
          onClose={handleCloseAssetFilter}
          onApply={handleApplyAssetFilter}
          onReset={handleResetAssetFilter}
        />

        {/* Onboarding Options Modal (for empty state) */}
        <OnboardingOptionsModal
          isVisible={isOnboardingModalVisible}
          onClose={() => setIsOnboardingModalVisible(false)}
          onCreateAccount={() => {
            navigation.navigate('CreateWallet');
          }}
          onImportAccount={() => {
            navigation.navigate('MnemonicImport', {
              isOnboarding: true,
            });
          }}
          onImportQRAccount={() => {
            navigation.navigate('QRAccountImport');
          }}
          onAddWatchAccount={() => {
            navigation.navigate('AddWatchAccount', {
              isOnboarding: true,
            });
          }}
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
    scrollView: {
      flex: 1,
    },
    fillScreen: { flexGrow: 1 },
    content: {
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.xxl + 20,
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    loadingText: {
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.textMuted,
      marginLeft: theme.spacing.sm,
    },
    loadingBalance: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.lg,
    },
    loadingAssets: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.xl,
    },
    // Error / degraded-network surfaces (TASK-40)
    networkNotice: {
      marginBottom: theme.spacing.md,
    },
    balanceErrorState: {
      paddingVertical: theme.spacing.md,
    },
    balanceStaleNotice: {
      marginTop: theme.spacing.md,
    },
    valueNote: {
      fontSize: theme.typography.caption.fontSize,
      color: theme.colors.textMuted,
      marginTop: theme.spacing.xs,
    },
    // Balance Section
    balanceContainerWrapper: {
      position: 'relative',
      ...theme.shadows.md,
      marginBottom: theme.spacing.md,
    },
    balanceContainer: {
      borderRadius: theme.borderRadius.xl,
      minHeight: 196,
      justifyContent: 'center',
      padding: theme.spacing.md,
    },
    besideSails: {
      paddingRight: '48%',
    },
    balanceHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      width: '100%',
      marginBottom: theme.spacing.sm,
    },
    clearQrButton: { paddingRight: 44 },
    balanceHeaderLeft: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    infoButtonInline: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    balanceLabel: {
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '500',
      color: theme.colors.textSecondary,
      flexShrink: 1,
    },
    balance: {
      fontSize: theme.typography.display.fontSize,
      fontWeight: theme.typography.display.fontWeight,
      letterSpacing: theme.typography.display.letterSpacing,
      color: theme.colors.text,
      marginVertical: theme.spacing.xs,
    },
    fraction: { fontSize: theme.typography.display.fontSize * 0.75 },
    // QR Button
    qrButtonTopRight: {
      position: 'absolute',
      top: theme.spacing.md,
      right: theme.spacing.md,
      zIndex: 10,
    },
    qrButtonInner: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // Legacy styles kept for compatibility
    balanceUsd: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    minBalance: {
      fontSize: theme.typography.caption.fontSize,
      color: theme.colors.textMuted,
      marginTop: theme.spacing.xs,
    },
    // Address Section (hidden by default)
    addressContainer: {
      backgroundColor: theme.colors.glassBackground,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    addressHeader: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    addressDetails: {
      marginLeft: theme.spacing.md,
      flex: 1,
    },
    addressLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    envoiName: {
      fontSize: theme.typography.heading3.fontSize,
      fontWeight: '600',
      color: theme.colors.primary,
      marginBottom: theme.spacing.xs,
    },
    envoiLoading: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.spacing.xs,
    },
    address: {
      fontSize: theme.typography.heading3.fontSize,
      fontWeight: '500',
      color: theme.colors.primary,
      marginBottom: theme.spacing.xs,
    },
    fullAddress: {
      fontSize: theme.typography.caption.fontSize,
      color: theme.colors.textMuted,
      fontFamily: 'monospace',
    },
    // Action Buttons Row
    actionButtonsRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginBottom: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    actionButtonText: {
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: 4,
    },
    // Assets Section
    assetsHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 52,
      paddingLeft: theme.spacing.md,
      paddingRight: theme.spacing.sm,
    },
    assetsTitle: {
      ...theme.typography.heading2,
      color: theme.colors.text,
    },
    assetsHeaderLeft: { flexShrink: 1 },
    assetsHeaderCenter: {
      flex: 1,
      alignItems: 'center',
    },
    assetsHeaderRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      marginLeft: 'auto',
    },
    headerIconPressed: { backgroundColor: theme.colors.primaryLight },
    headerIconButton: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
