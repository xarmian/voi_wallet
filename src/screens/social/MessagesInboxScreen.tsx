import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  TouchableOpacity,
  RefreshControl,
  BackHandler,
  ActivityIndicator,
  ActionSheetIOS,
  Platform,
  Alert,
} from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
// RNGH 3 removed the legacy `Swipeable`; ReanimatedSwipeable is its drop-in
// replacement (same friction/threshold/overshoot defaults).
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import {
  useMessagesStore,
  useSortedThreads,
  useHiddenThreadsCount,
  useIsCatchingUp,
  useShowHiddenThreads,
} from '@/store/messagesStore';
import { useFriendsStore } from '@/store/friendsStore';
import { useActiveAccount } from '@/store/walletStore';
import { ChatKeyCard, chatKeyNotice } from './ChatKeyCard';
import { useChatKeyRegistration } from './useChatKeyRegistration';
import { useMessagingSigner } from './useMessagingSigner';
import { MessagingSignerNotice } from './MessagingSignerNotice';
import MessagingService, {
  checkPendingRegistration,
} from '@/services/messaging';
import type {
  MessageThread,
  OwnChatKeyStatus,
} from '@/services/messaging/types';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import { NFTBackground } from '@/components/common/NFTBackground';
import { BlurredContainer } from '@/components/common/BlurredContainer';
import { ListEmptyState } from '@/components/common/ListEmptyState';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassButton } from '@/components/common/GlassButton';
import AccountAvatar from '@/components/account/AccountAvatar';
import AccountListModal from '@/components/account/AccountListModal';
import { formatAddress } from '@/utils/address';
import { useIsMessagingEnabled } from '@/store/experimentalStore';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { SwipeReveal } from '@/components/social/SwipeReveal';
import type { InboxData } from './GroupInbox';
import { useMessagingSession } from './useMessagingSession';
import { redactError } from '@/utils/logRedaction';

const GroupInbox = React.lazy(() => import('./GroupInbox'));

/**
 * The inbox registers the messaging key ("Enable Messaging") on the messaging
 * network, so opened on another network it offers the switch first.
 */
export default function MessagesInboxScreen() {
  return (
    <RouteNetworkGate
      networkId={messagingNetworkId()}
      title="Messages"
      cancelLabel="Cancel"
    >
      <MessagesInbox />
    </RouteNetworkGate>
  );
}

