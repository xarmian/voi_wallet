import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { ErrorStateView } from '@/components/common/ErrorStateView';
/**
 * ClaimTokenScreen - Screen for claiming a single approved token
 *
 * Allows the user to claim tokens that have been approved for transfer to them.
 * Supports sending to self or a custom recipient address.
 */

import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, {
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
} from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { ThemedSwitch } from '@/components/common/ThemedSwitch';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import {
  useRoute,
  useNavigation,
  CommonActions,
} from '@react-navigation/native';
import type { RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import algosdk from 'algosdk';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import { GlassCard } from '@/components/common/GlassCard';
import { GlassButton } from '@/components/common/GlassButton';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import AccountRecipientModal from '@/components/account/AccountRecipientModal';
import { useActiveAccount } from '@/store/walletStore';
import { fromSerializableClaimableItem } from '@/types/claimable';
import { Arc200TransactionService } from '@/services/transactions/arc200';
import { NetworkService } from '@/services/network';
import {
  ErrorAlertContent,
  PENDING_TRANSACTION_ALERT,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import { getEnvoi, EnvoiSearchResult } from '@/services/envoi';
import { normalizeAssetImageUrl } from '@/utils/assetImages';
import {
  resolveAddressOrName,
  isLikelyEnvoiName,
  formatAddress,
} from '@/utils/address';
import { networkWithCapability } from '@/services/network/config';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { registerNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import { ARC200_RECONFIRM_MESSAGE } from '@/services/transactions/arc200MbrRace';
import { useArc200Confirmation } from '@/hooks/useArc200Confirmation';
import { usePostQuantumSigner } from '@/hooks/usePostQuantumSigner';
import { POST_QUANTUM_CLAIM_COPY } from '@/services/secure/falcon/postQuantum';
import {
  FLOW_LAPSE_TITLE,
  FLOW_WITHHELD_BEFORE_SEND_MESSAGE,
  flowLapsedSince,
} from '@/services/auth/flowLapse';

// Claims are on the network that declares them, and it must be the active
// network to sign: opened on another network the screen offers the switch
// first; checked again before signing opens and before submit.
const CLAIM_NETWORK_ID = networkWithCapability('claims')!;

type ClaimTokenRouteProp = RouteProp<WalletStackParamList, 'ClaimToken'>;
type NavigationProp = NativeStackNavigationProp<
  WalletStackParamList,
  'ClaimToken'
>;

/**
 * Formats a bigint token amount for display
 */
function formatTokenAmount(amount: bigint, decimals: number): string {
  const divisor = BigInt(10 ** decimals);
  const wholePart = amount / divisor;
  const fractionalPart = amount % divisor;

  if (fractionalPart === 0n) {
    return wholePart.toLocaleString();
  }

  const fractionalStr = fractionalPart.toString().padStart(decimals, '0');
  const trimmedFractional = fractionalStr.replace(/0+$/, '');
  const displayFractional = trimmedFractional.slice(0, 6);

  return `${wholePart.toLocaleString()}.${displayFractional}`;
}

export default function ClaimTokenScreen() {
  return (
    <RouteNetworkGate
      networkId={CLAIM_NETWORK_ID}
      title="Claim Token"
      cancelLabel="Cancel"
    >
      <ClaimToken />
    </RouteNetworkGate>
  );
}

function ClaimToken() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY } = useHeaderFrost();
  const { theme } = useTheme();
  const themeColors = useThemeColors();
  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<ClaimTokenRouteProp>();

  const claimableItem = useMemo(
    () => fromSerializableClaimableItem(route.params.claimableItem),
    [route.params.claimableItem]
  );
  const activeAccount = useActiveAccount();

  const [sendToSelf, setSendToSelf] = useState(true);
  const [recipientInput, setRecipientInput] = useState('');
  const [recipientAddress, setRecipientAddress] = useState('');
  const [resolvedName, setResolvedName] = useState<string | null>(null);
  const [isResolvingName, setIsResolvingName] = useState(false);
  const [nameResolutionError, setNameResolutionError] = useState<string | null>(
    null
  );
  const [isClaiming, setIsClaiming] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [isRecipientModalVisible, setIsRecipientModalVisible] = useState(false);
  const [searchResults, setSearchResults] = useState<EnvoiSearchResult[]>([]);
  const [isSearchingNames, setIsSearchingNames] = useState(false);
  const hasSubmittedRef = useRef(false);

  const currentNetworkConfig = useCurrentNetworkConfig();
  const isEnvoiEnabled = currentNetworkConfig?.capabilities?.envoi ?? false;

  const finalRecipientAddress = sendToSelf
    ? activeAccount?.address || ''
    : recipientAddress;

  // Resolve custom recipient address (Envoi name support)
  useEffect(() => {
    if (sendToSelf || !recipientInput.trim()) {
      setRecipientAddress('');
      setResolvedName(null);
      setNameResolutionError(null);
      return;
    }

    const input = recipientInput.trim();

    // Skip if already resolved
    if (recipientAddress && algosdk.isValidAddress(recipientAddress)) {
      if (
        input === recipientAddress ||
        (resolvedName && input === resolvedName)
      ) {
        return;
      }
    }

    const resolveRecipient = async () => {
      setIsResolvingName(true);
      setNameResolutionError(null);

      try {
        if (isLikelyEnvoiName(input)) {
          const resolved = await resolveAddressOrName(input);
          if (resolved) {
            setRecipientAddress(resolved);
            setResolvedName(input);
          } else {
            setNameResolutionError('Could not resolve name');
            setRecipientAddress('');
          }
        } else if (algosdk.isValidAddress(input)) {
          setRecipientAddress(input);
          setResolvedName(null);
        } else {
          setNameResolutionError('Invalid address');
          setRecipientAddress('');
        }
      } catch {
        setNameResolutionError('Failed to resolve address');
        setRecipientAddress('');
      } finally {
        setIsResolvingName(false);
      }
    };

    const debounceTimer = setTimeout(resolveRecipient, 500);
    return () => clearTimeout(debounceTimer);
  }, [recipientInput, sendToSelf, recipientAddress, resolvedName]);

  // Search Envoi names as user types
  useEffect(() => {
    const trimmed = recipientInput.trim();

    if (!trimmed || !isEnvoiEnabled || sendToSelf) {
      setSearchResults([]);
      setIsSearchingNames(false);
      return;
    }

    const normalized = trimmed.toLowerCase();

    // Skip if already resolved to this name
    if (resolvedName && resolvedName.toLowerCase() === normalized) {
      setSearchResults([]);
      setIsSearchingNames(false);
      return;
    }

    // Skip if it's a valid address
    if (algosdk.isValidAddress(trimmed)) {
      setSearchResults([]);
      setIsSearchingNames(false);
      return;
    }

    // Only search if input looks like a name
    const looksLikeName =
      /^[a-z0-9-_.]+$/.test(normalized) && normalized.length >= 2;
    if (!looksLikeName) {
      setSearchResults([]);
      setIsSearchingNames(false);
      return;
    }

    let cancelled = false;

    const runSearch = async () => {
      try {
        setIsSearchingNames(true);
        const envoiService = getEnvoi();
        const results = (await envoiService?.searchNames(normalized)) ?? [];
        if (cancelled) return;

        // Deduplicate by address and limit to 5 results
        const uniqueResults = results
          .filter(
            (result, index, arr) =>
              arr.findIndex((item) => item.address === result.address) === index
          )
          .slice(0, 5);

        setSearchResults(uniqueResults);
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to search Envoi names:', error);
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
  }, [recipientInput, resolvedName, isEnvoiEnabled, sendToSelf]);

  // Handle search result selection
  const handleSearchResultSelect = useCallback((result: EnvoiSearchResult) => {
    setRecipientInput(result.name);
    setResolvedName(result.name);
    setRecipientAddress(result.address);
    setNameResolutionError(null);
    setSearchResults([]);
    setIsSearchingNames(false);
  }, []);

  // Handle recipient selection from modal
  const handleRecipientSelect = useCallback(
    (address: string, label?: string) => {
      setRecipientInput(address);
      setRecipientAddress(address);
      setResolvedName(label || null);
      setNameResolutionError(null);
      setIsRecipientModalVisible(false);
    },
    []
  );

  // Claims sign with activeAccount on CLAIM_NETWORK_ID. A post-quantum signer
  // can't claim in this version, so no group is built for it; 'loading' holds
  // the build back until the signer is known.
  const postQuantumSigner = usePostQuantumSigner(
    activeAccount?.address,
    CLAIM_NETWORK_ID
  );

  const buildClaim = useCallback(
    (forceMbrPayment = false) => {
      if (
        postQuantumSigner !== false ||
        !activeAccount?.address ||
        !algosdk.isValidAddress(finalRecipientAddress)
      )
        return undefined;
      return Arc200TransactionService.buildArc200TransferFromGroup({
        contractId: claimableItem.contractId,
        from: claimableItem.owner,
        to: finalRecipientAddress,
        amount: claimableItem.amount,
        sender: activeAccount.address,
        note: `Claiming ${claimableItem.tokenSymbol} from approval`,
        networkId: CLAIM_NETWORK_ID,
        forceMbrPayment,
      });
    },
    [activeAccount, finalRecipientAddress, claimableItem, postQuantumSigner]
  );
  const {
    group: txnGroup,
    fee: estimatedFee,
    recover,
    buildError,
    retry,
  } = useArc200Confirmation(buildClaim);

  // Handle claim - navigate to universal signing screen
  const handleClaim = useCallback(async () => {
    if (!activeAccount?.address || !finalRecipientAddress) {
      Alert.alert('Error', 'Missing account or recipient address');
      return;
    }

    if (!algosdk.isValidAddress(finalRecipientAddress)) {
      Alert.alert('Error', 'Invalid recipient address');
      return;
    }

    setIsClaiming(true);

    try {
      if (!txnGroup) return;
      assertActiveNetwork(CLAIM_NETWORK_ID);
      hasSubmittedRef.current = false;

      // Encode transactions as base64 for UniversalTransactionSigning
      const base64Transactions = txnGroup.txnBytes.map((txnBytes) =>
        Buffer.from(txnBytes).toString('base64')
      );

      // Register callbacks in the callback registry to avoid serialization warnings
      const callbackId = registerNavigationCallbacks({
        onSuccess: async (result: any) => {
          // Guard against double submission
          if (hasSubmittedRef.current) {
            console.log('Transaction already submitted, skipping duplicate');
            return;
          }

          // Submit the signed transactions to Voi network. Set when it was,
          // or may have been, submitted and is not confirmed: pending, never
          // failed, and the latch stays held so the group can't submit again.
          let unsettled: ErrorAlertContent | undefined;
          try {
            const networkService = NetworkService.getInstance(CLAIM_NETWORK_ID);
            // DR-1: a `null` slot means the signer DECLINED that entry
            // (ARC-0001). `Buffer.from(null, 'base64')` would throw a bare
            // TypeError here; submitting a hole would corrupt the group. Fail
            // with an explicit, debuggable message instead.
            const rawSigned = result.signedTransactions as (string | null)[];
            if (rawSigned.some((txn) => txn === null || txn === undefined)) {
              throw new Error(
                'The wallet declined to sign part of this claim group, so nothing was submitted.'
              );
            }
            const signedTxns = rawSigned.map(
              (txn) => new Uint8Array(Buffer.from(txn as string, 'base64'))
            );
            // A lock or background after signing withholds the send (TASK-531).
            // Checked before the latch is taken, with no await before the submit.
            if (flowLapsedSince(result.lapseEpoch)) {
              Alert.alert(FLOW_LAPSE_TITLE, FLOW_WITHHELD_BEFORE_SEND_MESSAGE);
              return;
            }
            // So is a network switch since signing: nothing is sent, the
            // latch stays open and the group never goes to recovery.
            try {
              assertActiveNetwork(CLAIM_NETWORK_ID);
            } catch (networkError) {
              Alert.alert(
                'Claim Failed',
                networkError instanceof Error
                  ? networkError.message
                  : String(networkError)
              );
              return;
            }
            hasSubmittedRef.current = true;
            // Through submitTransaction, so an ambiguous send is resent with
            // the same bytes and reconciled by txid, never reported as a
            // failure (TASK-440 #8, TASK-451).
            const { confirmed } =
              await networkService.submitTransaction(signedTxns);
            if (!confirmed) unsettled = PENDING_TRANSACTION_ALERT;
          } catch (submitError) {
            unsettled = toUnsettledTransactionAlert(submitError);
            if (!unsettled) {
              // Hold the latch THROUGH recovery (a second success callback for
              // the old group must not submit while recover() awaits), then
              // release it on every path, so the reconfirmed group can submit
              // through this same callback (TASK-418 + TASK-416).
              let recoveryResult: Awaited<ReturnType<typeof recover>> = false;
              try {
                recoveryResult = await recover(submitError, txnGroup);
              } catch {
                // A failed recovery is no recovery: show the original error.
                recoveryResult = false;
              } finally {
                hasSubmittedRef.current = false;
              }
              if (recoveryResult) {
                navigation.goBack();
                if (recoveryResult === 'rebuilt')
                  Alert.alert('Confirm Again', ARC200_RECONFIRM_MESSAGE);
                return;
              }
              const message =
                submitError instanceof Error
                  ? submitError.message
                  : 'Failed to submit transaction';
              Alert.alert('Submission Failed', message);
              return;
            }
          }

          // Navigate back to claimable tokens list with pending refresh
          navigation.dispatch(
            CommonActions.reset({
              index: 1,
              routes: [
                { name: 'HomeMain' },
                {
                  name: 'ClaimableTokens',
                  params: {
                    pendingRefresh: true,
                    claimedItemIds: [claimableItem.id],
                  },
                },
              ],
            })
          );
          if (unsettled) Alert.alert(unsettled.title, unsettled.message);
        },
        onReject: async () => {
          // User cancelled - just go back
          navigation.goBack();
        },
      });

      // Navigate to UniversalTransactionSigning screen with Voi network
      navigation.navigate('UniversalTransactionSigning' as any, {
        transactions: base64Transactions,
        account: activeAccount,
        title: `Claim ${claimableItem.tokenSymbol}`,
        networkId: CLAIM_NETWORK_ID,
        callbackId,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to build claim transaction';
      Alert.alert('Claim Failed', message);
    } finally {
      setIsClaiming(false);
    }
  }, [
    activeAccount,
    finalRecipientAddress,
    claimableItem,
    navigation,
    txnGroup,
    recover,
  ]);

  const canClaim =
    postQuantumSigner === false &&
    activeAccount?.address &&
    finalRecipientAddress &&
    algosdk.isValidAddress(finalRecipientAddress) &&
    !!txnGroup &&
    !isClaiming &&
    !isResolvingName;

  const normalizedImageUrl = normalizeAssetImageUrl(
    claimableItem.tokenImageUrl
  );

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Claim Token"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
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
              label={isClaiming ? 'Claiming...' : 'Claim Tokens'}
              variant="primary"
              size="lg"
              onPress={handleClaim}
              disabled={!canClaim}
              loading={isClaiming}
              icon="flash"
              style={styles.claimButton}
            />
          }
          footerStyle={styles.footer}
          footerTestID="claim-token-footer"
        >
          {/* Token Info Card */}
          <GlassCard variant="medium" padding="md" style={styles.tokenCard}>
            <View style={styles.tokenHeader}>
              {normalizedImageUrl && !imageError ? (
                <Image
                  source={{ uri: normalizedImageUrl }}
                  style={styles.tokenImage}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                  recyclingKey={normalizedImageUrl}
                  onError={() => setImageError(true)}
                />
              ) : (
                <View style={styles.tokenImagePlaceholder}>
                  <Ionicons
                    name="disc"
                    size={32}
                    color={styles.placeholderIcon.color}
                  />
                </View>
              )}
              <View style={styles.tokenInfo}>
                <View style={styles.tokenNameRow}>
                  <Text style={styles.tokenName}>
                    {claimableItem.tokenName}
                  </Text>
                  {claimableItem.tokenVerified && (
                    <Ionicons
                      name="checkmark-circle"
                      size={16}
                      color={theme.colors.success}
                      style={styles.verifiedIcon}
                    />
                  )}
                </View>
                <Text style={styles.tokenSymbol}>
                  {claimableItem.tokenSymbol}
                </Text>
              </View>
            </View>

            <View style={styles.amountContainer}>
              <Text style={styles.amountLabel}>Amount to Claim</Text>
              <Text style={styles.amount}>
                {formatTokenAmount(
                  claimableItem.amount,
                  claimableItem.tokenDecimals
                )}
              </Text>
              <Text style={styles.amountSymbol}>
                {claimableItem.tokenSymbol}
              </Text>
            </View>

            <View style={styles.ownerInfo}>
              <Text style={styles.ownerLabel}>From</Text>
              <Text style={styles.ownerAddress}>
                {claimableItem.ownerEnvoiName ||
                  formatAddress(claimableItem.owner)}
              </Text>
            </View>
          </GlassCard>

          {/* Recipient Selection */}
          <GlassCard variant="medium" padding="md" style={styles.recipientCard}>
            <View style={styles.recipientToggle}>
              <Text style={styles.recipientLabel}>Send to myself</Text>
              <ThemedSwitch value={sendToSelf} onValueChange={setSendToSelf} />
            </View>

            {!sendToSelf && (
              <View style={styles.customRecipientContainer}>
                <Text style={styles.inputLabel}>Recipient Address</Text>
                <View style={styles.inputWrapper}>
                  <TextInput
                    style={styles.input}
                    placeholder="Enter address or .voi name"
                    placeholderTextColor={themeColors.placeholder}
                    value={recipientInput}
                    onChangeText={setRecipientInput}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <View style={styles.inputButtonsContainer}>
                    <TouchableOpacity
                      style={styles.inputButton}
                      onPress={() => setIsRecipientModalVisible(true)}
                      accessibilityRole="button"
                      accessibilityLabel="Choose recipient account"
                    >
                      <Ionicons
                        name="people"
                        size={22}
                        color={themeColors.primary}
                      />
                    </TouchableOpacity>
                  </View>
                  {isResolvingName && (
                    <ActivityIndicator
                      size="small"
                      color={theme.colors.primary}
                      style={styles.inputLoader}
                    />
                  )}
                </View>
                {isEnvoiEnabled && isSearchingNames && (
                  <View style={styles.searchStatus}>
                    <ActivityIndicator
                      size="small"
                      color={theme.colors.primary}
                    />
                    <Text style={styles.searchStatusText}>
                      Searching Envoi...
                    </Text>
                  </View>
                )}
                {nameResolutionError && (
                  <Text style={styles.errorText}>{nameResolutionError}</Text>
                )}
                {resolvedName && recipientAddress && (
                  <Text style={styles.resolvedText}>
                    Resolved: {resolvedName} → {formatAddress(recipientAddress)}
                  </Text>
                )}
                {!resolvedName &&
                  recipientAddress &&
                  !isLikelyEnvoiName(recipientInput) && (
                    <Text style={styles.addressText}>
                      {formatAddress(recipientAddress)}
                    </Text>
                  )}
                {/* Envoi Search Results */}
                {searchResults.length > 0 && (
                  <View style={styles.searchResults}>
                    {searchResults.map((result, index) => (
                      <TouchableOpacity
                        key={`${result.name}-${result.address}`}
                        style={[
                          styles.searchResultItem,
                          index === searchResults.length - 1 &&
                            styles.searchResultItemLast,
                        ]}
                        onPress={() => handleSearchResultSelect(result)}
                        activeOpacity={0.8}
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
              </View>
            )}
          </GlassCard>

          {postQuantumSigner === true && (
            <NoticeSurface tone="error" style={styles.postQuantumNotice}>
              <Text style={styles.postQuantumNoticeText}>
                {POST_QUANTUM_CLAIM_COPY}
              </Text>
            </NoticeSurface>
          )}
          {!!buildError && (
            <ErrorStateView
              error={buildError}
              onRetry={retry}
              variant="inline"
              fallbackMessage="Unable to prepare transaction. Please retry."
            />
          )}
          {/* Fee Estimate */}
          <GlassCard variant="medium" style={styles.feeCard}>
            <View style={styles.feeContainer}>
              <Text style={styles.feeLabel}>Estimated Fee</Text>
              <Text style={styles.feeValue}>
                {(estimatedFee / 1_000_000).toFixed(6)} VOI
              </Text>
            </View>
          </GlassCard>
        </KeyboardAwareScrollView>

        {/* Account Recipient Modal */}
        <AccountRecipientModal
          isVisible={isRecipientModalVisible}
          onClose={() => setIsRecipientModalVisible(false)}
          onAccountSelect={handleRecipientSelect}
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
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      paddingHorizontal: 16,
      paddingVertical: theme.spacing.sm,
    },
    scrollContent: {
      padding: 16,
      paddingBottom: 32,
    },
    tokenCard: {
      marginBottom: 16,
    },
    tokenHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 24,
    },
    tokenImage: {
      width: 56,
      height: 56,
      borderRadius: 28,
      marginRight: 16,
    },
    tokenImagePlaceholder: {
      width: 56,
      height: 56,
      borderRadius: 28,
      backgroundColor: theme.colors.surface,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: 16,
    },
    placeholderIcon: {
      color: theme.colors.primaryDark,
    },
    tokenInfo: {
      flex: 1,
    },
    tokenNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    tokenName: {
      flexShrink: 1,
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
    },
    verifiedIcon: {
      marginLeft: 6,
    },
    tokenSymbol: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    amountContainer: {
      alignItems: 'center',
      paddingVertical: 20,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      marginBottom: 16,
    },
    amountLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: 8,
    },
    amount: {
      textAlign: 'center',
      fontVariant: ['tabular-nums'],
      fontSize: 36,
      fontWeight: '700',
      color: theme.colors.text,
    },
    amountSymbol: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 4,
    },
    ownerInfo: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    ownerLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    ownerAddress: {
      marginLeft: 'auto',
      textAlign: 'right',
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      fontWeight: '500',
    },
    recipientCard: {
      marginBottom: 16,
    },
    recipientToggle: {
      minHeight: 44,
      gap: theme.spacing.sm,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    recipientLabel: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      fontWeight: '500',
    },
    customRecipientContainer: {
      marginTop: 16,
      paddingTop: 16,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    inputLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: 8,
    },
    inputWrapper: {
      borderColor: theme.colors.inputBorder,
      borderWidth: 1,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.surface,
      borderRadius: theme.borderRadius.md,
    },
    input: {
      flex: 1,
      paddingHorizontal: 16,
      paddingVertical: 12,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
    },
    inputButtonsContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingRight: 8,
    },
    inputButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    inputLoader: {
      position: 'absolute',
      right: 50,
    },
    errorText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.error,
      marginTop: 6,
    },
    postQuantumNotice: {
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.sm,
      marginTop: 6,
    },
    postQuantumNoticeText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.error,
      textAlign: 'center',
    },
    resolvedText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.success,
      marginTop: 6,
    },
    addressText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 6,
    },
    searchStatus: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 6,
    },
    searchStatusText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.primaryDark,
      marginLeft: 6,
    },
    searchResults: {
      marginTop: theme.spacing.sm,
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      borderRadius: theme.borderRadius.lg,
      overflow: 'hidden',
    },
    searchResultItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    searchResultItemLast: {
      borderBottomWidth: 0,
    },
    searchResultAvatar: {
      width: 36,
      height: 36,
      borderRadius: 18,
      marginRight: 10,
      backgroundColor: theme.colors.surface,
    },
    searchResultFallbackAvatar: {
      width: 36,
      height: 36,
      borderRadius: 18,
      marginRight: 10,
      backgroundColor: theme.colors.surface,
      justifyContent: 'center',
      alignItems: 'center',
    },
    searchResultFallbackText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    searchResultContent: {
      flex: 1,
    },
    searchResultName: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
      color: theme.colors.text,
    },
    searchResultAddress: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    feeCard: { marginBottom: theme.spacing.sm },
    feeContainer: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    feeLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    feeValue: {
      textAlign: 'right',
      marginLeft: 'auto',
      flexShrink: 1,
      fontVariant: ['tabular-nums'],
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
      fontWeight: '700',
    },
    claimButton: {
      marginTop: 8,
    },
  });
