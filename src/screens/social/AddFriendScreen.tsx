import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { useCurrentNetwork } from '@/store/networkStore';
import { friendOnNetwork, nameServiceOf } from '@/utils/friendOnNetwork';
import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
} from 'react';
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
import type {
  RouteProp,
  CompositeNavigationProp,
} from '@react-navigation/native';
import { canonicalAddress } from '@/utils/canonicalAddress';
import {
  safeNetworkName,
  alertNames,
  labelText,
  spokenNames,
  NICKNAME_MAX,
  friendLabel,
  matchesNickname,
} from '@/utils/friendLabel';
import { AddressName } from '@/components/social/AddressName';
import type { Friend } from '@/types/social';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { getNameProvider, type NameSearchResult } from '@/services/names';
import {
  useFriendsStore,
  useNetworkFriends,
  findFriendByAddress,
} from '@/store/friendsStore';
import { formatAddress } from '@/utils/address';
import AccountAvatar from '@/components/account/AccountAvatar';
import type {
  FriendsStackParamList,
  RootStackParamList,
} from '@/navigation/AppNavigator';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassButton } from '@/components/common/GlassButton';
import { NameSearchFailed } from '@/components/common/NameSearchFailed';

export default function AddFriendScreen() {
  const networkId = useCurrentNetwork();
  const service = nameServiceOf(networkId);
  const friends = useNetworkFriends(networkId);
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation =
    useNavigation<
      CompositeNavigationProp<
        NativeStackNavigationProp<FriendsStackParamList, 'AddFriend'>,
        NativeStackNavigationProp<RootStackParamList>
      >
    >();
  const route = useRoute<RouteProp<FriendsStackParamList, 'AddFriend'>>();
  const [searchQuery, setSearchQuery] = useState(
    () => route.params?.initialQuery ?? ''
  );
  const [searchResults, setSearchResults] = useState<NameSearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  // Counts searches and text changes, so only the newest search sets state.
  const searchRun = useRef(0);

  const addFriend = useFriendsStore((state) => state.addFriend);
  const getFriendByName = useFriendsStore((state) => state.getFriendByName);
  const address = canonicalAddress(searchQuery.trim());
  const initialized = useFriendsStore((s) => s.isInitialized);
  // Loaded, or failed to load (then no nickname is known to protect).
  const friendsKnown = useFriendsStore(
    (s) => s.isInitialized || (!s.isLoading && !!s.lastError)
  );
  // Text from a private nickname never reaches the name service.
  const nicknameTyped = matchesNickname(friends, searchQuery);
  const initialize = useFriendsStore((s) => s.initialize);
  useEffect(() => {
    if (!initialized) void initialize();
  }, [initialized, initialize]);
  // Clearing a scan must not bring back the original search text.
  const initialQuery = route.params?.initialQuery;
  const previousQuery = useRef(initialQuery);
  const qrResult = route.params?.qrResult;
  useEffect(() => {
    const nextQuery =
      qrResult || (initialQuery !== previousQuery.current && initialQuery);
    previousQuery.current = initialQuery;
    if (nextQuery) setSearchQuery(nextQuery);
    if (qrResult) navigation.setParams({ qrResult: undefined });
  }, [navigation, qrResult, initialQuery]);
  const showAdded = useCallback(
    (friend: Friend) => {
      const label = friendLabel(
        friendOnNetwork(friend, networkId),
        friend.address
      );
      Alert.alert(
        'Friend Added',
        `${alertNames(labelText(label))} has been added to your friends!`,
        [
          {
            text: 'View Profile',
            onPress: () =>
              navigation.navigate('FriendProfile', { friendId: friend.id }),
          },
          { text: 'OK' },
        ]
      );
    },
    [navigation, networkId]
  );

  const handleSearch = useCallback(
    async (query: string) => {
      const run = (searchRun.current += 1);
      setIsLoading(true);
      setSearchFailed(false);
      setHasSearched(true);

      try {
        const results =
          (await getNameProvider(networkId)?.searchNames(query)) ?? [];
        if (run !== searchRun.current) return;
        const unique = results.filter(
          (result, index, all) =>
            all.findIndex((item) => item.name === result.name) === index
        );
        setSearchResults(unique.slice(0, 10));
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
    [networkId]
  );

  // Results belong to the network that returned them: clear them before a new
  // network paints. While typing, the previous results stay up until the
  // debounced search replaces them.
  const resultsNetwork = useRef(networkId);
  useLayoutEffect(() => {
    const trimmedQuery = searchQuery.trim();

    setIsLoading(false);
    setSearchFailed(false);
    setHasSearched(false);

    const searchable =
      !!service &&
      trimmedQuery.length >= 2 &&
      !address &&
      friendsKnown &&
      !nicknameTyped;
    if (!searchable || resultsNetwork.current !== networkId) {
      resultsNetwork.current = networkId;
      setSearchResults([]);
    }
    if (!searchable) return;

    // Debounce the search
    const timeoutId = setTimeout(() => {
      handleSearch(trimmedQuery);
    }, 400);

    return () => {
      clearTimeout(timeoutId);
      searchRun.current += 1;
    };
  }, [
    searchQuery,
    address,
    handleSearch,
    service,
    networkId,
    friendsKnown,
    nicknameTyped,
  ]);

  const handleAddFriend = useCallback(
    async (result: NameSearchResult) => {
      try {
        const newFriend = await addFriend(result.name, networkId);
        showAdded(newFriend);
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to add friend';
        Alert.alert('Error', alertNames(errorMessage));
      }
    },
    [addFriend, networkId, showAdded]
  );

  const renderSearchResult = (item: NameSearchResult) => (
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
          <Text style={styles.resultName}>
            {safeNetworkName(item.name) ?? formatAddress(item.address)}
          </Text>
          <Text style={styles.resultAddress}>
            {formatAddress(item.address)}
          </Text>
        </View>
      </View>

      {findFriendByAddress(friends, item.address) ||
      getFriendByName(item.name, networkId) ? (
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

    if (
      nicknameTyped &&
      service &&
      !address &&
      searchQuery.trim().length >= 2
    ) {
      return (
        <GlassSurface level={2} noBlur style={styles.emptyState}>
          <View style={styles.iconTile}>
            <Ionicons
              name="pricetag-outline"
              size={40}
              color={theme.colors.textMuted}
            />
          </View>
          <Text style={styles.emptyText}>
            Matches one of your nicknames, so it wasn&apos;t searched. Nicknames
            stay on this device. Find this friend in your list, or enter their
            address.
          </Text>
        </GlassSurface>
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
            {service === 'NFD'
              ? 'Search NFD names ending in .algo, paste an address, or scan a QR code.'
              : service
                ? 'Add friends by Envoi name or address.'
                : 'Paste an address or scan a QR code.'}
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
            No {service} names match your search. Make sure the name is spelled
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
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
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
                placeholder={
                  service ? `${service} name or address` : 'Address or QR code'
                }
                placeholderTextColor={theme.colors.textMuted}
                value={searchQuery}
                onChangeText={setSearchQuery}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
              />
              <TouchableOpacity
                style={styles.clearButton}
                accessibilityRole="button"
                accessibilityLabel="Scan QR code"
                onPress={() =>
                  navigation.navigate('QRScanner', {
                    returnTo: {
                      routeKey: route.key,
                      navigatorKey: navigation.getState().key,
                    },
                  })
                }
              >
                <Ionicons
                  name="qr-code-outline"
                  size={22}
                  color={theme.colors.primary}
                />
              </TouchableOpacity>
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
              {address ? (
                <AddressCard
                  key={networkId + ':' + address}
                  address={address}
                  onAdded={showAdded}
                />
              ) : searchResults.length === 0 ? (
                renderEmptyState()
              ) : (
                searchResults.map(renderSearchResult)
              )}
            </Animated.ScrollView>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </NFTBackground>
  );
}

function AddressCard({
  address,
  onAdded,
}: {
  address: string;
  onAdded: (friend: Friend) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const networkId = useCurrentNetwork();
  const service = nameServiceOf(networkId);
  const saved = useFriendsStore((s) => findFriendByAddress(s.friends, address));
  const existing = saved && friendOnNetwork(saved, networkId);
  const add = useFriendsStore((s) => s.addFriendByAddress);
  const [nickname, setNickname] = useState('');
  const [name, setName] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const lookupRun = useRef(0);
  useEffect(() => {
    const run = ++lookupRun.current;
    const timer = setTimeout(async () => {
      try {
        const profile = await getNameProvider(networkId)?.getName(address);
        if (
          run === lookupRun.current &&
          profile &&
          (canonicalAddress(profile.address) ?? profile.address) === address
        ) {
          setName(safeNetworkName(profile.name));
        }
      } catch {
        // The address alone is enough to add this friend.
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      lookupRun.current += 1;
    };
  }, [address, networkId]);
  const save = async () => {
    setSaving(true);
    try {
      onAdded(await add(address, nickname, networkId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to add friend.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <GlassSurface level={2} noBlur style={styles.addressCard}>
      <View style={styles.resultContent}>
        <AccountAvatar
          address={address}
          size={48}
          useEnvoiAvatar={false}
          fallbackToGenerated
          showActiveIndicator={false}
          showRekeyIndicator={false}
        />
        <Text selectable style={[styles.resultAddress, styles.resultInfo]}>
          {address}
        </Text>
      </View>
      {name && (
        <Text style={styles.resultName}>
          {service} name: {name}
        </Text>
      )}
      {existing ? (
        <View style={styles.alreadyFriendBadge}>
          <Text style={styles.alreadyFriendText}>Already a friend</Text>
          <AddressName
            address={address}
            label={friendLabel(existing, address)}
            variant="row"
            showAddress={false}
          />
        </View>
      ) : (
        <>
          <TextInput
            accessibilityLabel="Your nickname"
            placeholder="Nickname (optional)"
            placeholderTextColor={theme.colors.textMuted}
            style={styles.nicknameInput}
            maxLength={NICKNAME_MAX}
            value={nickname}
            autoCorrect={false}
            onChangeText={(value) => {
              setNickname(value);
              setError('');
            }}
          />
          {!!error && (
            <Text
              accessibilityRole="alert"
              accessibilityLabel={spokenNames(error)}
              style={{ color: theme.colors.error }}
            >
              {error}
            </Text>
          )}
          <GlassButton
            label="Add"
            icon="person-add"
            variant="primary"
            disabled={saving}
            onPress={save}
          />
        </>
      )}
    </GlassSurface>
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
    addressCard: {
      gap: theme.spacing.md,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
    },
    nicknameInput: {
      ...theme.typography.body,
      color: theme.colors.text,
      backgroundColor: theme.colors.surfacePressed,
      minHeight: 44,
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.sm,
    },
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
      flexWrap: 'wrap',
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
