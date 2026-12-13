import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Alert,
  ActivityIndicator,
  TouchableOpacity,
} from 'react-native';
import { ImageBackground } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import {
  useNavigation,
  useRoute,
  useFocusEffect,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RouteProp } from '@react-navigation/native';
import { BlurView } from 'expo-blur';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import {
  PENDING_PLACEHOLDER_PREFIX,
  useMessagesStore,
  useThread,
} from '@/store/messagesStore';
import { useFriendsStore } from '@/store/friendsStore';
import { useActiveAccount } from '@/store/walletStore';
import { useChatKeyRegistration } from './useChatKeyRegistration';
import { useMessagingSigner } from './useMessagingSigner';
import { useOlderMessages } from './useOlderMessages';
import { MessagingSignerNotice } from './MessagingSignerNotice';
import { Message, MessageFeeChangedError } from '@/services/messaging/types';
import MessagingService, {
  checkPendingRegistration,
  isMessagingKeyRegistered,
} from '@/services/messaging';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import { ListFooterSpinner } from '@/components/common/ListFooterSpinner';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { formatAddress } from '@/utils/address';
import MessageBubble from '@/components/social/MessageBubble';
import MessageInput from '@/components/social/MessageInput';
import {
  formatMessageFee,
  type MessageFee,
} from '@/components/social/messageFee';
import MessagingInfoModal from '@/components/social/MessagingInfoModal';
import { useIsMessagingEnabled } from '@/store/experimentalStore';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';
import { redactError } from '@/utils/logRedaction';

// How often an open chat re-checks an unsettled placeholder (TASK-454).
const UNSETTLED_REFRESH_MS = 30000;

/**
 * Whether a party has a messaging key; 'unavailable' when no one could say. The
 * sender's is 'waiting' while a registration it sent may still land.
 */
type KeyStatus =
  'checking' | 'registered' | 'absent' | 'waiting' | 'unavailable';

async function keyStatusOf(
  party: 'sender' | 'recipient',
  lookup: Promise<boolean>
): Promise<KeyStatus> {
  try {
    return (await lookup) ? 'registered' : 'absent';
  } catch (error) {
    console.error(`Failed to check ${party} registration:`, redactError(error));
    return 'unavailable';
  }
}

/**
 * A chat sends and registers the messaging key on the messaging network, so
 * opened on another network it offers the switch first.
 */
export default function ChatScreen() {
  const route = useRoute<RouteProp<FriendsStackParamList, 'Chat'>>();
  const { friendAddress, friendEnvoiName } = route.params;
  return (
    <RouteNetworkGate
      networkId={messagingNetworkId()}
      title={friendEnvoiName || formatAddress(friendAddress)}
      cancelLabel="Cancel"
    >
      <Chat />
    </RouteNetworkGate>
  );
}

