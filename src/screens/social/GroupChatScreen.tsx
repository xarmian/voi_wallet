import { MemberText } from '@/components/social/MemberText';
import {
  TabBarKeyboardSpacer,
  useTabBarLayout,
} from '@/components/navigation/TabBarInsets';
import { GlassSurface } from '@/components/common/GlassSurface';
import { EncryptedMessages } from '@/components/social/EncryptedMessages';
import { GroupAvatar } from '@/components/social/GroupAvatar';
import React, {
  useMemo,
  useState,
  useRef,
  useEffect,
  useCallback,
} from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { groupRestriction } from '@/store/groupsDisplay';
import { MemberAlertBanner } from '@/components/social/MemberAlertBanner';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import {
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import UniversalHeader from '@/components/common/UniversalHeader';
import { Ionicons } from '@/components/common/Ionicons';
import { GlassButton } from '@/components/common/GlassButton';
import MessageBubble from '@/components/social/MessageBubble';
import MessageInput from '@/components/social/MessageInput';
import MessagingInfoModal from '@/components/social/MessagingInfoModal';
import { GroupSystemLine } from '@/components/social/GroupSystemLine';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { Theme } from '@/constants/themes';
import { useGroupThread } from '@/store/groupsStore';
import { MAX_GROUP_TEXT_BYTES } from '@/services/messaging/groups/types';
import { GroupAddFundsButton } from './GroupAddFundsButton';
import { ChatKeyBanner } from './ChatKeyBanner';
import {
  GroupRoute,
  useGroupRead,
  type GroupNavigation,
  type GroupProps,
} from './GroupRoute';
import { useMemberNames } from './useMemberNames';
import { ProposalCard } from '@/components/social/ProposalCard';
import { useGroupBalance, useApprovalReason, voi } from './useGroupProposals';
import { groupTimeline } from './groupTimeline';
import { useGroupComposer } from './useGroupComposer';

const limit = {
  max: MAX_GROUP_TEXT_BYTES,
  measure: (text: string) => new TextEncoder().encode(text).length,
};
const position = { minIndexForVisible: 0, autoscrollToTopThreshold: 20 };
export default function GroupChatScreen() {
  return <GroupRoute title="Group chat" screen={GroupChat} />;
}
function GroupChat({ group, address, ready }: GroupProps) {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const { top: safeTop } = useSafeAreaInsets();
  const navigation = useNavigation<GroupNavigation>();
  const row = useGroupThread(group);
  const { finished, retry } = useGroupRead(group, ready, true);
  const restriction = groupRestriction(row);
  const writable = ready && !restriction && row?.membership === 'member';
  const proposalId =
    useRoute<RouteProp<FriendsStackParamList, 'GroupChat'>>().params.proposalId;
  const { balance } = useGroupBalance(row, ready);
  const approvalReason = useApprovalReason(row, address, writable);
  const name = useMemberNames(
    ready && row
      ? [
          row.creator,
          ...(row.members ?? []).map((m) => m.account),
          ...row.changes.flatMap((c) => [...c.added, ...c.removed]),
          ...row.messages.map((m) => m.sender),
          ...[...row.proposals, ...row.localProposals].flatMap(({ view }) =>
            view.kind === 'change'
              ? [...view.added, ...view.removed].map((m) => m.account)
              : [view.receiver]
          ),
        ]
      : []
  );
  const [showInfo, setShowInfo] = useState(false);
  const {
    registration,
    sender,
    send,
    sending,
    fee,
    feeNote,
    refresh,
    leftOut,
  } = useGroupComposer(row, writable, name);
  const lines = useMemo(
    () => (row ? groupTimeline(row, address) : []),
    [row, address]
  );
  const list = useRef<FlatList<(typeof lines)[number]>>(null);
  const retryScroll = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const target = useRef<{ id: string; attempts: number } | undefined>(
    undefined
  );
  const showCard = useCallback(
    (id: string, attempts = 0) => {
      const index = lines.findIndex((line) => line.id === 'proposal-' + id);
      if (index < 0) return;
      clearTimeout(retryScroll.current);
      target.current = { id, attempts };
      list.current?.scrollToIndex({ index, viewPosition: 0.5 });
    },
    [lines]
  );
  useEffect(() => {
    if (
      proposalId &&
      lines.some((line) => line.id === 'proposal-' + proposalId)
    ) {
      showCard(proposalId);
      navigation.setParams({ proposalId: undefined });
    }
  }, [proposalId, showCard, lines, navigation]);
  useEffect(() => () => clearTimeout(retryScroll.current), []);
  const alerts = writable ? row.alerts.filter((a) => a.kind !== 'ok') : [];
  const excluded = leftOut.filter(
    (a) => !alerts.some((alert) => alert.account === a)
  );
  const needsFunds = writable && balance && BigInt(balance.amount) === 0n;
  const empty =
    writable &&
    !row.proposals.length &&
    !row.localProposals.length &&
    !row.messages.length &&
    !row.outgoing.length &&
    !row.unreadable.length;
  const renderLine = ({
    item,
  }: {
    item: ReturnType<typeof groupTimeline>[number];
  }) => {
    switch (item.kind) {
      case 'proposal':
        return (
          row && (
            <ProposalCard
              row={row}
              state={item.state}
              address={address}
              name={name}
              approvalReason={approvalReason}
              balance={balance}
            />
          )
        );
      case 'message': {
        const own = item.message.direction === 'sent';
        return (
          <MessageBubble
            message={item.message}
            isOwn={own}
            senderAddress={own ? undefined : item.sender}
            senderName={own ? 'You' : name(item.sender)}
            canRetry={
              writable &&
              sender === 'ready' &&
              typeof fee === 'bigint' &&
              !sending
            }
            onRetry={(m) => void send(m.content, m.id)}
          />
        );
      }
      case 'changed': {
        const { added, removed, threshold, size } = item.change;
        const updates = [
          added.length && `${added.map((a) => name(a)).join(', ')} joined`,
          removed.length && `${removed.map((a) => name(a)).join(', ')} left`,
        ]
          .filter(Boolean)
          .join(', ');
        return (
          <GroupSystemLine>{`Members changed${updates ? ': ' + updates : ''}. ${threshold} of ${size} must approve.`}</GroupSystemLine>
        );
      }
      case 'created':
        return (
          <GroupSystemLine>{`${name(item.sender)} created the group`}</GroupSystemLine>
        );
      case 'joined':
        return (
          <GroupSystemLine>{`${name(item.sender)} joined`}</GroupSystemLine>
        );
      case 'updated':
        return (
          <GroupSystemLine>{`${name(item.sender)} updated the group's key.`}</GroupSystemLine>
        );
      case 'unknown':
        return <GroupSystemLine>Update the app to see this.</GroupSystemLine>;
      case 'unreadable':
        return (
          <GroupSystemLine>{`${item.count} ${item.count === 1 ? 'message' : 'messages'} can't be read on this device.`}</GroupSystemLine>
        );
    }
  };
  return (
    <>
      <UniversalHeader
        leading={<GroupAvatar address={group} size={40} />}
        title={row?.name ?? 'Group chat'}
        subtitle={
          row?.members
            ? `${row.members.length} people${balance ? ' · ' + voi(balance.amount) : ''}`
            : undefined
        }
        showBackButton
        showAccountSelector={false}
        onBackPress={() => navigation.goBack()}
        rightAction={
          (row?.members || restriction) && (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Group info"
              onPress={() =>
                navigation.navigate('GroupInfo', { groupAddress: group })
              }
            >
              <GlassSurface level={1} style={styles.info}>
                <Ionicons
                  name="information-circle-outline"
                  size={24}
                  color={theme.colors.text}
                />
              </GlassSurface>
            </TouchableOpacity>
          )
        }
      />
      {!row ? (
        <GroupSystemLine>Setting up the group...</GroupSystemLine>
      ) : !row.members && !restriction ? (
        finished ? (
          <View style={[styles.empty, tabBar.aboveBar]}>
            <GroupSystemLine>
              Check your connection and try again.
            </GroupSystemLine>
            <GlassButton label="Retry" onPress={retry} />
          </View>
        ) : (
          <GroupSystemLine>Loading...</GroupSystemLine>
        )
      ) : (
        <>
          {writable && (
            <ScrollView
              style={styles.banners}
              contentContainerStyle={styles.bannerContent}
            >
              {alerts.map((alert) => (
                <MemberAlertBanner
                  key={alert.account}
                  group={group}
                  name={name(alert.account)}
                  alert={alert}
                  showCard={showCard}
                />
              ))}
              {needsFunds && (
                <GlassSurface level={2} style={styles.fundingContent}>
                  <Ionicons
                    name="wallet-outline"
                    size={20}
                    color={theme.colors.warning}
                  />
                  <Text style={[styles.warning, styles.fundingText]}>
                    Add funds to this group to send from it. Every member can
                    see its address in Group info.
                  </Text>
                  <GroupAddFundsButton group={group} />
                </GlassSurface>
              )}
              <ChatKeyBanner
                sender={sender}
                recipient="ready"
                contactName=""
                onRetry={refresh}
                onEnable={registration.start}
                isEnabling={registration.isBusy}
                onUpdate={() =>
                  navigation.navigate('MessagesInbox', undefined, { pop: true })
                }
              />

              {excluded.map((a) => (
                <GlassSurface level={2} key={a} style={styles.fundingContent}>
                  <Ionicons
                    name="warning-outline"
                    size={20}
                    color={theme.colors.warning}
                  />
                  <MemberText style={[styles.warning, styles.fundingText]}>
                    {name(a)} changed keys and hasn&apos;t updated chat yet.
                    They can&apos;t read new messages until they do.
                  </MemberText>
                </GlassSurface>
              ))}
            </ScrollView>
          )}
          <KeyboardAvoidingView
            style={styles.fill}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            // Measured from its parent, which starts below the top inset; the
            // keyboard is measured from the top of the screen.
            keyboardVerticalOffset={safeTop}
          >
            <FlatList
              ref={list}
              onScrollToIndexFailed={({ index, averageItemLength }) => {
                list.current?.scrollToOffset({
                  offset: index * averageItemLength,
                  animated: false,
                });
                clearTimeout(retryScroll.current);
                retryScroll.current = setTimeout(() => {
                  if (target.current && target.current.attempts < 5)
                    showCard(target.current.id, target.current.attempts + 1);
                }, 250);
              }}
              inverted
              data={lines}
              keyExtractor={(item) => item.id}
              renderItem={renderLine}
              maintainVisibleContentPosition={position}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.content}
              ListFooterComponent={
                <>
                  {row.olderDropped ? (
                    <GroupSystemLine>
                      Older messages aren&apos;t kept on this device.
                    </GroupSystemLine>
                  ) : undefined}
                  {writable && sender === 'ready' && <EncryptedMessages />}
                </>
              }
              ListHeaderComponent={
                empty ? (
                  <View style={styles.empty}>
                    <Ionicons
                      name="chatbubble-ellipses-outline"
                      size={48}
                      color={theme.colors.textMuted}
                    />
                    <Text style={styles.title}>No messages yet</Text>
                    <GroupSystemLine>Say hello to the group.</GroupSystemLine>
                  </View>
                ) : undefined
              }
            />
            {restriction ? (
              <ScrollView
                style={styles.banners}
                contentContainerStyle={styles.bannerContent}
              >
                <Text style={styles.warning}>{restriction}</Text>
                {row.historyStatus === 'unchecked' && (
                  <GlassButton label="Retry" onPress={retry} />
                )}
              </ScrollView>
            ) : (
              writable && (
                <MessageInput
                  limit={limit}
                  fee={fee}
                  feeNote={feeNote}
                  onRetryFee={sender === 'ready' ? refresh : undefined}
                  disabled={sender !== 'ready'}
                  isSending={sending}
                  onSend={send}
                  onInfoPress={() => setShowInfo(true)}
                />
              )
            )}
            <TabBarKeyboardSpacer />
          </KeyboardAvoidingView>
          <MessagingInfoModal
            group
            visible={showInfo}
            onClose={() => setShowInfo(false)}
          />
        </>
      )}
    </>
  );
}
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    content: { paddingTop: theme.spacing.xs, paddingBottom: theme.spacing.md },
    info: {
      borderRadius: theme.borderRadius.pill,
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    banners: { flexGrow: 0, maxHeight: '35%' },
    bannerContent: {
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
    },
    fundingContent: {
      borderRadius: theme.borderRadius.lg,
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.xs,
    },
    fundingText: { color: theme.colors.warning, flexBasis: 180, flexGrow: 1 },
    warning: { ...theme.typography.bodySmall, color: theme.colors.text },
    empty: { alignItems: 'center', padding: theme.spacing.xl },
    title: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginTop: theme.spacing.md,
    },
  });
