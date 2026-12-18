import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassBanner } from '@/components/common/GlassBanner';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { formatAddress } from '@/utils/address';
import { getBlockExplorerUrl } from '@/utils/blockExplorer';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  Linking,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';

import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import { WRAPPED_ROW_ITEM, useEnlargedText } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import EnvoiProfileCard from '@/components/envoi/EnvoiProfileCard';
import { useFriendsStore } from '@/store/friendsStore';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import type { EnvoiNameInfo } from '@/services/envoi/types';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassButton } from '@/components/common/GlassButton';
import { useIsMessagingEnabled } from '@/store/experimentalStore';

const formatDate = (timestamp?: number): string => {
  if (!timestamp) return 'Unknown';
  return new Date(timestamp).toLocaleString();
};

export type FriendProfileRouteProp = RouteProp<
  FriendsStackParamList,
  'FriendProfile'
>;

export default function FriendProfileScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const detailRow = [styles.detailRow, enlarged && styles.detailRowWrapped];
  const detailValue = [
    styles.detailValue,
    enlarged && styles.detailValueWrapped,
  ];
  const { theme } = useTheme();
  const { scrollY } = useHeaderFrost();
  const navigation = useNavigation();
  const route = useRoute<FriendProfileRouteProp>();
  const networkConfig = useCurrentNetworkConfig();
  const isMessagingEnabled = useIsMessagingEnabled();

  const { envoiName } = route.params;

  const friend = useFriendsStore(
    (state) =>
      state.friends.find(
        (f) => f.envoiName.toLowerCase() === envoiName.toLowerCase()
      ) || null
  );

  const refreshFriendProfile = useFriendsStore(
    (state) => state.refreshFriendProfile
  );
  const toggleFavorite = useFriendsStore((state) => state.toggleFavorite);
  const keepSavedAddress = useFriendsStore((state) => state.keepSavedAddress);
  const switchToNameAddress = useFriendsStore(
    (state) => state.switchToNameAddress
  );
  const removeFriend = useFriendsStore((state) => state.removeFriend);
  const updateFriendNotes = useFriendsStore((state) => state.updateFriendNotes);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [notesDraft, setNotesDraft] = useState(friend?.notes ?? '');

  // Mirror the stored notes into the editable draft whenever they change, by
  // adjusting state during render off the tracked previous value — the
  // React-canonical replacement for the old mirror-in-effect. Syncs at the same
  // logical moment (friend.notes change) without the extra post-paint render
  // pass; the draft stays user-editable between changes.
  const friendNotes = friend?.notes ?? '';
  const [prevFriendNotes, setPrevFriendNotes] = useState(friendNotes);
  if (friendNotes !== prevFriendNotes) {
    setPrevFriendNotes(friendNotes);
    setNotesDraft(friendNotes);
  }

  // Save notes on unmount using ref to avoid dependency issues
  const notesRef = useRef({ envoiName: '', notes: '', draft: '' });

  useEffect(() => {
    if (friend) {
      notesRef.current = {
        envoiName: friend.envoiName,
        notes: friend.notes?.trim() ?? '',
        draft: notesDraft.trim(),
      };
    }
  }, [friend, notesDraft]);

  useEffect(() => {
    return () => {
      const { envoiName, notes, draft } = notesRef.current;
      if (envoiName && draft !== notes) {
        updateFriendNotes(envoiName, draft).catch((error) => {
          console.error('Failed to save notes on unmount:', error);
        });
      }
    };
  }, [updateFriendNotes]);

  const envoiProfile: EnvoiNameInfo | null = useMemo(() => {
    if (!friend) {
      return null;
    }

    return {
      name: friend.envoiName,
      address: friend.address,
      avatar: friend.avatar,
      bio: friend.bio,
      socialLinks: friend.socialLinks,
    };
  }, [friend]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await refreshFriendProfile(envoiName);
    } catch (error) {
      console.error('Failed to refresh friend profile:', error);
    } finally {
      setIsRefreshing(false);
    }
  }, [envoiName, refreshFriendProfile]);

  const handleToggleFavorite = useCallback(async () => {
    try {
      await toggleFavorite(envoiName);
    } catch (error) {
      console.error('Failed to toggle favorite:', error);
      Alert.alert('Error', 'Unable to update favorite status right now.');
    }
  }, [envoiName, toggleFavorite]);

  const handleAddressChoice = useCallback(
    async (
      action: (name: string, nameAddress: string) => Promise<void>,
      nameAddress: string
    ) => {
      if (!friend) return;
      try {
        await action(friend.envoiName, nameAddress);
      } catch (error) {
        console.error('Failed to update friend address:', error);
        Alert.alert('Error', 'Unable to update this friend right now.');
      }
    },
    [friend]
  );

  const handleSwitchAddress = useCallback(() => {
    const shownAddress = friend?.nameAddress;
    if (!friend || !shownAddress) return;
    Alert.alert(
      'Switch address?',
      `Chats, payments and groups will use ${shownAddress} for ${friend.envoiName} from now on.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Switch',
          onPress: () => handleAddressChoice(switchToNameAddress, shownAddress),
        },
      ]
    );
  }, [friend, handleAddressChoice, switchToNameAddress]);

  const handleRemoveFriend = useCallback(() => {
    if (!friend) {
      navigation.goBack();
      return;
    }

    Alert.alert(
      'Remove Friend',
      `Remove ${friend.envoiName} from your friends list?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              await removeFriend(friend.envoiName);
              navigation.goBack();
            } catch (error) {
              console.error('Failed to remove friend:', error);
              Alert.alert('Error', 'Unable to remove friend.');
            }
          },
        },
      ]
    );
  }, [friend, navigation, removeFriend]);

  const handleCopyAddress = useCallback(async () => {
    if (!friend?.address) {
      return;
    }

    try {
      await Clipboard.setStringAsync(friend.address);
      Alert.alert('Copied', 'Address copied to clipboard');
    } catch (error) {
      console.error('Failed to copy address:', error);
      Alert.alert('Error', 'Failed to copy address');
    }
  }, [friend?.address]);

  const explorerUrl = networkConfig
    ? getBlockExplorerUrl(networkConfig.id)
    : undefined;
  const handleOpenExplorer = useCallback(() => {
    if (!friend?.address) {
      return;
    }

    if (!explorerUrl) {
      Alert.alert('Unavailable', 'No explorer configured for this network.');
      return;
    }

    const url = `${explorerUrl.replace(/\/$/, '')}/account/${friend.address}`;
    Linking.openURL(url).catch((error) => {
      console.error('Failed to open explorer:', error);
      Alert.alert('Error', 'Unable to open explorer link.');
    });
  }, [friend?.address, explorerUrl]);

  const handleMessage = useCallback(() => {
    if (!friend?.address) {
      return;
    }

    (navigation as any).navigate('Chat', {
      friendAddress: friend.address,
      friendEnvoiName: friend.envoiName,
    });
  }, [navigation, friend]);

  const handleSend = useCallback(() => {
    const parentNavigator = navigation.getParent() as any;
    if (!friend?.address || !parentNavigator) {
      return;
    }

    parentNavigator.navigate('Home', {
      screen: 'Send',
      params: {
        recipient: friend.address,
        label: friend.envoiName,
      },
    });
  }, [friend, navigation]);

  if (!friend) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={['top']}
        >
          <UniversalHeader
            title="Friend Profile"
            showBackButton
            onBackPress={() => navigation.goBack()}
            showAccountSelector={false}
            onAccountSelectorPress={() => {}}
          />

          <GlassSurface level={2} style={styles.emptyState}>
            <View style={styles.iconTile}>
              <Ionicons
                name="alert-circle"
                size={48}
                color={theme.colors.textMuted}
              />
            </View>
            <Text style={styles.emptyTitle}>Friend not found</Text>
            <Text style={styles.emptySubtitle}>
              This friend may have been removed or is unavailable.
            </Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  const pendingNameAddress = friend.nameAddress;

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={friend.envoiName}
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
          rightAction={
            <TouchableOpacity
              style={styles.favoriteButton}
              onPress={handleToggleFavorite}
              accessibilityRole="button"
              accessibilityLabel={
                friend.isFavorite ? 'Remove from favorites' : 'Add to favorites'
              }
            >
              <Ionicons
                name={friend.isFavorite ? 'star' : 'star-outline'}
                size={24}
                color={
                  friend.isFavorite ? theme.colors.favorite : theme.colors.text
                }
              />
            </TouchableOpacity>
          }
        />

        <KeyboardAwareScrollView
          inTabScreen={tabBar.inTabs}
          scrollEventThrottle={16}
          onScroll={(event) => scrollY.set(event.nativeEvent.contentOffset.y)}
          style={styles.scrollView}
          contentContainerStyle={tabBar.content(styles.content)}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
            />
          }
        >
          <EnvoiProfileCard
            address={friend.address}
            envoiProfile={envoiProfile as any}
            isLoading={false}
            title="Friend Profile"
            showVerifiedBadge={false}
          />

          {pendingNameAddress ? (
            <GlassBanner style={[styles.card, styles.noticeCard]}>
              <View accessible accessibilityRole="alert">
                <View style={styles.noticeHeading}>
                  <Ionicons
                    name="warning-outline"
                    size={20}
                    color={theme.colors.warning}
                  />
                  <Text style={[styles.cardTitle, styles.noticeTitle]}>
                    This name now points to another address
                  </Text>
                </View>
                <Text style={styles.noticeBody}>
                  {`${friend.envoiName} now points to ${formatAddress(pendingNameAddress)}. Chats, payments and groups still use the saved address, ${formatAddress(friend.address)}. Switch only if you know the new address is your friend's.`}
                </Text>
              </View>
              <View style={[styles.actionRow, buttonRow.row]}>
                <GlassButton
                  variant="primary"
                  size="sm"
                  label="Keep saved address"
                  onPress={() =>
                    handleAddressChoice(keepSavedAddress, pendingNameAddress)
                  }
                  style={[buttonRow.button, styles.choiceButton]}
                />
                <GlassButton
                  variant="secondary"
                  size="sm"
                  label="Switch to new address"
                  onPress={handleSwitchAddress}
                  style={[buttonRow.button, styles.choiceButton]}
                />
              </View>
            </GlassBanner>
          ) : null}

          {/* Quick Actions */}
          <GlassSurface style={styles.card} level={2}>
            <Text style={styles.cardTitle}>Quick Actions</Text>
            <View style={[styles.actionRow, buttonRow.row]}>
              {isMessagingEnabled && (
                <GlassButton
                  variant="secondary"
                  size="action"
                  label="Message"
                  icon="chatbubble"
                  onPress={handleMessage}
                  style={buttonRow.button}
                />
              )}
              <GlassButton
                variant="secondary"
                size="action"
                label="Send"
                icon="paper-plane"
                onPress={handleSend}
                style={buttonRow.button}
              />
              <GlassButton
                variant="secondary"
                size="action"
                label="Explorer"
                icon="open-outline"
                onPress={handleOpenExplorer}
                style={buttonRow.button}
              />
            </View>
            <View style={[styles.actionRow, { marginTop: theme.spacing.sm }]}>
              <GlassButton
                variant="secondary"
                size="md"
                label="Remove"
                icon="trash"
                onPress={handleRemoveFriend}
                style={[styles.actionButton, styles.dangerButton]}
              />
            </View>
          </GlassSurface>

          {/* Account Details */}
          <GlassSurface style={styles.card} level={2}>
            <Text style={styles.cardTitle}>Account Details</Text>
            <View style={detailRow}>
              <Text style={styles.detailLabel}>Envoi Name</Text>
              <Text style={detailValue}>{friend.envoiName}</Text>
            </View>
            <TouchableOpacity
              style={styles.addressContainer}
              onPress={handleCopyAddress}
            >
              <View style={styles.addressTextWrapper}>
                <Text style={styles.addressLabel}>Primary Address</Text>
                <Text style={styles.addressValue}>{friend.address}</Text>
              </View>
              <Ionicons name="copy" size={20} color={theme.colors.primary} />
            </TouchableOpacity>
          </GlassSurface>

          {/* Activity */}
          <GlassSurface style={styles.card} level={2}>
            <Text style={styles.cardTitle}>Activity</Text>
            <View style={detailRow}>
              <Text style={styles.detailLabel}>Added</Text>
              <Text style={detailValue}>{formatDate(friend.addedAt)}</Text>
            </View>
          </GlassSurface>

          {/* Private Notes */}
          <GlassSurface style={styles.card} level={2}>
            <Text style={styles.cardTitle}>Private Notes</Text>
            <Text style={styles.helperText}>
              Only you can see these notes. They stay on your device.
            </Text>
            <TextInput
              style={styles.notesInput}
              value={notesDraft}
              onChangeText={setNotesDraft}
              multiline
              placeholder="Add details about this friend"
              placeholderTextColor={theme.colors.textMuted}
            />
          </GlassSurface>
        </KeyboardAwareScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollView: {
      flex: 1,
    },
    content: {
      padding: theme.spacing.md,
      paddingBottom: theme.spacing.xxl,
    },
    favoriteButton: {
      width: 44,
      height: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    card: {
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
    },
    cardTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
    },
    noticeCard: { borderWidth: 1, borderColor: theme.colors.warning },
    noticeHeading: {
      flexDirection: 'row',
      gap: theme.spacing.sm,
    },
    noticeTitle: {
      color: theme.colors.warning,
      flex: 1,
    },
    noticeBody: {
      fontSize: 14,
      color: theme.colors.text,
      marginBottom: theme.spacing.md,
    },
    actionRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: theme.spacing.sm,
    },
    choiceButton: { minHeight: 44 },
    actionButton: {
      flex: 1,
    },
    dangerButton: {
      // Could add danger styling here if needed
    },
    detailRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.sm,
    },
    // Above the default text size a value that doesn't fit beside its label
    // drops under it, right-aligned.
    detailRowWrapped: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.md,
      rowGap: theme.spacing.xs,
    },
    detailValueWrapped: {
      ...WRAPPED_ROW_ITEM,
      textAlign: 'right',
    },
    detailLabel: {
      fontSize: 14,
      color: theme.colors.textSecondary,
    },
    detailValue: {
      fontSize: 14,
      color: theme.colors.text,
      fontWeight: '500',
    },
    addressContainer: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.sm,
      backgroundColor: theme.colors.surfacePressed,
      borderRadius: theme.borderRadius.md,
    },
    addressTextWrapper: {
      flex: 1,
      marginRight: theme.spacing.sm,
    },
    addressLabel: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      marginBottom: 2,
    },
    addressValue: {
      fontSize: 13,
      color: theme.colors.text,
      fontFamily: 'monospace',
    },
    helperText: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.sm,
    },
    notesInput: {
      borderWidth: 1,
      borderColor: theme.colors.inputBorder,
      minHeight: 100,
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.colors.surfacePressed,
      color: theme.colors.text,
      textAlignVertical: 'top',
    },
    iconTile: {
      backgroundColor: theme.colors.primaryLight,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
    },
    emptyState: {
      margin: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.spacing.lg,
    },
    emptyTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.sm,
    },
    emptySubtitle: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
    },
  });
