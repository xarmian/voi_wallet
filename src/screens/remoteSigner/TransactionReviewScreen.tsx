/**
 * Transaction Review Screen (Signer Mode)
 *
 * This screen displays transaction details for the user to review
 * before signing on the air-gapped signer device.
 */

import React, { useState, useMemo, useCallback, useEffect } from 'react';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import SignerAuthModal from '@/components/remoteSigner/SignerAuthModal';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useNavigation,
  useRoute,
  RouteProp,
  useFocusEffect,
} from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import { useRemoteSignerStore } from '@/store/remoteSignerStore';
import { RemoteSignerService } from '@/services/remoteSigner';
import {
  RemoteSignerRequest,
  DecodedTransactionInfo,
  TransactionDisplayType,
} from '@/types/remoteSigner';
import { formatAddress } from '@/utils/address';
import { formatBaseUnitsToAmount } from '@/utils/bigint';
import { NetworkService } from '@/services/network';
import {
  AVAILABLE_NETWORKS,
  NETWORK_CONFIGURATIONS,
  isNetworkAvailable,
} from '@/services/network/config';
import type { AssetParams } from '@/types/wallet';
import type { NetworkId } from '@/types/network';
import TransactionDangerBanner from '@/components/transaction/TransactionDangerBanner';
import { useTransactionDangers } from '@/hooks/useTransactionDangers';
import { useShowTestNetworks } from '@/store/experimentalStore';

// Cross-platform alert helper
const showAlert = (
  title: string,
  message: string,
  buttons?: {
    text: string;
    onPress?: () => void;
    style?: 'default' | 'cancel' | 'destructive';
  }[]
) => {
  if (Platform.OS === 'web') {
    if (buttons && buttons.length > 1) {
      const confirmed = window.confirm(`${title}\n\n${message}`);
      if (confirmed) {
        const confirmButton =
          buttons.find((b) => b.style !== 'cancel') || buttons[0];
        confirmButton?.onPress?.();
      } else {
        const cancelButton = buttons.find((b) => b.style === 'cancel');
        cancelButton?.onPress?.();
      }
    } else {
      window.alert(`${title}\n\n${message}`);
      buttons?.[0]?.onPress?.();
    }
  } else {
    Alert.alert(title, message, buttons);
  }
};

type RouteParams = {
  TransactionReview: {
    request: RemoteSignerRequest;
  };
};

/**
 * Network whose genesis hash (base64) the transaction itself commits to:
 * built-ins only. An offline signer can't check a custom network's node, so
 * a hash it doesn't know is refused, whatever this device has added.
 */
const networkIdForGenesisHash = (genesisHash: string): NetworkId | undefined =>
  AVAILABLE_NETWORKS.find(
    (id) => NETWORK_CONFIGURATIONS[id].genesisHash === genesisHash
  );

/** Native token name for the txn's own genesis hash (never a VOI default). */
const nativeTokenFor = (genesisHash: string): string => {
  const networkId = networkIdForGenesisHash(genesisHash);
  return networkId
    ? NETWORK_CONFIGURATIONS[networkId].nativeToken
    : 'native units (unknown network)';
};

/**
 * Exact native amount: microunits (6 decimals) on every AVM chain. Pure bigint,
 * so large amounts are never rounded through a JS number.
 */
const formatNativeAmount = (microunits: bigint): string =>
  formatBaseUnitsToAmount(microunits, 6);

const TRANSACTION_TYPE_LABELS: Record<TransactionDisplayType, string> = {
  payment: 'Payment',
  asset_transfer: 'Asset Transfer',
  app_call: 'Application Call',
  asset_config: 'Asset Configuration',
  asset_freeze: 'Asset Freeze',
  key_registration: 'Key Registration',
  state_proof: 'State Proof',
  unknown: 'Transaction',
};

const TRANSACTION_TYPE_ICONS: Record<TransactionDisplayType, string> = {
  payment: 'arrow-forward-circle-outline',
  asset_transfer: 'swap-horizontal-outline',
  app_call: 'code-slash-outline',
  asset_config: 'settings-outline',
  asset_freeze: 'snow-outline',
  key_registration: 'key-outline',
  state_proof: 'document-text-outline',
  unknown: 'help-circle-outline',
};

