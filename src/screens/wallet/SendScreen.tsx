import { useNetworkFriends, useFriendsStore } from '@/store/friendsStore';
import { useAddressLabel } from '@/hooks/useAddressLabel';
import { useAssetImageUrl } from '@/hooks/useAssetImageUrl';
import { AddressName } from '@/components/social/AddressName';
import {
  addressAccessibilityLabel,
  friendLabel,
  matchesNickname,
  matchingFriends,
  safeNetworkName,
  verifiedEnvoiName,
} from '@/utils/friendLabel';
import { columnStyle } from '@/constants/layout';
import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import algosdk from 'algosdk';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  ScrollView,
  BackHandler,
  useWindowDimensions,
} from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import {
  useRoute,
  useNavigation,
  CommonActions,
  useFocusEffect,
  type NavigationProp,
} from '@react-navigation/native';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { TransactionService } from '@/services/transactions';
import { NetworkService } from '@/services/network';
import { fitAmount } from '@/utils/fitAmount';
import { chooseSendOption, SendOption } from '@/utils/sendOptionSelection';
import {
  useActiveAccount,
  useActiveAccountBalance,
  useWalletStore,
} from '@/store/walletStore';
import {
  formatNativeBalance,
  formatAssetBalance,
  parseAmountToBaseUnits,
  formatBaseUnitsToAmount,
  sanitizeAmountInput,
} from '@/utils/bigint';
import {
  AccountType,
  type WalletAccount,
  type AssetBalance,
  type AccountBalance,
} from '@/types/wallet';
import {
  useCurrentNetwork,
  useCurrentNetworkConfig,
} from '@/store/networkStore';
import { useIsMessagingEnabled } from '@/store/experimentalStore';
import { NetworkId } from '@/types/network';
import {
  getNetworkConfig,
  networkWithCapability,
} from '@/services/network/config';
import { NFTToken } from '@/types/nft';
import { safeDappText, stripDappText } from '@/utils/dappText';
import {
  resolveAddressOrName,
  isLikelyEnvoiName,
  formatAddress,
} from '@/utils/address';
import { isAlgorandPaymentUri, parseAlgorandUri } from '@/utils/algorandUri';
import { canonicalAddress } from '@/utils/canonicalAddress';
import { toErrorAlert } from '@/utils/errorMapping';
import { getNameProvider, type NameSearchResult } from '@/services/names';
import AccountAvatar from '@/components/account/AccountAvatar';
import AccountListModal from '@/components/account/AccountListModal';
import AddAccountModal from '@/components/account/AddAccountModal';
import AccountRecipientModal from '@/components/account/AccountRecipientModal';
import UniversalHeader from '@/components/common/UniversalHeader';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { SecureKeyManager } from '@/services/secure/keyManager';
import NetworkAssetSelector from '@/components/send/NetworkAssetSelector';
import { RequestNetworkNotice } from '@/components/send/RequestNetworkNotice';
import { networkName } from '@/components/network/networkName';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import NetworkBadge from '@/components/network/NetworkBadge';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassButton } from '@/components/common/GlassButton';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { redactError } from '@/utils/logRedaction';

interface SendScreenRouteParams {
  assetName?: string;
  assetId?: number;
  accountId?: string;
  networkId?: string;
  // Set by payment-request links (ARC-0090 payment URIs, voi://send): only
  // these may be used on the active network instead of their own.
  paymentRequest?: boolean;
  // The network a payment request was made for, set when the person chose
  // to use it on the active network instead.
  requestNetworkId?: string;
  // ARC-72 NFT token for transfer
  nftToken?: NFTToken;
  // Payment request parameters from ARC-0090 URIs
  recipient?: string;
  amount?: string;
  note?: string;
  label?: string;
  asset?: string;
  fee?: string; // Transaction fee in microunits from URI
  isXnote?: boolean; // Whether the note is non-modifiable (xnote)
  qrResult?: string; // Scanned data handed back by the QR scanner
}

/**
 * A payment request can be used on the active network. An NFT requires its
 * own network. A switch starts the form again on the new network.
 */
export default function SendScreen() {
  const route = useRoute();
  const navigation =
    useNavigation<NavigationProp<{ Send: SendScreenRouteParams }>>();
  const routeParams = route.params as SendScreenRouteParams | undefined;
  const currentNetwork = useCurrentNetwork();
  const requestedNetworkId = [
    routeParams?.networkId,
    routeParams?.nftToken?.networkId,
  ].find((id) => !!id && id !== currentNetwork);
  // Only a payment request gated on its own network may be used here; a Send
  // opened from an asset or an NFT keeps the switch-or-cancel gate.
  const canStay =
    !!requestedNetworkId &&
    requestedNetworkId === routeParams?.networkId &&
    routeParams?.paymentRequest === true &&
    !routeParams?.nftToken;
  const stay = () => {
    navigation.setParams({
      networkId: undefined,
      requestNetworkId: routeParams?.networkId,
    });
  };
  return (
    <RouteNetworkGate
      networkId={requestedNetworkId}
      title="Send"
      cancelLabel="Cancel"
      onStay={canStay ? stay : undefined}
      stayLabel={canStay ? `Use on ${networkName(currentNetwork)}` : undefined}
    >
      <SendForm key={currentNetwork} />
    </RouteNetworkGate>
  );
}

function nftAsset(nft: NFTToken) {
  return nft.asa
    ? { assetType: 'asa' as const, assetId: nft.asa.assetId }
    : {
        assetType: 'arc72' as const,
        contractId: nft.contractId,
        tokenId: nft.tokenId,
      };
}

/**
 * Validates `transfer` and prices the fee its confirmation shows, which the
 * form's estimate can't be: it may still be running, or be for an earlier state
 * of the form. Throws when a valid transfer can't be priced.
 */
async function validateAndPrice(
  transfer: Parameters<typeof TransactionService.validateTransaction>[0],
  account: WalletAccount
): Promise<{ errors: string[]; fee?: number }> {
  // Runs alongside validation. Its failure is kept as a value, so it is handled
  // even when validation ends first.
  const pricing = TransactionService.estimateTransactionCost(transfer).then(
    (cost) => ({ fee: cost.fee }),
    (error: unknown) => ({ error })
  );
  const errors = await TransactionService.validateTransaction(
    transfer,
    account
  );
  if (errors.length > 0) return { errors };
  const priced = await pricing;
  if ('error' in priced) throw priced.error;
  return { errors, fee: priced.fee };
}

const NICKNAME_NOT_LOOKED_UP =
  "Matches one of your nicknames, so it wasn't looked up. Choose the friend from contacts, or enter their address.";

