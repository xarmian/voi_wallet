import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import {
  View,
  Text,
  FlatList,
  ActivityIndicator,
  StyleSheet,
  RefreshControl,
  TextInput,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { ARC72Collection } from '@/types/nft';
import { NFTService } from '@/services/nft';
import { useCurrentNetwork } from '@/store/networkStore';
import type { NetworkId } from '@/types/network';
import { Theme } from '@/constants/themes';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import CollectionListItem from '@/components/common/CollectionListItem';
import { ListFooterSpinner } from '@/components/common/ListFooterSpinner';

/** `open` starts from nothing; `refresh` keeps what is shown until it succeeds. */
type Load = 'open' | 'refresh' | 'more';

interface CollectionBrowserProps {
  theme: Theme;
  networkId?: NetworkId;
  onCollectionPress: (collection: ARC72Collection) => void;
  showSearch?: boolean;
  searchPlaceholder?: string;
}

export default function CollectionBrowser({
  theme,
  networkId: networkOverride,
  onCollectionPress,
  showSearch = true,
  searchPlaceholder = 'Search collections...',
}: CollectionBrowserProps) {
  const tabBar = useTabBarLayout();
  const currentNetwork = useCurrentNetwork();
  const networkId = networkOverride ?? currentNetwork;
  // Counts searches and refreshes; only the newest one's answers count.
  const loadRun = useRef(0);
  const [collections, setCollections] = useState<ARC72Collection[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextToken, setNextToken] = useState<string | undefined>();
  const [hasMore, setHasMore] = useState(false);
  // Why the first page, or the page after those shown, couldn't be loaded.
  const [loadError, setLoadError] = useState<unknown>(null);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    loadCollections('open');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadCollections also tracks the page cursor, which must not reset pagination.
  }, [debouncedSearchQuery, networkId]);

  const loadCollections = useCallback(
    async (load: Load) => {
      const reset = load !== 'more';
      const run = reset ? ++loadRun.current : loadRun.current;
      setLoadingMore(!reset);
      if (load === 'open') {
        setIsLoading(true);
        setCollections([]);
        setNextToken(undefined);
        setHasMore(false);
        setLoadError(null);
        setMoreError(null);
      }

      try {
        const response = await NFTService.fetchCollections(networkId, {
          name: debouncedSearchQuery || undefined,
          blacklisted: false,
          limit: 20,
          nextToken: reset ? undefined : nextToken,
        });
        if (loadRun.current !== run) return;

        // Filter out collections with zero items or no name
        const nonEmptyCollections = response.collections.filter(
          (collection) => collection.totalSupply > 0 && collection.name !== null
        );

        if (reset) {
          setCollections(nonEmptyCollections);
          setLoadError(null);
        } else {
          // Use a Set to prevent duplicates when paginating
          setCollections((prev) => {
            const existingIds = new Set(prev.map((c) => c.contractId));
            const newCollections = nonEmptyCollections.filter(
              (c) => !existingIds.has(c.contractId)
            );
            return [...prev, ...newCollections];
          });
        }

        setNextToken(response.nextToken);
        setHasMore(!!response.nextToken);
        setMoreError(null);
      } catch (error) {
        if (loadRun.current !== run) return;
        console.error('Failed to load collections:', error);
        if (reset) setLoadError(error);
        else setMoreError(error);
      } finally {
        if (loadRun.current === run) {
          setIsLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [debouncedSearchQuery, nextToken, networkId]
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await loadCollections('refresh');
    setRefreshing(false);
  };

  const handleLoadMore = () => {
    if (!loadingMore && !refreshing && hasMore) {
      loadCollections('more');
    }
  };

  // After a failure the next page waits for Retry instead of the scroll.
  const handleEndReached = () => {
    if (!moreError) handleLoadMore();
  };

  const renderSearchBar = () => {
    if (!showSearch) return null;

    return (
      <GlassSurface level={2} style={styles.searchContainer}>
        <Ionicons name="search" size={20} color={theme.colors.textMuted} />
        <TextInput
          style={[styles.searchInput, { color: theme.colors.text }]}
          placeholder={searchPlaceholder}
          placeholderTextColor={theme.colors.placeholder}
          value={searchQuery}
          onChangeText={setSearchQuery}
          clearButtonMode="while-editing"
          returnKeyType="search"
        />
      </GlassSurface>
    );
  };

  const renderEmptyState = () => (
    <GlassSurface level={2} noBlur style={styles.emptyContainer}>
      <View
        style={{
          backgroundColor: theme.colors.primaryLight,
          padding: 12,
          borderRadius: theme.borderRadius.lg,
        }}
      >
        <Ionicons
          name={searchQuery ? 'search-outline' : 'images-outline'}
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
        {searchQuery ? 'No collections found' : 'Search Collections'}
      </Text>
      <Text
        style={[styles.emptySubtitle, { color: theme.colors.textSecondary }]}
      >
        {searchQuery
          ? 'Try a different search term'
          : 'Search to discover verified NFT collections on Voi Network'}
      </Text>
    </GlassSurface>
  );

  const renderLoadError = () => (
    <ErrorStateView
      error={loadError}
      fallbackMessage="Couldn't load collections."
      onRetry={onRefresh}
      variant={collections.length > 0 ? 'inline' : 'block'}
      style={styles.loadError}
      testID="collections-error"
    />
  );

  const renderMoreError = () => (
    <ErrorStateView
      error={moreError}
      fallbackMessage="Couldn't load more collections."
      onRetry={handleLoadMore}
      variant="inline"
      style={styles.loadError}
      testID="collections-more-error"
    />
  );

  let emptyState: React.ReactElement;
  if (loadError) emptyState = renderLoadError();
  else if (moreError) emptyState = renderMoreError();
  else emptyState = renderEmptyState();

  if (isLoading) {
    return (
      <>
        {renderSearchBar()}
        <GlassSurface
          level={2}
          noBlur
          style={[styles.loadingContainer, tabBar.aboveBar]}
        >
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text
            style={[styles.loadingText, { color: theme.colors.textSecondary }]}
          >
            Loading collections...
          </Text>
        </GlassSurface>
      </>
    );
  }

  return (
    <>
      {renderSearchBar()}
      {!!loadError && collections.length > 0 && renderLoadError()}
      <FlatList
        key="collections-browser"
        data={collections}
        renderItem={({ item }) => (
          <CollectionListItem collection={item} onPress={onCollectionPress} />
        )}
        keyExtractor={(item) => item.contractId.toString()}
        contentContainerStyle={tabBar.content(
          collections.length === 0
            ? styles.emptyListContainer
            : styles.listContainer
        )}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.colors.primary}
            colors={[theme.colors.primary]}
          />
        }
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={emptyState}
        ListFooterComponent={
          <>
            {!!moreError && collections.length > 0 && renderMoreError()}
            <ListFooterSpinner visible={loadingMore} />
          </>
        }
        showsVerticalScrollIndicator={false}
      />
    </>
  );
}

const styles = StyleSheet.create({
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginTop: 4,
    paddingHorizontal: 16,
    paddingVertical: 4,
    borderRadius: 18,
    gap: 8,
  },
  searchInput: { minHeight: 44, flex: 1, fontSize: 16, padding: 0 },
  listContainer: {
    paddingTop: 8,
    paddingBottom: 20,
  },
  emptyListContainer: {
    flexGrow: 1,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    margin: 16,
    borderRadius: 24,
  },
  loadError: { margin: 16 },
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