export default function TransactionReviewScreen() {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const navigation = useNavigation<any>();
  const route = useRoute<RouteProp<RouteParams, 'TransactionReview'>>();

  const { request } = route.params;

  const setPendingRequest = useRemoteSignerStore(
    (state) => state.setPendingRequest
  );
  const [currentTxnIndex] = useState(0);
  const [showFullDetails, setShowFullDetails] = useState(false);
  const [isSigning, setIsSigning] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);

  // Reset isSigning when screen comes into focus (handles back navigation from SignatureDisplayScreen)
  useFocusEffect(
    useCallback(() => {
      setIsSigning(false);
    }, [])
  );

  // Decode all transactions
  const decodedTransactions = useMemo(() => {
    return RemoteSignerService.decodeRequestTransactions(request);
  }, [request]);

  const currentTxn = decodedTransactions[currentTxnIndex];

  // Asset unit/decimals (TASK-393). Resolved on the network named by each
  // transaction's OWN genesis hash, never the request's `net` label, via the
  // existing cached algod lookup. An offline signer simply gets null and the
  // amount is shown as exact base units instead of a guessed scale.
  const [assetParams, setAssetParams] = useState<
    Record<string, AssetParams | null>
  >({});

  const assetLookups = useMemo(() => {
    const lookups = new Map<string, { networkId: NetworkId; id: bigint }>();
    for (const txn of decodedTransactions) {
      if (
        txn.type !== 'asset_transfer' ||
        txn.assetId === undefined ||
        txn.assetId === 0n
      ) {
        continue;
      }
      const networkId = networkIdForGenesisHash(txn.genesisHash);
      if (networkId) {
        lookups.set(`${networkId}:${txn.assetId}`, {
          networkId,
          id: txn.assetId,
        });
      }
    }
    return lookups;
  }, [decodedTransactions]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const resolved = await Promise.all(
        [...assetLookups].map(async ([key, { networkId, id }]) => {
          if (id > BigInt(Number.MAX_SAFE_INTEGER)) {
            return [key, null] as const;
          }
          try {
            const params = await NetworkService.getInstance(
              networkId
            ).getCachedAssetParams(Number(id));
            return [key, params] as const;
          } catch {
            return [key, null] as const;
          }
        })
      );
      if (!cancelled) {
        setAssetParams(Object.fromEntries(resolved));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [assetLookups]);

  const renderAmount = (txn: DecodedTransactionInfo, amount: bigint) => {
    const networkId = networkIdForGenesisHash(txn.genesisHash);
    if (txn.type !== 'asset_transfer') {
      return {
        value: formatNativeAmount(amount),
        unit: nativeTokenFor(txn.genesisHash),
      };
    }
    const assetLabel = `ASA #${txn.assetId?.toString() ?? '?'}`;
    const key = networkId ? `${networkId}:${txn.assetId}` : undefined;
    // Pending, failed, offline or unknown network: show the exact integer,
    // labelled as base units, never a guessed scale and never hidden.
    const params = key ? assetParams[key] : null;
    if (!params) {
      return {
        value: amount.toString(),
        unit: `base units of ${assetLabel}`,
      };
    }
    // unitName/name are creator-controlled (an ASA can call itself "VOI"), so
    // the ASA id always stays beside them.
    const metaLabel = params.unitName || params.name;
    return {
      value: formatBaseUnitsToAmount(amount, params.decimals),
      unit: metaLabel ? `${metaLabel} (${assetLabel})` : assetLabel,
    };
  };
  // Network shown in the badge comes from the transactions' own genesis
  // hashes (what the signature commits to), never the request's `net` label.
  const txnNetworkLabel = useMemo(() => {
    const names = new Set<string>();
    let unknown = false;
    for (const txn of decodedTransactions) {
      const networkId = networkIdForGenesisHash(txn.genesisHash);
      if (networkId) {
        names.add(NETWORK_CONFIGURATIONS[networkId].name);
      } else {
        unknown = true;
      }
    }
    if (unknown || names.size !== 1) {
      return {
        text: 'Unknown or mixed network (genesis hash not recognised)',
        unknown: true,
      };
    }
    return { text: [...names][0], unknown: false };
  }, [decodedTransactions]);

  // A network the person can't use now (a test network while "Show test
  // networks" is off) is refused here, as it is for WalletConnect and deep
  // links: the request names it and Sign stays closed. It follows the setting,
  // so turning it on while this screen is open opens Sign.
  const showTestNetworks = useShowTestNetworks();
  const unavailableNetworkName = useMemo(() => {
    for (const txn of decodedTransactions) {
      const networkId = networkIdForGenesisHash(txn.genesisHash);
      if (networkId && !isNetworkAvailable(networkId)) {
        return NETWORK_CONFIGURATIONS[networkId].name;
      }
    }
    return null;
    // isNetworkAvailable reads "Show test networks" from the store, so the
    // setting is a real input even though the callback doesn't name it.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [decodedTransactions, showTestNetworks]);

  const totalTxns = decodedTransactions.length;
  const isGroup = totalTxns > 1;

  // TASK-440 / TASK-445: the same detector and banner as the wallet's signing
  // review. Every dangerous operation in the request is listed with its
  // transaction number and full addresses; asset-authority changes are
  // checked against the asset on the transaction's own network, and an
  // offline signer shows them as unverified. Signing waits for the
  // acknowledgment, as it does in the wallet.
  const dangerEntries = useMemo(
    () =>
      decodedTransactions.map((txn) => ({
        dangers: txn.dangers,
        opaque: txn.type === 'app_call',
        networkId: networkIdForGenesisHash(txn.genesisHash),
      })),
    [decodedTransactions]
  );
  const dangerList = useTransactionDangers(dangerEntries);
  const hasDanger = dangerList.length > 0;
  const [dangerAcknowledged, setDangerAcknowledged] = useState(false);
  const signBlocked =
    isSigning ||
    txnNetworkLabel.unknown ||
    unavailableNetworkName !== null ||
    (hasDanger && !dangerAcknowledged);

  const handleReject = () => {
    showAlert(
      'Reject Transaction?',
      'Are you sure you want to reject this signing request?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reject',
          style: 'destructive',
          onPress: () => {
            setPendingRequest(null);
            navigation.goBack();
          },
        },
      ]
    );
  };

  const handleSign = () => {
    if (txnNetworkLabel.unknown || unavailableNetworkName !== null) return;
    if (hasDanger && !dangerAcknowledged) {
      showAlert(
        'Confirmation required',
        'Please acknowledge the highlighted warning before signing.'
      );
      return;
    }
    // Show auth modal for PIN/biometric authentication
    setShowAuthModal(true);
  };

  const handleAuthSuccess = useCallback(
    (pin?: string) => {
      setShowAuthModal(false);
      setIsSigning(true);

      // Navigate to signature display with the request and optional PIN
      // The SignatureDisplayScreen will handle actual signing with the PIN
      navigation.navigate('SignatureDisplay', {
        request,
        pin, // Pass PIN for signing (undefined if biometric was used)
      });
    },
    [navigation, request]
  );

  const handleAuthCancel = useCallback(() => {
    setShowAuthModal(false);
  }, []);

  const renderTransactionSummary = (
    txn: DecodedTransactionInfo,
    index: number
  ) => {
    const typeLabel = TRANSACTION_TYPE_LABELS[txn.type];
    const typeIcon = TRANSACTION_TYPE_ICONS[txn.type];

    return (
      <View key={index} style={styles.txnSummaryCard}>
        <View style={styles.txnHeader}>
          <View style={styles.txnTypeContainer}>
            <Ionicons
              name={typeIcon as any}
              size={24}
              color={theme.colors.primary}
            />
            <Text style={styles.txnTypeLabel}>{typeLabel}</Text>
          </View>
          {isGroup && (
            <Text style={styles.txnIndex}>
              {index + 1} of {totalTxns}
            </Text>
          )}
        </View>

        {/* Amount (for payments/transfers). A 0-amount asset transfer (an
            opt-in) still shows, so the asset it targets is never hidden. */}
        {txn.amount !== undefined &&
          (txn.amount > 0n || txn.type === 'asset_transfer') &&
          (() => {
            const { value, unit } = renderAmount(txn, txn.amount);
            return (
              <View style={styles.amountContainer}>
                <Text style={styles.amountValue}>{value}</Text>
                <Text style={styles.amountUnit}>{unit}</Text>
              </View>
            );
          })()}

        {/* Key Details */}
        <View style={styles.detailsGrid}>
          {txn.assetSender ? (
            <>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Clawback from</Text>
                <Text style={styles.detailValue}>
                  {formatAddress(txn.assetSender)}
                </Text>
              </View>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Authority</Text>
                <Text style={styles.detailValue}>
                  {formatAddress(txn.sender)}
                </Text>
              </View>
            </>
          ) : (
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>From</Text>
              <Text style={styles.detailValue}>
                {formatAddress(txn.sender)}
              </Text>
            </View>
          )}

          {txn.receiver && (
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>To</Text>
              <Text style={styles.detailValue}>
                {formatAddress(txn.receiver)}
              </Text>
            </View>
          )}

          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>Fee</Text>
            <Text style={styles.detailValue}>
              {formatNativeAmount(txn.fee)} {nativeTokenFor(txn.genesisHash)}
            </Text>
          </View>

          {txn.appId !== undefined && txn.appId > 0n && (
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>App ID</Text>
              <Text style={styles.detailValue}>{txn.appId.toString()}</Text>
            </View>
          )}
        </View>
      </View>
    );
  };

  const renderFullDetails = (txn: DecodedTransactionInfo) => (
    <View style={styles.fullDetailsContainer}>
      <Text style={styles.fullDetailsTitle}>Full Transaction Details</Text>

      <View style={styles.fullDetailRow}>
        <Text style={styles.fullDetailLabel}>Sender</Text>
        <Text style={styles.fullDetailValueMono}>{txn.sender}</Text>
      </View>

      {txn.receiver && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Receiver</Text>
          <Text style={styles.fullDetailValueMono}>{txn.receiver}</Text>
        </View>
      )}

      {txn.amount !== undefined && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Amount</Text>
          <Text style={styles.fullDetailValue}>{txn.amount.toString()}</Text>
        </View>
      )}

      <View style={styles.fullDetailRow}>
        <Text style={styles.fullDetailLabel}>Fee</Text>
        <Text style={styles.fullDetailValue}>{txn.fee.toString()}</Text>
      </View>

      <View style={styles.fullDetailRow}>
        <Text style={styles.fullDetailLabel}>First Valid</Text>
        <Text style={styles.fullDetailValue}>{txn.firstValid.toString()}</Text>
      </View>

      <View style={styles.fullDetailRow}>
        <Text style={styles.fullDetailLabel}>Last Valid</Text>
        <Text style={styles.fullDetailValue}>{txn.lastValid.toString()}</Text>
      </View>

      {txn.genesisId && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Genesis ID</Text>
          <Text style={styles.fullDetailValue}>{txn.genesisId}</Text>
        </View>
      )}

      {txn.note && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Note</Text>
          <Text style={styles.fullDetailValueMono}>{txn.note}</Text>
        </View>
      )}

      {txn.assetId !== undefined && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Asset ID</Text>
          <Text style={styles.fullDetailValue}>{txn.assetId.toString()}</Text>
        </View>
      )}

      {txn.appId !== undefined && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Application ID</Text>
          <Text style={styles.fullDetailValue}>{txn.appId.toString()}</Text>
        </View>
      )}

      {txn.rekeyTo && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Rekey To</Text>
          <Text style={styles.fullDetailValueMono}>{txn.rekeyTo}</Text>
        </View>
      )}

      {txn.closeRemainderTo && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Close To</Text>
          <Text style={styles.fullDetailValueMono}>{txn.closeRemainderTo}</Text>
        </View>
      )}

      {txn.assetSender && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Clawback From</Text>
          <Text style={styles.fullDetailValueMono}>{txn.assetSender}</Text>
        </View>
      )}

      {txn.assetCloseTo && (
        <View style={styles.fullDetailRow}>
          <Text style={styles.fullDetailLabel}>Asset Close To</Text>
          <Text style={styles.fullDetailValueMono}>{txn.assetCloseTo}</Text>
        </View>
      )}
    </View>
  );

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={handleReject}
          accessibilityRole="button"
          accessibilityLabel="Reject transaction"
        >
          <Ionicons name="close" size={24} color={theme.colors.text} />
        </TouchableOpacity>
        <Text style={styles.title}>Review Transaction</Text>
        <View style={styles.placeholder} />
      </View>

      <ScrollView
        style={styles.content}
        contentContainerStyle={styles.scrollContent}
      >
        {/* Request Info */}
        {request.meta?.app && (
          <View style={styles.dappInfo}>
            <Ionicons
              name="globe-outline"
              size={16}
              color={theme.colors.textSecondary}
            />
            <Text style={styles.dappName}>From: {request.meta.app}</Text>
          </View>
        )}

        {/* Network Badge */}
        <View style={styles.networkBadge}>
          <Text
            style={[
              styles.networkText,
              txnNetworkLabel.unknown && { color: theme.colors.error },
            ]}
          >
            Network: {txnNetworkLabel.text}
          </Text>
        </View>
        {txnNetworkLabel.unknown && (
          <Text style={styles.networkUnavailableText}>
            {
              "This wallet can't sign for this network: its genesis hash isn't one this wallet knows. Nothing was signed."
            }
          </Text>
        )}
        {unavailableNetworkName !== null && (
          <Text style={styles.networkUnavailableText}>
            {`Enable test networks to sign for ${unavailableNetworkName}`}
          </Text>
        )}

        {/* Transaction Group Summary */}
        {isGroup && (
          <View style={styles.groupSummary}>
            <Ionicons
              name="layers-outline"
              size={20}
              color={theme.colors.primary}
            />
            <Text style={styles.groupText}>
              Atomic Group: {totalTxns} transactions
            </Text>
          </View>
        )}

        {hasDanger && (
          <TransactionDangerBanner
            dangers={dangerList}
            acknowledged={dangerAcknowledged}
            onToggleAcknowledged={() => setDangerAcknowledged((v) => !v)}
          />
        )}

        {/* Transaction Cards */}
        {isGroup
          ? // Show all transactions in group
            decodedTransactions.map((txn, index) =>
              renderTransactionSummary(txn, index)
            )
          : // Show single transaction
            renderTransactionSummary(currentTxn, 0)}

        {/* Toggle Full Details */}
        <TouchableOpacity
          style={styles.toggleDetailsButton}
          onPress={() => setShowFullDetails(!showFullDetails)}
        >
          <Text style={styles.toggleDetailsText}>
            {showFullDetails ? 'Hide' : 'Show'} Full Details
          </Text>
          <Ionicons
            name={showFullDetails ? 'chevron-up' : 'chevron-down'}
            size={20}
            color={theme.colors.primary}
          />
        </TouchableOpacity>

        {/* Full Details (expandable) */}
        {showFullDetails &&
          decodedTransactions.map((txn, index) => (
            <View key={`full-${index}`}>
              {isGroup && (
                <Text style={styles.fullDetailsTxnHeader}>
                  Transaction {index + 1}
                </Text>
              )}
              {renderFullDetails(txn)}
            </View>
          ))}
      </ScrollView>

      {/* Action Buttons */}
      <View style={styles.actionContainer}>
        <TouchableOpacity
          style={styles.rejectButton}
          onPress={handleReject}
          disabled={isSigning}
        >
          <Ionicons
            name="close-circle-outline"
            size={20}
            color={theme.colors.error}
          />
          <Text style={styles.rejectButtonText}>Reject</Text>
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={isGroup ? `Sign All ${totalTxns}` : 'Sign'}
          accessibilityState={{ busy: isSigning }}
          style={[styles.signButton, signBlocked && styles.buttonDisabled]}
          onPress={handleSign}
          disabled={signBlocked}
        >
          {isSigning ? (
            <ActivityIndicator size="small" color={theme.colors.buttonText} />
          ) : (
            <>
              <Ionicons
                name="checkmark-circle-outline"
                size={20}
                color={
                  signBlocked ? theme.colors.buttonText : theme.colors.onSuccess
                }
              />
              <Text
                style={[
                  styles.signButtonText,
                  signBlocked && styles.signButtonTextDisabled,
                ]}
              >
                Sign {isGroup ? `All ${totalTxns}` : ''}
              </Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      {/* Authentication Modal */}
      <SignerAuthModal
        visible={showAuthModal}
        onSuccess={handleAuthSuccess}
        onCancel={handleAuthCancel}
        transactionCount={totalTxns}
      />
    </SafeAreaView>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.surface,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      backgroundColor: theme.colors.card,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    backButton: {
      padding: theme.spacing.xs,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
    },
    placeholder: {
      width: 32,
    },
    content: {
      flex: 1,
    },
    scrollContent: {
      padding: theme.spacing.lg,
      paddingBottom: 100,
    },
    dappInfo: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      marginBottom: theme.spacing.sm,
    },
    dappName: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    networkBadge: {
      backgroundColor: `${theme.colors.primary}15`,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.sm,
      alignSelf: 'flex-start',
      marginBottom: theme.spacing.md,
    },
    networkText: {
      fontSize: 12,
      color: theme.colors.primary,
      fontWeight: '500',
    },
    networkUnavailableText: {
      fontSize: 14,
      color: theme.colors.error,
      fontWeight: '600',
      marginBottom: theme.spacing.md,
    },
    groupSummary: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      backgroundColor: theme.colors.card,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      marginBottom: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    groupText: {
      fontSize: 14,
      color: theme.colors.text,
      fontWeight: '500',
    },
    txnSummaryCard: {
      backgroundColor: theme.colors.card,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    txnHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    txnTypeContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    txnTypeLabel: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    txnIndex: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      backgroundColor: theme.colors.surface,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.sm,
    },
    amountContainer: {
      alignItems: 'center',
      marginBottom: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    amountValue: {
      fontSize: 28,
      fontWeight: '700',
      color: theme.colors.text,
    },
    amountUnit: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    detailsGrid: {
      gap: theme.spacing.sm,
    },
    detailRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    detailLabel: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    detailValue: {
      fontSize: 14,
      color: theme.colors.text,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    toggleDetailsButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs,
      paddingVertical: theme.spacing.md,
    },
    toggleDetailsText: {
      fontSize: 14,
      color: theme.colors.primary,
      fontWeight: '500',
    },
    fullDetailsContainer: {
      backgroundColor: theme.colors.card,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    fullDetailsTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
    },
    fullDetailsTxnHeader: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.primary,
      marginBottom: theme.spacing.sm,
      marginTop: theme.spacing.sm,
    },
    fullDetailRow: {
      marginBottom: theme.spacing.sm,
    },
    fullDetailLabel: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      marginBottom: 2,
    },
    fullDetailValue: {
      fontSize: 14,
      color: theme.colors.text,
    },
    fullDetailValueMono: {
      fontSize: 12,
      color: theme.colors.text,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    actionContainer: {
      flexDirection: 'row',
      gap: theme.spacing.md,
      padding: theme.spacing.lg,
      backgroundColor: theme.colors.card,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
    rejectButton: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      borderWidth: 1,
      borderColor: theme.colors.error,
    },
    rejectButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.error,
    },
    signButton: {
      flex: 2,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.success,
    },
    buttonDisabled: {
      backgroundColor: theme.colors.textMuted,
    },
    signButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.onSuccess,
    },
    signButtonTextDisabled: {
      color: theme.colors.buttonText,
    },
  });
