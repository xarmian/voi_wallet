import React, { useMemo, useState } from 'react';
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
import { useNavigation } from '@react-navigation/native';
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
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const { top: safeTop } = useSafeAreaInsets();
  const navigation = useNavigation<GroupNavigation>();
  const row = useGroupThread(group);
  const { finished, retry } = useGroupRead(group, ready);
  const { balance } = useGroupBalance(row, ready);
  const approvalReason = useApprovalReason(row, address, ready);
  const name = useMemberNames(
    ready && row?.members
      ? [
          ...row.members.map((m) => m.account),
          ...row.proposals.map((p) => p.view.receiver),
          ...row.localProposals.map((p) => p.view.receiver),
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
  } = useGroupComposer(row, ready, name);
  const lines = useMemo(
    () => (row?.members ? groupTimeline(row, address) : []),
    [row, address]
  );
  const needsFunds = balance && BigInt(balance.amount) === 0n;
  const empty =
    row &&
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
            senderName={own ? 'You' : name(item.sender)}
            canRetry={sender === 'ready' && typeof fee === 'bigint' && !sending}
            onRetry={(m) => void send(m.content, m.id)}
          />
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
          row?.members && (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Group info"
              style={styles.info}
              onPress={() =>
                navigation.navigate('GroupInfo', { groupAddress: group })
              }
            >
              <Ionicons
                name="information-circle-outline"
                size={24}
                color={theme.colors.primary}
              />
            </TouchableOpacity>
          )
        }
      />
      {!row ? (
        <GroupSystemLine>Setting up the group...</GroupSystemLine>
      ) : !row.members ? (
        finished ? (
          <View style={styles.empty}>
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
          {needsFunds && (
            <ScrollView
              style={styles.funding}
              contentContainerStyle={styles.fundingContent}
            >
              <Text style={[styles.warning, styles.fundingText]}>
                Add funds to this group to send from it. Every member can see
                its address in Group info.
              </Text>
              <GroupAddFundsButton group={group} />
            </ScrollView>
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
          {leftOut.length > 0 && (
            <ScrollView
              style={styles.warnings}
              contentContainerStyle={styles.warningContent}
            >
              {leftOut.map((a) => (
                <Text key={a} style={styles.warning}>
                  {name(a)} changed keys and hasn&apos;t updated chat yet. They
                  can&apos;t read new messages until they do.
                </Text>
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
              inverted
              data={lines}
              keyExtractor={(item) => item.id}
              renderItem={renderLine}
              maintainVisibleContentPosition={position}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.content}
              ListFooterComponent={
                row.olderDropped ? (
                  <GroupSystemLine>
                    Older messages aren&apos;t kept on this device.
                  </GroupSystemLine>
                ) : undefined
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
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    funding: { flexGrow: 0, maxHeight: '28%' },
    fundingContent: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.xs,
    },
    fundingText: { flexBasis: 180, flexGrow: 1 },
    warnings: {
      backgroundColor: theme.colors.warningLight,
      maxHeight: '22%',
      flexGrow: 0,
    },
    warningContent: { gap: theme.spacing.sm, padding: theme.spacing.md },
    warning: { ...theme.typography.bodySmall, color: theme.colors.text },
    empty: { alignItems: 'center', padding: theme.spacing.xl },
    title: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginTop: theme.spacing.md,
    },
  });
