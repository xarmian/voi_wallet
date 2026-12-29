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
import type { ApplParams } from '@/services/transactions/keyregAppl';
import {
  isNetworkFeeRaised,
  NETWORK_FEE_RAISED,
} from '@/services/transactions/reviewedFee';
import { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import { formatAddress } from '@/utils/address';
import { useWalletStore, useActiveAccount } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import { WalletAccount } from '@/types/wallet';
import { getNetworkConfig } from '@/services/network/config';
import { useCurrentNetwork } from '@/store/networkStore';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { useRequestFee } from '@/hooks/useRequestFee';
import { readAppCallMethod } from '@/utils/appCallMethod';
import {
  decodeBase64Url,
  UNREADABLE_APP_CALL_MESSAGE,
} from '@/utils/arc0090Uri';
import {
  getUserFacingMessage,
  PENDING_TRANSACTION_ALERT,
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import { RootStackParamList } from '@/navigation/AppNavigator';
import { useLeaveRoute } from '@/navigation/leaveRoute';

// Algorand zero address (used as template placeholder)
const ZERO_ADDRESS =
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';

type AppCallConfirmScreenRouteProp = RouteProp<
  RootStackParamList,
  'AppCallConfirm'
>;

/**
 * The transaction the link asks for, or the alert that says what can't be
 * decoded. Neither without a sender or with a method that can't be read.
 */
function readApplParams(
  params: RootStackParamList['AppCallConfirm'],
  senderAddress: string | undefined,
  methodCall: ReturnType<typeof readAppCallMethod> | undefined,
  networkId: NetworkId
): { applParams?: ApplParams; decodeAlert?: [string, string] } {
  if (!senderAddress || methodCall === null) return {};

  // Without a method, build app args from string params
  let appArgs = methodCall?.appArgs;
  if (!methodCall && params.args && params.args.length > 0) {
    try {
      appArgs = params.args.map((arg) => {
        try {
          return decodeBase64Url(arg);
        } catch {
          return new Uint8Array(Buffer.from(arg));
        }
      });
    } catch {
      return {
        decodeAlert: ['Invalid Arguments', 'Failed to decode app arguments.'],
      };
    }
  }

  // Build box references
  let boxes: ApplParams['boxes'];
  if (params.boxes && params.boxes.length > 0) {
    try {
      boxes = params.boxes.map((box) => ({
        appIndex: params.appId,
        name: decodeBase64Url(box),
      }));
    } catch {
      return {
        decodeAlert: [
          'Invalid Box References',
          'Failed to decode box references.',
        ],
      };
    }
  }

  return {
    applParams: {
      senderAddress,
      appId: params.appId,
      appArgs,
      foreignApps: params.foreignApps,
      foreignAssets: params.foreignAssets,
      accounts: params.foreignAccounts,
      boxes,
      fee: params.fee,
      note: params.note,
      networkId,
    },
  };
}

/**
 * Opened for a network that isn't active, the screen offers switch-or-reject
 * in place of its content, which renders only on the active network.
 */
export default function AppCallConfirmScreen() {
  const route = useRoute<AppCallConfirmScreenRouteProp>();
  return (
    <RouteNetworkGate
      padBottom
      networkId={route.params?.networkId}
      title="Application Call"
      cancelLabel="Reject"
    >
      <AppCallConfirmContent />
    </RouteNetworkGate>
  );
}

function AppCallConfirmContent() {
  const route = useRoute<AppCallConfirmScreenRouteProp>();
  const params = route.params;
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const colors = useThemeColors();

  const wallet = useWalletStore((state) => state.wallet);
  const activeAccount = useActiveAccount();
  const authController = useTransactionAuthController();
  const { authState } = useAuth();

  const [showAuthModal, setShowAuthModal] = useState(false);
  const [currentRequest, setCurrentRequest] =
    useState<UnifiedTransactionRequest | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Determine the actual sender - if zero address, use active account
  const isTemplateUri = params.senderAddress === ZERO_ADDRESS;
  const senderAddress = isTemplateUri
    ? activeAccount?.address
    : params.senderAddress;

  // Find the account that matches the sender address
  const account = wallet?.accounts.find((acc) => acc.address === senderAddress);

  // The active network: a route network that isn't active never gets here.
  const networkId = useCurrentNetwork();
  const networkConfig = getNetworkConfig(networkId);

  useEffect(() => {
    return () => {
      authController.cleanup();
    };
  }, [authController]);

  // Undefined without a method, null when the method can't be read.
  const methodCall = useMemo(
    () =>
      params.method === undefined
        ? undefined
        : readAppCallMethod(params.method, params.args ?? []),
    [params.method, params.args]
  );

  // Not built from the account object: the wallet store replaces it on every
  // refresh, which must not price again or interrupt a hold.
  const { applParams, decodeAlert } = useMemo(
    () => readApplParams(params, senderAddress, methodCall, networkId),
    [params, senderAddress, methodCall, networkId]
  );
  const {
    fee,
    error: feeError,
    reload: reloadFee,
  } = useRequestFee(
    { applParams: account ? applParams : undefined },
    networkId
  );
  // Without the account there is no signer to price for.
  const shownFee = account ? fee : params.fee || undefined;
  // A link that can't be decoded leaves the button on, to say so.
  const disabled = !account || (fee === undefined && !decodeAlert);

  const handleConfirm = useCallback(() => {
    if (methodCall === null) return;
    if (!account) {
      Alert.alert(
        'Account Not Found',
        senderAddress
          ? `The address ${formatAddress(senderAddress)} is not in your wallet.`
          : 'No active account found. Please select an account first.'
      );
      return;
    }

    if (decodeAlert) {
      Alert.alert(...decodeAlert);
      return;
    }
    if (!applParams || fee === undefined) return;

    // Create unified transaction request
    const request: UnifiedTransactionRequest = {
      type: 'appl',
      account: account as unknown as WalletAccount,
      applParams: { ...applParams, reviewedFee: fee },
      networkId,
    };

    setError(null);
    setCurrentRequest(request);
    setShowAuthModal(true);
  }, [
    account,
    senderAddress,
    applParams,
    decodeAlert,
    fee,
    networkId,
    methodCall,
  ]);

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
          `Application call completed successfully.\nTransaction ID: ${result.transactionId.slice(0, 8)}...`,
          [
            {
              text: 'OK',
              onPress: leave,
            },
          ]
        );
      } else if (!success && result?.error) {
        // TASK-41: app calls fail with `logic eval error: assert failed pc=…`,
        // which means nothing to a user. Map it to a plain-language reason.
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
    [leave, reloadFee]
  );

  // The modal has already cancelled and reset the controller. cleanup() is for
  // unmount only: it drops the listeners the still-mounted modal needs to reopen.
  const handleAuthCancel = useCallback(() => {
    setShowAuthModal(false);
  }, []);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Application Call"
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
          {/* App Info */}
          <GlassCard style={styles.card}>
            <Text style={styles.cardTitle}>Application</Text>
            <View style={styles.appIdContainer}>
              <Ionicons name="cube" size={24} color={colors.appCall} />
              <Text style={styles.appIdText}>App #{params.appId}</Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Network</Text>
              <Text style={styles.infoValue}>{networkConfig.name}</Text>
            </View>
          </GlassCard>

          {/* Method Info */}
          {methodCall === null && (
            <NoticeSurface tone="error" style={styles.unreadableBanner}>
              <Ionicons name="alert-circle" size={20} color={colors.error} />
              <Text style={styles.errorText}>
                {UNREADABLE_APP_CALL_MESSAGE}
              </Text>
            </NoticeSurface>
          )}
          {methodCall && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>Method Call</Text>
              <View style={styles.methodContainer}>
                <Text style={styles.methodName}>{methodCall.name}</Text>
                <Text style={styles.methodSignature}>
                  ({methodCall.args.map(({ type }) => type).join(', ')}) →{' '}
                  {methodCall.returnType}
                </Text>
              </View>
            </GlassCard>
          )}

          {/* Arguments */}
          {methodCall && methodCall.args.length > 0 && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>
                Arguments ({methodCall.args.length})
              </Text>
              {methodCall.args.map(({ type, value }, index) => (
                <View key={index} style={styles.argRow}>
                  <Text style={styles.argIndex}>{type}</Text>
                  <Text style={styles.argValue}>{value}</Text>
                </View>
              ))}
            </GlassCard>
          )}
          {methodCall === undefined &&
            params.args &&
            params.args.length > 0 && (
              <GlassCard style={styles.card}>
                <Text style={styles.cardTitle}>
                  Arguments ({params.args.length})
                </Text>
                {params.args.map((arg, index) => (
                  <View key={index} style={styles.argRow}>
                    <Text style={styles.argIndex}>{`arg${index}`}</Text>
                    <Text style={styles.argValue}>
                      {arg.length > 30
                        ? `${arg.slice(0, 15)}...${arg.slice(-15)}`
                        : arg}
                    </Text>
                  </View>
                ))}
              </GlassCard>
            )}

          {/* Foreign References */}
          {((params.foreignApps && params.foreignApps.length > 0) ||
            (params.foreignAssets && params.foreignAssets.length > 0) ||
            (params.foreignAccounts && params.foreignAccounts.length > 0) ||
            (params.boxes && params.boxes.length > 0)) && (
            <GlassCard style={styles.card}>
              <Text style={styles.cardTitle}>Foreign References</Text>

              {params.foreignApps && params.foreignApps.length > 0 && (
                <View style={styles.refSection}>
                  <Text style={styles.refLabel}>Apps</Text>
                  <Text style={styles.refValue}>
                    {params.foreignApps.join(', ')}
                  </Text>
                </View>
              )}

              {params.foreignAssets && params.foreignAssets.length > 0 && (
                <View style={styles.refSection}>
                  <Text style={styles.refLabel}>Assets</Text>
                  <Text style={styles.refValue}>
                    {params.foreignAssets.join(', ')}
                  </Text>
                </View>
              )}

              {params.foreignAccounts && params.foreignAccounts.length > 0 && (
                <View style={styles.refSection}>
                  <Text style={styles.refLabel}>Accounts</Text>
                  {params.foreignAccounts.map((acc, i) => (
                    <Text key={i} style={styles.refValue}>
                      {formatAddress(acc)}
                    </Text>
                  ))}
                </View>
              )}

              {params.boxes && params.boxes.length > 0 && (
                <View style={styles.refSection}>
                  <Text style={styles.refLabel}>Boxes</Text>
                  <Text style={styles.refValue}>
                    {params.boxes.length} box reference(s)
                  </Text>
                </View>
              )}
            </GlassCard>
          )}

          {/* Sender Info */}
          <GlassCard style={styles.card}>
            <Text style={styles.cardTitle}>Sender</Text>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Address</Text>
              <Text style={styles.infoValue}>
                {senderAddress ? formatAddress(senderAddress) : 'None selected'}
              </Text>
            </View>
            {isTemplateUri && (
              <View style={styles.infoBanner}>
                <Ionicons
                  name="information-circle"
                  size={16}
                  color={colors.info}
                />
                <Text style={styles.infoText}>
                  Using your active account as sender
                </Text>
              </View>
            )}
            {!account && senderAddress && (
              <NoticeSurface tone="warning" style={styles.warningBanner}>
                <Ionicons name="warning" size={16} color={colors.warning} />
                <Text style={styles.warningText}>
                  This address is not in your wallet
                </Text>
              </NoticeSurface>
            )}
          </GlassCard>

          {/* Transaction Details */}
          <GlassCard style={styles.card}>
            <Text style={styles.cardTitle}>Transaction Details</Text>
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

          {/* Warning */}
          <NoticeSurface tone="warning" style={styles.warningCard}>
            <Ionicons name="alert-triangle" size={24} color={colors.warning} />
            <Text style={styles.warningCardText}>
              Application calls can execute smart contract code. Only proceed if
              you trust the source of this request.
            </Text>
          </NoticeSurface>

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

          {methodCall !== null && (
            <HoldToApproveButton
              accessibilityLabel="Execute"
              style={[styles.confirmButton, disabled && styles.disabledButton]}
              onConfirm={handleConfirm}
              holdKey={params}
              disabled={disabled}
            >
              <Text style={styles.confirmButtonText}>Execute</Text>
            </HoldToApproveButton>
          )}
        </View>

        {/* Auth Modal */}
        <UnifiedTransactionAuthModal
          visible={showAuthModal}
          controller={authController}
          request={currentRequest}
          onComplete={handleAuthComplete}
          onCancel={handleAuthCancel}
          title="Confirm Application Call"
          biometricOnOpen={authState.biometricEnabled}
          message={`Authenticate to call app ${params.appId}`}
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
    card: {
      marginBottom: 16,
    },
    cardTitle: {
      fontSize: theme.typography.heading3.fontSize,
      fontWeight: '700',
      color: theme.colors.text,
      marginBottom: 12,
    },
    appIdContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 12,
      gap: 12,
    },
    appIdText: {
      fontSize: 24,
      fontWeight: '700',
      color: theme.colors.text,
      flexShrink: 1,
    },
    methodContainer: {
      backgroundColor: theme.glassLevels[1].fill,
      padding: 12,
      borderRadius: theme.borderRadius.md,
    },
    methodName: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.primaryDark,
      fontFamily: 'monospace',
    },
    methodSignature: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
      marginTop: 4,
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
    argRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      gap: 12,
    },
    argIndex: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
      width: 80,
    },
    argValue: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      fontFamily: 'monospace',
      flex: 1,
    },
    refSection: {
      marginBottom: 12,
    },
    refLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: 4,
    },
    refValue: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      fontFamily: 'monospace',
    },
    infoBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.infoLight,
      padding: 12,
      borderRadius: theme.borderRadius.md,
      marginTop: 12,
      gap: 8,
    },
    infoText: {
      color: theme.colors.info,
      fontSize: theme.typography.body.fontSize,
      flex: 1,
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
    warningCard: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      padding: 16,
      borderRadius: theme.borderRadius.lg,
      marginBottom: 16,
      gap: 12,
    },
    warningCardText: {
      color: theme.colors.warning,
      fontSize: theme.typography.body.fontSize,
      flex: 1,
      lineHeight: theme.typography.body.lineHeight,
    },
    errorBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 12,
      borderRadius: theme.borderRadius.md,
      marginTop: 8,
      gap: 8,
    },
    unreadableBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 12,
      borderRadius: theme.borderRadius.md,
      marginBottom: 16,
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
