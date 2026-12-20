import {
  TabBarForm,
  useTabBarLayout,
} from '@/components/navigation/TabBarInsets';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import WholeWordText from '@/components/common/WholeWordText';
import {
  useNavigation,
  CommonActions,
  CompositeNavigationProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type {
  NFTStackParamList,
  MainTabParamList,
  RootStackParamList,
} from '@/navigation/AppNavigator';
import { useActiveAccount } from '@/store/walletStore';
import { networkCapability } from '@/services/network/config';
import { PeraAttribution } from '@/components/pera/PeraAttribution';
import { NFTService } from '@/services/nft';
import { ARC72Collection, NFTToken } from '@/types/nft';
import { NFT_CONSTANTS } from '@/constants/nft';
import UniversalHeader from '@/components/common/UniversalHeader';
import AccountListModal from '@/components/account/AccountListModal';
import AddAccountModal from '@/components/account/AddAccountModal';
import NFTGridView from '@/components/nft/NFTGridView';
import CollectionBrowser from '@/components/nft/CollectionBrowser';
import { useTheme } from '@/contexts/ThemeContext';
import { safeDappText } from '@/utils/dappText';
import { useCurrentNetwork } from '@/store/networkStore';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassCard } from '@/components/common/GlassCard';

type TabType = 'my-nfts' | 'browse-collections';
type ViewMode = 'my-nfts' | 'browse-collections' | 'collection-tokens';

// NFTScreen lives in the NFT stack but can also navigate up to the Settings
// tab (account management) and to root-level import screens.
type NFTScreenNavigationProp = CompositeNavigationProp<
  NativeStackNavigationProp<NFTStackParamList>,
  CompositeNavigationProp<
    BottomTabNavigationProp<MainTabParamList>,
    NativeStackNavigationProp<RootStackParamList>
  >
>;

export default function NFTScreen() {
  const network = useCurrentNetwork();
  // A network change also discards an open collection and its pagination.
  return <NetworkNFTs key={network} currentNetwork={network} />;
}

