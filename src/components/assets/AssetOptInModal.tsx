import { columnStyle } from '@/constants/layout';
import { GlassButton } from '@/components/common/GlassButton';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useMotion } from '@/hooks/useMotion';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Keyboard,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  StyleSheet,
  NativeSyntheticEvent,
  NativeScrollEvent,
} from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { Ionicons } from '@/components/common/Ionicons';
import {
  submitAsaOptIn,
  validateAsaOptIn,
} from '../../services/transactions/asa';
import { NetworkService, AssetSearchResult } from '../../services/network';
import UnifiedAuthModal from '../UnifiedAuthModal';
import { useWalletStore, useActiveAccount } from '../../store';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NetworkId } from '@/types/network';
import { getNetworkConfig } from '@/services/network/config';
import { useCurrentNetwork } from '@/store/networkStore';
import NetworkBadge from '@/components/network/NetworkBadge';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';
import { formatBaseUnitsToAmount } from '@/utils/bigint';

interface AssetOptInModalProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export default function AssetOptInModal({
  visible,
  onClose,
  onSuccess,
}: AssetOptInModalProps) {
  const styles = useThemedStyles(createStyles);
  const { reduced } = useMotion();
  const themeColors = useThemeColors();
  const insets = useSafeAreaInsets();
  const activeAccount = useActiveAccount();
  // Assets are searched and opted into on the active network only.
  const currentNetwork = useCurrentNetwork();
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  // The results and the network they were found on: asset ids repeat across
  // networks, so results from a network that is no longer active are dropped.
  const [searchState, setSearchState] = useState<{
    networkId: NetworkId;
    results: AssetSearchResult[];
  }>({ networkId: currentNetwork, results: [] });
  const searchNetworkId = searchState.networkId;
  const searchResults =
    searchNetworkId === currentNetwork ? searchState.results : [];
  const setSearchResults = (
    update:
      | AssetSearchResult[]
      | ((previous: AssetSearchResult[]) => AssetSearchResult[]),
    networkId: NetworkId = currentNetwork
  ) =>
    setSearchState((previous) => ({
      networkId,
      results:
        typeof update === 'function'
          ? update(previous.networkId === networkId ? previous.results : [])
          : update,
    }));
  const [selectedAsset, setSelectedAsset] = useState<AssetSearchResult | null>(
    null
  );
  // The network the selected asset was found on. Validation, the opt-in and
  // its confirmation use it, so a switch after selecting makes the opt-in
  // refuse rather than act on another network's asset with the same id.
  const [selectedNetworkId, setSelectedNetworkId] =
    useState<NetworkId>(currentNetwork);
  const [mbrCost, setMbrCost] = useState<number>(0);
  const [error, setError] = useState<string>('');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  // A cover unmounts the authentication step inside the Modal, and showing it
  // again would prompt again, even while an opt-in is being submitted. So a
  // cover closes the step; the selected asset and isProcessing stay.
  const covered = useCoverPaused();
  if (covered && showAuthModal) setShowAuthModal(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextToken, setNextToken] = useState<string | undefined>(undefined);
  const refreshAllBalances = useWalletStore(
    (state) => state.refreshAllBalances
  );

  // A check of a selected asset can settle long after the person moved on, so
  // only the newest selection may write its result.
  const selectionRef = useRef(0);

  const reset = useCallback(() => {
    selectionRef.current++;
    setSearchQuery('');
    setSearchState((previous) => ({ ...previous, results: [] }));
    setSelectedAsset(null);
    setError('');
    setMbrCost(0);
    setLoadingMore(false);
    setHasMore(false);
    setNextToken(undefined);
    setShowAuthModal(false);
    setIsProcessing(false);
  }, []);

  useEffect(() => {
    if (!visible) {
      reset();
    }
  }, [visible, reset]);

  const searchAssets = async (loadMore = false) => {
    if (!searchQuery.trim()) {
      setError('Please enter an Asset ID or name');
      return;
    }

    if (loadMore) {
      setLoadingMore(true);
    } else {
      selectionRef.current++;
      setSearching(true);
      setError('');
      setSearchResults([]);
      setSelectedAsset(null);
      setNextToken(undefined);
    }

    try {
      // Use the new search functionality with pagination
      const tokenToUse = loadMore ? nextToken : undefined;
      const networkId = currentNetwork;
      const networkService = NetworkService.getInstance(networkId);
      const response = await networkService.searchAssets(
        searchQuery.trim(),
        20,
        tokenToUse
      );

      if (response.assets.length === 0 && !loadMore) {
        setError('No assets found');
        return;
      }

      if (loadMore) {
        setSearchResults((prev) => [...prev, ...response.assets], networkId);
      } else {
        setSearchResults(response.assets, networkId);
      }

      setNextToken(response.nextToken);
      setHasMore(!!response.nextToken);

      // Debug logging
      console.log('Modal search response:', {
        assetsCount: response.assets.length,
        nextToken: response.nextToken,
        hasMore: !!response.nextToken,
        loadMore,
      });
    } catch (err) {
      setError(
        `Error searching for assets: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      if (loadMore) {
        setLoadingMore(false);
      } else {
        setSearching(false);
      }
    }
  };

  const loadMoreAssets = () => {
    if (hasMore && !loadingMore) {
      searchAssets(true);
    }
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
    const paddingToBottom = 100; // Trigger load more when 100px from bottom

    if (
      layoutMeasurement.height + contentOffset.y >=
      contentSize.height - paddingToBottom
    ) {
      loadMoreAssets();
    }
  };

  const selectAsset = async (result: AssetSearchResult) => {
    const selection = ++selectionRef.current;
    setError('');

    if (!activeAccount) {
      setError('No active account found');
      return;
    }

    try {
      setSelectedAsset(result);
      setSelectedNetworkId(searchNetworkId);

      // Validate opt-in possibility
      const validation = await validateAsaOptIn(
        activeAccount.address,
        result.assetId,
        searchNetworkId
      );
      if (selection !== selectionRef.current) return;

      if (!validation.valid) {
        setError(validation.error || 'Cannot opt-in to this asset');
      } else {
        setMbrCost(validation.mbrCost || 100000);
      }
    } catch (err) {
      if (selection !== selectionRef.current) return;
      setError(
        `Error validating asset: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleOptIn = () => {
    if (!selectedAsset) {
      return;
    }

    setError('');
    Keyboard.dismiss();
    setShowAuthModal(true);
  };

  const handleAuthSuccess = async (pin?: string) => {
    if (!selectedAsset || !activeAccount) {
      return;
    }

    setIsProcessing(true);
    setError('');

    try {
      const { txId, confirmed } = await submitAsaOptIn(
        selectedAsset.assetId,
        activeAccount.address,
        selectedNetworkId,
        pin
      );

      if (!confirmed) {
        const networkService = NetworkService.getInstance(selectedNetworkId);
        await networkService.waitForConfirmation(txId, 4);
      }
      await refreshAllBalances({ force: true });

      // Close before the alert here and below. On Android a lock and unlock
      // puts the sheet back above an alert raised before it, with Opt In
      // offered again. The authentication step closes in the same commit, so it
      // cannot offer Confirm once more while the sheet slides away.
      setShowAuthModal(false);
      onSuccess();
      onClose();
      Alert.alert('Success', `Successfully opted into ${selectedAsset.name}`);
    } catch (err) {
      // Submitted but not confirmed is not a failure, and the Opt In button
      // must not invite a resend (TASK-447).
      const unsettled = toUnsettledTransactionAlert(err);
      if (unsettled) {
        setShowAuthModal(false);
        onClose();
        Alert.alert(unsettled.title, unsettled.message);
        return;
      }
      setError(
        `Failed to opt-in: ${err instanceof Error ? err.message : String(err)}`
      );
      setShowAuthModal(false);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleAuthCancel = () => {
    if (!isProcessing) {
      setShowAuthModal(false);
    }
  };

  // Closing resets the sheet, so while an opt-in is being submitted it stays
  // open: reopened, it would offer the same opt-in for signing again.
  const handleClose = () => {
    if (!isProcessing) onClose();
  };

  return (
    <AppModal
      visible={visible}
      animationType={reduced ? 'fade' : 'slide'}
      presentationStyle="pageSheet"
      onRequestClose={showAuthModal ? handleAuthCancel : handleClose}
      onLink={showAuthModal ? undefined : handleClose}
    >
      <View
        style={[
          styles.container,
          { paddingTop: insets.top, paddingBottom: insets.bottom },
        ]}
        accessibilityElementsHidden={showAuthModal}
        importantForAccessibility={
          showAuthModal ? 'no-hide-descendants' : 'auto'
        }
      >
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity
            onPress={handleClose}
            disabled={isProcessing}
            style={styles.closeButton}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <Ionicons name="close" size={24} color={themeColors.text} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Add Asset</Text>
          <View style={styles.headerSpacer} />
        </View>

        <KeyboardAwareScrollView
          style={styles.scrollView}
          onScroll={handleScroll}
          scrollEventThrottle={400}
          extraScrollHeight={50}
        >
          {/* The network the search and the opt-in use: the active one */}
          <View style={styles.networkSection}>
            <NetworkBadge />
          </View>

          {/* Search Input */}
          <View style={styles.searchSection}>
            <Text style={styles.inputLabel}>Asset Search</Text>
            <View style={styles.searchInputContainer}>
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Enter Asset ID or name"
                placeholderTextColor={themeColors.textMuted}
                style={styles.searchInput}
                editable={!isProcessing}
                onSubmitEditing={() => searchAssets()}
                returnKeyType="search"
              />
              <TouchableOpacity
                onPress={() => searchAssets()}
                disabled={searching || isProcessing}
                style={styles.searchButton}
                accessibilityRole="button"
                accessibilityLabel="Search assets"
                accessibilityState={{
                  busy: searching,
                  disabled: searching || isProcessing,
                }}
              >
                {searching ? (
                  <ActivityIndicator size="small" color={themeColors.primary} />
                ) : (
                  <Ionicons
                    name="search"
                    size={20}
                    color={themeColors.primary}
                  />
                )}
              </TouchableOpacity>
            </View>
          </View>

          {/* Error Message */}
          {error && (
            <NoticeSurface tone="error" style={styles.errorContainer}>
              <Text style={styles.errorText}>{error}</Text>
            </NoticeSurface>
          )}

          {/* Search Results */}
          {searchResults.length > 0 && !selectedAsset && (
            <GlassSurface
              level={2}
              noBlur
              style={styles.searchResultsContainer}
            >
              <Text style={styles.searchResultsTitle}>
                Search Results ({searchResults.length}
                {hasMore ? '+' : ''})
              </Text>
              {searchResults.map((result) => (
                <TouchableOpacity
                  key={result.assetId}
                  style={styles.searchResultItem}
                  onPress={() => selectAsset(result)}
                >
                  <View style={styles.searchResultContent}>
                    <Text style={styles.searchResultName}>{result.name}</Text>
                    {result.unitName && (
                      <Text style={styles.searchResultSymbol}>
                        {result.unitName}
                      </Text>
                    )}
                    <Text style={styles.searchResultId}>
                      ID: {result.assetId}
                    </Text>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={20}
                    color={themeColors.textMuted}
                  />
                </TouchableOpacity>
              ))}

              {/* Load More Indicator */}
              {loadingMore && (
                <View style={styles.loadingMoreContainer}>
                  <ActivityIndicator size="small" color={themeColors.primary} />
                  <Text style={styles.loadingMoreText}>
                    Loading more assets...
                  </Text>
                </View>
              )}

              {/* Load More Button (fallback for manual loading) */}
              {hasMore && !loadingMore && (
                <TouchableOpacity
                  style={styles.loadMoreButton}
                  onPress={loadMoreAssets}
                >
                  <Ionicons
                    name="chevron-down"
                    size={20}
                    color={themeColors.primary}
                  />
                  <Text style={styles.loadMoreText}>Load More Assets</Text>
                </TouchableOpacity>
              )}
            </GlassSurface>
          )}

          {/* Selected Asset Info */}
          {selectedAsset && !error && (
            <GlassSurface level={2} noBlur style={styles.assetInfoContainer}>
              <Text style={styles.assetName}>{selectedAsset.name}</Text>
              {selectedAsset.unitName && (
                <Text style={styles.assetUnitName}>
                  {selectedAsset.unitName}
                </Text>
              )}

              <View style={styles.assetDetails}>
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Asset ID</Text>
                  <Text style={styles.detailValue}>
                    {selectedAsset.assetId}
                  </Text>
                </View>
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Total Supply</Text>
                  <Text style={styles.detailValue}>
                    {formatBaseUnitsToAmount(
                      selectedAsset.total,
                      selectedAsset.decimals
                    )}
                  </Text>
                </View>
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Decimals</Text>
                  <Text style={styles.detailValue}>
                    {selectedAsset.decimals}
                  </Text>
                </View>
              </View>

              {/* MBR Cost Warning */}
              <NoticeSurface tone="warning" style={styles.warningContainer}>
                <View style={styles.warningContent}>
                  <Ionicons
                    name="information-circle"
                    size={16}
                    color={themeColors.warning}
                  />
                  <Text style={styles.warningText}>
                    Opting in requires {(mbrCost / 1000000).toFixed(1)}{' '}
                    {getNetworkConfig(selectedNetworkId).nativeToken} to be
                    locked for minimum balance
                  </Text>
                </View>
              </NoticeSurface>
            </GlassSurface>
          )}

          {/* Action Buttons */}
          {selectedAsset && !error && (
            <View style={styles.actionButtons}>
              <GlassButton
                variant="secondary"
                label="Cancel"
                onPress={onClose}
                disabled={isProcessing}
                style={styles.cancelButton}
              />
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Opt In"
                accessibilityState={{ busy: isProcessing }}
                onPress={handleOptIn}
                disabled={isProcessing}
                style={styles.optInButton}
              >
                {isProcessing ? (
                  <ActivityIndicator
                    size="small"
                    color={themeColors.buttonText}
                  />
                ) : (
                  <Text style={styles.optInButtonText}>Opt In</Text>
                )}
              </TouchableOpacity>
            </View>
          )}
        </KeyboardAwareScrollView>
      </View>

      <UnifiedAuthModal
        inline
        visible={showAuthModal}
        onSuccess={handleAuthSuccess}
        onCancel={handleAuthCancel}
        title="Authorize Asset Opt-In"
        message={
          selectedAsset
            ? `Authenticate to opt into ${selectedAsset.name}`
            : 'Authenticate to complete the opt-in'
        }
        purpose="sign_transaction"
        isProcessing={isProcessing}
      />
    </AppModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.modalBackground,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
    },
    header: {
      ...columnStyle,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    closeButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.surfaceAlt,
      borderRadius: theme.borderRadius.pill,
    },
    headerTitle: { ...theme.typography.heading2, color: theme.colors.text },
    headerSpacer: {
      width: 44,
    },
    scrollView: {
      ...columnStyle,
      flex: 1,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
    },
    networkSection: {
      marginBottom: theme.spacing.lg,
    },
    searchSection: {
      marginBottom: theme.spacing.xl,
    },
    inputLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs,
    },
    searchInputContainer: {
      flexDirection: 'row',
      backgroundColor: theme.colors.surfaceAlt,
      borderColor: theme.colors.inputBorder,
      borderWidth: 1,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      alignItems: 'center',
    },
    searchInput: {
      minHeight: 44,
      flex: 1,
      color: theme.colors.text,
      fontSize: theme.typography.body.fontSize,
    },
    searchButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    errorContainer: {
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.sm,
      marginBottom: theme.spacing.md,
    },
    errorText: {
      color: theme.colors.error,
      fontSize: theme.typography.body.fontSize,
    },
    searchResultsContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
    },
    searchResultsTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    searchResultItem: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      paddingVertical: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    searchResultContent: {
      flex: 1,
    },
    searchResultName: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.xs / 2,
    },
    searchResultSymbol: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs / 2,
    },
    searchResultId: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    loadMoreButton: {
      minHeight: 44,
      backgroundColor: theme.colors.background,
      borderColor: theme.colors.primary,
      borderWidth: 1,
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.sm,
      marginTop: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs,
    },
    loadMoreText: {
      color: theme.colors.primaryDark,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    loadingMoreContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.spacing.md,
      gap: theme.spacing.xs,
    },
    loadingMoreText: {
      color: theme.colors.textSecondary,
      fontSize: theme.typography.body.fontSize,
    },
    assetInfoContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
    },
    assetName: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.xs,
    },
    assetUnitName: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.md,
    },
    assetDetails: {
      gap: theme.spacing.sm,
    },
    detailRow: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      paddingVertical: theme.spacing.sm,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    detailLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    detailValue: {
      flexShrink: 1,
      marginLeft: 'auto',
      textAlign: 'right',
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.text,
    },
    warningContainer: {
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    warningContent: {
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    warningText: {
      color: theme.colors.warning,
      fontSize: theme.typography.body.fontSize,
      marginLeft: theme.spacing.xs,
      flex: 1,
    },
    actionButtons: {
      paddingBottom: theme.spacing.xl,
      flexDirection: 'row',
      gap: theme.spacing.sm,
    },
    cancelButton: { flex: 1 },
    optInButton: {
      ...theme.glowShadows.md,
      borderColor: theme.colors.glassBorder,
      borderWidth: 1,
      minHeight: 48,
      justifyContent: 'center',
      flex: 1,
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      alignItems: 'center',
    },
    optInButtonText: {
      color: theme.colors.buttonText,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
  });
