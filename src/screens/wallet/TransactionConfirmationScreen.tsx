import { useAddressLabel } from '@/hooks/useAddressLabel';
import { AddressName } from '@/components/social/AddressName';
import { safeNetworkName } from '@/utils/friendLabel';
import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassSurface } from '@/components/common/GlassSurface';
import { HoldToApproveButton } from '@/components/common/HoldToApproveButton';
import { NFTBackground } from '@/components/common/NFTBackground';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import Animated from 'react-native-reanimated';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  CommonActions,
  useRoute,
  useNavigation,
  RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Arc200TransactionService } from '@/services/transactions/arc200';
import { Arc72TransactionService } from '@/services/transactions/arc72';
import {
  isNetworkFeeRaised,
  NETWORK_FEE_RAISED,
} from '@/services/transactions/reviewedFee';
import {
  ARC200_RECONFIRM_MESSAGE,
  isArc200MbrRace,
  isArc200ExpiredGroup,
} from '@/services/transactions/arc200MbrRace';
import { useArc200Confirmation } from '@/hooks/useArc200Confirmation';
import { formatAddress } from '@/utils/address';
import { getNameProvider, type NameInfo } from '@/services/names';
import UnifiedTransactionAuthModal from '@/components/UnifiedTransactionAuthModal';
import TransactionVerification from '@/components/ledger/TransactionVerification';
import { useTransactionAuthController } from '@/services/auth/transactionAuthController';
import { useAuth } from '@/contexts/AuthContext';
import { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import { RequestNetworkNotice } from '@/components/send/RequestNetworkNotice';
import { WalletStackParamList } from '@/navigation/AppNavigator';
import { AccountMetadata } from '@/types/wallet';
import { NFTToken } from '@/types/nft';
import { NetworkId } from '@/types/network';
import {
  getNetworkConfig,
  networkWithCapability,
} from '@/services/network/config';
import { useRecipientGroup } from '@/hooks/useRecipientGroup';
import { useMessagingSession } from '@/screens/social/useMessagingSession';
import { useGroupsStore } from '@/store/groupsStore';
import { useCurrentNetwork } from '@/store/networkStore';
import { useIsMessagingEnabled } from '@/store/experimentalStore';
import { parseAmountToBaseUnits } from '@/utils/bigint';
import {
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
// Removed TransactionConfirmationCard in favor of unified TransactionVerification
import EnvoiProfileCard from '@/components/envoi/EnvoiProfileCard';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

type TransactionConfirmationScreenRouteProp = RouteProp<
  WalletStackParamList,
  'TransactionConfirmation'
>;
type TransactionConfirmationScreenNavigationProp = NativeStackNavigationProp<
  WalletStackParamList,
  'TransactionConfirmation'
>;

interface TransactionConfirmationParams {
  recipient: string;
  recipientName?: string;
  amount: string;
  assetSymbol: string;
  assetId?: number;
  assetType?: 'voi' | 'asa' | 'arc200' | 'arc72';
  contractId?: number;
  tokenId?: string;
  assetDecimals?: number;
  note?: string;
  estimatedFee: number;
  fromAccount: AccountMetadata;
  nftToken?: NFTToken;
  networkId?: string;
  requestNetworkId?: string;
  /** The asset the payment request named, when it named one. */
  requestAssetId?: number;
  assetImageUrl?: string;
}

export default function TransactionConfirmationScreen() {
  const tabBar = useTabBarLayout();
  const route = useRoute<TransactionConfirmationScreenRouteProp>();
  const navigation =
    useNavigation<TransactionConfirmationScreenNavigationProp>();
  // The local param shape intentionally diverges from the registered route type
  // (extra display fields, and `fromAccount` typed as the real `AccountMetadata`
  // rather than the legacy `WalletAccount`), so assert through `unknown`.
  const params = route.params as unknown as TransactionConfirmationParams;
  // The friend's names for the network this transaction is on.
  const label = useAddressLabel(
    params.recipient,
    params.networkId as NetworkId | undefined
  );
  const recipientName = safeNetworkName(params.recipientName);
  const isNftTransfer = params.assetType === 'arc72' || !!params.nftToken;
  const homeRoute = isNftTransfer ? 'NFTMain' : 'HomeMain';
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const currentNetwork = useCurrentNetwork();

  // Get network configuration
  const selectedNetworkId = (params.networkId as NetworkId) || currentNetwork;
  console.log(
    '[TransactionConfirmation] params.networkId:',
    params.networkId,
    'selectedNetworkId:',
    selectedNetworkId,
    'currentNetwork:',
    currentNetwork
  );
  const networkConfig = getNetworkConfig(selectedNetworkId);
  const groupsNetwork = networkWithCapability('messaging');
  const onGroupsNetwork = selectedNetworkId === groupsNetwork;
  const recipientGroup = useRecipientGroup(params.recipient);
  const groupName = recipientGroup?.name ?? 'Group chat';
  const sendingToGroup = onGroupsNetwork && !!recipientGroup;
  let caution: string | undefined;
  if (recipientGroup && groupsNetwork && !onGroupsNetwork) {
    const networkName = getNetworkConfig(groupsNetwork).name;
    caution = `This is the address of the group "${groupName}" on ${networkName}. Its members manage it only on ${networkName}, so the group may not be able to use funds sent on ${networkConfig.name}.`;
  }

  const session = useMessagingSession();
  // Groups are part of messaging, which is behind an experimental flag.
  const messagingEnabled = useIsMessagingEnabled();
  const refreshedSession = React.useRef<number | null>(null);
  useEffect(() => {
    if (
      recipientGroup ||
      !messagingEnabled ||
      session === null ||
      refreshedSession.current === session
    )
      return;
    refreshedSession.current = session;
    useGroupsStore
      .getState()
      .refresh()
      .catch(() => {});
  }, [recipientGroup, messagingEnabled, session]);

  // The last finished name lookup, tagged with the recipient and network it
  // was made for. It is shown only while those still match, so a lookup for an
  // earlier recipient or network never shows, and a new one reads as loading.
  const [profileLookup, setProfileLookup] = useState<{
    key: string;
    profile: NameInfo | null;
  } | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [currentRequest, setCurrentRequest] =
    useState<UnifiedTransactionRequest | null>(null);

  // A contract transfer is built here, so the group priced on this screen is
  // the one that is signed.
  const isPreparedGroup =
    params.assetType === 'arc200' || params.assetType === 'arc72';
  const buildTransfer = useCallback(
    (forceMbrPayment = false) => {
      if (!isPreparedGroup) return undefined;
      const transfer = {
        from: params.fromAccount.address,
        to: params.recipient.trim(),
        contractId: params.contractId!,
        note: params.note,
        networkId: selectedNetworkId,
        forceMbrPayment,
      };
      return params.assetType === 'arc72'
        ? Arc72TransactionService.buildArc72TransferGroup({
            ...transfer,
            tokenId: params.tokenId!,
          })
        : Arc200TransactionService.buildArc200TransferGroup({
            ...transfer,
            amount: parseAmountToBaseUnits(
              params.amount,
              params.assetDecimals ?? 0
            ),
          });
    },
    [params, selectedNetworkId, isPreparedGroup]
  );
  const {
    group,
    fee: builtFee,
    recover,
    buildError,
    retry,
  } = useArc200Confirmation(buildTransfer);
  const confirmationFee = isPreparedGroup ? builtFee : params.estimatedFee;

  // Use the unified auth controller
  const authController = useTransactionAuthController();
  const { authState } = useAuth();

  // Display-only: resolves the recipient's name on the send's network for the
  // header. Does NOT feed anything that is signed or confirmed (the transaction
  // is built from route params and signed via the auth controller).
  const profileKey = params.recipient
    ? `${selectedNetworkId}:${params.recipient}`
    : null;
  useEffect(() => {
    const recipient = params.recipient;
    if (!recipient || !profileKey) return;
    let cancelled = false;
    (async () => {
      let profile: NameInfo | null = null;
      try {
        const nameProvider = getNameProvider(selectedNetworkId);
        profile = (await nameProvider?.getName(recipient)) ?? null;
      } catch {
        console.error('Failed to load the recipient name');
      }
      if (!cancelled) setProfileLookup({ key: profileKey, profile });
    })();
    return () => {
      cancelled = true;
    };
  }, [params.recipient, selectedNetworkId, profileKey]);
  const envoiProfile =
    profileLookup && profileLookup.key === profileKey
      ? profileLookup.profile
      : null;
  const isLoadingProfile =
    profileKey !== null && profileLookup?.key !== profileKey;

  useEffect(() => {
    return () => {
      authController.cleanup();
    };
  }, [authController]);

  const handleConfirm = () => {
    if (isPreparedGroup && !group) return;
    // Create unified transaction request
    const decimals =
      params.assetDecimals || (params.assetId === 0 || !params.assetId ? 6 : 0);
    let amountInBaseUnits: number | bigint;
    try {
      amountInBaseUnits =
        params.assetType === 'arc72'
          ? 0
          : parseAmountToBaseUnits(params.amount, decimals);
    } catch (error) {
      // TASK-41: `parseAmountToBaseUnits` throws developer-facing text
      // ("Amount exceeds safe integer range for 6 decimals"); map it.
      const { message } = toErrorAlert(error, {
        fallbackMessage: "That amount couldn't be read.",
      });
      Alert.alert('Invalid Amount', message);
      return;
    }

    const request: UnifiedTransactionRequest = {
      type:
        params.assetType === 'arc200'
          ? 'arc200_transfer'
          : params.assetType === 'asa'
            ? 'asa_transfer'
            : params.assetType === 'arc72'
              ? 'arc72_transfer'
              : 'voi_transfer',
      account: params.fromAccount,
      transferParams: {
        preparedGroup: group,
        reviewedFee: isPreparedGroup ? undefined : params.estimatedFee,
        from: params.fromAccount.address,
        to: params.recipient.trim(),
        amount: amountInBaseUnits,
        assetId: params.assetId,
        assetType: params.assetType,
        contractId: params.contractId,
        tokenId: params.tokenId,
        note: params.note || undefined,
        networkId: selectedNetworkId,
      },
    };

    setCurrentRequest(request);
    setShowAuthModal(true);
  };

  const handleCancel = () => {
    navigation.goBack();
  };

  // Back shouldn't reopen the form for a payment that may have gone through.
  const showReceipt = (params: WalletStackParamList['TransactionResult']) => {
    navigation.dispatch((state) => {
      const home: { name: string; key?: string } = state.routes.find(
        (route) => route.name === homeRoute
      ) ?? { name: homeRoute };
      return CommonActions.reset({
        index: 1,
        routes: [home, { name: 'TransactionResult', params }],
      });
    });
  };

  const handleAuthComplete = async (success: boolean, result?: any) => {
    setShowAuthModal(false);
    setCurrentRequest(null);

    if (!success && isNetworkFeeRaised(result?.error)) {
      Alert.alert(
        'Network Fee Went Up',
        `${NETWORK_FEE_RAISED} Press Send Transaction again to see the new fee.`
      );
      navigation.goBack();
      return;
    }

    const recoveryResult =
      !success &&
      (await recover(
        result?.error ?? result,
        currentRequest?.transferParams?.preparedGroup
      ));
    if (recoveryResult) {
      if (recoveryResult === 'rebuilt')
        Alert.alert('Confirm Again', ARC200_RECONFIRM_MESSAGE);
      return;
    }

    const unsettled = success
      ? undefined
      : toUnsettledTransactionAlert(result?.error);

    if (success && result?.transactionId) {
      // Built as an intermediate object so the extra display fields carried for
      // the result screen (assetType/contractId/tokenId/homeRoute, which the
      // registered route type omits) are structurally assignable rather than
      // tripping the fresh-literal excess-property check.
      const successParams = {
        transactionId: result.transactionId,
        recipient: params.recipient,
        recipientName: getDisplayName(),
        amount: params.amount,
        assetSymbol: params.assetSymbol,
        assetId: params.assetId,
        assetType: params.assetType,
        contractId: params.contractId,
        tokenId: params.tokenId,
        fee: confirmationFee,
        isSuccess: true,
        // Pending vs confirmed: comes from the auth result when available
        // (e.g. remote-signer flow). Undefined on the standard flow, which the
        // result screen treats as confirmed success (backward-compatible).
        confirmed: result?.confirmed,
        homeRoute,
        networkId: selectedNetworkId,
      };
      showReceipt(successParams);
    } else if (unsettled) {
      // It may already have been sent: the result screen's pending state, not
      // its failure state, so nothing invites a resend (TASK-447).
      const txId = (result?.error as { txId?: unknown } | undefined)?.txId;
      const pendingParams = {
        transactionId: typeof txId === 'string' && txId ? txId : undefined,
        recipient: params.recipient,
        recipientName: getDisplayName(),
        amount: params.amount,
        assetSymbol: params.assetSymbol,
        assetId: params.assetId,
        assetType: params.assetType,
        contractId: params.contractId,
        tokenId: params.tokenId,
        fee: confirmationFee,
        isSuccess: true,
        confirmed: false,
        pendingTitle: unsettled.title,
        pendingMessage: unsettled.message,
        homeRoute,
        networkId: selectedNetworkId,
      };
      showReceipt(pendingParams);
    } else {
      // Replace this screen with error result
      // The modal reports failure as { error } (TASK-453): map that error, so a
      // real failure isn't shown as the generic fallback.
      const errorMessage = toErrorAlert(result?.error, {
        fallbackMessage: 'Transaction failed.',
      }).message;

      const errorParams = {
        recipient: params.recipient,
        recipientName: getDisplayName(),
        amount: params.amount,
        assetSymbol: params.assetSymbol,
        assetId: params.assetId,
        assetType: params.assetType,
        contractId: params.contractId,
        tokenId: params.tokenId,
        fee: confirmationFee,
        isSuccess: false,
        errorMessage,
        homeRoute,
        networkId: selectedNetworkId,
      };
      navigation.replace('TransactionResult', errorParams);
    }
  };

  const handleAuthCancel = () => {
    setShowAuthModal(false);
    setCurrentRequest(null);
  };

  // Use a profile only for the address it was resolved for.
  const recipientProfile =
    envoiProfile?.address === params.recipient &&
    safeNetworkName(envoiProfile.name)
      ? envoiProfile
      : null;

  const getDisplayName = () => {
    if (sendingToGroup) return groupName;
    if (recipientName) {
      return recipientName;
    }
    if (recipientProfile?.name) {
      return recipientProfile.name;
    }
    return formatAddress(params.recipient);
  };

  // The system authentication prompt names the recipient only by what its
  // address resolves to (its group or Envoi name) or the shortened address. A
  // name passed in with the request, such as a payment link's label, is shown
  // on this screen but never in the system prompt.
  const getPromptRecipient = () => {
    if (sendingToGroup) return groupName;
    if (recipientProfile?.name) return recipientProfile.name;
    return formatAddress(params.recipient);
  };

  const getTotalAmount = () => {
    // For ARC-72 NFT transfers, don't show a total since it's not meaningful
    if (params.assetType === 'arc72') {
      return undefined;
    }

    if (params.assetId === 0 || !params.assetId) {
      // For VOI, add fee to amount
      return (parseFloat(params.amount) + confirmationFee / 1000000).toFixed(6);
    }
    // For other assets, fee is separate
    return params.amount;
  };

  return (
    <NFTBackground>
      <SafeAreaView
        style={[styles.container, tabBar.aboveBar]}
        edges={tabBar.safeEdges}
      >
        <UniversalHeader
          scrollY={scrollY}
          title="Confirm Transaction"
          subtitle="Review transaction details before sending"
          showBackButton
          onBackPress={handleCancel}
          rightAction={<NetworkBadge networkId={selectedNetworkId} compact />}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={styles.cards}
          style={styles.content}
          showsVerticalScrollIndicator={false}
        >
          {!!buildError && (
            <ErrorStateView
              error={buildError}
              onRetry={retry}
              variant="inline"
              fallbackMessage="Unable to prepare transaction. Please retry."
            />
          )}
          {/* Recipient Profile */}
          <GlassSurface level={2} style={styles.recipient}>
            {label.kind === 'nickname' && (
              <View style={styles.nicknameTitle}>
                <AddressName
                  variant="title"
                  address={params.recipient}
                  label={label}
                  showAddress={false}
                />
              </View>
            )}
            <EnvoiProfileCard
              embedded
              address={params.recipient}
              name={recipientName}
              group={sendingToGroup ? { name: groupName } : undefined}
              caution={caution}
              envoiProfile={recipientProfile}
              showFullAddress={Boolean(
                label.kind === 'nickname' ||
                recipientProfile?.name ||
                (!sendingToGroup && recipientName)
              )}
              isLoading={isLoadingProfile}
            />
          </GlassSurface>

          {/* Unified Transaction Details + Verification */}
          <TransactionVerification
            fromAddress={params.fromAccount.address}
            signingAddress={params.fromAccount.address} // Simplified for now
            recipient={params.recipient}
            recipientLabel={getDisplayName()}
            amount={params.amount}
            assetSymbol={params.assetSymbol}
            assetId={params.assetId}
            fee={isPreparedGroup && !group ? undefined : confirmationFee}
            total={getTotalAmount()}
            note={params.note}
            networkToken={networkConfig.nativeToken}
            isVoiTransaction={
              params.assetType !== 'arc72' &&
              (params.assetId === 0 || !params.assetId)
            }
            isNftTransfer={isNftTransfer}
            nftToken={params.nftToken}
            isLedgerSigner={false} // Will be handled by auth controller
            canSign={true} // Will be validated by unified signer
            networkName={params.networkId ? networkConfig.name : undefined}
            networkColor={params.networkId ? networkConfig.color : undefined}
            assetImageUrl={params.assetImageUrl}
          />
          <RequestNetworkNotice
            confirmation
            requestNetworkId={params.requestNetworkId}
            networkId={selectedNetworkId}
            assetId={
              params.requestAssetId !== undefined &&
              params.assetId === params.requestAssetId
                ? params.assetId
                : undefined
            }
          />
        </Animated.ScrollView>

        {/* Action Buttons */}
        <View style={styles.buttonContainer}>
          <HoldToApproveButton
            accessibilityLabel="Confirm & Send"
            style={styles.confirmButton}
            onConfirm={handleConfirm}
            holdKey={params}
            disabled={isPreparedGroup && !group}
          >
            <Text style={styles.confirmButtonText}>Confirm & Send</Text>
          </HoldToApproveButton>
          <TouchableOpacity style={styles.cancelButton} onPress={handleCancel}>
            <Text style={styles.cancelButtonText}>Cancel</Text>
          </TouchableOpacity>
        </View>

        <UnifiedTransactionAuthModal
          visible={showAuthModal}
          controller={authController}
          request={currentRequest}
          onComplete={handleAuthComplete}
          formatErrorMessage={(error) =>
            group &&
            (isArc200MbrRace(error, group) ||
              isArc200ExpiredGroup(error, group))
              ? ARC200_RECONFIRM_MESSAGE
              : undefined
          }
          onCancel={handleAuthCancel}
          title="Authorize Transaction"
          biometricOnOpen={authState.biometricEnabled}
          message={`Authenticate to send ${params.amount} ${params.assetSymbol} to ${getPromptRecipient()}`}
        />
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { flex: 1 },
    content: { flex: 1 },
    cards: { padding: theme.spacing.md, gap: 12 },
    recipient: {
      borderRadius: theme.borderRadius.xl,
      paddingBottom: theme.spacing.md,
    },
    nicknameTitle: {
      paddingTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
    },
    buttonContainer: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
      backgroundColor: theme.glassLevels[3].fill,
      borderTopLeftRadius: theme.borderRadius.xl,
      borderTopRightRadius: theme.borderRadius.xl,
    },
    cancelButton: {
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    confirmButton: { padding: theme.spacing.md, ...theme.glowShadows.md },
    cancelButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.secondary,
    },
    confirmButtonText: {
      fontSize: 17,
      fontWeight: '600',
      color: theme.colors.buttonText,
      flexShrink: 1,
      textAlign: 'center',
    },
  });
