import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * Swap Screen
 * Allows users to swap tokens on Voi Network using Snowball DEX aggregator
 */

import { NoticeSurface } from '@/components/common/NoticeSurface';
import WholeWordText from '@/components/common/WholeWordText';
import { useMotion } from '@/hooks/useMotion';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  Alert,
  Linking,
  BackHandler,
  Animated,
} from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import Toast from 'react-native-toast-message';
import { Ionicons } from '@/components/common/Ionicons';
import {
  useRoute,
  useNavigation,
  CommonActions,
} from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { WalletStackParamList } from '@/navigation/AppNavigator';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useActiveAccount, useWalletStore } from '@/store/walletStore';
import { WalletAccount } from '@/types/wallet';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { TokenSelector } from '@/components/swap/TokenSelector';
import { SwapQuoteDisplay } from '@/components/swap/SwapQuoteDisplay';
import { RouteDetailModal } from '@/components/swap/RouteDetailModal';
import {
  SlippageSettingsModal,
  getStoredSlippage,
} from '@/components/swap/SlippageSettingsModal';
import AccountListModal from '@/components/account/AccountListModal';
import WaitingForConfirmationModal from '@/components/common/WaitingForConfirmationModal';
import { SwapService, SwapToken, UnifiedSwapQuote } from '@/services/swap';
import { NetworkId } from '@/types/network';
import { useCurrentNetwork } from '@/store/networkStore';
import {
  assertActiveNetwork,
  NetworkChangedError,
} from '@/services/network/activeNetwork';
import { NetworkService } from '@/services/network';
import { useSwapNetworkBalance } from '@/hooks/useSwapNetworkBalance';
import { usePostQuantumSigner } from '@/hooks/usePostQuantumSigner';
import { POST_QUANTUM_SWAP_COPY } from '@/services/secure/falcon/postQuantum';
import { getTokenImageSource } from '@/utils/tokenImages';
import {
  getUserFacingMessage,
  PENDING_TRANSACTION_ALERT,
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import {
  parseAmountToBaseUnits,
  sanitizeAmountInput,
  formatBaseUnitsToAmount,
} from '@/utils/bigint';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassCard } from '@/components/common/GlassCard';
import { GlassButton } from '@/components/common/GlassButton';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { CapabilityGate } from '@/components/network/CapabilityGate';
import { useIsSwapEnabled } from '@/store/experimentalStore';
import { registerNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import { redactError } from '@/utils/logRedaction';
import {
  FLOW_LAPSE_TITLE,
  FLOW_WITHHELD_BEFORE_SEND_MESSAGE,
  flowLapsedSince,
} from '@/services/auth/flowLapse';

interface SwapScreenRouteParams {
  assetName?: string;
  assetId?: number;
  accountId: string;
  networkId?: NetworkId;
}

const NATIVE_TOKEN_ID = 0; // Native token ID for both VOI and ALGO

/**
 * Swap on the active network. Opened for a network that isn't active, it
 * offers the switch first; on a network without swap it shows only a notice.
 * The form is keyed on the network so a switch starts it again with that
 * network's tokens.
 */
export default function SwapScreen() {
  const route = useRoute();
  const routeParams = route.params as SwapScreenRouteParams | undefined;
  const network = useCurrentNetwork();
  return (
    <RouteNetworkGate
      networkId={routeParams?.networkId}
      title="Swap Tokens"
      cancelLabel="Cancel"
    >
      <CapabilityGate capability="swap" title="Swap Tokens">
        <SwapForm key={network} />
      </CapabilityGate>
    </RouteNetworkGate>
  );
}

function SwapForm() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY } = useHeaderFrost();
  const { reduced } = useMotion();
  const themeColors = useThemeColors();
  const navigation =
    useNavigation<NativeStackNavigationProp<WalletStackParamList, 'Swap'>>();
  const route = useRoute();
  const routeParams = route.params as SwapScreenRouteParams | undefined;
  const delayedRefreshTimeout = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  // Experimental feature guard - redirect if swap is not enabled
  const isSwapEnabled = useIsSwapEnabled();
  useEffect(() => {
    if (!isSwapEnabled) {
      navigation.goBack();
    }
  }, [isSwapEnabled, navigation]);

  // Swaps are on the active network. A route network that isn't active never
  // gets here, and a switch remounts the form (see SwapScreen).
  const selectedNetwork = useCurrentNetwork();

  const activeAccount = useActiveAccount();
  const accountId = routeParams?.accountId || activeAccount?.id;
  // Swaps sign with activeAccount on selectedNetwork. A post-quantum signer
  // can't swap in this version (the aggregator sets the group's fees), so
  // nothing is quoted or built for it; 'loading' holds the quote back too.
  const postQuantumSigner = usePostQuantumSigner(
    activeAccount?.address,
    selectedNetwork
  );

  // Get accounts for address lookup
  const accounts = useWalletStore((state) => state.wallet?.accounts);
  const currentAccount = accounts?.find((acc) => acc.id === accountId);

  // Balance on the network being swapped on, fetched from that network itself.
  // The wallet store balance follows the app's current network, so it must not
  // back a swap on a different one.
  const {
    balance: accountBalance,
    error: balanceErrorForSelectedNetwork,
    retry: retryBalanceLoad,
    refresh: refreshSelectedNetworkBalance,
  } = useSwapNetworkBalance(currentAccount?.address, selectedNetwork);

  // Token selection state
  const [inputToken, setInputToken] = useState<SwapToken | null>(null);
  const [outputToken, setOutputToken] = useState<SwapToken | null>(null);
  const [showInputTokenSelector, setShowInputTokenSelector] = useState(false);
  const [showOutputTokenSelector, setShowOutputTokenSelector] = useState(false);

  // Amount and quote state
  const [inputAmount, setInputAmount] = useState('');
  const [quote, setQuote] = useState<UnifiedSwapQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  // Monotonic id of the latest in-flight quote request. Only the newest request
  // may mutate quote state, so a slow earlier response can never overwrite a
  // newer quote (whose unsignedTransactions were built for a different amount).
  const quoteRequestIdRef = useRef<number>(0);

  // Slippage and route modals
  const [slippage, setSlippage] = useState(1.0);
  const [showSlippageModal, setShowSlippageModal] = useState(false);
  const [showRouteModal, setShowRouteModal] = useState(false);

  // Transaction state
  const [isSwapping, setIsSwapping] = useState(false);
  const [isWaitingForConfirmation, setIsWaitingForConfirmation] =
    useState(false);

  // Account selector state
  const [isAccountModalVisible, setIsAccountModalVisible] = useState(false);

  // Load initial tokens only on mount: a network switch remounts the form.
  useEffect(() => {
    loadInitialTokens();
    loadStoredSlippage();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount (comment above: a network switch remounts the form instead); both loaders are read at the mount commit.
  }, []);

  useEffect(() => {
    return () => {
      if (delayedRefreshTimeout.current) {
        clearTimeout(delayedRefreshTimeout.current);
        delayedRefreshTimeout.current = null;
      }
    };
  }, []);

  // Handle Android back button for local modals
  useEffect(() => {
    const backHandler = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        // Close modals in order of priority (don't dismiss waiting modal)
        if (showRouteModal) {
          setShowRouteModal(false);
          return true;
        }
        if (showSlippageModal) {
          setShowSlippageModal(false);
          return true;
        }
        if (showOutputTokenSelector) {
          setShowOutputTokenSelector(false);
          return true;
        }
        if (showInputTokenSelector) {
          setShowInputTokenSelector(false);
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
    showRouteModal,
    showSlippageModal,
    showOutputTokenSelector,
    showInputTokenSelector,
    isAccountModalVisible,
  ]);

  const loadInitialTokens = async () => {
    try {
      const provider = SwapService.getProvider(selectedNetwork);

      // Set input token based on route params or default to native token
      if (routeParams?.assetId !== undefined) {
        const token = await provider.getTokenById(routeParams.assetId);
        if (token) {
          setInputToken(token);
        }
      }

      // Default output token to native token if input is not native token
      if (routeParams?.assetId !== NATIVE_TOKEN_ID) {
        const nativeToken = await provider.getTokenById(NATIVE_TOKEN_ID);
        if (nativeToken) {
          setOutputToken(nativeToken);
        }
      }
    } catch (error) {
      console.error('Error loading initial tokens:', error);
    }
  };

  const loadStoredSlippage = async () => {
    const stored = await getStoredSlippage();
    setSlippage(stored);
  };

  // Fetch quote when amount or tokens change.
  // U-04: debounce the fetch (~400ms) so rapid typing issues at most one request
  // per pause, and the monotonic requestId guard inside fetchQuote prevents any
  // late/stale response from overwriting a newer one. Clearing the field clears
  // the quote immediately (no debounce) for responsive UX.
  useEffect(() => {
    // Bump the request id on EVERY input change so any already-in-flight quote
    // request is invalidated immediately (its captured id stops matching), not
    // only when the next fetch starts after the debounce.
    const requestId = ++quoteRequestIdRef.current;
    if (
      postQuantumSigner === false &&
      inputToken &&
      outputToken &&
      inputAmount &&
      parseFloat(inputAmount) > 0
    ) {
      // Clear the now-stale quote so it can't be reviewed/signed in the window.
      setQuote(null);
      setQuoteError(null);
      const t = setTimeout(() => {
        fetchQuote(requestId);
      }, 400);
      return () => clearTimeout(t);
    } else {
      // No valid input to quote: clear state AND loading. A previously in-flight
      // request was just invalidated (id bumped) and its guarded finally won't
      // clear loading, so we must clear it here or the UI stays stuck loading.
      setQuote(null);
      setQuoteError(null);
      setQuoteLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the quote inputs (inputToken, outputToken, inputAmount, slippage) and the post-quantum gate; fetchQuote is a plain render-scope function invoked inside the trailing debounce setTimeout and guarded by quoteRequestIdRef, so it is read at fire time. Listing it (new identity every render) would restart the 400ms debounce on every render, so it is omitted on purpose.
  }, [inputToken, outputToken, inputAmount, slippage, postQuantumSigner]);

  const fetchQuote = async (requestId: number) => {
    // Bail if a newer input change or manual refresh already superseded this
    // scheduled request — don't even enter the loading state for a stale id.
    if (requestId !== quoteRequestIdRef.current) return;
    if (!inputToken || !outputToken || !inputAmount || !activeAccount) return;
    if (postQuantumSigner !== false) return;

    const amountValue = parseFloat(inputAmount);
    if (isNaN(amountValue) || amountValue <= 0) {
      setQuoteError('Please enter a valid amount');
      return;
    }

    // requestId was captured when this fetch was scheduled (in the effect); the
    // guards below drop this response if the inputs changed in the meantime.
    setQuoteLoading(true);
    setQuoteError(null);

    try {
      const provider = SwapService.getProvider(selectedNetwork);

      // Convert amount to base units (exact string parse, no float precision loss)
      const amountInBaseUnits = parseAmountToBaseUnits(
        inputAmount,
        inputToken.decimals
      ).toString();

      const quoteResponse = await provider.getQuote({
        inputTokenId: inputToken.id,
        outputTokenId: outputToken.id,
        amount: amountInBaseUnits,
        userAddress: activeAccount.address,
        slippageTolerance: slippage, // Unified interface uses percentage
      });

      if (requestId !== quoteRequestIdRef.current) return;
      setQuote(quoteResponse);
    } catch (error) {
      if (requestId !== quoteRequestIdRef.current) return;
      console.error('Error fetching quote:', error);
      // TASK-41: aggregator/HTTP errors are unreadable ("Deflex: 502 <html>…").
      setQuoteError(
        getUserFacingMessage(error, {
          fallbackMessage: "We couldn't get a quote for this swap.",
        })
      );
      setQuote(null);
    } finally {
      if (requestId === quoteRequestIdRef.current) {
        setQuoteLoading(false);
      }
    }
  };

  const handleSwapTokens = () => {
    // Get the current output amount to use as new input.
    // quote.outputAmount is a base-unit string; convert it exactly with BigInt
    // (no parseFloat / toLocaleString precision loss).
    let newInputAmount = '';
    if (quote?.outputAmount && outputToken?.decimals !== undefined) {
      try {
        newInputAmount = formatBaseUnitsToAmount(
          BigInt(quote.outputAmount),
          outputToken.decimals
        );
      } catch {
        newInputAmount = '';
      }
    }

    // Swap input and output tokens
    const temp = inputToken;
    setInputToken(outputToken);
    setOutputToken(temp);

    // Set the new input amount (previous output) - quote will recalculate via useEffect
    setInputAmount(newInputAmount);
    setQuote(null);
    setQuoteError(null);
  };

  const handleInputAmountChange = (text: string) => {
    // Normalize locale separator (',' -> '.'). The shared sanitizer avoids the
    // previous bug where ',' was stripped entirely, turning '1,5' into '15' (a
    // 10x error), and rejects ambiguous multi-separator paste (returns null),
    // in which case we keep the previous well-formed value.
    setInputAmount((prev) => sanitizeAmountInput(text) ?? prev);
  };

  // Spendable base-unit balance of the input token. Native reserves min-balance
  // (grows with opt-ins) + a fee headroom; ASAs have no reserve. Shared by the
  // Max button and isSwapDisabled so they agree exactly.
  const getInputSpendableBase = (): bigint => {
    if (!accountBalance || !inputToken) return 0n;
    if (inputToken.id === NATIVE_TOKEN_ID) {
      const balance = BigInt(accountBalance.amount ?? 0);
      const minBalance = BigInt(accountBalance.minBalance ?? 0);
      const feeReserve = BigInt(100000); // ~0.1 native token fee headroom
      const spendable = balance - minBalance - feeReserve;
      return spendable > 0n ? spendable : 0n;
    }
    const asset = accountBalance.assets?.find(
      (a) => String(a.assetId) === String(inputToken.id)
    );
    return asset ? BigInt(asset.amount) : 0n;
  };

  const handleMaxPress = () => {
    if (!inputToken || !accountBalance) return;

    try {
      // Max = spendable balance (native reserves min-balance + fee headroom).
      // formatBaseUnitsToAmount trims trailing zeros and is exact for any magnitude.
      const maxBase = getInputSpendableBase();
      setInputAmount(formatBaseUnitsToAmount(maxBase, inputToken.decimals));
    } catch (error) {
      console.error('Error calculating max amount:', error);
    }
  };

  const handleSlippageSave = (newSlippage: number) => {
    setSlippage(newSlippage);
  };

  // Get swap provider info for branding
  const providerInfo = SwapService.getProviderInfo(selectedNetwork);

  const handleProviderPress = async () => {
    try {
      const supported = await Linking.canOpenURL(providerInfo.url);
      if (supported) {
        await Linking.openURL(providerInfo.url);
      } else {
        Alert.alert('Error', 'Cannot open this URL');
      }
    } catch {
      Alert.alert('Error', 'Failed to open URL');
    }
  };

  // Account selector handlers
  const handleAccountSelectorPress = () => {
    setIsAccountModalVisible(true);
  };

  const handleAccountModalClose = () => {
    setIsAccountModalVisible(false);
  };

  const handleAccountSelect = (selectedAccountId: string) => {
    // Update route params with the new accountId
    navigation.setParams({
      ...(routeParams || {}),
      accountId: selectedAccountId,
    } as SwapScreenRouteParams);
    setIsAccountModalVisible(false);
  };

  const handleAddAccount = () => {
    setIsAccountModalVisible(false);
    // Navigation to add account can be handled here if needed
  };

  const handleReviewSwap = () => {
    if (postQuantumSigner !== false) return;
    if (!quote || !inputToken || !outputToken || !activeAccount) {
      Alert.alert('Error', 'Missing required swap information');
      return;
    }

    // Register callbacks in the callback registry to avoid serialization warnings
    const callbackId = registerNavigationCallbacks({
      onSuccess: async (result: any) => {
        await handleSwapSuccess(result);
      },
      onReject: async () => {
        // Just navigate back
        navigation.goBack();
      },
    });

    // Navigate to UniversalTransactionSigning screen with swap transactions
    navigation.navigate('UniversalTransactionSigning', {
      transactions: quote.unsignedTransactions,
      // AccountMetadata → WalletAccount bridge (matches SendScreen /
      // KeyregConfirmScreen convention); full reconciliation is a later phase.
      account: activeAccount as unknown as WalletAccount,
      title: 'Confirm Swap',
      networkId: selectedNetwork,
      callbackId,
    });
  };

  const handleSwapSuccess = async (result: any) => {
    // Batch signing returns signatures for this caller to submit.
    if (!result?.transactionId && !result?.signedTransactions) {
      Alert.alert('Error', 'No signed transactions returned');
      return;
    }

    setIsSwapping(true);
    setIsWaitingForConfirmation(true);

    try {
      let txId: string;
      // False when it was submitted but not confirmed within the wait: it may
      // still land, so it is announced as pending, not as done (TASK-447).
      let confirmed = true;

      if (result?.transactionId) {
        // Preserve support for an already-submitted result.
        txId = result.transactionId;
        confirmed = result.confirmed !== false;
      } else {
        // Local and remote batch signing both submit here.
        const networkService = NetworkService.getInstance(selectedNetwork);

        // DR-1: the signer returns ARC-0001 `null` for any entry it DECLINED to
        // sign. Submitting a group with a hole (or, as before this contract
        // existed, with raw unsigned bytes in that slot) is what produced the
        // `apaa` msgpack decode failure at algod. Fail loudly instead.
        const rawSigned = result.signedTransactions as (
          string | Uint8Array | null
        )[];
        if (rawSigned.some((txn) => txn === null || txn === undefined)) {
          throw new Error(
            'The wallet declined to sign part of this swap group, so nothing was submitted.'
          );
        }

        // Convert signed transactions from base64 strings to Uint8Array if needed
        const signedTxns = rawSigned.map((txn: string | Uint8Array | null) => {
          if (typeof txn === 'string') {
            return new Uint8Array(Buffer.from(txn, 'base64'));
          }
          return txn as Uint8Array;
        });

        // A lock or background after signing withholds the send (TASK-531).
        // No await between this check and the submit call.
        if (flowLapsedSince(result.lapseEpoch)) {
          Alert.alert(FLOW_LAPSE_TITLE, FLOW_WITHHELD_BEFORE_SEND_MESSAGE);
          return;
        }
        // So does a network switch since review, also with no await between
        // this check and the submit call.
        assertActiveNetwork(selectedNetwork);
        // Submit transaction group
        const submitRes = await networkService.submitTransaction(signedTxns);
        txId = submitRes.txId;
        confirmed = submitRes.confirmed;
      }

      const shortTxId =
        txId && txId.length > 12
          ? `${txId.slice(0, 6)}...${txId.slice(-6)}`
          : txId;

      Toast.show(
        confirmed
          ? {
              type: 'success',
              text1: 'Swap submitted successfully',
              text2: `Transaction ${shortTxId}`,
              visibilityTime: 4500,
              position: 'top',
            }
          : {
              type: 'info',
              text1: PENDING_TRANSACTION_ALERT.title,
              text2: `Transaction ${shortTxId} may still be committed. Check its status in your transaction history.`,
              visibilityTime: 6000,
              position: 'top',
            }
      );

      // Refresh balances once after a short delay to allow indexer updates
      if (delayedRefreshTimeout.current) {
        clearTimeout(delayedRefreshTimeout.current);
      }
      delayedRefreshTimeout.current = setTimeout(() => {
        const store = useWalletStore.getState();
        if (accountId) {
          store.loadAccountBalance(accountId, true);
        }
        store.refreshAllBalances({ force: true });
        // The screen's own balance is fetched per network, so the store refresh
        // above does not reach it.
        refreshSelectedNetworkBalance();
        delayedRefreshTimeout.current = null;
      }, 5000);

      const resolveAssetDetailParams = () => {
        if (!accountId) {
          return null;
        }

        const resolvedAssetId =
          routeParams?.assetId ??
          (inputToken
            ? typeof inputToken.id === 'string'
              ? parseInt(inputToken.id, 10)
              : inputToken.id
            : undefined);

        if (
          resolvedAssetId === undefined ||
          Number.isNaN(Number(resolvedAssetId))
        ) {
          return null;
        }

        return {
          assetName:
            routeParams?.assetName ||
            inputToken?.name ||
            inputToken?.symbol ||
            'Asset',
          assetId: Number(resolvedAssetId),
          accountId,
          networkId: routeParams?.networkId,
        };
      };

      const assetDetailParams = resolveAssetDetailParams();

      navigation.dispatch((state) => {
        const routes: { name: string; params?: Record<string, any> }[] = [
          { name: 'HomeMain' },
        ];

        if (assetDetailParams) {
          routes.push({ name: 'AssetDetail', params: assetDetailParams });
        }

        return CommonActions.reset({
          ...state,
          routes,
          index: routes.length - 1,
        });
      });
    } catch (error) {
      console.error('Error executing swap:', redactError(error));
      // Nothing was signed for or sent on the network now active.
      if (error instanceof NetworkChangedError) {
        Alert.alert('Swap Failed', error.message);
        return;
      }
      // Submitted but not confirmed is not a failure (TASK-447).
      const unsettled = toUnsettledTransactionAlert(error);
      if (unsettled) {
        Alert.alert(unsettled.title, unsettled.message);
        return;
      }
      // TASK-41: keep the "Swap Failed" framing but map the body — a raw
      // algod/aggregator string here is the least actionable message in the app.
      const { message } = toErrorAlert(error, {
        fallbackMessage: "We couldn't complete this swap.",
      });
      Alert.alert('Swap Failed', message);
    } finally {
      setIsSwapping(false);
      setIsWaitingForConfirmation(false);
    }
  };

  const getInputBalance = (): string => {
    if (!inputToken) return '0';
    if (!accountBalance) return balanceErrorForSelectedNetwork ? '—' : '...';

    try {
      const tokenId = inputToken.id;

      // Check for native token (VOI/ALGO)
      if (tokenId === NATIVE_TOKEN_ID) {
        const balance = BigInt(accountBalance.amount || '0');
        const value = Number(balance) / Math.pow(10, 6);
        return value.toLocaleString(undefined, {
          minimumFractionDigits: 0,
          maximumFractionDigits: 6,
        });
      }

      // Find asset by ID - check multiple possible field names
      const asset = accountBalance.assets?.find((a) => {
        const assetId = a.assetId ?? a.contractId;
        return assetId === tokenId;
      });

      if (asset) {
        const balance = BigInt(asset.amount);
        const value = Number(balance) / Math.pow(10, inputToken.decimals);
        return value.toLocaleString(undefined, {
          minimumFractionDigits: 0,
          maximumFractionDigits: inputToken.decimals,
        });
      }
    } catch (error) {
      console.error('Error getting balance:', redactError(error));
    }

    // It may be one of the assets still loading, so its amount is not known.
    return accountBalance.unresolvedAssets ? '—' : '0';
  };

  const isSwapDisabled = (): boolean => {
    if (
      postQuantumSigner !== false ||
      !inputToken ||
      !outputToken ||
      !inputAmount ||
      !quote ||
      isSwapping ||
      quoteLoading
    ) {
      return true;
    }

    const amount = parseFloat(inputAmount);
    if (isNaN(amount) || amount <= 0) {
      return true;
    }

    // R-08: disable when the entered amount exceeds the user's balance of the
    // input token. Compared in exact BigInt base units (never Number-downcast a
    // balance). Only a real over-balance disables the swap — if the balance is
    // still unknown (accountBalance not loaded yet) we do NOT hard-disable here.
    if (accountBalance) {
      try {
        // Compare against the SPENDABLE balance (native reserves min-balance +
        // fee headroom), consistent with the Max button.
        const spendableBase = getInputSpendableBase();
        const wanted = parseAmountToBaseUnits(inputAmount, inputToken.decimals);
        if (wanted > spendableBase) {
          return true;
        }
      } catch {
        // Malformed amount that parseAmountToBaseUnits rejects -> treat as disabled.
        return true;
      }
    }

    return false;
  };

  const renderTokenIcon = (token: SwapToken | null) => {
    if (!token) return null;

    const imageSource = getTokenImageSource(token, selectedNetwork);

    if (imageSource) {
      if (imageSource.type === 'uri') {
        return (
          <Image
            source={{ uri: imageSource.uri }}
            style={styles.tokenIcon}
            contentFit="cover"
            cachePolicy="memory-disk"
            recyclingKey={imageSource.uri}
            placeholder={require('../../../assets/icon.png')}
          />
        );
      } else {
        return <Image source={imageSource.source} style={styles.tokenIcon} />;
      }
    }

    // Fallback to placeholder
    return (
      <View style={styles.tokenIconPlaceholder}>
        <Text style={styles.tokenIconText}>{token.symbol[0]}</Text>
      </View>
    );
  };

  // Skeleton animation for loading state. useState factory (not
  // useRef(new Animated.Value(0)).current) so the Animated.Value is allocated
  // once and stable across renders — the ref form constructed and discarded a
  // fresh Animated.Value on every render and read a ref during render. Skeleton
  // shimmer only; no quote/swap math depends on this.
  const [skeletonAnim] = useState(() => new Animated.Value(0));

  useEffect(() => {
    let animation: Animated.CompositeAnimation | null = null;

    if (quoteLoading) {
      animation = Animated.loop(
        Animated.sequence([
          Animated.timing(skeletonAnim, {
            toValue: 1,
            duration: 1000,
            useNativeDriver: true,
          }),
          Animated.timing(skeletonAnim, {
            toValue: 0,
            duration: 1000,
            useNativeDriver: true,
          }),
        ])
      );
      animation.start();
    } else {
      skeletonAnim.setValue(0);
    }

    return () => {
      if (animation) {
        animation.stop();
      }
    };
  }, [quoteLoading, skeletonAnim]);

  const skeletonOpacity = skeletonAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.3, 0.7],
  });

  // Format USD value for display
  const formatUsdValue = (value: number | undefined): string | null => {
    if (value === undefined || value === 0) return null;
    return `~$${value.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };

  // Get USD value for input amount - use usdIn from quote when available
  const getInputUsdValue = (): string | null => {
    if (!inputToken || !inputAmount || !quote) return null;
    const amountValue = parseFloat(inputAmount);
    if (isNaN(amountValue) || amountValue <= 0) return null;

    // Use usdIn directly from quote if available
    if (quote.usdIn !== undefined) {
      return formatUsdValue(quote.usdIn);
    }

    // Fallback to tokenValues calculation for Snowball
    if (quote.tokenValues) {
      const tokenIdStr = String(inputToken.id);
      const usdPerToken = quote.tokenValues[tokenIdStr];
      if (usdPerToken !== undefined) {
        return formatUsdValue(amountValue * usdPerToken);
      }
    }

    return null;
  };

  // Get USD value for output amount - use usdOut from quote when available
  const getOutputUsdValue = (): string | null => {
    if (!outputToken || !quote?.outputAmount) return null;

    // Use usdOut directly from quote if available
    if (quote.usdOut !== undefined) {
      return formatUsdValue(quote.usdOut);
    }

    // Fallback to tokenValues calculation for Snowball
    if (quote.tokenValues) {
      const tokenIdStr = String(outputToken.id);
      const usdPerToken = quote.tokenValues[tokenIdStr];
      if (usdPerToken !== undefined) {
        const outputValue =
          parseFloat(quote.outputAmount) / Math.pow(10, outputToken.decimals);
        return formatUsdValue(outputValue * usdPerToken);
      }
    }

    return null;
  };

  if (!activeAccount || !accountId) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={['top']}
        >
          <UniversalHeader
            title="Swap"
            onBackPress={() => navigation.goBack()}
          />
          <View style={styles.errorContainer}>
            <GlassCard variant="medium">
              <View style={styles.errorIcon}>
                <Ionicons
                  name="person-outline"
                  size={28}
                  color={themeColors.error}
                />
              </View>
              <Text style={styles.errorText}>No account selected</Text>
            </GlassCard>
          </View>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Swap Tokens"
          showBackButton
          onBackPress={() => navigation.goBack()}
          onAccountSelectorPress={handleAccountSelectorPress}
          rightAction={<NetworkBadge compact />}
        />

        <KeyboardAwareScrollView
          inTabScreen={tabBar.inTabs}
          onScroll={(event) => {
            scrollY.set(event.nativeEvent.contentOffset.y);
          }}
          scrollEventThrottle={16}
          contentContainerStyle={styles.scrollContent}
          footer={
            <GlassButton
              variant="primary"
              label="Review Swap"
              icon="swap-horizontal"
              loading={isSwapping}
              disabled={isSwapDisabled()}
              onPress={handleReviewSwap}
              fullWidth
              glow
              size="lg"
            />
          }
          footerStyle={styles.footer}
          footerTestID="swap-footer"
        >
          {/* Balance load failure for the selected network. Shown only while
              there is still no balance: a stale-refresh failure over a balance
              we already have is not worth interrupting the swap for. */}
          {balanceErrorForSelectedNetwork && !accountBalance ? (
            <ErrorStateView
              variant="inline"
              error={balanceErrorForSelectedNetwork}
              onRetry={retryBalanceLoad}
              fallbackMessage="We couldn't load this account's balance."
              style={styles.balanceErrorNotice}
              testID="swap-balance-error"
            />
          ) : null}

          {/* Input Token Section */}
          <View style={styles.tokenSection}>
            <GlassCard variant="medium" style={styles.tokenCard}>
              <Text style={styles.sectionLabel}>You pay</Text>
              {/* Top Row: Amount + Token Selector */}
              <View style={styles.mainRow}>
                <View style={styles.amountContainer}>
                  <TextInput
                    style={styles.amountInput}
                    value={inputAmount}
                    onChangeText={handleInputAmountChange}
                    placeholder="0.0"
                    placeholderTextColor={themeColors.textMuted}
                    keyboardType="decimal-pad"
                    editable={!!inputToken}
                  />
                </View>
                <TouchableOpacity
                  style={styles.tokenSelector}
                  onPress={() => setShowInputTokenSelector(true)}
                >
                  {inputToken ? (
                    <>
                      {renderTokenIcon(inputToken)}
                      <Text style={styles.tokenSymbol}>
                        {inputToken.symbol}
                      </Text>
                    </>
                  ) : (
                    <Text style={styles.selectTokenText}>Select</Text>
                  )}
                  <Ionicons
                    name="chevron-down"
                    size={18}
                    color={themeColors.text}
                  />
                </TouchableOpacity>
              </View>

              {/* Bottom Row: USD Value + Balance */}
              <View style={styles.bottomRow}>
                <Text style={styles.usdValue}>{getInputUsdValue() || ' '}</Text>
                <View style={styles.balanceRow}>
                  {inputToken && (
                    <>
                      <Text style={styles.balanceText}>
                        Bal: {getInputBalance()}
                      </Text>
                      <TouchableOpacity
                        style={styles.maxButton}
                        onPress={handleMaxPress}
                      >
                        <Text style={styles.maxButtonText}>MAX</Text>
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              </View>
            </GlassCard>
          </View>

          {/* Swap Button */}
          <View style={styles.swapButtonContainer}>
            <TouchableOpacity
              style={styles.swapButton}
              onPress={handleSwapTokens}
              disabled={!inputToken || !outputToken}
              accessibilityRole="button"
              accessibilityLabel="Swap input and output tokens"
            >
              <Ionicons
                name="swap-vertical"
                size={24}
                color={themeColors.primaryDark}
              />
            </TouchableOpacity>
          </View>

          {/* Output Token Section */}
          <View style={styles.tokenSection}>
            <GlassCard variant="medium" style={styles.tokenCard}>
              <Text style={styles.sectionLabel}>You receive</Text>
              {/* Top Row: Amount + Token Selector */}
              <View style={styles.mainRow}>
                <View style={styles.amountContainer}>
                  {quoteLoading ? (
                    <Animated.View
                      style={[
                        styles.skeleton,
                        styles.skeletonAmount,
                        { opacity: reduced ? 0.5 : skeletonOpacity },
                      ]}
                    />
                  ) : (
                    <WholeWordText style={styles.outputAmount}>
                      {quote &&
                      quote.outputAmount &&
                      outputToken &&
                      outputToken.decimals !== undefined
                        ? (
                            parseFloat(quote.outputAmount) /
                            Math.pow(10, outputToken.decimals)
                          ).toLocaleString(undefined, {
                            minimumFractionDigits: 0,
                            maximumFractionDigits: Math.min(
                              outputToken.decimals,
                              6
                            ),
                          })
                        : '0.0'}
                    </WholeWordText>
                  )}
                </View>
                <TouchableOpacity
                  style={styles.tokenSelector}
                  onPress={() => setShowOutputTokenSelector(true)}
                >
                  {outputToken ? (
                    <>
                      {renderTokenIcon(outputToken)}
                      <Text style={styles.tokenSymbol}>
                        {outputToken.symbol}
                      </Text>
                    </>
                  ) : (
                    <Text style={styles.selectTokenText}>Select</Text>
                  )}
                  <Ionicons
                    name="chevron-down"
                    size={18}
                    color={themeColors.text}
                  />
                </TouchableOpacity>
              </View>

              {/* Bottom Row: USD Value */}
              <View style={styles.bottomRow}>
                {quoteLoading ? (
                  <Animated.View
                    style={[
                      styles.skeleton,
                      styles.skeletonUsd,
                      { opacity: reduced ? 0.5 : skeletonOpacity },
                    ]}
                  />
                ) : (
                  <Text style={styles.usdValue}>
                    {getOutputUsdValue() || ' '}
                  </Text>
                )}
              </View>
            </GlassCard>
          </View>

          {/* Quote Display */}
          <SwapQuoteDisplay
            quote={quote}
            inputToken={inputToken}
            outputToken={outputToken}
            loading={quoteLoading}
            error={quoteError}
            slippage={slippage}
            onRefresh={() => fetchQuote(++quoteRequestIdRef.current)}
            onSlippagePress={() => setShowSlippageModal(true)}
            onRouteDetailPress={() => setShowRouteModal(true)}
          />

          {postQuantumSigner === true && (
            <NoticeSurface tone="error" style={styles.postQuantumNotice}>
              <Text style={styles.postQuantumNoticeText}>
                {POST_QUANTUM_SWAP_COPY}
              </Text>
            </NoticeSurface>
          )}
          {/* Powered by swap provider */}
          <View style={styles.poweredByContainer}>
            <Text style={styles.poweredByText}>Powered by </Text>
            {providerInfo.provider === 'snowball' && (
              <Image
                source={require('../../../assets/snowballSwap.png')}
                style={styles.poweredByLogo}
                contentFit="contain"
              />
            )}
            <TouchableOpacity
              onPress={handleProviderPress}
              style={styles.providerButton}
            >
              <Text style={styles.providerLink}>{providerInfo.name}</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAwareScrollView>

        {/* Modals */}
        <TokenSelector
          visible={showInputTokenSelector}
          accountId={accountId!}
          networkId={selectedNetwork}
          selectedTokenId={inputToken?.id}
          excludeTokenId={outputToken?.id}
          ownedOnly={true}
          onClose={() => setShowInputTokenSelector(false)}
          onSelect={setInputToken}
        />

        <TokenSelector
          visible={showOutputTokenSelector}
          accountId={accountId!}
          networkId={selectedNetwork}
          selectedTokenId={outputToken?.id}
          excludeTokenId={inputToken?.id}
          ownedOnly={false}
          onClose={() => setShowOutputTokenSelector(false)}
          onSelect={setOutputToken}
        />

        <SlippageSettingsModal
          visible={showSlippageModal}
          currentSlippage={slippage}
          onClose={() => setShowSlippageModal(false)}
          onSave={handleSlippageSave}
        />

        {quote && inputToken && outputToken && (
          <RouteDetailModal
            visible={showRouteModal}
            route={quote.route}
            inputToken={inputToken}
            outputToken={outputToken}
            estimatedOutput={quote.outputAmount}
            minimumOutput={quote.minimumOutputAmount}
            onClose={() => setShowRouteModal(false)}
          />
        )}
      </SafeAreaView>

      {/* Account List Modal - rendered outside SafeAreaView to ensure proper z-index */}
      <AccountListModal
        isVisible={isAccountModalVisible}
        onClose={handleAccountModalClose}
        onAddAccount={handleAddAccount}
        onAccountSelect={handleAccountSelect}
      />

      <WaitingForConfirmationModal
        visible={isWaitingForConfirmation}
        title="Waiting for confirmation"
        message="Your swap has been submitted. We're waiting for the network to confirm it."
        subMessage="You can safely leave this screen after confirmation."
      />
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    scrollContent: {
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xl,
    },
    errorContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    errorIcon: {
      alignSelf: 'center',
      marginBottom: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.errorLight,
      padding: theme.spacing.md,
    },
    errorText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.error,
    },
    balanceErrorNotice: {
      marginBottom: theme.spacing.sm,
    },
    postQuantumNotice: {
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.sm,
    },
    postQuantumNoticeText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.error,
      textAlign: 'center',
    },
    tokenSection: {
      marginBottom: theme.spacing.xs,
    },
    sectionLabel: {
      ...theme.typography.body,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.sm,
    },
    tokenCard: { borderRadius: theme.borderRadius.xl },
    mainRow: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    amountContainer: { flexGrow: 1, flexBasis: 160 },
    amountInput: {
      minHeight: 44,
      fontSize: theme.typography.heading1.fontSize,
      fontVariant: ['tabular-nums'],
      fontWeight: '600',
      color: theme.colors.text,
    },
    outputAmount: {
      fontSize: theme.typography.heading1.fontSize,
      fontVariant: ['tabular-nums'],
      fontWeight: '600',
      color: theme.colors.text,
    },
    bottomRow: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      marginTop: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    balanceRow: {
      flexShrink: 1,
      marginLeft: 'auto',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    usdValue: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    skeleton: {
      backgroundColor: theme.colors.surfaceVariant,
      borderRadius: theme.borderRadius.md,
    },
    skeletonAmount: {
      height: 34,
      width: '50%',
    },
    skeletonUsd: {
      height: 16,
      width: '25%',
    },
    maxButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      backgroundColor: theme.colors.primary + '20',
      borderRadius: theme.borderRadius.sm,
    },
    maxButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '700',
      color: theme.colors.primaryDark,
    },
    tokenSelector: {
      minHeight: 44,
      maxWidth: '100%',
      marginLeft: 'auto',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      backgroundColor: theme.colors.surfaceAlt,
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      borderColor: theme.glassLevels[1].border,
    },
    tokenIcon: {
      width: 24,
      height: 24,
      borderRadius: 12,
    },
    tokenIconPlaceholder: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: theme.colors.primary + '20',
      alignItems: 'center',
      justifyContent: 'center',
    },
    tokenIconText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '700',
      color: theme.colors.primaryDark,
    },
    tokenSymbol: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    selectTokenText: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    balanceText: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    swapButtonContainer: {
      alignItems: 'center',
      marginVertical: theme.spacing.xs,
    },
    swapButton: {
      ...theme.shadows.sm,
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: theme.colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
    },
    poweredByContainer: {
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.sm,
    },
    poweredByText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginRight: theme.spacing.xs,
    },
    providerButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    providerLink: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    poweredByLogo: {
      height: 30,
      width: 30,
      marginHorizontal: theme.spacing.xs,
    },
  });