function Chat() {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const navigation =
    useNavigation<NativeStackNavigationProp<FriendsStackParamList, 'Chat'>>();
  const route = useRoute<RouteProp<FriendsStackParamList, 'Chat'>>();
  const { friendAddress, friendEnvoiName } = route.params;

  const [isSending, setIsSending] = useState(false);
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [recipientStatus, setRecipientStatus] = useState<KeyStatus>('checking');
  const [senderStatus, setSenderStatus] = useState<KeyStatus>('checking');
  const [accountFee, setAccountFee] = useState<{
    address: string;
    fee: MessageFee;
  } | null>(null);
  const flatListRef = useRef<FlatList>(null);
  // Placeholder ids with a send in flight (TASK-454).
  const inFlightRef = useRef(new Set<string>());
  // Held by a new send from its first await until it settles (TASK-462).
  const composeLockRef = useRef(false);

  // Experimental feature guard - redirect if messaging is not enabled
  const isMessagingEnabled = useIsMessagingEnabled();
  useEffect(() => {
    if (!isMessagingEnabled) {
      navigation.goBack();
    }
  }, [isMessagingEnabled, navigation]);

  const activeAccount = useActiveAccount();
  const signer = useMessagingSigner(activeAccount);
  const { canUseMessaging } = signer;
  const messageFee: MessageFee =
    accountFee && accountFee.address === activeAccount?.address
      ? accountFee.fee
      : 'checking';
  const thread = useThread(friendAddress);
  const {
    fetchThreadMessages,
    markThreadAsRead,
    addPendingMessage,
    updateMessageStatus,
    isInitialized,
    checkKeyRegistration,
  } = useMessagesStore();
  const friends = useFriendsStore((state) => state.friends);

  // Get friend info
  const friend = friends.find((f) => f.address === friendAddress);
  const displayName =
    friend?.envoiName || friendEnvoiName || formatAddress(friendAddress);

  // The list is inverted, so its end is the top.
  const { isLoadingMore, onEndReached, onScrollBeginDrag } = useOlderMessages(
    activeAccount?.address,
    friendAddress,
    thread?.messages
  );

  // Messages sorted newest first for inverted FlatList
  const messages = thread?.messages.slice().reverse() || [];

  // Check if sender and recipient can use messaging, and what a message
  // costs. Runs on focus and from Retry; each run ends the one before it.
  const endRunRef = useRef<() => void>(() => {});
  const startRun = useCallback(() => {
    endRunRef.current();
    let cancelled = false;
    endRunRef.current = () => {
      cancelled = true;
    };
    const loadFee = async (address: string) => {
      setAccountFee({ address, fee: 'checking' });
      let fee: MessageFee;
      try {
        fee = await MessagingService.getMessageFee(address);
      } catch (error) {
        console.error('Failed to check the message fee:', redactError(error));
        fee = 'unavailable';
      }
      if (!cancelled) setAccountFee({ address, fee });
    };
    const initializeChat = async () => {
      if (activeAccount?.address) {
        loadFee(activeAccount.address);
        setSenderStatus('checking');
        setRecipientStatus('checking');

        // Check if sender (current user) has registered their messaging key.
        // One that was sent and has landed is found by the check after it.
        const pending = await checkPendingRegistration(activeAccount.address);
        if (cancelled) return;
        const sender = await keyStatusOf(
          'sender',
          checkKeyRegistration(activeAccount.address)
        );
        if (cancelled) return;
        setSenderStatus(
          sender === 'absent' && pending === 'waiting' ? 'waiting' : sender
        );

        // Always check if recipient has registered their messaging key
        const recipient = await keyStatusOf(
          'recipient',
          isMessagingKeyRegistered(friendAddress)
        );
        if (cancelled) return;
        setRecipientStatus(recipient);

        // Only fetch messages and mark as read if account can use messaging and store is initialized
        if (canUseMessaging && isInitialized) {
          fetchThreadMessages(activeAccount.address, friendAddress);
          markThreadAsRead(friendAddress, activeAccount.address);
        }
      }
    };

    initializeChat();
  }, [
    activeAccount?.address,
    canUseMessaging,
    friendAddress,
    isInitialized,
    fetchThreadMessages,
    markThreadAsRead,
    checkKeyRegistration,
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

  // While this chat is open with an unsettled placeholder, age it out locally:
  // nothing else polls an open chat, so without this it could spin forever.
  // No network call: if the send landed, its chain record arrives on the next
  // load as usual (TASK-454).
  const hasUnsettled = !!thread?.messages.some(
    (m) => m.unsettled && m.status === 'pending'
  );
  useFocusEffect(
    useCallback(() => {
      if (!hasUnsettled) return undefined;
      const timer = setInterval(() => {
        useMessagesStore.getState().expireUnsettledPlaceholders(friendAddress);
      }, UNSETTLED_REFRESH_MS);
      return () => clearInterval(timer);
    }, [hasUnsettled, friendAddress])
  );

  // Mark as read when messages change
  useEffect(() => {
    if (
      activeAccount?.address &&
      thread?.unreadCount &&
      thread.unreadCount > 0
    ) {
      markThreadAsRead(friendAddress, activeAccount.address);
    }
  }, [
    thread?.unreadCount,
    friendAddress,
    activeAccount?.address,
    markThreadAsRead,
  ]);

  // Scroll to bottom when new message arrives
  useEffect(() => {
    if (messages.length > 0) {
      // Small delay to ensure FlatList has rendered
      setTimeout(() => {
        flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
      }, 100);
    }
  }, [messages.length]);

  // Send a message (used for both new messages and retries)
  const sendMessageAsync = useCallback(
    async (content: string, existingMessageId?: string) => {
      if (!activeAccount?.address) {
        Alert.alert('Error', 'No active account');
        return;
      }

      // The fee on screen at the tap is the most this send may cost.
      if (!canUseMessaging || typeof messageFee !== 'bigint') return;

      // The store may switch accounts while a send is in flight. Its
      // completion then belongs to an account the store no longer holds, so
      // it writes nothing; the next load of that account shows the message
      // from chain (TASK-462).
      const sender = activeAccount.address;
      const holdsSender = () =>
        useMessagesStore.getState().currentUserAddress === sender;

      const isRetry = !!existingMessageId;
      // isSending only disables the composer after a render, so a second tap
      // could start a second send, most easily during the cold-start load
      // below. A new send takes a synchronous lock instead.
      if (!isRetry) {
        if (composeLockRef.current) return;
        composeLockRef.current = true;
      }

      if (!holdsSender()) {
        // A failed load is refused like an unadopted one, so it releases the
        // lock rather than stranding the composer (TASK-462).
        try {
          await useMessagesStore.getState().loadCachedThreads(sender);
        } catch (error) {
          console.error('Failed to load messages before sending:', error);
        }
        if (!holdsSender()) {
          if (!isRetry) composeLockRef.current = false;
          Alert.alert(
            'Error',
            'Messages are still loading for this account. Try again.'
          );
          return;
        }
      }

      const attemptedAt = Date.now();
      const tempId =
        existingMessageId || `${PENDING_PLACEHOLDER_PREFIX}${Date.now()}`;

      // One attempt per row at a time, and only a row that is still failed can
      // be retried: a second tap must never race the first (TASK-454).
      const currentThread =
        useMessagesStore.getState().threads[friendAddress]?.messages ?? [];
      if (isRetry) {
        const row = currentThread.find((m) => m.id === tempId);
        if (
          inFlightRef.current.has(tempId) ||
          row?.status !== 'failed' ||
          !holdsSender()
        ) {
          return;
        }
      }
      inFlightRef.current.add(tempId);

      // If not a retry, create and add optimistic message
      if (!isRetry) {
        setIsSending(true);
        const pendingMessage: Message = {
          id: tempId,
          threadId: friendAddress,
          direction: 'sent',
          content,
          timestamp: Date.now(),
          status: 'pending',
          fee: Number(messageFee),
        };
        addPendingMessage(pendingMessage);
      } else {
        // For retry, update status back to pending
        updateMessageStatus(tempId, 'pending');
      }

      try {
        const result = await MessagingService.sendMessage(
          {
            senderAddress: activeAccount.address,
            recipientAddress: friendAddress,
            content,
            maxFee: messageFee,
          },
          undefined // No PIN needed after wallet unlock
        );

        // Remove the pending message and add the confirmed one with real transaction ID
        if (holdsSender()) {
          useMessagesStore.getState().removePendingMessage(tempId);
          useMessagesStore.getState().addMessage(result.message);
        }
      } catch (error) {
        console.error('Failed to send message:', error);
        // It may already be on chain: a 'failed' bubble's retry button would
        // send it twice. Keep the placeholder pending, with no retry: with a
        // txid the chain load confirms it, without one it ages out (TASK-454).
        if (toUnsettledTransactionAlert(error)) {
          if (!holdsSender()) return;
          const txId = (error as { txId?: unknown }).txId;
          useMessagesStore
            .getState()
            .settlePendingMessage(
              tempId,
              typeof txId === 'string' && txId ? txId : undefined,
              attemptedAt
            );
          return;
        }
        if (holdsSender()) {
          useMessagesStore.getState().failPendingMessage(tempId);
        }
        if (error instanceof MessageFeeChangedError && holdsSender()) {
          const { fee } = error;
          setAccountFee((shown) =>
            shown?.address === sender ? { address: sender, fee } : shown
          );
          Alert.alert(
            'Message Fee Changed',
            `Each message now costs ${formatMessageFee(fee)}. Your message was not sent. Tap it to retry at this fee.`
          );
        } else if (!isRetry) {
          // Only show alert for first-time sends, not retries
          Alert.alert(
            'Message Failed',
            error instanceof Error
              ? error.message
              : 'Failed to send message. Tap the retry button to try again.'
          );
        }
      } finally {
        inFlightRef.current.delete(tempId);
        if (!isRetry) {
          composeLockRef.current = false;
          setIsSending(false);
        }
      }
    },
    [
      canUseMessaging,
      messageFee,
      activeAccount?.address,
      friendAddress,
      addPendingMessage,
      updateMessageStatus,
    ]
  );

  // Handle sending a new message
  const handleSend = useCallback(
    async (content: string) => {
      await sendMessageAsync(content);
    },
    [sendMessageAsync]
  );

  // Handle retrying a failed message
  const handleRetry = useCallback(
    (message: Message) => {
      sendMessageAsync(message.content, message.id);
    },
    [sendMessageAsync]
  );

  // Render message item
  const renderMessage = useCallback(
    ({ item }: { item: Message }) => (
      <MessageBubble
        message={item}
        isOwn={item.direction === 'sent'}
        onRetry={handleRetry}
      />
    ),
    [handleRetry]
  );

  // Key extractor
  const keyExtractor = useCallback((item: Message) => item.id, []);

  // Handle back press
  const handleBackPress = useCallback(() => {
    navigation.goBack();
  }, [navigation]);

  // Get friend's avatar for background
  const friendAvatar = friend?.avatar;

  const chatContent = (
    <SafeAreaView style={styles.container} edges={['top']}>
      <UniversalHeader
        title={displayName}
        subtitle={friend?.envoiName ? formatAddress(friendAddress) : undefined}
        showBackButton
        onBackPress={handleBackPress}
        showAccountSelector={false}
        onAccountSelectorPress={() => {}}
      />

      <MessagingSignerNotice signer={signer} />

      {/* Warning banner when recipient hasn't enabled messaging */}
      {recipientStatus === 'absent' && (
        <View style={styles.warningBanner}>
          <Ionicons name="warning" size={16} color={theme.colors.onError} />
          <Text style={styles.warningText}>
            {displayName} hasn&apos;t enabled encrypted messaging yet
          </Text>
        </View>
      )}

      {/* One banner when either key couldn't be checked. Until the account can
          use messaging, MessagingSignerNotice says why and offers Retry. */}
      {canUseMessaging &&
        (senderStatus === 'unavailable' ||
          recipientStatus === 'unavailable') && (
          <View style={styles.registrationBanner}>
            <View style={styles.registrationContent}>
              <Ionicons
                name="cloud-offline-outline"
                size={20}
                color={theme.colors.textMuted}
              />
              <View style={styles.registrationTextContainer}>
                <Text style={styles.registrationTitle}>
                  Couldn&apos;t Check Messaging
                </Text>
                <Text style={styles.registrationText}>
                  Check your connection and try again.
                </Text>
              </View>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Retry"
              style={styles.registrationButton}
              onPress={startRun}
            >
              <Text style={styles.registrationButtonText}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

      {/* Registration prompt when sender hasn't enabled messaging */}
      {senderStatus === 'absent' && canUseMessaging && (
        <View style={styles.registrationBanner}>
          <View style={styles.registrationContent}>
            <Ionicons
              name="key-outline"
              size={20}
              color={theme.colors.primary}
            />
            <View style={styles.registrationTextContainer}>
              <Text style={styles.registrationTitle}>Enable Messaging</Text>
              <Text style={styles.registrationText}>
                Register your key to send and receive messages
              </Text>
            </View>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Enable"
            accessibilityState={{ busy: isRegistering }}
            style={styles.registrationButton}
            onPress={registerKey}
            disabled={isRegistering}
          >
            {isRegistering ? (
              <ActivityIndicator size="small" color={theme.colors.buttonText} />
            ) : (
              <Text style={styles.registrationButtonText}>Enable</Text>
            )}
          </TouchableOpacity>
        </View>
      )}

      {/* In place of the prompt while a registration that was sent may land */}
      {senderStatus === 'waiting' && canUseMessaging && (
        <View style={styles.registrationBanner}>
          <View style={styles.registrationContent}>
            <Ionicons
              name="time-outline"
              size={20}
              color={theme.colors.textMuted}
            />
            <View style={styles.registrationTextContainer}>
              <Text style={styles.registrationTitle}>
                Waiting for confirmation
              </Text>
              <Text style={styles.registrationText}>
                Your chat key was sent. You can send messages once it is
                confirmed.
              </Text>
            </View>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Check again"
            style={styles.registrationButton}
            onPress={startRun}
          >
            <Text style={styles.registrationButtonText}>Check again</Text>
          </TouchableOpacity>
        </View>
      )}

      <KeyboardAvoidingView
        style={styles.content}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
      >
        {/* Messages List */}
        <FlatList
          ref={flatListRef}
          data={messages}
          renderItem={renderMessage}
          keyExtractor={keyExtractor}
          inverted
          contentContainerStyle={[
            styles.messagesContent,
            messages.length === 0 && styles.emptyListContent,
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          onEndReached={onEndReached}
          onEndReachedThreshold={0.3}
          onScrollBeginDrag={onScrollBeginDrag}
          ListFooterComponent={<ListFooterSpinner visible={isLoadingMore} />}
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <View style={styles.emptyStateInner}>
                <Ionicons
                  name="chatbubble-ellipses-outline"
                  size={48}
                  color={theme.colors.textMuted}
                />
                <Text style={styles.emptyTitle}>No messages yet</Text>
                <Text style={styles.emptyText}>
                  Start the conversation with {displayName}
                </Text>
              </View>
            </View>
          }
        />

        {/* Message Input - disabled unless the account can use messaging and both sides are registered */}
        <MessageInput
          onSend={handleSend}
          isSending={isSending}
          fee={messageFee}
          onRetryFee={startRun}
          disabled={
            !activeAccount?.address ||
            !canUseMessaging ||
            recipientStatus !== 'registered' ||
            senderStatus !== 'registered'
          }
          onInfoPress={() => setShowInfoModal(true)}
        />
      </KeyboardAvoidingView>

      {/* Info Modal */}
      <MessagingInfoModal
        visible={showInfoModal}
        onClose={() => setShowInfoModal(false)}
      />
    </SafeAreaView>
  );

  // If friend has an avatar, show it as blurred background
  if (friendAvatar) {
    return (
      <ImageBackground
        source={{ uri: friendAvatar }}
        style={styles.backgroundImage}
        contentFit="cover"
        cachePolicy="memory-disk"
      >
        <BlurView
          intensity={80}
          tint={theme.mode === 'dark' ? 'dark' : 'light'}
          style={StyleSheet.absoluteFill}
        />
        <View
          style={[
            styles.backgroundOverlay,
            { backgroundColor: theme.colors.background + 'CC' },
          ]}
        />
        {chatContent}
      </ImageBackground>
    );
  }

  // Otherwise, use plain background
  return (
    <View
      style={[
        styles.plainBackground,
        { backgroundColor: theme.colors.background },
      ]}
    >
      {chatContent}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    plainBackground: {
      flex: 1,
    },
    backgroundImage: {
      flex: 1,
    },
    backgroundOverlay: {
      ...StyleSheet.absoluteFill,
    },
    container: {
      flex: 1,
    },
    warningBanner: {
      backgroundColor: theme.colors.error,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      gap: theme.spacing.xs,
    },
    warningText: {
      color: theme.colors.onError,
      fontSize: 13,
      fontWeight: '500',
    },
    content: {
      flex: 1,
    },
    messagesContent: {
      paddingVertical: theme.spacing.md,
    },
    emptyListContent: {
      flexGrow: 1,
      justifyContent: 'center',
    },
    emptyState: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    emptyStateInner: {
      alignItems: 'center',
      padding: theme.spacing.xl,
    },
    emptyTitle: {
      fontSize: 18,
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
    registrationBanner: {
      backgroundColor: theme.colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
    },
    registrationContent: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      gap: theme.spacing.sm,
    },
    registrationTextContainer: {
      flex: 1,
    },
    registrationTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
    },
    registrationText: {
      fontSize: 12,
      color: theme.colors.textMuted,
    },
    registrationButton: {
      backgroundColor: theme.colors.primary,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.sm,
      minWidth: 70,
      alignItems: 'center',
    },
    registrationButtonText: {
      color: theme.colors.buttonText,
      fontSize: 13,
      fontWeight: '600',
    },
  });
