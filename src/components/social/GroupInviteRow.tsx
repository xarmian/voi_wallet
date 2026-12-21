import { spokenNames } from '@/utils/friendLabel';
import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import {
  SocialListRow,
  type RowPosition,
} from '@/components/social/SocialListRow';

import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { GroupInvite } from '@/store/groupsStore';
import { GroupAvatar } from './GroupAvatar';
import { groupRowStyles } from './GroupRow';

export function GroupInviteRow({
  invite,
  position,
  creator,
  onOpen,
}: {
  invite: GroupInvite;
  position?: RowPosition;
  creator: string;
  onOpen: () => void;
}) {
  const { theme } = useTheme();
  const styles = useThemedStyles(groupRowStyles);
  const title = `${creator} invited you to ${invite.name ?? 'a group'}`;
  const count = invite.members ? `${invite.members.length} people` : undefined;
  const ignored = invite.section === 'ignored' ? 'Ignored' : undefined;
  return (
    <SocialListRow {...position}>
      <TouchableOpacity
        style={styles.row}
        accessibilityRole="button"
        accessibilityLabel={[
          title.replace(creator, () => spokenNames(creator)),
          count,
          ignored,
        ]
          .filter(Boolean)
          .join(', ')}
        onPress={onOpen}
      >
        <GroupAvatar address={invite.group} />
        <View style={styles.content}>
          <Text
            style={[styles.link, { fontSize: theme.typography.body.fontSize }]}
          >
            {title}
          </Text>
          {count && <Text style={styles.preview}>{count}</Text>}
          {ignored && <Text style={styles.time}>{ignored}</Text>}
        </View>
      </TouchableOpacity>
    </SocialListRow>
  );
}
