import React, { useCallback, useState } from 'react';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { GroupAddFundsButton } from './GroupAddFundsButton';
import {
  approvalCopy,
  useApprovalReason,
  useGroupBalance,
  voi,
} from './useGroupProposals';
import { Alert, ScrollView, View, Text, Switch } from 'react-native';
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
import { readAuthAddress } from '@/services/messaging/chatKeyRecords';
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
  const styles = useThemedStyles(groupStyles);
  const navigation = useNavigation<GroupNavigation>();
  const data = useGroupInfo(group);
  const reason = useApprovalReason(data, address, ready);
  const { balance, failed, retry: retryBalance } = useGroupBalance(data, ready);
  const { finished, retry } = useGroupRead(group, ready);
  const run = useGroupAction(address);
  const name = useMemberNames(
    ready ? (data?.members?.map((m) => m.account) ?? []) : []
  );
  const [changed, setChanged] = useState<string[]>([]);
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const roster = JSON.stringify(data?.members ?? []);
  useFocusEffect(
    useCallback(() => {
      if (!ready || roster === '[]') return;
      let active = true;
      const members: NonNullable<typeof data>['members'] = JSON.parse(roster);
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
      void Promise.all(
        (members ?? []).map(async ({ account, signer }) => {
          if (account === address) return [];
          try {
            return (await readAuthAddress(account, { fresh: true })) !== signer
              ? [account]
              : [];
          } catch {
            return [];
          }
        })
      ).then((results) => {
        if (active) setChanged(results.flat());
      });
      return () => {
        active = false;
      };
    }, [address, group, ready, roster])
  );
  return (
    <>
      <UniversalHeader
        title="Group info"
        showBackButton
        showAccountSelector={false}
        onBackPress={() => navigation.goBack()}
      />
      <ScrollView contentContainerStyle={styles.content}>
        {data?.members && data.name ? (
          <>
            <GroupDetails
              data={data}
              title={data.name}
              actions={
                <>
                  <Text style={styles.title}>
                    {balance ? voi(balance.amount) : 'Balance unavailable'}
                  </Text>
                  <View style={reason ? styles.stackedActions : styles.actions}>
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
                  {failed && (
                    <GlassButton
                      label="Retry balance"
                      variant="secondary"
                      onPress={retryBalance}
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
                if (leftOut.includes(account))
                  return "Changed keys and hasn't updated chat yet";
                if (
                  account === address
                    ? reason === 'changed'
                    : changed.includes(account)
                )
                  return 'Changed signing key';
                return account === address ||
                  data.creator === account ||
                  data.joins.some((j) => j.sender === account)
                  ? 'Joined'
                  : "Hasn't joined";
              }}
              onPress={(account) =>
                navigation.navigate('Chat', {
                  friendAddress: account,
                  friendEnvoiName: name(account, { bare: true }),
                })
              }
            >
              <GroupAddress group={group} />
            </GroupDetails>
            {data.record && (
              <GlassButton
                label="Export group record"
                variant="secondary"
                onPress={() => {
                  const record = data.record!;
                  Alert.alert(
                    'Export group record',
                    "Anyone with this file and enough members' keys can move the group's funds using a compatible wallet.",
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
            <View style={styles.row}>
              <Text style={[styles.name, styles.expand]}>Notifications</Text>
              <Switch
                accessibilityRole="switch"
                accessibilityLabel="Notifications"
                value={!data.muted}
                hitSlop={8}
                onValueChange={(on) =>
                  void run(() => useGroupsStore.getState().setMuted(group, !on))
                }
              />
            </View>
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
      </ScrollView>
    </>
  );
}
