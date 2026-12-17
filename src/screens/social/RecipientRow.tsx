import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { Theme } from '@/constants/themes';
import { safeDappText } from '@/utils/dappText';
import { formatAddress } from '@/utils/address';
import AccountAvatar from '@/components/account/AccountAvatar';
import { GlassSurface } from '@/components/common/GlassSurface';
import {
  SocialListRow,
  type RowPosition,
} from '@/components/social/SocialListRow';

import { useTheme } from '@/contexts/ThemeContext';
import type { RecipientOption, useRecipientSearch } from './useRecipientSearch';

export function RecipientSearchField({
  search,
  autoFocus = false,
}: {
  search: ReturnType<typeof useRecipientSearch>;
  autoFocus?: boolean;
}) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { searchQuery, setSearchQuery, isLoading } = search;
  return (
    <GlassSurface level={1} style={styles.inputContainer}>
      <Text style={styles.inputLabel}>To:</Text>
      <TextInput
        style={styles.input}
        placeholder="Address or Envoi name"
        placeholderTextColor={theme.colors.textMuted}
        value={searchQuery}
        onChangeText={setSearchQuery}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={autoFocus}
        accessibilityLabel="Address or Envoi name"
      />
      {isLoading && (
        <ActivityIndicator size="small" color={theme.colors.primary} />
      )}
      {searchQuery.length > 0 && !isLoading && (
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
    </GlassSurface>
  );
}
export function RecipientRow({
  recipient,
  disabled,
  onPress,
  status,
  reason,
  group = false,
  first,
  last,
}: {
  recipient: RecipientOption;
  disabled: boolean;
  onPress: () => void;
  status?: 'Checking' | 'Ready';
  reason?: string;
  group?: boolean;
} & RowPosition) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const label = group ? safeDappText(recipient.name) : recipient.name;
  const name = label || formatAddress(recipient.address);
  return (
    <SocialListRow first={first} last={last}>
      <TouchableOpacity
        style={styles.recipientTouchable}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={[
          name,
          label && formatAddress(recipient.address),
          recipient.isFriend && 'Friend',
          reason ?? status,
        ]
          .filter(Boolean)
          .join(', ')}
        accessibilityState={{ disabled, selected: !!status || !!reason }}
        onPress={onPress}
        activeOpacity={0.7}
      >
        <View style={styles.avatarContainer}>
          {recipient.avatar ? (
            <Image
              source={{ uri: recipient.avatar }}
              style={styles.avatar}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={recipient.avatar}
            />
          ) : (
            <AccountAvatar
              address={recipient.address}
              size={44}
              useEnvoiAvatar={false}
              fallbackToGenerated
              showActiveIndicator={false}
              showRekeyIndicator={false}
            />
          )}
        </View>

        <View style={styles.recipientInfo}>
          <Text
            style={styles.recipientName}
            numberOfLines={group ? undefined : 1}
          >
            {name}
          </Text>
          {label && (
            <Text
              style={styles.recipientAddress}
              numberOfLines={group ? undefined : 1}
            >
              {formatAddress(recipient.address)}
            </Text>
          )}
        </View>

        {recipient.isFriend && (
          <View
            style={[
              styles.friendBadge,
              { backgroundColor: theme.colors.primary + '20' },
            ]}
          >
            <Text
              style={[
                styles.friendBadgeText,
                { color: theme.colors.primaryDark },
              ]}
            >
              Friend
            </Text>
          </View>
        )}

        {status === 'Checking' ? (
          <ActivityIndicator color={theme.colors.primary} />
        ) : (
          <Ionicons
            name={
              reason
                ? 'alert-circle-outline'
                : status === 'Ready'
                  ? 'checkmark-circle'
                  : group
                    ? 'add-circle-outline'
                    : 'chevron-forward'
            }
            size={group ? 24 : 20}
            color={
              reason
                ? theme.colors.error
                : group
                  ? theme.colors.primary
                  : theme.colors.textMuted
            }
          />
        )}
      </TouchableOpacity>
      {reason && <Text style={styles.reason}>{reason}</Text>}
    </SocialListRow>
  );
}
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    reason: {
      ...theme.typography.bodySmall,
      color: theme.colors.text,
      paddingHorizontal: theme.spacing.md,
      paddingBottom: theme.spacing.md,
    },
    inputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.xs,
      gap: theme.spacing.sm,
      margin: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
    },
    inputLabel: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.textMuted,
    },
    input: { minHeight: 44, flex: 1, fontSize: 16, color: theme.colors.text },

    recipientTouchable: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.md,
      gap: theme.spacing.md,
    },
    avatarContainer: {
      width: 44,
      height: 44,
    },
    avatar: {
      width: 44,
      height: 44,
      borderRadius: 22,
    },
    recipientInfo: {
      flex: 1,
    },
    recipientName: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    recipientAddress: {
      fontSize: 12,
      color: theme.colors.textMuted,
      marginTop: 2,
    },
    friendBadge: {
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 2,
      borderRadius: theme.borderRadius.sm,
    },
    friendBadgeText: {
      fontSize: 11,
      fontWeight: '600',
    },
  });