function NetworkNFTs({ currentNetwork }: { currentNetwork: string }) {
  const tabBar = useTabBarLayout();
  const navigation = useNavigation<NFTScreenNavigationProp>();
  const address = useActiveAccount()?.address;
  const nftProvider = networkCapability(currentNetwork, 'nfts')?.provider;
  const { theme, setNFTTheme } = useTheme();

  // Ignore responses for an account or network that is no longer active.
  const accountKey = `${currentNetwork}:${address ?? ''}`;
  const activeKeyRef = useRef(accountKey);
  useEffect(() => {
    activeKeyRef.current = accountKey;
    return () => {
      activeKeyRef.current = '';
    };
  }, [accountKey]);

  // Tab and view state
  const [activeTab, setActiveTab] = useState<TabType>('my-nfts');
  const [viewMode, setViewMode] = useState<ViewMode>('my-nfts');

  // My NFTs state
  const [owned, setOwned] = useState<{
    accountKey: string;
    tokens: NFTToken[];
  } | null>(null);
  const myNFTs = owned?.accountKey === accountKey ? owned.tokens : [];
  // With no active account there is nothing to load.
  const isLoadingMyNFTs = !!address && owned?.accountKey !== accountKey;
  const [imageErrors, setImageErrors] = useState<Set<string>>(new Set());
  const [settingThemeNFT, setSettingThemeNFT] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Collection tokens state
  const [selectedCollection, setSelectedCollection] =
    useState<ARC72Collection | null>(null);
  const [collectionTokens, setCollectionTokens] = useState<NFTToken[]>([]);
  const [isLoadingCollectionTokens, setIsLoadingCollectionTokens] =
    useState(false);
  const [ownershipMap, setOwnershipMap] = useState<Set<string>>(new Set());
  const [loadingMoreTokens, setLoadingMoreTokens] = useState(false);
  const [nextTokensToken, setNextTokensToken] = useState<string | undefined>();
  const [hasMoreTokens, setHasMoreTokens] = useState(false);

  // Modals
  const [isAccountModalVisible, setIsAccountModalVisible] = useState(false);
  const [isAddAccountModalVisible, setIsAddAccountModalVisible] =
    useState(false);

  // Reset view when tab changes
  useEffect(() => {
    if (activeTab === 'my-nfts') {
      setViewMode('my-nfts');
      setSelectedCollection(null);
    } else {
      setViewMode('browse-collections');
      setSelectedCollection(null);
    }
  }, [activeTab]);

  const loadMyNFTs = useCallback(() => {
    if (!address) return;

    return NFTService.fetchUserNFTs(address, currentNetwork)
      .then(({ tokens }) => {
        if (activeKeyRef.current === accountKey)
          setOwned({ accountKey, tokens });
      })
      .catch(() => {
        if (activeKeyRef.current !== accountKey) return;
        setOwned({ accountKey, tokens: [] });
        Alert.alert('Error', 'Failed to load your NFTs. Please try again.');
      });
  }, [address, currentNetwork, accountKey]);

  useEffect(() => {
    if (viewMode === 'my-nfts') {
      loadMyNFTs();
    }
  }, [loadMyNFTs, viewMode]);

  useEffect(() => {
    if (selectedCollection && viewMode === 'collection-tokens') {
      loadCollectionTokens(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadCollectionTokens also tracks the page cursor, which must not reset pagination.
  }, [selectedCollection, viewMode, address, currentNetwork]);

  const loadCollectionTokens = useCallback(
    async (reset = false) => {
      if (!selectedCollection) return;

      try {
        if (reset) {
          setIsLoadingCollectionTokens(true);
          setCollectionTokens([]);
          setNextTokensToken(undefined);
          setHasMoreTokens(false);
          // Drop the previous account's badges until this account's load lands.
          setOwnershipMap(new Set());

          // Load user's NFTs for ownership check
          if (address) {
            const userNFTs = await NFTService.fetchUserNFTs(
              address,
              currentNetwork
            );
            if (activeKeyRef.current !== accountKey) return;
            const ownership = NFTService.createOwnershipMap(userNFTs.tokens);
            setOwnershipMap(ownership);
          }
        } else {
          setLoadingMoreTokens(true);
        }

        const response = await NFTService.fetchTokensByCollection(
          currentNetwork,
          selectedCollection.contractId,
          {
            limit: 20,
            nextToken: reset ? undefined : nextTokensToken,
          }
        );
        if (activeKeyRef.current !== accountKey) return;

        if (reset) {
          setCollectionTokens(response.tokens);
        } else {
          setCollectionTokens((prev) => [...prev, ...response.tokens]);
        }

        setNextTokensToken(response.nextToken);
        setHasMoreTokens(!!response.nextToken);
      } catch (error) {
        if (activeKeyRef.current !== accountKey) return;
        console.error('Failed to load collection tokens:', error);
        Alert.alert(
          'Error',
          'Failed to load collection tokens. Please try again.'
        );
      } finally {
        if (activeKeyRef.current === accountKey) {
          setIsLoadingCollectionTokens(false);
          setLoadingMoreTokens(false);
        }
      }
    },
    [selectedCollection, nextTokensToken, address, currentNetwork, accountKey]
  );

  const onRefresh = async () => {
    setRefreshing(true);
    if (viewMode === 'my-nfts') {
      await loadMyNFTs();
    } else if (viewMode === 'collection-tokens') {
      await loadCollectionTokens(true);
    }
    setRefreshing(false);
  };

  const handleNFTPress = (nft: NFTToken) => {
    navigation.navigate('NFTDetail', { nft });
  };

  const handleNFTPressLong = async (nft: NFTToken) => {
    if (!NFTService.hasValidImage(nft) || !nft.imageUrl) {
      Alert.alert('Cannot Set Theme', 'This NFT does not have a valid image.');
      return;
    }

    const nftKey = `${nft.contractId}:${nft.tokenId}`;
    setSettingThemeNFT(nftKey);

    try {
      await setNFTTheme({
        contractId: nft.contractId,
        tokenId: nft.tokenId,
        imageUrl: nft.imageUrl,
        nftName: NFTService.getDisplayName(nft),
      });
      Alert.alert('Success', 'Theme has been set successfully!');
    } catch (error) {
      console.error('Failed to set NFT theme:', error);
      Alert.alert(
        'Error',
        'Unable to set this NFT as your wallpaper. Please try another NFT.'
      );
    } finally {
      setSettingThemeNFT(null);
    }
  };

  const handleCollectionPress = (collection: ARC72Collection) => {
    setSelectedCollection(collection);
    setViewMode('collection-tokens');
  };

  const handleBackToCollections = () => {
    setSelectedCollection(null);
    setViewMode('browse-collections');
    setCollectionTokens([]);
    setOwnershipMap(new Set());
  };

  const handleLoadMoreTokens = () => {
    if (
      !loadingMoreTokens &&
      hasMoreTokens &&
      viewMode === 'collection-tokens'
    ) {
      loadCollectionTokens(false);
    }
  };

  const handleImageError = (contractId: number, tokenId: string) => {
    const key = `${contractId}:${tokenId}`;
    setImageErrors((prev) => {
      const newSet = new Set(prev);
      newSet.add(key);
      if (newSet.size > NFT_CONSTANTS.MAX_IMAGE_CACHE_SIZE) {
        const iterator = newSet.values();
        iterator.next();
        const oldestKey = iterator.next().value;
        if (oldestKey !== undefined) {
          newSet.delete(oldestKey);
        }
      }
      return newSet;
    });
  };

  const renderTabs = () => (
    <View style={styles.tabContainer}>
      <GlassCard variant="medium" style={styles.tabCard} padding="none">
        <View style={styles.tabInner}>
          <Pressable
            style={[
              styles.tab,
              activeTab === 'my-nfts' && {
                backgroundColor: theme.colors.primaryLight,
              },
            ]}
            onPress={() => setActiveTab('my-nfts')}
          >
            <Ionicons
              name="wallet-outline"
              size={18}
              color={theme.colors.primaryDark}
              style={{ marginRight: 6 }}
            />
            <WholeWordText
              style={[
                styles.tabText,
                { color: theme.colors.text },
                activeTab === 'my-nfts' && [
                  styles.activeTabText,
                  { color: theme.colors.primaryDark },
                ],
              ]}
            >
              My NFTs
            </WholeWordText>
          </Pressable>
          <Pressable
            style={[
              styles.tab,
              activeTab === 'browse-collections' && {
                backgroundColor: theme.colors.primaryLight,
              },
            ]}
            onPress={() => setActiveTab('browse-collections')}
          >
            <Ionicons
              name="grid-outline"
              size={18}
              color={theme.colors.primaryDark}
              style={{ marginRight: 6 }}
            />
            <WholeWordText
              style={[
                styles.tabText,
                { color: theme.colors.text },
                activeTab === 'browse-collections' && [
                  styles.activeTabText,
                  { color: theme.colors.primaryDark },
                ],
              ]}
            >
              Collections
            </WholeWordText>
          </Pressable>
        </View>
      </GlassCard>
    </View>
  );

  const renderCollectionHeader = () => {
    if (viewMode !== 'collection-tokens' || !selectedCollection) return null;

    return (
      <View style={styles.collectionHeaderContainer}>
        <GlassCard
          variant="medium"
          style={styles.collectionHeader}
          padding="none"
        >
          <View style={styles.collectionHeaderContent}>
            <Pressable
              style={[
                styles.backButton,
                { backgroundColor: theme.colors.primaryLight },
              ]}
              onPress={handleBackToCollections}
              accessibilityRole="button"
              accessibilityLabel="Back to collections"
            >
              <Ionicons
                name="chevron-back"
                size={20}
                color={theme.colors.text}
              />
            </Pressable>
            <View style={styles.collectionHeaderInfo}>
              <Text
                style={[
                  styles.collectionHeaderName,
                  { color: theme.colors.text },
                ]}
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
          </View>
        </GlassCard>
      </View>
    );
  };

  // Memoized: an unstable component identity makes VirtualizedList remount the
  // empty subtree on every render.
  const renderEmptyState = useCallback(
    () => (
      <View style={styles.emptyContainer}>
        <GlassCard variant="medium" noBlur style={styles.emptyCard}>
          <View
            style={[
              styles.emptyIconContainer,
              { backgroundColor: `${theme.colors.primary}15` },
            ]}
          >
            <Ionicons
              name="images-outline"
              size={48}
              color={theme.colors.primary}
            />
          </View>
          <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>
            No NFTs Found
          </Text>
          <Text
            style={[
              styles.emptySubtitle,
              { color: theme.colors.textSecondary },
            ]}
          >
            {nftProvider === 'asa'
              ? 'NFTs you hold will appear here.'
              : 'Your NFT collection will appear here when you have ARC-72 tokens'}
          </Text>
        </GlassCard>
      </View>
    ),
    [theme, nftProvider]
  );

  const renderContent = () => {
    if (viewMode === 'my-nfts') {
      if (isLoadingMyNFTs) {
        return (
          <View style={[styles.loadingContainer, tabBar.aboveBar]}>
            <GlassCard variant="medium" style={styles.loadingCard}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text
                style={[
                  styles.loadingText,
                  { color: theme.colors.textSecondary },
                ]}
              >
                Loading your NFTs...
              </Text>
            </GlassCard>
          </View>
        );
      }

      return (
        <NFTGridView
          nfts={myNFTs}
          onNFTPress={handleNFTPress}
          onNFTLongPress={handleNFTPressLong}
          theme={theme}
          refreshing={refreshing}
          onRefresh={onRefresh}
          ListEmptyComponent={renderEmptyState}
          ListFooterComponent={
            networkCapability(currentNetwork, 'assetMetadata') &&
            myNFTs.some((token) => token.asa?.source === 'pera') ? (
              <PeraAttribution />
            ) : undefined
          }
          processingNFTKey={settingThemeNFT}
          imageErrors={imageErrors}
          onImageError={handleImageError}
        />
      );
    } else if (viewMode === 'browse-collections') {
      return (
        <CollectionBrowser
          theme={theme}
          onCollectionPress={handleCollectionPress}
          showSearch={true}
          searchPlaceholder="Search collections..."
        />
      );
    } else if (viewMode === 'collection-tokens') {
      if (isLoadingCollectionTokens) {
        return (
          <View style={[styles.loadingContainer, tabBar.aboveBar]}>
            <GlassCard variant="medium" style={styles.loadingCard}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text
                style={[
                  styles.loadingText,
                  { color: theme.colors.textSecondary },
                ]}
              >
                Loading tokens...
              </Text>
            </GlassCard>
          </View>
        );
      }

      return (
        <NFTGridView
          nfts={collectionTokens}
          onNFTPress={handleNFTPress}
          onNFTLongPress={handleNFTPressLong}
          theme={theme}
          refreshing={refreshing}
          onRefresh={onRefresh}
          onEndReached={handleLoadMoreTokens}
          processingNFTKey={settingThemeNFT}
          imageErrors={imageErrors}
          onImageError={handleImageError}
          showOwnedBadge={true}
          ownershipMap={ownershipMap}
          ListFooterComponent={
            loadingMoreTokens ? (
              <View style={styles.loadingMoreContainer}>
                <ActivityIndicator size="small" color={theme.colors.primary} />
              </View>
            ) : undefined
          }
        />
      );
    }

    return null;
  };

  return (
    <NFTBackground>
      <TabBarForm>
        <UniversalHeader
          title="NFTs"
          subtitle={
            viewMode === 'my-nfts'
              ? `${myNFTs.length} NFT${myNFTs.length !== 1 ? 's' : ''}`
              : viewMode === 'collection-tokens' && selectedCollection
                ? safeDappText(selectedCollection.name)
                : 'Browse Collections'
          }
          onAccountSelectorPress={() => setIsAccountModalVisible(true)}
          showAccountSelector={activeTab === 'my-nfts'}
        />

        {nftProvider !== 'asa' && renderTabs()}
        {renderCollectionHeader()}
        {renderContent()}

        <AccountListModal
          isVisible={isAccountModalVisible}
          onClose={() => setIsAccountModalVisible(false)}
          onAddAccount={() => {
            setIsAccountModalVisible(false);
            setIsAddAccountModalVisible(true);
          }}
        />

        <AddAccountModal
          isVisible={isAddAccountModalVisible}
          onClose={() => setIsAddAccountModalVisible(false)}
          onCreateAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: { screen: 'CreateAccount' },
              })
            );
          }}
          onImportAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: { screen: 'MnemonicImport' },
              })
            );
          }}
          onImportLedgerAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('LedgerAccountImport');
          }}
          onImportQRAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('QRAccountImport');
          }}
          onAddWatchAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('Settings', { screen: 'AddWatchAccount' });
          }}
        />
      </TabBarForm>
    </NFTBackground>
  );
}

const styles = StyleSheet.create({
  tabContainer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
  },
  tabCard: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  tabInner: {
    flexDirection: 'row',
    padding: 4,
  },
  tab: {
    flex: 1,
    flexDirection: 'row',
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  tabText: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: 14,
    fontWeight: '500',
  },
  activeTabText: {
    fontWeight: '600',
  },
  collectionHeaderContainer: {
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  collectionHeader: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  collectionHeaderContent: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  collectionHeaderInfo: {
    flex: 1,
  },
  collectionHeaderName: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 2,
  },
  collectionHeaderSub: {
    fontSize: 12,
  },
  loadingMoreContainer: {
    paddingVertical: 16,
    alignItems: 'center',
  },
  emptyContainer: {
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingTop: 24,
  },
  emptyCard: {
    alignItems: 'center',
    padding: 8,
    borderRadius: 24,
  },
  emptyIconContainer: {
    width: 80,
    height: 80,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 8,
  },
  emptySubtitle: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingCard: { alignItems: 'center', padding: 16 },
  loadingText: {
    fontSize: 16,
    marginTop: 16,
  },
});
