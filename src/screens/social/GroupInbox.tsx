import { spokenNames } from '@/utils/friendLabel';
import { MemberText } from '@/components/social/MemberText';
import { GlassSurface } from '@/components/common/GlassSurface';
import type { RowPosition } from '@/components/social/SocialListRow';
import React, { useCallback, useState } from 'react';
import { Alert, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { GroupRow, groupRowStyles } from '@/components/social/GroupRow';
import { GroupInviteRow } from '@/components/social/GroupInviteRow';
import { GroupSystemLine } from '@/components/social/GroupSystemLine';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import {
  useGroupsStore,
  useGroupRows,
  useGroupInvites,
  useBlockedGroupSenders,
  useUnknownInviteCount,
  type GroupInvite,
  type GroupRow as Row,
} from '@/store/groupsStore';
import type { MessageThread } from '@/services/messaging/types';
import { holdPoll, useGroupAction, type GroupNavigation } from './GroupRoute';
import { useMemberNames } from './useMemberNames';
import { useMessagingSession } from './useMessagingSession';

type Conversation =
  { kind: 'chat'; thread: MessageThread } | { kind: 'group'; row: Row };
type Entry =
  | Conversation
  | { kind: 'invite'; invite: GroupInvite; more: boolean }
  | { kind: 'invites-toggle' };
function inboxKey(item: Entry) {
  switch (item.kind) {
    case 'chat':
      return item.thread.friendAddress;
    case 'group':
      return 'group-' + item.row.group;
    case 'invite':
      return 'invite-' + item.invite.group;
    case 'invites-toggle':
      return item.kind;
  }
}
const activity = (row: Row) =>
  Math.max(row.latestActivity, row.outgoing.at(-1)?.attemptedAt ?? 0);
const time = (item: Conversation) =>
  item.kind === 'chat' ? item.thread.lastMessageTimestamp : activity(item.row);
function useGroupInbox(
  address: string,
  enabled: boolean,
  hidden: boolean,
  search: string,
  threads: MessageThread[]
) {
  const navigation = useNavigation<GroupNavigation>();
  const { theme } = useTheme();
  const styles = useThemedStyles(groupRowStyles);
  const run = useGroupAction(address);
  const visible = useGroupRows(false);
  const concealed = useGroupRows(true);
  const known = useGroupInvites('known');
  const ignored = useGroupInvites('ignored');
  const unknown = useGroupInvites('unknown');
  const count = useUnknownInviteCount();
  const blocked = useBlockedGroupSenders();
  const more = useGroupsStore((s) => s.moreInvites);
  const [expanded, setExpanded] = useState(false);
  const session = useMessagingSession();
  useFocusEffect(
    useCallback(() => {
      if (!enabled || !address || session === null) return;
      const { startInbox, stopInbox } = useGroupsStore.getState();
      void startInbox(address).catch(() => {});
      return holdPoll('inbox', stopInbox);
    }, [address, enabled, session])
  );
  const rows = hidden ? concealed : visible;
  const invites = hidden ? ignored : known;
  const displayed = [
    ...rows,
    ...invites,
    ...(!hidden && expanded ? unknown : []),
  ];
  const name = useMemberNames(
    enabled
      ? [
          ...displayed.flatMap((item) => [
            item.creator,
            ...(item.members ?? []).map((member) => member.account),
          ]),
          ...(hidden ? blocked : []),
        ]
      : []
  );
  const query = search.trim().toLowerCase();
  const matches = (item: Row | GroupInvite) =>
    !query ||
    item.name?.toLowerCase().includes(query) ||
    item.members?.some((m) => name(m.account).toLowerCase().includes(query)) ||
    name(item.creator).toLowerCase().includes(query);
  const data: Entry[] = [];
  function addInvites(list: GroupInvite[]) {
    const filtered = list.filter(matches);
    filtered.forEach((invite, i) =>
      data.push({
        kind: 'invite',
        invite,
        more: more[invite.section] && i === filtered.length - 1,
      })
    );
  }
  addInvites(invites);
  if (!hidden && count && (!query || (expanded && unknown.some(matches)))) {
    data.push({ kind: 'invites-toggle' });
    if (expanded) addInvites(unknown);
  }
  const chats: Conversation[] = threads.map((thread) => ({
    kind: 'chat',
    thread,
  }));
  for (const row of rows) if (matches(row)) chats.push({ kind: 'group', row });
  data.push(...chats.sort((a, b) => time(b) - time(a)));
  function hide(row: Row, confirm: boolean) {
    const action = row.hidden ? 'Unhide' : 'Hide';
    const apply = () =>
      void run(() =>
        row.hidden
          ? useGroupsStore.getState().unhide(row.group)
          : useGroupsStore.getState().hide(row.group)
      );
    if (!confirm) return apply();
    Alert.alert(
      `${action} group?`,
      `Do you want to ${action.toLowerCase()} this conversation?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: action,
          style: row.hidden ? 'default' : 'destructive',
          onPress: apply,
        },
      ]
    );
  }
  async function reload(unknownOnly: boolean) {
    const store = useGroupsStore.getState();
    if (unknownOnly) await store.openUnknownInvites();
    else await store.refresh({ recheck: true });
    if (useGroupsStore.getState().lastError) throw Error();
  }
  function render(
    item: Exclude<Entry, { kind: 'chat' }>,
    timestamp: (value: number) => string,
    position: RowPosition
  ) {
    switch (item.kind) {
      case 'group':
        return (
          <GroupRow
            position={position}
            row={item.row}
            time={activity(item.row) ? timestamp(activity(item.row)) : ''}
            name={(account) => name(account, { bare: true })}
            onOpen={() =>
              navigation.navigate('GroupChat', { groupAddress: item.row.group })
            }
            onHide={(confirm) => hide(item.row, confirm)}
          />
        );
      case 'invite':
        return (
          <>
            <GroupInviteRow
              position={position}
              invite={item.invite}
              creator={name(item.invite.creator)}
              onOpen={() =>
                navigation.navigate('GroupInvite', {
                  groupAddress: item.invite.group,
                })
              }
            />
            {item.more && (
              <GroupSystemLine>
                Older invites aren&apos;t shown.
              </GroupSystemLine>
            )}
          </>
        );
      case 'invites-toggle': {
        const label = `Invites from people you don't know (${count})`;
        return (
          <GlassSurface
            level={2}
            noBlur
            style={{
              borderRadius: theme.borderRadius.xl,
              marginVertical: theme.spacing.sm,
            }}
          >
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ expanded }}
              style={styles.row}
              onPress={() => {
                setExpanded(!expanded);
                if (!expanded) void run(() => reload(true));
              }}
            >
              <Text style={[styles.link, styles.flex]}>{label}</Text>
              <Ionicons
                name={expanded ? 'chevron-up' : 'chevron-down'}
                size={20}
                color={theme.colors.textMuted}
              />
            </TouchableOpacity>
          </GlassSurface>
        );
      }
    }
  }
  const senders = hidden
    ? blocked.filter((a) => name(a).toLowerCase().includes(query))
    : [];
  const footer = senders.length ? (
    <GlassSurface level={2} noBlur style={styles.item}>
      <Text style={styles.link}>Blocked from inviting you</Text>
      {senders.map((a) => (
        <View key={a} style={styles.line}>
          <MemberText style={styles.name}>{name(a)}</MemberText>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Unblock ${spokenNames(name(a))}`}
            style={styles.control}
            onPress={() => void run(() => useGroupsStore.getState().unblock(a))}
          >
            <Text style={styles.link}>Unblock</Text>
          </TouchableOpacity>
        </View>
      ))}
    </GlassSurface>
  ) : null;
  return {
    data,
    inboxKey,
    render,
    footer,
    hiddenCount: concealed.length + ignored.length + blocked.length,
    refresh: () => run(() => reload(false)),
  };
}

export type InboxData = ReturnType<typeof useGroupInbox>;
export default function GroupInbox({
  address,
  enabled,
  hidden,
  search,
  threads,
  children,
}: {
  address: string;
  enabled: boolean;
  hidden: boolean;
  search: string;
  threads: MessageThread[];
  children: (groups: InboxData) => React.ReactNode;
}) {
  const groups = useGroupInbox(address, enabled, hidden, search, threads);
  return children(groups);
}
