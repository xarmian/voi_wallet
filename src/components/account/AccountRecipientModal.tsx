import {
  friendLabel,
  addFriendHint,
  verifiedEnvoiName,
  labelText,
  addressAccessibilityLabel,
} from '@/utils/friendLabel';
import { AddressName } from '@/components/social/AddressName';
import { bottomSheetColumnStyle } from '@/constants/layout';
import { useContentWidth } from '@/hooks/useContentWidth';
import React, { useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ListRenderItem,
} from 'react-native';
import { ErrorStateView } from '@/components/common/ErrorStateView';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { SheetModal } from '@/components/common/SheetModal';
import {
  useThemedStyles,
  useThemeColors,
  useThemeSpacing,
} from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useBottomSheetModalVisibility } from '@/hooks/useBottomSheetModalVisibility';
import {
  FIT_ONE_LINE,
  useEnlargedText,
  wordFitMultiplier,
} from '@/hooks/useEnlargedText';
import { BottomSheetBackdrop, BottomSheetFlatList } from '@gorhom/bottom-sheet';
import type { BottomSheetModal } from '@gorhom/bottom-sheet';
import { BottomSheetDefaultBackdropProps } from '@gorhom/bottom-sheet/lib/typescript/components/bottomSheetBackdrop/types';
import { useAccounts, useActiveAccount } from '@/store/walletStore';
import { AccountMetadata } from '@/types/wallet';
import AccountAvatar from './AccountAvatar';
import { formatAddress } from '@/utils/address';
import { nameServiceOf } from '@/utils/friendOnNetwork';
import { useCurrentNetwork } from '@/store/networkStore';
import { useSortedFriends, useFriendsStore } from '@/store/friendsStore';
import {
  useGroupRows,
  useGroupsStore,
  type GroupRow,
} from '@/store/groupsStore';
import { GroupAvatar } from '@/components/social/GroupAvatar';
import { useMessagingSession } from '@/screens/social/useMessagingSession';
import { Friend } from '@/types/social';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type Recipient = AccountMetadata | Friend | GroupRow;

const tabs = [
  {
    id: 'accounts',
    label: 'Accounts',
    accessibilityLabel: 'My accounts',
    icon: 'wallet-outline',
    emptyTitle: 'No other accounts',
    emptyMessage: 'You only have one account in your wallet.',
  },
  {
    id: 'friends',
    label: 'Friends',
    accessibilityLabel: 'Contacts',
    icon: 'people-outline',
    emptyTitle: 'No friends yet',
  },
  {
    id: 'groups',
    label: 'Groups',
    accessibilityLabel: 'Groups',
    icon: 'people-circle-outline',
    emptyTitle: 'No groups yet',
    emptyMessage: "Groups you're a member of appear here.",
  },
] as const;

const groupName = (row: GroupRow) => row.name ?? 'Group chat';
const TAB_ICON_SIZE = 20;
const AVATAR_SIZE = 40;
const CHEVRON_SIZE = 20;
const STAR_SIZE = 16;

interface AccountRecipientModalProps {
  isVisible: boolean;
  showGroups?: boolean;
  onClose: () => void;
  onAccountSelect: (address: string, accountLabel?: string) => void;
}

