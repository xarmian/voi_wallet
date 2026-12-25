import {
  friendLabel,
  alertNames,
  labelText,
  verifiedEnvoiName,
  safeNetworkName,
  addressAccessibilityLabel,
  parseNickname,
} from '@/utils/friendLabel';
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
import { friendOnNetwork } from '@/utils/friendOnNetwork';
import { useFriendsStore } from '@/store/friendsStore';
import { FriendNotFoundError } from '@/types/social';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { showOutcomeToast } from '@/utils/outcomeToast';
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

/**
 * Says that text typed before leaving the screen couldn't be saved. A friend
 * who was removed, or everything on this phone, took the text along.
 */
function tellNotSaved(error: unknown, epoch: number, text1: string) {
  if (error instanceof FriendNotFoundError || wipedSince(epoch)) return;
  showOutcomeToast({
    type: 'error',
    text1,
    visibilityTime: 4500,
    position: 'top',
  });
}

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

  const { friendId } = route.params;
  const savedFriend = useFriendsStore((s) =>
    s.friends.find((f) => f.id === friendId)
  );
  const friend = savedFriend && friendOnNetwork(savedFriend, networkConfig.id);
  const label = friend && friendLabel(friend, friend.address);
  const setFriendNickname = useFriendsStore((s) => s.setFriendNickname);
  const [nicknameDraft, setNicknameDraft] = useState<string>();
  const [nicknameError, setNicknameError] = useState('');
  const [editing, setEditing] = useState(false);
  const saveNickname = async () => {
    if (nicknameDraft === undefined) return;
    try {
      const value = parseNickname(nicknameDraft);
      if (value !== friend?.nickname) await setFriendNickname(friendId, value);
      setNicknameDraft((current) =>
        current === nicknameDraft ? undefined : current
      );
      setNicknameError('');
    } catch (e) {
      setNicknameError(
        e instanceof Error ? e.message : 'Unable to save nickname.'
      );
    }
  };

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
  const notesRef = useRef({ friendId: '', notes: '', draft: '' });

  useEffect(() => {
    if (friend) {
      notesRef.current = {
        friendId: friend.id,
        notes: friend.notes?.trim() ?? '',
        draft: notesDraft.trim(),
      };
    }
  }, [friend, notesDraft]);

  useEffect(() => {
    const epoch = wipeEpoch();
    return () => {
      const { friendId, notes, draft } = notesRef.current;
      if (friendId && draft !== notes) {
        updateFriendNotes(friendId, draft).catch((error) => {
          console.error('Failed to save notes on unmount:', error);
          tellNotSaved(error, epoch, "Couldn't save your notes");
        });
      }
    };
  }, [updateFriendNotes]);

  // Leaving the screen with the field focused unmounts it without a blur, so
  // a typed nickname is saved here too. An invalid draft has nowhere to show
  // its error once the screen is gone, so it is not saved.
  const nicknameRef = useRef<{ draft?: string; saved?: string }>({});
  useEffect(() => {
    nicknameRef.current = { draft: nicknameDraft, saved: friend?.nickname };
  }, [nicknameDraft, friend?.nickname]);
  useEffect(() => {
    const epoch = wipeEpoch();
    return () => {
      const { draft, saved } = nicknameRef.current;
      if (draft === undefined) return;
      let value: string | undefined;
      try {
        value = parseNickname(draft);
      } catch {
        return;
      }
      if (value !== saved) {
        setFriendNickname(friendId, value).catch((error) => {
          console.error('Failed to save nickname on unmount');
          tellNotSaved(error, epoch, "Couldn't save the nickname");
        });
      }
    };
  }, [friendId, setFriendNickname]);

  const envoiProfile: EnvoiNameInfo | null = useMemo(() => {
    const name = friend && verifiedEnvoiName(friend);
    if (!friend || !name) {
      return null;
    }

    return {
      name,
      address: friend.address,
      avatar: friend.avatar,
      bio: friend.bio,
      socialLinks: friend.socialLinks,
    };
  }, [friend]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await refreshFriendProfile(friendId, networkConfig.id);
    } catch (error) {
      console.error('Failed to refresh friend profile:', error);
    } finally {
      setIsRefreshing(false);
    }
  }, [friendId, networkConfig.id, refreshFriendProfile]);

  const handleToggleFavorite = useCallback(async () => {
    try {
      await toggleFavorite(friendId);
    } catch (error) {
      console.error('Failed to toggle favorite:', error);
      Alert.alert('Error', 'Unable to update favorite status right now.');
    }
  }, [friendId, toggleFavorite]);

  const handleAddressChoice = useCallback(
    async (
      action: (id: string, nameAddress: string) => Promise<void>,
      nameAddress: string
    ) => {
      if (!friend) return;
      try {
        await action(friend.id, nameAddress);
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
      `Chats, payments and groups will use ${shownAddress} for ${friend.nickname ? alertNames(labelText(friendLabel(friend, friend.address))) : (safeNetworkName(friend.envoiName) ?? formatAddress(friend.address))} from now on.`,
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
      `Remove ${alertNames(labelText(friendLabel(friend, friend.address)))} from your friends list?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              await removeFriend(friend.id);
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
      friendEnvoiName: verifiedEnvoiName(friend),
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
        networkId: networkConfig.id,
        label: verifiedEnvoiName(friend),
      },
    });
  }, [friend, navigation, networkConfig.id]);

  if (!friend || !label) {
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
          title={labelText(label)}
          titleAccessibilityLabel={
            label.kind === 'nickname'
              ? addressAccessibilityLabel(label)
              : undefined
          }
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
            envoiProfile={envoiProfile}
            lookupAvatar={friend.nameService === 'Envoi'}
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
                  {`${safeNetworkName(friend.envoiName) ?? 'This name'} now points to ${formatAddress(pendingNameAddress)}. Chats, payments and groups still use the saved address, ${formatAddress(friend.address)}. Switch only if you know the new address is your friend's.`}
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
              {isMessagingEnabled && networkConfig.capabilities.messaging && (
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
              <Text style={styles.detailLabel}>Nickname</Text>
              <TextInput
                accessibilityLabel="Your nickname"
                placeholder="Add nickname"
                placeholderTextColor={theme.colors.textMuted}
                style={[styles.notesInput, styles.nicknameInput]}
                autoCorrect={false}
                value={
                  nicknameDraft ??
                  (editing
                    ? (friend.nickname ?? '')
                    : friend.nickname
                      ? labelText(label)
                      : '')
                }
                onFocus={() => setEditing(true)}
                onChangeText={(text) => {
                  setNicknameDraft(text);
                  setNicknameError('');
                }}
                submitBehavior="submit"
                onSubmitEditing={saveNickname}
                onBlur={() => {
                  setEditing(false);
                  void saveNickname();
                }}
              />
            </View>
            {!!nicknameError && (
              <Text
                accessibilityRole="alert"
                style={{ color: theme.colors.error }}
              >
                {nicknameError}
              </Text>
            )}
            {friend.nameService && (
              <View style={detailRow}>
                <Text style={styles.detailLabel}>
                  {friend.nameService} name
                </Text>
                <Text style={detailValue}>
                  {verifiedEnvoiName(friend) ?? 'None'}
                </Text>
              </View>
            )}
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
    nicknameInput: {
      minHeight: 44,
      flexGrow: 1,
      flexShrink: 1,
      marginLeft: theme.spacing.sm,
      textAlignVertical: 'center',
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
