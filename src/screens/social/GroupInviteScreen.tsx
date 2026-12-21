import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { alertNames, spokenNames } from '@/utils/friendLabel';
import { MemberText } from '@/components/social/MemberText';
import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useCallback, useRef, useState } from 'react';
import { Alert, Text, TouchableOpacity } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { GroupDetails, groupStyles } from '@/components/social/GroupDetails';
import { formatMessageFee } from '@/components/social/messageFee';
import { GlassButton } from '@/components/common/GlassButton';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import {
  useGroupInvite,
  useGroupsStore,
  useGroupThread,
} from '@/store/groupsStore';
import { useNetworkFriends } from '@/store/friendsStore';
import { useAccounts } from '@/store/walletStore';
import { MessageFeeChangedError } from '@/services/messaging/types';
import { useMemberNames } from './useMemberNames';
import {
  GroupRoute,
  holdPoll,
  statedReason,
  useGroupAction,
  type GroupNavigation,
  type GroupProps,
} from './GroupRoute';

type Check = Awaited<
  ReturnType<ReturnType<typeof useGroupsStore.getState>['openInvite']>
>;
function explanation(
  result: Check,
  creator: string,
  name: (account: string) => string
) {
  if (result.kind === 'retry')
    return "Couldn't check this invite. Check your connection and try again.";
  if (result.kind === 'rejected') {
    switch (result.reason) {
      case 'creator-changed':
        return `${creator}'s signing key has changed since this invite, so it can't be confirmed. Ask ${creator} to create the group again.`;
      case 'own-changed':
        return `Your account's signing key has changed since this invite, so it can't approve for this group. Ask ${creator} to create it again.`;
      case 'unproven':
        if (result.account)
          return `This group lists a key for ${name(result.account)} that isn't theirs, so you can't join it.`;
    }
  }
  return "This invite can't be opened on this device. It was made for a chat key that isn't here.";
}
export default function GroupInviteScreen() {
  return <GroupRoute title="Group invite" screen={GroupInvite} />;
}
function GroupInvite({ group, address, ready }: GroupProps) {
  const tabBar = useTabBarLayout();
  const navigation = useNavigation<GroupNavigation>();
  const styles = useThemedStyles(groupStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const invite = useGroupInvite(group);
  const joined = !!useGroupThread(group);
  const run = useGroupAction(address);
  const friends = useNetworkFriends(messagingNetworkId());
  const accounts = useAccounts();
  const [answer, setAnswer] = useState<{ attempt: number; result: Check }>();
  const [attempt, setAttempt] = useState(0);
  const check = answer?.attempt === attempt ? answer.result : undefined;
  const busy = useRef(false);
  const focused = useRef(false);
  const retry = () => setAttempt((n) => n + 1);
  const name = useMemberNames(
    ready
      ? [
          ...(invite ? [invite.creator, invite.inviter ?? invite.creator] : []),
          ...(invite?.members ?? []).map((m) => m.account),
          ...(check?.kind === 'rejected' && check.account
            ? [check.account]
            : []),
        ]
      : []
  );
  const creator = invite ? name(invite.creator) : '';
  const unknown =
    invite &&
    !friends.some((f) => f.address === invite.creator) &&
    !accounts.some((a) => a.address === invite.creator);
  const waiting = !!invite?.waiting;
  const [loaded, setLoaded] = useState<number>();
  useFocusEffect(
    useCallback(() => {
      if (!ready) return;
      if (joined) {
        navigation.replace('GroupChat', { groupAddress: group });
        return;
      }
      const store = useGroupsStore.getState();
      const release = holdPoll('inbox', store.stopInbox);
      let active = true;
      const done = () => {
        if (active) setLoaded(attempt);
      };
      void store.startInbox(address).then(done, done);
      return () => {
        active = false;
        release();
      };
    }, [address, group, ready, attempt, joined, navigation])
  );

  const inviteAvailable = !!invite;
  const canCheck =
    ready && !joined && !waiting && (inviteAvailable || loaded === attempt);
  useFocusEffect(
    useCallback(() => {
      if (!canCheck) return;
      let active = true;
      focused.current = true;
      setAnswer(undefined);
      void useGroupsStore
        .getState()
        .openInvite(group)
        .then(
          (result) => {
            if (active) setAnswer({ attempt, result });
          },
          () => {
            if (active)
              setAnswer({
                attempt,
                result: { kind: 'retry', account: address },
              });
          }
        );
      return () => {
        active = false;
        focused.current = false;
      };
    }, [canCheck, group, address, attempt])
  );
  const leave = () => navigation.goBack();
  const join = async () => {
    if (
      !invite ||
      check?.kind !== 'allowed' ||
      busy.current ||
      !focused.current ||
      waiting
    )
      return;
    busy.current = true;
    try {
      await useGroupsStore.getState().join(group, check.fee);
    } catch (error) {
      if (!focused.current || useGroupsStore.getState().account !== address)
        return;
      if (error instanceof MessageFeeChangedError) {
        setAnswer({ attempt, result: { ...check, fee: error.fee } });
        Alert.alert(
          'Message Fee Changed',
          `Joining costs ${formatMessageFee(error.fee)}.`
        );
      } else {
        Alert.alert(
          'Group invite',
          statedReason(error) ??
            "Couldn't check this invite. Check your connection and try again."
        );
        retry();
      }
    } finally {
      busy.current = false;
    }
  };
  const block = () => {
    if (!invite) return;
    Alert.alert(
      `Block ${alertNames(creator)}?`,
      "You won't see group invites from this account again. They aren't told, and you can still message each other.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: () =>
            void run(
              () => useGroupsStore.getState().block(invite.creator),
              leave
            ),
        },
      ]
    );
  };
  return (
    <>
      <UniversalHeader
        scrollY={scrollY}
        title="Group invite"
        showBackButton
        showAccountSelector={false}
        onBackPress={leave}
      />
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={tabBar.content(styles.content)}
      >
        {invite && (
          <GroupDetails
            data={invite}
            address={address}
            name={name}
            title={
              invite.inviter && invite.name && invite.members
                ? `${name(invite.inviter)} added you to ${invite.name} (${invite.threshold} of ${invite.members.length} approve)`
                : `${creator} invited you to ${invite.name ?? 'a group'}`
            }
            status={(account) =>
              check?.kind === 'allowed' && check.changed.includes(account)
                ? 'Changed signing key'
                : undefined
            }
          >
            {unknown && (
              <Text style={styles.warning}>
                You don&apos;t know this account. Check who it is before you
                join.
              </Text>
            )}
          </GroupDetails>
        )}
        {waiting ? (
          <Text style={styles.center}>Waiting for confirmation</Text>
        ) : check?.kind === 'allowed' && invite?.members ? (
          <GlassSurface level={2} style={[styles.section, styles.actions]}>
            <Text
              style={styles.joinCost}
            >{`If you join, your account's key is one of the ${invite.members.length} that can approve for this group. Joining costs ${formatMessageFee(check.fee)}.`}</Text>
            <GlassButton
              label={invite.joining ? 'Joining...' : 'Join'}
              size="lg"
              accessibilityHint={`Joining costs ${formatMessageFee(check.fee)}.`}
              disabled={invite.joining}
              onPress={() => void join()}
            />
          </GlassSurface>
        ) : check && check.kind !== 'allowed' ? (
          <>
            <MemberText style={styles.warning}>
              {explanation(check, creator, name)}
            </MemberText>
            {check.kind === 'retry' && (
              <GlassButton label="Retry" onPress={retry} />
            )}
          </>
        ) : (
          <Text style={styles.muted}>Loading...</Text>
        )}
        {invite && !invite.joining && !waiting && (
          <>
            {invite.section !== 'ignored' && (
              <GlassButton
                variant="secondary"
                size="lg"
                label="Ignore"
                onPress={() =>
                  void run(() => useGroupsStore.getState().ignore(group), leave)
                }
              />
            )}
            <TouchableOpacity
              style={[styles.block, styles.blockButton]}
              accessibilityRole="button"
              accessibilityLabel={`Block ${spokenNames(creator)}`}
              onPress={block}
            >
              <Text style={styles.danger}>Block {creator}</Text>
            </TouchableOpacity>
          </>
        )}
      </Animated.ScrollView>
    </>
  );
}
