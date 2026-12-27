import { NFTBackground } from '@/components/common/NFTBackground';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import type { ReviewBinding } from '@/services/walletconnect/reviewBinding';
import React, {
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  AppState,
} from 'react-native';
import { Image } from 'expo-image';
import { redactError } from '@/utils/logRedaction';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import {
  proposalRefFor,
  v1ProposalRefFor,
} from '@/services/walletconnect/requestRefs';
import RequestAgeLabel from '@/components/walletconnect/RequestAgeLabel';
import DappVerifyNotice from '@/components/walletconnect/DappVerifyNotice';
import { NetworkChoice } from '@/components/network/NetworkChoice';
import {
  V1_VERDICT,
  verifyVerdict,
} from '@/services/walletconnect/verifyContext';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';

import {
  WalletConnectService,
  SessionProposal,
  WalletConnectRestartRequiredError,
  WalletConnectUnsupportedChainError,
} from '@/services/walletconnect';
import { describeClose } from '@/services/walletconnect/resultCopy';
import { safeDappText, stripDappText } from '@/utils/signingSummary';
import { v1ProposalChains } from '@/services/walletconnect/v1/config';
import { WalletConnectV1Connections } from '@/services/walletconnect/v1';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountMetadata } from '@/types/wallet';
import UniversalHeader from '@/components/common/UniversalHeader';
import {
  algorandNamespaceChains,
  getChainDataByChainId,
  getNetworkByChainId,
  getProposalChains,
  isProposalUnofferable,
  resolveProposalEligibility,
} from '@/services/walletconnect/utils';
import { useExperimentalStore } from '@/store/experimentalStore';
import AccountSelectionItem from '@/components/walletconnect/AccountSelectionItem';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import { useEnlargedText, WRAPPED_ROW_ITEM } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import { useAuth } from '@/contexts/AuthContext';
import {
  reviewGrant,
  walletConnectProposalKey,
} from '@/services/auth/reviewGrant';
import { AppLockSignal } from '@/services/secure/appLockState';
import LockedRequestGate from '@/components/walletconnect/LockedRequestGate';
import {
  useAppSwitcherProtection,
  useSecureScreen,
} from '@/hooks/useSecureScreen';
import {
  POST_QUANTUM_DAPP_WARNING_BODY,
  POST_QUANTUM_DAPP_WARNING_TITLE,
  postQuantumProposalNote,
} from '@/services/secure/falcon/postQuantum';
import {
  acknowledgePostQuantumDappWarning,
  isPostQuantumDappWarningAcknowledged,
} from '@/services/walletconnect/postQuantumDappWarning';

const COULD_NOT_CONNECT = "Couldn't connect";

/**
 * The wallet's name for a chain it identifies, otherwise the chain id itself,
 * which the dApp wrote, so it is shown as safe text.
 */
function chainLabel(chainId: string): string {
  return (
    getChainDataByChainId(chainId)?.name ||
    safeDappText(chainId) ||
    'Unknown Network'
  );
}

/**
 * How a connection that failed before it went through reads as the result.
 * Fixed copy only: a library's error text never reaches the person.
 */
function connectFailure(error: unknown): { title: string; message?: string } {
  if (error instanceof WalletConnectUnsupportedChainError)
    return describeClose('unsupported-chain', 'proposal');
  if (error instanceof WalletConnectRestartRequiredError)
    return { title: COULD_NOT_CONNECT, message: error.message };
  if (error instanceof Error && error.message.includes('No signable accounts'))
    return {
      title: COULD_NOT_CONNECT,
      message:
        'None of the selected accounts can connect on the networks this dApp asked for. Nothing was shared with it.',
    };
  return {
    title: COULD_NOT_CONNECT,
    message: 'The connection could not be completed. Try again in the dApp.',
  };
}

/** What the host hands a connect review: a v2 proposal, or a v1 session request. */
export interface ConnectParams {
  proposal: any;
  version?: number;
  sessionRequest?: any;
}

