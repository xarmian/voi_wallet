import { SocialRowButton } from '@/components/social/SocialListRow';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GlassSurface } from '@/components/common/GlassSurface';

import { GlassButton } from '@/components/common/GlassButton';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { OwnChatKeyStatus } from '@/services/messaging/types';

interface ChatKeyNotice {
  title: string;
  /** What the user should know, in order. */
  lines: string[];
  action: 'update' | 'check';
}

/**
 * What an account with a registered chat key is told about it, or null when
 * nothing has to be done or the status isn't known.
 */
export function chatKeyNotice(
  status: OwnChatKeyStatus | undefined
): ChatKeyNotice | null {
  if (!status || status.kind === 'none') return null;
  if (status.kind === 'waiting')
    return { title: 'Waiting for confirmation', lines: [], action: 'check' };

  const { kind, isReadable, isRekeyed, authChanged } = status;
  if (kind === 'current' && isReadable) return null;

  const [title, text] = !isReadable
    ? [
        "Your chat key isn't on this device",
        "You can't send messages here until you update it.",
      ]
    : kind === 'out-of-date'
      ? [
          'Your chat key is out of date',
          "You can't send messages until you update it, and contacts may not be able to write to you.",
        ]
      : [
          'Update your chat key',
          isRekeyed
            ? 'Your current key still works. The new one comes from the key that signs for this account now.'
            : "Your current key still works. The new one can be updated when this account's signing key changes.",
        ];
  const lines = [
    text,
    "Update the app on all your devices first. Older versions can't read messages sent to the new key.",
  ];
  if (kind === 'v1-only' && isRekeyed)
    lines.push('Chat still uses the key from before this account was rekeyed.');
  if (!isReadable)
    lines.push("Messages sent to the old key can't be read on this device.");
  else if (authChanged)
    lines.push(
      'Anyone with the new signing key will be able to read your earlier messages too.'
    );
  return { title, lines, action: 'update' };
}

interface ChatKeyCardProps {
  notice: ChatKeyNotice;
  onUpdate: () => void;
  /** A registration is being prepared or sent. */
  isUpdating: boolean;
  onCheckAgain: () => void;
}

/** The account's own chat key, and the way to update it. */
export function ChatKeyCard({
  notice: { title, lines, action },
  onUpdate,
  isUpdating,
  onCheckAgain,
}: ChatKeyCardProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  return (
    // It is shown inside a list, where a BlurView must not be mounted.
    <GlassSurface
      level={2}
      style={{ borderRadius: theme.borderRadius.xl }}
      noBlur
    >
      <View style={styles.content}>
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {lines.map((line) => (
          <Text key={line} style={styles.text}>
            {line}
          </Text>
        ))}
        {action === 'check' ? (
          <SocialRowButton
            variant="secondary"
            label="Check again"
            onPress={onCheckAgain}
            style={styles.button}
          />
        ) : (
          <GlassButton
            variant="primary"
            label={isUpdating ? 'Preparing...' : 'Update chat key'}
            onPress={onUpdate}
            disabled={isUpdating}
            style={styles.button}
          />
        )}
      </View>
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    content: {
      padding: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    title: {
      fontSize: 16,
      fontWeight: '700',
      color: theme.colors.text,
    },
    text: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.colors.text,
    },
    button: {
      marginTop: theme.spacing.xs,
    },
  });
