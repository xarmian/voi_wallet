import { spokenNames } from '@/utils/friendLabel';
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import {
  SocialListRow,
  type RowPosition,
} from '@/components/social/SocialListRow';

import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useTheme } from '@/contexts/ThemeContext';
import type { Theme } from '@/constants/themes';
import type { GroupRow as Row } from '@/store/groupsStore';
import { safeDappText } from '@/utils/dappText';
import { GroupAvatar } from './GroupAvatar';
import { SwipeReveal } from './SwipeReveal';

export function GroupRow({
  row,
  position,
  time,
  name,
  onOpen,
  onHide,
}: {
  row: Row;
  position?: RowPosition;
  time: string;
  name: (account: string) => string;
  onOpen: () => void;
  onHide: (confirm: boolean) => void;
}) {
  const styles = useThemedStyles(groupRowStyles);
  const { theme } = useTheme();
  const last = row.messages.at(-1);
  const draft = row.outgoing.at(-1);
  const sender =
    last && (last.direction === 'sent' ? 'You' : name(last.sender));
  const showDraft = draft && (!last || draft.attemptedAt >= last.time);
  const preview = showDraft
    ? `You: ${safeDappText(draft.text)}`
    : last
      ? `${sender}: ${safeDappText(last.text)}`
      : row.members
        ? 'No messages yet'
        : row.failed
          ? "Couldn't load this group"
          : 'Loading...';
  const title = row.name ?? 'Group chat';
  const { hidden, unreadCount } = row;
  const ink = hidden ? theme.colors.buttonText : theme.colors.onError;
  const action = hidden ? 'Unhide' : 'Hide';
  return (
    <ReanimatedSwipeable
      overshootRight={false}
      renderRightActions={(progress) => (
        <SwipeReveal progress={progress}>
          <TouchableOpacity
            style={[
              styles.action,
              {
                backgroundColor: hidden
                  ? theme.colors.primary
                  : theme.colors.error,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`${action} ${title}`}
            onPress={() => onHide(false)}
          >
            <Ionicons
              name={hidden ? 'eye-outline' : 'eye-off-outline'}
              color={ink}
              size={24}
            />
            <Text style={[styles.time, { color: ink }]}>{action}</Text>
          </TouchableOpacity>
        </SwipeReveal>
      )}
    >
      <SocialListRow {...position}>
        <TouchableOpacity
          style={styles.row}
          onPress={onOpen}
          onLongPress={() => onHide(true)}
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${sender && !showDraft ? preview.replace(sender, () => spokenNames(sender)) : preview}, ${unreadCount} unread${time ? ', ' + time : ''}`}
          accessibilityHint="Opens the conversation. Long press for more options"
        >
          <GroupAvatar address={row.group} />
          <View style={styles.content}>
            <View style={styles.line}>
              <Text
                style={[styles.name, unreadCount > 0 && styles.bold]}
                numberOfLines={1}
              >
                {title}
              </Text>
              {hidden && (
                <Ionicons
                  name="eye-off"
                  color={theme.colors.textMuted}
                  size={16}
                />
              )}
              {!!time && (
                <Text numberOfLines={1} style={[styles.time, styles.timestamp]}>
                  {time}
                </Text>
              )}
            </View>
            <View style={styles.line}>
              <Text
                style={[
                  styles.preview,
                  styles.flex,
                  unreadCount > 0 && styles.unread,
                ]}
                numberOfLines={1}
              >
                {preview}
              </Text>
              {unreadCount > 0 && (
                <View style={styles.badge}>
                  <Text style={styles.count}>
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </Text>
                </View>
              )}
            </View>
          </View>
        </TouchableOpacity>
      </SocialListRow>
    </ReanimatedSwipeable>
  );
}
export const groupRowStyles = (theme: Theme) =>
  StyleSheet.create({
    item: {
      marginVertical: theme.spacing.sm,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.md,
      gap: theme.spacing.md,
      minHeight: 44,
    },
    flex: { flex: 1 },
    content: { flex: 1, gap: theme.spacing.xs },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
    name: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    bold: { fontWeight: '700' },
    timestamp: { flexShrink: 1, maxWidth: '50%' },
    time: {
      fontSize: theme.typography.caption.fontSize,
      color: theme.colors.textMuted,
    },
    preview: {
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.textMuted,
    },
    unread: { fontWeight: '500', color: theme.colors.text },
    badge: {
      backgroundColor: theme.colors.primary,
      minWidth: 20,
      minHeight: 20,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.borderRadius.pill,
      justifyContent: 'center',
      alignItems: 'center',
    },
    count: { color: theme.colors.buttonText, fontSize: 11, fontWeight: '700' },
    action: {
      minWidth: 80,
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.spacing.sm,
      borderTopRightRadius: theme.borderRadius.lg,
      borderBottomRightRadius: theme.borderRadius.lg,
    },
    link: {
      ...theme.typography.bodySmall,
      color: theme.colors.text,
      fontWeight: '600',
    },
    control: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
  });
