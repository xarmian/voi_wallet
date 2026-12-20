import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import UniversalHeader from '@/components/common/UniversalHeader';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { NameSearchFailed } from '@/components/common/NameSearchFailed';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { canonicalAddress } from '@/utils/canonicalAddress';
import { WalletStackParamList } from '@/navigation/AppNavigator';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { getActiveNameProvider } from '@/services/names';
import { formatAddress } from '@/utils/address';
import AccountAvatar from '@/components/account/AccountAvatar';
import { useFriendsStore } from '@/store/friendsStore';

interface SearchResult {
  address: string;
  name?: string;
  avatar?: string;
  bio?: string;
}

export default function AccountSearchScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation =
    useNavigation<NativeStackNavigationProp<WalletStackParamList>>();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  // Counts searches and text changes, so only the newest search sets state.
  const searchRun = useRef(0);

  const handleSearch = useCallback(async (query: string) => {
    const trimmedQuery = query.trim();

    if (trimmedQuery.length === 0) {
      setSearchResults([]);
      setHasSearched(false);
      return;
    }

    if (trimmedQuery.length < 2) {
      setSearchResults([]);
      setHasSearched(false);
      return;
    }

    const run = (searchRun.current += 1);
    setIsLoading(true);
    setHasSearched(true);
    setSearchFailed(false);

    try {
      const nameProvider = getActiveNameProvider();

      // Check if it's a valid Algorand address (58 characters)
      const address = canonicalAddress(trimmedQuery);
      if (address) {
        // Search by exact address
        const nameInfo = (await nameProvider?.getName(address)) ?? null;
        if (run !== searchRun.current) return;

        if (nameInfo) {
          setSearchResults([
            {
              address,
              name: nameInfo.name,
              avatar: nameInfo.avatar,
              bio: nameInfo.bio,
            },
          ]);
        } else {
          // Valid address but no Envoi name
          setSearchResults([
            {
              address,
            },
          ]);
        }
      } else {
        // Use search pattern endpoint for partial name matches
        const searchResults =
          (await nameProvider?.searchNames(trimmedQuery)) ?? [];
        if (run !== searchRun.current) return;

        if (searchResults && searchResults.length > 0) {
          // Deduplicate by name
          const uniqueResults = searchResults.filter(
            (result, index, arr) =>
              arr.findIndex((item) => item.name === result.name) === index
          );

          // Fetch full profile info for each search result to get bio
          const resultsWithBio = await Promise.all(
            uniqueResults.slice(0, 10).map(async (result) => {
              const fullInfo =
                (await nameProvider?.getName(result.address)) ?? null;
              return {
                address: result.address,
                name: result.name,
                avatar: result.avatar || fullInfo?.avatar,
                bio: fullInfo?.bio,
              };
            })
          );
          if (run !== searchRun.current) return;
          setSearchResults(resultsWithBio);
        } else {
          setSearchResults([]);
        }
      }
    } catch (error) {
      if (run !== searchRun.current) return;
      console.error('Search error:', error);
      setSearchResults([]);
      setSearchFailed(true);
    } finally {
      if (run === searchRun.current) {
        setIsLoading(false);
      }
    }
  }, []);

  // Auto-search as user types (debounced)
  useEffect(() => {
    const trimmedQuery = searchQuery.trim();

    setIsLoading(false);
    setSearchFailed(false);
    setHasSearched(false);

    if (trimmedQuery.length === 0) {
      setSearchResults([]);
      return;
    }

    if (trimmedQuery.length < 2) {
      setSearchResults([]);
      return;
    }

    // Debounce the search
    const timeoutId = setTimeout(() => {
      handleSearch(trimmedQuery);
    }, 400);

    return () => {
      clearTimeout(timeoutId);
      searchRun.current += 1;
    };
  }, [searchQuery, handleSearch]);

  const handleSearchSubmit = useCallback(() => {
    handleSearch(searchQuery);
  }, [searchQuery, handleSearch]);

  const addFriend = useFriendsStore((state) => state.addFriend);
  const removeFriend = useFriendsStore((state) => state.removeFriend);
  const getFriend = useFriendsStore((state) => state.getFriend);

  const handleResultPress = useCallback(
    (result: SearchResult) => {
      // Navigate to the account profile with the selected address
      navigation.navigate('AccountInfo', { address: result.address });
    },
    [navigation]
  );

  const handleToggleFriend = useCallback(
    async (result: SearchResult) => {
      if (!result.name) {
        Alert.alert(
          'Cannot Add Friend',
          'This account does not have an Envoi name.'
        );
        return;
      }

      const friend = getFriend(result.name);
      const isCurrentlyFriend = friend !== null;

      try {
        if (isCurrentlyFriend) {
          await removeFriend(result.name);
          Alert.alert(
            'Friend Removed',
            `${result.name} has been removed from your friends.`
          );
        } else {
          await addFriend(result.name);
          Alert.alert(
            'Friend Added',
            `${result.name} has been added to your friends!`
          );
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Operation failed';
        Alert.alert('Error', errorMessage);
      }
    },
    [addFriend, removeFriend, getFriend]
  );

  const renderAvatar = useCallback(
    (item: SearchResult) => {
      if (item.avatar) {
        return (
          <Image
            source={{ uri: item.avatar }}
            style={styles.avatar}
            contentFit="cover"
            cachePolicy="memory-disk"
            recyclingKey={item.avatar}
          />
        );
      }

      // Fallback to AccountAvatar for generated avatars
      return (
        <AccountAvatar
          address={item.address}
          size={48}
          useEnvoiAvatar={false}
          fallbackToGenerated={true}
          showActiveIndicator={false}
          showRekeyIndicator={false}
        />
      );
    },
    [styles]
  );

  const renderSearchResult = useCallback(
    ({ item }: { item: SearchResult }) => {
      const friend = item.name ? getFriend(item.name) : null;
      const isCurrentlyFriend = friend !== null;

      return (
        <GlassSurface level={2} noBlur style={styles.resultCard}>
          <TouchableOpacity
            style={styles.resultItem}
            onPress={() => handleResultPress(item)}
            activeOpacity={0.7}
            accessible
            accessibilityRole="button"
            accessibilityLabel={`${item.name ? `${item.name}, ` : ''}${formatAddress(item.address)}`}
            accessibilityHint="Opens this account's profile"
          >
            {renderAvatar(item)}
            <View style={styles.resultInfo}>
              {item.name && <Text style={styles.resultName}>{item.name}</Text>}
              <Text style={styles.resultAddress}>
                {formatAddress(item.address)}
              </Text>
              {item.bio && (
                <Text style={styles.resultBio} numberOfLines={2}>
                  {item.bio}
                </Text>
              )}
            </View>
            <Ionicons
              name="chevron-forward"
              size={20}
              color={styles.chevron.color}
            />
          </TouchableOpacity>

          {item.name && (
            <TouchableOpacity
              style={[
                styles.friendButton,
                isCurrentlyFriend && styles.friendButtonRemove,
              ]}
              onPress={() => handleToggleFriend(item)}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={
                isCurrentlyFriend
                  ? `Remove ${item.name || formatAddress(item.address)} from contacts`
                  : `Add ${item.name || formatAddress(item.address)} to contacts`
              }
            >
              <Ionicons
                name={isCurrentlyFriend ? 'person-remove' : 'person-add'}
                size={18}
                color={
                  isCurrentlyFriend
                    ? styles.friendButtonRemoveText.color
                    : styles.friendButtonText.color
                }
              />
              <Text
                style={[
                  styles.friendButtonText,
                  isCurrentlyFriend && styles.friendButtonRemoveText,
                ]}
              >
                {isCurrentlyFriend ? 'Remove Friend' : 'Add to Friends'}
              </Text>
            </TouchableOpacity>
          )}
        </GlassSurface>
      );
    },
    [styles, handleResultPress, handleToggleFriend, getFriend, renderAvatar]
  );

  const renderEmptyState = () => {
    if (isLoading) {
      return null;
    }

    if (searchFailed) {
      return <NameSearchFailed onRetry={handleSearchSubmit} />;
    }

    if (!hasSearched) {
      return (
        <GlassSurface level={2} noBlur style={styles.emptyState}>
          <View style={styles.iconTile}>
            <Ionicons name="search" size={40} color={styles.emptyIcon.color} />
          </View>
          <Text style={styles.emptyTitle}>Search for Accounts</Text>
          <Text style={styles.emptyText}>
            Enter an Algorand address or Envoi name to find users and view their
            profiles
          </Text>
        </GlassSurface>
      );
    }

    if (searchResults.length === 0) {
      return (
        <GlassSurface level={2} noBlur style={styles.emptyState}>
          <View style={styles.iconTile}>
            <Ionicons
              name="alert-circle-outline"
              size={40}
              color={styles.emptyIcon.color}
            />
          </View>
          <Text style={styles.emptyTitle}>No Results Found</Text>
          <Text style={styles.emptyText}>
            We couldn&apos;t find any accounts matching your search
          </Text>
        </GlassSurface>
      );
    }

    return null;
  };

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <KeyboardAvoidingView
          style={styles.keyboardAvoid}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          {/* Header */}
          <UniversalHeader
            scrollY={scrollY}
            title="Search Accounts"
            showBackButton
            backAccessibilityLabel="Go back"
            onBackPress={() => navigation.goBack()}
            showAccountSelector={false}
          />

          {/* Search Input */}
          <View style={styles.searchContainer}>
            <GlassSurface level={2} style={styles.searchInputContainer}>
              <Ionicons
                name="search"
                size={20}
                color={styles.searchIcon.color}
              />
              <TextInput
                style={styles.searchInput}
                placeholder="Address or Envoi name"
                placeholderTextColor={styles.searchPlaceholder.color}
                value={searchQuery}
                onChangeText={setSearchQuery}
                onSubmitEditing={handleSearchSubmit}
                returnKeyType="search"
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
              />
              {searchQuery.length > 0 && (
                <TouchableOpacity
                  onPress={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                    setHasSearched(false);
                  }}
                  accessibilityRole="button"
                  style={styles.clearButton}
                  accessibilityLabel="Clear search"
                >
                  <Ionicons
                    name="close-circle"
                    size={20}
                    color={styles.searchIcon.color}
                  />
                </TouchableOpacity>
              )}
            </GlassSurface>
            <TouchableOpacity
              style={styles.searchButton}
              onPress={handleSearchSubmit}
              disabled={isLoading || searchQuery.trim().length === 0}
              accessibilityRole="button"
              accessibilityLabel="Search accounts"
              accessibilityState={{
                disabled: isLoading || searchQuery.trim().length === 0,
                busy: isLoading,
              }}
            >
              <Text style={styles.searchButtonText}>Search</Text>
            </TouchableOpacity>
          </View>

          {/* Results */}
          {isLoading ? (
            <GlassSurface
              level={2}
              noBlur
              style={[styles.loadingContainer, tabBar.aboveBar]}
            >
              <ActivityIndicator size="large" color={styles.loader.color} />
              <Text style={styles.loadingText}>Searching...</Text>
            </GlassSurface>
          ) : (
            <Animated.FlatList
              onScroll={onScroll}
              scrollEventThrottle={16}
              data={searchResults}
              renderItem={renderSearchResult}
              keyExtractor={(item) => item.name || item.address}
              contentContainerStyle={tabBar.content(styles.resultsList)}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={renderEmptyState}
            />
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    keyboardAvoid: {
      flex: 1,
    },
    searchContainer: {
      flexDirection: 'row',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    searchInputContainer: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    searchIcon: {
      color: theme.colors.textSecondary,
    },
    clearButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    searchInput: {
      flex: 1,
      minHeight: 44,
      ...theme.typography.body,
      color: theme.colors.text,
    },
    searchPlaceholder: { color: theme.colors.textMuted },
    searchButton: {
      minHeight: 48,
      ...theme.glowShadows.sm,
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.lg,
      justifyContent: 'center',
      alignItems: 'center',
    },
    searchButtonText: {
      color: theme.colors.buttonText,
      fontSize: 16,
      fontWeight: '600',
    },
    loadingContainer: {
      margin: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: theme.spacing.md,
    },
    loader: {
      color: theme.colors.primary,
    },
    loadingText: {
      fontSize: 16,
      color: theme.colors.textSecondary,
    },
    resultsList: {
      paddingHorizontal: theme.spacing.md,
      flexGrow: 1,
      paddingVertical: theme.spacing.sm,
    },
    resultCard: {
      marginVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.lg,
      overflow: 'hidden',
    },
    resultItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      gap: theme.spacing.md,
    },
    resultInfo: {
      flex: 1,
    },
    resultName: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    resultAddress: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
      marginBottom: 4,
    },
    resultBio: {
      fontSize: 13,
      color: theme.colors.textSecondary,
      lineHeight: 18,
    },
    chevron: {
      color: theme.colors.textSecondary,
    },
    iconTile: {
      backgroundColor: theme.colors.primaryLight,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
    },
    emptyState: {
      borderRadius: theme.borderRadius.xl,
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.xl,
      paddingVertical: theme.spacing.xxl,
    },
    emptyIcon: { color: theme.colors.primaryDark },
    emptyTitle: {
      marginTop: theme.spacing.lg,
      ...theme.typography.heading2,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    emptyText: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
    avatar: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: theme.colors.background,
    },
    friendButton: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      marginHorizontal: theme.spacing.md,
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      gap: theme.spacing.xs,
    },
    friendButtonText: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    friendButtonRemove: {
      backgroundColor: theme.colors.errorLight,
      borderWidth: 1,
      borderColor: theme.colors.error,
    },
    friendButtonRemoveText: {
      color: theme.colors.error,
    },
  });
