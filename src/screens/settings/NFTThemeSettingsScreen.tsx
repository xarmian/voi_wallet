import {
  TabBarForm,
  useTabBarLayout,
} from '@/components/navigation/TabBarInsets';
import React, {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
} from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { Theme } from '@/constants/themes';
import { useActiveAccount } from '@/store/walletStore';
import { NFTService } from '@/services/nft';
import {
  networksWithCapability,
  networkCapability,
} from '@/services/network/config';
import { NFTToken, ARC72Collection } from '@/types/nft';
import { useTheme } from '@/contexts/ThemeContext';
import { safeDappText } from '@/utils/dappText';
import CollectionBrowser from '@/components/nft/CollectionBrowser';
import NFTGridView from '@/components/nft/NFTGridView';
import { NFTBackground } from '@/components/common/NFTBackground';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import UniversalHeader from '@/components/common/UniversalHeader';

type TabType = 'my-nfts' | 'browse-collections';
type ViewMode = 'my-nfts' | 'browse-collections' | 'collection-tokens';

/** `open` starts from nothing; `refresh` keeps what is shown until it succeeds. */
type Load = 'open' | 'refresh' | 'more';

const LOAD_ERROR = "Couldn't load your NFTs.";
const COLLECTION_LOAD_ERROR = "Couldn't load this collection's NFTs.";

