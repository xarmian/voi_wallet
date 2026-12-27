import {
  TabBarForm,
  TabBarKeyboardSpacer,
  useTabBarLayout,
} from '@/components/navigation/TabBarInsets';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { GlassButton } from '@/components/common/GlassButton';
import WholeWordText from '@/components/common/WholeWordText';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { NFTBackground } from '@/components/common/NFTBackground';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRoute, useNavigation, RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@/components/common/Ionicons';
import type {
  MainTabParamList,
  SettingsStackParamList,
} from '@/navigation/AppNavigator';
import { useWalletStore } from '@/store/walletStore';
import {
  AccountMetadata,
  AccountType,
  LedgerAccountMetadata,
  RemoteSignerAccountMetadata,
  LedgerSigningInfo,
} from '@/types/wallet';
import { TransactionService } from '@/services/transactions';
import { MultiAccountWalletService } from '@/services/wallet';
import rekeyManager from '@/services/wallet/rekeyManager';
import { formatAddress } from '@/utils/address';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import AccountAvatar from '@/components/account/AccountAvatar';
import UnifiedTransactionAuthModal from '@/components/UnifiedTransactionAuthModal';
import { useTransactionAuthController } from '@/services/auth/transactionAuthController';
import { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import RekeyToLedger from '@/components/ledger/RekeyToLedger';
import AirgapVerificationFlow from '@/components/rekey/AirgapVerificationFlow';
import RekeyToPostQuantum, {
  POST_QUANTUM_UPGRADE_CONFIRM_COPY,
} from '@/components/rekey/RekeyToPostQuantum';
import { useTheme } from '@/contexts/ThemeContext';
import { clearCachedKey } from '@/services/messaging/keyDerivation';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { getNetworkConfig } from '@/services/network/config';
import { NetworkService, type RekeyInfo } from '@/services/network';
import { useCurrentNetwork } from '@/store/networkStore';
import type { NetworkId } from '@/types/network';
import { redactError } from '@/utils/logRedaction';
import {
  PENDING_TRANSACTION_ALERT,
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import { useOwnKeyAccounts } from '@/hooks/useOwnKeyAccounts';
import {
  filterOwnKeyAccounts,
  filterUsableOwnKeyAccounts,
  findFalconSigner,
  isOwnKeyType,
  OwnKeyAccount,
} from '@/services/wallet/ownKeyCustody';
import {
  postQuantumRepairCandidate,
  restorePostQuantumSigner,
} from '@/services/wallet/postQuantumUpgrade';
import { useFalconReadyState } from '@/hooks/useFalconReadyState';
import { useIsSignerMode } from '@/store/remoteSignerStore';
import { startFalconSelfTest } from '@/services/secure/falcon/falconReady';
import { useAuth } from '@/contexts/AuthContext';
import {
  isPostQuantumRecord,
  POST_QUANTUM_REKEY_COPY,
} from '@/services/secure/falcon/postQuantum';
import { useChatKeyOffer } from './useChatKeyOffer';

type RekeyAccountScreenRouteProp = RouteProp<
  SettingsStackParamList,
  'RekeyAccount'
>;
type RekeyAccountScreenNavigationProp = NativeStackNavigationProp<
  SettingsStackParamList,
  'RekeyAccount'
>;

interface RekeyAccountParams {
  accountId: string;
}

type RekeyFlow = 'standard' | 'ledger' | 'reverse' | 'airgap' | 'postquantum';

/** The source account's rekey state on the active network. */
type RekeyLookup =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'loaded'; info: RekeyInfo };

const NO_ACCOUNTS: AccountMetadata[] = [];

function rekeyAuthMessage(request: UnifiedTransactionRequest | null): string {
  const fallback = 'Authenticate to confirm the rekey transaction';
  if (!request?.rekeyParams) return fallback;

  const { fromAddress, rekeyToAddress, postQuantumUpgrade } =
    request.rekeyParams;
  const from = formatAddress(fromAddress);
  if (request.type === 'rekey_reverse') {
    return `Authenticate to remove the rekey from ${from}`;
  }
  if (postQuantumUpgrade) {
    return `Authenticate to upgrade ${from} to a post-quantum key`;
  }
  return rekeyToAddress
    ? `Authenticate to rekey ${from} to ${formatAddress(rekeyToAddress)}`
    : fallback;
}

export default function RekeyAccountScreen() {
  const tabBar = useTabBarLayout();
  const route = useRoute<RekeyAccountScreenRouteProp>();
  const navigation = useNavigation<RekeyAccountScreenNavigationProp>();
  const params = route.params as RekeyAccountParams;
  const { theme } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();

  const wallet = useWalletStore((state) => state.wallet);
  const loadAccountBalance = useWalletStore(
    (state) => state.loadAccountBalance
  );
  // Rekeys are on the active network: the screen has no network of its own.
  const networkId = useCurrentNetwork();
  const networkName = getNetworkConfig(networkId).name;
  const [rekeyFlow, setRekeyFlow] = useState<RekeyFlow>('standard');
  const [pickedStandardAccount, setSelectedStandardAccount] =
    useState<OwnKeyAccount | null>(null);
  const [selectedLedgerAccount, setSelectedLedgerAccount] =
    useState<LedgerAccountMetadata | null>(null);
  const [selectedAirgapAccount, setSelectedAirgapAccount] =
    useState<RemoteSignerAccountMetadata | null>(null);
  const [isLedgerReady, setIsLedgerReady] = useState(false);
  const [isValidating, setIsValidating] = useState(false);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [currentRequest, setCurrentRequest] =
    useState<UnifiedTransactionRequest | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  // The lookup belongs to the network, address and attempt it ran for; a
  // re-run for the same ones (a flow change) keeps the last answer meanwhile.
  const [lookupRound, setLookupRound] = useState(0);
  const [lookupResult, setLookupResult] = useState<{
    key: string;
    lookup: RekeyLookup;
  } | null>(null);
  // Airgap verification state
  const [showVerificationFlow, setShowVerificationFlow] = useState(false);
  const [airgapVerifiedFor, setAirgapVerifiedFor] = useState<{
    networkId: NetworkId;
    address: string;
  } | null>(null);

  // Use the unified auth controller
  const authController = useTransactionAuthController();

  const sourceAccount = wallet?.accounts.find(
    (acc) => acc.id === params.accountId
  );
  // A software controller is an account whose own key this device holds, a
  // retained REKEYED key included. A software target, or the source when a
  // rekey is removed, receives authority for good, so its key must also read
  // and belong to it (holdsUsableOwnKey). Both are null until the first probe
  // resolves. (TASK-425 U3.)
  // A key read fails while the vault is locked, so unlocking re-probes.
  const { authState } = useAuth();
  const unlocked = authState.isAuthenticated && !authState.isLocked;
  const accounts = wallet?.accounts ?? NO_ACCOUNTS;
  const ownKeyAccounts = useOwnKeyAccounts(
    accounts,
    filterOwnKeyAccounts,
    unlocked
  );
  const usableOwnKeyAccounts = useOwnKeyAccounts(
    accounts,
    filterUsableOwnKeyAccounts,
    unlocked
  );
  const custodyLoading =
    ownKeyAccounts === null || usableOwnKeyAccounts === null;
  const standardAccounts = useMemo(
    () =>
      usableOwnKeyAccounts?.filter((acc) => acc.id !== params.accountId) ??
      null,
    [usableOwnKeyAccounts, params.accountId]
  );
  // A pick that a later custody probe drops is no longer selected, so the
  // proceed button and validation follow the current answer.
  const selectedStandardAccount =
    standardAccounts?.find((acc) => acc.id === pickedStandardAccount?.id) ??
    null;
  const ledgerAccounts = useMemo(
    () =>
      (wallet?.accounts.filter((acc) => acc.type === AccountType.LEDGER) ??
        []) as LedgerAccountMetadata[],
    [wallet?.accounts]
  );
  const airgapAccounts = useMemo(
    () =>
      (wallet?.accounts.filter(
        (acc) =>
          acc.type === AccountType.REMOTE_SIGNER && acc.id !== params.accountId
      ) ?? []) as RemoteSignerAccountMetadata[],
    [wallet?.accounts, params.accountId]
  );

  const lookupKey = `${networkId}:${sourceAccount?.address}:${lookupRound}`;
  const lookup: RekeyLookup =
    lookupResult?.key === lookupKey
      ? lookupResult.lookup
      : { state: 'loading' };
  const retryLookup = () => setLookupRound((round) => round + 1);
  // Only a loaded, available answer says anything about the rekey. A failed
  // or unavailable one is unknown: no rekey flow is offered on it.
  const rekeyInfo =
    lookup.state === 'loaded' && lookup.info.unavailable !== true
      ? lookup.info
      : null;
  const rekeyStatusKnown = rekeyInfo !== null;
  const isSourceRekeyed = rekeyInfo?.isRekeyed === true;
  const networkAuthAddress = rekeyInfo?.authAddress;

  // For reverse rekey, we need:
  // 1. The auth address (current controller) in our wallet to sign the rekey transaction
  // 2. The source account itself in our wallet to ensure we can control it after reverting
  const authSignerAccount =
    isSourceRekeyed && networkAuthAddress
      ? (wallet?.accounts.find(
          (acc) =>
            acc.address.toUpperCase() === networkAuthAddress.toUpperCase() &&
            (acc.type === AccountType.LEDGER ||
              acc.type === AccountType.REMOTE_SIGNER)
        ) ??
        ownKeyAccounts?.find(
          (acc) =>
            acc.address.toUpperCase() === networkAuthAddress.toUpperCase()
        ) ??
        // A post-quantum key signs the removal (with its 3x fee); the
        // account's own key must still be usable (sourceSignsAfterwards).
        findFalconSigner(networkAuthAddress, accounts))
      : undefined;

  // Removing the rekey hands authority back to the source's own key, so the
  // source must sign as itself afterwards (TASK-425 U3 review).
  const sourceSignsAfterwards =
    !!sourceAccount &&
    (sourceAccount.type === AccountType.LEDGER ||
      sourceAccount.type === AccountType.REMOTE_SIGNER ||
      !!usableOwnKeyAccounts?.some((acc) => acc.id === sourceAccount.id));

  // We can reverse rekey if we hold the auth signer AND the source's own key
  const canReverseRekey = !!authSignerAccount && sourceSignsAfterwards;

  // The post-quantum upgrade and repair both read the network, so they are
  // never offered in signer mode, the offline device. The wallet may still
  // hold a post-quantum account there; a hint points to Wallet Mode instead.
  // Elsewhere they need a device that passed the Falcon self-test, started
  // here on mount (it runs when the app is idle, once per process). The
  // upgrade is for an account whose own key is usable and that isn't rekeyed
  // on this network.
  const isSignerMode = useIsSignerMode();
  const falconState = useFalconReadyState();
  useEffect(() => {
    if (!isSignerMode) void startFalconSelfTest();
  }, [isSignerMode]);
  const postQuantumOffered = !isSignerMode && falconState === 'ready';
  const sourceKeyUsable =
    !!sourceAccount &&
    isOwnKeyType(sourceAccount) &&
    !!usableOwnKeyAccounts?.some((acc) => acc.id === sourceAccount.id);
  const canUpgrade =
    postQuantumOffered &&
    sourceKeyUsable &&
    rekeyStatusKnown &&
    !isSourceRekeyed;
  // Read from the start, for when the rekey is done.
  const chatKeyOffer = useChatKeyOffer(sourceAccount, networkId);

  // Repair: rekeyed here to an address that may be the post-quantum key this
  // account's own phrase derives, and that no record holds, or that one
  // post-quantum record (whose key may be missing) or one watch account
  // holds. One Falcon keygen, run only once the cheaper checks pass. The
  // answer belongs to the address, network and record kind it was checked for,
  // and to the restore attempt it came before: a restore, failed or not, can
  // leave the wallet changed in ways the kind doesn't show, so it is checked
  // again.
  const [repairRound, setRepairRound] = useState(0);
  const recordsAtAuth = networkAuthAddress
    ? accounts.filter(
        (acc) => acc.address.toUpperCase() === networkAuthAddress.toUpperCase()
      )
    : [];
  const repairKind: 'missing' | 'falcon' | 'watch' | null =
    recordsAtAuth.length === 0
      ? 'missing'
      : recordsAtAuth.length > 1
        ? null
        : recordsAtAuth[0].type === AccountType.FALCON
          ? 'falcon'
          : recordsAtAuth[0].type === AccountType.WATCH
            ? 'watch'
            : null;
  // Signer mode's hint (no keygen there): a post-quantum record that names
  // another account as its source is never this account's key, as the repair
  // check also finds.
  const authRecord = recordsAtAuth[0];
  const signerHintApplies =
    repairKind !== null &&
    !(
      authRecord?.type === AccountType.FALCON &&
      authRecord.derivedFrom &&
      authRecord.derivedFrom.address !== sourceAccount?.address
    );
  const repairCheck =
    postQuantumOffered &&
    sourceKeyUsable &&
    isSourceRekeyed &&
    !!networkAuthAddress &&
    repairKind !== null
      ? `${networkId}:${networkAuthAddress}:${repairKind}:${repairRound}`
      : null;
  const [repairAnswer, setRepairAnswer] = useState<{
    key: string;
    offer: boolean;
  } | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  // Keyed on primitives, not the account object: every wallet-store write
  // makes a new one, and each run reads the key and runs a keygen.
  const sourceId = sourceAccount?.id;
  const sourceAddress = sourceAccount?.address;
  useEffect(() => {
    if (!repairCheck || !sourceId || !sourceAddress || !networkAuthAddress) {
      return;
    }
    const account = useWalletStore
      .getState()
      .wallet?.accounts.find(
        (acc) => acc.id === sourceId && acc.address === sourceAddress
      );
    if (!account) return;
    let cancelled = false;
    void postQuantumRepairCandidate(account, networkAuthAddress).then(
      (offer) => {
        if (!cancelled) setRepairAnswer({ key: repairCheck, offer });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [repairCheck, sourceId, sourceAddress, networkAuthAddress]);
  const showRepair =
    !!repairCheck &&
    repairAnswer?.key === repairCheck &&
    repairAnswer.offer &&
    !!networkAuthAddress;

  const isReverseFlow = rekeyFlow === 'reverse';
  const isLedgerFlow = rekeyFlow === 'ledger';
  const isAirgapFlow = rekeyFlow === 'airgap';
  const isPostQuantumFlow = rekeyFlow === 'postquantum';
  const reversingToAirgap =
    isReverseFlow && sourceAccount?.type === AccountType.REMOTE_SIGNER;
  const verificationTarget = reversingToAirgap
    ? sourceAccount
    : isAirgapFlow
      ? selectedAirgapAccount
      : null;
  const airgapVerified =
    airgapVerifiedFor?.networkId === networkId &&
    airgapVerifiedFor.address === verificationTarget?.address;
  const needsAirgapVerification =
    (isAirgapFlow || reversingToAirgap) && !airgapVerified;
  // The upgrade has no target to pick: it makes its own.
  const hasTargetSelection =
    rekeyFlow === 'standard'
      ? !!selectedStandardAccount
      : rekeyFlow === 'ledger'
        ? !!selectedLedgerAccount
        : rekeyFlow === 'airgap'
          ? !!selectedAirgapAccount
          : rekeyFlow === 'postquantum'
            ? canUpgrade
            : true;
  const isProceedDisabled =
    !rekeyStatusKnown ||
    (rekeyFlow !== 'reverse' && !hasTargetSelection) ||
    // Custody can drop after the reverse flow was entered (TASK-425 U3).
    (rekeyFlow === 'reverse' && !canReverseRekey) ||
    validationErrors.length > 0 ||
    isValidating;
  const proceedLabel = needsAirgapVerification
    ? 'Verify Airgap Signer'
    : isReverseFlow
      ? 'Remove Rekey'
      : isLedgerFlow
        ? 'Rekey to Ledger'
        : isAirgapFlow
          ? 'Rekey to Airgap Signer'
          : isPostQuantumFlow
            ? 'Upgrade Account'
            : 'Rekey Account';

  useEffect(() => {
    return () => {
      authController.cleanup();
    };
  }, [authController]);

  // Look up the source's rekey state on the active network when the network,
  // the source account, the flow or the attempt changes.
  useEffect(() => {
    if (!sourceAccount) {
      return;
    }

    let isCancelled = false;
    const key = lookupKey;

    const fetchRekeyInfo = async () => {
      try {
        const networkService = NetworkService.getInstance(networkId);
        const info = await networkService.getAccountRekeyInfo(
          sourceAccount.address
        );

        if (!isCancelled) {
          setLookupResult({ key, lookup: { state: 'loaded', info } });

          // If we're in reverse flow but the account is not rekeyed on this network,
          // reset to standard flow
          if (rekeyFlow === 'reverse' && !info.isRekeyed) {
            setRekeyFlow('standard');
          }
          // The upgrade is only for an account known not to be rekeyed here.
          if (
            rekeyFlow === 'postquantum' &&
            (info.isRekeyed || info.unavailable)
          ) {
            setRekeyFlow('standard');
          }
        }
      } catch (error) {
        console.error('Failed to fetch rekey info:', redactError(error));
        if (!isCancelled) {
          setLookupResult({ key, lookup: { state: 'failed' } });
          // Reset to standard flow on error
          if (rekeyFlow === 'reverse' || rekeyFlow === 'postquantum') {
            setRekeyFlow('standard');
          }
        }
      }
    };

    fetchRekeyInfo();

    return () => {
      isCancelled = true;
    };
  }, [sourceAccount, networkId, rekeyFlow, lookupKey]);

  useEffect(() => {
    if (!sourceAccount || !wallet) {
      return;
    }

    // The upgrade's target doesn't exist yet: the upgrade service checks it
    // when it has made it. A validation still running from the flow before
    // was cancelled by this effect's cleanup, so its late result can't land
    // here; its isValidating is cleared, or Upgrade Account stays disabled.
    // (Entering the flow clears them too.)
    if (rekeyFlow === 'postquantum') {
      setIsValidating(false);
      setValidationErrors([]);
      return;
    }

    // For reverse rekey, we validate by rekeying back to self
    let targetAddress: string;
    if (rekeyFlow === 'reverse') {
      targetAddress = sourceAccount.address; // Rekey back to self
    } else {
      const targetAccount =
        rekeyFlow === 'ledger'
          ? selectedLedgerAccount
          : rekeyFlow === 'airgap'
            ? selectedAirgapAccount
            : selectedStandardAccount;
      if (!targetAccount) {
        setValidationErrors([]);
        return;
      }
      targetAddress = targetAccount.address;
    }

    let isCancelled = false;

    const runValidation = async () => {
      setIsValidating(true);
      try {
        const errors = await TransactionService.validateRekeyTransaction(
          sourceAccount.address,
          targetAddress,
          wallet,
          networkId
        );
        if (!isCancelled) {
          setValidationErrors(errors);
        }
      } catch (error) {
        console.error('Validation failed:', error);
        if (!isCancelled) {
          setValidationErrors(['Failed to validate rekey transaction']);
        }
      } finally {
        if (!isCancelled) {
          setIsValidating(false);
        }
      }
    };

    runValidation();

    return () => {
      isCancelled = true;
    };
  }, [
    rekeyFlow,
    selectedLedgerAccount,
    selectedStandardAccount,
    selectedAirgapAccount,
    sourceAccount,
    wallet,
    isLedgerReady,
    networkId,
    // Validation reads custody too; re-run it when a probe changes the answer.
    ownKeyAccounts,
    usableOwnKeyAccounts,
  ]);

  // Auto-select the sole Ledger / airgap target account when exactly one is
  // available (a pure UI convenience). This deliberately stays an effect rather
  // than being converted to a render-time state adjustment (TASK-247): this is
  // key-authority-adjacent code whose committed selection feeds the rekey
  // validation and submission paths, so we keep its post-commit timing exactly
  // as-is rather than perturb when the selection lands. The set-state-in-effect
  // hint is suppressed for the whole effect on purpose — the effect is correct
  // and behaviour must remain byte-identical (see TASK-247 stop-and-ask
  // boundary). It never touches rekeyManager, submission, or authority
  // resolution; it only pre-selects a target account in the UI.
  /* eslint-disable react-hooks/set-state-in-effect -- intentional: key-authority-adjacent auto-select kept in an effect to preserve exact commit timing (TASK-247). */
  useEffect(() => {
    if (
      rekeyFlow === 'ledger' &&
      !selectedLedgerAccount &&
      ledgerAccounts.length === 1
    ) {
      setSelectedLedgerAccount(ledgerAccounts[0]);
    }
    // Auto-select airgap account if only one available
    if (
      rekeyFlow === 'airgap' &&
      !selectedAirgapAccount &&
      airgapAccounts.length === 1
    ) {
      setSelectedAirgapAccount(airgapAccounts[0]);
    }
  }, [
    ledgerAccounts,
    airgapAccounts,
    rekeyFlow,
    selectedLedgerAccount,
    selectedAirgapAccount,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleStandardAccountSelect = (account: OwnKeyAccount) => {
    setSelectedStandardAccount(account);
  };

  const handleLedgerAccountSelect = (account: LedgerAccountMetadata | null) => {
    setSelectedLedgerAccount(account);
  };

  const handleAirgapAccountSelect = (account: RemoteSignerAccountMetadata) => {
    setSelectedAirgapAccount(account);
    // Reset verification when a different account is selected
    setAirgapVerifiedFor(null);
  };

  const handleLedgerStatusUpdate = useCallback(
    ({ isReady }: { info: LedgerSigningInfo | null; isReady: boolean }) => {
      setIsLedgerReady((previous) =>
        previous === isReady ? previous : isReady
      );
    },
    []
  );

  const handleProceed = () => {
    if (!sourceAccount || !rekeyStatusKnown) {
      return;
    }

    if (rekeyFlow !== 'reverse' && validationErrors.length > 0) {
      Alert.alert('Validation Errors', validationErrors.join('\n'));
      return;
    }

    if (rekeyFlow === 'reverse') {
      if (!canReverseRekey) {
        Alert.alert(
          'Cannot Remove Rekey',
          "Removing the rekey returns control to this account's own key, which is not in your wallet."
        );
        return;
      }
      if (needsAirgapVerification) {
        setShowVerificationFlow(true);
        return;
      }
      const signingNotice = reversingToAirgap
        ? 'Future transactions must be signed with your airgap signer device via QR codes.'
        : 'You will regain full control of this account.';
      Alert.alert(
        'Confirm Reverse Rekey',
        `Are you sure you want to remove the rekey from this account?\n\nThis will return signing authority back to:\n${formatAddress(sourceAccount.address)}\n\n${signingNotice}`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Remove Rekey',
            style: 'destructive',
            onPress: () => handleStartRekey(),
          },
        ]
      );
      return;
    }

    if (rekeyFlow === 'postquantum') {
      if (!canUpgrade) return;
      Alert.alert(
        'Upgrade to a post-quantum key?',
        POST_QUANTUM_UPGRADE_CONFIRM_COPY,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Upgrade', onPress: () => handleStartRekey() },
        ]
      );
      return;
    }

    const targetAccount =
      rekeyFlow === 'ledger'
        ? selectedLedgerAccount
        : rekeyFlow === 'airgap'
          ? selectedAirgapAccount
          : selectedStandardAccount;

    if (!targetAccount) {
      Alert.alert(
        'Select Account',
        rekeyFlow === 'ledger'
          ? 'Select a Ledger account to continue.'
          : rekeyFlow === 'airgap'
            ? 'Select an airgap signer account to continue.'
            : 'Select a signing account to continue.'
      );
      return;
    }

    if (needsAirgapVerification) {
      setShowVerificationFlow(true);
      return;
    }

    const deviceNotice =
      rekeyFlow === 'ledger'
        ? '\n\nAfter rekeying, future transactions must be approved with your Ledger device.'
        : rekeyFlow === 'airgap'
          ? '\n\nAfter rekeying, future transactions must be signed with your airgap signer device via QR codes.'
          : '\n\nThis action can be reversed later.';

    Alert.alert(
      'Confirm Rekey Operation',
      `Are you sure you want to rekey this account?\n\nThis will transfer signing authority from:\n${formatAddress(
        sourceAccount.address
      )}\n\nTo:\n${formatAddress(targetAccount.address)}${deviceNotice}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Continue',
          style: 'destructive',
          onPress: () => handleStartRekey(),
        },
      ]
    );
  };

  const handleReverseRekey = () => {
    const errors: string[] = [];

    if (!isSourceRekeyed) {
      errors.push('Account is not currently rekeyed');
    }

    // Still probing custody: no verdict yet, so no refusal either.
    if (custodyLoading) return;

    if (!authSignerAccount) {
      errors.push(
        repairKind === 'watch'
          ? "The account that controls this one is in this wallet only as a watch account, so it can't sign."
          : 'You do not have signing authority for this rekeyed account'
      );
    } else if (!sourceSignsAfterwards) {
      errors.push(
        "Removing the rekey returns control to this account's own key, which is not in your wallet."
      );
    }

    if (errors.length > 0) {
      Alert.alert('Cannot Remove Rekey', errors.join('\n'));
      return;
    }

    setRekeyFlow('reverse');
    setValidationErrors([]);
  };

  const handleStandardRekey = () => {
    setRekeyFlow('standard');
    setValidationErrors([]);
  };

  const handleLedgerRekey = () => {
    setRekeyFlow('ledger');
    setValidationErrors([]);
  };

  const handlePostQuantumRekey = () => {
    setRekeyFlow('postquantum');
    setValidationErrors([]);
    // A standard-flow validation may still be running; the flow change
    // cancels it, so nothing else would clear this.
    setIsValidating(false);
  };

  const handleRestorePostQuantum = () => {
    if (!sourceAccount || !showRepair || !networkAuthAddress || !repairCheck) {
      return;
    }
    const sourceId = sourceAccount.id;
    const authAddress = networkAuthAddress;
    const intro = `This account is rekeyed to ${formatAddress(authAddress)}, the post-quantum key made from its own recovery phrase`;
    const message =
      repairKind === 'falcon'
        ? `${intro}. That post-quantum account is in this wallet, but its key is missing on this device. Put the key back from this account's key?`
        : repairKind === 'watch'
          ? `${intro}, but that address is in this wallet only as a watch account. Replace it with the post-quantum key, made from this account's key?`
          : `${intro}, but that key isn't in this wallet. Add it back from this account's key?`;
    Alert.alert('Restore post-quantum key', message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Restore',
        onPress: () => {
          setIsRestoring(true);
          void restorePostQuantumSigner(sourceId, networkId, authAddress)
            .then(() => {
              // The key is back: this check's offer is spent, as is any a
              // refresh during the restore started, so it is checked again.
              setRepairAnswer(null);
              setRepairRound((round) => round + 1);
              void useWalletStore
                .getState()
                .refresh()
                .catch(() => {});
              Alert.alert(
                'Post-quantum Key Restored',
                'The post-quantum key that signs for this account is back in this wallet.'
              );
            })
            .catch((error: unknown) => {
              // A failure can leave the wallet changed (a watch account
              // removed before the key was added): show what is there now,
              // and check the offer again against it.
              void useWalletStore
                .getState()
                .refresh()
                .catch(() => {});
              setRepairRound((round) => round + 1);
              Alert.alert(
                'Restore Failed',
                error instanceof Error
                  ? error.message
                  : "The post-quantum key couldn't be restored."
              );
            })
            .finally(() => setIsRestoring(false));
        },
      },
    ]);
  };

  const handleAirgapRekey = () => {
    if (rekeyFlow === 'airgap') {
      // Already in airgap flow, don't reset state
      return;
    }
    setRekeyFlow('airgap');
    setValidationErrors([]);
    setAirgapVerifiedFor(null);
  };

  const applyLedgerMetadataUpdate = useCallback(
    async (account: AccountMetadata, ledgerAccount: LedgerAccountMetadata) => {
      if (!wallet) {
        return;
      }

      try {
        const updatedAccount = await rekeyManager.rekeyToLedger(
          account,
          ledgerAccount,
          wallet
        );

        await MultiAccountWalletService.updateAccountMetadata(updatedAccount);

        const currentState = useWalletStore.getState();
        if (currentState.wallet) {
          useWalletStore.setState({
            wallet: {
              ...currentState.wallet,
              accounts: currentState.wallet.accounts.map((candidate) =>
                candidate.id === updatedAccount.id ? updatedAccount : candidate
              ),
            },
          });
        }
      } catch (metadataError) {
        console.warn(
          'Failed to update Ledger rekey metadata immediately:',
          metadataError
        );
      }
    },
    [wallet]
  );

  const applyAirgapMetadataUpdate = useCallback(
    async (
      account: AccountMetadata,
      airgapAccount: RemoteSignerAccountMetadata
    ) => {
      if (!wallet) {
        return;
      }

      try {
        const updatedAccount = await rekeyManager.rekeyToAirgap(
          account,
          airgapAccount,
          wallet
        );

        await MultiAccountWalletService.updateAccountMetadata(updatedAccount);

        const currentState = useWalletStore.getState();
        if (currentState.wallet) {
          useWalletStore.setState({
            wallet: {
              ...currentState.wallet,
              accounts: currentState.wallet.accounts.map((candidate) =>
                candidate.id === updatedAccount.id ? updatedAccount : candidate
              ),
            },
          });
        }
      } catch (metadataError) {
        console.warn(
          'Failed to update airgap rekey metadata immediately:',
          metadataError
        );
      }
    },
    [wallet]
  );

  const handleStartRekey = () => {
    if (!sourceAccount) {
      return;
    }

    const targetAccount =
      rekeyFlow === 'ledger'
        ? selectedLedgerAccount
        : rekeyFlow === 'airgap'
          ? selectedAirgapAccount
          : selectedStandardAccount;

    // The upgrade names no target: the upgrade service makes and reads back
    // its own.
    if (rekeyFlow === 'postquantum') {
      setCurrentRequest({
        type: 'rekey',
        account: sourceAccount,
        networkId,
        rekeyParams: {
          fromAddress: sourceAccount.address,
          note: 'Upgrade to a post-quantum key',
          networkId,
          postQuantumUpgrade: { sourceAccountId: sourceAccount.id },
        },
      });
      setIsProcessing(true);
      setShowAuthModal(true);
      return;
    }

    // Create unified transaction request
    const request: UnifiedTransactionRequest = {
      type: rekeyFlow === 'reverse' ? 'rekey_reverse' : 'rekey',
      account: sourceAccount,
      networkId,
      rekeyParams: {
        fromAddress: sourceAccount.address,
        rekeyToAddress:
          rekeyFlow === 'reverse' ? undefined : targetAccount?.address,
        note:
          rekeyFlow === 'reverse'
            ? 'Remove rekey - return to self'
            : `Rekey to ${targetAccount?.label || 'account'}`,
        networkId,
      },
    };

    setCurrentRequest(request);
    // Mark the rekey as in-flight BEFORE the auth/signing modal opens. The
    // signing window is [here .. handleAuthComplete/handleAuthCancel], and the
    // guards below (network-selector `disabled`, Ledger picker `isBusy`) exist
    // to lock that window — setting it in handleAuthComplete would flip it true
    // only after signing already finished, leaving both guards inert.
    setIsProcessing(true);
    setShowAuthModal(true);
  };

  /**
   * What the rekey that just completed means for the account's chat key, if it
   * can be updated now. That takes the key that signs from here on, so a rekey
   * to a Ledger or an airgap signer offers nothing.
   */
  const chatKeyLine = (): string | undefined => {
    if (!currentRequest?.networkId || !sourceAccount) return undefined;
    const rekeyedOn = currentRequest.networkId;
    switch (rekeyFlow) {
      case 'standard':
        // Only an account whose own key is usable here can be selected.
        return selectedStandardAccount
          ? chatKeyOffer(rekeyedOn, selectedStandardAccount.address)
          : undefined;
      case 'reverse':
        return sourceKeyUsable
          ? chatKeyOffer(rekeyedOn, sourceAccount.address)
          : undefined;
      case 'postquantum':
        // The upgrade made the key, and its address, in this wallet.
        return chatKeyOffer(rekeyedOn, undefined);
      default:
        return undefined;
    }
  };

  const openChatKeyUpdate = () => {
    // The inbox is in the stack of another tab.
    const tabs =
      navigation.getParent<BottomTabNavigationProp<MainTabParamList>>();
    navigation.goBack();
    tabs?.navigate('Friends', {
      screen: 'MessagesInbox',
      initial: false,
      pop: true,
    });
  };

  const handleAuthComplete = async (success: boolean, result?: any) => {
    // Wrap the whole completion path so isProcessing is cleared on EVERY exit
    // (success, each metadata-update catch, the failure Alert, or any throw
    // between them). A permanently-true flag would wedge the screen.
    try {
      setShowAuthModal(false);
      setCurrentRequest(null);

      // The upgrade may have added the post-quantum key's account whatever
      // the outcome: re-read the wallet.
      if (rekeyFlow === 'postquantum') {
        void useWalletStore
          .getState()
          .refresh()
          .catch(() => {});
      }

      if (success && result?.transactionId) {
        if (
          result.confirmed === true &&
          currentRequest?.networkId === messagingNetworkId()
        ) {
          clearCachedKey(currentRequest.account.address);
        }

        // TASK-452: custody metadata is written only for a CONFIRMED rekey. A
        // submitted-but-unconfirmed one may never land, and signing authority
        // comes from chain state anyway (getSigningInfo reads the auth address),
        // so a rekey that lands later still signs through its new controller.
        // Keep the airgap record for QR signing on other networks. Each
        // network's signing authority comes from the chain.
        const shouldUpdateMetadata =
          result.confirmed !== false &&
          sourceAccount &&
          sourceAccount.type !== AccountType.REMOTE_SIGNER;

        // Apply Ledger metadata update if needed
        if (
          shouldUpdateMetadata &&
          rekeyFlow === 'ledger' &&
          selectedLedgerAccount
        ) {
          try {
            await applyLedgerMetadataUpdate(
              sourceAccount,
              selectedLedgerAccount
            );
          } catch (metadataError) {
            console.warn(
              'Failed to update Ledger rekey metadata:',
              metadataError
            );
          }
        }

        // Apply Airgap metadata update if needed
        if (
          shouldUpdateMetadata &&
          rekeyFlow === 'airgap' &&
          selectedAirgapAccount
        ) {
          try {
            await applyAirgapMetadataUpdate(
              sourceAccount,
              selectedAirgapAccount
            );
          } catch (metadataError) {
            console.warn(
              'Failed to update airgap rekey metadata:',
              metadataError
            );
          }
        }

        // A reverse rekey persists nothing: rekey state is per network and is
        // read from chain state, and the record keeps its own key (TASK-425 U5).

        // Refresh account data
        if (sourceAccount) {
          setTimeout(async () => {
            try {
              await loadAccountBalance(sourceAccount.id, true); // Force refresh after rekey
            } catch (refreshError) {
              console.warn('Failed to refresh account data:', refreshError);
            }
          }, 3000);
        }

        // Submitted but not confirmed: it may still land, so it is neither a
        // success nor a failure yet (TASK-447).
        if (result.confirmed === false) {
          Alert.alert(
            PENDING_TRANSACTION_ALERT.title,
            PENDING_TRANSACTION_ALERT.message,
            [{ text: 'OK', onPress: () => navigation.goBack() }]
          );
          return;
        }

        const title =
          rekeyFlow === 'reverse'
            ? 'Rekey Removed'
            : rekeyFlow === 'ledger'
              ? 'Ledger Rekey Successful'
              : rekeyFlow === 'airgap'
                ? 'Airgap Rekey Successful'
                : rekeyFlow === 'postquantum'
                  ? 'Upgrade Complete'
                  : 'Rekey Successful';

        const message =
          rekeyFlow === 'postquantum'
            ? `This account now signs with its post-quantum key on ${networkName}. Each send costs 3x the network fee.\n\nTransaction ID: ${result.transactionId.slice(0, 8)}...`
            : rekeyFlow === 'reverse'
              ? `Account rekey has been removed successfully!\n\nYou now have full control of this account again.\n\nTransaction ID: ${result.transactionId.slice(0, 8)}...`
              : rekeyFlow === 'ledger'
                ? `Account has been rekeyed to your Ledger device successfully!\n\nTransaction ID: ${result.transactionId.slice(0, 8)}...`
                : rekeyFlow === 'airgap'
                  ? `Account has been rekeyed to your airgap signer successfully!\n\nFuture transactions will require signing via QR code.\n\nTransaction ID: ${result.transactionId.slice(0, 8)}...`
                  : `Account has been rekeyed successfully!\n\nTransaction ID: ${result.transactionId.slice(0, 8)}...`;

        // The inbox says what an update means before anything is signed.
        const chatKey = result.confirmed === true ? chatKeyLine() : undefined;
        if (chatKey) {
          Alert.alert(title, `${message}\n\n${chatKey}`, [
            { text: 'Later', onPress: () => navigation.goBack() },
            { text: 'Update chat key', onPress: openChatKeyUpdate },
          ]);
          return;
        }

        Alert.alert(title, message, [
          {
            text: 'OK',
            onPress: () => navigation.goBack(),
          },
        ]);
      } else {
        const unsettled = toUnsettledTransactionAlert(result?.error);
        if (unsettled) {
          Alert.alert(unsettled.title, unsettled.message, [
            { text: 'OK', onPress: () => navigation.goBack() },
          ]);
          return;
        }

        // The modal reports failure as { error } (TASK-453): map that error, so
        // a real failure isn't shown as the generic fallback. The mapped text
        // already covers insufficient funds.
        let errorMessage = toErrorAlert(result?.error, {
          fallbackMessage: 'The rekey could not be completed.',
        }).message;

        // Only an on-chain authority rejection earns the tip, not a failed
        // biometric/PIN "authentication" (TASK-453, Codex pass A #3).
        const rawMessage =
          result?.error instanceof Error ? result.error.message : '';
        if (
          rekeyFlow === 'reverse' &&
          /should have been authorized by/.test(rawMessage)
        ) {
          errorMessage +=
            '\n\nTip: Make sure you have signing authority for this account.';
        }

        Alert.alert(
          rekeyFlow === 'reverse'
            ? 'Remove Rekey Failed'
            : rekeyFlow === 'postquantum'
              ? 'Upgrade Failed'
              : 'Rekey Failed',
          errorMessage
        );
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleAuthCancel = () => {
    // Dismissal is an exit from the in-flight window too. Clear the guard in a
    // finally so a throw from resetAfterDismiss (the modal is already hidden by
    // then) can't leave isProcessing stuck true and wedge the screen.
    try {
      setShowAuthModal(false);
      authController.resetAfterDismiss();
      setCurrentRequest(null);
    } finally {
      setIsProcessing(false);
    }
  };

  if (!sourceAccount) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={['top']}
        >
          <GlassSurface
            level={2}
            style={[
              styles.section,
              {
                margin: theme.spacing.md,
                marginVertical: 'auto',
                alignItems: 'center',
              },
            ]}
          >
            <Ionicons
              name="alert-circle"
              size={36}
              color={theme.colors.error}
              style={{
                padding: theme.spacing.sm,
                backgroundColor: theme.colors.errorLight,
                borderRadius: theme.borderRadius.lg,
              }}
            />
            <Text
              style={{
                fontSize: theme.typography.body.fontSize,
                color: theme.colors.error,
              }}
            >
              Account not found
            </Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  // This version never rekeys a post-quantum account (the signer refuses it
  // too): show why and offer no flow.
  if (isPostQuantumRecord(sourceAccount)) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={['top']}
        >
          <UniversalHeader
            title="Rekey Account"
            showBackButton
            onBackPress={() => navigation.goBack()}
            showAccountSelector={false}
            onAccountSelectorPress={() => {}}
            rightAction={<NetworkBadge networkId={networkId} compact />}
          />
          <GlassSurface
            level={2}
            style={[styles.section, { marginHorizontal: theme.spacing.md }]}
          >
            <View style={styles.noAccountsContainer}>
              <Ionicons name="warning" size={48} color={theme.colors.warning} />
              <Text
                style={[
                  styles.noAccountsText,
                  { color: theme.colors.textSecondary },
                ]}
              >
                {POST_QUANTUM_REKEY_COPY}
              </Text>
            </View>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  return (
    <NFTBackground>
      <TabBarForm>
        <UniversalHeader
          scrollY={scrollY}
          title="Rekey Account"
          subtitle={
            isReverseFlow
              ? 'Remove rekey and return control to account'
              : isLedgerFlow
                ? 'Transfer signing authority to a Ledger account'
                : isPostQuantumFlow
                  ? "Sign with a post-quantum key from this account's phrase"
                  : 'Transfer signing authority to another account'
          }
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
          // Every flow (standard, Ledger, airgap, reverse, post-quantum) runs
          // on this network.
          rightAction={<NetworkBadge networkId={networkId} compact />}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.content}
          showsVerticalScrollIndicator={false}
        >
          {/* Source Account */}
          <GlassSurface level={2} style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
              Account to {isReverseFlow ? 'Remove Rekey From' : 'Rekey'}
            </Text>
            <View style={styles.accountCard}>
              <AccountAvatar address={sourceAccount.address} size={40} />
              <View style={styles.accountInfo}>
                <Text
                  style={[styles.accountName, { color: theme.colors.text }]}
                >
                  {sourceAccount.label || 'Account'}
                </Text>
                <Text
                  style={[
                    styles.accountAddress,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  {formatAddress(sourceAccount.address)}
                </Text>
                {lookup.state === 'loading' ? (
                  <View style={styles.rekeyStatusContainer}>
                    <ActivityIndicator
                      size="small"
                      color={theme.colors.primary}
                    />
                    <Text
                      style={[
                        styles.rekeyStatusText,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      Checking rekey status...
                    </Text>
                  </View>
                ) : !rekeyStatusKnown ? (
                  <>
                    <View style={styles.rekeyStatusContainer}>
                      <Ionicons
                        name="alert-circle"
                        size={14}
                        color={theme.colors.warning}
                      />
                      <Text
                        style={[
                          styles.rekeyStatusNote,
                          { color: theme.colors.textSecondary },
                        ]}
                      >
                        {`Couldn't check rekey status on ${networkName}`}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={[
                        styles.repairButton,
                        {
                          borderColor: theme.colors.primary,
                          backgroundColor: theme.colors.primaryLight,
                        },
                      ]}
                      onPress={retryLookup}
                      accessibilityRole="button"
                    >
                      <Ionicons
                        name="refresh"
                        size={16}
                        color={theme.colors.primary}
                      />
                      <Text
                        style={[
                          styles.repairButtonText,
                          { color: theme.colors.primaryDark },
                        ]}
                      >
                        Retry
                      </Text>
                    </TouchableOpacity>
                  </>
                ) : isSourceRekeyed && networkAuthAddress ? (
                  <View style={styles.rekeyStatusContainer}>
                    <Ionicons
                      name={canReverseRekey ? 'key' : 'lock-closed'}
                      size={14}
                      color={
                        canReverseRekey
                          ? theme.colors.success
                          : theme.colors.warning
                      }
                    />
                    <Text
                      style={[
                        styles.rekeyStatusText,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      Currently rekeyed to: {formatAddress(networkAuthAddress)}
                    </Text>
                  </View>
                ) : null}
                {/* The same records the repair checks (signerHintApplies): none,
                  one post-quantum record (its key may be missing; signer mode
                  doesn't probe it) or one watch account. Signer mode runs no
                  keygen, so the hint can't know the repair applies: it says
                  when it does. */}
                {isSignerMode &&
                  sourceKeyUsable &&
                  isSourceRekeyed &&
                  !!networkAuthAddress &&
                  signerHintApplies && (
                    <Text
                      testID="signer-mode-pq-hint"
                      style={[
                        styles.signerModeHint,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      If this is the account&apos;s own post-quantum key and
                      it&apos;s missing, Wallet Mode can restore it.
                    </Text>
                  )}
                {showRepair && rekeyStatusKnown ? (
                  <TouchableOpacity
                    style={[
                      styles.repairButton,
                      {
                        borderColor: theme.colors.primary,
                        backgroundColor: theme.colors.primaryLight,
                      },
                      isRestoring && { opacity: 0.6 },
                    ]}
                    onPress={handleRestorePostQuantum}
                    disabled={isRestoring || isProcessing}
                    accessibilityRole="button"
                  >
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={16}
                      color={theme.colors.primary}
                    />
                    <Text
                      style={[
                        styles.repairButtonText,
                        { color: theme.colors.primaryDark },
                      ]}
                    >
                      Restore post-quantum key
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          </GlassSurface>

          {/* Rekey Method Selection. Every rekey flow, here and below, waits
            for a known rekey status. */}
          {rekeyStatusKnown && (
            <GlassSurface level={2} style={styles.section}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Rekey Method
              </Text>
              <View style={styles.rekeyTypeContainer}>
                <TouchableOpacity
                  style={[
                    styles.rekeyTypeOption,
                    { borderColor: theme.colors.border, borderTopWidth: 0 },
                    rekeyFlow === 'standard' && {
                      borderWidth: 1,
                      borderRadius: theme.borderRadius.md,
                      borderColor: theme.colors.primary,
                      backgroundColor: theme.colors.primaryLight,
                    },
                  ]}
                  onPress={handleStandardRekey}
                  disabled={isProcessing}
                >
                  <Ionicons
                    name="swap-horizontal"
                    size={20}
                    color={
                      rekeyFlow === 'standard'
                        ? theme.colors.primaryDark
                        : theme.colors.textSecondary
                    }
                  />
                  <Text
                    style={[
                      styles.rekeyTypeText,
                      {
                        color:
                          rekeyFlow === 'standard'
                            ? theme.colors.primaryDark
                            : theme.colors.textSecondary,
                      },
                    ]}
                  >
                    Rekey to Wallet Account
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.rekeyTypeOption,
                    { borderColor: theme.colors.border },
                    rekeyFlow === 'ledger' && {
                      borderWidth: 1,
                      borderRadius: theme.borderRadius.md,
                      borderColor: theme.colors.primary,
                      backgroundColor: theme.colors.primaryLight,
                    },
                  ]}
                  onPress={handleLedgerRekey}
                  disabled={isProcessing}
                >
                  <Ionicons
                    name="hardware-chip-outline"
                    size={20}
                    color={
                      rekeyFlow === 'ledger'
                        ? theme.colors.primaryDark
                        : theme.colors.textSecondary
                    }
                  />
                  <Text
                    style={[
                      styles.rekeyTypeText,
                      {
                        color:
                          rekeyFlow === 'ledger'
                            ? theme.colors.primaryDark
                            : theme.colors.textSecondary,
                      },
                    ]}
                  >
                    Rekey to Ledger Device
                  </Text>
                </TouchableOpacity>

                {airgapAccounts.length > 0 && (
                  <TouchableOpacity
                    style={[
                      styles.rekeyTypeOption,
                      { borderColor: theme.colors.border },
                      rekeyFlow === 'airgap' && {
                        borderWidth: 1,
                        borderRadius: theme.borderRadius.md,
                        borderColor: theme.colors.primary,
                        backgroundColor: theme.colors.primaryLight,
                      },
                    ]}
                    onPress={handleAirgapRekey}
                    disabled={isProcessing}
                  >
                    <Ionicons
                      name="phone-portrait-outline"
                      size={20}
                      color={
                        rekeyFlow === 'airgap'
                          ? theme.colors.primaryDark
                          : theme.colors.textSecondary
                      }
                    />
                    <Text
                      style={[
                        styles.rekeyTypeText,
                        {
                          color:
                            rekeyFlow === 'airgap'
                              ? theme.colors.primaryDark
                              : theme.colors.textSecondary,
                        },
                      ]}
                    >
                      Rekey to Airgap Signer
                    </Text>
                  </TouchableOpacity>
                )}

                {canUpgrade ? (
                  <TouchableOpacity
                    style={[
                      styles.rekeyTypeOption,
                      { borderColor: theme.colors.border },
                      rekeyFlow === 'postquantum' && {
                        borderWidth: 1,
                        borderRadius: theme.borderRadius.md,
                        borderColor: theme.colors.primary,
                        backgroundColor: theme.colors.primaryLight,
                      },
                    ]}
                    onPress={handlePostQuantumRekey}
                    disabled={isProcessing}
                  >
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={20}
                      color={
                        rekeyFlow === 'postquantum'
                          ? theme.colors.primaryDark
                          : theme.colors.textSecondary
                      }
                    />
                    <Text
                      style={[
                        styles.rekeyTypeText,
                        {
                          color:
                            rekeyFlow === 'postquantum'
                              ? theme.colors.primaryDark
                              : theme.colors.textSecondary,
                        },
                      ]}
                    >
                      Upgrade to Post-quantum Key
                    </Text>
                  </TouchableOpacity>
                ) : null}

                {isSourceRekeyed ? (
                  <TouchableOpacity
                    style={[
                      styles.rekeyTypeOption,
                      { borderColor: theme.colors.border },
                      rekeyFlow === 'reverse' && {
                        borderWidth: 1,
                        borderRadius: theme.borderRadius.md,
                        borderColor: theme.colors.primary,
                        backgroundColor: theme.colors.primaryLight,
                      },
                    ]}
                    onPress={handleReverseRekey}
                    disabled={isProcessing}
                  >
                    <Ionicons
                      name="return-up-back"
                      size={20}
                      color={
                        rekeyFlow === 'reverse'
                          ? theme.colors.primaryDark
                          : theme.colors.textSecondary
                      }
                    />
                    <Text
                      style={[
                        styles.rekeyTypeText,
                        {
                          color:
                            rekeyFlow === 'reverse'
                              ? theme.colors.primaryDark
                              : theme.colors.textSecondary,
                        },
                      ]}
                    >
                      Remove Rekey (Return to Self)
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </GlassSurface>
          )}

          {rekeyStatusKnown && rekeyFlow === 'standard' && (
            <GlassSurface level={2} style={styles.section}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Select New Signing Account
              </Text>
              <Text
                style={[
                  styles.sectionSubtitle,
                  { color: theme.colors.textSecondary },
                ]}
              >
                Choose which account in your wallet will have signing authority
              </Text>

              {standardAccounts === null ? (
                <ActivityIndicator color={theme.colors.primary} />
              ) : standardAccounts.length === 0 ? (
                <View style={styles.noAccountsContainer}>
                  <Ionicons
                    name="warning"
                    size={48}
                    color={theme.colors.warning}
                  />
                  <Text
                    style={[
                      styles.noAccountsText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    No other accounts with a key in this wallet are available
                    for rekeying
                  </Text>
                </View>
              ) : (
                standardAccounts.map((account) => (
                  <TouchableOpacity
                    key={account.id}
                    style={[
                      styles.targetAccountCard,
                      { borderColor: theme.colors.border },
                      selectedStandardAccount?.id === account.id && {
                        borderWidth: 1,
                        borderRadius: theme.borderRadius.md,
                        borderColor: theme.colors.success,
                        backgroundColor: theme.colors.successLight,
                      },
                    ]}
                    onPress={() => handleStandardAccountSelect(account)}
                  >
                    <AccountAvatar address={account.address} size={36} />
                    <View style={styles.accountInfo}>
                      <Text
                        style={[
                          styles.targetAccountName,
                          { color: theme.colors.text },
                        ]}
                      >
                        {account.label || 'Account'}
                      </Text>
                      <Text
                        style={[
                          styles.targetAccountAddress,
                          { color: theme.colors.textSecondary },
                        ]}
                      >
                        {formatAddress(account.address)}
                      </Text>
                    </View>
                    {selectedStandardAccount?.id === account.id && (
                      <Ionicons
                        name="checkmark-circle"
                        size={24}
                        color={theme.colors.success}
                      />
                    )}
                  </TouchableOpacity>
                ))
              )}
            </GlassSurface>
          )}

          {rekeyStatusKnown && rekeyFlow === 'ledger' && (
            <View style={styles.embeddedSection}>
              <RekeyToLedger
                ledgerAccounts={ledgerAccounts}
                selectedAccountId={selectedLedgerAccount?.id ?? null}
                onSelectAccount={handleLedgerAccountSelect}
                onStatusUpdate={handleLedgerStatusUpdate}
                onImportLedgerAccounts={() =>
                  navigation
                    .getParent()
                    ?.navigate('LedgerAccountImport' as never)
                }
                isBusy={isProcessing}
              />
            </View>
          )}

          {rekeyStatusKnown && isPostQuantumFlow && (
            <View style={styles.embeddedSection}>
              <RekeyToPostQuantum networkName={networkName} />
            </View>
          )}

          {/* Airgap Signer Selection */}
          {rekeyStatusKnown && rekeyFlow === 'airgap' && (
            <GlassSurface level={2} style={styles.section}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Select Airgap Signer
              </Text>
              <Text
                style={[
                  styles.sectionSubtitle,
                  { color: theme.colors.textSecondary },
                ]}
              >
                Choose which airgap signer device will have signing authority
              </Text>

              {airgapAccounts.length === 0 ? (
                <View style={styles.noAccountsContainer}>
                  <Ionicons
                    name="phone-portrait-outline"
                    size={48}
                    color={theme.colors.warning}
                  />
                  <Text
                    style={[
                      styles.noAccountsText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    No airgap signer accounts available. Import an airgap signer
                    first.
                  </Text>
                </View>
              ) : (
                airgapAccounts.map((account) => (
                  <TouchableOpacity
                    key={account.id}
                    style={[
                      styles.targetAccountCard,
                      { borderColor: theme.colors.border },
                      selectedAirgapAccount?.id === account.id && {
                        borderWidth: 1,
                        borderRadius: theme.borderRadius.md,
                        borderColor: airgapVerified
                          ? theme.colors.success
                          : theme.colors.primary,
                        backgroundColor: airgapVerified
                          ? theme.colors.successLight
                          : theme.colors.primaryLight,
                      },
                    ]}
                    onPress={() => handleAirgapAccountSelect(account)}
                  >
                    <AccountAvatar address={account.address} size={36} />
                    <View style={styles.accountInfo}>
                      <Text
                        style={[
                          styles.targetAccountName,
                          { color: theme.colors.text },
                        ]}
                      >
                        {account.label ||
                          account.signerDeviceName ||
                          'Airgap Signer'}
                      </Text>
                      <Text
                        style={[
                          styles.targetAccountAddress,
                          { color: theme.colors.textSecondary },
                        ]}
                      >
                        {formatAddress(account.address)}
                      </Text>
                    </View>
                    {selectedAirgapAccount?.id === account.id &&
                      airgapVerified && (
                        <Ionicons
                          name="checkmark-circle"
                          size={24}
                          color={theme.colors.success}
                        />
                      )}
                  </TouchableOpacity>
                ))
              )}

              {/* Verified success message */}
              {selectedAirgapAccount && airgapVerified && (
                <NoticeSurface
                  tone="success"
                  style={[styles.reverseRekeyInfo, { marginTop: 12 }]}
                >
                  <Ionicons
                    name="checkmark-circle"
                    size={20}
                    color={theme.colors.success}
                  />
                  <Text
                    style={[
                      styles.reverseRekeyInfoText,
                      { color: theme.colors.success },
                    ]}
                  >
                    Device verified! You can now proceed with the rekey.
                  </Text>
                </NoticeSurface>
              )}
            </GlassSurface>
          )}

          {/* Reverse Rekey Explanation */}
          {rekeyStatusKnown && isReverseFlow && (
            <GlassSurface level={2} style={styles.section}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Remove Rekey
              </Text>
              <View
                style={[
                  styles.reverseRekeyInfo,
                  { backgroundColor: theme.colors.infoLight },
                ]}
              >
                <Ionicons
                  name="information-circle"
                  size={20}
                  color={theme.colors.info}
                />
                <Text
                  style={[
                    styles.reverseRekeyInfoText,
                    { color: theme.colors.info },
                  ]}
                >
                  {reversingToAirgap
                    ? airgapVerified
                      ? 'Device verified! After you remove the rekey, transactions are signed with your airgap signer device via QR codes.'
                      : 'This returns signing authority to your airgap signer device. First verify that it can still sign for this account.'
                    : 'This will remove the current rekey and return full signing authority back to the account itself. You will regain complete control without needing another account to sign transactions.'}
                </Text>
              </View>
            </GlassSurface>
          )}

          {/* Validation Results (the upgrade's target doesn't exist yet) */}
          {rekeyStatusKnown && hasTargetSelection && !isPostQuantumFlow && (
            <GlassSurface level={2} style={styles.section}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Validation
              </Text>
              {isValidating ? (
                <View
                  style={[
                    styles.validationLoading,
                    { backgroundColor: theme.colors.infoLight },
                  ]}
                >
                  <ActivityIndicator
                    size="small"
                    color={theme.colors.primary}
                  />
                  <Text
                    style={[
                      styles.validationText,
                      { color: theme.colors.primaryDark },
                    ]}
                  >
                    Validating rekey transaction...
                  </Text>
                </View>
              ) : validationErrors.length > 0 ? (
                <NoticeSurface tone="error" style={styles.validationErrors}>
                  {validationErrors.map((error, index) => (
                    <View key={index} style={styles.errorRow}>
                      <Ionicons
                        name="close-circle"
                        size={16}
                        color={theme.colors.error}
                      />
                      <Text
                        style={[
                          styles.errorText,
                          { color: theme.colors.error },
                        ]}
                      >
                        {error}
                      </Text>
                    </View>
                  ))}
                </NoticeSurface>
              ) : (
                <NoticeSurface tone="success" style={styles.validationSuccess}>
                  <Ionicons
                    name="checkmark-circle"
                    size={16}
                    color={theme.colors.success}
                  />
                  <Text
                    style={[
                      styles.successText,
                      { color: theme.colors.success },
                    ]}
                  >
                    {isReverseFlow
                      ? 'Ready to remove rekey'
                      : isLedgerFlow
                        ? 'Ledger device ready for rekey'
                        : 'Ready to proceed with rekey'}
                  </Text>
                </NoticeSurface>
              )}
            </GlassSurface>
          )}
          {/* Warning Section */}
          <NoticeSurface tone="warning" style={styles.warningSection}>
            <View style={styles.warningHeader}>
              <Ionicons name="warning" size={20} color={theme.colors.warning} />
              <Text
                style={[styles.warningTitle, { color: theme.colors.warning }]}
              >
                Important Notes
              </Text>
            </View>
            <Text
              style={[
                styles.warningText,
                {
                  color: theme.colors.warning,
                },
              ]}
            >
              {isReverseFlow
                ? '• This will remove the current rekey and return control to the original account\n• You will regain full signing authority\n• The account address will remain the same\n• This action can be undone by rekeying again later'
                : isPostQuantumFlow
                  ? "• The account address and its recovery phrase stay the same\n• Its post-quantum key is added to this wallet as its own account; it can't be deleted while it signs for this one\n• You can remove the rekey later with Remove Rekey"
                  : isLedgerFlow
                    ? '• This will transfer signing authority to your Ledger device\n• Keep the Ledger account available to sign future transactions\n• The account address remains the same\n• You can rekey back to a wallet account later if needed'
                    : '• This will transfer signing authority to the selected account\n• The account address will remain the same\n• You can reverse this operation later if needed\n• Both accounts must remain in your wallet for full functionality'}
            </Text>
          </NoticeSurface>
        </Animated.ScrollView>

        {/* Action Buttons */}
        <View
          style={[
            styles.buttonContainer,
            {
              backgroundColor: theme.colors.modalBackground,
              borderWidth: 1,
              borderColor: theme.glassLevels[3].border,
            },
          ]}
        >
          <GlassButton
            label="Cancel"
            variant="secondary"
            style={styles.cancelButton}
            onPress={() => navigation.goBack()}
          />

          <View
            style={[
              styles.proceedFrame,
              isProceedDisabled && {
                backgroundColor: theme.colors.surface,
                borderWidth: 1,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <TouchableOpacity
              style={[
                styles.proceedButton,
                { backgroundColor: theme.colors.error },
                isProceedDisabled && { backgroundColor: theme.colors.disabled },
              ]}
              onPress={handleProceed}
              disabled={isProceedDisabled}
            >
              <WholeWordText
                style={[
                  styles.proceedButtonText,
                  {
                    color: isProceedDisabled
                      ? theme.colors.textMuted
                      : theme.colors.onError,
                  },
                ]}
              >
                {proceedLabel}
              </WholeWordText>
            </TouchableOpacity>
          </View>
        </View>

        <TabBarKeyboardSpacer />

        {/* Auth Modal */}
        <UnifiedTransactionAuthModal
          visible={showAuthModal}
          controller={authController}
          request={currentRequest}
          onComplete={handleAuthComplete}
          onCancel={handleAuthCancel}
          title="Confirm Rekey"
          biometricOnOpen={authState.biometricEnabled}
          message={rekeyAuthMessage(currentRequest)}
        />

        {/* Airgap Verification Flow Modal */}
        {showVerificationFlow && verificationTarget && (
          <AirgapVerificationFlow
            key={`${networkId}:${verificationTarget.address}`}
            targetAccount={verificationTarget}
            networkId={networkId}
            onVerificationSuccess={() => {
              setAirgapVerifiedFor({
                networkId,
                address: verificationTarget.address,
              });
              setShowVerificationFlow(false);
              // Don't auto-proceed - let user see the updated state and click proceed button
              // This allows them to see any validation errors first
            }}
            onVerificationFailure={(error) => {
              Alert.alert('Verification Failed', error);
              setShowVerificationFlow(false);
            }}
            onCancel={() => setShowVerificationFlow(false)}
          />
        )}
      </TabBarForm>
    </NFTBackground>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    flex: 1,
    paddingHorizontal: 16,
  },
  embeddedSection: { marginBottom: 16 },
  section: { padding: 16, borderRadius: 20, marginBottom: 16 },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 8,
  },
  sectionSubtitle: {
    fontSize: 16,
    marginBottom: 16,
  },
  accountCard: {
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  accountInfo: {
    flex: 1,
    marginLeft: 12,
  },
  accountName: {
    fontSize: 16,
    fontWeight: '500',
  },
  accountAddress: {
    fontSize: 16,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  targetAccountCard: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingVertical: 14,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  targetAccountName: {
    fontSize: 16,
    fontWeight: '500',
  },
  targetAccountAddress: {
    fontSize: 16,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  noAccountsContainer: { paddingVertical: 12, alignItems: 'center' },
  noAccountsText: {
    fontSize: 16,
    textAlign: 'center',
    marginTop: 12,
  },
  validationLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderRadius: 8,
  },
  validationText: { flexShrink: 1, fontSize: 16, marginLeft: 8 },
  validationErrors: {
    padding: 16,
    borderRadius: 8,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  errorText: {
    fontSize: 16,
    marginLeft: 8,
    flex: 1,
  },
  validationSuccess: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderRadius: 8,
  },
  successText: { flexShrink: 1, fontSize: 16, marginLeft: 8 },
  warningSection: {
    borderRadius: 20,
    padding: 16,
    marginBottom: 16,
  },
  warningHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  warningTitle: {
    fontSize: 16,
    fontWeight: '600',
    marginLeft: 8,
  },
  warningText: {
    fontSize: 16,
    lineHeight: 24,
  },
  buttonContainer: {
    flexWrap: 'wrap',
    alignItems: 'center',
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 12,
  },
  cancelButton: { flexGrow: 1, flexBasis: 100 },
  proceedFrame: { flexBasis: 165, flexGrow: 2, borderRadius: 16 },
  proceedButton: {
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: 16,
    alignItems: 'center',
  },

  proceedButtonText: { textAlign: 'center', fontSize: 16, fontWeight: '600' },
  rekeyStatusContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 6,
  },
  rekeyStatusText: {
    flexShrink: 1,
    fontSize: 16,
    marginLeft: 6,
    fontFamily: 'monospace',
  },
  // A sentence, not an address: the body font, wrapping inside the card.
  rekeyStatusNote: {
    fontSize: 16,
    marginLeft: 6,
    flexShrink: 1,
  },
  // Lines up under the status text: its 14px icon plus that text's margin.
  signerModeHint: {
    fontSize: 16,
    marginLeft: 20,
    marginTop: 4,
  },
  rekeyTypeContainer: { gap: 0 },
  rekeyTypeOption: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingVertical: 14,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  rekeyTypeText: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: '500',
    marginLeft: 12,
  },
  reverseRekeyInfo: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 16,
    borderRadius: 8,
  },
  reverseRekeyInfoText: {
    fontSize: 16,
    marginLeft: 12,
    flex: 1,
    lineHeight: 24,
  },
  verificationBadge: {
    marginLeft: 8,
  },
  repairButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  repairButtonText: { flexShrink: 1, fontSize: 16, fontWeight: '600' },
  verificationNeeded: {
    fontSize: 16,
    fontWeight: '600',
  },
});