export default function AccountRecipientModal({
  isVisible,
  showGroups = false,
  onClose,
  onAccountSelect,
}: AccountRecipientModalProps) {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const bottomSheetRef = useRef<BottomSheetModal>(null);
  // Open/close the bottom sheet based on visibility (guarded, TASK-432)
  const { onChange: syncSheetVisibility, onDismiss: handleSheetDismiss } =
    useBottomSheetModalVisibility(bottomSheetRef, isVisible);
  const accounts = useAccounts();
  const activeAccount = useActiveAccount();
  const networkId = useCurrentNetwork();
  const friends = useSortedFriends(networkId);
  const friendsInitialized = useFriendsStore((state) => state.isInitialized);
  const initializeFriends = useFriendsStore((state) => state.initialize);
  const friendsLoadError = useFriendsStore((state) =>
    state.isInitialized ? null : state.lastError
  );
  const isFriendsListDamaged = useFriendsStore((state) => state.isListDamaged);
  const insets = useSafeAreaInsets();
  const { lg: spacingLg, xs: spacingXs } = useThemeSpacing();
  const enlarged = useEnlargedText();
  const width = useContentWidth();
  // The width a tab label has: with three tabs the icon sits above it; with
  // two it sits beside it (TAB_ICON_SIZE plus the icon's right margin).
  const tabLabelWidth = showGroups
    ? (width - 2 * spacingLg) / 3
    : (width - 2 * spacingLg) / 2 - TAB_ICON_SIZE - spacingXs;
  const rowTextWidth =
    width -
    2 *
      (styles.accountItem.marginHorizontal +
        styles.accountItem.paddingHorizontal) -
    AVATAR_SIZE -
    styles.accountInfo.marginLeft -
    CHEVRON_SIZE;

  const [searchQuery, setSearchQuery] = React.useState('');
  const [activeTab, setActiveTab] = React.useState<(typeof tabs)[number]>(
    tabs[0]
  );
  // Discard a selection before rendering a picker that no longer offers it.
  if (activeTab.id === 'groups' && !showGroups) setActiveTab(tabs[0]);

  const listingGroups = showGroups && activeTab.id === 'groups';
  // The active account's visible (not hidden) groups.
  const groupRows = useGroupRows(false);
  const groups = listingGroups ? groupRows : null;
  const loadingGroups = useGroupsStore(
    (state) => listingGroups && state.isLoading
  );
  const session = useMessagingSession();
  const refreshedSession = useRef<number | null>(null);

  React.useEffect(() => {
    if (!friendsInitialized) initializeFriends();
  }, [friendsInitialized, initializeFriends]);

  React.useEffect(() => {
    if (!isVisible) {
      refreshedSession.current = null;
    } else if (
      showGroups &&
      session !== null &&
      refreshedSession.current !== session
    ) {
      refreshedSession.current = session;
      useGroupsStore
        .getState()
        .refresh()
        .catch(() => {});
    }
  }, [isVisible, showGroups, session]);

  // Use percentage-based snap point for better compatibility with BottomSheetModal
  const snapPoints = useMemo(() => ['90%'], []);

  const listContentStyle = useMemo(
    () => [
      styles.listContent,
      { paddingBottom: spacingLg + insets.bottom + 100 },
    ],
    [styles.listContent, spacingLg, insets.bottom]
  );

  // Filter accounts to exclude the active account and apply search
  const filteredAccounts = useMemo(() => {
    // First, exclude the active account
    const otherAccounts = accounts.filter(
      (account) => account.id !== activeAccount?.id
    );

    if (!searchQuery.trim()) return otherAccounts;

    return otherAccounts.filter(
      (account) =>
        account.label?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        account.address.toLowerCase().includes(searchQuery.toLowerCase())
    );
  }, [accounts, activeAccount?.id, searchQuery]);

  // Filter friends by search query
  const filteredFriends = useMemo(() => {
    if (!searchQuery.trim()) return friends;

    const lowerQuery = searchQuery.toLowerCase();
    return friends.filter(
      (friend) =>
        friend.nickname?.toLowerCase().includes(lowerQuery) ||
        friend.envoiName?.toLowerCase().includes(lowerQuery) ||
        friend.address.toLowerCase().includes(lowerQuery) ||
        friend.bio?.toLowerCase().includes(lowerQuery) ||
        friend.notes?.toLowerCase().includes(lowerQuery)
    );
  }, [friends, searchQuery]);

  const filteredGroups = useMemo(() => {
    if (!groups) return [];
    const query = searchQuery.trim().toLowerCase();
    return groups
      .filter(
        (row) =>
          row.membership === 'member' &&
          (groupName(row).toLowerCase().includes(query) ||
            row.group.toLowerCase().includes(query))
      )
      .sort((a, b) =>
        groupName(a).localeCompare(groupName(b), undefined, {
          sensitivity: 'accent',
        })
      );
  }, [groups, searchQuery]);

  // Handle sheet changes
  const handleSheetChanges = useCallback(
    (index: number) => {
      syncSheetVisibility(index);
      if (index === -1) {
        onClose();
        setSearchQuery(''); // Clear search when closing
        setActiveTab(tabs[0]); // Reset to accounts tab when closing
      }
    },
    [onClose, syncSheetVisibility]
  );

  // Render backdrop
  const renderBackdrop = useCallback(
    (props: BottomSheetDefaultBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
        opacity={0.5}
        onPress={onClose}
      />
    ),
    [onClose]
  );

  const selectRecipient = useCallback(
    (address: string, label?: string) => {
      onAccountSelect(address, label);
      onClose();
      setSearchQuery('');
    },
    [onAccountSelect, onClose]
  );

  const renderName = useCallback(
    (name: string) => (
      <Text
        style={styles.accountLabel}
        maxFontSizeMultiplier={
          enlarged
            ? wordFitMultiplier(
                name,
                styles.accountLabel.fontSize,
                rowTextWidth
              )
            : undefined
        }
      >
        {name}
      </Text>
    ),
    [enlarged, rowTextWidth, styles]
  );

  // Render account item
  const renderAccountItem = useCallback(
    ({ item }: { item: AccountMetadata }) => (
      <TouchableOpacity
        style={styles.accountItem}
        onPress={() => selectRecipient(item.address, item.label)}
        activeOpacity={0.7}
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${item.label || `Account ${item.address.slice(0, 6)}`}, ${formatAddress(item.address)}`}
        accessibilityHint="Selects this account as the recipient"
      >
        <AccountAvatar
          address={item.address}
          account={item}
          size={AVATAR_SIZE}
        />
        <View style={styles.accountInfo}>
          {renderName(item.label || `Account ${item.address.slice(0, 6)}...`)}
          <Text style={styles.accountAddress} {...(enlarged && FIT_ONE_LINE)}>
            {formatAddress(item.address)}
          </Text>
        </View>
        <Ionicons
          name="chevron-forward"
          size={CHEVRON_SIZE}
          color={themeColors.textSecondary}
        />
      </TouchableOpacity>
    ),
    [styles, themeColors, selectRecipient, renderName, enlarged]
  );

  // Render friend item
  const renderFriendItem = useCallback(
    ({ item }: { item: Friend }) => {
      const label = friendLabel(item, item.address);
      return (
        <TouchableOpacity
          style={styles.accountItem}
          onPress={() => selectRecipient(item.address, verifiedEnvoiName(item))}
          activeOpacity={0.7}
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${addressAccessibilityLabel(label)}${item.isFavorite ? ', favorite' : ''}`}
          accessibilityHint="Selects this contact as the recipient"
        >
          {item.avatar ? (
            <Image
              source={{ uri: item.avatar }}
              style={styles.friendAvatar}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={item.avatar}
            />
          ) : (
            <View style={styles.friendAvatarFallback}>
              <Text style={styles.friendAvatarText}>
                {labelText(label).charAt(0).toUpperCase()}
              </Text>
            </View>
          )}
          <View style={styles.accountInfo}>
            <View style={styles.friendNameRow}>
              <AddressName
                embedded
                address={item.address}
                label={label}
                variant="row"
                textWidth={
                  rowTextWidth -
                  (item.isFavorite ? STAR_SIZE + styles.friendNameRow.gap : 0)
                }
              />
              {item.isFavorite && (
                <Ionicons
                  name="star"
                  size={STAR_SIZE}
                  color={themeColors.warning}
                />
              )}
            </View>
          </View>
          <Ionicons
            name="chevron-forward"
            size={CHEVRON_SIZE}
            color={themeColors.textSecondary}
          />
        </TouchableOpacity>
      );
    },
    [styles, themeColors, selectRecipient, rowTextWidth]
  );

  const renderListItem = useCallback<ListRenderItem<Recipient>>(
    ({ item }) => {
      if ('isFavorite' in item) return renderFriendItem({ item });
      if (!('group' in item)) return renderAccountItem({ item });

      const name = groupName(item);
      const address = formatAddress(item.group);
      const count = item.members?.length;
      const memberCount =
        count !== undefined && `${count} ${count === 1 ? 'member' : 'members'}`;
      return (
        <TouchableOpacity
          style={styles.accountItem}
          onPress={() => selectRecipient(item.group, name)}
          activeOpacity={0.7}
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${name}, group, ${address}`}
          accessibilityHint="Selects this group as the recipient"
        >
          <GroupAvatar address={item.group} size={AVATAR_SIZE} />
          <View style={styles.accountInfo}>
            {renderName(name)}
            {enlarged ? (
              <>
                {memberCount && (
                  <Text style={styles.groupDetails}>{memberCount}</Text>
                )}
                <Text style={styles.accountAddress} {...FIT_ONE_LINE}>
                  {address}
                </Text>
              </>
            ) : (
              <Text style={styles.groupDetails}>
                {memberCount && `${memberCount} · `}
                <Text style={styles.accountAddress}>{address}</Text>
              </Text>
            )}
          </View>
          <Ionicons
            name="chevron-forward"
            size={CHEVRON_SIZE}
            color={themeColors.textSecondary}
          />
        </TouchableOpacity>
      );
    },
    [
      enlarged,
      renderAccountItem,
      renderFriendItem,
      renderName,
      selectRecipient,
      styles,
      themeColors,
    ]
  );

  const hasSearch = listingGroups ? !!searchQuery.trim() : !!searchQuery;
  const listData = {
    accounts: filteredAccounts,
    friends: filteredFriends,
    groups: filteredGroups,
  }[activeTab.id];

  return (
    <SheetModal
      containerStyle={bottomSheetColumnStyle}
      ref={bottomSheetRef}
      snapPoints={snapPoints}
      onChange={handleSheetChanges}
      onDismiss={handleSheetDismiss}
      backdropComponent={renderBackdrop}
      enablePanDownToClose={false}
      enableHandlePanningGesture={false}
      enableContentPanningGesture={false}
      backgroundStyle={styles.bottomSheetBackground}
      handleIndicatorStyle={styles.bottomSheetIndicator}
      keyboardBehavior="interactive"
      keyboardBlurBehavior="restore"
      android_keyboardInputMode="adjustResize"
    >
      <BottomSheetFlatList<Recipient>
        data={listData}
        renderItem={renderListItem}
        keyExtractor={(item: Recipient) =>
          'group' in item ? item.group : item.id
        }
        contentContainerStyle={listContentStyle}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListHeaderComponent={
          <View style={styles.listHeader}>
            <View style={styles.header}>
              <Text style={styles.title}>Select Recipient</Text>
              <TouchableOpacity
                onPress={onClose}
                style={styles.closeButton}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityRole="button"
                accessibilityLabel="Close recipient picker"
              >
                <Ionicons
                  name="close"
                  size={24}
                  color={themeColors.textSecondary}
                />
              </TouchableOpacity>
            </View>

            <View style={styles.tabContainer}>
              {tabs.map((tab) => {
                if (tab.id === 'groups' && !showGroups) return null;
                const selected = activeTab.id === tab.id;
                return (
                  <TouchableOpacity
                    key={tab.id}
                    style={[
                      styles.tab,
                      showGroups && styles.stackedTab,
                      selected && styles.tabActive,
                    ]}
                    onPress={() => setActiveTab(tab)}
                    activeOpacity={0.7}
                    accessibilityRole="tab"
                    accessibilityLabel={tab.accessibilityLabel}
                    accessibilityState={{ selected }}
                  >
                    <Ionicons
                      name={tab.icon}
                      size={TAB_ICON_SIZE}
                      color={
                        selected
                          ? themeColors.primaryDark
                          : themeColors.textSecondary
                      }
                      style={showGroups ? undefined : styles.tabIcon}
                    />
                    <Text
                      style={[
                        styles.tabText,
                        showGroups && styles.stackedTabText,
                        selected && styles.tabTextActive,
                      ]}
                      maxFontSizeMultiplier={
                        enlarged
                          ? wordFitMultiplier(
                              tab.label,
                              styles.tabText.fontSize,
                              tabLabelWidth
                            )
                          : undefined
                      }
                    >
                      {tab.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.searchContainer}>
              <View style={styles.searchInputContainer}>
                <Ionicons
                  name="search"
                  size={20}
                  color={themeColors.textSecondary}
                  style={styles.searchIcon}
                />
                <TextInput
                  style={styles.searchInput}
                  placeholder="Search..."
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholderTextColor={themeColors.placeholder}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {searchQuery.length > 0 && (
                  <TouchableOpacity
                    onPress={() => setSearchQuery('')}
                    style={styles.clearButton}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    accessibilityRole="button"
                    accessibilityLabel="Clear search"
                  >
                    <Ionicons
                      name="close-circle"
                      size={20}
                      color={themeColors.textSecondary}
                    />
                  </TouchableOpacity>
                )}
              </View>
            </View>
          </View>
        }
        ListEmptyComponent={
          activeTab.id === 'friends' && friendsLoadError ? (
            <ErrorStateView
              error={friendsLoadError}
              fallbackMessage={
                isFriendsListDamaged
                  ? "Your saved friends can't be read."
                  : "Couldn't load your friends."
              }
              onRetry={initializeFriends}
              style={styles.loadError}
            />
          ) : (
            <GlassSurface level={2} style={styles.emptyState}>
              <Ionicons
                name={activeTab.icon}
                size={48}
                color={themeColors.textMuted}
                style={styles.emptyIcon}
              />
              <Text style={styles.emptyTitle}>
                {loadingGroups
                  ? 'Loading groups…'
                  : hasSearch
                    ? `No ${activeTab.id} found`
                    : activeTab.emptyTitle}
              </Text>
              {!loadingGroups && (
                <Text style={styles.emptyMessage}>
                  {hasSearch
                    ? 'Try adjusting your search query.'
                    : activeTab.id === 'friends'
                      ? addFriendHint(nameServiceOf(networkId))
                      : activeTab.emptyMessage}
                </Text>
              )}
            </GlassSurface>
          )
        }
        stickyHeaderIndices={[0]}
        style={styles.list}
      />
    </SheetModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    // Opaque: a bottom sheet mounts no blur view, so a translucent fill
    // would let the screen behind show through.
    bottomSheetBackground: {
      backgroundColor: theme.colors.modalBackground,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
    },
    bottomSheetIndicator: { backgroundColor: theme.colors.textMuted },
    list: {
      flex: 1,
    },
    listContent: {
      flexGrow: 1,
      paddingBottom: theme.spacing.lg,
    },
    listHeader: {
      backgroundColor: theme.glassLevels[3].fill,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      marginBottom: theme.spacing.sm,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingBottom: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      flexShrink: 1,
    },
    closeButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.colors.surfacePressed,
      borderRadius: theme.borderRadius.pill,
    },
    searchContainer: {
      paddingHorizontal: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
    },
    searchInputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.inputBackground,
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.border,
      paddingHorizontal: theme.spacing.md,
    },
    searchIcon: {
      marginRight: theme.spacing.sm,
    },
    searchInput: {
      minHeight: 44,
      flex: 1,
      fontSize: 16,
      color: theme.colors.text,
      paddingVertical: 0,
    },
    clearButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
      marginLeft: theme.spacing.sm,
    },
    accountItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      backgroundColor: theme.glassLevels[2].fill,
      marginHorizontal: theme.spacing.lg,
    },
    accountInfo: {
      flex: 1,
      marginLeft: theme.spacing.md,
    },
    accountLabel: {
      ...theme.typography.body,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    groupDetails: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    accountAddress: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
    },
    loadError: { margin: theme.spacing.md },
    emptyState: {
      margin: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: theme.spacing.xl,
      paddingHorizontal: theme.spacing.lg,
    },
    emptyIcon: {
      padding: theme.spacing.sm,
      backgroundColor: theme.colors.primaryLight,
      borderRadius: theme.borderRadius.lg,
      overflow: 'hidden',
      marginBottom: theme.spacing.md,
    },
    emptyTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      textAlign: 'center',
    },
    emptyMessage: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: 20,
      maxWidth: 280,
    },
    tabContainer: {
      flexDirection: 'row',
      marginHorizontal: theme.spacing.lg,
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.surfacePressed,
    },
    tab: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      minHeight: 44,
    },
    stackedTab: {
      flexDirection: 'column',
      gap: theme.spacing.xs,
      paddingVertical: theme.spacing.sm,
    },
    stackedTabText: {
      maxWidth: '100%',
      textAlign: 'center',
    },
    tabActive: { backgroundColor: theme.colors.primaryLight },
    tabIcon: {
      marginRight: theme.spacing.xs,
    },
    tabText: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.textSecondary,
    },
    tabTextActive: {
      color: theme.colors.primaryDark,
      fontWeight: '600',
    },
    friendAvatar: {
      width: AVATAR_SIZE,
      height: AVATAR_SIZE,
      borderRadius: 20,
      overflow: 'hidden',
    },
    friendAvatarFallback: {
      width: AVATAR_SIZE,
      height: AVATAR_SIZE,
      borderRadius: 20,
      backgroundColor: theme.colors.primary,
      justifyContent: 'center',
      alignItems: 'center',
    },
    friendAvatarText: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    friendNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
  });
