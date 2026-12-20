import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
  Dimensions,
  Alert,
} from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useRoute, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useActiveAccount } from '@/store/walletStore';
import { useCurrentNetwork } from '@/store/networkStore';
import { NFTService } from '@/services/nft';
import { NFTToken, ARC72Collection } from '@/types/nft';
import { ListFooterSpinner } from '@/components/common/ListFooterSpinner';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { safeDappText } from '@/utils/dappText';

const { width } = Dimensions.get('window');
const itemSize = (width - 60) / 2; // 2 columns with padding

type TabType = 'my-nfts' | 'all-nfts';

interface CollectionDetailRouteParams {
  collection: ARC72Collection;
}

export default function CollectionDetailScreen() {
  const tabBar = useTabBarLayout();
  const route = useRoute();
  const navigation = useNavigation<NativeStackNavigationProp<any>>();
  const { collection } = route.params as CollectionDetailRouteParams;
  const activeAccount = useActiveAccount();
  const currentNetwork = useCurrentNetwork();
  // Ignore responses for an account or network that is no longer active.
  const loadKey = `${currentNetwork}:${activeAccount?.address ?? ''}`;
  const loadKeyRef = useRef(loadKey);
  const { theme, setNFTTheme } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();

  // State
  const [activeTab, setActiveTab] = useState<TabType>('my-nfts');
  const [allTokens, setAllTokens] = useState<NFTToken[]>([]);
  const [myTokens, setMyTokens] = useState<NFTToken[]>([]);
  const [ownershipMap, setOwnershipMap] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextToken, setNextToken] = useState<string | undefined>();
  const [hasMore, setHasMore] = useState(false);
  const [settingThemeNFT, setSettingThemeNFT] = useState<string | null>(null);
  const [imageErrors, setImageErrors] = useState<Set<string>>(new Set());

  useEffect(() => {
    loadKeyRef.current = loadKey;
    loadInitialData();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadInitialData also tracks the page cursor, which must not reset pagination.
  }, [loadKey]);

  const loadInitialData = async () => {
    setIsLoading(true);
    await Promise.all([loadUserNFTs(), loadCollectionTokens(true)]);
    if (loadKeyRef.current === loadKey) setIsLoading(false);
  };

  const loadUserNFTs = useCallback(async () => {
    if (!activeAccount) {
      setMyTokens([]);
      setOwnershipMap(new Set());
      return;
    }

    try {
      const response = await NFTService.fetchUserNFTs(
        activeAccount.address,
        currentNetwork
      );
      if (loadKeyRef.current !== loadKey) return;
      // Filter to only NFTs from this collection
      const collectionNFTs = response.tokens.filter(
        (token) => token.contractId === collection.contractId
      );
      setMyTokens(collectionNFTs);

      // Create ownership map for all user's NFTs
      const ownership = NFTService.createOwnershipMap(response.tokens);
      setOwnershipMap(ownership);
    } catch (error) {
      if (loadKeyRef.current !== loadKey) return;
      setMyTokens([]);
      setOwnershipMap(new Set());
      console.error('Failed to load user NFTs:', error);
    }
  }, [activeAccount, collection.contractId, currentNetwork, loadKey]);

  const loadCollectionTokens = useCallback(
    async (reset = false) => {
      try {
        if (reset) {
          setNextToken(undefined);
          setHasMore(false);
          setAllTokens([]);
        } else {
          setLoadingMore(true);
        }

        const response = await NFTService.fetchTokensByCollection(
          currentNetwork,
          collection.contractId,
          {
            limit: 50,
            nextToken: reset ? undefined : nextToken,
          }
        );
        if (loadKeyRef.current !== loadKey) return;

        if (reset) {
          setAllTokens(response.tokens);
        } else {
          setAllTokens((prev) => [...prev, ...response.tokens]);
        }

        setNextToken(response.nextToken);
        setHasMore(!!response.nextToken);
      } catch (error) {
        if (loadKeyRef.current !== loadKey) return;
        console.error('Failed to load collection tokens:', error);
        Alert.alert(
          'Error',
          'Failed to load collection tokens. Please try again.'
        );
      } finally {
        if (loadKeyRef.current === loadKey) setLoadingMore(false);
      }
    },
    [collection.contractId, nextToken, currentNetwork, loadKey]
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await loadInitialData();
    setRefreshing(false);
  };

  const handleLoadMore = () => {
    if (!loadingMore && hasMore && activeTab === 'all-nfts') {
      loadCollectionTokens(false);
    }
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

  const handleImageError = (contractId: number, tokenId: string) => {
    const key = `${contractId}:${tokenId}`;
    setImageErrors((prev) => new Set(prev).add(key));
  };

  const hasImageError = (contractId: number, tokenId: string) => {
    const key = `${contractId}:${tokenId}`;
    return imageErrors.has(key);
  };

  const isTokenOwned = (nft: NFTToken): boolean => {
    return NFTService.isTokenOwned(nft.contractId, nft.tokenId, ownershipMap);
  };

  const displayTokens = activeTab === 'my-nfts' ? myTokens : allTokens;

  const renderTabs = () => (
    <GlassSurface level={2} style={styles.tabContainer}>
      <TouchableOpacity
        style={[
          styles.tab,
          activeTab === 'my-nfts' && {
            backgroundColor: theme.colors.primaryLight,
          },
        ]}
        onPress={() => setActiveTab('my-nfts')}
      >
        <Text
          style={[
            styles.tabText,
            { color: theme.colors.text },
            activeTab === 'my-nfts' && [
              styles.activeTabText,
              { color: theme.colors.primaryDark },
            ],
          ]}
        >
          My NFTs ({myTokens.length})
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[
          styles.tab,
          activeTab === 'all-nfts' && {
            backgroundColor: theme.colors.primaryLight,
          },
        ]}
        onPress={() => setActiveTab('all-nfts')}
      >
        <Text
          style={[
            styles.tabText,
            { color: theme.colors.text },
            activeTab === 'all-nfts' && [
              styles.activeTabText,
              { color: theme.colors.primaryDark },
            ],
          ]}
        >
          All NFTs ({collection.totalSupply.toLocaleString()})
        </Text>
      </TouchableOpacity>
    </GlassSurface>
  );

  const renderNFTItem = ({ item }: { item: NFTToken }) => {
    const hasError = hasImageError(item.contractId, item.tokenId);
    const showImage = NFTService.hasValidImage(item) && !hasError;
    const nftKey = `${item.contractId}:${item.tokenId}`;
    const isSettingTheme = settingThemeNFT === nftKey;
    const owned = isTokenOwned(item);

    return (
      <TouchableOpacity
        style={styles.nftItem}
        onPress={() => handleNFTPress(item)}
        onLongPress={() => handleNFTPressLong(item)}
        activeOpacity={0.8}
        disabled={isSettingTheme}
      >
        <GlassSurface
          level={2}
          noBlur
          style={{ borderRadius: theme.borderRadius.xl, padding: 4 }}
        >
          <View
            style={[
              styles.nftImageContainer,
              { borderRadius: theme.borderRadius.lg },
            ]}
          >
            {isSettingTheme && (
              <View
                style={[
                  styles.settingThemeOverlay,
                  { backgroundColor: theme.colors.scrim + '80' },
                ]}
              >
                <ActivityIndicator
                  size="small"
                  color={theme.colors.buttonText}
                />
              </View>
            )}
            {showImage ? (
              <Image
                source={{ uri: item.imageUrl! }}
                style={styles.nftImage}
                contentFit="cover"
                cachePolicy="memory-disk"
                recyclingKey={item.imageUrl}
                onError={() => handleImageError(item.contractId, item.tokenId)}
              />
            ) : (
              <View
                style={[
                  styles.placeholderImage,
                  { backgroundColor: theme.colors.primaryLight },
                ]}
              >
                <Ionicons
                  name="image-outline"
                  size={32}
                  color={theme.colors.textSecondary}
                />
              </View>
            )}
            {owned && activeTab === 'all-nfts' && (
              <View
                style={[
                  styles.ownedBadge,
                  { backgroundColor: theme.colors.surfaceElevated },
                ]}
              >
                <Ionicons
                  name="checkmark-circle"
                  size={16}
                  color={theme.colors.success}
                />
              </View>
            )}
          </View>
          <View style={styles.nftInfo}>
            <Text
              style={[
                theme.typography.bodySmall,
                styles.nftName,
                { color: theme.colors.text },
              ]}
              numberOfLines={2}
            >
              {NFTService.getDisplayName(item)}
            </Text>
            <Text
              style={[
                styles.nftContract,
                { color: theme.colors.textSecondary },
              ]}
              numberOfLines={1}
            >
              #{item.tokenId}
            </Text>
          </View>
        </GlassSurface>
      </TouchableOpacity>
    );
  };

  const renderEmptyState = () => {
    const isMyNFTs = activeTab === 'my-nfts';
    return (
      <GlassSurface level={2} noBlur style={styles.emptyContainer}>
        <View
          style={{
            backgroundColor: theme.colors.primaryLight,
            padding: 12,
            borderRadius: theme.borderRadius.lg,
          }}
        >
          <Ionicons
            name="images-outline"
            size={44}
            color={theme.colors.textSecondary}
          />
        </View>
        <Text
          style={[
            theme.typography.heading3,
            styles.emptyTitle,
            { color: theme.colors.text },
          ]}
        >
          {isMyNFTs ? 'No NFTs Owned' : 'No NFTs Found'}
        </Text>
        <Text
          style={[styles.emptySubtitle, { color: theme.colors.textSecondary }]}
        >
          {isMyNFTs
            ? "You don't own any NFTs from this collection yet"
            : 'This collection appears to be empty'}
        </Text>
      </GlassSurface>
    );
  };

  const renderLoadingState = () => (
    <GlassSurface
      level={2}
      noBlur
      style={[styles.loadingContainer, tabBar.aboveBar]}
    >
      <ActivityIndicator size="large" color={theme.colors.primary} />
      <Text style={[styles.loadingText, { color: theme.colors.textSecondary }]}>
        Loading NFTs...
      </Text>
    </GlassSurface>
  );

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={safeDappText(collection.name)}
          subtitle={`${collection.totalSupply.toLocaleString()} items • ${collection.uniqueOwners.toLocaleString()} owners`}
          onAccountSelectorPress={() => {}}
          showAccountSelector={false}
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
        />

        {renderTabs()}

        {isLoading ? (
          renderLoadingState()
        ) : (
          <Animated.FlatList
            onScroll={onScroll}
            scrollEventThrottle={16}
            data={displayTokens}
            renderItem={renderNFTItem}
            keyExtractor={(item) => `${item.contractId}-${item.tokenId}`}
            numColumns={2}
            contentContainerStyle={tabBar.content(styles.listContainer)}
            columnWrapperStyle={styles.row}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor={theme.colors.primary}
                colors={[theme.colors.primary]}
              />
            }
            onEndReached={handleLoadMore}
            onEndReachedThreshold={0.5}
            ListEmptyComponent={renderEmptyState}
            ListFooterComponent={<ListFooterSpinner visible={loadingMore} />}
            showsVerticalScrollIndicator={false}
          />
        )}
      </SafeAreaView>
    </NFTBackground>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  tabContainer: {
    flexDirection: 'row',
    marginTop: 12,
    marginHorizontal: 16,
    padding: 4,
    borderRadius: 16,
    // borderBottomColor supplied from the theme at the call site
  },
  tab: {
    paddingHorizontal: 4,
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: 12,
  },

  tabText: { textAlign: 'center', fontSize: 16, fontWeight: '500' },
  activeTabText: {
    fontWeight: '600',
  },
  listContainer: {
    flexGrow: 1,
    padding: 20,
  },
  row: {
    justifyContent: 'space-between',
  },
  nftItem: { marginBottom: 16, width: itemSize },
  nftImageContainer: {
    width: '100%',
    aspectRatio: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  nftImage: {
    width: '100%',
    height: '100%',
  },
  placeholderImage: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  settingThemeOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 1,
  },
  ownedBadge: {
    position: 'absolute',
    top: 8,
    right: 8,
    borderRadius: 10,
    padding: 2,
  },
  nftInfo: {
    padding: 12,
  },
  nftName: {
    fontWeight: '600',
    marginBottom: 4,
  },
  nftContract: {
    fontSize: 12,
    fontFamily: 'monospace',
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    margin: 16,
    borderRadius: 24,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginTop: 16,
    marginBottom: 8,
  },
  emptySubtitle: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  loadingContainer: {
    margin: 16,
    borderRadius: 24,
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    fontSize: 16,
    marginTop: 16,
  },
});
