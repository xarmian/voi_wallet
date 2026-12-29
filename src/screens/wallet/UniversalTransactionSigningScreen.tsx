import { useContentWidth } from '@/hooks/useContentWidth';
import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import { HoldToApproveButton } from '@/components/common/HoldToApproveButton';
import RequestAgeLabel from '@/components/walletconnect/RequestAgeLabel';
import DappVerifyNotice from '@/components/walletconnect/DappVerifyNotice';
import {
  V1_VERDICT,
  verifyVerdict,
} from '@/services/walletconnect/verifyContext';
import type { DappVerify } from '@/services/walletconnect/types';
import { stripDappText } from '@/utils/dappText';
import {
  RequestCoordinator,
  type ExitReason,
  type RequestRef,
} from '@/services/walletconnect/requestCoordinator';
import {
  routeReviewBinding,
  type ReviewBinding,
} from '@/services/walletconnect/reviewBinding';
import { ReviewEndedError } from '@/services/auth/ReviewEndedError';
import React, {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useSyncExternalStore,
} from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  AppState,
  Platform,
} from 'react-native';
import { ColumnSafeArea } from '@/components/common/ContentColumn';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import algosdk from 'algosdk';
import * as LocalAuthentication from 'expo-local-authentication';
import { useAuth } from '@/contexts/AuthContext';
import {
  reviewGrant,
  walletConnectReviewDigest,
} from '@/services/auth/reviewGrant';
import { AppLockSignal } from '@/services/secure/appLockState';
import LockedRequestGate, {
  dappHost,
} from '@/components/walletconnect/LockedRequestGate';
import { safeDappText, signingSummary } from '@/utils/signingSummary';
import type { ReviewedEntry } from '@/services/walletconnect/signedSummary';

