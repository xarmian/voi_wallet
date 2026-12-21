import { MemberText } from '@/components/social/MemberText';
import {
  friendLabel,
  alertNames,
  labelText,
  safeNetworkName,
  spokenNames,
} from '@/utils/friendLabel';
import { TabBarKeyboardSpacer } from '@/components/navigation/TabBarInsets';
import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Alert,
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
import { GlassSurface } from '@/components/common/GlassSurface';
import AccountAvatar from '@/components/account/AccountAvatar';
import { EncryptedMessages } from '@/components/social/EncryptedMessages';

import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import {
  PENDING_PLACEHOLDER_PREFIX,
  useMessagesStore,
  useThread,
} from '@/store/messagesStore';
import { useFriendsStore } from '@/store/friendsStore';
import { useActiveAccount } from '@/store/walletStore';
import { ChatKeyBanner, type KeyCheck } from './ChatKeyBanner';
import { useChatKeyRegistration } from './useChatKeyRegistration';
import { useMessagingSigner } from './useMessagingSigner';
import { useOlderMessages } from './useOlderMessages';
import LedgerPromptHost from '@/components/ledger/LedgerPromptHost';
import { MessagingSignerNotice } from './MessagingSignerNotice';
import {
  ChatKeyOutOfDateError,
  ChatKeyUncheckedError,
  Message,
  MessageFeeChangedError,
} from '@/services/messaging/types';
import MessagingService, { readChatKeyState } from '@/services/messaging';
import { messageFeeFor } from '@/services/messaging/messageFee';
import { MessagingKeyUnavailableError } from '@/services/messaging/keyRegistry';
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

const NOT_CHECKED = {
  sender: 'checking' as KeyCheck,
  recipient: 'checking' as KeyCheck,
};

async function checkSender(address: string): Promise<KeyCheck> {
  const status = await MessagingService.getOwnChatKeyStatus(address);
  if (status.kind === 'none' || status.kind === 'waiting') return status.kind;
  if (!status.isReadable) return 'not-here';
  return status.kind === 'out-of-date' ? 'out-of-date' : 'ready';
}

