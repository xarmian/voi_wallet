import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { BlurredContainer } from '@/components/common/BlurredContainer';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { GroupInvite } from '@/store/groupsStore';
import { GroupAvatar } from './GroupAvatar';
import { groupRowStyles } from './GroupRow';

export function GroupInviteRow({
  invite,
  creator,
  onOpen,
}: {
  invite: GroupInvite;
  creator: string;
  onOpen: () => void;
}) {
  const { theme } = useTheme();
  const styles = useThemedStyles(groupRowStyles);
  const title = `${creator} invited you to ${invite.name ?? 'a group'}`;
  const count = invite.members ? `${invite.members.length} people` : undefined;
  const ignored = invite.section === 'ignored' ? 'Ignored' : undefined;
  return (
    <BlurredContainer
      style={styles.item}
      borderRadius={theme.borderRadius.lg}
      disableBlur
    >
      <TouchableOpacity
        style={styles.row}
        accessibilityRole="button"
        accessibilityLabel={[title, count, ignored].filter(Boolean).join(', ')}
        onPress={onOpen}
      >
        <GroupAvatar address={invite.group} />
        <View style={styles.content}>
          <Text style={styles.link}>{title}</Text>
          {count && <Text style={styles.preview}>{count}</Text>}
          {ignored && <Text style={styles.time}>{ignored}</Text>}
        </View>
      </TouchableOpacity>
    </BlurredContainer>
  );
}