export default function NFTThemeSettingsScreen() {
  const tabBar = useTabBarLayout();
  const navigation = useNavigation();
  const { theme, setNFTTheme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const activeAccount = useActiveAccount();
  // The theme uses the first NFT-enabled network regardless of the active network.
  const themeNetwork = networksWithCapability('nfts').find(
    (id) => networkCapability(id, 'nfts')?.provider === 'arc72'
  );

  // Track the active account address so an in-flight collection/ownership load
  // can detect a mid-flight account switch and refuse to write a stale result
  // (the HomeScreen:546 ref-recheck pattern applied to an account-keyed load).
  const activeAccountAddressRef = useRef(activeAccount?.address);
  useEffect(() => {
    activeAccountAddressRef.current = activeAccount?.address;
  }, [activeAccount?.address]);

  // State management
  const [activeTab, setActiveTab] = useState<TabType>('my-nfts');
  const [viewMode, setViewMode] = useState<ViewMode>('my-nfts');

  // My NFTs data
  const [owned, setOwned] = useState<{
    address: string;
    tokens: NFTToken[];
  } | null>(null);
  const [ownedFailure, setOwnedFailure] = useState<{
    address: string;
    error: unknown;
  } | null>(null);
  // Counts loads, so an older one's failure says nothing about the newest.
  const ownedRun = useRef(0);
  const hasMyNFTs = !!owned && owned.address === activeAccount?.address;
  const myNFTs = hasMyNFTs ? owned.tokens : [];
  const myNFTsFailed =
    !!ownedFailure && ownedFailure.address === activeAccount?.address;
  const isLoadingMyNFTs = !hasMyNFTs && !myNFTsFailed;
  const [refreshing, setRefreshing] = useState(false);
  const [processingNFT, setProcessingNFT] = useState<string | null>(null);

  // Collection tokens data
  const [selectedCollection, setSelectedCollection] =
    useState<ARC72Collection | null>(null);
  const [collectionTokens, setCollectionTokens] = useState<NFTToken[]>([]);
  const [isLoadingCollectionTokens, setIsLoadingCollectionTokens] =
    useState(false);
  const [ownershipMap, setOwnershipMap] = useState<Set<string>>(new Set());
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextToken, setNextToken] = useState<string | undefined>();
  const [hasMore, setHasMore] = useState(false);
  const [tokensError, setTokensError] = useState<unknown>(null);
  // Counts openings and reloads of a collection; only the newest one's
  // answers count.
  const tokensRun = useRef(0);

  // Load my NFTs on open and when the active account changes
  useEffect(() => {
    if (viewMode === 'my-nfts' && activeAccount) {
      loadMyNFTs();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load on mount, keyed on account-address/viewMode; activeAccount is tracked via its stable .address slice and loadMyNFTs is read at that commit, so neither should re-trigger on object/function identity.
  }, [activeAccount?.address, viewMode, themeNetwork]);

  // Reset the view the moment the active tab changes by adjusting state during
  // render off the tracked previous tab — the React-canonical replacement for
  // the old reset-in-effect. Resets viewMode/selectedCollection at the same
  // logical moment the effect did, without the extra post-paint render pass.
  // (viewMode can't be fully derived from activeTab — handleCollectionPress
  // moves it to 'collection-tokens' independently.)
  const [prevActiveTab, setPrevActiveTab] = useState(activeTab);
  if (activeTab !== prevActiveTab) {
    setPrevActiveTab(activeTab);
    setViewMode(activeTab === 'my-nfts' ? 'my-nfts' : 'browse-collections');
    setSelectedCollection(null);
  }

  const loadMyNFTs = async () => {
    if (!activeAccount || themeNetwork === undefined) return;

    // Guard against a mid-flight account switch: a slow previous-account fetch
    // must not overwrite the newer account's list (same race as the collection
    // load below).
    const requestAddress = activeAccount.address;
    const run = ++ownedRun.current;

    try {
      const response = await NFTService.fetchUserNFTs(
        activeAccount.address,
        themeNetwork
      );
      if (activeAccountAddressRef.current !== requestAddress) return;
      const nftsWithImages = response.tokens.filter((token) =>
        NFTService.hasValidImage(token)
      );
      setOwned({ address: requestAddress, tokens: nftsWithImages });
      setOwnedFailure(null);
    } catch (error) {
      if (
        activeAccountAddressRef.current !== requestAddress ||
        ownedRun.current !== run
      )
        return;
      console.error('Failed to load NFTs:', error);
      setOwnedFailure({ address: requestAddress, error });
    }
  };

  const loadCollectionTokens = useCallback(
    async (load: Load) => {
      if (!selectedCollection || themeNetwork === undefined) return;

      // Address this load is for; compared against the live ref after each await
      // so a slow previous-account fetch can never overwrite a newer account's
      // ownership map / token list.
      const requestAddress = activeAccount?.address;
      const reset = load !== 'more';
      const run = reset ? ++tokensRun.current : tokensRun.current;
      const isCurrent = () =>
        activeAccountAddressRef.current === requestAddress &&
        tokensRun.current === run;
      setLoadingMore(!reset);
      if (load === 'open') {
        setIsLoadingCollectionTokens(true);
        setCollectionTokens([]);
        setNextToken(undefined);
        setHasMore(false);
        setTokensError(null);
        setOwnershipMap(new Set());
      }

      // Only the Owned badges need this, so the items don't wait for it.
      if (reset && requestAddress) {
        NFTService.fetchUserNFTs(requestAddress, themeNetwork)
          .then(({ tokens }) => {
            if (isCurrent())
              setOwnershipMap(NFTService.createOwnershipMap(tokens));
          })
          .catch((error) =>
            console.error('Failed to check NFT ownership:', error)
          );
      }

      try {
        const response = await NFTService.fetchTokensByCollection(
          themeNetwork,
          selectedCollection.contractId,
          {
            limit: 20,
            nextToken: reset ? undefined : nextToken,
          }
        );
        if (!isCurrent()) return;

        if (reset) {
          setCollectionTokens(response.tokens);
          setTokensError(null);
        } else {
          setCollectionTokens((prev) => [...prev, ...response.tokens]);
        }

        setNextToken(response.nextToken);
        setHasMore(!!response.nextToken);
      } catch (error) {
        if (!isCurrent()) return;
        console.error('Failed to load collection tokens:', error);
        if (reset) {
          setTokensError(error);
        } else {
          Alert.alert(
            'Error',
            'Failed to load collection tokens. Please try again.'
          );
        }
      } finally {
        // Only the newest load clears the spinners, so a bailed stale load
        // can't flip loading state under the newer one.
        if (isCurrent()) {
          setIsLoadingCollectionTokens(false);
          setLoadingMore(false);
        }
      }
    },
    [selectedCollection, nextToken, activeAccount, themeNetwork]
  );

  // Load collection tokens when the collection, the view, OR the active account
  // changes — keying on activeAccount?.address is the bug fix: switching accounts
  // with a collection open must rebuild the ownership map for the new account
  // (TASK-246). loadCollectionTokens is intentionally omitted from the deps: its
  // identity also tracks `nextToken` (which the load itself sets), so listing it
  // would double-fire the reset load; it is read at the current commit and the
  // body re-checks activeAccountAddressRef after each await.
  useEffect(() => {
    if (selectedCollection && viewMode === 'collection-tokens') {
      loadCollectionTokens('open');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on collection/viewMode/activeAccount?.address so ownership rebuilds on account switch; loadCollectionTokens omitted on purpose (its nextToken-tracking identity would double-fire the reset load) and is read at the current commit.
  }, [selectedCollection, viewMode, activeAccount?.address, themeNetwork]);

  const handleCollectionPress = (collection: ARC72Collection) => {
    setSelectedCollection(collection);
    setViewMode('collection-tokens');
  };

  const onRefresh = async () => {
    setRefreshing(true);
    if (viewMode === 'my-nfts') {
      await loadMyNFTs();
    } else if (viewMode === 'collection-tokens') {
      await loadCollectionTokens('refresh');
    }
    setRefreshing(false);
  };

  const handleBackToCollections = () => {
    tokensRun.current++;
    setSelectedCollection(null);
    setViewMode('browse-collections');
    setCollectionTokens([]);
    setOwnershipMap(new Set());
  };

  const handleNFTSelect = async (nft: NFTToken) => {
    if (!nft.imageUrl) {
      Alert.alert('Error', 'This NFT does not have a valid image.');
      return;
    }

    const nftKey = `${nft.contractId}:${nft.tokenId}`;
    setProcessingNFT(nftKey);

    try {
      await setNFTTheme({
        contractId: nft.contractId,
        tokenId: nft.tokenId,
        imageUrl: nft.imageUrl,
        nftName: NFTService.getDisplayName(nft),
      });
    } catch (error) {
      console.error('Failed to set NFT theme:', error);
      Alert.alert(
        'Error',
        'Unable to set this NFT as your wallpaper. Please try another NFT.'
      );
    } finally {
      setProcessingNFT(null);
    }
  };

  const handleLoadMore = () => {
    if (
      !loadingMore &&
      !refreshing &&
      hasMore &&
      viewMode === 'collection-tokens'
    ) {
      loadCollectionTokens('more');
    }
  };

  const renderTabs = () => (
    <GlassSurface level={2} style={styles.tabContainer}>
      <TouchableOpacity
        style={[styles.tab, activeTab === 'my-nfts' && styles.activeTab]}
        onPress={() => setActiveTab('my-nfts')}
      >
        <Text
          style={[
            styles.tabText,
            { color: theme.colors.text },
            activeTab === 'my-nfts' && styles.activeTabText,
          ]}
        >
          My NFTs
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[
          styles.tab,
          activeTab === 'browse-collections' && styles.activeTab,
        ]}
        onPress={() => setActiveTab('browse-collections')}
      >
        <Text
          style={[
            styles.tabText,
            { color: theme.colors.text },
            activeTab === 'browse-collections' && styles.activeTabText,
          ]}
        >
          Browse Collections
        </Text>
      </TouchableOpacity>
    </GlassSurface>
  );

  const renderCollectionHeader = () => {
    if (viewMode !== 'collection-tokens' || !selectedCollection) return null;

    return (
      <GlassSurface level={2} style={styles.collectionHeader}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={handleBackToCollections}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Back to collections"
        >
          <Ionicons name="chevron-back" size={24} color={theme.colors.text} />
        </TouchableOpacity>
        <View style={styles.collectionHeaderInfo}>
          <Text
            style={[styles.collectionHeaderName, { color: theme.colors.text }]}
            numberOfLines={1}
          >
            {safeDappText(selectedCollection.name)}
          </Text>
          <Text
            style={[
              styles.collectionHeaderSub,
              { color: theme.colors.textSecondary },
            ]}
          >
            {selectedCollection.totalSupply.toLocaleString()} items
          </Text>
        </View>
      </GlassSurface>
    );
  };

  const renderLoadError = (
    error: unknown,
    fallbackMessage: string,
    variant: 'block' | 'inline'
  ) => (
    <ErrorStateView
      error={error}
      fallbackMessage={fallbackMessage}
      onRetry={onRefresh}
      variant={variant}
      style={styles.loadError}
      testID="nfts-error"
    />
  );

  const renderContent = () => {
    if (viewMode === 'my-nfts' || themeNetwork === undefined) {
      if (isLoadingMyNFTs && themeNetwork !== undefined) {
        return (
          <GlassSurface
            level={2}
            style={[styles.loadingContainer, tabBar.aboveBar]}
          >
            <ActivityIndicator size="large" color={theme.colors.primaryDark} />
            <Text
              style={[
                styles.loadingText,
                { color: theme.colors.textSecondary },
              ]}
            >
              Loading NFTs...
            </Text>
          </GlassSurface>
        );
      }

      // Custom rendering to show selected badge
      return (
        <>
          {myNFTsFailed &&
            myNFTs.length > 0 &&
            renderLoadError(ownedFailure.error, LOAD_ERROR, 'inline')}
          <NFTGridView
            nfts={myNFTs}
            onNFTPress={handleNFTSelect}
            theme={theme}
            refreshing={refreshing}
            onRefresh={onRefresh}
            processingNFTKey={processingNFT}
            ListEmptyComponent={
              myNFTsFailed ? (
                renderLoadError(ownedFailure.error, LOAD_ERROR, 'block')
              ) : (
                <GlassSurface level={2} style={styles.emptyState}>
                  <View style={styles.tile}>
                    <Ionicons
                      name="images-outline"
                      size={36}
                      color={theme.colors.primaryDark}
                    />
                  </View>
                  <Text
                    style={[
                      styles.emptyStateText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    No NFTs with images found
                  </Text>
                </GlassSurface>
              )
            }
          />
        </>
      );
    } else if (viewMode === 'browse-collections') {
      return (
        <CollectionBrowser
          networkId={themeNetwork}
          theme={theme}
          onCollectionPress={handleCollectionPress}
          showSearch={true}
          searchPlaceholder="Search collections..."
        />
      );
    } else if (viewMode === 'collection-tokens') {
      if (isLoadingCollectionTokens) {
        return (
          <GlassSurface
            level={2}
            style={[styles.loadingContainer, tabBar.aboveBar]}
          >
            <ActivityIndicator size="large" color={theme.colors.primaryDark} />
            <Text
              style={[
                styles.loadingText,
                { color: theme.colors.textSecondary },
              ]}
            >
              Loading tokens...
            </Text>
          </GlassSurface>
        );
      }

      return (
        <>
          {!!tokensError &&
            collectionTokens.length > 0 &&
            renderLoadError(tokensError, COLLECTION_LOAD_ERROR, 'inline')}
          <NFTGridView
            nfts={collectionTokens}
            refreshing={refreshing}
            onRefresh={onRefresh}
            ListEmptyComponent={
              tokensError
                ? renderLoadError(tokensError, COLLECTION_LOAD_ERROR, 'block')
                : undefined
            }
            onNFTPress={handleNFTSelect}
            theme={theme}
            processingNFTKey={processingNFT}
            onEndReached={handleLoadMore}
            showOwnedBadge={true}
            ownershipMap={ownershipMap}
            ListFooterComponent={
              loadingMore ? (
                <View style={styles.loadingMoreContainer}>
                  <ActivityIndicator
                    size="small"
                    color={theme.colors.primaryDark}
                  />
                </View>
              ) : undefined
            }
          />
        </>
      );
    }

    return null;
  };

  return (
    <NFTBackground>
      <TabBarForm>
        <UniversalHeader
          title="NFT Wallpaper"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
        />

        {/* Tabs */}
        {renderTabs()}

        {/* Collection Header (Collection tokens view only) */}
        {renderCollectionHeader()}

        {/* Content */}
        {renderContent()}
      </TabBarForm>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    tabContainer: {
      flexDirection: 'row',
      margin: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.xs,
    },
    tab: {
      flex: 1,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.md,
      paddingVertical: theme.spacing.sm,
    },
    activeTab: { backgroundColor: theme.colors.primaryLight },
    tabText: { ...theme.typography.bodySmall, textAlign: 'center' },
    activeTabText: { fontWeight: '700', color: theme.colors.primaryDark },
    collectionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: theme.spacing.md,
      marginBottom: theme.spacing.sm,
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
    },
    backButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.colors.primaryLight,
      borderRadius: theme.borderRadius.md,
      marginRight: 12,
    },
    collectionHeaderInfo: {
      flex: 1,
    },
    collectionHeaderName: {
      fontSize: 18,
      fontWeight: '600',
      marginBottom: 2,
    },
    collectionHeaderSub: {
      fontSize: 13,
    },
    loadError: { marginHorizontal: theme.spacing.md, marginVertical: 8 },
    loadingContainer: {
      marginHorizontal: theme.spacing.md,
      marginVertical: 'auto',
      borderRadius: theme.borderRadius.xl,
      flexShrink: 1,
      paddingVertical: theme.spacing.xl,
      justifyContent: 'center',
      alignItems: 'center',
    },
    loadingText: {
      marginTop: 12,
      fontSize: 16,
    },
    loadingMoreContainer: {
      paddingVertical: 16,
      alignItems: 'center',
    },
    emptyState: {
      marginHorizontal: theme.spacing.md,
      marginVertical: 'auto',
      borderRadius: theme.borderRadius.xl,
      flexShrink: 1,
      paddingVertical: theme.spacing.xl,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 40,
    },
    tile: {
      padding: theme.spacing.md,
      backgroundColor: theme.colors.primaryLight,
      borderRadius: theme.borderRadius.lg,
    },
    emptyStateText: {
      fontSize: 18,
      fontWeight: '600',
      marginTop: 16,
      textAlign: 'center',
    },
  });