async function checkRecipient(address: string): Promise<KeyCheck> {
  const { kind } = await readChatKeyState(address, { fresh: true });
  return kind === 'current' || kind === 'v1-only' ? 'ready' : kind;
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
      title={safeNetworkName(friendEnvoiName) || formatAddress(friendAddress)}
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
  const [keyChecks, setKeyChecks] = useState({ chat: '', ...NOT_CHECKED });
  const [accountFee, setAccountFee] = useState<{
    address: string;
    fee: MessageFee;
    minFee?: bigint;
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
  const activeFee =
    accountFee?.address === activeAccount?.address ? accountFee : null;
  const messageFee = activeFee?.fee ?? 'checking';
  const minFee = activeFee?.minFee;
  const feeFor = useMemo(
    () =>
      typeof messageFee === 'bigint' && minFee !== undefined
        ? (text: string) => messageFeeFor({ fee: messageFee, minFee }, text)
        : undefined,
    [messageFee, minFee]
  );
  // Checks of another chat say nothing about this one.
  const chat = `${activeAccount?.address}:${friendAddress}`;
  const { sender, recipient } =
    keyChecks.chat === chat ? keyChecks : NOT_CHECKED;
  const canSend =
    canUseMessaging && sender === 'ready' && recipient === 'ready';
  const thread = useThread(friendAddress);
  const fetchThreadMessages = useMessagesStore((s) => s.fetchThreadMessages);
  const markThreadAsRead = useMessagesStore((s) => s.markThreadAsRead);
  const addPendingMessage = useMessagesStore((s) => s.addPendingMessage);
  const updateMessageStatus = useMessagesStore((s) => s.updateMessageStatus);
  const isInitialized = useMessagesStore((s) => s.isInitialized);
  const friends = useFriendsStore((state) => state.friends);

  // Get friend info
  const friend = friends.find((f) => f.address === friendAddress);
  const label = friendLabel(
    friend ?? { envoiName: friendEnvoiName },
    friendAddress
  );
  const displayName = labelText(label);

  // The list is inverted, so its end is the top.
  const { isLoadingMore, onEndReached, onScrollBeginDrag } = useOlderMessages(
    activeAccount?.address,
    friendAddress,
    thread?.messages
  );

  // Messages sorted newest first for inverted FlatList
  const messages = thread?.messages.slice().reverse() || [];

  // Load the messages, what a message costs, and whether both chat keys allow
  // one. None of these waits for another. Runs on focus and from Retry; each
  // run ends the one before it.
  const endRunRef = useRef<() => void>(() => {});
  const startRun = useCallback(() => {
    endRunRef.current();
    let cancelled = false;
    endRunRef.current = () => {
      cancelled = true;
    };
    const loadFee = async (address: string) => {
      setAccountFee({ address, fee: 'checking' });
      try {
        const quote = await MessagingService.getMessageFee(address);
        if (!cancelled) setAccountFee({ address, ...quote });
      } catch (error) {
        console.error('Failed to check the message fee:', redactError(error));
        if (!cancelled) setAccountFee({ address, fee: 'unavailable' });
      }
    };
    const check = async (
      party: 'sender' | 'recipient',
      checking: Promise<KeyCheck>
    ) => {
      let result: KeyCheck;
      try {
        result = await checking;
      } catch (error) {
        console.error(`Failed to check the ${party}:`, redactError(error));
        result = 'unavailable';
      }
      if (!cancelled)
        setKeyChecks((shown) =>
          shown.chat === chat ? { ...shown, [party]: result } : shown
        );
    };
    const address = activeAccount?.address;
    if (!address) return;
    void loadFee(address);
    if (!canUseMessaging) return;
    if (isInitialized) {
      fetchThreadMessages(address, friendAddress);
      markThreadAsRead(friendAddress, address);
    }
    setKeyChecks({ chat, ...NOT_CHECKED });
    void check('sender', checkSender(address));
    void check('recipient', checkRecipient(friendAddress));
  }, [
    activeAccount?.address,
    canUseMessaging,
    chat,
    friendAddress,
    isInitialized,
    fetchThreadMessages,
    markThreadAsRead,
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

  // Scroll to the bottom when a new message arrives, not when older ones load
  const newestId = messages[0]?.id;
  const shownRef = useRef<{ count: number; newestId?: string }>({ count: 0 });
  useEffect(() => {
    const before = shownRef.current;
    shownRef.current = { count: messages.length, newestId };
    if (messages.length > before.count && newestId !== before.newestId) {
      // Small delay to ensure FlatList has rendered
      setTimeout(() => {
        flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
      }, 100);
    }
  }, [messages.length, newestId]);

  // Send a message (used for both new messages and retries)
  const sendMessageAsync = useCallback(
    async (content: string, existingMessageId?: string) => {
      if (!activeAccount?.address) {
        Alert.alert('Error', 'No active account');
        return;
      }

      // The fee on screen at the tap is the most this send may cost.
      if (!canSend || !feeFor || typeof messageFee !== 'bigint') return;
      const maxFee = feeFor(content);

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
          fee: Number(maxFee),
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
            maxFee,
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
        // What the send found, until the next check.
        const isContactOutOfDate =
          error instanceof ChatKeyOutOfDateError && error.party === 'recipient';
        const found: Partial<typeof NOT_CHECKED> = {};
        if (error instanceof ChatKeyOutOfDateError)
          found[error.party] = 'out-of-date';
        else if (error instanceof ChatKeyUncheckedError)
          found[error.party] = 'unchecked';
        else if (error instanceof MessagingKeyUnavailableError)
          found.sender = 'unavailable';
        setKeyChecks((shown) =>
          shown.chat === chat ? { ...shown, ...found } : shown
        );
        if (error instanceof MessageFeeChangedError && holdsSender()) {
          const surcharge = maxFee - messageFee;
          const fee = error.fee > surcharge ? error.fee - surcharge : 0n;
          setAccountFee((shown) =>
            shown?.address === sender ? { address: sender, fee, minFee } : shown
          );
          const subject = surcharge === 0n ? 'Each message' : 'This message';
          Alert.alert(
            'Message Fee Changed',
            `${subject} now costs ${formatMessageFee(error.fee)}. Your message was not sent. Tap it to retry at this fee.`
          );
        } else if (!isRetry) {
          // Only show alert for first-time sends, not retries
          Alert.alert(
            'Message Failed',
            isContactOutOfDate
              ? `${alertNames(displayName)} changed keys and hasn't updated chat yet. Your message was not sent.`
              : error instanceof Error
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
      canSend,
      messageFee,
      minFee,
      feeFor,
      activeAccount?.address,
      chat,
      displayName,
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

  const canRetry = canSend && !!feeFor;

  // Render message item
  const renderMessage = useCallback(
    ({ item }: { item: Message }) => (
      <MessageBubble
        message={item}
        isOwn={item.direction === 'sent'}
        onRetry={handleRetry}
        canRetry={canRetry}
      />
    ),
    [handleRetry, canRetry]
  );

  // Key extractor
  const keyExtractor = useCallback((item: Message) => item.id, []);

  // Handle back press
  const handleBackPress = useCallback(() => {
    navigation.goBack();
  }, [navigation]);

  // Get friend's avatar for background
  const friendAvatar = friend?.avatar;

  const hasRetryBanner =
    canUseMessaging &&
    (sender === 'ready' ? recipient : sender) === 'unavailable';

  const chatContent = (
    <SafeAreaView style={styles.container} edges={['top']}>
      <LedgerPromptHost />
      <UniversalHeader
        leading={
          <AccountAvatar
            address={friendAddress}
            size={40}
            showActiveIndicator={false}
            showRekeyIndicator={false}
            useEnvoiAvatar={false}
          />
        }
        title={displayName}
        titleAccessibilityLabel={
          label.kind === 'nickname' ? spokenNames(displayName) : undefined
        }
        subtitle={
          displayName !== formatAddress(friendAddress)
            ? [label.kind === 'nickname' && label.envoiName, label.short]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        showBackButton
        onBackPress={handleBackPress}
        showAccountSelector={false}
        onAccountSelectorPress={() => {}}
      />

      <MessagingSignerNotice signer={signer} />

      {/* Until the account can use messaging, the notice above says why. */}
      {canUseMessaging && (
        <ChatKeyBanner
          sender={sender}
          recipient={recipient}
          contactName={displayName}
          onRetry={startRun}
          onEnable={registerKey}
          isEnabling={isRegistering}
          onUpdate={() =>
            navigation.navigate('MessagesInbox', undefined, { pop: true })
          }
        />
      )}

      <KeyboardAvoidingView
        style={styles.content}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        // The parent includes the top inset and header in the child's layout.
        keyboardVerticalOffset={0}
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
          ListFooterComponent={
            <>
              <ListFooterSpinner visible={isLoadingMore} />
              {canSend && <EncryptedMessages />}
            </>
          }
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <View style={styles.emptyStateInner}>
                <Ionicons
                  name="chatbubble-ellipses-outline"
                  size={48}
                  color={theme.colors.textMuted}
                />
                <Text style={styles.emptyTitle}>No messages yet</Text>
                <MemberText style={styles.emptyText}>
                  Start the conversation with {displayName}
                </MemberText>
              </View>
            </View>
          }
        />

        {/* Message Input - disabled unless the account can use messaging and both chat keys allow it */}
        <MessageInput
          onSend={handleSend}
          isSending={isSending}
          fee={messageFee}
          feeFor={feeFor}
          // Offline, the one Retry at the top covers the fee too.
          onRetryFee={
            hasRetryBanner || signer.status === 'error' ? undefined : startRun
          }
          disabled={!canSend}
          onInfoPress={() => setShowInfoModal(true)}
        />
        <TabBarKeyboardSpacer />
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
        <GlassSurface
          level={1}
          fill="transparent"
          edgeColor="transparent"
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
    content: {
      flex: 1,
    },
    messagesContent: {
      paddingTop: theme.spacing.xs,
      paddingBottom: theme.spacing.md,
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
  });
