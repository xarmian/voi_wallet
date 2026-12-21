import { MemberText } from '@/components/social/MemberText';
import { GlassSurface } from '@/components/common/GlassSurface';
import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';

/** Whether a party's chat key allows a message, or why not. */
export type KeyCheck =
  | 'checking'
  | 'ready'
  | 'none'
  | 'out-of-date'
  | 'unchecked'
  /** No one could say. */
  | 'unavailable'
  /** The sender's only: a registration it sent doesn't show yet. */
  | 'waiting'
  /** The sender's only: this device can't read what is sent to its key. */
  | 'not-here';

interface ChatKeyBannerProps {
  sender: KeyCheck;
  recipient: KeyCheck;
  contactName: string;
  onRetry: () => void;
  onEnable: () => void;
  isEnabling: boolean;
  /** Opens what says what an update means, before one is signed. */
  onUpdate: () => void;
}

/**
 * Why a chat can't send, one reason at a time. The sender's own comes before
 * the contact's, because the user can fix it.
 */
export function ChatKeyBanner({
  sender,
  recipient,
  contactName,
  onRetry,
  onEnable,
  isEnabling,
  onUpdate,
}: ChatKeyBannerProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const problem = sender === 'ready' ? recipient : sender;
  if (problem === 'ready' || problem === 'checking') return null;

  if (
    problem === 'unchecked' ||
    (sender === 'ready' && problem !== 'unavailable')
  ) {
    const owner = sender === 'unchecked' ? 'Your' : `${contactName}'s`;
    return (
      <GlassSurface level={2} style={styles.errorCard}>
        <View style={styles.warning}>
          <Ionicons name="warning" size={16} color={theme.colors.onError} />
          <MemberText style={styles.warningText}>
            {problem === 'unchecked'
              ? `${owner} chat key can't be checked on this device, so messages can't be sent.`
              : problem === 'none'
                ? `${contactName} hasn't enabled encrypted messaging yet`
                : `${contactName} changed keys and hasn't updated chat yet.`}
          </MemberText>
        </View>
      </GlassSurface>
    );
  }

  const { icon, title, text, action, onPress } = {
    unavailable: {
      icon: 'cloud-offline-outline' as const,
      title: "Couldn't Check Messaging",
      text: 'Check your connection and try again.',
      action: 'Retry',
      onPress: onRetry,
    },
    none: {
      icon: 'key-outline' as const,
      title: 'Enable Messaging',
      text: 'Register your key to send and receive messages',
      action: 'Enable',
      onPress: onEnable,
    },
    waiting: {
      icon: 'time-outline' as const,
      title: 'Waiting for confirmation',
      text: 'Your chat key was sent. You can send messages once it is confirmed.',
      action: 'Check again',
      onPress: onRetry,
    },
    'out-of-date': {
      icon: 'key-outline' as const,
      title: 'Your chat key is out of date. Update it to send messages.',
      text: undefined,
      action: 'Update',
      onPress: onUpdate,
    },
    'not-here': {
      icon: 'key-outline' as const,
      title: "Your chat key isn't on this device. Update it to send messages.",
      text: undefined,
      action: 'Update',
      onPress: onUpdate,
    },
  }[problem];
  const isBusy = problem === 'none' && isEnabling;
  return (
    <GlassSurface level={2} style={styles.banner}>
      <View style={styles.content}>
        <Ionicons
          name={icon}
          size={20}
          color={
            icon === 'key-outline'
              ? theme.colors.primary
              : theme.colors.textMuted
          }
        />
        <View style={styles.textContainer}>
          <Text style={styles.title}>{title}</Text>
          {text && <Text style={styles.text}>{text}</Text>}
        </View>
      </View>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={action}
        accessibilityState={{ busy: isBusy }}
        style={styles.button}
        onPress={onPress}
        disabled={isBusy}
      >
        {isBusy ? (
          <ActivityIndicator size="small" color={theme.colors.buttonText} />
        ) : (
          <Text style={styles.buttonText}>{action}</Text>
        )}
      </TouchableOpacity>
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    errorCard: {
      padding: theme.spacing.xs,
      margin: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
    },
    warning: {
      backgroundColor: theme.colors.error,
      borderRadius: theme.borderRadius.md,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      gap: theme.spacing.xs,
    },
    warningText: {
      color: theme.colors.onError,
      flexShrink: 1,
      fontSize: 13,
      fontWeight: '500',
    },
    banner: {
      borderRadius: theme.borderRadius.lg,
      margin: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    content: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      gap: theme.spacing.sm,
    },
    textContainer: {
      flex: 1,
    },
    title: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
    },
    text: {
      fontSize: 12,
      color: theme.colors.textMuted,
    },
    button: {
      backgroundColor: theme.colors.primary,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.sm,
      minWidth: 70,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    buttonText: {
      color: theme.colors.buttonText,
      fontSize: 13,
      fontWeight: '600',
    },
  });