export function ConnectReview({
  params,
  binding,
}: {
  params: ConnectParams | undefined;
  binding: ReviewBinding;
}) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const scoped = binding.nav;

  // Check for v1 or v2 proposal
  const proposal = params?.proposal as SessionProposal | undefined;
  const version = params?.version as number | undefined;
  const v1SessionRequest = params?.sessionRequest;

  // Determine which version we're handling
  const isV1 = version === 1 || !!v1SessionRequest;
  const hasV1Request = !!v1SessionRequest;
  const v1ProposalId = v1SessionRequest?.id;
  const v1Topic = v1SessionRequest?.topic;
  // The networks a v1 request is offered: the one it states, or every one the
  // wallet serves over v1 when it states none, for the person to pick from.
  const v1RequestedChainId = v1SessionRequest?.chainId;
  const v1Chains = useMemo(
    () =>
      hasV1Request
        ? v1ProposalChains(v1RequestedChainId).map(({ chainId }) => chainId)
        : [],
    [hasV1Request, v1RequestedChainId]
  );
  const choosesNetwork = v1Chains.length > 1;
  // A proposal for networks the wallet doesn't offer is refused on load and
  // its review is never drawn.
  const unofferable = isV1
    ? hasV1Request && v1Chains.length === 0
    : !!proposal &&
      isProposalUnofferable(
        proposal,
        useExperimentalStore.getState().allowUnsupportedNetworks
      );

  const coordinator = RequestCoordinator.getInstance();
  const proposalId = proposal?.id;
  const pairingTopic = proposal?.pairingTopic;
  // Equivalent route params must not replay the abandonment cleanup.
  const ref = useMemo(
    () =>
      isV1 && hasV1Request
        ? v1ProposalRefFor({ topic: v1Topic, id: v1ProposalId })
        : proposalId !== undefined && pairingTopic !== undefined
          ? proposalRefFor({ id: proposalId, pairingTopic })
          : null,
    [isV1, hasV1Request, v1Topic, v1ProposalId, proposalId, pairingTopic]
  );
  const requestKey = walletConnectProposalKey(ref?.topic ?? '', ref?.id ?? '');
  // Held with the request it was made for, as the scam acknowledgement is: two
  // sites may use the same request id, so its key names the connection too.
  const [networkPick, setNetworkPick] = useState<{
    requestKey: string;
    chainId: string;
  } | null>(null);
  const pickedChain =
    choosesNetwork && networkPick?.requestKey === requestKey
      ? (networkPick?.chainId ?? null)
      : null;
  const decidedRef = useRef(false);
  const approvingRef = useRef(false);
  // Held while the checks before Connect run. The background handler doesn't
  // read it, so backgrounding still closes the proposal during the checks.
  const checkingRef = useRef(false);
  const admittingRef = useRef(false);
  const [admitted, setAdmitted] = useState(false);

  // TASK-438: while the wallet is locked the connect screen shows only the
  // gate (dApp name and icon, URL host, requested networks; Unlock to review /
  // Reject). Accounts are not loaded, probed or mounted until the review
  // capability covers this proposal. A late proposal requires fresh authentication;
  // background, idle timeout and re-lock end its review access.
  useSecureScreen();
  useAppSwitcherProtection();
  const { authState } = useAuth();
  const requiresReviewUnlock = authState.isLocked || !authState.isAuthenticated;
  const grantValid = useSyncExternalStore(reviewGrant.subscribe, () =>
    reviewGrant.isValid(requestKey)
  );
  const [foreground, setForeground] = useState(
    AppState.currentState !== 'background' &&
      AppState.currentState !== 'inactive'
  );
  const canReview = !requiresReviewUnlock || (grantValid && foreground);

  // WalletConnect Verify's verdict on the website (v1 has no Verify).
  const claimedUrl = isV1
    ? ''
    : stripDappText(proposal?.proposer.metadata?.url);
  const verdict = isV1
    ? V1_VERDICT
    : verifyVerdict(proposal?.verify, claimedUrl);
  // The scam acknowledgement belongs to one proposal: held as that proposal's
  // id, so a different proposal starts unticked. It is never saved, and it is
  // cleared (during render, as the lock gate takes over) whenever the gate
  // replaces the review, so a review shown again starts unticked.
  const [acknowledgedProposalId, setAcknowledgedProposalId] = useState<
    number | null
  >(null);
  if (!canReview && acknowledgedProposalId !== null)
    setAcknowledgedProposalId(null);
  const scamAcknowledged =
    canReview &&
    acknowledgedProposalId !== null &&
    acknowledgedProposalId === proposal?.id;
  const scamBlocked = verdict.kind === 'scam' && !scamAcknowledged;

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
      if (state === 'background') {
        reviewGrant.revoke(true, 'background');
        if (!decidedRef.current && !approvingRef.current && ref) {
          decidedRef.current = true;
          void coordinator.settle(ref, 'background');
          binding.showResult('Request closed', 'Try again in the dApp.');
          scoped.goBack();
        }
      }
    });
    return () => subscription.remove();
  }, [coordinator, ref, scoped, binding]);

  // However the screen is left, this proposal leaves the sitting.
  // Leaving without choosing is reported by `beforeRemove` below (a navigation
  // event), not by this cleanup: an effect replay must never decline a request.
  useEffect(() => () => reviewGrant.leave(requestKey), [requestKey]);
  useEffect(
    () =>
      binding.onLeave(() => {
        reviewGrant.leave(requestKey);
        if (!decidedRef.current && ref) {
          decidedRef.current = true;
          void coordinator.settle(ref, 'abandoned');
        }
      }),
    [coordinator, ref, binding, requestKey]
  );

  useEffect(() => {
    if (!ref) return;
    return coordinator.subscribe(ref, ({ reason }) => {
      if (decidedRef.current || admittingRef.current) return;
      decidedRef.current = true;
      if (reason === 'expired' || reason === 'session-ended') {
        binding.showResult(
          'Request ended',
          reason === 'expired'
            ? 'Request expired. Try again in the dApp.'
            : 'Connection ended. Reconnect in the dApp.'
        );
        scoped.goBack();
      }
    });
  }, [coordinator, ref, scoped, binding, admitted]);

  const handleBack = () => {
    if (!decidedRef.current && ref) {
      decidedRef.current = true;
      void coordinator.settle(ref, 'abandoned');
    }
    scoped.goBack();
  };

  const [probing, setProbing] = useState(true);
  const [eligibility, setEligibility] = useState<
    Awaited<ReturnType<typeof resolveProposalEligibility>>
  >([]);
  const [approvedChains, setApprovedChains] = useState<string[]>([]);
  // One account label per requested chain, each read on its own network.
  const requestedNetworkIds = useMemo(
    () =>
      approvedChains.flatMap((chainId) => getNetworkByChainId(chainId) ?? []),
    [approvedChains]
  );
  const [isLoading, setIsLoading] = useState(false);
  const [accounts, setAccounts] = useState<AccountMetadata[]>([]);
  const [chosenAccountIds, setChosenAccountIds] = useState<Set<string>>(
    new Set()
  );
  const selectionEdited = useRef(false);
  useEffect(() => {
    selectionEdited.current = false;
  }, [requestKey]);

  // A check can temporarily hide a chosen account. Only listed accounts count.
  const selectedAccounts = accounts.filter(({ id }) =>
    chosenAccountIds.has(id)
  );
  const selectedAccountIds = new Set(selectedAccounts.map(({ id }) => id));
  const selectedEligibility = eligibility.filter(({ account }) =>
    selectedAccountIds.has(account.id)
  );
  const requiredChains =
    !isV1 && proposal
      ? algorandNamespaceChains(proposal.requiredNamespaces)
      : [];
  const missingChains = requiredChains.filter(
    (chain) =>
      !selectedEligibility.some(({ eligibleChains }) =>
        eligibleChains.includes(chain)
      )
  );

  // Whether the accounts held were loaded for the network that is picked.
  const accountsMatchPick =
    !choosesNetwork ||
    (pickedChain !== null &&
      approvedChains.length === 1 &&
      approvedChains[0] === pickedChain);

  const generation = useRef(0);
  const inFlight = useRef(false);

  useEffect(() => {
    // Only load accounts when there's actually a proposal to act on. The
    // no-proposal early return now sits below the hooks (to keep hook order
    // unconditional), so without this guard loadAccounts() — and its error
    // Alerts — would fire on the "No proposal data" screen too.
    if (!proposal && !v1SessionRequest) return;
    // TASK-438: no account read or keystore probe before review is allowed.
    if (!canReview) return;
    loadAccounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the proposal changes or review becomes allowed
  }, [proposal, v1SessionRequest, canReview]);

  const handlePickNetwork = (chainId: string) => {
    if (checkingRef.current || approvingRef.current || decidedRef.current)
      return;
    if (chainId === pickedChain) return;
    setNetworkPick({ requestKey, chainId });
    // Nothing of the earlier pick stays selected or shown while this one loads.
    selectionEdited.current = false;
    setChosenAccountIds(new Set());
    setAccounts([]);
    setEligibility([]);
    setApprovedChains([]);
    void loadAccounts(chainId);
  };

  /** A newer call drops the results of the ones still running. */
  const loadAccounts = async (picked: string | null = pickedChain) => {
    const current = ++generation.current;
    inFlight.current = true;
    setProbing(true);
    try {
      if (ref) {
        admittingRef.current = true;
        const state = await coordinator.ensureOpen(
          ref,
          isV1 ? undefined : proposal?.expiryTimestamp
        );
        admittingRef.current = false;
        if (decidedRef.current) return;
        if (state !== 'open') {
          decidedRef.current = true;
          if (state === 'expired' || state === 'handled') {
            binding.showResult(
              'Request ended',
              state === 'expired'
                ? 'Request expired. Try again in the dApp.'
                : 'Request already handled. Check the dApp before you try again.'
            );
          }
          scoped.goBack();
          return;
        }
        setAdmitted(true);
      }
      if (unofferable) {
        // Answered as unsupported chains; the result card tells the person.
        if (!decidedRef.current && ref) {
          decidedRef.current = true;
          void coordinator.settle(ref, 'unsupported-chain');
          scoped.goBack();
        }
        return;
      }
      // No account is read before the person has picked a network.
      if (choosesNetwork && picked === null) return;
      const allAccounts = await MultiAccountWalletService.getAllAccounts();
      const chains = isV1
        ? picked !== null
          ? [picked]
          : v1Chains
        : getProposalChains(
            proposal!,
            useExperimentalStore.getState().allowUnsupportedNetworks
          );
      const result = await resolveProposalEligibility(allAccounts, chains);
      if (current !== generation.current) return;
      setApprovedChains(chains);
      setEligibility(result);
      const signableAccounts = result
        .filter((entry) => entry.eligibleChains.length)
        .map((entry) => entry.account);
      setAccounts(signableAccounts);
      // Keep any edits, including ones made while the checks were running.
      if (!selectionEdited.current) {
        const eligibleIds = signableAccounts.map(({ id }) => id);
        setChosenAccountIds(
          (previous) => new Set([...previous, ...eligibleIds])
        );
      }
    } catch (error) {
      if (current !== generation.current) return;
      console.error('Failed to load accounts:', redactError(error));
      if (!decidedRef.current && ref) {
        decidedRef.current = true;
        void coordinator.settle(ref, 'load-failed');
        binding.showResult(
          "Couldn't load accounts",
          'Nothing was shared with the dApp. Try again in the dApp.'
        );
        scoped.goBack();
      }
    } finally {
      admittingRef.current = false;
      if (current === generation.current) {
        inFlight.current = false;
        setProbing(false);
      }
    }
  };

  const continueApprovalRef = useRef<
    (shown: Map<string, Set<string>>) => Promise<void>
  >(async () => {});
  /**
   * Read after an await, when this render's values may be stale: the
   * proposal closed (the app went to the background, or it was decided), or
   * the app locked and the review access has ended. AppLockSignal is written
   * synchronously on every lock transition.
   */
  const closedOrLocked = () =>
    decidedRef.current ||
    (!AppLockSignal.isUnlocked() && !reviewGrant.isValid(requestKey));
  /**
   * The checks before Connect, including the one-time post-quantum warning;
   * false when Connect stops here (the warning shown, or a check failed).
   */
  const readyToApprove = async (): Promise<boolean> => {
    // A website reported as a scam connects only once the risk is
    // acknowledged for this proposal.
    if (scamBlocked) return false;
    // The accounts shared are the ones loaded for the picked network.
    if (!accountsMatchPick || missingChains.length > 0) return false;
    // TASK-438: connecting shares account addresses, so it needs review access.
    if (requiresReviewUnlock && !reviewGrant.isValid(requestKey)) return false;
    if (accounts.length === 0) {
      Alert.alert('Error', 'No signable accounts available');
      return false;
    }

    if (selectedAccountIds.size === 0) {
      Alert.alert('Error', 'Please select at least one account to connect');
      return false;
    }

    // The one-time warning before a post-quantum account connects to a dApp,
    // shown only once Connect is tapped. Cancel sends and records nothing:
    // the proposal stays open.
    const selectsPostQuantum = selectedEligibility.some(
      (entry) => entry.postQuantumChains.length > 0
    );
    if (selectsPostQuantum && !(await isPostQuantumDappWarningAcknowledged())) {
      // The read awaited: show nothing if the proposal closed or the app
      // locked meanwhile.
      if (closedOrLocked()) return false;
      // Accounts can reload behind the warning. Continue must only share
      // the accounts and networks shown when Connect was tapped.
      const shown = new Map(
        selectedEligibility.map(({ account, eligibleChains }) => [
          account.id,
          new Set(eligibleChains),
        ])
      );
      Alert.alert(
        POST_QUANTUM_DAPP_WARNING_TITLE,
        POST_QUANTUM_DAPP_WARNING_BODY,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Continue',
            onPress: () => {
              if (decidedRef.current) return;
              void (async () => {
                await acknowledgePostQuantumDappWarning();
                await continueApprovalRef.current(shown);
              })();
            },
          },
        ]
      );
      return false;
    }
    return true;
  };

  const handleApprove = async () => {
    if (checkingRef.current || approvingRef.current) return;
    // Another network was picked and this render doesn't show it yet.
    if (choosesNetwork && inFlight.current) return;
    // Taken before the first await, so a second tap while the checks run
    // returns above; released once they finish (the warning's Cancel then
    // leaves the proposal as it was).
    checkingRef.current = true;
    let ready = false;
    try {
      ready = await readyToApprove();
    } finally {
      checkingRef.current = false;
    }
    if (!ready) return;
    // The checks may have awaited: the proposal may have closed or the app
    // locked meanwhile.
    if (closedOrLocked()) return;
    approvingRef.current = true;

    setIsLoading(true);
    let approved = false;
    // From here on leaving the app does not end the review.
    const releaseConnection = ref ? coordinator.holdConnection(ref) : undefined;
    try {
      if (!ref) return;
      let won: boolean;
      try {
        won = await coordinator.decide(ref, 'approved');
      } catch {
        Alert.alert('Error', 'Could not record your approval. Try again.');
        return;
      }
      if (!won) {
        decidedRef.current = true;
        binding.showResult(
          'Request ended',
          'Request expired. Try again in the dApp.'
        );
        scoped.goBack();
        return;
      }
      decidedRef.current = true;

      if (isV1) {
        // Handle v1 session approval
        const accountAddresses = selectedAccounts.map((acc) => acc.address);
        // The network these accounts were loaded for, and the request reviewed.
        await WalletConnectV1Connections.getInstance().approveSession(
          ref.topic,
          ref.id,
          accountAddresses,
          approvedChains[0]
        );
      } else {
        // Handle v2 session approval
        const wcService = WalletConnectService.getInstance();
        const reviewedChains = Object.fromEntries(
          selectedEligibility.map(({ account, eligibleChains }) => [
            account.id,
            eligibleChains,
          ])
        );
        await wcService.approveSession(
          proposal!,
          selectedAccounts,
          reviewedChains
        );
      }

      approved = true;

      // Leave only this Connect route; stacked requests stay. The presenting
      // surface's result says it connected.
      scoped.popOrReplace('Main');
    } catch (error) {
      console.error('Failed to approve session:', redactError(error));
      const message =
        error instanceof Error ? error.message : 'Failed to connect to dApp';
      if (
        !approved &&
        ref &&
        !(error instanceof WalletConnectUnsupportedChainError)
      ) {
        await coordinator.sendError(
          ref,
          message.includes('No signable accounts')
            ? 'unsupported-accounts'
            : 'load-failed'
        );
      }
      if (!approved) {
        const { title, message: shown } = connectFailure(error);
        binding.showResult(title, shown);
        scoped.goBack();
      } else {
        // Connected, then leaving failed: no result describes this.
        Alert.alert('Error', message);
      }
    } finally {
      releaseConnection?.();
      approvingRef.current = false;
      setIsLoading(false);
    }
  };

  useLayoutEffect(() => {
    continueApprovalRef.current = async (shown) => {
      const unchanged =
        shown.size === selectedEligibility.length &&
        selectedEligibility.every(({ account, eligibleChains }) => {
          const chains = shown.get(account.id);
          return (
            chains?.size === eligibleChains.length &&
            eligibleChains.every((chain) => chains.has(chain))
          );
        });
      if (unchanged) await handleApprove();
    };
  });

  const handleReject = async () => {
    setIsLoading(true);
    try {
      if (ref) {
        decidedRef.current = true;
        await coordinator.settle(ref, 'declined');
      }
      // If rejection fails (e.g., proposal no longer exists), just navigate back.
      // The coordinator swallows publish failures, including a closed connection.
      scoped.goBack();
    } finally {
      setIsLoading(false);
    }
  };

  const renderDAppInfo = () => {
    // Get metadata from v1 or v2 proposal
    const metadata = isV1
      ? v1SessionRequest?.peerMeta
      : proposal?.proposer.metadata;

    if (!metadata) return null;
    const dappUrl = stripDappText(metadata.url);

    return (
      <GlassSurface level={2} style={styles.dappContainer}>
        {metadata.icons && metadata.icons.length > 0 && (
          <Image
            source={{ uri: metadata.icons[0] }}
            style={styles.dappIcon}
            contentFit="cover"
            cachePolicy="memory-disk"
            placeholder={require('../../../assets/icon.png')}
          />
        )}
        <Text style={styles.dappName}>
          {safeDappText(metadata.name) || 'Unknown dApp'}
        </Text>
        <Text style={styles.dappDescription}>
          {stripDappText(metadata.description) || 'No description provided'}
        </Text>
        {/* Not shortened: a cut URL could hide its real domain. */}
        {!!dappUrl && <Text style={styles.dappUrl}>{dappUrl}</Text>}
        {verdict.kind === 'verified' && !!dappUrl && (
          <View style={styles.verifiedRow}>
            <Ionicons
              name="checkmark-circle"
              size={14}
              color={theme.colors.success}
            />
            <Text style={styles.verifiedText}>Domain verified</Text>
          </View>
        )}
      </GlassSurface>
    );
  };

  // The networks a v2 connection can include, by name; empty when none.
  const proposalNetworks = () =>
    getProposalChains(
      proposal!,
      useExperimentalStore.getState().allowUnsupportedNetworks
    )
      .map(chainLabel)
      .join(', ');

  const renderPermissions = () => {
    if (isV1) {
      // v1 has simpler permissions - just show algo_signTxn
      return (
        <GlassSurface level={2} style={styles.permissionsContainer}>
          <Text style={styles.sectionTitle}>
            Requested Permissions and Networks
          </Text>
          {!choosesNetwork && (
            <View style={styles.permissionItem}>
              <Ionicons name="link" size={16} color={theme.colors.textMuted} />
              <Text style={styles.permissionText}>
                Networks: {v1Chains.map(chainLabel).join(', ')}
              </Text>
            </View>
          )}
          <View style={styles.permissionItem}>
            <Ionicons
              name="construct"
              size={16}
              color={theme.colors.textMuted}
            />
            <Text style={styles.permissionText}>Methods: algo_signTxn</Text>
          </View>
        </GlassSurface>
      );
    }

    // v2 permissions - the networks, and all methods across namespaces
    const networks = proposalNetworks();
    const allMethods = new Set<string>();

    // Collect methods from required namespaces
    if (proposal!.requiredNamespaces) {
      Object.values(proposal!.requiredNamespaces).forEach((namespace) => {
        if (namespace.methods) {
          namespace.methods.forEach((method: string) => allMethods.add(method));
        }
      });
    }

    // Collect methods from optional namespaces
    if (proposal!.optionalNamespaces) {
      Object.values(proposal!.optionalNamespaces).forEach((namespace) => {
        if (namespace.methods) {
          namespace.methods.forEach((method: string) => allMethods.add(method));
        }
      });
    }

    const methods = Array.from(allMethods);

    return (
      <GlassSurface level={2} style={styles.permissionsContainer}>
        <Text style={styles.sectionTitle}>
          Requested Permissions and Networks
        </Text>

        {networks !== '' && (
          <View style={styles.permissionItem}>
            <Ionicons name="link" size={16} color={theme.colors.textMuted} />
            <Text style={styles.permissionText}>Networks: {networks}</Text>
          </View>
        )}

        {methods.length > 0 && (
          <View style={styles.permissionItem}>
            <Ionicons
              name="construct"
              size={16}
              color={theme.colors.textMuted}
            />
            <Text style={styles.permissionText}>
              Methods: {methods.join(', ')}
            </Text>
          </View>
        )}
      </GlassSurface>
    );
  };

  const handleToggleAccountSelection = (accountId: string) => {
    selectionEdited.current = true;
    setChosenAccountIds((prev) => {
      const newSelection = new Set(prev);
      if (newSelection.has(accountId)) {
        newSelection.delete(accountId);
      } else {
        newSelection.add(accountId);
      }
      return newSelection;
    });
  };

  const handleSelectAll = () => {
    selectionEdited.current = true;
    if (selectedAccountIds.size === accounts.length) {
      // Deselect all
      setChosenAccountIds(new Set());
    } else {
      setChosenAccountIds(
        (previous) => new Set([...previous, ...accounts.map(({ id }) => id)])
      );
    }
  };

  let selectionNotice: string | null = null;
  if (selectedAccountIds.size === 0) {
    selectionNotice = 'Please select at least one account to connect';
  } else if (!probing && missingChains.length > 0) {
    const networks = missingChains.map(chainLabel).join(', ');
    const retryCanHelp = missingChains.some((chain) => {
      const hasEligibleAccount = eligibility.some(({ eligibleChains }) =>
        eligibleChains.includes(chain)
      );
      const candidates = hasEligibleAccount ? selectedEligibility : eligibility;
      return candidates.some(({ errorChains }) => errorChains.includes(chain));
    });
    selectionNotice = retryCanHelp
      ? `This dApp requires ${networks}, and that check didn't finish. Tap Retry before you connect.`
      : `This dApp requires ${networks}, and none of the selected accounts can sign there.`;
  }

  const renderAccounts = () => (
    <GlassSurface level={2} style={styles.accountsContainer}>
      <View
        style={[
          styles.accountsHeader,
          enlarged && styles.accountsHeaderEnlarged,
        ]}
      >
        <Text style={[styles.sectionTitle, enlarged && WRAPPED_ROW_ITEM]}>
          Accounts to Connect
        </Text>
        <TouchableOpacity
          onPress={handleSelectAll}
          style={[
            styles.selectAllButton,
            enlarged && styles.selectAllButtonEnlarged,
          ]}
        >
          <Text style={styles.selectAllText}>
            {selectedAccountIds.size === accounts.length
              ? 'Deselect All'
              : 'Select All'}
          </Text>
        </TouchableOpacity>
      </View>

      {selectionNotice && (
        <NoticeSurface tone="warning" style={styles.warningBanner}>
          <Ionicons name="warning" size={16} color={theme.colors.warning} />
          <Text style={styles.warningBannerText}>{selectionNotice}</Text>
        </NoticeSurface>
      )}

      {probing && (
        <ActivityIndicator accessibilityLabel="Checking signing authority" />
      )}
      {eligibility.some((entry) => entry.errorChains.length > 0) && (
        <NoticeSurface tone="error" style={styles.authorityError}>
          <Text style={styles.permissionText}>
            {"Couldn't check signing authority for "}
            {
              eligibility.filter((entry) => entry.errorChains.length > 0).length
            }{' '}
            account(s)
          </Text>
          <TouchableOpacity
            onPress={() => {
              if (!inFlight.current) void loadAccounts();
            }}
            style={styles.selectAllButton}
            disabled={probing || isLoading}
          >
            <Text style={styles.selectAllText}>Retry</Text>
          </TouchableOpacity>
        </NoticeSurface>
      )}
      {accounts.map((account) => {
        const entry = eligibility.find((e) => e.account.id === account.id);
        const chains = entry?.eligibleChains ?? [];
        const postQuantumChains = entry?.postQuantumChains ?? [];
        return (
          <View key={account.id}>
            <AccountSelectionItem
              account={account}
              isSelected={selectedAccountIds.has(account.id)}
              onToggleSelection={handleToggleAccountSelection}
              networkIds={requestedNetworkIds}
            />
            {chains.length < approvedChains.length && (
              <Text style={styles.permissionText}>
                Only on {chains.map(chainLabel).join(', ')}
              </Text>
            )}
            {postQuantumChains.length > 0 && (
              <Text style={styles.permissionText}>
                {postQuantumProposalNote(postQuantumChains.map(chainLabel))}
              </Text>
            )}
          </View>
        );
      })}
    </GlassSurface>
  );

  if (!proposal && !v1SessionRequest) {
    return (
      <NFTBackground>
        <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
          <UniversalHeader
            title="WalletConnect"
            showBackButton
            onBackPress={() => scoped.goBack()}
          />
          <View style={[styles.scrollView, { justifyContent: 'center' }]}>
            <GlassSurface level={2} style={styles.dappContainer}>
              <Ionicons name="warning" size={32} color={theme.colors.error} />
              <Text style={[styles.sectionTitle, { marginTop: 12 }]}>
                No proposal data
              </Text>
              <Text
                style={[
                  theme.typography.body,
                  { color: theme.colors.textSecondary, textAlign: 'center' },
                ]}
              >
                Waiting for a WalletConnect session proposal...
              </Text>
            </GlassSurface>
          </View>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  // Gate display: proposal metadata only (no account or network lookups).
  const gateMetadata = isV1
    ? v1SessionRequest?.peerMeta
    : proposal?.proposer.metadata;
  const gateNetworks = (() => {
    if (isV1) return v1Chains.map(chainLabel).join(' or ') || 'Unknown';
    return proposalNetworks() || 'Unknown';
  })();

  const connectBusy = probing || isLoading;
  const connectDisabled =
    connectBusy ||
    accounts.length === 0 ||
    selectedAccountIds.size === 0 ||
    missingChains.length > 0 ||
    !accountsMatchPick ||
    scamBlocked;

  return (
    <NFTBackground>
      <SafeAreaView
        onTouchStart={() => reviewGrant.touch(requestKey)}
        style={styles.container}
        edges={['top', 'bottom']}
      >
        <UniversalHeader
          scrollY={scrollY}
          title="Connect to dApp"
          showBackButton
          onBackPress={handleBack}
        />

        {!canReview ? (
          <LockedRequestGate
            requestKey={requestKey}
            dapp={
              gateMetadata
                ? {
                    name: gateMetadata.name,
                    url: gateMetadata.url,
                    icon: gateMetadata.icons?.[0],
                  }
                : undefined
            }
            network={gateNetworks}
            biometricEnabled={authState.biometricEnabled}
            onReject={handleReject}
          />
        ) : unofferable ? null : (
          <>
            <Animated.ScrollView
              onScroll={onScroll}
              scrollEventThrottle={16}
              style={styles.scrollView}
              showsVerticalScrollIndicator={false}
            >
              {renderDAppInfo()}
              {/* First: Connect stays off until a network is chosen. */}
              {choosesNetwork && (
                <NetworkChoice
                  options={v1Chains.map((chainId) => ({
                    chainId,
                    name: chainLabel(chainId),
                  }))}
                  value={pickedChain}
                  onChange={handlePickNetwork}
                  disabled={isLoading}
                />
              )}
              <DappVerifyNotice
                verdict={verdict}
                claimedUrl={claimedUrl}
                acknowledged={scamAcknowledged}
                onToggleAcknowledged={() =>
                  setAcknowledgedProposalId(
                    scamAcknowledged ? null : (proposal?.id ?? null)
                  )
                }
              />
              {ref && <RequestAgeLabel requestRef={ref} />}
              {renderPermissions()}
              {(!choosesNetwork || pickedChain !== null) && renderAccounts()}

              <NoticeSurface tone="warning" style={styles.warningContainer}>
                <Ionicons
                  name="warning"
                  size={24}
                  color={theme.colors.warning}
                />
                <Text style={styles.warningText}>
                  Only connect to dApps you trust. Connected dApps will be able
                  to view your account addresses and request transaction
                  signatures.
                </Text>
              </NoticeSurface>
            </Animated.ScrollView>

            <View style={[styles.buttonContainer, buttonRow.row]}>
              <TouchableOpacity
                style={[
                  styles.button,
                  buttonRow.button,
                  enlarged && styles.buttonEnlarged,
                  styles.rejectButton,
                ]}
                onPress={handleReject}
                disabled={isLoading}
              >
                <Text style={styles.rejectButtonText}>Reject</Text>
              </TouchableOpacity>

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Connect"
                accessibilityState={{ disabled: connectDisabled }}
                style={[
                  styles.button,
                  buttonRow.button,
                  enlarged && styles.buttonEnlarged,
                  styles.approveButton,
                  connectDisabled && styles.approveButtonDisabled,
                ]}
                onPress={handleApprove}
                disabled={connectDisabled}
              >
                {/* The label keeps its place while hidden, so the button keeps
                  its width: otherwise a wrapped bar could reflow and put
                  Connect where Reject was just as the check finishes. */}
                <Text
                  style={[
                    styles.approveButtonText,
                    connectBusy && styles.hiddenLabel,
                  ]}
                >
                  Connect
                </Text>
                {connectBusy && (
                  <ActivityIndicator
                    style={StyleSheet.absoluteFill}
                    color={theme.colors.buttonText}
                  />
                )}
              </TouchableOpacity>
            </View>
          </>
        )}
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
      padding: 16,
    },
    dappContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: 20,
      marginBottom: 16,
      alignItems: 'center',
      ...theme.shadows.sm,
    },
    dappIcon: {
      width: 64,
      height: 64,
      borderRadius: theme.borderRadius.lg,
      marginBottom: 12,
    },
    dappName: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 8,
      textAlign: 'center',
    },
    dappDescription: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginBottom: 8,
      lineHeight: theme.typography.body.lineHeight,
    },
    dappUrl: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
      textAlign: 'center',
    },
    verifiedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 8,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.colors.successLight,
    },
    verifiedText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.success,
      marginLeft: 4,
      fontWeight: '600',
      flexShrink: 1,
    },
    permissionsContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 16,
      ...theme.shadows.sm,
    },
    sectionTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      flexShrink: 1,
    },
    namespaceContainer: {
      marginBottom: 12,
    },
    namespaceTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
      marginBottom: 8,
    },
    permissionItem: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 4,
      borderTopColor: theme.colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingTop: 10,
      marginTop: 10,
    },
    permissionText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginLeft: 8,
      flexShrink: 1,
      marginRight: 8,
      marginBottom: 4,
    },
    accountsContainer: {
      borderRadius: theme.borderRadius.xl,
      marginBottom: 16,
      ...theme.shadows.sm,
      overflow: 'hidden',
    },
    accountsHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: 16,
      paddingBottom: 8,
    },
    accountsHeaderEnlarged: {
      flexWrap: 'wrap',
    },
    selectAllButton: {
      paddingVertical: 4,
      paddingHorizontal: 8,
      minHeight: 44,
      justifyContent: 'center',
      flexShrink: 1,
    },
    // On the right when it wraps onto its own line too.
    selectAllButtonEnlarged: {
      marginLeft: 'auto',
    },
    selectAllText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
      fontWeight: '600',
      textAlign: 'center',
    },
    authorityError: {
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.sm,
      marginHorizontal: 16,
    },
    warningBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 8,
      marginHorizontal: 16,
      marginBottom: 8,
      borderRadius: theme.borderRadius.md,
    },
    warningBannerText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.warning,
      marginLeft: 6,
      flex: 1,
    },
    warningContainer: {
      flexDirection: 'row',
      borderRadius: theme.borderRadius.lg,
      padding: 16,
      marginBottom: 16,
    },
    warningText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.warning,
      marginLeft: 12,
      lineHeight: theme.typography.body.lineHeight,
    },
    buttonContainer: {
      flexDirection: 'row',
      rowGap: 8,
      paddingTop: 8,
      backgroundColor: theme.glassLevels[3].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      paddingHorizontal: 8,
      paddingBottom: 12,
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
      backgroundColor: theme.glassLevels[1].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
    rejectButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    approveButton: {
      backgroundColor: theme.colors.primary,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    approveButtonDisabled: {
      opacity: 0.5,
    },
    approveButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
      textAlign: 'center',
    },
    hiddenLabel: {
      opacity: 0,
    },
  });