function SendForm() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const { scrollY } = useHeaderFrost();
  const navigation = useNavigation();
  const currentNetwork = useCurrentNetwork();
  const currentNetworkConfig = useCurrentNetworkConfig();

  const route = useRoute();
  const routeParams = route.params as SendScreenRouteParams | undefined;

  // The send's network is the active one. A route (or NFT) network that isn't
  // active never reaches this form (SendScreen offers the switch first), and
  // the form is remounted when the network changes.
  const selectedNetworkId: NetworkId = currentNetwork;

  const [recipientInput, setRecipientInput] = useState('');
  const [recipientAddress, setRecipientAddress] = useState('');
  const recipientLabel = useAddressLabel(recipientAddress);
  // Typed text that is part of a private nickname never reaches the name
  // service, so neither lookup below runs until the friends list is known:
  // loaded, or failed to load (then no nickname is known to protect).
  const friends = useNetworkFriends(selectedNetworkId);
  const friendsKnown = useFriendsStore(
    (s) => s.isInitialized || (!s.isLoading && !!s.lastError)
  );
  const friendsInitialized = useFriendsStore((s) => s.isInitialized);
  const initializeFriends = useFriendsStore((s) => s.initialize);
  useEffect(() => {
    if (!friendsInitialized) void initializeFriends();
  }, [friendsInitialized, initializeFriends]);
  const [recipientInputFocused, setRecipientInputFocused] = useState(false);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [estimatedFee, setEstimatedFee] = useState<number>(0);
  const [isSending, setIsSending] = useState(false);
  const [isAccountModalVisible, setIsAccountModalVisible] = useState(false);
  const [isAddAccountModalVisible, setIsAddAccountModalVisible] =
    useState(false);
  const [isAccountRecipientModalVisible, setIsAccountRecipientModalVisible] =
    useState(false);
  const [isResolvingName, setIsResolvingName] = useState(false);
  const [nameResolutionError, setNameResolutionError] = useState<string | null>(
    null
  );
  const [resolvedName, setResolvedName] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<NameSearchResult[]>([]);
  const friendMatches = useMemo(() => {
    const trimmed = recipientInput.trim();
    if (!trimmed || recipientAddress || canonicalAddress(trimmed)) return [];
    return matchingFriends(friends, recipientInput);
  }, [friends, recipientInput, recipientAddress]);
  // An address has several valid spellings: compare canonical ones.
  const remoteMatches = searchResults.filter((result) => {
    const address = canonicalAddress(result.address) ?? result.address;
    return !friendMatches.some(
      (friend) =>
        (canonicalAddress(friend.address) ?? friend.address) === address
    );
  });
  const [isSearchingNames, setIsSearchingNames] = useState(false);
  const [selectedAssetId, setSelectedAssetId] = useState<number | null>(null);
  const [showAssetSelector, setShowAssetSelector] = useState(false);
  const [signingLoading, setSigningLoading] = useState(true);
  const [signingError, setSigningError] = useState(false);
  const [signingAttempt, setSigningAttempt] = useState(0);
  // TASK-425: how a WATCH account would sign on the send network, from the
  // signer's own route resolution (null for any other account type).
  const [watchSigner, setWatchSigner] = useState<
    'software' | 'ledger' | 'falcon' | 'unavailable' | null
  >(null);
  const watchCanSign =
    watchSigner === 'software' ||
    watchSigner === 'ledger' ||
    watchSigner === 'falcon';

  const contextAssetName = routeParams?.assetName;
  const contextNftToken = routeParams?.nftToken;

  // The asset the send flow is scoped to (parsed from the route). It belongs
  // to the active network (asset ids repeat across networks; 0 is the native
  // token everywhere). Depended on by the option builder below, so keep it
  // memoized (and reactive to BOTH `asset` and `assetId` route params).
  const initialAssetId = useMemo(() => {
    return routeParams?.asset
      ? isNaN(parseInt(routeParams.asset, 10))
        ? undefined
        : parseInt(routeParams.asset, 10)
      : routeParams?.assetId;
  }, [routeParams?.asset, routeParams?.assetId]);

  // A route asset of 0 (or none) is the native default, not an asset context.
  const contextAssetId = initialAssetId ? initialAssetId : null;

  // Determine the effective asset ID to use - context takes precedence over selected
  const effectiveAssetId =
    contextAssetId !== undefined && contextAssetId !== null
      ? contextAssetId
      : selectedAssetId;
  const hasNoContext = contextAssetId === undefined || contextAssetId === null;

  // Initialize selectedAssetId to native token when no context is provided
  useEffect(() => {
    if (hasNoContext && selectedAssetId === null) {
      setSelectedAssetId(0); // Default to native token
    }
  }, [hasNoContext, selectedAssetId]);

  // Track if note is non-modifiable (xnote from ARC-0090)
  const [isNoteReadOnly, setIsNoteReadOnly] = useState(false);

  // Identifies the request Send was opened for. A new payment request for the
  // same asset and network is still a new request, so its prefill fields are
  // part of the key: a manual pick never carries over from an earlier one.
  // qrResult is left out because Send clears it after reading it.
  const optionRouteKey = JSON.stringify([
    routeParams?.asset,
    routeParams?.assetId,
    routeParams?.networkId,
    routeParams?.requestNetworkId,
    routeParams?.recipient,
    routeParams?.amount,
    routeParams?.note,
    routeParams?.label,
    routeParams?.fee,
    routeParams?.isXnote,
  ]);
  // The request the prefill below last ran for (null before the first run).
  const prefilledRouteKey = useRef<string | null>(null);
  // Fee estimates are asynchronous: only the most recently started one may
  // write the fee, and a new request discards any still in flight.
  const feeEstimateSeq = useRef(0);
  // Bumped when a new request resets the form, so the fee is re-estimated on
  // the following render, from the new request's values.
  const [feeRequestNonce, setFeeRequestNonce] = useState(0);
  // Clears the fee and discards any estimate still in flight, so a fee priced
  // for the previous selection cannot land after the clear.
  const clearFeeEstimate = () => {
    feeEstimateSeq.current += 1;
    setEstimatedFee(0);
  };

  // Pre-fill form fields from payment request parameters
  useEffect(() => {
    let cancelled = false;
    if (prefilledRouteKey.current !== optionRouteKey) {
      const isFirstRun = prefilledRouteKey.current === null;
      prefilledRouteKey.current = optionRouteKey;
      // React Navigation updates the params of an already-open Send in place,
      // so the previous request's values would otherwise stay next to the new
      // one. Params carrying only a scanned `qrResult` fill in a recipient for
      // the request being edited rather than starting a new one: when they
      // reach an open Send, its amount and note stay.
      if (!isFirstRun && !routeParams?.qrResult) {
        setRecipientInput('');
        setAmount('');
        setNote('');
        setIsNoteReadOnly(false);
        setResolvedName(null);
        // The resolved address is what Send actually sends to: clear it with
        // the field, or the previous request's address stays the target until
        // the debounced resolver catches up. Clearing it also re-runs the
        // resolver when the new request names the same recipient.
        setRecipientAddress('');
        setNameResolutionError(null);
        setEstimatedFee(0);
        feeEstimateSeq.current += 1;
        setFeeRequestNonce((n) => n + 1);
      }
    }
    if (routeParams) {
      const recipient =
        routeParams.recipient && canonicalAddress(routeParams.recipient);
      if (recipient) {
        // The debounced resolver sets the send target from this input.
        setRecipientInput(recipient);
      }
      if (routeParams.amount && /^\d+$/.test(routeParams.amount)) {
        // routeParams.amount is RAW base units. Resolve the asset's real
        // decimals and convert base -> display exactly once. Native tokens
        // (no asset / asset 0) use 6 decimals; otherwise look up the ASA.
        const assetIdRaw = routeParams.asset
          ? parseInt(routeParams.asset)
          : undefined;
        const rawAmount = BigInt(routeParams.amount);

        // Resolve the asset's decimals on the send's network, the active one
        // (TASK-245 item 1: never on a network the screen was on before).
        const prefillNetworkId: NetworkId = currentNetwork;

        (async () => {
          let decimals: number;
          if (assetIdRaw === undefined || assetIdRaw === 0) {
            decimals = 6;
          } else {
            try {
              const info =
                await NetworkService.getInstance(prefillNetworkId).getAssetInfo(
                  assetIdRaw
                );
              const rawDecimals = info?.params?.decimals;
              if (rawDecimals === undefined || rawDecimals === null) {
                // Params unavailable (e.g. a 404 resolves to null): don't
                // prefill a wrong-magnitude amount.
                return;
              }
              decimals = Number(rawDecimals);
            } catch {
              // Don't guess a wrong value: leave the field empty on failure.
              return;
            }
          }

          const divisor = BigInt(10) ** BigInt(decimals);
          const wholePart = rawAmount / divisor;
          const fractionalPart = rawAmount % divisor;

          let displayAmount = wholePart.toString();
          if (fractionalPart > 0) {
            const fractionalStr = fractionalPart
              .toString()
              .padStart(decimals, '0')
              .replace(/0+$/, '');
            if (fractionalStr) {
              displayAmount += '.' + fractionalStr;
            }
          }

          if (!cancelled) {
            setAmount(displayAmount);
          }
        })();
      }
      if (routeParams.note) {
        // Sanitize note to prevent potential issues
        const sanitizedNote = routeParams.note.slice(0, 1000); // Limit length
        setNote(sanitizedNote);
        // If isXnote is set, make note field read-only
        if (routeParams.isXnote) {
          setIsNoteReadOnly(true);
        }
      }
      // label is display only, used for recipient name
      if (routeParams.label && routeParams.recipient) {
        const sanitizedLabel = routeParams.label.slice(0, 100); // Limit label length
        setResolvedName(safeNetworkName(sanitizedLabel) ?? null);
      }
      // Fee parameter from ARC-0090 URI
      if (routeParams.fee && /^\d+$/.test(routeParams.fee)) {
        const feeInMicrounits = parseInt(routeParams.fee);
        if (feeInMicrounits >= 1000) {
          // Minimum fee is 1000 microunits
          setEstimatedFee(feeInMicrounits);
        }
      }
    }
    return () => {
      cancelled = true;
    };
    // Keyed on the request, not on the params object: every request field the
    // prefill reads is part of optionRouteKey, while a scanned `qrResult`
    // merged into the open request (and its later clear) changes only the
    // params object and must not re-apply the request's recipient, amount,
    // note or fee over the user's edits. The same request delivered again
    // therefore leaves the form as the user left it. `currentNetwork` is the
    // network the decimals are looked up on (see prefillNetworkId above).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- routeParams is read at the commit where optionRouteKey (which covers every request field read here) or currentNetwork changed; a qrResult-only params change must not re-run the prefill.
  }, [optionRouteKey, currentNetwork]);

  const activeAccount = useActiveAccount();
  // The active account's balance on the active network, as the wallet store
  // holds it: the source of the asset options.
  const activeBalance = useActiveAccountBalance();
  const storeBalance = activeBalance.balance;

  // What the send can be in: the native token and every asset the account
  // holds on the active network. Asset ids repeat across networks, so nothing
  // from another network is ever offered.
  const assetOptions = useMemo<
    {
      networkId: NetworkId;
      assetId: number;
      balance: bigint;
      decimals: number;
      symbol: string;
      name: string;
      assetType?: 'asa' | 'arc200' | 'arc72';
      contractId?: number;
      imageUrl?: string;
    }[]
  >(() => {
    if (!storeBalance) return [];
    const native = {
      networkId: currentNetwork,
      assetId: 0,
      balance: BigInt(storeBalance.amount),
      decimals: 6,
      symbol: currentNetworkConfig.nativeToken,
      name: currentNetworkConfig.nativeToken,
      imageUrl: undefined, // Native token images are handled by network config
    };
    const held = (storeBalance.assets ?? []).map((asset) => {
      const isArc200 = asset.assetType === 'arc200';
      const id = (isArc200 ? asset.contractId : asset.assetId) ?? 0;
      const label =
        asset.symbol || asset.unitName || asset.name || `Asset ${id}`;
      return {
        networkId: currentNetwork,
        assetId: id,
        balance: BigInt(asset.amount),
        decimals: asset.decimals,
        symbol: label,
        name: asset.name || label,
        assetType: asset.assetType,
        contractId: isArc200 ? asset.contractId : undefined,
        imageUrl: asset.imageUrl,
      };
    });
    return [native, ...held];
  }, [storeBalance, currentNetwork, currentNetworkConfig]);

  // The options are known once the balance has loaded. Until then (the store
  // gives undefined while it loads, or after a failed load) nothing is
  // selected: Send says an asset is still loading, and reports a generic
  // selection error for the native token, never "Not available".
  const optionsBuildFinished = !!storeBalance;

  // With no balance in the store yet (Send opened from a link at launch, or
  // right after a switch), load it. A failed load is not retried here.
  const reloadActiveBalance = activeBalance.reload;
  const balanceMissing = activeBalance.isMissing;
  useEffect(() => {
    if (balanceMissing) void reloadActiveBalance();
  }, [balanceMissing, reloadActiveBalance]);

  // The store's balance can be up to 30 s old: opening Send (or changing the
  // account on it) refreshes it, so an asset that just arrived is offered.
  const loadAccountBalance = useWalletStore(
    (state) => state.loadAccountBalance
  );
  const activeAccountId = activeAccount?.id;
  useEffect(() => {
    if (activeAccountId) void loadAccountBalance(activeAccountId, true);
  }, [activeAccountId, loadAccountBalance]);

  // A manual pick, kept only for the request it was made on: a new request
  // starts from its own asset.
  const [manualPick, setManualPick] = useState<{
    routeKey: string;
    option: SendOption;
  } | null>(null);
  const userPick =
    manualPick?.routeKey === optionRouteKey ? manualPick.option : null;

  // Everything is on the active network, so the route asset (the native token
  // when the request names none) is selected exactly, or nothing is.
  const selectedAsset = chooseSendOption({
    options: assetOptions,
    routeNetworkId: currentNetwork,
    initialAssetId,
    defaultNetwork: currentNetwork,
    userPick,
  });

  // Single-network AccountBalance for the effective transaction network, stored
  // WITH the (address, networkId) identity it was loaded for. The native
  // spendable/Max math must subtract THIS network's minimum-balance reserve;
  // keying to the wrong network — or reusing a record after the account/network
  // selection changes — is the money bug TASK-239 exists to fix. The identity is
  // re-validated during render (see the `accountBalance` derivation below), so a
  // mismatched or not-yet-loaded record is never used, regardless of when any
  // async load commits.
  const [accountBalanceRecord, setAccountBalanceRecord] = useState<{
    address: string;
    networkId: NetworkId;
    balance: AccountBalance;
  } | null>(null);

  // The network this screen actually SENDS on: the active one. Options are
  // built for it only, so `selectedAsset` is always on it too. The same value
  // feeds fee estimation, the network-config memo and transaction
  // construction; do not re-derive per call site.
  const effectiveNetworkId: NetworkId = currentNetwork;
  // Groups are part of messaging, which is behind an experimental flag.
  const messagingEnabled = useIsMessagingEnabled();

  // Identity-validated view of the loaded balance: non-null ONLY when the stored
  // record was loaded for the CURRENT (address, effective network). Any
  // mismatch — a fetch still in flight after the selection changed, or nothing
  // loaded yet — yields null, and the native spendable path then treats it as
  // UNSAFE (0n) rather than as `minBalance = 0`. This check runs during render,
  // so no stale reserve can survive even a single render after the identity
  // changes (correctness does not depend on effect ordering).
  const accountBalance: AccountBalance | null =
    accountBalanceRecord &&
    accountBalanceRecord.address === activeAccount?.address &&
    accountBalanceRecord.networkId === effectiveNetworkId
      ? accountBalanceRecord.balance
      : null;

  // Load the single-network AccountBalance for the effective transaction network
  // so the native spendable/Max math can subtract this network's minimum-balance
  // reserve (the same single-network `minBalance` SwapScreen and the
  // transactions service backstop use — NOT the cross-network aggregate from
  // useMultiNetworkBalance). Keyed on the EFFECTIVE network, not
  // selectedNetworkId, because selecting an asset on the other network changes
  // where we send without touching selectedNetworkId. Mirrors the HomeScreen
  // async-load pattern: the target identity is held in a ref and re-checked
  // after the await, so a superseded fetch (account or network changed
  // mid-flight) never writes a stale record. The stored record carries its own
  // identity and is re-validated during render (above), so a stale record is
  // never usable even before this effect's replacement commits.
  const balanceIdentityRef = React.useRef<{
    address: string | undefined;
    networkId: NetworkId;
  }>({ address: activeAccount?.address, networkId: effectiveNetworkId });

  useEffect(() => {
    const address = activeAccount?.address;
    const networkId = effectiveNetworkId;
    balanceIdentityRef.current = { address, networkId };
    if (!address) return;

    (async () => {
      try {
        const balance =
          await NetworkService.getInstance(networkId).getAccountBalance(
            address
          );
        // Re-check identity after the await (do not trust the dep array): a newer
        // account/network selection may have superseded this run.
        if (
          balanceIdentityRef.current.address !== address ||
          balanceIdentityRef.current.networkId !== networkId
        ) {
          return;
        }
        setAccountBalanceRecord({ address, networkId, balance });
      } catch (error) {
        if (
          balanceIdentityRef.current.address !== address ||
          balanceIdentityRef.current.networkId !== networkId
        ) {
          return;
        }
        console.error(
          '[SendScreen] Failed to load account balance for spendable math:',
          redactError(error)
        );
      }
    })();
  }, [activeAccount?.address, effectiveNetworkId]);

  // Balance is already in assetOptions - no need to fetch separately

  // Handle Android back button for local modals
  useEffect(() => {
    const backHandler = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        // Close modals in order of priority (most recently likely opened first)
        if (showAssetSelector) {
          setShowAssetSelector(false);
          return true;
        }
        if (isAddAccountModalVisible) {
          setIsAddAccountModalVisible(false);
          return true;
        }
        if (isAccountRecipientModalVisible) {
          setIsAccountRecipientModalVisible(false);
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
    isAccountRecipientModalVisible,
    showAssetSelector,
  ]);

  // Determine how the active WATCH account would sign on the send network.
  // TASK-425: this asks the same route resolution the signer runs, so the
  // screen allows a send exactly when the signer would sign it: a WATCH
  // account rekeyed on chain to a key or Ledger we hold can send.
  useEffect(() => {
    let isCancelled = false;
    const loadSigningCapability = async () => {
      setSigningLoading(true);
      setSigningError(false);
      try {
        if (!activeAccount || activeAccount.type !== AccountType.WATCH) {
          if (!isCancelled) setWatchSigner(null);
          return;
        }

        // An NFT send is built and signed on the NFT's network, every
        // other send on effectiveNetworkId.
        const route = await SecureKeyManager.resolveSigningRoute(
          activeAccount.address,
          (contextNftToken?.networkId as NetworkId | undefined) ??
            effectiveNetworkId
        );
        if (!isCancelled) setWatchSigner(route.kind);
      } catch {
        if (!isCancelled) {
          setWatchSigner('unavailable');
          setSigningError(true);
        }
      } finally {
        if (!isCancelled) setSigningLoading(false);
      }
    };

    loadSigningCapability();
    return () => {
      isCancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on activeAccount?.address and ?.type (the content-stable slices that scope the signing-capability probe); the full activeAccount object is read at the current commit and omitted on purpose to avoid identity-churn re-runs, matching the file's hand-mirror pattern (TASK-246; no money-path logic changes).
  }, [
    activeAccount?.address,
    activeAccount?.type,
    effectiveNetworkId,
    contextNftToken?.networkId,
    signingAttempt,
  ]);

  // Get network config for selected network
  const selectedNetworkConfig = React.useMemo(() => {
    return getNetworkConfig(selectedNetworkId);
  }, [selectedNetworkId]);

  // Get network config for the asset being sent (may differ from selectedNetworkId for multi-network assets)
  const transactionNetworkConfig = React.useMemo(() => {
    return getNetworkConfig(effectiveNetworkId);
  }, [effectiveNetworkId]);

  const isNameServiceEnabled = getNameProvider(selectedNetworkId) !== null;

  // Helper functions for asset context
  const getCurrentAssetOption = () => {
    if (!selectedAsset) return null;
    return assetOptions.find(
      (opt) =>
        opt.networkId === selectedAsset.networkId &&
        opt.assetId === selectedAsset.assetId
    );
  };
  const selectedAssetImageUrl = useAssetImageUrl(
    effectiveNetworkId,
    getCurrentAssetOption() ?? undefined
  );

  const getCurrentAsset = () => {
    if (effectiveAssetId === 0 || !effectiveAssetId) {
      return null; // Native token doesn't have enhanced asset data
    }
    return accountBalance?.assets?.find(
      (a: AssetBalance) =>
        a.assetId === effectiveAssetId ||
        (a.assetType === 'arc200' && a.contractId === effectiveAssetId)
    );
  };

  // The balance omits held assets whose details have not loaded, and counts
  // them. Until it is complete, an asset missing from it may still be held:
  // its decimals and balance are unknown, not zero.
  const assetStillLoading =
    !!effectiveAssetId &&
    !getCurrentAssetOption() &&
    !getCurrentAsset() &&
    (!storeBalance || !!storeBalance.unresolvedAssets);

  const getAssetBalance = () => {
    // Use selectedAsset if available (for multi-network assets)
    const option = getCurrentAssetOption();
    if (option) {
      return formatAssetBalance(option.balance, option.decimals);
    }

    // Fallback to legacy logic
    if (effectiveAssetId === 0 || !effectiveAssetId) {
      return accountBalance
        ? formatNativeBalance(
            accountBalance.amount,
            selectedNetworkConfig.nativeToken
          )
        : '0.000000';
    }

    const asset = getCurrentAsset();
    if (asset) {
      return formatAssetBalance(asset.amount, asset.decimals);
    }
    return '0';
  };

  const getAssetSymbol = () => {
    // Use selectedAsset if available
    const option = getCurrentAssetOption();
    if (option) {
      return option.symbol;
    }

    // Fallback to legacy logic
    if (effectiveAssetId === 0 || !effectiveAssetId) {
      return selectedNetworkConfig.nativeToken;
    }

    const asset = getCurrentAsset();
    return (
      asset?.symbol ||
      asset?.unitName ||
      asset?.name ||
      contextAssetName ||
      `Asset ${effectiveAssetId}`
    );
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- the rule reports THIS definition (it attributes an unstable useCallback dep at :1370 to getAssetDecimals itself), so the directive must sit here, not on the hook call. getAssetDecimals is deliberately left un-memoized so the file can hand-mirror its inputs at each call site (see the amountError memo at :1018 and the useFocusEffect at :1370 that lists it) rather than wrapping it in useCallback. It feeds the money path (parseAmountToBaseUnits at :981/:1025, the amount placeholder, and the review payload at :1598); restructuring it is owned by the SendScreen PRs (TASK-239/245), so this pass documents the omission without a logic change (TASK-246).
  const getAssetDecimals = () => {
    // Use selectedAsset if available
    const option = getCurrentAssetOption();
    if (option) {
      return option.decimals;
    }

    // Fallback to legacy logic
    if (effectiveAssetId === 0 || !effectiveAssetId) {
      return 6; // Native tokens have 6 decimals
    }

    const asset = getCurrentAsset();
    return asset?.decimals || 0;
  };

  const convertAmountToBaseUnits = (amount: string): bigint => {
    // Exact string -> base-units conversion (no float precision loss).
    return parseAmountToBaseUnits(amount, getAssetDecimals());
  };

  // Exact spendable base-unit amount for the currently-selected asset.
  const getSpendableBase = (): bigint => {
    const option = getCurrentAssetOption();
    // Native token: spendable = balance - fee - minBalance (minBalance grows with
    // opt-ins). Asset: full balance (the fee is paid in the native token).
    const isNative = option
      ? option.assetId === 0
      : effectiveAssetId === 0 || !effectiveAssetId;
    try {
      if (isNative) {
        // Native spendable = balance - fee - minBalance. BOTH balance and reserve
        // come from the SAME identity-validated record: `accountBalance` is null
        // unless its stored (address, network) matches the current effective
        // identity. When it is null (unloaded, or superseded by an in-flight
        // fetch after the selection changed) native spendable is UNSAFE — return
        // 0n (Max disappears; the validator rejects positive amounts) rather than
        // silently treating the reserve as 0. Do NOT fall back to the older
        // assetOptions snapshot (`option?.balance`) for the balance term here.
        if (!accountBalance) return 0n;
        const bal = BigInt(accountBalance.amount ?? 0);
        const minBal = BigInt(accountBalance.minBalance ?? 0);
        const fee = BigInt(Math.trunc(estimatedFee || 0));
        const spendable = bal - fee - minBal;
        return spendable > 0n ? spendable : 0n;
      }
      const bal = option?.balance ?? getCurrentAsset()?.amount ?? 0;
      return BigInt(bal);
    } catch {
      return 0n;
    }
  };

  // Inline (as-you-type) amount validation — mirrors the recipient inline-error
  // pattern. Exact BigInt comparison against the spendable base-unit amount.
  const amountError = React.useMemo<string | null>(() => {
    if (!amount || assetStillLoading) return null;
    const option = getCurrentAssetOption();
    const isNative = option
      ? option.assetId === 0
      : effectiveAssetId === 0 || !effectiveAssetId;
    try {
      const parsed = parseAmountToBaseUnits(amount, getAssetDecimals());
      if (parsed <= 0n) return 'Enter an amount greater than 0';
      if (parsed > getSpendableBase()) {
        return isNative
          ? 'Amount exceeds spendable balance (after fees & minimum balance)'
          : 'Amount exceeds your balance';
      }
      return null;
    } catch {
      return 'Enter a valid amount';
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps hand-mirror the inputs of the helpers this memo calls (getCurrentAssetOption / getAssetDecimals / getSpendableBase): amount, accountBalance, estimatedFee, effectiveAssetId, selectedAsset, assetOptions; the memo reads assetStillLoading itself. `accountBalance` here is the identity-validated DERIVED value (it already folds in accountBalanceRecord, activeAccount.address and effectiveNetworkId), so listing it also covers the effective-network keying. Those helpers are read at the current commit; mirror any new read they gain here.
  }, [
    amount,
    accountBalance,
    estimatedFee,
    effectiveAssetId,
    selectedAsset,
    assetOptions,
    assetStillLoading,
  ]);

  // Removed problematic useEffect that was causing infinite balance reloading

  // TASK-245 item 3 — DECISION: the fee is NOT re-estimated on a bare
  // selectedAsset / selectedNetworkId change; it is keyed on `amount` only.
  // Rationale (recorded, not a silent omission): every user path that changes
  // the asset or the effective network — NetworkAssetSelector.onSelect and
  // handleAssetSelect — CLEARS `amount` to '' and resets `estimatedFee` to 0.
  // So a network/asset switch never leaves a stale fee sitting next to a live
  // amount: the fee shows 0 until the user re-enters an amount, and THAT entry
  // re-runs this effect, at which point `updateFeeEstimate` reads the current
  // `effectiveNetworkId` / `effectiveAssetId` (fresh closure values) and
  // estimates against the new network/asset. Re-estimating on the selection
  // change alone would be a no-op (no amount to price). `updateFeeEstimate` is a
  // fresh closure each render and is declared below by design; adding it to the
  // deps would re-run this effect every render.
  // A new payment request also re-estimates: the prefill resets the fee to 0,
  // and a request carrying the same amount as the previous one leaves `amount`
  // unchanged, so keying on `amount` alone would leave the fee at 0. The
  // prefill bumps `feeRequestNonce` rather than this effect keying on the
  // request itself, so the estimate runs one render later and prices the new
  // request's amount and note, not the previous one's.
  // While the asset is still loading its decimals and type are unknown, so the
  // estimate waits. An asset that joins the options later, from a load or a
  // refresh, is priced when it does.
  // Every run discards an estimate still in flight. A new request can change
  // the options in the render before its reset lands, and the estimate that
  // starts then, for the previous amount, must not outlive the reset. An NFT
  // send has its own estimate below.
  const hasAssetOption = !!getCurrentAssetOption();
  useEffect(() => {
    if (contextNftToken) return;
    feeEstimateSeq.current += 1;
    if (amount && parseFloat(amount) > 0 && !assetStillLoading) {
      // eslint-disable-next-line react-hooks/immutability -- updateFeeEstimate is declared later (see note above); the effect runs post-commit when the binding exists.
      updateFeeEstimate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: keyed on `amount`, the request and the asset joining the options (see the notes above); updateFeeEstimate omitted on purpose.
  }, [amount, feeRequestNonce, assetStillLoading, hasAssetOption]);

  // Fee estimation for NFT transfers. Same item-3 decision: keyed on the token +
  // recipient (an NFT transfer has no user-entered amount), not on the asset/
  // network selection, and updateFeeEstimate reads the token's own network.
  useEffect(() => {
    if (contextNftToken && recipientAddress) {
      updateFeeEstimate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: updateFeeEstimate omitted on purpose (see the item-3 note above).
  }, [contextNftToken, recipientAddress]);

  // Name resolution effect with debouncing.
  //
  // `isNameServiceEnabled` is read here but intentionally OMITTED
  // from the dependency array. It is derived from the send's network, which is
  // the active network and fixed for the life of this form (a network switch
  // remounts it), so listing it would never re-run the resolution. The
  // resolution (`resolveAddressOrName`), the name/address classification
  // (`isLikelyEnvoiName`) and the type-ahead search below all use that same
  // network. The resolved CONCRETE address is shown on this screen and again
  // on the TransactionConfirmation screen before signing.
  useEffect(() => {
    // A resolution still in flight when the input or a new payment request
    // changes is superseded: its result must not become the send target.
    let cancelled = false;
    const resolveRecipient = async () => {
      if (!recipientInput.trim()) {
        setRecipientAddress('');
        setResolvedName(null);
        setNameResolutionError(null);
        setSearchResults([]);
        setIsSearchingNames(false);
        setIsResolvingName(false);
        return;
      }

      const input = recipientInput.trim();

      // Skip resolution if we already have a valid address that matches the input
      if (recipientAddress && algosdk.isValidAddress(recipientAddress)) {
        // If the input matches the resolved address or resolved name, don't re-resolve
        if (
          input === recipientAddress ||
          (resolvedName && input === resolvedName)
        ) {
          setIsResolvingName(false);
          return;
        }
      }

      // A name lookup would send the typed text to the name service: wait
      // for the friends list, and never send text from a private nickname.
      if (isNameServiceEnabled && !canonicalAddress(input)) {
        if (!friendsKnown) {
          setRecipientAddress('');
          setResolvedName(null);
          setNameResolutionError(null);
          setIsResolvingName(true);
          return;
        }
        if (matchesNickname(friends, input)) {
          setRecipientAddress('');
          setResolvedName(null);
          setNameResolutionError(NICKNAME_NOT_LOOKED_UP);
          setIsResolvingName(false);
          return;
        }
      }

      try {
        setIsResolvingName(true);
        setNameResolutionError(null);

        const resolvedAddress = await resolveAddressOrName(
          input,
          selectedNetworkId
        );
        if (cancelled) return;

        if (resolvedAddress) {
          setRecipientAddress(resolvedAddress);

          // If it was a name that we resolved, save the name for display
          if (
            isNameServiceEnabled &&
            isLikelyEnvoiName(input, selectedNetworkId)
          ) {
            setResolvedName(safeNetworkName(input) ?? null);
          } else {
            setResolvedName(null);
          }
        } else {
          setRecipientAddress('');
          setResolvedName(null);
          if (
            isNameServiceEnabled &&
            isLikelyEnvoiName(input, selectedNetworkId)
          ) {
            setNameResolutionError(
              getNameProvider(selectedNetworkId)?.unresolvedMessage ??
                'Name not found'
            );
          } else {
            setNameResolutionError('Invalid address');
          }
        }
      } catch (error) {
        if (cancelled) return;
        console.error('Failed to resolve recipient:', error);
        setRecipientAddress('');
        setResolvedName(null);
        setNameResolutionError('Failed to resolve');
      } finally {
        // A superseded run leaves the flag to the run that replaced it, which
        // clears it on every exit path.
        if (!cancelled) {
          setIsResolvingName(false);
        }
      }
    };

    // Debounce the resolution
    const timeoutId = setTimeout(resolveRecipient, 500);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `isNameServiceEnabled` and `selectedNetworkId` intentionally omitted; the network is fixed for the life of this form.
  }, [recipientInput, recipientAddress, resolvedName, friends, friendsKnown]);

  useEffect(() => {
    const trimmed = recipientInput.trim();

    if (!trimmed || !isNameServiceEnabled) {
      setSearchResults([]);
      setIsSearchingNames(false);
      return;
    }

    const normalized = trimmed.toLowerCase();

    if (resolvedName && resolvedName.toLowerCase() === normalized) {
      setSearchResults([]);
      setIsSearchingNames(false);
      return;
    }

    if (algosdk.isValidAddress(normalized)) {
      setSearchResults([]);
      setIsSearchingNames(false);
      return;
    }

    const looksLikeName =
      /^[a-z0-9-_.]+$/.test(normalized) && normalized.length >= 2;
    // A private nickname typed here must not reach the name service.
    if (
      !looksLikeName ||
      !friendsKnown ||
      matchesNickname(friends, normalized)
    ) {
      setSearchResults([]);
      setIsSearchingNames(false);
      return;
    }

    let cancelled = false;

    const runSearch = async () => {
      try {
        setIsSearchingNames(true);
        // The send's network, the same one the resolution below uses.
        const nameProvider = getNameProvider(selectedNetworkId);
        const results = (await nameProvider?.searchNames(normalized)) ?? [];
        if (cancelled) {
          return;
        }

        const uniqueResults = results
          .filter((result) => safeNetworkName(result.name))
          .filter(
            (result, index, arr) =>
              arr.findIndex((item) => item.address === result.address) === index
          )
          .slice(0, 5);

        setSearchResults(uniqueResults);
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to search names:', error);
          setSearchResults([]);
        }
      } finally {
        if (!cancelled) {
          setIsSearchingNames(false);
        }
      }
    };

    const timeoutId = setTimeout(runSearch, 350);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `isNameServiceEnabled` is derived from `selectedNetworkId`, which is in the deps, so a change of the send's network re-runs the search; the search only suggests names, and the sent address is the one the user picks and confirms.
  }, [recipientInput, resolvedName, selectedNetworkId, friends, friendsKnown]);

  const handleSearchResultSelect = (result: NameSearchResult) => {
    const address = canonicalAddress(result.address);
    setRecipientInput(result.name);
    setResolvedName(safeNetworkName(result.name) ?? null);
    setRecipientAddress(address ?? result.address);
    setNameResolutionError(null);
    setSearchResults([]);
    setIsSearchingNames(false);
  };

  const handleQRScan = () => {
    (navigation as any).navigate('QRScanner', {
      returnTo: {
        routeKey: route.key,
        navigatorKey: navigation.getState()!.key,
      },
    });
  };

  const handleAccountRecipientSelect = (
    address: string,
    accountLabel?: string
  ) => {
    const recipient = canonicalAddress(address) ?? address;
    setRecipientInput(recipient);
    setRecipientAddress(recipient);
    setResolvedName(safeNetworkName(accountLabel || null) ?? null);
    setNameResolutionError(null);
    setSearchResults([]);
    setIsSearchingNames(false);
  };

  const handleAccountRecipientModalOpen = () => {
    setIsAccountRecipientModalVisible(true);
  };

  // Handle QR scan results when returning from QR scanner
  useFocusEffect(
    React.useCallback(() => {
      const handleQRResult = (params: any) => {
        if (params?.qrResult) {
          const qrData = params.qrResult;

          // Handle different QR code formats
          if (isAlgorandPaymentUri(qrData)) {
            // Parse Algorand payment URI
            const parsed = parseAlgorandUri(qrData);
            if (parsed && parsed.isValid && parsed.address) {
              setRecipientInput(parsed.address);
              setRecipientAddress(parsed.address);
              setNameResolutionError(null);

              // If URI contains amount and matches our current asset context
              if (parsed.params.amount && parsed.params.asset) {
                const uriAssetId = parseInt(parsed.params.asset);
                if (uriAssetId === effectiveAssetId) {
                  // Convert from smallest units to display format
                  const decimals = getAssetDecimals();
                  const rawAmount = BigInt(parsed.params.amount);
                  const divisor = BigInt(10) ** BigInt(decimals);
                  const wholePart = rawAmount / divisor;
                  const fractionalPart = rawAmount % divisor;

                  let displayAmount = wholePart.toString();
                  if (fractionalPart > 0) {
                    const fractionalStr = fractionalPart
                      .toString()
                      .padStart(decimals, '0')
                      .replace(/0+$/, '');
                    if (fractionalStr) {
                      displayAmount += '.' + fractionalStr;
                    }
                  }
                  setAmount(displayAmount);
                }
              } else if (
                parsed.params.amount &&
                !parsed.params.asset &&
                (effectiveAssetId === 0 || !effectiveAssetId)
              ) {
                // Native token amount
                const rawAmount = BigInt(parsed.params.amount);
                const divisor = BigInt(10) ** BigInt(6); // Native tokens have 6 decimals
                const wholePart = rawAmount / divisor;
                const fractionalPart = rawAmount % divisor;

                let displayAmount = wholePart.toString();
                if (fractionalPart > 0) {
                  const fractionalStr = fractionalPart
                    .toString()
                    .padStart(6, '0')
                    .replace(/0+$/, '');
                  if (fractionalStr) {
                    displayAmount += '.' + fractionalStr;
                  }
                }
                setAmount(displayAmount);
              }

              // Set note if provided
              if (parsed.params.note || parsed.params.xnote) {
                setNote(parsed.params.xnote || parsed.params.note || '');
              }

              // Set resolved name if label provided
              if (parsed.params.label) {
                setResolvedName(safeNetworkName(parsed.params.label) ?? null);
              }
            }
          } else {
            // Plain address or a scheme without payment parameters.
            const match = qrData.match(
              /^(algorand|voi|perawallet):\/\/([A-Z2-7]{58})$/
            );
            const address = canonicalAddress(match?.[2] ?? qrData);
            if (address) {
              setRecipientInput(address);
              setRecipientAddress(address);
              setNameResolutionError(null);
              setResolvedName(null);
            }
          }

          // Clear the qr result from navigation params
          navigation.setParams({ qrResult: undefined } as never);
        }
      };

      // Check if we have QR result in route params
      const params = route.params as any;
      if (params?.qrResult) {
        handleQRResult(params);
      }
    }, [route.params, navigation, effectiveAssetId, getAssetDecimals])
  );

  const updateFeeEstimate = async () => {
    // Only the newest estimate may write the fee (see feeEstimateSeq).
    feeEstimateSeq.current += 1;
    const seq = feeEstimateSeq.current;
    try {
      if (!activeAccount) return;

      // Handle NFT transfer fee estimation
      if (contextNftToken) {
        // For NFTs, ALWAYS use the NFT's network, not the global selected network
        if (!contextNftToken.networkId) {
          console.error('NFT missing networkId:', {
            contractId: contextNftToken.contractId,
            tokenId: contextNftToken.tokenId,
          });
          throw new Error('NFT is missing network information');
        }
        const cost = await TransactionService.estimateTransactionCost({
          from: activeAccount.address,
          to: recipientAddress || 'PLACEHOLDER',
          amount: contextNftToken.asa ? 1 : 0,
          note: note || undefined,
          ...nftAsset(contextNftToken),
          networkId: contextNftToken.networkId as NetworkId,
        });
        if (seq === feeEstimateSeq.current) {
          setEstimatedFee(cost.fee);
        }
        return;
      }

      if (!amount) return;

      const amountInBaseUnits = convertAmountToBaseUnits(amount);
      const assetOption = getCurrentAssetOption();
      const assetType =
        effectiveAssetId === 0 || !effectiveAssetId
          ? 'voi'
          : assetOption?.assetType === 'arc200'
            ? 'arc200'
            : 'asa';
      const contractId = assetOption?.contractId;

      const cost = await TransactionService.estimateTransactionCost({
        from: activeAccount.address,
        to: recipientAddress || 'PLACEHOLDER',
        amount: amountInBaseUnits,
        note: note || undefined,
        assetId:
          assetType === 'asa' ? (effectiveAssetId ?? undefined) : undefined,
        assetType,
        contractId,
        networkId: effectiveNetworkId,
      });

      if (seq === feeEstimateSeq.current) {
        setEstimatedFee(cost.fee);
      }
    } catch (error) {
      console.error('Failed to estimate fee:', redactError(error));
    }
  };

  const handleSend = async () => {
    if (!activeAccount) {
      Alert.alert('Error', 'Wallet not loaded');
      return;
    }

    if (
      activeAccount.type === AccountType.WATCH &&
      (signingLoading || signingError)
    )
      return;

    // Block a watch account only when no key or Ledger we hold can sign for it
    if (activeAccount.type === AccountType.WATCH && !watchCanSign) {
      Alert.alert(
        'Cannot Send from Watch Account',
        'Watch accounts are read-only and cannot send transactions. Switch to a standard account to send funds.',
        [{ text: 'OK' }]
      );
      return;
    }

    if (!recipientInput.trim()) {
      Alert.alert('Error', 'Please enter recipient address or name');
      return;
    }

    if (!recipientAddress.trim()) {
      Alert.alert(
        'Error',
        nameResolutionError || 'Invalid recipient address or name'
      );
      return;
    }

    if (isResolvingName) {
      Alert.alert('Please wait', 'Resolving recipient name...');
      return;
    }

    // Set loading state
    setIsSending(true);

    try {
      const requestNetworkId = routeParams?.requestNetworkId;
      const sendNetworkId = contextNftToken?.networkId ?? effectiveNetworkId;
      // requestAssetId lets the confirmation tell the request's asset from
      // one the person picked instead.
      const requestParams =
        requestNetworkId && requestNetworkId !== sendNetworkId
          ? {
              requestNetworkId,
              ...(initialAssetId ? { requestAssetId: initialAssetId } : {}),
            }
          : {};

      // Handle NFT transfer
      if (contextNftToken) {
        // For NFTs, ALWAYS use the NFT's network, not the global selected network
        if (!contextNftToken.networkId) {
          Alert.alert('Error', 'NFT is missing network information');
          return;
        }

        if (contextNftToken.asa?.frozen) {
          Alert.alert(
            'Transaction Error',
            "This NFT is frozen by its issuer and can't be sent."
          );
          return;
        }
        const { errors: validationErrors, fee } = await validateAndPrice(
          {
            from: activeAccount.address,
            to: recipientAddress.trim(),
            amount: contextNftToken.asa ? 1 : 0,
            note: note || undefined,
            ...nftAsset(contextNftToken),
            networkId: contextNftToken.networkId as NetworkId,
          },
          activeAccount as unknown as WalletAccount
        );

        if (validationErrors.length > 0) {
          Alert.alert('Transaction Error', validationErrors.join('\n'));
          return;
        }

        // Navigate to transaction confirmation screen for NFT
        (navigation as any).navigate('TransactionConfirmation', {
          recipient: recipientAddress.trim(),
          recipientName: resolvedName || undefined,
          amount: '1', // Display as 1 NFT
          assetSymbol:
            safeDappText(contextNftToken.metadata.name) ||
            `Token #${contextNftToken.tokenId}`,
          ...nftAsset(contextNftToken),
          assetDecimals: 0, // NFTs have 0 decimals
          note: note || undefined,
          estimatedFee: fee,
          fromAccount: activeAccount as unknown as WalletAccount,
          nftToken: contextNftToken,
          networkId: contextNftToken.networkId as NetworkId,
          ...requestParams,
          assetImageUrl: contextNftToken.imageUrl, // Pass NFT image
        });
        return;
      }

      // Skip amount validation for NFT transfers
      // Use !(x > 0) rather than (x <= 0) so a NaN amount (e.g. a bare '.')
      // is rejected instead of slipping through as a zero-value transfer.
      if (!contextNftToken && (!amount || !(parseFloat(amount) > 0))) {
        Alert.alert('Error', 'Please enter a valid amount');
        return;
      }

      // Skip regular token processing for NFT transfers (already handled above)
      if (contextNftToken) {
        return;
      }

      if (!selectedAsset) {
        const listIncomplete = !storeBalance || !!storeBalance.unresolvedAssets;
        if (effectiveAssetId && listIncomplete) {
          // Load again, so another try can find it. The store runs one load at
          // a time: this one shares a load in progress or follows it.
          void loadAccountBalance(activeAccount.id, true);
          // A list still missing some assets doesn't say which, so ask the node
          // whether this one is held. No answer means it may be. With no list
          // yet it may be an ARC-200 token too, which the node can't rule out.
          const mayBeHeld =
            !storeBalance ||
            (await NetworkService.getInstance(effectiveNetworkId)
              .getAccountFunds(activeAccount.address, effectiveAssetId)
              .then(
                (funds) => funds.assetAmount !== null,
                () => true
              ));
          if (mayBeHeld) {
            Alert.alert(
              'Still loading',
              "Some of this account's assets are still loading. Try again in a moment."
            );
            return;
          }
        }
        // A request used on the active network is looked up there.
        const routeNetwork = (routeParams?.networkId ??
          (routeParams?.requestNetworkId ? currentNetwork : undefined)) as
          NetworkId | undefined;
        if (optionsBuildFinished && routeNetwork) {
          Alert.alert(
            'Not available',
            `You don't hold this asset on ${getNetworkConfig(routeNetwork).name}.`
          );
        } else {
          Alert.alert('Error', 'Asset not selected');
        }
        return;
      }

      // Get the actual asset option for this network
      const assetOption = getCurrentAssetOption();
      if (!assetOption) {
        Alert.alert('Error', 'Asset information not available');
        return;
      }

      const amountInBaseUnits = convertAmountToBaseUnits(amount);

      // Determine asset type from assetOption (which now includes assetType)
      const isNativeToken = assetOption.assetId === 0;
      const assetType = isNativeToken
        ? 'voi'
        : assetOption.assetType === 'arc200'
          ? 'arc200'
          : 'asa';
      const contractId = assetOption.contractId;

      const { errors: validationErrors, fee } = await validateAndPrice(
        {
          from: activeAccount.address,
          to: recipientAddress.trim(),
          amount: amountInBaseUnits,
          note: note || undefined,
          assetId: assetType === 'asa' ? assetOption.assetId : undefined,
          assetType,
          contractId,
          networkId: effectiveNetworkId,
        },
        activeAccount as unknown as WalletAccount
      );

      if (validationErrors.length > 0) {
        Alert.alert('Transaction Error', validationErrors.join('\n'));
        return;
      }

      // Navigate to transaction confirmation screen
      (navigation as any).navigate('TransactionConfirmation', {
        recipient: recipientAddress.trim(),
        recipientName: resolvedName || undefined,
        amount: amount,
        assetSymbol: getAssetSymbol(),
        assetId: assetOption.assetId === 0 ? undefined : assetOption.assetId,
        assetType: assetType,
        contractId: contractId,
        assetDecimals: getAssetDecimals(),
        note: note || undefined,
        estimatedFee: fee,
        fromAccount: activeAccount as unknown as WalletAccount,
        networkId: effectiveNetworkId,
        ...requestParams,
        assetImageUrl: selectedAssetImageUrl,
      });
    } catch (error) {
      console.error('Error preparing transaction:', redactError(error));
      // TASK-41: never surface the raw SDK/algod message here — it produces
      // strings like "TransactionPool.Remember: ... overspend ..." at the most
      // stressful moment in the app.
      const { title, message } = toErrorAlert(error, {
        fallbackMessage: "We couldn't prepare this transaction.",
      });
      Alert.alert(title, message);
    } finally {
      setIsSending(false);
    }
  };

  const formatBalance = (amount: number | bigint) => {
    return formatNativeBalance(amount, selectedNetworkConfig.nativeToken);
  };

  const handleAccountSelectorPress = () => {
    console.log('ACCOUNT SELECTOR PRESSED - OPENING MODAL');
    setIsAccountModalVisible(true);
  };

  const handleAccountModalClose = () => {
    setIsAccountModalVisible(false);
  };

  const handleAddAccount = () => {
    setIsAccountModalVisible(false);
    setIsAddAccountModalVisible(true);
  };

  const handleAssetSelect = (assetId: number) => {
    setSelectedAssetId(assetId);
    setShowAssetSelector(false);
    // Clear amount when asset changes to avoid confusion
    setAmount('');
    clearFeeEstimate();
  };

  const getAvailableAssets = () => {
    if (!accountBalance?.assets)
      return [
        {
          id: 0,
          name: selectedNetworkConfig.nativeToken,
          symbol: selectedNetworkConfig.nativeToken,
          balance: getAssetBalance(),
        },
      ];

    const nativeAsset = {
      id: 0,
      name: selectedNetworkConfig.nativeToken,
      symbol: selectedNetworkConfig.nativeToken,
      balance: formatNativeBalance(
        accountBalance.amount,
        selectedNetworkConfig.nativeToken
      ),
    };
    const otherAssets = accountBalance.assets.map((asset: AssetBalance) => ({
      id: asset.assetType === 'arc200' ? asset.contractId : asset.assetId,
      name: asset.name || asset.symbol || `Asset ${asset.assetId}`,
      symbol: asset.symbol || asset.unitName || 'TOKEN',
      balance: formatAssetBalance(asset.amount, asset.decimals),
      decimals: asset.decimals,
      assetType: asset.assetType,
    }));

    return [nativeAsset, ...otherAssets];
  };

  const { theme } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [amountRowWidth, setAmountRowWidth] = useState<number>();
  const [unitWidth, setUnitWidth] = useState<number>();
  const amountPlaceholder = `0.${'0'.repeat(getAssetDecimals())}`;
  const displaySize = theme.typography.display.fontSize;
  const amountFit = fitAmount(
    amount || amountPlaceholder,
    displaySize,
    amountRowWidth === undefined || unitWidth === undefined
      ? undefined
      : amountRowWidth - theme.spacing.sm - unitWidth,
    fontScale
  );
  const nftDescription = stripDappText(contextNftToken?.metadata.description);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={
            contextNftToken
              ? 'Send NFT'
              : hasNoContext
                ? 'Send'
                : `Send ${(!userPick && contextAssetName) || getAssetSymbol()}`
          }
          onAccountSelectorPress={handleAccountSelectorPress}
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
          rightAction={<NetworkBadge compact />}
        />

        <KeyboardAwareScrollView
          inTabScreen={tabBar.inTabs}
          onScroll={(event) => {
            scrollY.set(event.nativeEvent.contentOffset.y);
          }}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          footer={
            <GlassButton
              variant={
                activeAccount?.type === AccountType.WATCH && !watchCanSign
                  ? 'secondary'
                  : 'primary'
              }
              label={isSending ? 'Sending...' : 'Send Transaction'}
              icon={isSending ? undefined : 'paper-plane'}
              loading={isSending}
              disabled={
                !recipientAddress ||
                (!contextNftToken && !amount) ||
                !!amountError ||
                isSending ||
                (activeAccount?.type === AccountType.WATCH &&
                  (signingLoading || signingError || !watchCanSign))
              }
              onPress={handleSend}
              fullWidth
              glow
              size="lg"
            />
          }
          footerStyle={styles.footer}
          footerTestID="send-footer"
        >
          <View style={styles.content}>
            <RequestNetworkNotice
              requestNetworkId={routeParams?.requestNetworkId}
              networkId={currentNetwork}
              assetId={initialAssetId}
            />
            {/* NFT Token Details (shown at top when NFT is present) */}
            {contextNftToken && (
              <View style={styles.nftTokenContainer}>
                <Text style={styles.inputLabel}>NFT Token</Text>
                <View style={styles.nftTokenDetails}>
                  {contextNftToken.imageUrl && (
                    <Image
                      source={{ uri: contextNftToken.imageUrl }}
                      style={styles.nftTokenImage}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      recyclingKey={contextNftToken.imageUrl}
                    />
                  )}
                  <View style={styles.nftTokenInfo}>
                    <Text style={styles.nftTokenName}>
                      {safeDappText(contextNftToken.metadata.name) ||
                        `Token #${contextNftToken.tokenId}`}
                    </Text>
                    {contextNftToken.asa ? (
                      <Text style={styles.nftTokenId}>
                        Asset ID: {contextNftToken.asa.assetId}
                      </Text>
                    ) : (
                      <>
                        <Text style={styles.nftTokenId}>
                          Token ID: {contextNftToken.tokenId}
                        </Text>
                        <Text style={styles.nftTokenContract}>
                          Contract: {contextNftToken.contractId}
                        </Text>
                      </>
                    )}
                    {nftDescription ? (
                      <Text style={styles.nftTokenDescription}>
                        {nftDescription}
                      </Text>
                    ) : null}
                  </View>
                </View>
              </View>
            )}

            <GlassSurface level={2} style={styles.inputContainer}>
              <Text style={styles.inputLabelInContainer}>
                Recipient Address or Name
              </Text>
              <View style={styles.inputWithButton}>
                <TextInput
                  style={[
                    styles.textInputWithButtonInContainer,
                    nameResolutionError && styles.textInputError,
                    recipientAddress &&
                      !nameResolutionError &&
                      styles.textInputSuccess,
                  ]}
                  placeholder="Enter address"
                  placeholderTextColor={themeColors.placeholder}
                  value={recipientInput}
                  onChangeText={setRecipientInput}
                  onFocus={() => setRecipientInputFocused(true)}
                  onBlur={() => setRecipientInputFocused(false)}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!isSending}
                />
                <View style={styles.inputButtonsContainer}>
                  <TouchableOpacity
                    style={styles.inputButton}
                    onPress={handleAccountRecipientModalOpen}
                    disabled={isSending}
                    accessibilityRole="button"
                    accessibilityLabel="Choose recipient from accounts and contacts"
                    accessibilityState={{ disabled: isSending }}
                  >
                    <Ionicons
                      name="people"
                      size={22}
                      color={themeColors.primary}
                    />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.inputButton}
                    onPress={handleQRScan}
                    disabled={isSending}
                    accessibilityRole="button"
                    accessibilityLabel="Scan recipient QR code"
                    accessibilityState={{ disabled: isSending }}
                  >
                    <Ionicons
                      name="qr-code"
                      size={22}
                      color={themeColors.primary}
                    />
                  </TouchableOpacity>
                </View>
              </View>
              {isResolvingName && (
                <View style={styles.resolutionStatus}>
                  <ActivityIndicator size="small" color={themeColors.primary} />
                  <Text style={styles.resolutionText}>Resolving name...</Text>
                </View>
              )}
              {isNameServiceEnabled && isSearchingNames && (
                <View style={styles.searchStatus}>
                  <ActivityIndicator size="small" color={themeColors.primary} />
                  <Text style={styles.searchStatusText}>
                    {selectedNetworkConfig.capabilities.envoi
                      ? 'Searching Envoi...'
                      : 'Searching names...'}
                  </Text>
                </View>
              )}
              {nameResolutionError && !recipientInputFocused && (
                <Text style={styles.errorText}>{nameResolutionError}</Text>
              )}
              {recipientLabel.kind === 'nickname' && (
                <GlassSurface level={2} style={styles.nicknameCard}>
                  <Text style={styles.addressText}>Your nickname</Text>
                  <AddressName
                    variant="row"
                    address={recipientAddress}
                    label={recipientLabel}
                    showAddress={false}
                  />
                  <Text selectable style={styles.addressText}>
                    {recipientAddress}
                  </Text>
                </GlassSurface>
              )}
              {isNameServiceEnabled && resolvedName && recipientAddress && (
                <Text style={styles.successText}>
                  Resolved: {resolvedName} → {recipientAddress.slice(0, 6)}...
                  {recipientAddress.slice(-4)}
                </Text>
              )}
              {recipientLabel.kind !== 'nickname' &&
                !resolvedName &&
                recipientAddress &&
                (!isNameServiceEnabled ||
                  !isLikelyEnvoiName(recipientInput, selectedNetworkId)) && (
                  <Text style={styles.addressText}>
                    {recipientAddress.slice(0, 6)}...
                    {recipientAddress.slice(-4)}
                  </Text>
                )}
              {(friendMatches.length > 0 || remoteMatches.length > 0) && (
                <View style={styles.searchResults}>
                  {friendMatches.map((friend, index) => {
                    const label = friendLabel(friend, friend.address);
                    return (
                      <TouchableOpacity
                        key={`friend-${friend.address}`}
                        style={[
                          styles.searchResultItem,
                          index === friendMatches.length - 1 &&
                            remoteMatches.length === 0 &&
                            styles.searchResultItemLast,
                        ]}
                        onPress={() =>
                          handleAccountRecipientSelect(
                            friend.address,
                            verifiedEnvoiName(friend)
                          )
                        }
                        activeOpacity={0.8}
                        accessible
                        accessibilityRole="button"
                        accessibilityLabel={`${addressAccessibilityLabel(label)}, Friend`}
                        accessibilityHint="Selects this address as the recipient"
                      >
                        {friend.avatar ? (
                          <Image
                            source={{ uri: friend.avatar }}
                            style={styles.searchResultAvatar}
                            contentFit="cover"
                            cachePolicy="memory-disk"
                            recyclingKey={friend.avatar}
                          />
                        ) : (
                          <AccountAvatar
                            address={friend.address}
                            style={styles.searchResultAvatar}
                            size={36}
                            useEnvoiAvatar={false}
                            fallbackToGenerated
                            showActiveIndicator={false}
                            showRekeyIndicator={false}
                          />
                        )}
                        <View style={styles.searchResultContent}>
                          <AddressName
                            address={friend.address}
                            variant="row"
                            label={label}
                            embedded
                          />
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                  {remoteMatches.map((result, index) => (
                    <TouchableOpacity
                      key={`${result.name}-${result.address}`}
                      style={[
                        styles.searchResultItem,
                        index === remoteMatches.length - 1 &&
                          styles.searchResultItemLast,
                      ]}
                      onPress={() => handleSearchResultSelect(result)}
                      activeOpacity={0.8}
                      accessible
                      accessibilityRole="button"
                      accessibilityLabel={`${result.name}, ${result.address}`}
                      accessibilityHint="Selects this address as the recipient"
                    >
                      {result.avatar ? (
                        <Image
                          source={{ uri: result.avatar }}
                          style={styles.searchResultAvatar}
                          contentFit="cover"
                          cachePolicy="memory-disk"
                          recyclingKey={result.avatar}
                        />
                      ) : (
                        <View style={styles.searchResultFallbackAvatar}>
                          <Text style={styles.searchResultFallbackText}>
                            {result.name.charAt(0).toUpperCase()}
                          </Text>
                        </View>
                      )}
                      <View style={styles.searchResultContent}>
                        <Text style={styles.searchResultName}>
                          {result.name}
                        </Text>
                        <Text style={styles.searchResultAddress}>
                          {formatAddress(result.address)}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </GlassSurface>

            {/* Amount Input (hidden when NFT is present) */}
            {!contextNftToken && (
              <GlassSurface level={2} style={styles.amountCard}>
                {!contextNftToken && assetOptions.length > 0 && (
                  <View style={styles.assetSelectorRow}>
                    <NetworkAssetSelector
                      tokenName={
                        hasNoContext
                          ? 'Network Tokens'
                          : contextAssetName || 'Asset'
                      }
                      options={assetOptions}
                      selectedAssetId={selectedAsset?.assetId}
                      selectedNetworkId={selectedAsset?.networkId}
                      onSelect={(networkId, assetId) => {
                        setManualPick({
                          routeKey: optionRouteKey,
                          option: { networkId, assetId },
                        });
                        setAmount(''); // Clear amount when switching assets
                        clearFeeEstimate();
                      }}
                      disabled={isSending}
                    />
                  </View>
                )}
                <Text style={styles.inputLabelInContainer}>
                  Amount ({getAssetSymbol()})
                </Text>
                <View
                  style={styles.amountRow}
                  onLayout={(e) =>
                    setAmountRowWidth(e.nativeEvent.layout.width)
                  }
                >
                  <TextInput
                    style={[
                      styles.amountInput,
                      {
                        ...amountFit,
                        letterSpacing:
                          (-1.5 * amountFit.fontSize) / displaySize,
                      },
                      amountError && styles.textInputError,
                    ]}
                    placeholder={amountPlaceholder}
                    placeholderTextColor={themeColors.placeholder}
                    value={amount}
                    onChangeText={(t) =>
                      setAmount((prev) => sanitizeAmountInput(t) ?? prev)
                    }
                    keyboardType="decimal-pad"
                    editable={!isSending}
                  />
                  <Text
                    style={styles.unit}
                    onLayout={(e) => setUnitWidth(e.nativeEvent.layout.width)}
                    accessible={false}
                    importantForAccessibility="no"
                  >
                    {getAssetSymbol()}
                  </Text>
                </View>
                {amountError && (
                  <Text style={styles.errorText}>{amountError}</Text>
                )}
                {getSpendableBase() > 0n && (
                  <TouchableOpacity
                    style={styles.maxTarget}
                    onPress={() =>
                      setAmount(
                        formatBaseUnitsToAmount(
                          getSpendableBase(),
                          getAssetDecimals()
                        )
                      )
                    }
                    disabled={isSending}
                    accessibilityRole="button"
                    accessibilityLabel="Send maximum spendable amount"
                    accessibilityState={{ disabled: isSending }}
                  >
                    <Text style={styles.maxButton}>
                      Max:{' '}
                      {formatBaseUnitsToAmount(
                        getSpendableBase(),
                        getAssetDecimals()
                      )}{' '}
                      {getAssetSymbol()}
                    </Text>
                  </TouchableOpacity>
                )}
              </GlassSurface>
            )}

            <GlassSurface level={2} style={styles.note}>
              <Ionicons
                name="document-text-outline"
                size={20}
                color={theme.colors.textSecondary}
              />
              <TextInput
                style={[
                  styles.textInputInContainer,
                  isNoteReadOnly && styles.readOnlyInput,
                ]}
                placeholder="Add a note..."
                placeholderTextColor={themeColors.placeholder}
                value={note}
                onChangeText={isNoteReadOnly ? undefined : setNote}
                multiline
                numberOfLines={3}
                editable={!isSending && !isNoteReadOnly}
              />
              <Text style={styles.noteLabel}>
                Note (Optional){isNoteReadOnly ? ' - Fixed' : ''}
              </Text>
            </GlassSurface>

            {estimatedFee > 0 && (
              <GlassSurface level={2} style={styles.feeContainer}>
                <Text style={styles.feeLabel}>
                  Estimated Fee: {formatBalance(estimatedFee)}{' '}
                  {transactionNetworkConfig.nativeToken}
                </Text>
                {contextNftToken ? (
                  <Text style={styles.totalLabel}>
                    NFT Transfer + Fee: {(estimatedFee / 1000000).toFixed(6)}{' '}
                    {transactionNetworkConfig.nativeToken}
                  </Text>
                ) : amount && parseFloat(amount) > 0 ? (
                  (() => {
                    const assetOption = getCurrentAssetOption();
                    const isNativeToken = assetOption
                      ? assetOption.assetId === 0
                      : effectiveAssetId === 0 || !effectiveAssetId;

                    if (isNativeToken) {
                      // For native tokens, show combined total
                      return (
                        <Text style={styles.totalLabel}>
                          Total:{' '}
                          {(
                            parseFloat(amount) +
                            estimatedFee / 1000000
                          ).toFixed(6)}{' '}
                          {transactionNetworkConfig.nativeToken}
                        </Text>
                      );
                    } else {
                      // For ASAs, show amount and fee separately with asset ID
                      const assetId = assetOption?.assetId;
                      return (
                        <Text style={styles.totalLabel}>
                          Amount: {amount} {getAssetSymbol()}
                          {assetId ? ` (ID: ${assetId})` : ''} + Fee:{' '}
                          {(estimatedFee / 1000000).toFixed(6)}{' '}
                          {transactionNetworkConfig.nativeToken}
                        </Text>
                      );
                    }
                  })()
                ) : null}
              </GlassSurface>
            )}

            {/* Watch Account Status */}
            {activeAccount?.type === AccountType.WATCH && (
              <GlassSurface level={2} style={styles.watchAccountWarning}>
                {signingLoading ? (
                  <ActivityIndicator />
                ) : signingError ? (
                  <NoticeSurface tone="error" style={styles.watchNotice}>
                    <Text style={styles.watchAccountWarningText}>
                      {"Couldn't check signing authority"}
                    </Text>
                    <TouchableOpacity
                      style={styles.retry}
                      accessibilityRole="button"
                      onPress={() =>
                        setSigningAttempt((attempt) => attempt + 1)
                      }
                    >
                      <Text style={styles.watchAccountWarningText}>Retry</Text>
                    </TouchableOpacity>
                  </NoticeSurface>
                ) : watchSigner === 'ledger' ? (
                  <Text style={styles.watchAccountWarningText}>
                    🔐 Ledger signer detected for this account. You can send
                    transactions using your Ledger device.
                  </Text>
                ) : watchSigner === 'software' ? (
                  <Text style={styles.watchAccountWarningText}>
                    🔑 This account is rekeyed to a key in this wallet. You can
                    send transactions with that key.
                  </Text>
                ) : watchSigner === 'falcon' ? (
                  <Text style={styles.watchAccountWarningText}>
                    🔑 This account is rekeyed to a post-quantum key in this
                    wallet. You can send transactions with that key.
                  </Text>
                ) : (
                  <NoticeSurface tone="warning" style={styles.watchNotice}>
                    <Text style={styles.watchAccountWarningText}>
                      🔍 This is a watch-only account. You cannot send
                      transactions from this account.
                    </Text>
                  </NoticeSurface>
                )}
              </GlassSurface>
            )}
          </View>
        </KeyboardAwareScrollView>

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
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: {
                  screen: 'CreateAccount',
                },
              })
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
          onImportLedgerAccount={() => {
            setIsAddAccountModalVisible(false);
            (navigation as any).navigate('LedgerAccountImport');
          }}
          onImportQRAccount={() => {
            setIsAddAccountModalVisible(false);
            (navigation as any).navigate('QRAccountImport');
          }}
          onAddWatchAccount={() => {
            setIsAddAccountModalVisible(false);
            (navigation as any).navigate('Settings', {
              screen: 'AddWatchAccount',
            });
          }}
        />

        {/* Account Recipient Modal */}
        <AccountRecipientModal
          isVisible={isAccountRecipientModalVisible}
          showGroups={
            messagingEnabled &&
            effectiveNetworkId === networkWithCapability('messaging')
          }
          onClose={() => setIsAccountRecipientModalVisible(false)}
          onAccountSelect={handleAccountRecipientSelect}
        />

        {/* Asset Selector Modal */}
        <AppModal
          visible={showAssetSelector}
          transparent={true}
          animationType="slide"
          onRequestClose={() => setShowAssetSelector(false)}
        >
          <View style={styles.modalOverlay}>
            <GlassSurface level={3} style={styles.assetSelectorModal}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Select Asset</Text>
                <TouchableOpacity
                  onPress={() => setShowAssetSelector(false)}
                  style={styles.modalCloseButton}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  accessibilityRole="button"
                  accessibilityLabel="Close asset selector"
                >
                  <Ionicons
                    name="close"
                    size={24}
                    color={themeColors.textSecondary}
                  />
                </TouchableOpacity>
              </View>

              <ScrollView style={styles.assetList}>
                {getAvailableAssets().map((asset) => (
                  <TouchableOpacity
                    key={String(asset.id)}
                    style={[
                      styles.assetOption,
                      effectiveAssetId === asset.id &&
                        styles.assetOptionSelected,
                    ]}
                    onPress={() => handleAssetSelect(Number(asset.id))}
                    accessible
                    accessibilityRole="radio"
                    accessibilityLabel={`${asset.name}, ${asset.symbol}`}
                    // A radio reports its chosen state through `checked`;
                    // `selected` is for tabs/list selection and is not
                    // announced for this role.
                    accessibilityState={{
                      checked: effectiveAssetId === asset.id,
                    }}
                  >
                    <View style={styles.assetOptionContent}>
                      <Text style={styles.assetOptionName}>{asset.name}</Text>
                      <Text style={styles.assetOptionSymbol}>
                        {asset.symbol}
                      </Text>
                    </View>
                    <Text style={styles.assetOptionBalance}>
                      {asset.balance}
                    </Text>
                    {effectiveAssetId === asset.id && (
                      <Ionicons
                        name="checkmark"
                        size={20}
                        color={themeColors.primary}
                      />
                    )}
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </GlassSurface>
          </View>
        </AppModal>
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
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    scrollContent: {
      flexGrow: 1,
    },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.lg,
      gap: 12,
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    loadingText: {
      fontSize: 16,
      color: theme.colors.textSecondary,
      marginTop: theme.spacing.sm,
    },
    balanceContainer: {
      backgroundColor: theme.colors.card,
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.lg,
      alignItems: 'center',
      ...theme.shadows.sm,
    },
    balanceLabel: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs,
    },
    balanceAmount: {
      fontSize: 18,
      fontWeight: 'bold',
      color: theme.colors.text,
    },
    balanceLoadingContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    balanceLoadingText: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    inputContainer: {
      paddingHorizontal: theme.spacing.md,
      paddingVertical: 12,
      borderRadius: theme.borderRadius.lg,
    },
    inputLabel: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    inputLabelInContainer: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
      fontWeight: '600',
    },
    amountCard: {
      borderRadius: theme.borderRadius.xl,
      paddingHorizontal: theme.spacing.md,
      paddingTop: 12,
      paddingBottom: theme.spacing.xs,
    },
    assetSelectorRow: {
      flexDirection: 'row',
      marginBottom: theme.spacing.sm,
    },
    amountRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      minHeight: 80,
    },
    amountInput: {
      minHeight: 56,
      minWidth: 44,
      flexShrink: 1,
      fontWeight: '700',
      borderRadius: theme.borderRadius.md,
      paddingVertical: theme.spacing.xs,
      color: theme.colors.text,
      textAlign: 'center',
    },
    unit: {
      ...theme.typography.heading2,
      color: theme.colors.textSecondary,
      maxWidth: '35%',
    },
    note: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.lg,
    },
    noteLabel: {
      ...theme.typography.caption,
      color: theme.colors.textSecondary,
      maxWidth: '40%',
    },
    textInputInContainer: {
      flex: 1,
      minHeight: 44,
      paddingVertical: theme.spacing.sm,
      fontSize: 16,
      color: theme.colors.text,
    },
    readOnlyInput: { color: theme.colors.textSecondary },
    inputWithButton: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    textInputWithButtonInContainer: {
      borderRadius: theme.borderRadius.md,
      minHeight: 44,
      paddingHorizontal: theme.spacing.xs,
      fontSize: 16,
      flex: 1,
      color: theme.colors.text,
    },
    inputButtonsContainer: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    inputButton: {
      // 44x44 minimum touch target (contacts + QR buttons sit side by side, so
      // a real min-size beats hitSlop, which would overlap across the 4pt gap).
      minWidth: 44,
      minHeight: 44,
      padding: theme.spacing.xs,
      marginLeft: theme.spacing.xs,
      justifyContent: 'center',
      alignItems: 'center',
    },
    maxTarget: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    maxButton: {
      ...theme.typography.bodySmall,
      color: theme.colors.secondary,
      fontWeight: '600',
      textAlign: 'right',
    },
    feeContainer: {
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
    },
    feeLabel: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs,
    },
    totalLabel: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    sendingContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
    },
    watchNotice: {
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.sm,
    },
    watchAccountWarning: {
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
    },
    retry: { minHeight: 44, justifyContent: 'center' },
    watchAccountWarningText: {
      fontSize: 14,
      color: theme.colors.textMuted,
      textAlign: 'center',
      lineHeight: 20,
    },
    textInputError: {
      borderColor: theme.colors.error,
      borderWidth: 2,
    },
    textInputSuccess: {
      borderColor: theme.colors.success,
      borderWidth: 2,
    },
    resolutionStatus: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: theme.spacing.xs,
    },
    resolutionText: {
      fontSize: 14,
      color: theme.colors.secondary,
      marginLeft: theme.spacing.xs,
    },
    searchStatus: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: theme.spacing.xs,
    },
    searchStatusText: {
      fontSize: 14,
      color: theme.colors.secondary,
      marginLeft: theme.spacing.xs,
    },
    errorText: {
      fontSize: 14,
      color: theme.colors.error,
      marginTop: theme.spacing.xs,
    },
    successText: {
      fontSize: 14,
      color: theme.colors.success,
      marginTop: theme.spacing.xs,
      fontWeight: '500',
    },
    nicknameCard: {
      padding: theme.spacing.md,
      gap: theme.spacing.xs,
      borderRadius: theme.borderRadius.lg,
    },
    addressText: {
      fontSize: 14,
      color: theme.colors.textMuted,
      marginTop: theme.spacing.xs,
      fontFamily: 'monospace',
    },
    searchResults: {
      marginTop: theme.spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    searchResultItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.borderLight,
    },
    searchResultItemLast: {
      borderBottomWidth: 0,
    },
    searchResultAvatar: {
      width: 36,
      height: 36,
      borderRadius: 18,
      marginRight: theme.spacing.sm,
      backgroundColor: theme.colors.surface,
    },
    searchResultFallbackAvatar: {
      width: 36,
      height: 36,
      borderRadius: 18,
      marginRight: theme.spacing.sm,
      backgroundColor: theme.colors.surface,
      justifyContent: 'center',
      alignItems: 'center',
    },
    searchResultFallbackText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.secondary,
    },
    searchResultContent: {
      flex: 1,
    },
    searchResultName: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text,
    },
    searchResultAddress: {
      fontSize: 12,
      color: theme.colors.textMuted,
      marginTop: 2,
      fontFamily: 'monospace',
    },
    assetSelector: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      backgroundColor: theme.colors.card,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.md,
      marginTop: theme.spacing.xs,
      ...theme.shadows.sm,
    },
    assetSelectorText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      flex: 1,
    },
    assetSelectorBalance: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginRight: theme.spacing.xs,
    },
    modalOverlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'flex-end',
    },
    assetSelectorModal: {
      ...columnStyle,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      paddingBottom: theme.spacing.lg,
      maxHeight: '70%',
    },
    modalHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: theme.spacing.lg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    modalTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
    },
    modalCloseButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.glassLevels[1].fill,
      borderRadius: theme.borderRadius.pill,
      padding: theme.spacing.xs,
    },
    assetList: {
      paddingHorizontal: theme.spacing.lg,
    },
    assetOption: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      marginVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
    },
    assetOptionSelected: {
      backgroundColor: theme.colors.primaryLight,
    },
    assetOptionContent: {
      flex: 1,
    },
    assetOptionName: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    assetOptionSymbol: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    assetOptionBalance: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginRight: theme.spacing.xs,
      textAlign: 'right',
    },
    // Network Indicator Styles
    networkIndicatorBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.card,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.md,
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      marginBottom: theme.spacing.md,
      gap: theme.spacing.xs,
    },
    networkDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    networkIndicatorText: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
    },
    // NFT Token Styles
    nftTokenContainer: {
      marginBottom: theme.spacing.lg,
    },
    nftTokenDetails: {
      backgroundColor: theme.colors.insetFill,
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.md,
      flexDirection: 'row',
      alignItems: 'flex-start',
      borderWidth: 1,
      borderColor: theme.colors.insetBorder,
    },
    nftTokenImage: {
      width: 80,
      height: 80,
      borderRadius: theme.borderRadius.sm,
      marginRight: theme.spacing.md,
      backgroundColor: theme.colors.surface,
    },
    nftTokenInfo: {
      flex: 1,
    },
    nftTokenName: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.xs,
    },
    nftTokenId: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs,
    },
    nftTokenContract: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs,
    },
    nftTokenDescription: {
      fontSize: 14,
      color: theme.colors.text,
      lineHeight: 20,
      marginTop: theme.spacing.xs,
    },
  });
