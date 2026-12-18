import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { Friend } from '@/types/social';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import AccountAvatar from '@/components/account/AccountAvatar';
import { formatAddress } from '@/utils/address';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useTheme } from '@/contexts/ThemeContext';

interface FriendListItemProps {
  friend: Friend;
  onPress: (friend: Friend) => void;
  showLastInteraction?: boolean;
  showAddress?: boolean;
}

export default function FriendListItem({
  friend,
  onPress,
  showLastInteraction = true,
  showAddress = false,
}: FriendListItemProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();

  const formatLastInteraction = (timestamp?: number): string => {
    if (!timestamp) return 'No recent activity';

    // eslint-disable-next-line react-hooks/purity -- Relative-time formatter for a friend-list row. Reading the wall clock during render is intentional; the label ("5m ago") is coarse and the list re-renders on friend-data updates and screen focus, so any residual staleness until the next render is acceptable for this surface (no ticking clock warranted for a potentially long list).
    const now = Date.now();
    const diff = now - timestamp;

    const seconds = Math.floor(diff / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    const weeks = Math.floor(days / 7);
    const months = Math.floor(days / 30);

    if (seconds < 60) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days < 7) return `${days}d ago`;
    if (weeks < 4) return `${weeks}w ago`;
    return `${months}mo ago`;
  };

  return (
    <GlassSurface level={2} noBlur style={styles.container}>
      <TouchableOpacity
        style={styles.touchable}
        onPress={() => onPress(friend)}
        activeOpacity={0.7}
      >
        <View style={styles.avatarContainer}>
          {friend.avatar ? (
            <Image
              source={{ uri: friend.avatar }}
              style={styles.avatar}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={friend.avatar}
            />
          ) : (
            <AccountAvatar
              address={friend.address}
              size={48}
              useEnvoiAvatar={false}
              fallbackToGenerated={true}
              showActiveIndicator={false}
              showRekeyIndicator={false}
            />
          )}
          {friend.isFavorite && (
            <View style={styles.favoriteBadge}>
              <Ionicons name="star" size={12} color={theme.colors.favorite} />
            </View>
          )}
        </View>

        <View style={styles.content}>
          <View style={styles.header}>
            <Text style={styles.name} numberOfLines={1}>
              {friend.envoiName}
            </Text>
          </View>

          {showAddress && (
            <Text style={styles.addressText}>
              {formatAddress(friend.address)}
            </Text>
          )}

          {friend.bio && (
            <Text style={styles.bio} numberOfLines={1}>
              {friend.bio}
            </Text>
          )}

          {showLastInteraction && (
            <Text style={styles.lastInteraction}>
              {formatLastInteraction(friend.lastInteraction)}
            </Text>
          )}
        </View>

        <Ionicons
          name="chevron-forward"
          size={20}
          color={theme.colors.textSecondary}
        />
      </TouchableOpacity>
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      borderRadius: theme.borderRadius.xl,
      marginBottom: theme.spacing.sm,
    },
    touchable: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.md,
    },
    avatarContainer: {
      position: 'relative',
      marginRight: theme.spacing.md,
    },
    avatar: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: theme.colors.surfaceElevated,
    },
    favoriteBadge: {
      position: 'absolute',
      top: -2,
      right: -2,
      width: 18,
      height: 18,
      borderRadius: 9,
      backgroundColor: theme.colors.surfaceElevated,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
    },
    content: {
      flex: 1,
      justifyContent: 'center',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 2,
    },
    name: {
      ...theme.typography.body,
      fontWeight: '600',
      color: theme.colors.text,
      flex: 1,
    },
    bio: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      marginBottom: 2,
    },
    lastInteraction: {
      fontSize: 12,
      color: theme.colors.textSecondary,
    },
    addressText: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
    },
  });
