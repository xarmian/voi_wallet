import { useContentWidth } from '@/hooks/useContentWidth';
import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  RefreshControl,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { NFTToken } from '@/types/nft';
import { NFTService } from '@/services/nft';
import { Theme } from '@/constants/themes';

interface NFTGridViewProps {
  nfts: NFTToken[];
  onNFTPress: (nft: NFTToken) => void;
  onNFTLongPress?: (nft: NFTToken) => void;
  theme: Theme;
  refreshing?: boolean;
  onRefresh?: () => void;
  onEndReached?: () => void;
  /**
   * Prefer passing a component reference (not `render()` output) so the list
   * only evaluates the empty state when there is actually nothing to show.
   */
  ListEmptyComponent?: React.ComponentType<unknown> | React.ReactElement | null;
  ListFooterComponent?: React.ReactElement;
  processingNFTKey?: string | null;
  imageErrors?: Set<string>;
  onImageError?: (contractId: number, tokenId: string) => void;
  showOwnedBadge?: boolean;
  ownershipMap?: Set<string>;
}

export default function NFTGridView({
  nfts,
  onNFTPress,
  onNFTLongPress,
  theme,
  refreshing = false,
  onRefresh,
  onEndReached,
  ListEmptyComponent,
  ListFooterComponent,
  processingNFTKey,
  imageErrors = new Set(),
  onImageError,
  showOwnedBadge = false,
  ownershipMap = new Set(),
}: NFTGridViewProps) {
  const tabBar = useTabBarLayout();
  const itemSize = (useContentWidth() - 60) / 2;
  const hasImageError = (contractId: number, tokenId: string) => {
    return imageErrors.has(`${contractId}:${tokenId}`);
  };

  const isTokenOwned = (nft: NFTToken): boolean => {
    if (!showOwnedBadge) return false;
    return NFTService.isTokenOwned(nft.contractId, nft.tokenId, ownershipMap);
  };

  const renderNFTItem = ({ item }: { item: NFTToken }) => {
    const hasError = hasImageError(item.contractId, item.tokenId);
    const imageUrl = item.thumbnailUrl ?? item.imageUrl;
    const showImage =
      !hasError && NFTService.hasValidImage({ ...item, imageUrl });
    const nftKey = `${item.contractId}:${item.tokenId}`;
    const isProcessing = processingNFTKey === nftKey;
    const owned = isTokenOwned(item);

    return (
      <TouchableOpacity
        style={[styles.nftItem, { width: itemSize }]}
        onPress={() => onNFTPress(item)}
        onLongPress={onNFTLongPress ? () => onNFTLongPress(item) : undefined}
        activeOpacity={0.8}
        disabled={isProcessing}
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
            {isProcessing && (
              <View
                style={[
                  styles.processingOverlay,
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
                source={{ uri: imageUrl! }}
                style={styles.nftImage}
                contentFit="cover"
                cachePolicy="memory-disk"
                recyclingKey={imageUrl}
                onError={() => onImageError?.(item.contractId, item.tokenId)}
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
            {owned && (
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

  return (
    <FlatList
      key="nft-grid-view"
      data={nfts}
      renderItem={renderNFTItem}
      keyExtractor={(item) => `${item.contractId}-${item.tokenId}`}
      numColumns={2}
      contentContainerStyle={tabBar.content(
        nfts.length === 0 ? styles.emptyListContainer : styles.listContainer
      )}
      columnWrapperStyle={nfts.length > 0 ? styles.row : undefined}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.colors.primary}
            colors={[theme.colors.primary]}
          />
        ) : undefined
      }
      onEndReached={onEndReached}
      onEndReachedThreshold={0.5}
      // RN 0.88's VirtualizedList types reject null; undefined renders the same.
      ListEmptyComponent={ListEmptyComponent ?? undefined}
      ListFooterComponent={ListFooterComponent}
      showsVerticalScrollIndicator={false}
    />
  );
}

const styles = StyleSheet.create({
  listContainer: {
    padding: 20,
  },
  emptyListContainer: {
    flexGrow: 1,
  },
  row: {
    justifyContent: 'space-between',
  },
  nftItem: { marginBottom: 16 },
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
  processingOverlay: {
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
});