import { RootStackParamList } from '@/navigation/AppNavigator';
import { AccountMetadata, AssetParams } from '@/types/wallet';
import { NetworkId, NetworkConfiguration } from '@/types/network';
import {
  findNetworkConfig,
  isNetworkAvailable,
} from '@/services/network/config';
import { useCurrentNetwork } from '@/store/networkStore';
import type { NetworkGate } from '@/services/network/ensureActiveNetwork';
import { NetworkSwitchPrompt } from '@/components/network/NetworkSwitchPrompt';
import { NetworkService } from '@/services/network';
import { MultiAccountWalletService } from '@/services/wallet';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  POST_QUANTUM_DAPP_WARNING_BODY,
  POST_QUANTUM_DAPP_WARNING_TITLE,
  POST_QUANTUM_FEE_ADJUSTED_COPY,
  POST_QUANTUM_FEE_ADJUSTED_LABEL,
  POST_QUANTUM_FEE_ADJUSTED_TITLE,
  POST_QUANTUM_FEE_QUOTE_FAILED_COPY,
  POST_QUANTUM_UNSUPPORTED_COPY,
  WALLET_BUILT_FEE_TOO_LOW_COPY,
  WALLET_BUILT_GROUP_EXPIRED_TITLE,
  WalletBuiltGroupExpiredError,
  postQuantumFeeAlert,
  postQuantumFeeBlockedCopy,
  postQuantumRequestedFeeCopy,
} from '@/services/secure/falcon/postQuantum';
import { networkFeeQuote, type FeeQuote } from '@/services/transactions/pqFees';
import {
  falconSlotsBelowFloor,
  isWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import {
  isPreSignedEntry,
  planPostQuantumFees,
  type FeeAdjustment,
  type PostQuantumFeePlan,
} from '@/services/transactions/pqGroupFees';
import {
  acknowledgePostQuantumDappWarning,
  isPostQuantumDappWarningAcknowledged,
} from '@/services/walletconnect/postQuantumDappWarning';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import UnifiedTransactionAuthModal from '@/components/UnifiedTransactionAuthModal';
import { useTransactionAuthController } from '@/services/auth/transactionAuthController';
import { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import {
  evaluateBatchEntryEligibility,
  describeDeclineReason,
} from '@/services/transactions/batchEligibility';
import {
  truncateAddress,
  getNetworkByChainId,
} from '@/services/walletconnect/utils';
import { formatBaseUnitsToAmount } from '@/utils/bigint';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import { useEnlargedText, wordFitMultiplier } from '@/hooks/useEnlargedText';
import {
  useAppSwitcherProtection,
  useSecureScreen,
} from '@/hooks/useSecureScreen';
import { Theme } from '@/constants/themes';
import TransactionDangerBanner from '@/components/transaction/TransactionDangerBanner';
import { appCallAction } from '@/utils/appCallAction';
import { freezeAction } from '@/utils/freezeAction';
import {
  describeTransactionDangers,
  DangerItem,
} from '@/utils/transactionDangers';
import { useTransactionDangers } from '@/hooks/useTransactionDangers';
import { isRequestMismatchError, toErrorAlert } from '@/utils/errorMapping';
import {
  getNavigationCallbacks,
  clearNavigationCallbacks,
  type EndDescription,
} from '@/services/navigation/callbackRegistry';

type UniversalTransactionSigningScreenNavigationProp =
  NativeStackNavigationProp<RootStackParamList, 'UniversalTransactionSigning'>;
type UniversalTransactionSigningScreenRouteProp = RouteProp<
  RootStackParamList,
  'UniversalTransactionSigning'
>;

type SigningRouteParams = RootStackParamList['UniversalTransactionSigning'];
type WalletConnectRouteParams = NonNullable<
  SigningRouteParams['walletConnect']
> & { ref?: RequestRef; verify?: DappVerify };

interface Props {
  navigation: UniversalTransactionSigningScreenNavigationProp;
  route: UniversalTransactionSigningScreenRouteProp;
}

/**
 * One decoded batch entry, as displayed.
 *
 * DR-6 — amounts, fees and asset indexes stay `bigint` end to end. algosdk v3
 * carries them as uint64, so a `Number()` narrowing anywhere on this screen
 * could show a different value than the bytes being signed.
 */
interface ParsedTransaction {
  /** Decoded sender, or `null` when the entry is not a decodable unsigned txn. */
  from: string | null;
  to: string;
  amount?: bigint;
  fee: bigint;
  note?: string;
  /** ASA index from the type-specific field; `undefined` means native currency. */
  assetId?: bigint;
  type: string;
  appAction?: string;
  freeze?: { account: string; frozen: boolean };
  /** Every dangerous operation in this entry; undefined if undecodable. */
  dangers?: DangerItem[];
  /** False for a pre-signed or undecodable entry: this review doesn't sign it. */
  signs?: boolean;
  /** An application call: it may change any asset via inner transactions. */
  mayTouchAssets?: boolean;
}

/** What makes a signature. An airgap signer makes it on another device. */
type SigningMethod = 'software' | 'ledger' | 'airgap';

/** How a single account will produce its signature, resolved on chain. */
type SignerResolution =
  | {
      status: 'signable';
      account: AccountMetadata;
      method: SigningMethod;
      /**
       * The signature it makes. A Falcon (post-quantum) key shares the
       * software auth class: one PIN serves both.
       */
      scheme: 'ed25519' | 'falcon';
      /** Address whose key actually signs (differs when rekeyed). */
      signingAddress: string;
      /** On-chain rekey authority, when the account is rekeyed. */
      rekeyedTo?: string;
    }
  | {
      status: 'unavailable';
      reason: string;
      /** The signer is post-quantum and can't sign here. */
      postQuantum?: true;
    };

/** Per-entry signer decision, index-aligned with `parsedTransactions`. */
type EntrySigner =
  | { kind: 'pending' }
  | {
      kind: 'sign';
      address: string;
      resolution: Extract<SignerResolution, { status: 'signable' }>;
    }
  | { kind: 'declined'; address: string | null; reason: string };

/**
 * Auth flows are single-identity: `UnifiedTransactionAuthModal` resolves ONE
 * strategy (PIN / biometric / a specific Ledger device) for the whole request.
 * Software keys share the wallet PIN, so any number of software accounts can be
 * served by one pass; a hardware device cannot be mixed with anything else.
 * Airgap signers are one class of their own: one QR request names all of them.
 * The device id isn't compared, because two accounts on one signer can carry
 * different ids. A signer that lacks one of the keys refuses the whole request.
 */
type AuthClass = string;

function authClassOf(
  resolution: Extract<SignerResolution, { status: 'signable' }>
): AuthClass {
  return resolution.method === 'ledger'
    ? `device:${resolution.signingAddress}`
    : resolution.method;
}

/**
 * Strip control characters from a dApp-supplied note before display. Raw bytes
 * on a signing screen can otherwise inject newlines/escape sequences and forge
 * additional rows. Truncated so a long note cannot push the rest off screen.
 */
const NOTE_DISPLAY_LIMIT = 200;

/** The Sign button while the caller of an in-app request sends its group. */
const SUBMITTING_LABEL = 'Submitting…';

function decodeNoteForDisplay(note: Uint8Array): string | undefined {
  if (!note || note.length === 0) {
    return undefined;
  }
  const text = Buffer.from(note)
    .toString('utf8')
    // Deliberately strips C0/C1 control characters from untrusted display text.
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .trim();
  if (text.length === 0) {
    return undefined;
  }
  return text.length > NOTE_DISPLAY_LIMIT
    ? `${text.slice(0, NOTE_DISPLAY_LIMIT)}…`
    : text;
}

/**
 * Render an integer base-unit amount EXACTLY.
 *
 * `formatAssetBalance` is not used here: it funnels through
 * `formatTokenBalance`, which does `Number(amount)` and would render a
 * uint64 above MAX_SAFE_INTEGER as something other than the value being
 * signed. `formatBaseUnitsToAmount` is exact for any bigint.
 *
 * An asset not resolved yet, or not resolvable, shows as exact base units:
 * never the network currency, never a guessed scale.
 */
export function describeAmount(
  txn: { amount?: bigint; assetId?: bigint },
  assetParams: Record<string, AssetParams | null>,
  currency: string | null
): string {
  if (txn.amount === undefined) {
    return '';
  }
  if (txn.assetId === undefined || txn.assetId === 0n) {
    const value = formatBaseUnitsToAmount(txn.amount, 6);
    return currency ? `${value} ${currency}` : `${value} (unknown currency)`;
  }
  const key = txn.assetId.toString();
  const params = assetParams[key];
  if (!params) {
    // Decimals unknown: showing a scaled figure would be a guess, so the
    // exact integer is shown and labelled as such.
    return `${txn.amount.toString()} base units of ASA #${key}`;
  }
  const symbol =
    safeDappText(params.unitName || params.name || '') || `ASA #${key}`;
  return `${formatBaseUnitsToAmount(txn.amount, params.decimals)} ${symbol}`;
}

/**
 * TASK-437 (Luna P2): a WalletConnect review stays out of screenshots and the
 * app-switcher snapshot for as long as it is mounted. Rendered only for dApp
 * requests, so in-app signing screens keep their current capture behaviour.
 */
function WalletConnectPrivacyGuard(): null {
  useSecureScreen();
  useAppSwitcherProtection();
  return null;
}

/**
 * Decode the batch for review.
 *
 * DR-9 — `decoded` is same-length and index-preserving: an entry that cannot be
 * decoded contributes `undefined`, never a shifted neighbour. (The signer
 * additionally re-encodes a cached entry and compares it to the wire bytes
 * before trusting it, so a mis-keyed cache can never be signed.)
 */
function parseBatch(transactionBytes: string[]): {
  parsed: ParsedTransaction[];
  decoded: (algosdk.Transaction | undefined)[];
} {
  const parsed: ParsedTransaction[] = [];
  const decoded: (algosdk.Transaction | undefined)[] = [];

  const pushUndecodable = () => {
    parsed.push({
      from: null,
      to: 'Protocol Transaction',
      fee: 0n,
      type: 'pre-signed / unreadable',
      signs: false,
    });
    decoded.push(undefined);
  };

  for (const txnBase64 of transactionBytes) {
    try {
      const txnBytes = Buffer.from(txnBase64, 'base64');
      let txn: algosdk.Transaction;
      let isAlreadySigned = false;

      // Try to decode as unsigned first
      try {
        txn = algosdk.decodeUnsignedTransaction(txnBytes);
      } catch {
        // If that fails, try to decode as signed transaction
        try {
          const signedTxn = algosdk.decodeSignedTransaction(txnBytes);
          txn = signedTxn.txn;
          isAlreadySigned = true;
        } catch {
          // Neither worked - nothing about this entry can be displayed.
          pushUndecodable();
          continue;
        }
      }

      // Only an UNSIGNED entry is a candidate for signing, so only that one is
      // cached (and the slot stays index-aligned either way).
      decoded.push(isAlreadySigned ? undefined : txn);

      const fromAddress = txn.sender?.publicKey
        ? algosdk.encodeAddress(txn.sender.publicKey)
        : null;

      const txnType = txn.type ?? 'unknown';
      let toAddress = 'N/A';
      let amount: bigint | undefined;
      let assetId: bigint | undefined;
      let appAction: string | undefined;
      let freeze: ParsedTransaction['freeze'];

      if (txn.payment) {
        if (txn.payment.receiver?.publicKey) {
          toAddress = algosdk.encodeAddress(txn.payment.receiver.publicKey);
        }
        amount = txn.payment.amount ?? 0n;
      } else if (txn.assetTransfer) {
        if (txn.assetTransfer.receiver?.publicKey) {
          toAddress = algosdk.encodeAddress(
            txn.assetTransfer.receiver.publicKey
          );
        }
        amount = txn.assetTransfer.amount ?? 0n;
        // The whole point of TASK-259: in algosdk v3 the asset index lives on
        // the type-specific field, NOT on the transaction root. Reading
        // `txn.assetIndex` yielded `undefined` and the amount was then rendered
        // with the network's native symbol — "10 ALGO" for a 10 USDC transfer.
        assetId = txn.assetTransfer.assetIndex;
      } else if (txn.assetConfig) {
        assetId = txn.assetConfig.assetIndex;
        toAddress =
          assetId === 0n ? 'Asset Creation' : `Asset #${assetId.toString()}`;
      } else if (txn.assetFreeze) {
        assetId = txn.assetFreeze.assetIndex;
        toAddress = txn.assetFreeze.freezeAccount.toString();
        freeze = { account: toAddress, frozen: txn.assetFreeze.frozen };
      } else if (txn.applicationCall) {
        const { appIndex, onComplete } = txn.applicationCall;
        appAction = appCallAction(onComplete, appIndex);
        toAddress =
          appIndex === 0n ? 'App Creation' : `App #${appIndex.toString()}`;
      }

      parsed.push({
        from: fromAddress,
        to: toAddress,
        amount,
        fee: txn.fee ?? 0n,
        note: decodeNoteForDisplay(txn.note),
        assetId,
        appAction,
        freeze,
        type: isAlreadySigned ? `${txnType} (pre-signed)` : txnType,
        // Pre-signed entries are not listed, but whether they may touch an
        // asset decides whether its authority changes can be narrowed.
        dangers: describeTransactionDangers(txn),
        signs: !isAlreadySigned,
        mayTouchAssets: !!txn.applicationCall,
      });
    } catch (error) {
      console.error('Failed to parse transaction:', error);
      pushUndecodable();
    }
  }

  return { parsed, decoded };
}

/** The host of Verify's origin, or '' when it does not parse. */
function verifiedHost(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return '';
  }
}

type ReviewParams = SigningRouteParams & {
  walletConnect?: WalletConnectRouteParams;
  /**
   * The gate the review was presented with. The row itself follows the live
   * active network; this carries the last failed switch's error.
   */
  networkGate?: NetworkGate;
};

/** The route screen: a thin wrapper that binds the review to its router. */
export default function UniversalTransactionSigningScreen({
  navigation,
  route,
}: Props) {
  const binding = useMemo(
    () => routeReviewBinding(navigation, route.key),
    [navigation, route.key]
  );
  return (
    <TransactionReview
      params={route.params as ReviewParams}
      binding={binding}
    />
  );
}

export function TransactionReview({
  params,
  binding,
}: {
  params: ReviewParams;
  binding: ReviewBinding;
}) {
  const tabBar = useTabBarLayout();
  const { navigation } = binding;
  const {
    transactions,
    onSuccess: directOnSuccess,
    onReject: directOnReject,
    callbackId,
    title = 'Sign Transaction',
    networkId,
    chainId,
    walletConnect,
    networkGate,
    walletBuiltFees,
  } = params;

  // DR-15 — the ARC-0001 entries are the single source of truth for a dApp
  // request: the wallet must review and sign exactly the bytes the dApp sent,
  // with its `signers`/`authAddr` intact. `transactions` (bare base64) remains
  // the shape the in-app callers (swap / claim) use.
  const walletTransactions = useMemo(
    () => walletConnect?.transactions ?? transactions.map((txn) => ({ txn })),
    [walletConnect, transactions]
  );
  const transactionBytes = useMemo(
    () => walletTransactions.map((wtxn) => wtxn.txn),
    [walletTransactions]
  );
  // The route param is typed `WalletAccount` (legacy), but callers always pass a
  // full `AccountMetadata` at runtime (see SwapScreen/Claim screens which cast the
  // other direction). Coerce to the real shape so display fields (color/label) and
  // the unified request account (which needs `type`/`authAddress` for signer
  // selection) are correctly typed. Behavior-preserving: same runtime object.
  const account = params.account as unknown as AccountMetadata;

  // Get callbacks from registry if callbackId provided, otherwise use direct callbacks
  const registryCallbacks = getNavigationCallbacks(callbackId);
  const onSuccess = registryCallbacks?.onSuccess || directOnSuccess;
  const onReject = registryCallbacks?.onReject || directOnReject;
  const onEnd = registryCallbacks?.onEnd;
  const onSwitchNetwork = registryCallbacks?.onSwitchNetwork;
  const callbackNavigation = binding.nav;

  // The request's network (a WalletConnect request's binding, else the one a
  // presented gate names) against the live active network: whenever they
  // differ the switch-or-reject row replaces the review, however the active
  // network changed and whether or not the review was presented with a gate.
  const activeNetworkId = useCurrentNetwork();
  const requestNetworkId =
    walletConnect?.binding.networkId ?? networkGate?.networkId;
  const liveNetworkGate: NetworkGate | null =
    requestNetworkId && requestNetworkId !== activeNetworkId
      ? {
          networkId: requestNetworkId,
          activeNetworkId,
          canSwitch: isNetworkAvailable(requestNetworkId),
          // A failed switch's error, while it still describes this state.
          ...(networkGate?.error &&
            networkGate.networkId === requestNetworkId &&
            networkGate.activeNetworkId === activeNetworkId && {
              error: networkGate.error,
            }),
        }
      : null;
  const endedRef = useRef(false);

  const { authState } = useAuth();
  const requestKey = walletConnect?.requestKey ?? '';
  // WalletConnect Verify's verdict on this request's own website (v1 can't
  // verify one; an in-app group has none). The verified host comes from
  // Verify's origin, never from the dApp's metadata.
  const claimedUrl = stripDappText(walletConnect?.dapp?.url);
  const verdict =
    walletConnect?.ref?.version === 1
      ? V1_VERDICT
      : verifyVerdict(walletConnect?.verify, claimedUrl);
  const verifiedDomain =
    verdict.kind === 'verified' && walletConnect?.verify
      ? verifiedHost(walletConnect.verify.origin)
      : '';
  const requiresReviewUnlock =
    !!walletConnect && (authState.isLocked || !authState.isAuthenticated);
  const grantValid = useSyncExternalStore(reviewGrant.subscribe, () =>
    reviewGrant.isValid(requestKey)
  );
  const grantUnspent = useSyncExternalStore(reviewGrant.subscribe, () =>
    reviewGrant.isUnspent(requestKey)
  );
  const [foreground, setForeground] = useState(
    AppState.currentState !== 'background' &&
      AppState.currentState !== 'inactive'
  );
  const canReview = !requiresReviewUnlock || (grantValid && foreground);
  const [biometricLabel, setBiometricLabel] = useState('biometrics');
  useEffect(() => {
    LocalAuthentication.supportedAuthenticationTypesAsync()
      .then((types) => {
        setBiometricLabel(
          Platform.OS === 'ios'
            ? types.includes(
                LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION
              )
              ? 'Face ID'
              : 'Touch ID'
            : 'biometrics'
        );
      })
      .catch(() => {});
  }, []);

  const handlingOutcome = useRef(false);
  // reviewFlowActive carries the once-per-flow behaviour: the listener acts only
  // while a flow exists. reviewLapseHandled only blocks the re-entrant emit that
  // the listener's own cancel() causes while it is handling a lapse.
  const reviewLapseHandled = useRef(false);
  const reviewFlowActive = useRef(false);
  const rejecting = useRef(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  // The caller of an in-app request is sending its signed group.
  const [submitting, setSubmitting] = useState(false);
  const [switchingNetwork, setSwitchingNetwork] = useState(false);
  const [currentRequest, setCurrentRequest] =
    useState<UnifiedTransactionRequest | null>(null);
  const [dangerAcknowledged, setDangerAcknowledged] = useState(false);
  // The scam acknowledgement belongs to one request: held as its requestKey,
  // so another request starts unticked. Cleared wherever the danger tick is.
  const [scamAcknowledgedKey, setScamAcknowledgedKey] = useState<string | null>(
    null
  );
  const scamAcknowledged =
    scamAcknowledgedKey !== null && scamAcknowledgedKey === requestKey;
  const scamBlocked = verdict.kind === 'scam' && !scamAcknowledged;
  const endSittingState = useCallback(() => {
    reviewFlowActive.current = false;
    reviewLapseHandled.current = false;
    setDangerAcknowledged(false);
    setScamAcknowledgedKey(null);
    setShowAuthModal(false);
    setCurrentRequest(null);
  }, []);
  /** Resolved ASA params keyed by asset id; `null` = looked up, unavailable. */
  const [assetParams, setAssetParams] = useState<
    Record<string, AssetParams | null>
  >({});
  const [signerState, setSignerState] = useState<{
    key: string;
    routes: Record<string, SignerResolution>;
    error: string | null;
  } | null>(null);
  const [signerAttempt, setSignerAttempt] = useState(0);

  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const columnWidth = useContentWidth();
  const authController = useTransactionAuthController();

  // `shown` is how the request ended, in words: the caller shows it as the
  // request's result instead of this screen alerting it.
  const endRequest = useCallback(
    async (reason: ExitReason, shown?: EndDescription) => {
      if (endedRef.current) return;
      endedRef.current = true;
      authController.cancel();
      endSittingState();
      authController.clearUserCancellation();
      await onEnd?.(reason, callbackNavigation, shown);
    },
    [authController, onEnd, endSittingState, callbackNavigation]
  );

  useEffect(() => {
    if (!walletConnect?.ref) return;
    return RequestCoordinator.getInstance().subscribe(
      walletConnect.ref,
      ({ reason }) => {
        if (
          endedRef.current ||
          (reason !== 'expired' && reason !== 'session-ended')
        )
          return;
        void endRequest(reason, {
          title: 'Request ended',
          message:
            reason === 'expired'
              ? 'Request expired. Try again in the dApp.'
              : 'Connection ended. Reconnect in the dApp.',
        });
      }
    );
  }, [walletConnect?.ref, endRequest]);

  // From the approval until the answer is out, or the review goes on: leaving
  // the app closes the connection the answer goes out on otherwise.
  const answering = currentRequest !== null;
  useEffect(() => {
    if (!walletConnect?.ref || !answering) return;
    return RequestCoordinator.getInstance().holdConnection(walletConnect.ref);
  }, [walletConnect?.ref, answering]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
      if (state === 'background') {
        const controllerState = authController.getState().state;
        if (
          walletConnect &&
          !handlingOutcome.current &&
          controllerState !== 'completed' &&
          controllerState !== 'processing'
        ) {
          void endRequest(
            authController.hasEnteredSigner() ? 'lapsed' : 'background'
          );
        }
        reviewGrant.revoke(true, 'background');
      }
    });
    return () => subscription.remove();
  }, [walletConnect, authController, endRequest]);

  useEffect(() => {
    reviewLapseHandled.current = false;
  }, [requestKey]);

  useEffect(
    () =>
      reviewGrant.subscribe(() => {
        if (reviewGrant.isValid(requestKey)) {
          reviewLapseHandled.current = false;
          return;
        }
        if (!AppLockSignal.isUnlocked()) {
          setDangerAcknowledged(false);
          setScamAcknowledgedKey(null);
        }
        if (!reviewFlowActive.current) {
          reviewLapseHandled.current = false;
          return;
        }
        const state = authController.getState().state;
        if (
          walletConnect &&
          !endedRef.current &&
          reviewGrant.endReason(requestKey) !== 'background' &&
          !handlingOutcome.current &&
          !reviewLapseHandled.current &&
          state !== 'completed' &&
          state !== 'error' &&
          state !== 'signing' &&
          state !== 'processing' &&
          (!AppLockSignal.isUnlocked() ||
            (showAuthModal && currentRequest?.reviewGrantKey))
        ) {
          reviewLapseHandled.current = true;
          const byUser = authController.wasUserCancelled;
          const enteredSigner = authController.hasEnteredSigner();
          let shown: EndDescription | undefined;
          if (showAuthModal && !byUser) {
            const timedOut = reviewGrant.endReason(requestKey) === 'idle';
            const error = new ReviewEndedError(
              enteredSigner
                ? timedOut
                  ? 'Your approval timed out before signing finished. Try again in the dApp.'
                  : 'Your approval ended before signing finished. Try again in the dApp.'
                : timedOut
                  ? 'Your approval timed out. Unlock to review this request again.'
                  : 'Unlock to review this request again.',
              enteredSigner ? 'Request ended' : 'Approval ended'
            );
            shown = { title: error.title, message: error.message };
            // The review goes on: it says so itself.
            if (!enteredSigner) Alert.alert(error.title, error.message);
          }
          if (!byUser) {
            if (enteredSigner) void endRequest('lapsed', shown);
            else authController.cancel();
          }
          endSittingState();
          authController.clearUserCancellation();
        }
      }),
    [
      walletConnect,
      requestKey,
      authController,
      showAuthModal,
      currentRequest,
      endSittingState,
      endRequest,
    ]
  );

  useEffect(() => {
    return () => {
      endSittingState();
      reviewGrant.leave(requestKey);
      authController.cleanup();
      // Clean up callback registry when unmounting
      clearNavigationCallbacks(callbackId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-once teardown: it captures authController (a stable useState(() => new TransactionAuthController()) handle) and callbackId (stable route param), so the one-per-mount teardown targets the right instance.
  }, []);

  // Tell the caller when this screen leaves the stack, however it was left
  // (TASK-257). A navigation event, not an effect cleanup, so an effect
  // replay never reports a departure that did not happen.
  useEffect(
    () =>
      binding.onLeave(() => {
        // The surface ended this review. After the signer was entered the
        // person had approved, so the dApp hears the same system exit every
        // other path uses there ('lapsed'), not the 'User rejected.' that
        // abandoning sends. An outcome already in flight owns the answer.
        if (
          walletConnect &&
          !endedRef.current &&
          !handlingOutcome.current &&
          authController.hasEnteredSigner()
        ) {
          void endRequest('lapsed');
        }
        reviewGrant.leave(requestKey);
        getNavigationCallbacks(callbackId)?.onDismiss?.();
      }),
    [binding, callbackId, requestKey, walletConnect, authController, endRequest]
  );

  /**
   * The network EVERY on-chain lookup on this screen resolves against, and the
   * exact value handed to the signer. Using one value for both is what keeps
   * asset metadata and rekey authority from being read on the app's ACTIVE
   * network while an Algorand request is being reviewed (DR-3): WalletConnect
   * never calls `switchNetwork`.
   */
  const boundNetworkId: NetworkId | undefined =
    walletConnect?.binding.networkId ?? networkId;

  // An in-app group the wallet built with its own fees: the route's flag
  // counts only for the exact bytes the builder registered on this network,
  // and never for a dApp request. The signer takes the registration itself.
  const walletBuilt = useMemo(
    () =>
      !walletConnect &&
      walletBuiltFees === true &&
      isWalletBuiltGroup(transactionBytes, boundNetworkId),
    [walletConnect, walletBuiltFees, transactionBytes, boundNetworkId]
  );

  /**
   * DR-10 / TASK-251 — an unrecognized chain is an explicit WARNING, never a
   * hidden section. A user must not be asked to approve a transaction on a
   * network this wallet cannot name.
   */
  const networkInfo = useMemo(() => {
    const config: NetworkConfiguration | undefined = boundNetworkId
      ? findNetworkConfig(boundNetworkId)
      : undefined;
    const fromChain = chainId ? getNetworkByChainId(chainId) : null;
    // A chain id we cannot map, or one that disagrees with the network the
    // signer will bind to, is not something we can name honestly.
    const chainDisagrees = !!chainId && fromChain !== (boundNetworkId ?? null);

    if (!config || chainDisagrees) {
      return {
        known: false as const,
        name: chainId ?? boundNetworkId ?? 'Unidentified network',
        currency: null,
      };
    }
    return {
      known: true as const,
      name: config.name,
      currency: config.nativeToken,
    };
  }, [boundNetworkId, chainId]);

  // TASK-437 (Luna P2): nothing about the request is decoded before review is
  // allowed. Everything below (asset metadata fetches, which log the asset id;
  // signer-route resolution) derives from this list, so an empty list until
  // canReview means no request detail is parsed, fetched or logged pre-auth.
  const { parsed: parsedTransactions, decoded: decodedTransactions } = useMemo(
    () => parseBatch(canReview ? transactionBytes : []),
    [canReview, transactionBytes]
  );

  // -------------------------------------------------------------------------
  // Asset metadata, resolved on the TRANSACTION's network (DR-3).
  // -------------------------------------------------------------------------
  const assetIdsToResolve = useMemo(() => {
    const ids = new Set<string>();
    for (const txn of parsedTransactions) {
      if (txn.assetId !== undefined && txn.assetId > 0n) {
        ids.add(txn.assetId.toString());
      }
    }
    return [...ids];
  }, [parsedTransactions]);

  useEffect(() => {
    if (!boundNetworkId || assetIdsToResolve.length === 0) {
      return;
    }
    let cancelled = false;
    const pending = assetIdsToResolve.filter((id) => !(id in assetParams));
    if (pending.length === 0) {
      return;
    }

    // `walletStore.loadAssetMetadata` is deliberately NOT used: it takes no
    // networkId and keys its cache off the ACTIVE network, which is the bug
    // this task exists to fix.
    const service = NetworkService.getInstance(boundNetworkId);
    const resolve = async (id: string): Promise<AssetParams | null> => {
      const numeric = BigInt(id);
      if (numeric > BigInt(Number.MAX_SAFE_INTEGER)) {
        // Not addressable by the numeric lookup API; render as `ASA #<id>`
        // with an exact base-unit amount rather than guessing decimals.
        return null;
      }
      try {
        return await service.getCachedAssetParams(Number(numeric));
      } catch {
        return null;
      }
    };
    // Each result is stored as it answers, so one slow asset does not hold
    // back the others.
    for (const id of pending) {
      void resolve(id).then((params) => {
        if (cancelled) {
          return;
        }
        setAssetParams((prev) => ({ ...prev, [id]: params }));
      });
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `assetParams` is written by this effect and read only to skip ids already resolved; listing it would re-run the effect on its own result.
  }, [assetIdsToResolve, boundNetworkId]);

  // -------------------------------------------------------------------------
  // Signer resolution. Every candidate sender's route is resolved through the
  // SAME `SecureKeyManager.resolveSigningRoute` the signer uses, on the SAME
  // network, so the method shown here is the method that will be used.
  // -------------------------------------------------------------------------
  const candidateSenders = useMemo(() => {
    const senders = new Set<string>();
    for (const txn of parsedTransactions) {
      if (!txn.from) {
        continue;
      }
      // An in-app batch (swap / claim) has no dApp and no ARC-0001 `signers`;
      // the wallet built the group for ONE account, so the widening below is
      // scoped to dApp requests only and in-app behaviour is unchanged.
      if (!walletConnect && txn.from !== account?.address) {
        continue;
      }
      senders.add(txn.from);
    }
    return [...senders];
  }, [parsedTransactions, walletConnect, account?.address]);

  /**
   * Identity of the resolution the screen currently needs. Stored WITH the
   * result so a stale result is never mistaken for the current one — the
   * alternative (clearing state at the top of the effect) is a synchronous
   * setState in an effect and a cascading render.
   */
  const isDappRequest = !!walletConnect;
  const resolutionKey = useMemo(
    () =>
      [
        signerAttempt,
        boundNetworkId ?? '',
        walletBuilt ? 'built' : '',
        ...candidateSenders,
      ].join('|'),
    [signerAttempt, boundNetworkId, walletBuilt, candidateSenders]
  );

  useEffect(() => {
    if (candidateSenders.length === 0) {
      return;
    }
    let cancelled = false;

    (async () => {
      try {
        const accounts = await MultiAccountWalletService.getAllAccounts();
        const entries = await Promise.all(
          candidateSenders.map(
            async (address): Promise<[string, SignerResolution]> => {
              const owned = accounts.find((acc) => acc.address === address);
              if (!owned) {
                return [
                  address,
                  {
                    status: 'unavailable',
                    reason: 'This wallet does not hold this account',
                  },
                ];
              }
              const routeInfo = await SecureKeyManager.resolveSigningRoute(
                address,
                boundNetworkId
              );
              // A post-quantum signer signs a dApp request (with its own
              // fee plan below) or a registered wallet-built group; any
              // other in-app batch refuses it whole, so it is shown declined
              // there.
              if (routeInfo.kind === 'falcon') {
                if (!isDappRequest && !walletBuilt) {
                  return [
                    address,
                    {
                      status: 'unavailable',
                      reason: POST_QUANTUM_UNSUPPORTED_COPY,
                      postQuantum: true,
                    },
                  ];
                }
                return [
                  address,
                  {
                    status: 'signable',
                    account: owned,
                    method: 'software',
                    scheme: 'falcon',
                    signingAddress: routeInfo.signingAddress,
                    rekeyedTo: routeInfo.rekeyedTo,
                  },
                ];
              }
              if (routeInfo.kind === 'unavailable') {
                return [
                  address,
                  {
                    status: 'unavailable',
                    reason: routeInfo.reason,
                    ...(routeInfo.postQuantum ? { postQuantum: true } : {}),
                  },
                ];
              }
              return [
                address,
                {
                  status: 'signable',
                  account: owned,
                  method:
                    routeInfo.kind === 'remote-signer'
                      ? 'airgap'
                      : routeInfo.kind,
                  scheme: 'ed25519',
                  signingAddress:
                    routeInfo.kind === 'ledger'
                      ? routeInfo.signerAddress
                      : routeInfo.signingAddress,
                  rekeyedTo: routeInfo.rekeyedTo,
                },
              ];
            }
          )
        );
        if (cancelled) {
          return;
        }
        setSignerState({
          key: resolutionKey,
          routes: Object.fromEntries(entries),
          error: null,
        });
      } catch (error) {
        if (cancelled) {
          return;
        }
        // Fail closed: without a resolved signing authority we cannot name the
        // account that would sign, so nothing may be signed.
        setSignerState({
          key: resolutionKey,
          routes: {},
          error:
            error instanceof Error
              ? error.message
              : 'Could not determine which accounts can sign this request',
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    candidateSenders,
    boundNetworkId,
    resolutionKey,
    isDappRequest,
    walletBuilt,
  ]);

  /**
   * The resolution that belongs to the CURRENT inputs, or `null` while it is
   * still in flight. A group with no candidate sender needs no lookup at all.
   */
  const activeSignerState = useMemo(() => {
    if (candidateSenders.length === 0) {
      return { routes: {} as Record<string, SignerResolution>, error: null };
    }
    if (signerState && signerState.key === resolutionKey) {
      return { routes: signerState.routes, error: signerState.error };
    }
    return null;
  }, [candidateSenders, signerState, resolutionKey]);

  const signerRoutes = activeSignerState?.routes ?? null;
  const signerError = activeSignerState?.error ?? null;

  /**
   * The per-entry signer list — the display half of the widened eligibility.
   *
   * Every entry gets exactly one visible outcome, and `reviewedSigners` is
   * derived FROM the entries shown as signing, so an account cannot sign
   * without appearing here.
   */
  const { entrySigners, reviewedSigners, primaryAccount, sequentialSigning } =
    useMemo(() => {
      if (signerRoutes === null) {
        return {
          entrySigners: parsedTransactions.map(
            () => ({ kind: 'pending' }) as EntrySigner
          ),
          reviewedSigners: [] as string[],
          primaryAccount: undefined as AccountMetadata | undefined,
          sequentialSigning: false,
        };
      }

      const binding = walletConnect?.binding ?? null;
      // The same set of post-quantum signers that can't sign here that the
      // signer resolves at sign time.
      const unavailablePostQuantumSenders = Object.entries(signerRoutes)
        .filter(([, r]) => r.status === 'unavailable' && r.postQuantum)
        .map(([address]) => address);

      // Pass A — the ARC-0001 / session rules, independent of who we name.
      // `reviewedSigners: [sender]` makes rule 4 a tautology here so this pass
      // reports the substantive reason (msig / session / signers) if any.
      const base = parsedTransactions.map((txn, index) =>
        txn.from
          ? evaluateBatchEntryEligibility({
              txnSender: txn.from,
              wtxn: walletTransactions[index],
              binding,
              reviewedSigners: [txn.from],
              unavailablePostQuantumSenders,
            })
          : null
      );

      // Pass B — one auth flow serves one identity class, so the first entry we
      // could sign fixes the class for the whole request.
      let primaryClass: AuthClass | null = null;
      let primary: AccountMetadata | undefined;
      let primaryMethod: SigningMethod = 'software';
      for (let i = 0; i < parsedTransactions.length; i++) {
        const sender = parsedTransactions[i].from;
        if (!sender || !base[i]?.eligible) {
          continue;
        }
        const resolution = signerRoutes[sender];
        if (resolution?.status !== 'signable') {
          continue;
        }
        primaryClass = authClassOf(resolution);
        primary = resolution.account;
        primaryMethod = resolution.method;
        break;
      }

      // Pass C — final, displayed outcome per entry.
      const signers: EntrySigner[] = parsedTransactions.map((txn, index) => {
        const sender = txn.from;
        if (!sender) {
          return {
            kind: 'declined',
            address: null,
            reason:
              'Not signed here — pre-signed or unreadable entry, returned to the dApp untouched',
          };
        }
        const eligibility = base[index];
        if (eligibility && !eligibility.eligible) {
          return {
            kind: 'declined',
            address: sender,
            reason: describeDeclineReason(eligibility.reason),
          };
        }
        const resolution = signerRoutes[sender];
        if (!resolution) {
          return {
            kind: 'declined',
            address: sender,
            reason:
              'Declined — this request signs only with the reviewed account',
          };
        }
        if (resolution.status === 'unavailable') {
          return {
            kind: 'declined',
            address: sender,
            reason: `Declined — ${resolution.reason}`,
          };
        }
        const isMixed =
          primaryClass !== null && authClassOf(resolution) !== primaryClass;
        if (resolution.scheme === 'falcon' && primaryMethod === 'airgap') {
          return {
            kind: 'declined',
            address: sender,
            reason:
              "Declined — the airgap signer can't make a post-quantum signature",
          };
        }
        if (isMixed) {
          return {
            kind: 'declined',
            address: sender,
            reason:
              primaryMethod === 'airgap' || resolution.method === 'airgap'
                ? 'Declined — one request cannot combine the airgap signer and other signing methods'
                : 'Declined — one request cannot combine hardware and other signing methods',
          };
        }
        return { kind: 'sign', address: sender, resolution };
      });

      const named = new Set<string>();
      for (const entry of signers) {
        if (entry.kind === 'sign') {
          named.add(entry.address);
        }
      }

      return {
        entrySigners: signers,
        reviewedSigners: [...named],
        primaryAccount: primary,
        // A hardware device cannot serve concurrent signature requests.
        sequentialSigning: primaryMethod === 'ledger',
      };
    }, [parsedTransactions, walletTransactions, walletConnect, signerRoutes]);

  const signingAccounts = useMemo(() => {
    const seen = new Map<
      string,
      Extract<SignerResolution, { status: 'signable' }>
    >();
    for (const entry of entrySigners) {
      if (entry.kind === 'sign' && !seen.has(entry.address)) {
        seen.set(entry.address, entry.resolution);
      }
    }
    return [...seen.entries()];
  }, [entrySigners]);

  const signersResolved = signerRoutes !== null;

  // -------------------------------------------------------------------------
  // Post-quantum fees. A Falcon signer needs a fee quote on the bound network;
  // the plan (pqGroupFees.ts) adds the post-quantum fee to a dApp's fee when
  // every member of the group is signed here; otherwise a fee below the floor
  // blocks the request. The signer recomputes the same plan and signs only
  // these bytes.
  // -------------------------------------------------------------------------
  // A pre-signed entry is passed through, never signed with Falcon, so it
  // needs no quote (the signer fetches none for it either).
  const needsFeeQuote = useMemo(
    () =>
      entrySigners.some(
        (e, index) =>
          e.kind === 'sign' &&
          e.resolution.scheme === 'falcon' &&
          !isPreSignedEntry(walletTransactions[index])
      ),
    [entrySigners, walletTransactions]
  );
  const [feeAttempt, setFeeAttempt] = useState(0);
  const feeQuoteKey = `${resolutionKey}|${feeAttempt}`;
  const [feeQuoteState, setFeeQuoteState] = useState<{
    key: string;
    quote: FeeQuote | null;
  } | null>(null);
  useEffect(() => {
    if (!needsFeeQuote) return;
    let cancelled = false;
    (async () => {
      let quote: FeeQuote | null;
      try {
        quote = await networkFeeQuote(
          NetworkService.getInstance(boundNetworkId)
        );
      } catch {
        quote = null;
      }
      if (!cancelled) setFeeQuoteState({ key: feeQuoteKey, quote });
    })();
    return () => {
      cancelled = true;
    };
  }, [needsFeeQuote, boundNetworkId, feeQuoteKey]);

  const feeState = useMemo<
    | { status: 'pending' }
    | { status: 'error' }
    | { status: 'belowFloor' }
    | { status: 'ready'; plan: PostQuantumFeePlan }
  >(() => {
    if (!needsFeeQuote) return { status: 'ready', plan: { kind: 'unchanged' } };
    if (!feeQuoteState || feeQuoteState.key !== feeQuoteKey) {
      return { status: 'pending' };
    }
    if (!feeQuoteState.quote) return { status: 'error' };
    // A wallet-built group keeps its fees: unchanged, or blocked when a
    // Falcon slot is below the floor (the signer checks the same).
    if (walletBuilt) {
      const low = falconSlotsBelowFloor(
        decodedTransactions,
        entrySigners.map(
          (e) => e.kind === 'sign' && e.resolution.scheme === 'falcon'
        ),
        feeQuoteState.quote
      );
      return low.length > 0
        ? { status: 'belowFloor' }
        : { status: 'ready', plan: { kind: 'unchanged' } };
    }
    return {
      status: 'ready',
      plan: planPostQuantumFees({
        transactions: walletTransactions,
        slots: entrySigners.map((e) => ({
          signs: e.kind === 'sign',
          falcon: e.kind === 'sign' && e.resolution.scheme === 'falcon',
        })),
        quote: feeQuoteState.quote,
      }),
    };
  }, [
    needsFeeQuote,
    feeQuoteState,
    feeQuoteKey,
    walletTransactions,
    entrySigners,
    walletBuilt,
    decodedTransactions,
  ]);
  const feePlan = feeState.status === 'ready' ? feeState.plan : null;
  /** A plan that settled and doesn't block: the bytes to sign are known. */
  const feesSettled = !!feePlan && feePlan.kind !== 'blocked';
  const feeAdjustments = useMemo(
    () =>
      new Map<number, FeeAdjustment>(
        feePlan?.kind === 'adjusted'
          ? feePlan.adjustments.map((a) => [a.index, a])
          : []
      ),
    [feePlan]
  );

  // The senders shown as signing with a Falcon key, in request order. The
  // signer refuses if its own Falcon signers at sign time differ. Set only
  // when there is one, so an ed25519-only request is handed over as before.
  // A pre-signed entry is passed through, never signed, so its sender isn't
  // one of them.
  const reviewedPostQuantumSigners = useMemo(
    () => [
      ...new Set(
        entrySigners.flatMap((e, index) =>
          e.kind === 'sign' &&
          e.resolution.scheme === 'falcon' &&
          !isPreSignedEntry(walletTransactions[index])
            ? [e.address]
            : []
        )
      ),
    ],
    [entrySigners, walletTransactions]
  );

  const walletConnectParams = useMemo(() => {
    const postQuantumReview =
      reviewedPostQuantumSigners.length > 0
        ? { reviewedPostQuantumSigners }
        : {};
    return feePlan?.kind === 'adjusted'
      ? {
          // The adjusted bytes are reviewed and signed; the signer checks
          // them against its own plan from the dApp's entries.
          transactions: feePlan.transactions,
          dappTransactions: walletTransactions,
          reviewedSigners,
          sequentialSigning,
          decodedTransactions: undefined,
          sessionBinding: walletConnect?.binding ?? null,
          ...postQuantumReview,
        }
      : {
          transactions: walletTransactions,
          reviewedSigners,
          sequentialSigning,
          decodedTransactions,
          sessionBinding: walletConnect?.binding ?? null,
          ...postQuantumReview,
          ...(walletBuilt ? { walletBuiltFees: true as const } : {}),
        };
  }, [
    walletBuilt,
    feePlan,
    walletTransactions,
    reviewedSigners,
    reviewedPostQuantumSigners,
    sequentialSigning,
    decodedTransactions,
    walletConnect?.binding,
  ]);

  // Bind the same network and parameters that the controller will receive,
  // once the fee plan has settled: rebinding a different digest revokes.
  useEffect(() => {
    if (
      walletConnect &&
      grantValid &&
      canReview &&
      signersResolved &&
      feesSettled &&
      reviewedSigners.length > 0
    ) {
      const digest = walletConnectReviewDigest({
        requestNetworkId: boundNetworkId,
        sessionBindingNetworkId: walletConnectParams.sessionBinding?.networkId,
        transactions: walletConnectParams.transactions,
        reviewedSigners: walletConnectParams.reviewedSigners,
      });
      if (digest !== null) reviewGrant.bind(requestKey, digest);
    }
  }, [
    walletConnect,
    grantValid,
    canReview,
    signersResolved,
    feesSettled,
    boundNetworkId,
    reviewedSigners,
    requestKey,
    walletConnectParams,
  ]);

  // S-01 / TASK-440 audit #1, #2: EVERY dangerous operation across the batch,
  // each with its transaction index (not the first target of each kind).
  // Asset-authority items are narrowed against the asset's current holders on
  // the bound network (Luna r1 #3). Declared before handleApprove so the guard
  // and the render gating share the same scope.
  const dangerEntries = useMemo(
    () =>
      parsedTransactions.map((t) => ({
        dangers: t.dangers,
        signs: t.signs,
        opaque: t.mayTouchAssets,
        networkId: boundNetworkId,
      })),
    [parsedTransactions, boundNetworkId]
  );
  const signedDangers = useTransactionDangers(dangerEntries);
  const dangerList = walletBuilt
    ? signedDangers.filter((item) => item.kind !== 'chatKey')
    : signedDangers;
  const showChatKeyChange = dangerList.length < signedDangers.length;
  const hasDanger = dangerList.length > 0;

  const canSign =
    signersResolved &&
    !signerError &&
    feesSettled &&
    reviewedSigners.length > 0 &&
    (!hasDanger || dangerAcknowledged) &&
    !scamBlocked;
  const signDisabled = !canSign || submitting;
  // Whether the latest render has an acknowledgement unticked, for Approve
  // to re-read after its await. A layout effect updates it at commit, so
  // the read never sees an earlier render's value.
  const signBlockedRef = useRef(false);
  useLayoutEffect(() => {
    signBlockedRef.current = scamBlocked || (hasDanger && !dangerAcknowledged);
  });

  // The post-quantum warning's Continue runs the latest handleApprove, so
  // every check reruns on the current state.
  const handleApproveRef = useRef<() => Promise<void>>(async () => {});
  // Taken before the first await, so a second tap while the checks run
  // returns at once; released when Approve returns (the warning shown, a
  // check failed, or the auth modal opened).
  const approving = useRef(false);
  // An in-app request's signed group is already with its caller, so neither
  // button has anything left to decide. Read from the ref: a tap can arrive
  // before the disabled buttons render. A WalletConnect answer has its own
  // ordering with Reject.
  const inAppOutcomeInFlight = () => !walletConnect && handlingOutcome.current;
  const handleApprove = async () => {
    if (approving.current || inAppOutcomeInFlight()) return;
    approving.current = true;
    try {
      await approve();
    } finally {
      approving.current = false;
    }
  };
  const approve = async () => {
    // The warning's Continue reaches here without the disabled button.
    if (!canSign) return;
    if (rejecting.current || (walletConnect && endedRef.current)) return;
    if (
      walletConnect?.ref &&
      !RequestCoordinator.getInstance().isLive(walletConnect.ref)
    ) {
      if (!authController.hasEnteredSigner()) {
        await endRequest('expired', {
          title: 'Request expired',
          message: 'Nothing was signed. Try again in the dApp.',
        });
      } else {
        await endRequest('expired', {
          title: 'Request ended',
          message: 'Check the dApp, then try again there if you still need it.',
        });
      }
      return;
    }
    if (
      !canReview ||
      (requiresReviewUnlock && !reviewGrant.isValid(requestKey))
    )
      return;
    if (hasDanger && !dangerAcknowledged) {
      Alert.alert(
        'Confirmation required',
        'Please acknowledge the highlighted account-security warning before signing.'
      );
      return;
    }

    // The one-time post-quantum dApp warning, for a post-quantum signer
    // whose session was approved before it was shown (rekeyed since, or a
    // wiped wallet). Shown only after Approve is tapped. A pre-signed entry
    // is passed through, never signed, so it doesn't count.
    if (walletConnect && reviewedPostQuantumSigners.length > 0) {
      const acknowledged = await isPostQuantumDappWarningAcknowledged();
      // The read awaited, so this render's values may be stale: stop if the
      // request ended or is being rejected, is no longer live, or the app
      // locked and the review access ended meanwhile.
      if (
        rejecting.current ||
        endedRef.current ||
        (walletConnect.ref &&
          !RequestCoordinator.getInstance().isLive(walletConnect.ref)) ||
        (!AppLockSignal.isUnlocked() && !reviewGrant.isValid(requestKey))
      ) {
        return;
      }
      if (!acknowledged) {
        Alert.alert(
          POST_QUANTUM_DAPP_WARNING_TITLE,
          POST_QUANTUM_DAPP_WARNING_BODY,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Continue',
              onPress: () => {
                void (async () => {
                  await acknowledgePostQuantumDappWarning();
                  await handleApproveRef.current();
                })();
              },
            },
          ]
        );
        return;
      }
      // A box unticked during the read: open nothing.
      if (signBlockedRef.current) return;
    }

    // The account handed to the auth controller must be one of the accounts the
    // list named, otherwise the auth strategy could be resolved for an account
    // that never signs.
    const signingAccount = primaryAccount ?? account;
    if (!signingAccount || reviewedSigners.length === 0) {
      Alert.alert(
        'Nothing to sign',
        'No account in this request can be signed by this wallet.'
      );
      return;
    }

    // Hand the signer the REAL entries. This screen used to fabricate
    // `signers: [account.address]` for every transaction, which destroyed the
    // dApp's own instructions — including `signers: []`, i.e. "do not sign
    // this one" — before the signer ever saw them.
    const request: UnifiedTransactionRequest = {
      type: 'batch_transaction',
      reviewGrantKey:
        walletConnect &&
        (requiresReviewUnlock || reviewGrant.isUnspent(requestKey))
          ? requestKey
          : undefined,
      account: signingAccount,
      networkId: boundNetworkId,
      walletConnectParams,
    };

    reviewLapseHandled.current = false;
    reviewFlowActive.current = true;
    setCurrentRequest(request);
    setShowAuthModal(true);
  };
  // What the review shows for each entry, for the result after the answer
  // reaches the dApp. Amounts are exact: the result outlives any lookup.
  const reviewedEntries = useMemo<ReviewedEntry[]>(
    () =>
      parsedTransactions.map((txn, index) => ({
        signs: txn.signs === true && entrySigners[index]?.kind === 'sign',
        ...(txn.amount !== undefined && {
          amount: describeAmount(txn, assetParams, networkInfo.currency),
        }),
      })),
    [parsedTransactions, entrySigners, assetParams, networkInfo.currency]
  );
  useEffect(() => {
    handleApproveRef.current = handleApprove;
  });

  const handleAuthComplete = async (success: boolean, result?: any) => {
    if (handlingOutcome.current) return;
    handlingOutcome.current = true;
    if (!walletConnect) {
      setShowAuthModal(false);
      setCurrentRequest(null);
      // With the modal's close, so the review never shows live buttons.
      setSubmitting(success && !!onSuccess);
    }
    try {
      if (success && onSuccess) {
        await onSuccess(
          walletConnect ? { ...result, reviewed: reviewedEntries } : result,
          callbackNavigation
        );
      } else if (!success) {
        const error = result?.error;
        if (error instanceof ReviewEndedError) {
          if (walletConnect && authController.hasEnteredSigner())
            await endRequest('lapsed', {
              title: error.title,
              message: error.message,
            });
          else Alert.alert(error.title, error.message);
        } else {
          // Signer entry ends any WalletConnect request, including one with no
          // review grant. An
          // error with no specific mapping gets the product text that points
          // there; a mapped reason (for example not enough balance) keeps its own.
          const ended = !!walletConnect && authController.hasEnteredSigner();
          const mappedAlert = toErrorAlert(error, {
            fallbackMessage: 'Failed to sign transactions.',
            fallbackTitle: 'Error',
          });
          // A post-quantum fee refusal (before any key was read) names the
          // fee; an in-app wallet-built group whose registration is gone
          // asks for a new review.
          const feeAlert = walletConnect
            ? postQuantumFeeAlert(error)
            : error instanceof WalletBuiltGroupExpiredError
              ? {
                  title: WALLET_BUILT_GROUP_EXPIRED_TITLE,
                  message: error.message,
                }
              : null;
          const shown: EndDescription = feeAlert
            ? feeAlert
            : ended && isRequestMismatchError(error)
              ? {
                  title: 'Request ended',
                  message:
                    "That QR code didn't match this request. Try again in the dApp.",
                }
              : ended && mappedAlert.title === 'Error'
                ? {
                    title: 'Signing failed',
                    message: "Couldn't sign. Try again in the dApp.",
                  }
                : mappedAlert;
          // An ended request shows this as its result; otherwise the review
          // goes on and says so itself.
          if (ended)
            await endRequest(
              authController.hasReceivedSignature() ? 'lapsed' : 'sign-failed',
              { title: shown.title, message: shown.message }
            );
          else Alert.alert(shown.title, shown.message);
        }
      }
    } finally {
      // The flow ends when handleAuthComplete returns, the user leaves the screen,
      // Cancel, or the 60 s idle window restarted at the signer's end, whichever is first.
      reviewGrant.leave(requestKey);
      endSittingState();
      authController.clearUserCancellation();
      setSubmitting(false);
      handlingOutcome.current = false;
    }
  };

  const handleSwitchNetwork = async () => {
    if (!onSwitchNetwork || switchingNetwork) return;
    setSwitchingNetwork(true);
    try {
      await onSwitchNetwork(callbackNavigation);
    } finally {
      setSwitchingNetwork(false);
    }
  };

  const handleReject = async () => {
    if (inAppOutcomeInFlight()) return;
    rejecting.current = true;
    endSittingState();
    if (requiresReviewUnlock && !grantValid) reviewGrant.leave(requestKey);
    if (onReject) {
      await onReject(callbackNavigation);
    } else {
      if (navigation.canGoBack()) {
        navigation.goBack();
      } else {
        navigation.navigate('Main', { screen: 'Home' });
      }
    }
  };

  const renderAmount = useCallback(
    (txn: ParsedTransaction): string =>
      describeAmount(txn, assetParams, networkInfo.currency),
    [assetParams, networkInfo.currency]
  );

  const renderFee = useCallback(
    (fee: bigint): string => {
      const value = formatBaseUnitsToAmount(fee, 6);
      return networkInfo.currency
        ? `${value} ${networkInfo.currency}`
        : `${value} (unknown currency)`;
    },
    [networkInfo.currency]
  );

  const renderEntrySigner = (entry: EntrySigner) => {
    if (entry.kind === 'pending') {
      return (
        <View style={styles.signerRow}>
          <Ionicons
            name="ellipsis-horizontal-circle-outline"
            size={16}
            color={theme.colors.textMuted}
          />
          <Text style={styles.signerPending}>Resolving signer…</Text>
        </View>
      );
    }
    if (entry.kind === 'declined') {
      return (
        <View style={styles.signerRow}>
          <Ionicons
            name="close-circle-outline"
            size={16}
            color={theme.colors.textMuted}
          />
          <Text style={styles.signerDeclined}>
            {entry.address ? `${truncateAddress(entry.address)} — ` : ''}
            {entry.reason}
          </Text>
        </View>
      );
    }
    const { resolution } = entry;
    return (
      <View style={styles.signerRow}>
        <Ionicons name="key-outline" size={16} color={theme.colors.primary} />
        <Text style={styles.signerSigning}>
          Signs with {resolution.account.label} (
          {truncateAddress(entry.address)}) ·{' '}
          {resolution.method === 'ledger'
            ? 'Ledger'
            : resolution.method === 'airgap'
              ? 'Airgap signer (QR)'
              : resolution.scheme === 'falcon'
                ? 'Post-quantum key'
                : 'Software key'}
          {resolution.rekeyedTo
            ? ` · rekeyed to ${truncateAddress(resolution.rekeyedTo)}`
            : ''}
        </Text>
      </View>
    );
  };

  const renderTransactionSummary = () => (
    <GlassSurface level={2} style={styles.summaryContainer}>
      <Text style={styles.sectionTitle}>Transaction Summary</Text>

      {walletBuilt && parsedTransactions.length > 1 && (
        <View style={styles.detailRow}>
          <Text style={styles.detailLabel}>Total fee:</Text>
          <Text style={styles.detailValue}>
            {renderFee(
              parsedTransactions.reduce((total, { fee }) => total + fee, 0n)
            )}
          </Text>
        </View>
      )}

      {parsedTransactions.map((txn, index) => (
        <GlassSurface
          key={index}
          level={2}
          noBlur
          style={styles.transactionItem}
        >
          <Text style={styles.transactionTitle}>Transaction {index + 1}</Text>
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>Type:</Text>
            <Text style={styles.detailValue}>{txn.type}</Text>
          </View>
          {txn.appAction && (
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Action:</Text>
              <Text style={styles.detailValue}>{txn.appAction}</Text>
            </View>
          )}
          {txn.freeze && (
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Action:</Text>
              <Text style={styles.detailValue}>
                {freezeAction(txn.freeze.frozen)}
              </Text>
            </View>
          )}
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>From:</Text>
            <Text style={styles.detailValue}>
              {txn.from ? truncateAddress(txn.from) : 'Unknown'}
            </Text>
          </View>
          {txn.freeze ? (
            <>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Account:</Text>
                <Text style={styles.detailValue}>{txn.freeze.account}</Text>
              </View>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Asset ID:</Text>
                <Text style={styles.detailValue}>
                  {txn.assetId?.toString()}
                </Text>
              </View>
            </>
          ) : (
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>To:</Text>
              <Text style={styles.detailValue}>
                {algosdk.isValidAddress(txn.to)
                  ? truncateAddress(txn.to)
                  : txn.to}
              </Text>
            </View>
          )}
          {txn.amount !== undefined && (
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Amount:</Text>
              <Text style={styles.detailValue}>{renderAmount(txn)}</Text>
            </View>
          )}
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>Fee:</Text>
            {feeAdjustments.has(index) ? (
              <View style={styles.adjustedFeeValue}>
                <Text style={styles.adjustedFeeText}>
                  {renderFee(feeAdjustments.get(index)!.adjustedFee)}
                </Text>
                <Text
                  testID={`pq-fee-adjusted-${index}`}
                  style={styles.adjustedBadge}
                >
                  {POST_QUANTUM_FEE_ADJUSTED_LABEL}
                </Text>
              </View>
            ) : (
              <Text style={styles.detailValue}>{renderFee(txn.fee)}</Text>
            )}
          </View>
          {feeAdjustments.has(index) && (
            <Text style={styles.requestedFee}>
              {postQuantumRequestedFeeCopy(
                renderFee(feeAdjustments.get(index)!.requestedFee)
              )}
            </Text>
          )}
          {txn.note && (
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Note:</Text>
              <Text style={styles.detailValue}>{txn.note}</Text>
            </View>
          )}
          {renderEntrySigner(entrySigners[index] ?? { kind: 'pending' })}
        </GlassSurface>
      ))}
      {showChatKeyChange && (
        <Text style={styles.networkCurrency}>
          This changes the key others use to send you messages.
        </Text>
      )}
    </GlassSurface>
  );

  /** The post-quantum fee state, when a Falcon signer needs one. */
  const renderPostQuantumFees = () => {
    if (!needsFeeQuote) return null;
    if (feeState.status === 'pending') {
      return (
        <GlassSurface level={2} style={styles.accountContainer}>
          <Text style={styles.signerPending}>
            Checking the post-quantum fee…
          </Text>
        </GlassSurface>
      );
    }
    if (feeState.status === 'error') {
      return (
        <NoticeSurface tone="error" style={styles.accountContainer}>
          <Text style={styles.signerDeclined}>
            {POST_QUANTUM_FEE_QUOTE_FAILED_COPY}
          </Text>
          <TouchableOpacity
            style={styles.retryButton}
            onPress={() => setFeeAttempt((n) => n + 1)}
          >
            <Text style={styles.retryButtonText}>Retry</Text>
          </TouchableOpacity>
        </NoticeSurface>
      );
    }
    if (feeState.status === 'belowFloor') {
      return (
        <NoticeSurface
          tone="danger"
          testID="pq-fee-blocked-banner"
          style={styles.feeBlockedContainer}
        >
          <View style={styles.networkHeader}>
            <Ionicons
              name="close-circle"
              size={20}
              color={theme.colors.error}
            />
            <Text style={styles.feeBlockedTitle}>
              {"Can't sign this request"}
            </Text>
          </View>
          <Text style={styles.feeBlockedText}>
            {WALLET_BUILT_FEE_TOO_LOW_COPY}
          </Text>
        </NoticeSurface>
      );
    }
    if (feeState.plan.kind === 'adjusted') {
      return (
        <NoticeSurface
          tone="warning"
          testID="pq-fee-adjusted-banner"
          style={styles.networkWarningContainer}
        >
          <View style={styles.networkHeader}>
            <Ionicons
              name="alert-circle"
              size={20}
              color={theme.colors.warning}
            />
            <Text style={[styles.networkWarningTitle, styles.bannerTitle]}>
              {POST_QUANTUM_FEE_ADJUSTED_TITLE}
            </Text>
          </View>
          <Text style={styles.networkWarningText}>
            {POST_QUANTUM_FEE_ADJUSTED_COPY}
          </Text>
        </NoticeSurface>
      );
    }
    if (feeState.plan.kind === 'blocked') {
      return (
        <NoticeSurface
          tone="danger"
          testID="pq-fee-blocked-banner"
          style={styles.feeBlockedContainer}
        >
          <View style={styles.networkHeader}>
            <Ionicons
              name="close-circle"
              size={20}
              color={theme.colors.error}
            />
            <Text style={styles.feeBlockedTitle}>
              {"Can't sign this request"}
            </Text>
          </View>
          <Text style={styles.feeBlockedText}>
            {postQuantumFeeBlockedCopy(feeState.plan.reason)}
          </Text>
        </NoticeSurface>
      );
    }
    return null;
  };

  const renderSigners = () => (
    <GlassSurface level={2} style={styles.accountContainer}>
      <Text style={styles.sectionTitle}>Signing Accounts</Text>

      {!signersResolved && (
        <Text style={styles.signerPending}>
          Resolving which accounts will sign…
        </Text>
      )}

      {signersResolved && signerError && (
        <NoticeSurface tone="error" style={styles.signerNotice}>
          <Text style={styles.signerDeclined}>{signerError}</Text>
          <TouchableOpacity
            style={styles.retryButton}
            onPress={() => setSignerAttempt((n) => n + 1)}
          >
            <Text style={styles.retryButtonText}>Retry</Text>
          </TouchableOpacity>
        </NoticeSurface>
      )}

      {signersResolved && !signerError && signingAccounts.length === 0 && (
        <NoticeSurface tone="warning" style={styles.signerNotice}>
          <Text style={styles.signerDeclined}>
            No account in this request can be signed by this wallet. Every entry
            will be returned unsigned.
          </Text>
        </NoticeSurface>
      )}

      {signingAccounts.map(([address, resolution]) => (
        <View key={address} style={styles.selectedAccount}>
          <View
            style={[
              styles.accountColor,
              { backgroundColor: resolution.account.color },
            ]}
          />
          <View style={styles.accountInfo}>
            <Text style={styles.accountLabel}>{resolution.account.label}</Text>
            <Text style={styles.accountAddress}>
              {truncateAddress(address)}
            </Text>
            {resolution.rekeyedTo && (
              <Text style={styles.accountAddress}>
                Rekeyed to {truncateAddress(resolution.rekeyedTo)}
              </Text>
            )}
          </View>
          <Text style={styles.accountType}>
            {resolution.method === 'ledger'
              ? 'Ledger'
              : resolution.method === 'airgap'
                ? 'Airgap'
                : resolution.scheme === 'falcon'
                  ? 'Post-quantum'
                  : 'Software'}
          </Text>
        </View>
      ))}
    </GlassSurface>
  );

  const usesLedger = signingAccounts.some(
    ([, resolution]) => resolution.method === 'ledger'
  );
  const usesAirgap = signingAccounts.some(
    ([, resolution]) => resolution.method === 'airgap'
  );
  const signingMethod = usesLedger
    ? 'Ledger'
    : usesAirgap
      ? 'QR code'
      : authState.biometricEnabled
        ? biometricLabel
        : 'PIN';
  const signWithLabel =
    authState.hasPin === false && !usesLedger && !usesAirgap
      ? 'Sign'
      : `Sign with ${signingMethod}`;
  const signLabel = submitting
    ? SUBMITTING_LABEL
    : requiresReviewUnlock || (grantValid && grantUnspent)
      ? 'Sign'
      : signWithLabel;
  // The longest label this review can show. Only an in-app one submits.
  const longestSignLabel =
    !walletConnect && SUBMITTING_LABEL.length > signWithLabel.length
      ? SUBMITTING_LABEL
      : signWithLabel;
  const shortLabelShown = signLabel !== longestSignLabel;
  // Every label stops growing at the same size, from the longest word of any
  // label this review can show, so the text keeps its size when it changes.
  const signLabelMultiplier = enlarged
    ? wordFitMultiplier(
        walletConnect ? signWithLabel : `${signWithLabel} ${SUBMITTING_LABEL}`,
        16,
        // Less the bar's padding (16) and the button's margin (8) and
        // padding (8), on each side.
        columnWidth - 64
      )
    : undefined;

  const requesterHost = walletConnect
    ? dappHost(walletConnect.dapp)
    : undefined;
  const summary = signingSummary(
    parsedTransactions,
    networkInfo.currency,
    assetParams,
    requesterHost
  );

  return (
    <ColumnSafeArea
      onTouchStart={() => reviewGrant.touch(requestKey)}
      style={[styles.container, tabBar.aboveBar]}
      edges={tabBar.safeEdges}
    >
      <UniversalHeader
        title={title}
        onAccountSelectorPress={() => {}}
        showAccountSelector={false}
        rightAction={
          // The network the request is bound to, which may not be active yet
          boundNetworkId ? (
            <NetworkBadge networkId={boundNetworkId} compact />
          ) : undefined
        }
      />
      {walletConnect && <WalletConnectPrivacyGuard />}

      {!canReview ? (
        <LockedRequestGate
          requestKey={requestKey}
          dapp={walletConnect?.dapp}
          network={networkInfo.name}
          biometricEnabled={authState.biometricEnabled}
          onReject={handleReject}
        />
      ) : liveNetworkGate ? (
        // The request's network isn't active. This row is the only place the
        // switch happens; the review content renders once it has finished.
        <NetworkSwitchPrompt
          gate={liveNetworkGate}
          switchLabel="Switch and review"
          cancelLabel="Reject"
          onSwitch={handleSwitchNetwork}
          onCancel={handleReject}
          switching={switchingNetwork}
        />
      ) : (
        <>
          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {!!verifiedDomain && (
              <NoticeSurface tone="success" style={styles.verifiedRow}>
                <Ionicons
                  name="checkmark-circle"
                  size={14}
                  color={theme.colors.success}
                />
                <Text style={styles.verifiedText}>
                  {`Domain verified: ${verifiedDomain}`}
                </Text>
              </NoticeSurface>
            )}
            {walletConnect && (
              <DappVerifyNotice
                action="sign"
                verdict={verdict}
                claimedUrl={claimedUrl}
                acknowledged={scamAcknowledged}
                onToggleAcknowledged={() =>
                  setScamAcknowledgedKey(scamAcknowledged ? null : requestKey)
                }
              />
            )}
            {walletConnect && (
              <GlassSurface level={2} style={styles.networkContainer}>
                <Text style={styles.sectionTitle}>Requested by</Text>
                <Text style={styles.networkName}>
                  {safeDappText(walletConnect.dapp?.name) || 'Unknown dApp'}
                </Text>
                <Text style={styles.networkCurrency}>{requesterHost}</Text>
                {/* The unverified notice (v1) above says the same itself. */}
                {verdict.kind !== 'verified' &&
                  verdict.kind !== 'unverified' && (
                    <Text style={styles.requesterDisclaimer}>
                      The name and address are what the site says about itself.
                    </Text>
                  )}
              </GlassSurface>
            )}
            {walletConnect?.ref && (
              <RequestAgeLabel requestRef={walletConnect.ref} />
            )}
            {networkInfo.known ? (
              <GlassSurface level={2} style={styles.networkContainer}>
                <View style={styles.networkHeader}>
                  <Ionicons
                    name="globe"
                    size={20}
                    color={theme.colors.primary}
                  />
                  <Text style={styles.networkTitle}>Network</Text>
                </View>
                <Text style={styles.networkName}>{networkInfo.name}</Text>
                <Text style={styles.networkCurrency}>
                  Currency: {networkInfo.currency}
                </Text>
              </GlassSurface>
            ) : (
              <NoticeSurface
                tone="warning"
                style={styles.networkWarningContainer}
              >
                <View style={styles.networkHeader}>
                  <Ionicons
                    name="alert-circle"
                    size={20}
                    color={theme.colors.warning}
                  />
                  <Text style={styles.networkWarningTitle}>
                    Unrecognized network
                  </Text>
                </View>
                <Text style={styles.networkWarningText}>
                  This wallet cannot identify the network these transactions
                  target ({String(networkInfo.name)}). Amounts and fees are
                  shown without a currency. Do not approve unless you know
                  exactly what you are signing.
                </Text>
              </NoticeSurface>
            )}

            {renderTransactionSummary()}

            {renderPostQuantumFees()}

            {hasDanger && (
              <TransactionDangerBanner
                dangers={dangerList}
                acknowledged={dangerAcknowledged}
                onToggleAcknowledged={() => setDangerAcknowledged((v) => !v)}
              />
            )}

            {renderSigners()}

            <NoticeSurface tone="warning" style={styles.warningContainer}>
              <Ionicons name="warning" size={24} color={theme.colors.warning} />
              <Text style={styles.warningText}>
                Carefully review all transaction details before signing. This
                action cannot be undone.
              </Text>
            </NoticeSurface>
          </ScrollView>

          <View style={[styles.buttonContainer, buttonRow.row]}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityState={{ disabled: submitting }}
              style={[
                styles.button,
                buttonRow.button,
                enlarged && styles.buttonEnlarged,
                styles.rejectButton,
                submitting && styles.buttonDisabled,
              ]}
              onPress={handleReject}
              disabled={submitting}
            >
              <Text style={styles.rejectButtonText}>Reject</Text>
            </TouchableOpacity>

            <HoldToApproveButton
              icon={null}
              accessibilityLabel={signLabel}
              accessibilityState={{ disabled: signDisabled, busy: submitting }}
              style={[
                styles.button,
                buttonRow.button,
                enlarged && styles.buttonEnlarged,
                styles.approveButton,
                signDisabled && styles.buttonDisabled,
              ]}
              onConfirm={handleApprove}
              holdKey={walletConnect?.requestKey ?? transactions}
              disabled={signDisabled}
            >
              {enlarged ? (
                // The longest label keeps its place while another one shows:
                // otherwise, when an unlocked review lapses or a signed group
                // is being sent, the bar could reflow and put Sign where
                // Reject was. Both texts stay mounted: the end of a touch is
                // lost with the view it began on, and the label can change
                // while the finger still holds the button.
                <>
                  <Text
                    aria-hidden={shortLabelShown || undefined}
                    style={[
                      styles.approveButtonText,
                      shortLabelShown && styles.hiddenLabel,
                    ]}
                    maxFontSizeMultiplier={signLabelMultiplier}
                  >
                    {longestSignLabel}
                  </Text>
                  <View style={styles.labelOverlay}>
                    <Text
                      style={styles.approveButtonText}
                      maxFontSizeMultiplier={signLabelMultiplier}
                    >
                      {shortLabelShown ? signLabel : ''}
                    </Text>
                  </View>
                </>
              ) : (
                <Text
                  style={styles.approveButtonText}
                  maxFontSizeMultiplier={signLabelMultiplier}
                >
                  {signLabel}
                </Text>
              )}
            </HoldToApproveButton>
          </View>
        </>
      )}
      <UnifiedTransactionAuthModal
        visible={showAuthModal}
        controller={authController}
        request={currentRequest}
        onComplete={handleAuthComplete}
        onCancel={() => {
          if (handlingOutcome.current) return;
          reviewGrant.leave(requestKey);
          endSittingState();
          authController.clearUserCancellation();
          if (walletConnect && authController.hasEnteredSigner())
            void endRequest('declined');
        }}
        title="Sign Transaction"
        message={canReview ? summary : ''}
        biometricOnOpen={
          !requiresReviewUnlock &&
          !usesLedger &&
          !usesAirgap &&
          authState.biometricEnabled
        }
      />
    </ColumnSafeArea>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background,
    },
    scrollView: {
      flex: 1,
      padding: 16,
    },
    scrollContent: {
      paddingBottom: theme.spacing.xl + 96,
    },
    verifiedRow: {
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 12,
    },
    verifiedText: {
      fontSize: 12,
      color: theme.colors.textMuted,
      marginLeft: 4,
    },
    networkContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 16,
    },
    networkWarningContainer: {
      borderRadius: theme.borderRadius.lg,
      padding: 16,
      marginBottom: 16,
    },
    networkWarningTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: theme.colors.warning,
      marginLeft: 8,
    },
    networkWarningText: {
      fontSize: 14,
      color: theme.colors.warning,
      lineHeight: 20,
    },
    networkHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
    },
    bannerTitle: {
      flex: 1,
    },
    feeBlockedContainer: {
      borderRadius: theme.borderRadius.lg,
      padding: 16,
      marginBottom: 16,
    },
    feeBlockedTitle: {
      flex: 1,
      fontSize: 16,
      fontWeight: '700',
      color: theme.colors.error,
      marginLeft: 8,
    },
    feeBlockedText: {
      fontSize: 14,
      color: theme.colors.error,
      lineHeight: 20,
    },
    networkTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginLeft: 8,
    },
    networkName: {
      fontSize: 18,
      fontWeight: '700',
      color: theme.colors.secondary,
      marginBottom: 4,
    },
    networkCurrency: {
      fontSize: 14,
      color: theme.colors.textMuted,
    },
    requesterDisclaimer: {
      marginTop: 8,
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    summaryContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 16,
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 12,
    },
    transactionItem: {
      borderRadius: theme.borderRadius.lg,
      padding: 12,
      marginBottom: 12,
    },
    transactionTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.secondary,
      marginBottom: 8,
    },
    detailRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginBottom: 4,
    },
    detailLabel: {
      fontSize: 12,
      color: theme.colors.textMuted,
      flex: 1,
    },
    detailValue: {
      fontSize: 12,
      color: theme.colors.text,
      fontWeight: '500',
      flex: 2,
      textAlign: 'right',
    },
    adjustedFeeValue: {
      flex: 2,
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      alignItems: 'center',
    },
    adjustedFeeText: {
      fontSize: 12,
      color: theme.colors.text,
      fontWeight: '500',
      textAlign: 'right',
    },
    adjustedBadge: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.colors.warning,
      textTransform: 'uppercase',
      marginLeft: 6,
    },
    requestedFee: {
      fontSize: 12,
      color: theme.colors.textMuted,
      textAlign: 'right',
      marginBottom: 4,
    },
    signerRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      marginTop: 8,
    },
    signerSigning: {
      flex: 1,
      fontSize: 12,
      color: theme.colors.text,
      marginLeft: 6,
    },
    signerNotice: {
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.sm,
    },
    signerDeclined: {
      flex: 1,
      fontSize: 12,
      color: theme.colors.textMuted,
      marginLeft: 6,
    },
    signerPending: {
      flex: 1,
      fontSize: 12,
      color: theme.colors.textMuted,
      marginLeft: 6,
    },
    retryButton: {
      minHeight: 44,
      justifyContent: 'center',
      alignSelf: 'flex-start',
      marginTop: 12,
      paddingHorizontal: 16,
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    retryButtonText: {
      fontSize: 13,
      fontWeight: '600',
      color: theme.colors.secondary,
    },
    accountContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 16,
    },
    selectedAccount: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 8,
    },
    accountColor: {
      width: 12,
      height: 12,
      borderRadius: 6,
      marginRight: 12,
    },
    accountInfo: {
      flex: 1,
    },
    accountLabel: {
      fontSize: 14,
      fontWeight: '500',
      color: theme.colors.text,
      marginBottom: 2,
    },
    accountAddress: {
      fontSize: 12,
      color: theme.colors.textMuted,
    },
    accountType: {
      fontSize: 11,
      color: theme.colors.primary,
      textTransform: 'uppercase',
    },
    warningContainer: {
      flexDirection: 'row',
      borderRadius: theme.borderRadius.lg,
      padding: 16,
      marginBottom: 16,
    },
    warningText: {
      flex: 1,
      fontSize: 14,
      color: theme.colors.warning,
      marginLeft: 12,
      lineHeight: 20,
    },
    buttonContainer: {
      flexDirection: 'row',
      rowGap: 8,
      padding: 16,
      paddingTop: 8,
      backgroundColor: theme.glassLevels[3].fill,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    button: {
      minHeight: 48,
      borderRadius: theme.borderRadius.lg,
      justifyContent: 'center',
      alignItems: 'center',
      marginHorizontal: 8,
    },
    buttonEnlarged: {
      paddingVertical: 8,
      paddingHorizontal: 8,
    },
    rejectButton: {
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
    rejectButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    approveButton: {
      flexDirection: 'column',
      ...theme.glowShadows.sm,
    },
    buttonDisabled: {
      opacity: 0.5,
    },
    approveButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
      textAlign: 'center',
    },
    hiddenLabel: {
      opacity: 0,
    },
    labelOverlay: {
      ...StyleSheet.absoluteFill,
      justifyContent: 'center',
      alignItems: 'center',
    },
  });
