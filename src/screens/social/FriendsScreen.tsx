import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import {
  View,
  Text,
  StyleSheet,
  SectionList,
  TextInput,
  TouchableOpacity,
  RefreshControl,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useWallpaperLabelStyle } from '@/hooks/useWallpaperLabelStyle';
import { Theme } from '@/constants/themes';
import {
  useCurrentNetwork,
  useCurrentNetworkConfig,
} from '@/store/networkStore';
import { useIsMessagingEnabled } from '@/store/experimentalStore';
import { addFriendHint } from '@/utils/friendLabel';
import { nameServiceOf } from '@/utils/friendOnNetwork';
import { useFriendsStore, useSortedFriends } from '@/store/friendsStore';
import { Friend } from '@/types/social';
import FriendListItem from '@/components/social/FriendListItem';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import { ListEmptyState } from '@/components/common/ListEmptyState';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassButton } from '@/components/common/GlassButton';

export default function FriendsScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const labelStyle = useWallpaperLabelStyle();
  const { theme } = useTheme();
  const { scrollY } = useHeaderFrost();
  const navigation =
    useNavigation<
      NativeStackNavigationProp<FriendsStackParamList, 'FriendsList'>
    >();
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const networkId = useCurrentNetwork();
  const { capabilities } = useCurrentNetworkConfig();
  const isMessagingEnabled = useIsMessagingEnabled();
  const service = nameServiceOf(networkId);
  const sortedFriends = useSortedFriends(networkId);
  const initialize = useFriendsStore((s) => s.initialize);
  const isInitialized = useFriendsStore((s) => s.isInitialized);
  const isLoading = useFriendsStore((s) => s.isLoading);
  const loadError = useFriendsStore((s) =>
    s.isInitialized ? null : s.lastError
  );
  const isListDamaged = useFriendsStore((s) => s.isListDamaged);
  const startNewList = useFriendsStore((s) => s.startNewList);
  const searchFriends = useFriendsStore((s) => s.searchFriends);
  const refreshAllProfiles = useFriendsStore((s) => s.refreshAllProfiles);
  // Initialize on mount
  useEffect(() => {
    if (!isInitialized) {
      initialize();
    }
  }, [isInitialized, initialize]);

  // Filter friends based on search
  const filteredFriends = searchQuery.trim()
    ? searchFriends(searchQuery, networkId)
    : sortedFriends;

  // Group friends into SectionList sections (empty groups are omitted so no
  // header renders for them, matching the previous conditional rendering).
  const sections = useMemo(() => {
    const favorites = filteredFriends.filter((f) => f.isFavorite);
    const regular = filteredFriends.filter((f) => !f.isFavorite);

    const result: { title: string; data: Friend[] }[] = [];
    if (favorites.length > 0) {
      result.push({ title: 'Favorites', data: favorites });
    }
    if (regular.length > 0) {
      result.push({
        title: searchQuery.trim() ? 'Results' : 'All Friends',
        data: regular,
      });
    }
    return result;
  }, [filteredFriends, searchQuery]);

  // Handle friend press
  const handleFriendPress = useCallback(
    (friend: Friend) => {
      navigation.navigate('FriendProfile', { friendId: friend.id });
    },
    [navigation]
  );

  // Handle add friend
  const handleAddFriend = useCallback(() => {
    navigation.navigate('AddFriend');
  }, [navigation]);

  // Handle refresh
  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await refreshAllProfiles(networkId);
    setIsRefreshing(false);
  }, [refreshAllProfiles, networkId]);

  // Handle my profile
  const handleMyProfile = useCallback(() => {
    navigation.navigate('MyProfile');
  }, [navigation]);

  const handleMessages = useCallback(() => {
    navigation.navigate('MessagesInbox');
  }, [navigation]);

  const handleStartNewList = useCallback(() => {
    Alert.alert(
      'Start a new list?',
      "Your saved friends can't be read and will be removed from this phone.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Start New List',
          style: 'destructive',
          onPress: async () => {
            try {
              await startNewList();
            } catch {
              Alert.alert(
                'Error',
                "Couldn't start a new list. Please try again."
              );
            }
          },
        },
      ]
    );
  }, [startNewList]);

  // Render empty state
  const renderEmptyState = useCallback(() => {
    if (loadError) {
      return (
        <View style={styles.loadError}>
          <ErrorStateView
            error={loadError}
            fallbackMessage={
              isListDamaged
                ? "Your saved friends can't be read."
                : "Couldn't load your friends."
            }
            onRetry={initialize}
            testID="friends-error"
          />
          {isListDamaged && (
            <GlassButton
              variant="secondary"
              size="md"
              label="Start New List"
              onPress={handleStartNewList}
            />
          )}
        </View>
      );
    }

    // Nothing is known about the list until it is loaded.
    if (isLoading || !isInitialized) {
      return null;
    }

    if (searchQuery.trim()) {
      return (
        <ListEmptyState
          icon="search-outline"
          title="No friends found"
          subtitle="Try a different search term"
          style={styles.emptyState}
        />
      );
    }

    return (
      <ListEmptyState
        icon="people-outline"
        title="No friends yet"
        subtitle={addFriendHint(service)}
        style={styles.emptyState}
        action={
          <GlassButton
            variant="primary"
            size="md"
            label="Add Friend"
            icon="person-add"
            onPress={handleAddFriend}
            style={{ marginTop: theme.spacing.lg }}
          />
        }
      />
    );
  }, [
    loadError,
    isListDamaged,
    initialize,
    handleStartNewList,
    isLoading,
    isInitialized,
    service,
    searchQuery,
    styles.emptyState,
    styles.loadError,
    handleAddFriend,
    theme.spacing.lg,
  ]);

  const renderFriendItem = useCallback(
    ({ item }: { item: Friend }) => (
      <FriendListItem
        friend={item}
        onPress={handleFriendPress}
        showLastInteraction={false}
        showAddress
      />
    ),
    [handleFriendPress]
  );

  const renderSectionHeader = useCallback(
    ({ section }: { section: { title: string; data: Friend[] } }) => (
      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, labelStyle]}>{section.title}</Text>
        <Text style={styles.sectionCount}>{section.data.length}</Text>
      </View>
    ),
    [styles.sectionHeader, styles.sectionTitle, styles.sectionCount, labelStyle]
  );

  const keyExtractor = useCallback((item: Friend) => item.id, []);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Friends"
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
          rightAction={
            <View style={styles.headerActions}>
              {isMessagingEnabled && capabilities.messaging && (
                <TouchableOpacity
                  style={styles.headerButton}
                  onPress={handleMessages}
                  accessibilityRole="button"
                  accessibilityLabel="Messages"
                >
                  <Ionicons
                    name="chatbubbles-outline"
                    size={24}
                    color={theme.colors.primary}
                  />
                </TouchableOpacity>
              )}
              {service === 'Envoi' ? (
                <TouchableOpacity
                  style={styles.headerButton}
                  onPress={handleMyProfile}
                  accessibilityRole="button"
                  accessibilityLabel="My profile"
                >
                  <Ionicons
                    name="person-circle-outline"
                    size={28}
                    color={theme.colors.primary}
                  />
                </TouchableOpacity>
              ) : (
                // Holds the header's height so the title stays put across networks.
                <View
                  style={styles.headerButton}
                  testID="profile-placeholder"
                />
              )}
            </View>
          }
        />

        {/* Search Bar */}
        <GlassSurface level={2} style={styles.searchContainer}>
          <View style={styles.searchInputContainer}>
            <Ionicons name="search" size={20} color={theme.colors.textMuted} />
            <TextInput
              style={styles.searchInput}
              placeholder="Search friends"
              placeholderTextColor={theme.colors.textMuted}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoCapitalize="none"
              autoCorrect={false}
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity
                onPress={() => setSearchQuery('')}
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
          {service && searchQuery.trim().length > 0 && (
            <TouchableOpacity
              style={styles.searchExpandButton}
              onPress={() =>
                navigation.navigate('AddFriend', {
                  initialQuery: searchQuery.trim(),
                })
              }
              accessibilityRole="button"
              accessibilityLabel={`Search ${service} for ${searchQuery.trim()}`}
            >
              <Ionicons
                name="person-add-outline"
                size={16}
                color={theme.colors.primary}
              />
              <Text style={styles.searchExpandText}>
                Search {service} for &quot;{searchQuery.trim()}&quot;
              </Text>
            </TouchableOpacity>
          )}
        </GlassSurface>

        {/* Friends List */}
        <SectionList
          scrollEventThrottle={16}
          onScroll={(event) => scrollY.set(event.nativeEvent.contentOffset.y)}
          sections={sections}
          renderItem={renderFriendItem}
          renderSectionHeader={renderSectionHeader}
          keyExtractor={keyExtractor}
          contentContainerStyle={tabBar.content(
            sections.length === 0 ? styles.emptyListContent : styles.listContent
          )}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={theme.colors.primary}
            />
          }
          ListEmptyComponent={renderEmptyState}
          stickySectionHeadersEnabled={false}
          // Rows are variable height (name/address wrapping), so no
          // getItemLayout here — a wrong fixed height breaks scrolling.
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={11}
          // Safe: rows use noBlur, so no BlurView is mounted inside
          // this VirtualizedList (see SafeBlurView's Android warning).
          removeClippedSubviews
          showsVerticalScrollIndicator={false}
        />

        {/* Floating Add Button */}
        <TouchableOpacity
          style={[styles.fab, { bottom: styles.fab.bottom + tabBar.inset }]}
          onPress={handleAddFriend}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Add contact"
        >
          <Ionicons
            name="person-add"
            size={24}
            color={theme.colors.buttonText}
          />
        </TouchableOpacity>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    headerButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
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
    searchExpandButton: {
      minHeight: 44,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: theme.spacing.xs,
    },
    searchExpandText: {
      flexShrink: 1,
      marginLeft: theme.spacing.xs,
      fontSize: 13,
      fontWeight: '600',
      color: theme.colors.primaryDark,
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
    listContent: {
      flexGrow: 1,
      padding: theme.spacing.md,
      paddingBottom: theme.spacing.xxl + 60,
    },
    emptyListContent: {
      flexGrow: 1,
      justifyContent: 'center',
      padding: theme.spacing.md,
    },
    sectionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.sm,
    },
    sectionTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      textTransform: 'uppercase',
    },
    sectionCount: {
      ...theme.typography.caption,
      fontWeight: '700',
      color: theme.colors.primaryDark,
      backgroundColor: theme.colors.primaryLight,
      borderRadius: theme.borderRadius.pill,
      paddingVertical: 4,
      paddingHorizontal: 10,
    },
    loadError: { gap: theme.spacing.md },
    emptyState: {
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.xl,
      paddingVertical: theme.spacing.xxl,
    },
    fab: {
      position: 'absolute',
      right: theme.spacing.lg,
      bottom: theme.spacing.lg,
      width: 56,
      height: 56,
      borderRadius: 28,
      backgroundColor: theme.colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
      ...theme.glowShadows.lg,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
    },
  });
