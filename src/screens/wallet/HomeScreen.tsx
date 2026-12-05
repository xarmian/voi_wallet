import HomeEmptyState from '@/components/wallet/HomeEmptyState';
import WalletLoadFailedBanner from '@/components/wallet/WalletLoadFailedBanner';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  RefreshControl,
  ScrollView,
  Pressable,
  Alert,
  ActivityIndicator,
  BackHandler,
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
  useIsMultiNetworkView,
  useMultiNetworkBalance,
  useAssetNetworkFilter,
} from '@/store/walletStore';
import { networkService, NetworkStatus } from '@/services/network';
import { shouldSkipForOffline } from '@/services/network/offline';
import { formatCurrency } from '@/utils/formatting';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { NetworkId } from '@/types/network';
import AccountListModal from '@/components/account/AccountListModal';
import UniversalHeader from '@/components/common/UniversalHeader';
import AddAccountModal from '@/components/account/AddAccountModal';
import AssetItem from '@/components/assets/AssetItem';
import MultiNetworkAssetItem from '@/components/assets/MultiNetworkAssetItem';
import AccountAvatar from '@/components/account/AccountAvatar';
import ViewModeToggle from '@/components/network/ViewModeToggle';
import NetworkFilterToggle from '@/components/assets/NetworkFilterToggle';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import AssetOptInModal from '@/components/assets/AssetOptInModal';
import AssetFilterModal from '@/components/assets/AssetFilterModal';
import type { AssetFilterSettings } from '@/components/assets/AssetFilterModal';
import { MappedAsset } from '@/services/token-mapping/types';
import { GlassCard } from '@/components/common/GlassCard';
import { GlassButton } from '@/components/common/GlassButton';
import { NFTBackground } from '@/components/common/NFTBackground';
import { useTheme } from '@/contexts/ThemeContext';
import { springConfigs } from '@/utils/animations';
import ClaimableBanner from '@/components/claimable/ClaimableBanner';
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
import { toErrorAlert } from '@/utils/errorMapping';
import { useConnectivity } from '@/hooks/useConnectivity';

/**
 * TASK-318: extracted VERBATIM from the account-change effect inside
 * HomeScreen. The React Compiler cannot lower conditionals inside try/catch
 * ("Support value blocks within a try/catch statement"), and any unsupported
 * syntax anywhere in the component bails compilation of the whole component —
 * module scope is outside the compiler's purview. Behavior is unchanged: the
 * refs are the component's live viewModeRef/activeAccountIdRef, re-checked
 * after every await so a stale run can never write to the wrong account.
 */
