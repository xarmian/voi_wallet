import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassSurface } from '@/components/common/GlassSurface';
import WholeWordText from '@/components/common/WholeWordText';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useCallback, useState } from 'react';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { GroupAddFundsButton } from './GroupAddFundsButton';
import {
  approvalCopy,
  balanceReason,
  useChangeFee,
  useApprovalReason,
  useGroupBalance,
  voi,
} from './useGroupProposals';
import { Alert, View, Text } from 'react-native';
import { ThemedSwitch } from '@/components/common/ThemedSwitch';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import UniversalHeader from '@/components/common/UniversalHeader';
import { GlassButton } from '@/components/common/GlassButton';
import {
  GroupAddress,
  GroupDetails,
  groupStyles,
} from '@/components/social/GroupDetails';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useGroupInfo, useGroupsStore } from '@/store/groupsStore';
import { MemberAlertBanner } from '@/components/social/MemberAlertBanner';
import { groupRestriction } from '@/store/groupsDisplay';
import { useMemberNames } from './useMemberNames';
import {
  GroupRoute,
  useGroupRead,
  useGroupAction,
  type GroupNavigation,
  type GroupProps,
} from './GroupRoute';

export default function GroupInfoScreen() {
  return <GroupRoute title="Group info" screen={GroupInfo} />;
}
function GroupInfo({ group, address, ready }: GroupProps) {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(groupStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation = useNavigation<GroupNavigation>();
  const data = useGroupInfo(group);
  const reason = useApprovalReason(data, address, ready);
  const { balance, failed, retry: retryBalance } = useGroupBalance(data, ready);
  const { finished, retry } = useGroupRead(group, ready);
  const run = useGroupAction(address);
  const name = useMemberNames(
    ready && data
      ? [data.creator, ...(data.members?.map((m) => m.account) ?? [])]
      : []
  );
  const restriction = groupRestriction(data);
  const writable =
    ready && data?.membership === 'member' && data.historyStatus === 'ok';
  const { fee, retryFee } = useChangeFee(writable);
  const funding = failed
    ? "Couldn't read the group balance."
    : balanceReason(balance, fee);
  const alerts = writable ? data.alerts.filter((a) => a.kind !== 'ok') : [];

  const [leftOut, setLeftOut] = useState<string[]>([]);
  const roster = JSON.stringify(data?.members ?? []);
  useFocusEffect(
    useCallback(() => {
      if (!writable || roster === '[]') return;
      let active = true;

      void useGroupsStore
        .getState()
        .quote(group)
        .then(
          (quote) => {
            if (active) setLeftOut(quote.leftOut);
          },
          () => {
            if (active) setLeftOut([]);
          }
        );
      return () => {
        active = false;
      };
    }, [group, writable, roster])
  );
  return (
    <>
      <UniversalHeader
        scrollY={scrollY}
        title="Group info"
        showBackButton
        showAccountSelector={false}
        onBackPress={() => navigation.goBack()}
      />
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={tabBar.content(styles.content)}
      >
        {restriction && <Text style={styles.warning}>{restriction}</Text>}
        {data?.historyStatus === 'unchecked' && (
          <GlassButton label="Retry" onPress={retry} />
        )}
        {data?.members && data.name ? (
          <>
            <GroupDetails
              data={data}
              title={data.name}
              actions={
                <>
                  <WholeWordText style={styles.amount}>
                    {balance ? voi(balance.amount) : 'Balance unavailable'}
                  </WholeWordText>
                  {writable && (
                    <View
                      style={reason ? styles.stackedActions : styles.actions}
                    >
                      <GlassButton
                        label="Propose payment"
                        disabled={!!reason}
                        onPress={() =>
                          navigation.navigate('GroupPropose', {
                            groupAddress: group,
                          })
                        }
                      />
                      {reason && (
                        <Text style={styles.muted}>{approvalCopy[reason]}</Text>
                      )}
                      <GroupAddFundsButton group={group} />
                    </View>
                  )}
                  {(failed || fee === null) && (
                    <GlassButton
                      label="Retry balance"
                      variant="secondary"
                      onPress={() => {
                        retryBalance();
                        retryFee();
                      }}
                    />
                  )}
                </>
              }
              subtitle={
                data.createdAt !== undefined
                  ? `Created by ${name(data.creator)} on ${new Date(data.createdAt).toLocaleDateString()}`
                  : undefined
              }
              address={address}
              name={name}
              status={(account) => {
                if (alerts.some((a) => a.account === account))
                  return 'Changed keys';
                if (writable && leftOut.includes(account))
                  return "Changed keys and hasn't updated chat yet";
                const added = data.changes.findLast((c) =>
                  c.added.includes(account)
                );
                const joined = data.joins.some(
                  (j) =>
                    j.sender === account &&
                    (!added ||
                      j.round > added.round ||
                      (j.round === added.round && j.intra > added.intra))
                );
                return account === address ||
                  (!added && data.creator === account) ||
                  joined
                  ? undefined
                  : 'Invited';
              }}
              notice={(account) => {
                const alert = alerts.find((a) => a.account === account);
                return (
                  alert && (
                    <MemberAlertBanner
                      group={group}
                      name={name(account)}
                      alert={alert}
                    />
                  )
                );
              }}
              onPress={(account) =>
                navigation.navigate('Chat', {
                  friendAddress: account,
                  friendEnvoiName: name(account, { network: true, bare: true }),
                })
              }
            >
              <GroupAddress group={group} />
            </GroupDetails>
            <GlassButton
              label="Change members"
              disabled={!writable || !!reason || !!funding || failed}
              onPress={() =>
                navigation.navigate('GroupChange', { groupAddress: group })
              }
            />
            {writable && !reason && funding && (
              <Text style={styles.muted}>{funding}</Text>
            )}
            {data.record && (
              <GlassButton
                label="Export group record"
                variant="secondary"
                onPress={() => {
                  const record = data.record!;
                  Alert.alert(
                    'Export group record',
                    "Anyone with this file and enough members' keys can move the group's funds using a compatible wallet. If members changed, the file names the current approvers.",
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Export',
                        onPress: () =>
                          void run(async () => {
                            if (!(await Sharing.isAvailableAsync())) {
                              Alert.alert(
                                'Sharing is unavailable on this device.'
                              );
                              return;
                            }
                            const file = new File(Paths.cache, record.fileName);
                            file.write(JSON.stringify(record.record, null, 2));
                            try {
                              await Sharing.shareAsync(file.uri, {
                                mimeType: 'application/json',
                                dialogTitle: 'Export group record',
                                UTI: 'public.json',
                              });
                            } finally {
                              if (file.exists) file.delete();
                            }
                          }),
                      },
                    ]
                  );
                }}
              />
            )}
            {data.membership !== 'removed' && (
              <GlassSurface level={2} style={[styles.section, styles.row]}>
                <Text style={[styles.name, styles.expand]}>Notifications</Text>
                <ThemedSwitch
                  accessibilityRole="switch"
                  accessibilityLabel="Notifications"
                  value={!data.muted}
                  hitSlop={8}
                  onValueChange={(on) =>
                    void run(() =>
                      useGroupsStore.getState().setMuted(group, !on)
                    )
                  }
                />
              </GlassSurface>
            )}
            <GlassButton
              variant="secondary"
              size="lg"
              label={data.hidden ? 'Unhide group' : 'Hide group'}
              onPress={() =>
                void run(
                  () =>
                    data.hidden
                      ? useGroupsStore.getState().unhide(group)
                      : useGroupsStore.getState().hide(group),
                  () =>
                    navigation.navigate('MessagesInbox', undefined, {
                      pop: true,
                    })
                )
              }
            />
            <Text style={styles.warning}>
              Approvals can&apos;t be taken back. Anyone in the group can see
              proposals and who approved.
            </Text>
          </>
        ) : restriction ? (
          <>
            <GroupAddress group={group} />
            <GlassButton label="Change members" disabled onPress={() => {}} />
          </>
        ) : finished ? (
          <>
            <Text style={styles.muted}>
              Check your connection and try again.
            </Text>
            <GlassButton label="Retry" onPress={retry} />
          </>
        ) : (
          <Text style={styles.muted}>Loading...</Text>
        )}
      </Animated.ScrollView>
    </>
  );
}
