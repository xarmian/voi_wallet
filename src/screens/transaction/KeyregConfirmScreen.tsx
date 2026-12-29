import { NFTBackground } from '@/components/common/NFTBackground';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRoute, RouteProp } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import { GlassCard } from '@/components/common/GlassCard';
import { HoldToApproveButton } from '@/components/common/HoldToApproveButton';
import UniversalHeader from '@/components/common/UniversalHeader';
import UnifiedTransactionAuthModal from '@/components/UnifiedTransactionAuthModal';
import { useTransactionAuthController } from '@/services/auth/transactionAuthController';
import { useAuth } from '@/contexts/AuthContext';
import type { KeyregParams } from '@/services/transactions/keyregAppl';
import {
  isNetworkFeeRaised,
  NETWORK_FEE_RAISED,
} from '@/services/transactions/reviewedFee';
import { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import { formatAddress } from '@/utils/address';
import { useWalletStore } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import { WalletAccount } from '@/types/wallet';
import { getNetworkConfig } from '@/services/network/config';
import { useCurrentNetwork } from '@/store/networkStore';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { useRequestFee } from '@/hooks/useRequestFee';
import { decodeBase64Url } from '@/utils/arc0090Uri';
import {
  getUserFacingMessage,
  PENDING_TRANSACTION_ALERT,
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import { RootStackParamList } from '@/navigation/AppNavigator';
import { useLeaveRoute } from '@/navigation/leaveRoute';

type KeyregConfirmScreenRouteProp = RouteProp<
  RootStackParamList,
  'KeyregConfirm'
>;

/** The transaction the link asks for; undefined when a key can't be decoded. */
function readKeyregParams(
  params: RootStackParamList['KeyregConfirm'],
  networkId: NetworkId
): KeyregParams | undefined {
  const decode = (key?: string) => (key ? decodeBase64Url(key) : undefined);
  try {
    return {
      address: params.address,
      voteKey: decode(params.votekey),
      selectionKey: decode(params.selkey),
      stateProofKey: decode(params.sprfkey),
      voteFirst: params.votefst,
      voteLast: params.votelst,
      voteKeyDilution: params.votekd,
      goOffline: !params.isOnline,
      fee: params.fee,
      note: params.note,
      networkId,
    };
  } catch {
    return undefined;
  }
}

/**
 * Opened for a network that isn't active, the screen offers switch-or-reject
 * in place of its content, which renders only on the active network.
 */
export default function KeyregConfirmScreen() {
  const route = useRoute<KeyregConfirmScreenRouteProp>();
  return (
    <RouteNetworkGate
      padBottom
      networkId={route.params?.networkId}
      title="Key Registration"
      cancelLabel="Reject"
    >
      <KeyregConfirmContent />
    </RouteNetworkGate>
  );
}

function KeyregConfirmContent() {
  const route = useRoute<KeyregConfirmScreenRouteProp>();
  const params = route.params;
  const styles = useThemedStyles(createStyles);
  const confirmLabel = params.isOnline ? 'Go Online' : 'Go Offline';
  const { scrollY, onScroll } = useHeaderFrost();
  const colors = useThemeColors();

  const wallet = useWalletStore((state) => state.wallet);
  const authController = useTransactionAuthController();
  const { authState } = useAuth();

  const [showAuthModal, setShowAuthModal] = useState(false);
  const [currentRequest, setCurrentRequest] =
    useState<UnifiedTransactionRequest | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Find the account that matches the address
  const account = wallet?.accounts.find(
    (acc) => acc.address === params.address
  );

  // The active network: a route network that isn't active never gets here.
  const networkId = useCurrentNetwork();
  const networkConfig = getNetworkConfig(networkId);
  // Not built from the account object: the wallet store replaces it on every
  // refresh, which must not price again or interrupt a hold.
  const keyregParams = useMemo(
    () => readKeyregParams(params, networkId),
    [params, networkId]
  );
  const {
    fee,
    error: feeError,
    reload: reloadFee,
  } = useRequestFee(
    { keyregParams: account ? keyregParams : undefined },
    networkId
  );
  // Without the account there is no signer to price for.
  const shownFee = account ? fee : params.fee || undefined;
  // Keys that can't be decoded leave the button on, to say so.
  const disabled = !account || (fee === undefined && !!keyregParams);

  useEffect(() => {
    return () => {
      authController.cleanup();
    };
  }, [authController]);

  const handleConfirm = useCallback(() => {
    if (!account) {
      Alert.alert(
        'Account Not Found',
        `The address ${formatAddress(params.address)} is not in your wallet. You can only sign key registration transactions for accounts you control.`
      );
      return;
    }

    if (!keyregParams) {
      Alert.alert('Invalid Keys', 'Failed to decode participation keys.');
      return;
    }
    if (fee === undefined) return;

    // Create unified transaction request
    const request: UnifiedTransactionRequest = {
      type: 'keyreg',
      account: account as unknown as WalletAccount,
      keyregParams: { ...keyregParams, reviewedFee: fee },
      networkId,
    };

    setError(null);
    setCurrentRequest(request);
    setShowAuthModal(true);
  }, [account, params.address, keyregParams, fee, networkId]);

  const leave = useLeaveRoute();
  const handleCancel = useCallback(() => {
    leave();
  }, [leave]);

  const handleAuthComplete = useCallback(
    (success: boolean, result?: any) => {
      setShowAuthModal(false);

      if (!success && isNetworkFeeRaised(result?.error)) {
        Alert.alert(
          'Network Fee Went Up',
          `${NETWORK_FEE_RAISED} Check the new fee, then approve again.`
        );
        reloadFee();
        return;
      }

      // Submitted but not confirmed is not a failure, nor yet a success
      // (TASK-447): a remote-signer result says confirmed=false, a local one
      // throws TransactionPendingError.
      const unsettled =
        success && result?.transactionId && result.confirmed === false
          ? PENDING_TRANSACTION_ALERT
          : !success && result?.error
            ? toUnsettledTransactionAlert(result.error)
            : undefined;
      if (unsettled) {
        Alert.alert(unsettled.title, unsettled.message, [
          { text: 'OK', onPress: leave },
        ]);
      } else if (success && result?.transactionId) {
        Alert.alert(
          'Success',
          params.isOnline
            ? 'Your account is now registered for consensus participation.'
            : 'Your account has been taken offline from consensus participation.',
          [
            {
              text: 'OK',
              onPress: leave,
            },
          ]
        );
      } else if (!success && result?.error) {
        // TASK-41: `result.error` is whatever the signer/algod threw. Map it
        // instead of piping the raw message into the banner and the alert.
        setError(
          getUserFacingMessage(result.error, {
            fallbackMessage: "We couldn't submit this transaction.",
          })
        );
        const { message } = toErrorAlert(result.error, {
          fallbackMessage: "We couldn't submit this transaction.",
        });
        Alert.alert('Transaction Failed', message);
      }
    },
    [params.isOnline, leave, reloadFee]
  );

  // The modal has already cancelled and reset the controller. cleanup() is for
  // unmount only: it drops the listeners the still-mounted modal needs to reopen.
  const handleAuthCancel = useCallback(() => {
    setShowAuthModal(false);
  }, []);

  const renderKeyInfo = (label: string, value: string | undefined) => {
    if (!value) return null;

    // Truncate long keys for display
    const displayValue =
      value.length > 24 ? `${value.slice(0, 12)}...${value.slice(-12)}` : value;

    return (
      <View style={styles.infoRow}>
        <Text style={styles.infoLabel}>{label}</Text>
        <Text style={styles.infoValue}>{displayValue}</Text>
      </View>
    );
  };

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Key Registration"
          showBackButton
          onBackPress={handleCancel}
          onAccountSelectorPress={() => {}}
          showAccountSelector={false}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
        >
          {!!feeError && (
            <ErrorStateView
              error={feeError}
              onRetry={reloadFee}
              variant="inline"
              fallbackMessage="Unable to prepare transaction. Please retry."
              style={styles.card}
            />
          )}
          {/* Status Badge */}
          <View style={styles.statusContainer}>
            <View
              style={[
                styles.statusBadge,
                params.isOnline ? styles.onlineBadge : styles.offlineBadge,
              ]}
            >
              <Ionicons
                name={params.isOnline ? 'cloud-upload' : 'cloud-offline'}
                size={20}
                color={params.isOnline ? colors.success : colors.error}
              />
              <Text
                style={[
                  styles.statusText,
                  params.isOnline
                    ? styles.onlineStatusText
                    : styles.offlineStatusText,
                ]}
              >
                {confirmLabel}
              </Text>
            </View>
          </View>

          {/* Description */}
          <GlassCard style={styles.card}>
            <Text style={styles.description}>
              {params.isOnline
                ? 'This will register your participation keys for consensus. Your account will begin participating in block production.'
                : 'This will remove your participation keys. Your account will stop participating in consensus.'}
            </Text>
          </GlassCard>

          {/* Account Info */}
          <GlassCard style={styles.card}>
            <Text style={styles.cardTitle}>Account</Text>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Address</Text>
              <Text style={styles.infoValue}>
                {formatAddress(params.address)}
              </Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Network</Text>
              <Text style={styles.infoValue}>{networkConfig.name}</Text>
            </View>
            {!account && (
              <NoticeSurface tone="warning" style={styles.warningBanner}>
                <Ionicons name="warning" size={16} color={colors.warning} />
                <Text style={styles.warningText}>
                  This address is not in your wallet
                </Text>
              </NoticeSurface>
            )}
          </GlassCard>

          {/* Participation Keys (for online registration) */}
          {params.isOnline && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>Participation Keys</Text>
              {renderKeyInfo('Vote Key', params.votekey)}
              {renderKeyInfo('Selection Key', params.selkey)}
              {renderKeyInfo('State Proof Key', params.sprfkey)}
            </GlassCard>
          )}

          {/* Validity Period (for online registration) */}
          {params.isOnline && params.votefst && params.votelst && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>Validity Period</Text>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>First Round</Text>
                <Text style={styles.infoValue}>
                  {params.votefst.toLocaleString()}
                </Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Last Round</Text>
                <Text style={styles.infoValue}>
                  {params.votelst.toLocaleString()}
                </Text>
              </View>
              {params.votekd && (
                <View style={styles.infoRow}>
                  <Text style={styles.infoLabel}>Key Dilution</Text>
                  <Text style={styles.infoValue}>
                    {params.votekd.toLocaleString()}
                  </Text>
                </View>
              )}
            </GlassCard>
          )}

          {/* Transaction Details */}
          <GlassCard style={styles.card}>
            <Text style={styles.cardTitle}>Transaction Details</Text>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Transaction Type</Text>
              <Text style={styles.infoValue}>Key Registration</Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Fee</Text>
              <Text style={styles.infoValue}>
                {shownFee === undefined
                  ? '—'
                  : `${(shownFee / 1_000_000).toFixed(6)} ${networkConfig.nativeToken}`}
              </Text>
            </View>
            {params.note && (
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Note</Text>
                <Text style={styles.infoValue}>{params.note}</Text>
              </View>
            )}
          </GlassCard>

          {error && (
            <NoticeSurface tone="error" style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={20} color={colors.error} />
              <Text style={styles.errorText}>{error}</Text>
            </NoticeSurface>
          )}
        </Animated.ScrollView>

        {/* Action Buttons */}
        <View style={styles.buttonContainer}>
          <TouchableOpacity style={styles.cancelButton} onPress={handleCancel}>
            <Text style={styles.cancelButtonText}>Cancel</Text>
          </TouchableOpacity>

          <HoldToApproveButton
            accessibilityLabel={confirmLabel}
            style={[styles.confirmButton, disabled && styles.disabledButton]}
            onConfirm={handleConfirm}
            holdKey={params}
            disabled={disabled}
          >
            <Text style={styles.confirmButtonText}>{confirmLabel}</Text>
          </HoldToApproveButton>
        </View>

        {/* Auth Modal */}
        <UnifiedTransactionAuthModal
          visible={showAuthModal}
          controller={authController}
          request={currentRequest}
          onComplete={handleAuthComplete}
          onCancel={handleAuthCancel}
          title={params.isOnline ? 'Confirm Go Online' : 'Confirm Go Offline'}
          biometricOnOpen={authState.biometricEnabled}
          message={`Authenticate to go ${params.isOnline ? 'online' : 'offline'} with ${formatAddress(params.address)}`}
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
    scrollContent: {
      padding: 16,
      paddingBottom: 100,
    },
    statusContainer: {
      alignItems: 'center',
      marginBottom: 16,
    },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 8,
      borderRadius: 20,
      gap: 8,
    },
    onlineBadge: {
      backgroundColor: theme.glassLevels[2].fill,
      borderColor: theme.colors.success,
      borderWidth: 1,
    },
    offlineBadge: {
      backgroundColor: theme.glassLevels[2].fill,
      borderColor: theme.colors.error,
      borderWidth: 1,
    },
    statusText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    onlineStatusText: {
      color: theme.colors.success,
    },
    offlineStatusText: {
      color: theme.colors.error,
    },
    card: {
      marginBottom: 16,
    },
    cardTitle: {
      fontSize: theme.typography.heading3.fontSize,
      fontWeight: '700',
      color: theme.colors.text,
      marginBottom: 12,
    },
    description: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      lineHeight: theme.typography.body.lineHeight,
    },
    infoRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    infoLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      flex: 1,
    },
    infoValue: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      fontWeight: '500',
      flex: 2,
      textAlign: 'right',
    },
    warningBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 12,
      borderRadius: theme.borderRadius.md,
      marginTop: 12,
      gap: 8,
    },
    warningText: {
      color: theme.colors.warning,
      fontSize: theme.typography.body.fontSize,
      flex: 1,
    },
    errorBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 12,
      borderRadius: theme.borderRadius.md,
      marginTop: 8,
      gap: 8,
    },
    errorText: {
      color: theme.colors.error,
      fontSize: theme.typography.body.fontSize,
      flex: 1,
    },
    buttonContainer: {
      flexDirection: 'row',
      padding: 16,
      paddingBottom: 32,
      gap: 12,
      backgroundColor: theme.glassLevels[3].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      flexWrap: 'wrap',
    },
    cancelButton: {
      paddingVertical: 16,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.glassLevels[1].fill,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      flexBasis: 112,
      flexGrow: 1,
    },
    cancelButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    confirmButton: {
      paddingVertical: 16,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primary,
      alignItems: 'center',
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
      flexBasis: 144,
      flexGrow: 2,
    },
    confirmButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
      textAlign: 'center',
    },
    disabledButton: {
      opacity: 0.5,
    },
  });