function MessagesInbox() {
  // Groups load at the first unlock, and stay: a lock must not reset the list.
  const isUnlocked = useMessagingSession() !== null;
  const [showGroups, setShowGroups] = useState(isUnlocked);
  if (isUnlocked && !showGroups) setShowGroups(true);
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const navigation =
    useNavigation<
      NativeStackNavigationProp<FriendsStackParamList, 'MessagesInbox'>
    >();
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isAccountModalVisible, setIsAccountModalVisible] = useState(false);

  // Experimental feature guard - redirect if messaging is not enabled
  const isMessagingEnabled = useIsMessagingEnabled();
  useEffect(() => {
    if (!isMessagingEnabled) {
      navigation.goBack();
    }
  }, [isMessagingEnabled, navigation]);

  const activeAccount = useActiveAccount();
  const address = activeAccount?.address;
  const signer = useMessagingSigner(activeAccount);
  const { ready: signerReady, isLedgerBacked, canUseMessaging } = signer;
  const sortedThreads = useSortedThreads();
  const hiddenChats = useHiddenThreadsCount();
  const showHiddenThreads = useShowHiddenThreads();
  const isCatchingUp = useIsCatchingUp();
  const [isCheckingRegistration, setIsCheckingRegistration] = useState(true);
  // A registration that was sent for this account may still land.
  const [isWaiting, setIsWaiting] = useState(false);
  const [ownKey, setOwnKey] = useState<{
    address: string;
    status: OwnChatKeyStatus;
  }>();
  const {
    initialize,
    isInitialized,
    isKeyRegistered,
    checkKeyRegistration,
    fetchAllThreads,
    startPolling,
    stopPolling,
    hideThread,
    unhideThread,
    toggleShowHiddenThreads,
    hiddenThreads,
  } = useMessagesStore();
  const friends = useFriendsStore((state) => state.friends);
  const friendsInitialize = useFriendsStore((state) => state.initialize);
  const friendsIsInitialized = useFriendsStore((state) => state.isInitialized);

  // Initialize messages store on mount
  useEffect(() => {
    if (!isInitialized) {
      initialize();
    }
  }, [isInitialized, initialize]);

  // Initialize friends store if needed
  useEffect(() => {
    if (!friendsIsInitialized) {
      friendsInitialize();
    }
  }, [friendsIsInitialized, friendsInitialize]);

  // Check registration and fetch messages when account is available. Runs on
  // focus and from Retry; each run ends the one before it.
  const endRunRef = useRef<() => void>(() => {});
  const startRun = useCallback(() => {
    endRunRef.current();
    let cancelled = false;
    endRunRef.current = () => {
      cancelled = true;
      // Stop polling when screen loses focus
      stopPolling();
    };
    // What the card says about the account's own key. Nothing waits for it.
    const loadOwnKey = async (address: string) => {
      setOwnKey(undefined);
      try {
        const status = await MessagingService.getOwnChatKeyStatus(address);
        if (!cancelled) setOwnKey({ address, status });
      } catch (error) {
        console.error('Failed to check the own chat key:', redactError(error));
      }
    };
    const initializeMessaging = async () => {
      if (address && isInitialized) {
        // Skip everything for Ledger-backed accounts - messaging not supported
        if (!canUseMessaging) {
          setIsCheckingRegistration(false);
          return;
        }

        setIsCheckingRegistration(true);

        // One that was sent and has landed is found by the check after it.
        const pending = await checkPendingRegistration(address);
        if (cancelled) return;
        void loadOwnKey(address);

        // First check registration status (this is the slow part)
        let registered: boolean;
        try {
          registered = await checkKeyRegistration(address);
        } catch {
          // No answer. An account already known to be registered carries on,
          // so its list recovers through polling.
          const known = useMessagesStore.getState();
          registered =
            known.isKeyRegistered === true &&
            known.keyCheckedAddress === address;
        }
        // A blurred or superseded focus must not start account work (TASK-462).
        if (cancelled) return;
        setIsWaiting(pending === 'waiting');
        setIsCheckingRegistration(false);

        // Only fetch threads and start polling if registered
        if (registered) {
          fetchAllThreads(address);
          // Use polling for updates (push notifications trigger refresh when app is open)
          startPolling(address);
        }
      }
    };

    initializeMessaging();
  }, [
    address,
    isInitialized,
    canUseMessaging,
    checkKeyRegistration,
    fetchAllThreads,
    startPolling,
    stopPolling,
  ]);
  useFocusEffect(
    useCallback(() => {
      startRun();
      return () => endRunRef.current();
    }, [startRun])
  );

  const { start: registerKey, isBusy: isRegistering } = useChatKeyRegistration(
    activeAccount,
    startRun
  );

  // Handle back button for modals
  useEffect(() => {
    const backHandler = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (isAccountModalVisible) {
          setIsAccountModalVisible(false);
          return true;
        }
        return false;
      }
    );

    return () => backHandler.remove();
  }, [isAccountModalVisible]);

  // Account modal handlers
  const handleAccountSelectorPress = useCallback(() => {
    setIsAccountModalVisible(true);
  }, []);

  const handleAccountModalClose = useCallback(() => {
    setIsAccountModalVisible(false);
  }, []);

  // Filter threads based on search
  const filteredThreads = searchQuery.trim()
    ? sortedThreads.filter((thread) => {
        const friend = friends.find((f) => f.address === thread.friendAddress);
        const query = searchQuery.toLowerCase();
        return (
          thread.friendAddress.toLowerCase().includes(query) ||
          thread.friendEnvoiName?.toLowerCase().includes(query) ||
          friend?.envoiName.toLowerCase().includes(query)
        );
      })
    : sortedThreads;

  const canShowThreads =
    canUseMessaging && !isCheckingRegistration && isKeyRegistered;

  // Handle thread press
  const handleThreadPress = useCallback(
    (thread: MessageThread) => {
      if (!canUseMessaging) return;
      navigation.navigate('Chat', {
        friendAddress: thread.friendAddress,
        friendEnvoiName: thread.friendEnvoiName,
      });
    },
    [navigation, canUseMessaging]
  );

  // Handle new message
  const handleNewMessage = useCallback(() => {
    if (!canUseMessaging) return;
    navigation.navigate('NewMessage');
  }, [navigation, canUseMessaging]);

  // Handle refresh
  const handleRefresh = async (groups?: InboxData) => {
    if (!activeAccount?.address) return;
    setIsRefreshing(true);
    try {
      await Promise.all([
        fetchAllThreads(activeAccount.address),
        groups?.refresh(),
      ]);
    } catch {
      Alert.alert('Messages', 'Check your connection and try again.');
    } finally {
      setIsRefreshing(false);
    }
  };

  // Handle hiding/unhiding a thread
  const handleHideThread = useCallback(
    (friendAddress: string, friendName: string) => {
      const isHidden = hiddenThreads.has(friendAddress);
      const action = isHidden ? 'Unhide' : 'Hide';
      const actionLower = isHidden ? 'unhide' : 'hide';

      if (Platform.OS === 'ios') {
        ActionSheetIOS.showActionSheetWithOptions(
          {
            options: ['Cancel', `${action} Conversation`],
            cancelButtonIndex: 0,
            destructiveButtonIndex: isHidden ? undefined : 1,
            title: friendName,
            message: `Do you want to ${actionLower} this conversation?`,
          },
          (buttonIndex) => {
            if (buttonIndex === 1) {
              if (isHidden) {
                unhideThread(friendAddress);
              } else {
                hideThread(friendAddress);
              }
            }
          }
        );
      } else {
        Alert.alert(
          friendName,
          `Do you want to ${actionLower} this conversation?`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: `${action} Conversation`,
              style: isHidden ? 'default' : 'destructive',
              onPress: () => {
                if (isHidden) {
                  unhideThread(friendAddress);
                } else {
                  hideThread(friendAddress);
                }
              },
            },
          ]
        );
      }
    },
    [hiddenThreads, hideThread, unhideThread]
  );

  // Format timestamp
  const formatTimestamp = (timestamp: number): string => {
    // eslint-disable-next-line react-hooks/purity -- Relative-time formatter for an inbox thread row. Reading the wall clock during render is intentional; the label ("5m", "2h") is coarse and the inbox re-renders on message polling and screen focus, so any residual staleness until the next render is acceptable for this surface (no ticking clock warranted for a potentially long thread list).
    const now = Date.now();
    const diff = now - timestamp;

    const seconds = Math.floor(diff / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (seconds < 60) return 'Now';
    if (minutes < 60) return `${minutes}m`;
    if (hours < 24) return `${hours}h`;
    if (days < 7) return `${days}d`;
    return new Date(timestamp).toLocaleDateString();
  };

  // Get friend info for a thread
  const getFriendInfo = useCallback(
    (thread: MessageThread) => {
      const friend = friends.find((f) => f.address === thread.friendAddress);
      return {
        name:
          friend?.envoiName ||
          thread.friendEnvoiName ||
          formatAddress(thread.friendAddress),
        avatar: friend?.avatar,
        address: thread.friendAddress,
      };
    },
    [friends]
  );

  // Handle long press on thread
  const handleThreadLongPress = useCallback(
    (thread: MessageThread) => {
      const friendInfo = getFriendInfo(thread);
      handleHideThread(thread.friendAddress, friendInfo.name);
    },
    [getFriendInfo, handleHideThread]
  );

  // Render swipe action for hide/unhide
  const renderRightActions = useCallback(
    (friendAddress: string) => {
      const isHidden = hiddenThreads.has(friendAddress);
      const ink = isHidden ? theme.colors.buttonText : theme.colors.onError;
      return (
        <TouchableOpacity
          style={[
            styles.swipeAction,
            {
              backgroundColor: isHidden
                ? theme.colors.primary
                : theme.colors.error,
            },
          ]}
          onPress={() => {
            if (isHidden) {
              unhideThread(friendAddress);
            } else {
              hideThread(friendAddress);
            }
          }}
          accessibilityRole="button"
          accessibilityLabel={
            isHidden ? 'Unhide conversation' : 'Hide conversation'
          }
        >
          <Ionicons
            name={isHidden ? 'eye-outline' : 'eye-off-outline'}
            size={24}
            color={ink}
          />
          <Text style={[styles.swipeActionText, { color: ink }]}>
            {isHidden ? 'Unhide' : 'Hide'}
          </Text>
        </TouchableOpacity>
      );
    },
    [
      hiddenThreads,
      hideThread,
      unhideThread,
      styles,
      theme.colors.primary,
      theme.colors.buttonText,
      theme.colors.error,
      theme.colors.onError,
    ]
  );

  // Render thread item
  const renderThreadItem = ({ item: thread }: { item: MessageThread }) => {
    const friendInfo = getFriendInfo(thread);
    const hasUnread = thread.unreadCount > 0;
    const isHidden = hiddenThreads.has(thread.friendAddress);

    return (
      <ReanimatedSwipeable
        renderRightActions={(progress) => (
          <SwipeReveal progress={progress}>
            {renderRightActions(thread.friendAddress)}
          </SwipeReveal>
        )}
        overshootRight={false}
      >
        <BlurredContainer
          style={[
            styles.threadItem,
            isHidden && showHiddenThreads && styles.threadItemHidden,
          ]}
          borderRadius={theme.borderRadius.lg}
          // Row of a virtualized list: BlurView must not be mounted inside a
          // FlatList/VirtualizedList (Android view recycling crashes — see
          // SafeBlurView). Falls back to the solid glass background.
          disableBlur
        >
          <TouchableOpacity
            style={styles.threadTouchable}
            onPress={() => handleThreadPress(thread)}
            onLongPress={() => handleThreadLongPress(thread)}
            activeOpacity={0.7}
            delayLongPress={500}
            accessible
            accessibilityRole="button"
            accessibilityLabel={`Conversation with ${friendInfo.name}${
              hasUnread
                ? `, ${thread.unreadCount} unread message${thread.unreadCount === 1 ? '' : 's'}`
                : ''
            }`}
            accessibilityHint="Opens the conversation. Long press for more options"
          >
            <View style={styles.avatarContainer}>
              {friendInfo.avatar ? (
                <Image
                  source={{ uri: friendInfo.avatar }}
                  style={styles.avatar}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                  recyclingKey={friendInfo.avatar}
                />
              ) : (
                <AccountAvatar
                  address={friendInfo.address}
                  size={48}
                  useEnvoiAvatar={false}
                  fallbackToGenerated
                  showActiveIndicator={false}
                  showRekeyIndicator={false}
                />
              )}
              {isHidden && showHiddenThreads && (
                <View style={styles.hiddenIndicator}>
                  <Ionicons name="eye-off" size={12} color="white" />
                </View>
              )}
            </View>

            <View style={styles.threadContent}>
              <View style={styles.threadHeader}>
                <Text
                  style={[
                    styles.threadName,
                    hasUnread && styles.threadNameUnread,
                  ]}
                  numberOfLines={1}
                >
                  {friendInfo.name}
                </Text>
                <Text style={styles.threadTime}>
                  {thread.lastMessageTimestamp
                    ? formatTimestamp(thread.lastMessageTimestamp)
                    : ''}
                </Text>
              </View>
              <View style={styles.threadPreview}>
                <Text
                  style={[
                    styles.threadMessage,
                    hasUnread && styles.threadMessageUnread,
                  ]}
                  numberOfLines={1}
                >
                  {thread.lastMessage?.direction === 'sent' ? 'You: ' : ''}
                  {thread.lastMessage?.content || 'No messages yet'}
                </Text>
                {hasUnread && (
                  <View
                    style={[
                      styles.unreadBadge,
                      { backgroundColor: theme.colors.primary },
                    ]}
                  >
                    <Text style={styles.unreadBadgeText}>
                      {thread.unreadCount > 99 ? '99+' : thread.unreadCount}
                    </Text>
                  </View>
                )}
              </View>
            </View>
          </TouchableOpacity>
        </BlurredContainer>
      </ReanimatedSwipeable>
    );
  };

  // Render unsupported message for Ledger accounts
  const renderLedgerUnsupported = useCallback(() => {
    return (
      <View style={styles.emptyState}>
        <Ionicons
          name="hardware-chip-outline"
          size={64}
          color={theme.colors.textMuted}
        />
        <Text style={styles.emptyTitle}>Ledger Not Supported</Text>
        <Text style={styles.emptyText}>
          Encrypted messaging isn&apos;t available yet for accounts that sign
          with a Ledger. Switch to another account to use it.
        </Text>
      </View>
    );
  }, [styles, theme.colors.textMuted]);

  // Render key registration prompt
  const renderKeyRegistrationPrompt = useCallback(() => {
    if (isWaiting)
      return (
        <ListEmptyState
          icon="time-outline"
          title="Waiting for confirmation"
          subtitle="Your chat key was sent. Messages open here once it is confirmed."
          style={styles.emptyState}
          action={
            <GlassButton
              variant="primary"
              size="md"
              label="Check again"
              onPress={startRun}
              style={{ marginTop: theme.spacing.lg }}
            />
          }
        />
      );
    return (
      <View style={styles.emptyState}>
        <Ionicons name="key-outline" size={64} color={theme.colors.primary} />
        <Text style={styles.emptyTitle}>Enable Encrypted Messaging</Text>
        <Text style={styles.emptyText}>
          To receive encrypted messages, you need to publish your chat key to
          the blockchain.
        </Text>
        <Text style={styles.feeText}>
          You&apos;ll see the network fee before you sign.
        </Text>
        <GlassButton
          variant="primary"
          size="lg"
          label={isRegistering ? 'Preparing...' : 'Enable Messaging'}
          icon={isRegistering ? undefined : 'shield-checkmark-outline'}
          onPress={registerKey}
          disabled={isRegistering || !canUseMessaging}
          style={{ marginTop: theme.spacing.lg }}
        />
        {isRegistering && (
          <ActivityIndicator
            size="small"
            color={theme.colors.primary}
            style={{ marginTop: theme.spacing.md }}
          />
        )}
      </View>
    );
  }, [
    styles,
    theme,
    isWaiting,
    startRun,
    isRegistering,
    registerKey,
    canUseMessaging,
  ]);

  // Render empty state. Memoized: an unstable component identity makes
  // VirtualizedList remount the empty subtree (and its GlassButton animations)
  // on every render.
  const renderEmptyState = useCallback(() => {
    // Show unsupported message for Ledger accounts
    if (isLedgerBacked) {
      return renderLedgerUnsupported();
    }

    if (signer.status === 'error' || (signerReady && !canUseMessaging)) {
      return <MessagingSignerNotice signer={signer} />;
    }

    // Show loading while checking registration status
    if (!signerReady || isCheckingRegistration) {
      return (
        <View style={styles.emptyState}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={styles.emptyText}>Checking messaging status...</Text>
        </View>
      );
    }

    // Show registration prompt if key not registered
    if (isKeyRegistered === false) {
      return renderKeyRegistrationPrompt();
    }

    // The check got no answer, so neither the prompt nor the list applies
    if (isKeyRegistered === null) {
      return (
        <ListEmptyState
          icon="cloud-offline-outline"
          title="Couldn't Check Messaging"
          subtitle="Check your connection and try again."
          style={styles.emptyState}
          action={
            <GlassButton
              variant="primary"
              size="md"
              label="Retry"
              onPress={startRun}
              style={{ marginTop: theme.spacing.lg }}
            />
          }
        />
      );
    }

    if (searchQuery.trim()) {
      return (
        <ListEmptyState
          icon="search-outline"
          title="No conversations found"
          subtitle="Try a different search term"
          style={styles.emptyState}
        />
      );
    }

    // The line above the list says why there is nothing yet
    if (isCatchingUp) return null;

    return (
      <ListEmptyState
        icon="chatbubbles-outline"
        title="No messages yet"
        subtitle="Start a conversation with someone on the Voi Network"
        style={styles.emptyState}
        action={
          <GlassButton
            variant="primary"
            size="md"
            label="New Message"
            icon="create-outline"
            onPress={handleNewMessage}
            style={{ marginTop: theme.spacing.lg }}
          />
        }
      />
    );
  }, [
    isLedgerBacked,
    signer,
    canUseMessaging,
    signerReady,
    isCheckingRegistration,
    isKeyRegistered,
    isCatchingUp,
    searchQuery,
    styles,
    theme,
    handleNewMessage,
    startRun,
    renderLedgerUnsupported,
    renderKeyRegistrationPrompt,
  ]);

  const notice =
    ownKey && ownKey.address === activeAccount?.address
      ? chatKeyNotice(ownKey.status)
      : null;
  const listHeader = canShowThreads && (notice || isCatchingUp) && (
    <View style={styles.listHeader}>
      {notice && (
        <ChatKeyCard
          notice={notice}
          onUpdate={registerKey}
          isUpdating={isRegistering}
          onCheckAgain={startRun}
        />
      )}
      {isCatchingUp && (
        <Text style={styles.catchingUp} accessibilityLiveRegion="polite">
          Catching up on your messages...
        </Text>
      )}
    </View>
  );

  function renderInbox(groups?: InboxData) {
    const hiddenThreadsCount = hiddenChats + (groups?.hiddenCount ?? 0);
    const threadListData: InboxData['data'] = canShowThreads
      ? (groups?.data ??
        filteredThreads.map((thread) => ({ kind: 'chat', thread })))
      : [];
    return (
      <NFTBackground>
        <SafeAreaView style={styles.container} edges={['top']}>
          <UniversalHeader
            title={showHiddenThreads ? 'Hidden Messages' : 'Messages'}
            showAccountSelector
            onAccountSelectorPress={handleAccountSelectorPress}
            rightAction={
              canUseMessaging && isKeyRegistered ? (
                <View style={styles.headerActions}>
                  {(hiddenThreadsCount > 0 || showHiddenThreads) && (
                    <TouchableOpacity
                      style={styles.headerActionButton}
                      onPress={toggleShowHiddenThreads}
                      accessibilityRole="button"
                      accessibilityLabel={
                        showHiddenThreads
                          ? 'Hide hidden conversations'
                          : 'Show hidden conversations'
                      }
                      // A disclosure toggle: it reveals/collapses the hidden
                      // threads rather than selecting anything, so `expanded` is
                      // the state a screen reader should announce.
                      accessibilityState={{ expanded: showHiddenThreads }}
                    >
                      <Ionicons
                        name={
                          showHiddenThreads ? 'eye-outline' : 'eye-off-outline'
                        }
                        size={22}
                        color={
                          showHiddenThreads
                            ? theme.colors.primary
                            : theme.colors.textMuted
                        }
                      />
                      {!showHiddenThreads && (
                        <View
                          style={[
                            styles.hiddenCountBadge,
                            { backgroundColor: theme.colors.textMuted },
                          ]}
                        >
                          <Text style={styles.hiddenCountText}>
                            {hiddenThreadsCount}
                          </Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={styles.headerActionButton}
                    onPress={handleNewMessage}
                    accessibilityRole="button"
                    accessibilityLabel="New message"
                  >
                    <Ionicons
                      name="create-outline"
                      size={24}
                      color={theme.colors.primary}
                    />
                  </TouchableOpacity>
                </View>
              ) : undefined
            }
          />

          {/* Search Bar - only show when registered and not Ledger */}
          {canUseMessaging && isKeyRegistered && (
            <BlurredContainer style={styles.searchContainer} borderRadius={0}>
              <View style={styles.searchInputContainer}>
                <Ionicons
                  name="search"
                  size={20}
                  color={theme.colors.textMuted}
                />
                <TextInput
                  style={styles.searchInput}
                  placeholder="Search conversations"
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
                    accessibilityLabel="Clear search"
                    hitSlop={12}
                  >
                    <Ionicons
                      name="close-circle"
                      size={20}
                      color={theme.colors.textMuted}
                    />
                  </TouchableOpacity>
                )}
              </View>
            </BlurredContainer>
          )}

          {/* Messages List */}
          <FlatList
            data={threadListData}
            renderItem={({ item }) =>
              item.kind === 'chat'
                ? renderThreadItem({ item: item.thread })
                : (groups?.render(item, formatTimestamp) ?? null)
            }
            keyExtractor={
              groups?.inboxKey ??
              ((item) =>
                item.kind === 'chat' ? item.thread.friendAddress : item.kind)
            }
            ListFooterComponent={
              canShowThreads ? (groups?.footer ?? undefined) : undefined
            }
            contentContainerStyle={
              threadListData.length === 0
                ? [styles.emptyListContent, listHeader && styles.aboveTabBar]
                : styles.listContent
            }
            refreshControl={
              canShowThreads ? (
                <RefreshControl
                  refreshing={isRefreshing}
                  onRefresh={() => void handleRefresh(groups)}
                  tintColor={theme.colors.primary}
                />
              ) : undefined
            }
            // An element, so that it scrolls with the rows and isn't remounted.
            ListHeaderComponent={listHeader || undefined}
            ListEmptyComponent={
              canShowThreads && groups?.footer ? undefined : renderEmptyState
            }
            // Rows are variable height (name/preview wrapping), so no
            // getItemLayout here — a wrong fixed height breaks scrolling.
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={11}
            // Safe: rows pass `disableBlur`, so no BlurView is mounted inside
            // this VirtualizedList (see SafeBlurView's Android warning).
            removeClippedSubviews
            showsVerticalScrollIndicator={false}
          />

          {/* Account List Modal */}
          <AccountListModal
            isVisible={isAccountModalVisible}
            onClose={handleAccountModalClose}
          />
        </SafeAreaView>
      </NFTBackground>
    );
  }
  if (!showGroups || !activeAccount?.type || !isMessagingEnabled)
    return renderInbox();

  return (
    <React.Suspense fallback={renderInbox()}>
      <GroupInbox
        key={activeAccount.address}
        address={activeAccount.address}
        enabled={!!canShowThreads}
        hidden={showHiddenThreads}
        search={searchQuery}
        threads={filteredThreads}
      >
        {renderInbox}
      </GroupInbox>
    </React.Suspense>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    newMessageButton: {
      padding: theme.spacing.sm,
    },
    searchContainer: {
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    searchInputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.surface + '80',
      borderRadius: theme.borderRadius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      gap: theme.spacing.sm,
    },
    searchInput: {
      flex: 1,
      fontSize: 16,
      color: theme.colors.text,
    },
    listContent: {
      padding: theme.spacing.md,
      paddingBottom: 100,
      gap: theme.spacing.sm,
    },
    // It fills the screen, and can grow past it when there is a card.
    emptyListContent: {
      flexGrow: 1,
      padding: theme.spacing.md,
    },
    aboveTabBar: {
      paddingBottom: 100,
    },
    listHeader: {
      gap: theme.spacing.sm,
      marginBottom: theme.spacing.xs,
    },
    catchingUp: {
      fontSize: 13,
      color: theme.colors.textMuted,
      textAlign: 'center',
    },
    emptyState: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.xl,
    },
    emptyTitle: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginTop: theme.spacing.md,
    },
    emptyText: {
      fontSize: 14,
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
    },
    feeText: {
      fontSize: 12,
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginTop: theme.spacing.md,
    },
    threadItem: {
      marginBottom: theme.spacing.xs,
    },
    threadTouchable: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.md,
      gap: theme.spacing.md,
    },
    avatarContainer: {
      width: 48,
      height: 48,
    },
    avatar: {
      width: 48,
      height: 48,
      borderRadius: 24,
    },
    threadContent: {
      flex: 1,
    },
    threadHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 4,
    },
    threadName: {
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text,
      flex: 1,
    },
    threadNameUnread: {
      fontWeight: '700',
    },
    threadTime: {
      fontSize: 12,
      color: theme.colors.textMuted,
      marginLeft: theme.spacing.sm,
    },
    threadPreview: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    threadMessage: {
      fontSize: 14,
      color: theme.colors.textMuted,
      flex: 1,
    },
    threadMessageUnread: {
      color: theme.colors.text,
      fontWeight: '500',
    },
    unreadBadge: {
      minWidth: 20,
      height: 20,
      borderRadius: 10,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 6,
      marginLeft: theme.spacing.sm,
    },
    unreadBadgeText: {
      color: theme.colors.buttonText,
      fontSize: 11,
      fontWeight: '700',
    },
    // Header action styles
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    headerActionButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.spacing.sm,
      position: 'relative',
    },
    hiddenCountBadge: {
      position: 'absolute',
      top: 4,
      right: 4,
      minWidth: 16,
      height: 16,
      borderRadius: 8,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 4,
    },
    hiddenCountText: {
      color: 'white',
      fontSize: 10,
      fontWeight: '700',
    },
    // Swipe action styles
    swipeAction: {
      justifyContent: 'center',
      alignItems: 'center',
      width: 80,
      marginBottom: theme.spacing.xs,
      borderTopRightRadius: theme.borderRadius.lg,
      borderBottomRightRadius: theme.borderRadius.lg,
    },
    swipeActionText: {
      fontSize: 12,
      fontWeight: '600',
      marginTop: 4,
    },
    // Hidden thread styles
    threadItemHidden: {
      opacity: 0.7,
    },
    hiddenIndicator: {
      position: 'absolute',
      bottom: -2,
      right: -2,
      backgroundColor: 'rgba(0, 0, 0, 0.6)',
      borderRadius: 10,
      width: 20,
      height: 20,
      justifyContent: 'center',
      alignItems: 'center',
    },
  });
