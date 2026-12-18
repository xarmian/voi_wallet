import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { networkWithCapability } from '@/services/network/config';
import React, { useState, useEffect, useCallback, useRef } from 'react';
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
import { useNavigation, useRoute } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RouteProp } from '@react-navigation/native';
import algosdk from 'algosdk';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { EnvoiService, EnvoiSearchResult } from '@/services/envoi';
import { useFriendsStore } from '@/store/friendsStore';
import { formatAddress } from '@/utils/address';
import AccountAvatar from '@/components/account/AccountAvatar';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassButton } from '@/components/common/GlassButton';
import { NameSearchFailed } from '@/components/common/NameSearchFailed';

interface SearchResultWithStatus extends EnvoiSearchResult {
  isAlreadyFriend: boolean;
}

export default function AddFriendScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation =
    useNavigation<
      NativeStackNavigationProp<FriendsStackParamList, 'AddFriend'>
    >();
  const route = useRoute<RouteProp<FriendsStackParamList, 'AddFriend'>>();
  const [searchQuery, setSearchQuery] = useState(
    () => route.params?.initialQuery ?? ''
  );
  const [searchResults, setSearchResults] = useState<SearchResultWithStatus[]>(
    []
  );
  const [isLoading, setIsLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  // Counts searches and text changes, so only the newest search sets state.
  const searchRun = useRef(0);

  const addFriend = useFriendsStore((state) => state.addFriend);
  const getFriend = useFriendsStore((state) => state.getFriend);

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

    // Don't search if it's a full address
    if (algosdk.isValidAddress(trimmedQuery)) {
      setSearchResults([]);
      setHasSearched(true);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounced search keyed on searchQuery. handleSearch is declared BELOW this effect, so it cannot be listed here without a temporal-dead-zone error; the trailing setTimeout captures it from the scheduling render. It is a stable useCallback over the getFriend store action (a Zustand action, stable identity), so the captured reference never goes stale, and getFriend only annotates isAlreadyFriend on results — it never changes which query is searched.
  }, [searchQuery]);

  const handleSearch = useCallback(
    // eslint-disable-next-line react-hooks/preserve-manual-memoization -- reported because the effect above uses this callback before its declaration and the failed-search notice uses it in render. The compiler already skips this component (the effect's exhaustive-deps disable), so this useCallback is what runs.
    async (query: string) => {
      const run = (searchRun.current += 1);
      setIsLoading(true);
      setSearchFailed(false);
      setHasSearched(true);

      try {
        const envoiService = EnvoiService.forNetwork(
          networkWithCapability('messaging')
        );

        const results = (await envoiService?.searchNames(query)) ?? [];
        if (run !== searchRun.current) return;

        if (results && results.length > 0) {
          // Deduplicate by name
          const uniqueResults = results.filter(
            (result, index, arr) =>
              arr.findIndex((item) => item.name === result.name) === index
          );

          // Check which ones are already friends
          const resultsWithStatus = uniqueResults
            .slice(0, 10)
            .map((result) => ({
              ...result,
              isAlreadyFriend: getFriend(result.name) !== null,
            }));

          setSearchResults(resultsWithStatus);
        } else {
          setSearchResults([]);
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
    },
    [getFriend]
  );

  const handleAddFriend = useCallback(
    async (result: SearchResultWithStatus) => {
      try {
        const newFriend = await addFriend(result.name);

        Alert.alert(
          'Friend Added',
          `${result.name} has been added to your friends!`,
          [
            {
              text: 'View Profile',
              onPress: () => {
                navigation.navigate('FriendProfile', {
                  envoiName: newFriend.envoiName,
                });
              },
            },
            { text: 'OK' },
          ]
        );

        // Update the search results to reflect the change
        setSearchResults((prev) =>
          prev.map((r) =>
            r.name === result.name ? { ...r, isAlreadyFriend: true } : r
          )
        );
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to add friend';
        Alert.alert('Error', errorMessage);
      }
    },
    [addFriend, navigation]
  );

  // Update search term if navigation provides an initial query
  useEffect(() => {
    const nextQuery = route.params?.initialQuery;
    if (nextQuery) {
      setSearchQuery(nextQuery);
    }
  }, [route.params?.initialQuery]);

  const renderSearchResult = (item: SearchResultWithStatus) => (
    <GlassSurface
      key={item.name || item.address}
      style={styles.resultItem}
      level={2}
      noBlur
    >
      <View style={styles.resultContent}>
        {item.avatar ? (
          <Image
            source={{ uri: item.avatar }}
            style={styles.avatar}
            contentFit="cover"
            cachePolicy="memory-disk"
            recyclingKey={item.avatar}
          />
        ) : (
          <AccountAvatar
            address={item.address}
            size={48}
            useEnvoiAvatar={false}
            fallbackToGenerated={true}
            showActiveIndicator={false}
            showRekeyIndicator={false}
          />
        )}
        <View style={styles.resultInfo}>
          <Text style={styles.resultName}>{item.name}</Text>
          <Text style={styles.resultAddress}>
            {formatAddress(item.address)}
          </Text>
        </View>
      </View>

      {item.isAlreadyFriend ? (
        <View style={styles.alreadyFriendBadge}>
          <Ionicons
            name="checkmark-circle"
            size={20}
            color={theme.colors.success}
          />
          <Text style={styles.alreadyFriendText}>Friend</Text>
        </View>
      ) : (
        <GlassButton
          variant="primary"
          size="sm"
          style={styles.addButton}
          label="Add"
          icon="person-add"
          onPress={() => handleAddFriend(item)}
        />
      )}
    </GlassSurface>
  );

  const renderEmptyState = () => {
    if (isLoading) {
      return null;
    }

    if (searchFailed) {
      return (
        <NameSearchFailed onRetry={() => handleSearch(searchQuery.trim())} />
      );
    }

    if (!hasSearched) {
      return (
        <GlassSurface level={2} noBlur style={styles.emptyState}>
          <View style={styles.iconTile}>
            <Ionicons name="search" size={40} color={theme.colors.textMuted} />
          </View>
          <Text style={styles.emptyTitle}>Search for Friends</Text>
          <Text style={styles.emptyText}>
            Enter an Envoi name to find users and add them as friends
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
              color={theme.colors.textMuted}
            />
          </View>
          <Text style={styles.emptyTitle}>No Results Found</Text>
          <Text style={styles.emptyText}>
            No Envoi names match your search. Make sure the name is spelled
            correctly.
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
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <UniversalHeader
            scrollY={scrollY}
            title="Add Friend"
            showBackButton
            onBackPress={() => navigation.goBack()}
            showAccountSelector={false}
            onAccountSelectorPress={() => {}}
          />

          {/* Search Input */}
          <GlassSurface level={2} style={styles.searchContainer}>
            <View style={styles.searchInputContainer}>
              <Ionicons
                name="search"
                size={20}
                color={theme.colors.textMuted}
              />
              <TextInput
                style={styles.searchInput}
                placeholder="Enter Envoi name"
                placeholderTextColor={theme.colors.textMuted}
                value={searchQuery}
                onChangeText={setSearchQuery}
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
                    color={theme.colors.textMuted}
                  />
                </TouchableOpacity>
              )}
            </View>
          </GlassSurface>

          {/* Results */}
          {isLoading ? (
            <GlassSurface
              level={2}
              noBlur
              style={[styles.loadingContainer, tabBar.aboveBar]}
            >
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text style={styles.loadingText}>Searching...</Text>
            </GlassSurface>
          ) : (
            <Animated.ScrollView
              onScroll={onScroll}
              scrollEventThrottle={16}
              contentContainerStyle={tabBar.content(styles.resultsList)}
              keyboardShouldPersistTaps="handled"
            >
              {searchResults.length === 0
                ? renderEmptyState()
                : searchResults.map(renderSearchResult)}
            </Animated.ScrollView>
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
      marginHorizontal: theme.spacing.md,
      marginVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: 4,
      borderRadius: theme.borderRadius.lg,
    },
    searchInputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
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
    loadingContainer: {
      margin: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    loadingText: {
      fontSize: 16,
      color: theme.colors.textSecondary,
    },
    resultsList: {
      flexGrow: 1,
      padding: theme.spacing.md,
    },
    addButton: { minHeight: 44 },
    resultItem: {
      borderRadius: theme.borderRadius.xl,
      gap: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: theme.spacing.md,
      marginBottom: theme.spacing.sm,
    },
    resultContent: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      gap: theme.spacing.sm,
    },
    avatar: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: theme.colors.glassBackground,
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
    },
    alreadyFriendBadge: {
      backgroundColor: theme.colors.successLight,
      borderRadius: theme.borderRadius.pill,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.sm,
    },
    alreadyFriendText: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.success,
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
    emptyTitle: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    emptyText: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
    },
  });
