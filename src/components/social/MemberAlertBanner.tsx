import { spokenNames } from '@/utils/friendLabel';
import { MemberText } from '@/components/social/MemberText';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Ionicons } from '@/components/common/Ionicons';
import React from 'react';
import { View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { GlassButton } from '@/components/common/GlassButton';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { MemberAlert } from '@/services/messaging/groups/members';
import type { GroupNavigation } from '@/screens/social/GroupRoute';
import { groupStyles } from './GroupDetails';

interface Props {
  alert: MemberAlert;
  group: string;
  name: string;
  showCard?: (id: string) => void;
}

export function MemberAlertBanner({ alert, group, name, showCard }: Props) {
  const navigation = useNavigation<GroupNavigation>();
  const styles = useThemedStyles(groupStyles);
  const { account, kind, proposalId } = alert;
  if (kind === 'ok') return null;
  const warning = `Until the group updates, ${name}'s old key can still approve.`;
  const copy = proposalId
    ? `A change for ${name}'s new key is waiting for approval.`
    : {
        self: 'You changed keys. Ask a member to update the group so you can approve again.',
        changed: `${name} changed keys. ${warning}`,
        cantApprove: `${name}'s account now uses a key that can't approve in groups yet. ${warning}`,
        noChatKey: `${name} changed keys and hasn't updated chat yet. ${warning}`,
      }[kind];
  const open = () => {
    if (proposalId) {
      if (showCard) showCard(proposalId);
      else
        navigation.navigate(
          'GroupChat',
          { groupAddress: group, proposalId },
          { pop: true }
        );
    } else
      navigation.navigate('GroupChange', {
        groupAddress: group,
        ...(kind === 'changed' ? { update: account } : { remove: account }),
      });
  };
  return (
    <GlassSurface level={2} noBlur style={styles.banner}>
      <View style={styles.row}>
        <Ionicons
          name="warning-outline"
          size={20}
          color={styles.bannerText.color}
        />
        <MemberText accessibilityLiveRegion="polite" style={styles.bannerText}>
          {copy}
        </MemberText>
      </View>
      {(proposalId || kind !== 'self') && (
        <GlassButton
          accessibilityLabel={
            !proposalId && kind !== 'changed'
              ? 'Remove ' + spokenNames(name)
              : undefined
          }
          label={
            proposalId
              ? 'View change'
              : kind === 'changed'
                ? 'Update group'
                : `Remove ${name}`
          }
          onPress={open}
        />
      )}
    </GlassSurface>
  );
}