async function loadHomeAccountData({
  accountId,
  currentViewMode,
  viewModeRef,
  activeAccountIdRef,
  setNetworkStatus,
  setNetworkStatusError,
  loadTokenMappings,
  loadMultiNetworkBalance,
  loadAccountTransactions,
  loadEnvoiName,
}: {
  accountId: string;
  currentViewMode: boolean;
  viewModeRef: { current: boolean };
  activeAccountIdRef: { current: string | undefined };
  setNetworkStatus: (status: NetworkStatus) => void;
  setNetworkStatusError: (error: unknown) => void;
  loadTokenMappings: () => Promise<unknown>;
  loadMultiNetworkBalance: (accountId: string) => Promise<unknown>;
  loadAccountTransactions: (accountId: string) => Promise<unknown>;
  loadEnvoiName: (accountId: string) => Promise<unknown>;
}): Promise<void> {
  try {
    // Kick the health check off CONCURRENTLY with the mappings/balance load
    // instead of awaiting it first. The service dedups/caches by NetworkId
    // within a short TTL, so on cold boot this reuses the status networkStore
    // already fetched during init (or shares its in-flight probe) rather than
    // issuing a duplicate ~15s request, and never delays the first balance.
    const networkHealthPromise = networkService
      .checkNetworkHealth()
      .then((status) => {
        if (
          viewModeRef.current === currentViewMode &&
          activeAccountIdRef.current === accountId
        ) {
          setNetworkStatus(status);
          setNetworkStatusError(null);
        }
      })
      .catch((error) => {
        console.warn('[HomeScreen] Network health check failed:', error);
        if (
          viewModeRef.current === currentViewMode &&
          activeAccountIdRef.current === accountId
        ) {
          setNetworkStatusError(error);
        }
      });

    // Check if view mode or account changed while loading
    if (
      viewModeRef.current !== currentViewMode ||
      activeAccountIdRef.current !== accountId
    ) {
      console.log(
        '[HomeScreen] View mode or account changed during load, aborting'
      );
      return;
    }

    // Load token mappings if needed for multi-network view
    if (currentViewMode) {
      await loadTokenMappings();
    }

    // Check again before loading balance
    if (
      viewModeRef.current !== currentViewMode ||
      activeAccountIdRef.current !== accountId
    ) {
      console.log(
        '[HomeScreen] View mode or account changed after mappings, aborting'
      );
      return;
    }

    // Trigger cache-first balance loading (will use cached data if available)
    // This will show cached data immediately and refresh in background if needed
    // ALWAYS load multi-network balance regardless of view mode since user can toggle
    await loadMultiNetworkBalance(accountId);

    // Final check before loading additional data
    if (
      viewModeRef.current !== currentViewMode ||
      activeAccountIdRef.current !== accountId
    ) {
      console.log(
        '[HomeScreen] View mode or account changed after balance, aborting'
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
    // catch only ever sees failures outside them (e.g. loadTokenMappings).
    // It used to be console-only; surface it so the screen is never silent.
    console.error('Failed to load account data:', error);
    if (
      viewModeRef.current === currentViewMode &&
      activeAccountIdRef.current === accountId
    ) {
      setNetworkStatusError(error);
    }
  }
}

export default function HomeScreen() {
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
  const currentNetworkConfig = useCurrentNetworkConfig();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();

  // Claimable tokens. The count is bound to the active account so the banner
  // never shows one account's claimable total under another's name during a
  // switch.
  const visibleClaimableCount = useVisibleClaimableCountForAccount(
    activeAccount?.address
  );
  const { fetchApprovals } = useClaimableStore();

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
  const {
    isUpdateAvailable,
    isDownloading,
    isInstalling,
    downloadAndInstall,
    dismissUpdate,
    setUpdateAvailable,
    checkForUpdate,
  } = useUpdateStore();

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
  const balanceTranslateY = useSharedValue(20);
  const actionsOpacity = useSharedValue(0);
  const actionsTranslateY = useSharedValue(20);
  const assetsOpacity = useSharedValue(0);
  const assetsTranslateY = useSharedValue(20);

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
      duration: 400,
      easing: Easing.out(Easing.ease),
    });
    balanceTranslateY.value = withSpring(0, springConfigs.smooth);

    // Actions - slight delay; assets - more delay. TASK-318: withDelay
    // replaces the setTimeout staggering — mutating a shared value from a
    // closure nested inside the effect was the last React Compiler bailout in
    // this component, and withDelay runs the stagger on the UI thread instead
    // of a JS timer (same visual result, no timer on the JS thread).
    actionsOpacity.value = withDelay(
      100,
      withTiming(1, {
        duration: 400,
        easing: Easing.out(Easing.ease),
      })
    );
    actionsTranslateY.value = withDelay(
      100,
      withSpring(0, springConfigs.smooth)
    );
    assetsOpacity.value = withDelay(
      200,
      withTiming(1, {
        duration: 400,
        easing: Easing.out(Easing.ease),
      })
    );
    assetsTranslateY.value = withDelay(
      200,
      withSpring(0, springConfigs.smooth)
    );
    // The shared-value handles are stable (useSharedValue identity never
    // changes), so listing them keeps this effect run-once while letting the
    // React Compiler see the mutated values as declared deps (TASK-318 — an
    // empty array with captured mutations was a compilation bailout).
  }, [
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
    isBackgroundRefreshing,
    // Exposed by the store since forever but destructured by no consumer, so
    // balance failures rendered as "no balance" (TASK-40 / U-03).
    error: balanceError,
  } = useActiveAccountBalance();
  const {
    nameInfo: envoiNameInfo,
    isLoading: isEnvoiLoading,
    reload: reloadEnvoiName,
  } = useAccountEnvoiName(activeAccount?.id || '');
  const loadEnvoiName = useWalletStore((state) => state.loadEnvoiName);

  // Multi-network view mode
  const isMultiNetworkView = useIsMultiNetworkView();
  const assetNetworkFilter = useAssetNetworkFilter();
  const {
    balance: multiNetworkBalance,
    isLoading: isMultiNetworkBalanceLoading,
    error: multiNetworkBalanceError,
    reload: reloadMultiNetworkBalance,
  } = useMultiNetworkBalance(activeAccount?.id || '');
  const loadMultiNetworkBalance = useWalletStore(
    (state) => state.loadMultiNetworkBalance
  );
  // Retry must FORCE: the hook's `reload` is unforced and `loadAccountBalance`
  // returns early on a fresh cached balance, so after a failed forced refresh
  // (e.g. post-transaction) an unforced retry would be a silent no-op.
  const loadAccountBalance = useWalletStore(
    (state) => state.loadAccountBalance
  );
  const loadTokenMappings = useWalletStore((state) => state.loadTokenMappings);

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
  const networkNotice = React.useMemo((): {
    error: unknown;
    fallbackMessage: string;
  } | null => {
    if (isOffline) return null;
    if (networkStatusError) {
      return {
        error: networkStatusError,
        fallbackMessage: "Can't reach the Voi network right now.",
      };
    }
    if (!networkStatus) return null;
    if (!networkStatus.isConnected) {
      const message = "Can't reach the Voi network right now.";
      return { error: message, fallbackMessage: message };
    }
    if (!networkStatus.indexerHealth) {
      const message =
        'The transaction indexer is unavailable, so balances and history may be out of date.';
      return { error: message, fallbackMessage: message };
    }
    return null;
  }, [isOffline, networkStatus, networkStatusError]);

  // The balance card and assets card render different sources depending on view
  // mode, so resolve which error / data / retry applies to what is on screen.
  const activeBalanceError = isMultiNetworkView
    ? multiNetworkBalanceError
    : balanceError;
  const hasBalanceData = isMultiNetworkView
    ? !!multiNetworkBalance
    : !!accountBalance;
  // TASK-318: depend on a plain local rather than `activeAccount?.id` so the
  // React Compiler's inferred deps match the manual list — the mismatch made it
  // skip compiling (auto-memoizing) this entire component.
  const activeAccountId = activeAccount?.id;
  const retryBalance = React.useCallback(() => {
    if (isMultiNetworkView) {
      // The multi-network hook's reload already forces.
      void reloadMultiNetworkBalance();
    } else if (activeAccountId) {
      void loadAccountBalance(activeAccountId, true);
    }
  }, [
    isMultiNetworkView,
    reloadMultiNetworkBalance,
    loadAccountBalance,
    activeAccountId,
  ]);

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

  // Track the current view mode to prevent race conditions
  const viewModeRef = React.useRef(isMultiNetworkView);
  const activeAccountIdRef = React.useRef(activeAccount?.id);

  // Update refs when dependencies change
  React.useEffect(() => {
    viewModeRef.current = isMultiNetworkView;
    activeAccountIdRef.current = activeAccount?.id;
  }, [isMultiNetworkView, activeAccount?.id]);

  // Load data when active account changes. TASK-318: the body lives in
  // module-scope loadHomeAccountData (verbatim extraction) — the React
  // Compiler cannot lower conditionals inside try/catch, so keeping this
  // ~90-line try inline was a whole-component compilation bailout. All
  // reactive inputs are passed explicitly; the stale-closure protections
  // (viewModeRef/activeAccountIdRef re-checks after every await) ride along
  // unchanged inside the extracted function.
  useEffect(() => {
    if (!activeAccountId) return;

    void loadHomeAccountData({
      accountId: activeAccountId,
      currentViewMode: isMultiNetworkView,
      viewModeRef,
      activeAccountIdRef,
      setNetworkStatus,
      setNetworkStatusError,
      loadTokenMappings,
      loadMultiNetworkBalance,
      loadAccountTransactions,
      loadEnvoiName,
    });
    // TASK-318: the dep list is now honest (the suppression it replaced made
    // the React Compiler skip this whole component). The loader fns are all
    // zustand store selections — stable identities by construction — so
    // listing them cannot loop; the old "function refs cause infinite loops"
    // fear applied to hook-returned callbacks this effect does not use. The
    // reload key is unchanged: activeAccountId + isMultiNetworkView. loadData
    // still re-checks activeAccountIdRef/viewModeRef after every await, so a
    // stale closure can never write to the wrong account.
  }, [
    activeAccountId,
    isMultiNetworkView,
    loadTokenMappings,
    loadMultiNetworkBalance,
    loadAccountTransactions,
    loadEnvoiName,
  ]);

  const handleUserInteraction = () => {
    updateActivity();
  };

  // Filter and sort utility functions
  const filterAndSortMultiNetworkAssets = React.useCallback(
    (assets: MappedAsset[]) => {
      let filtered = [...assets];

      // Apply balance threshold filter
      if (
        assetFilterBalanceThreshold !== null &&
        assetFilterBalanceThreshold > 0
      ) {
        filtered = filtered.filter((asset) => {
          let totalAmount = 0;
          asset.sourceBalances.forEach((source) => {
            const amount =
              typeof source.balance.amount === 'bigint'
                ? Number(source.balance.amount)
                : source.balance.amount;
            totalAmount += amount;
          });
          const normalizedBalance = totalAmount / 10 ** asset.decimals;
          return normalizedBalance >= assetFilterBalanceThreshold!;
        });
      }

      // Apply value threshold filter
      if (assetFilterValueThreshold !== null && assetFilterValueThreshold > 0) {
        filtered = filtered.filter((asset) => {
          let totalValue = 0;
          asset.sourceBalances.forEach((source) => {
            const sourceAsset = source.balance;
            if (sourceAsset.assetId === 0) {
              // Native token
              const price =
                multiNetworkBalance?.perNetworkPrices[source.networkId];
              if (price && sourceAsset.amount) {
                const amount =
                  typeof sourceAsset.amount === 'bigint'
                    ? Number(sourceAsset.amount)
                    : sourceAsset.amount;
                const nativeValue = amount / 1_000_000;
                totalValue += nativeValue * price;
              }
            } else if (sourceAsset.usdValue && sourceAsset.amount) {
              const unitPrice = parseFloat(sourceAsset.usdValue);
              const amount =
                typeof sourceAsset.amount === 'bigint'
                  ? Number(sourceAsset.amount)
                  : sourceAsset.amount;
              const normalizedBalance = amount / 10 ** sourceAsset.decimals;
              totalValue += normalizedBalance * unitPrice;
            }
          });
          return totalValue >= assetFilterValueThreshold!;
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
            a.symbol ||
            `Asset ${a.assetId}`
          ).toLowerCase();
          const nameB = (
            b.name ||
            b.symbol ||
            `Asset ${b.assetId}`
          ).toLowerCase();
          compareValue = nameA.localeCompare(nameB);
        } else if (assetSortBy === 'balance') {
          let totalAmountA = 0;
          a.sourceBalances.forEach((source) => {
            const amount =
              typeof source.balance.amount === 'bigint'
                ? Number(source.balance.amount)
                : source.balance.amount;
            totalAmountA += amount;
          });
          const normalizedBalanceA = totalAmountA / 10 ** a.decimals;

          let totalAmountB = 0;
          b.sourceBalances.forEach((source) => {
            const amount =
              typeof source.balance.amount === 'bigint'
                ? Number(source.balance.amount)
                : source.balance.amount;
            totalAmountB += amount;
          });
          const normalizedBalanceB = totalAmountB / 10 ** b.decimals;

          compareValue = normalizedBalanceA - normalizedBalanceB;
        } else if (assetSortBy === 'value') {
          let totalValueA = 0;
          a.sourceBalances.forEach((source) => {
            const sourceAsset = source.balance;
            if (sourceAsset.assetId === 0) {
              const price =
                multiNetworkBalance?.perNetworkPrices[source.networkId];
              if (price && sourceAsset.amount) {
                const amount =
                  typeof sourceAsset.amount === 'bigint'
                    ? Number(sourceAsset.amount)
                    : sourceAsset.amount;
                const nativeValue = amount / 1_000_000;
                totalValueA += nativeValue * price;
              }
            } else if (sourceAsset.usdValue && sourceAsset.amount) {
              const unitPrice = parseFloat(sourceAsset.usdValue);
              const amount =
                typeof sourceAsset.amount === 'bigint'
                  ? Number(sourceAsset.amount)
                  : sourceAsset.amount;
              const normalizedBalance = amount / 10 ** sourceAsset.decimals;
              totalValueA += normalizedBalance * unitPrice;
            }
          });

          let totalValueB = 0;
          b.sourceBalances.forEach((source) => {
            const sourceAsset = source.balance;
            if (sourceAsset.assetId === 0) {
              const price =
                multiNetworkBalance?.perNetworkPrices[source.networkId];
              if (price && sourceAsset.amount) {
                const amount =
                  typeof sourceAsset.amount === 'bigint'
                    ? Number(sourceAsset.amount)
                    : sourceAsset.amount;
                const nativeValue = amount / 1_000_000;
                totalValueB += nativeValue * price;
              }
            } else if (sourceAsset.usdValue && sourceAsset.amount) {
              const unitPrice = parseFloat(sourceAsset.usdValue);
              const amount =
                typeof sourceAsset.amount === 'bigint'
                  ? Number(sourceAsset.amount)
                  : sourceAsset.amount;
              const normalizedBalance = amount / 10 ** sourceAsset.decimals;
              totalValueB += normalizedBalance * unitPrice;
            }
          });

          compareValue = totalValueA - totalValueB;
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
      multiNetworkBalance,
    ]
  );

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
    (
      assetName: string,
      assetId: number,
      mappingId?: string,
      networkId?: NetworkId
    ) => {
      if (!activeAccount) return;

      // In multi-network view, always navigate to MultiNetworkAssetScreen
      // It handles both single and multi-network assets gracefully
      if (isMultiNetworkView) {
        navigation.navigate('MultiNetworkAsset', {
          assetName,
          assetId,
          accountId: activeAccount.id,
          mappingId,
          networkId,
        });
        return;
      }

      // Single-network view: navigate directly to AssetDetail
      navigation.navigate('AssetDetail', {
        assetName,
        assetId,
        accountId: activeAccount.id,
        mappingId,
      });
    },
    [activeAccount, isMultiNetworkView, navigation]
  );

  // Memoize multi-network asset list to prevent excessive re-renders.
  // TASK-318: read the optional chains into locals so the React Compiler's
  // inferred deps match the manual list (same skip-fix as retryBalance above).
  const multiNetworkAssets = multiNetworkBalance?.assets;
  const multiNetworkPerNetworkPrices = multiNetworkBalance?.perNetworkPrices;
  const multiNetworkAssetList = React.useMemo(() => {
    // The prices guard can only trigger when the whole balance object is absent
    // (in which case assets is absent too) — it exists to narrow the optional
    // chain's type, not to change behavior.
    if (
      !multiNetworkAssets ||
      multiNetworkAssets.length === 0 ||
      !multiNetworkPerNetworkPrices
    ) {
      return null;
    }

    // Filter assets based on network filter
    let filteredAssets = multiNetworkAssets.filter((asset) => {
      if (assetNetworkFilter === 'all') {
        return true;
      }

      // Check if any source balance is from the filtered network
      const hasMatchingNetwork = asset.sourceBalances.some((source) => {
        if (assetNetworkFilter === 'voi') {
          return source.networkId === NetworkId.VOI_MAINNET;
        } else if (assetNetworkFilter === 'algorand') {
          return source.networkId === NetworkId.ALGORAND_MAINNET;
        }
        return false;
      });

      return hasMatchingNetwork;
    });

    // Apply filter and sort
    filteredAssets = filterAndSortMultiNetworkAssets(filteredAssets);

    if (filteredAssets.length === 0) {
      return null;
    }

    return filteredAssets.map((asset) => {
      const key = asset.mappingId || `${asset.primaryNetwork}-${asset.assetId}`;
      return (
        <MultiNetworkAssetItem
          key={key}
          asset={asset}
          nativePrices={multiNetworkPerNetworkPrices}
          networkFilter={assetNetworkFilter}
          onPress={() =>
            handleAssetPress(
              asset.name || asset.symbol || `Asset ${asset.assetId}`,
              asset.assetId,
              asset.mappingId,
              asset.primaryNetwork
            )
          }
        />
      );
    });
  }, [
    multiNetworkAssets,
    multiNetworkPerNetworkPrices,
    assetNetworkFilter,
    handleAssetPress,
    filterAndSortMultiNetworkAssets,
  ]);

  // Memoize single-network asset list to prevent excessive re-renders
  const singleNetworkAssetList = React.useMemo(() => {
    if (!accountBalance) {
      return null;
    }

    // Build asset list: native token + all other assets
    const nativeAsset: AssetBalance = {
      assetId: 0,
      amount: accountBalance.amount || 0,
      decimals: 6,
      name: currentNetworkConfig.nativeToken,
      symbol: currentNetworkConfig.nativeToken,
      assetType: 'asa',
      usdValue:
        accountBalance.voiPrice?.toString() ||
        accountBalance.algoPrice?.toString(),
    };

    const allAssets = [nativeAsset, ...(accountBalance.assets || [])];

    // Apply filter and sort
    const filteredAndSortedAssets = filterAndSortSingleNetworkAssets(allAssets);

    if (filteredAndSortedAssets.length === 0) {
      return null;
    }

    return (
      <>
        {filteredAndSortedAssets.map((asset) => (
          <AssetItem
            key={`${asset.assetType || 'asa'}-${asset.assetId}`}
            asset={asset}
            isNative={asset.assetId === 0}
            nativePrice={accountBalance.voiPrice || accountBalance.algoPrice}
            onPress={() =>
              handleAssetPress(
                asset.name ||
                  asset.symbol ||
                  asset.unitName ||
                  `Asset ${asset.assetId}`,
                asset.assetId
              )
            }
          />
        ))}
      </>
    );
  }, [
    accountBalance,
    currentNetworkConfig,
    handleAssetPress,
    filterAndSortSingleNetworkAssets,
  ]);

  const loadAccountData = async () => {
    if (!activeAccount) return;
    // TASK-318: plain locals read OUTSIDE the try — conditional/logical
    // expressions inside a try/catch are a React Compiler whole-component
    // bailout ("Support value blocks within a try/catch statement").
    const accountId = activeAccount.id;
    const refreshMultiNetwork = isMultiNetworkView;

    try {
      const [networkHealth] = await Promise.allSettled([
        // Explicit refresh (pull-to-refresh) must reflect current connectivity,
        // so bypass the short-TTL cache.
        networkService.checkNetworkHealth({ force: true }),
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
      // Multi-network aggregate is what the assets card renders in
      // multi-network view; refreshing it here keeps pull-to-refresh honest
      // in both view modes. (if-statement instead of a ternary in the array:
      // see the TASK-318 note above.)
      const refreshTasks: Promise<unknown>[] = [
        loadAccountTransactions(accountId),
        loadEnvoiName(accountId),
      ];
      if (refreshMultiNetwork) {
        refreshTasks.push(loadMultiNetworkBalance(accountId, true));
      }
      await Promise.all(refreshTasks);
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

  // Fetch claimable tokens when account changes
  useEffect(() => {
    if (!activeAccount?.address) return;
    fetchApprovals(activeAccount.address);
  }, [activeAccount?.address, fetchApprovals]);

  const showBackupWarning = useHomeBackupReminder();

  const handleBackupBannerPress = useCallback(() => {
    if (!activeAccount) return;
    // Address only — the phrase is loaded on the target screen behind the
    // existing PIN/biometric gate, never carried through navigation (DR-9).
    navigation.navigate('VerifyBackup', {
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

  const calculateTotalUsdValue = React.useMemo(() => {
    if (isMultiNetworkView && multiNetworkBalance) {
      // Multi-network calculation - ALWAYS show combined total regardless of filter
      let totalUsdValue = 0;

      // Calculate values from ALL mapped assets and networks (ignore filter for total)
      if (multiNetworkBalance.assets) {
        multiNetworkBalance.assets.forEach((mappedAsset) => {
          // Sum USD value from ALL source networks
          mappedAsset.sourceBalances.forEach((source) => {
            const sourceAsset = source.balance;

            // Check if native asset
            if (sourceAsset.assetId === 0) {
              const price =
                multiNetworkBalance.perNetworkPrices[source.networkId];
              if (price && sourceAsset.amount) {
                const amount =
                  typeof sourceAsset.amount === 'bigint'
                    ? Number(sourceAsset.amount)
                    : sourceAsset.amount;
                const nativeValue = amount / 1_000_000;
                totalUsdValue += nativeValue * price;
              }
            } else if (sourceAsset.usdValue && sourceAsset.amount) {
              const unitPrice = parseFloat(sourceAsset.usdValue);
              const amount =
                typeof sourceAsset.amount === 'bigint'
                  ? Number(sourceAsset.amount)
                  : sourceAsset.amount;
              const normalizedBalance = amount / 10 ** sourceAsset.decimals;
              totalUsdValue += normalizedBalance * unitPrice;
            }
          });
        });
      }

      return formatCurrency(totalUsdValue);
    }

    // Single-network calculation (existing logic)
    if (!accountBalance) return formatCurrency(0);

    let totalUsdValue = 0;

    // Add native token value
    const nativePrice = accountBalance.voiPrice || accountBalance.algoPrice;
    if (nativePrice && accountBalance.amount) {
      const amount =
        typeof accountBalance.amount === 'bigint'
          ? Number(accountBalance.amount)
          : accountBalance.amount;
      const nativeValue = amount / 1_000_000; // Convert micro-units to whole units
      totalUsdValue += nativeValue * nativePrice;
    }

    // Add asset values
    if (accountBalance.assets) {
      accountBalance.assets.forEach((asset) => {
        if (asset.usdValue && asset.amount) {
          const unitPrice = parseFloat(asset.usdValue);
          const amount =
            typeof asset.amount === 'bigint'
              ? Number(asset.amount)
              : asset.amount;
          const normalizedBalance = amount / 10 ** asset.decimals;
          totalUsdValue += normalizedBalance * unitPrice;
        }
      });
    }

    return formatCurrency(totalUsdValue);
  }, [isMultiNetworkView, multiNetworkBalance, accountBalance]);

  const calculateNetworkUsdValue = React.useCallback(
    (targetNetworkId: NetworkId) => {
      if (!isMultiNetworkView || !multiNetworkBalance) {
        return 0;
      }

      let totalUsdValue = 0;

      if (multiNetworkBalance.assets) {
        multiNetworkBalance.assets.forEach((mappedAsset) => {
          mappedAsset.sourceBalances.forEach((source) => {
            // Only include the target network
            if (source.networkId !== targetNetworkId) {
              return;
            }

            const sourceAsset = source.balance;

            // Check if native asset
            if (sourceAsset.assetId === 0) {
              const price =
                multiNetworkBalance.perNetworkPrices[source.networkId];
              if (price && sourceAsset.amount) {
                const amount =
                  typeof sourceAsset.amount === 'bigint'
                    ? Number(sourceAsset.amount)
                    : sourceAsset.amount;
                const nativeValue = amount / 1_000_000;
                totalUsdValue += nativeValue * price;
              }
            } else if (sourceAsset.usdValue && sourceAsset.amount) {
              const unitPrice = parseFloat(sourceAsset.usdValue);
              const amount =
                typeof sourceAsset.amount === 'bigint'
                  ? Number(sourceAsset.amount)
                  : sourceAsset.amount;
              const normalizedBalance = amount / 10 ** sourceAsset.decimals;
              totalUsdValue += normalizedBalance * unitPrice;
            }
          });
        });
      }

      return totalUsdValue;
    },
    [isMultiNetworkView, multiNetworkBalance]
  );

  const voiNetworkUsdValue = React.useMemo(() => {
    return calculateNetworkUsdValue(NetworkId.VOI_MAINNET);
  }, [calculateNetworkUsdValue]);

  const algorandNetworkUsdValue = React.useMemo(() => {
    return calculateNetworkUsdValue(NetworkId.ALGORAND_MAINNET);
  }, [calculateNetworkUsdValue]);

  // Show the placeholder only while the wallet store has NOT yet hydrated its
  // cached balances. Once `isWalletInitialized` is true the cached balances are
  // in state and real content is renderable, so we skip the placeholder even if
  // the local `loading` flag is still mid-flight (F-48, TASK-182) — keeping this
  // in lockstep with the splash readiness gate.
  if (loading && !isWalletInitialized) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.loadingContainer}>
          <Text style={styles.loadingText}>Loading wallet...</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          title="Voi Wallet"
          subtitle={
            isMultiNetworkView
              ? 'All Networks'
              : `Network: ${currentNetworkConfig.name}`
          }
          onAccountSelectorPress={handleAccountSelectorPress}
        />

        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          }
          onScrollBeginDrag={handleUserInteraction}
        >
          {/* Signer Mode Banner */}
          {appMode === 'signer' && (
            <SignerModeBanner onScanPress={handleScanSigningRequest} />
          )}

          {activeAccount && (
            <>
              <RemovedAccountNoticeHost
                onReimport={() =>
                  navigation.navigate('MnemonicImport', { isOnboarding: false })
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

              <Animated.View
                style={[styles.balanceContainerWrapper, balanceAnimatedStyle]}
              >
                <GlassCard
                  variant="medium"
                  style={styles.balanceContainer}
                  borderRadius={theme.borderRadius.xl}
                  padding="lg"
                >
                  <View style={styles.balanceHeader}>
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
                          color={theme.colors.primary}
                        />
                      </Pressable>
                      {isBackgroundRefreshing && (
                        <ActivityIndicator
                          size="small"
                          color={theme.colors.primary}
                        />
                      )}
                    </View>
                  </View>
                  {activeBalanceError && !hasBalanceData ? (
                    // A failed balance load used to render as a plain "$0.00",
                    // which in a wallet reads as lost funds (TASK-40 / U-03).
                    <ErrorStateView
                      error={activeBalanceError}
                      fallbackMessage="Couldn't load your balance."
                      onRetry={retryBalance}
                      style={styles.balanceErrorState}
                      testID="home-balance-error"
                    />
                  ) : isBalanceLoading && !accountBalance ? (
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
                      <View style={styles.loadingBalance}>
                        <ActivityIndicator
                          size="small"
                          color={theme.colors.primary}
                        />
                        <Text style={styles.loadingText}>
                          Loading balance...
                        </Text>
                      </View>
                    )
                  ) : (
                    <>
                      <Text style={styles.balance}>
                        {calculateTotalUsdValue}
                      </Text>
                      {isMultiNetworkView && multiNetworkBalance && (
                        <View style={styles.networkBalanceBreakdown}>
                          <View style={styles.networkBalanceItem}>
                            <Text style={styles.networkBalanceLabel}>Voi</Text>
                            <Text style={styles.networkBalanceValue}>
                              {formatCurrency(voiNetworkUsdValue)}
                            </Text>
                          </View>
                          <View style={styles.networkBalanceDivider} />
                          <View style={styles.networkBalanceItem}>
                            <Text style={styles.networkBalanceLabel}>
                              Algorand
                            </Text>
                            <Text style={styles.networkBalanceValue}>
                              {formatCurrency(algorandNetworkUsdValue)}
                            </Text>
                          </View>
                        </View>
                      )}
                      {!!activeBalanceError && (
                        // Data on screen is cached and a refresh failed — say
                        // so rather than presenting stale numbers as current.
                        <ErrorStateView
                          variant="inline"
                          error={activeBalanceError}
                          fallbackMessage="Couldn't refresh your balance."
                          onRetry={retryBalance}
                          style={styles.balanceStaleNotice}
                          testID="home-balance-stale"
                        />
                      )}
                    </>
                  )}
                </GlassCard>
                <GlassCard
                  variant="light"
                  onPress={handleQRScan}
                  accessibilityLabel="Scan QR code"
                  style={styles.qrButtonTopRight}
                  borderRadius={theme.borderRadius.md}
                  padding="none"
                  borderGlow
                  glowColor={theme.colors.primary}
                  borderColor={theme.colors.primary}
                >
                  <View style={styles.qrButtonInner}>
                    <Ionicons
                      name="qr-code-outline"
                      size={20}
                      color={theme.colors.text}
                    />
                  </View>
                </GlassCard>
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

              {/* View Mode Toggle - Hidden by default (multi-network is primary UX)
                 Users can switch networks via settings if needed */}
              {false && (
                <View style={styles.viewModeContainer}>
                  <ViewModeToggle size="small" showLabel={false} />
                </View>
              )}

              <Animated.View
                style={[styles.actionButtonsRow, actionsAnimatedStyle]}
              >
                <GlassButton
                  variant="secondary"
                  size="md"
                  icon="send"
                  label="Send"
                  onPress={handleSend}
                  style={styles.actionButton}
                  tint={theme.colors.primary}
                  pill
                />
                <GlassButton
                  variant="secondary"
                  size="md"
                  icon="download"
                  label="Receive"
                  onPress={handleReceive}
                  style={styles.actionButton}
                  tint={theme.colors.success}
                  pill
                />
                <GlassButton
                  variant="secondary"
                  size="md"
                  icon="time"
                  label="History"
                  onPress={handleHistory}
                  style={styles.actionButton}
                  // Accent purple: no semantic theme role maps to it
                  tint="#AF52DE"
                  pill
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

              {/* Claimable Tokens Banner */}
              {visibleClaimableCount > 0 && (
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

              <Animated.View style={assetsAnimatedStyle}>
                <GlassCard
                  variant="medium"
                  style={styles.assetsContainer}
                  borderRadius={theme.borderRadius.xl}
                  padding="md"
                >
                  <View style={styles.assetsHeader}>
                    <View style={styles.assetsHeaderLeft}>
                      <Text style={styles.assetsTitle}>Assets</Text>
                    </View>
                    <View style={styles.assetsHeaderCenter}>
                      {isMultiNetworkView && <NetworkFilterToggle />}
                    </View>
                    <View style={styles.assetsHeaderRight}>
                      <GlassCard
                        variant="light"
                        onPress={handleOpenAssetFilter}
                        accessibilityLabel="Filter assets"
                        style={styles.headerIconButton}
                        borderRadius={theme.borderRadius.md}
                        padding="none"
                        borderGlow
                        glowColor={theme.colors.primary}
                        borderColor={theme.colors.secondary}
                      >
                        <View style={styles.headerIconButtonInner}>
                          <Ionicons
                            name="filter-outline"
                            size={20}
                            color={theme.colors.text}
                          />
                        </View>
                      </GlassCard>
                      <GlassCard
                        variant="light"
                        onPress={handleAddAsset}
                        accessibilityLabel="Add asset"
                        style={styles.headerIconButton}
                        borderRadius={theme.borderRadius.md}
                        padding="none"
                        borderGlow
                        glowColor={theme.colors.primary}
                        borderColor={theme.colors.secondary}
                      >
                        <View style={styles.headerIconButtonInner}>
                          <Ionicons
                            name="add-circle-outline"
                            size={20}
                            color={theme.colors.text}
                          />
                        </View>
                      </GlassCard>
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
                  ) : isMultiNetworkView ? (
                    // Multi-network view
                    isMultiNetworkBalanceLoading && !multiNetworkBalance ? (
                      <View style={styles.loadingAssets}>
                        <ActivityIndicator
                          size="small"
                          color={theme.colors.primary}
                        />
                        <Text style={styles.loadingText}>
                          Loading assets...
                        </Text>
                      </View>
                    ) : multiNetworkAssetList ? (
                      multiNetworkAssetList
                    ) : (
                      <View style={styles.loadingAssets}>
                        <Text style={styles.loadingText}>No assets found</Text>
                      </View>
                    )
                  ) : // Single-network view (existing behavior)
                  isBalanceLoading && !accountBalance ? (
                    <View style={styles.loadingAssets}>
                      <ActivityIndicator
                        size="small"
                        color={theme.colors.primary}
                      />
                      <Text style={styles.loadingText}>Loading assets...</Text>
                    </View>
                  ) : (
                    singleNetworkAssetList
                  )}
                </GlassCard>
              </Animated.View>
            </>
          )}
          {!activeAccount && (
            <HomeEmptyState
              walletLoadFailed={walletLoadFailed}
              onGetStarted={() => setIsOnboardingModalVisible(true)}
              onTryAgain={() => {
                void useWalletStore.getState().refresh();
              }}
            />
          )}
        </ScrollView>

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
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.sm,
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
    // Balance Section
    balanceContainerWrapper: {
      position: 'relative',
      marginBottom: theme.spacing.md,
    },
    balanceContainer: {
      alignItems: 'center',
      width: '100%',
    },
    balanceHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      width: '100%',
      marginBottom: theme.spacing.sm,
    },
    balanceHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    infoButtonInline: {
      padding: 4,
      marginLeft: 2,
    },
    balanceLabel: {
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '500',
      color: theme.colors.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
    },
    balance: {
      fontSize: theme.typography.display.fontSize,
      fontWeight: theme.typography.display.fontWeight,
      letterSpacing: theme.typography.display.letterSpacing,
      color: theme.colors.text,
      marginVertical: theme.spacing.xs,
    },
    networkBalanceBreakdown: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      width: '100%',
      marginTop: theme.spacing.md,
      paddingTop: theme.spacing.md,
      borderTopWidth: 1,
      borderTopColor: theme.colors.glassBorder,
    },
    networkBalanceItem: {
      flex: 1,
      alignItems: 'center',
      paddingHorizontal: theme.spacing.md,
    },
    networkBalanceDivider: {
      width: 1,
      height: 32,
      backgroundColor: theme.colors.glassBorder,
    },
    networkBalanceLabel: {
      fontSize: theme.typography.caption.fontSize,
      fontWeight: '500',
      color: theme.colors.textSecondary,
      marginBottom: 4,
      textTransform: 'uppercase',
      letterSpacing: 0.3,
    },
    networkBalanceValue: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    // QR Button
    qrButtonTopRight: {
      position: 'absolute',
      top: theme.spacing.md,
      right: theme.spacing.md,
      zIndex: 10,
    },
    qrButtonInner: {
      width: 40,
      height: 40,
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
    viewModeContainer: {
      marginBottom: theme.spacing.md,
      alignItems: 'center',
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
    actionButton: {
      flex: 1,
    },
    actionButtonText: {
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: 4,
    },
    // Assets Section
    assetsContainer: {
      marginBottom: theme.spacing.md,
    },
    assetsHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    assetsTitle: {
      fontSize: theme.typography.heading3.fontSize,
      fontWeight: theme.typography.heading3.fontWeight,
      color: theme.colors.text,
    },
    assetsHeaderLeft: {
      flexShrink: 0,
    },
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
    headerIconButton: {
      width: 36,
      height: 36,
    },
    headerIconButtonInner: {
      width: 36,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addAssetButton: {
      padding: theme.spacing.xs,
    },
    // Empty State (no account)
  });
