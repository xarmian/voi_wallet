import { MemberText } from '@/components/social/MemberText';
import React from 'react';
import { Text } from 'react-native';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { ChangeView } from '@/services/messaging/groups/changeShape';
import { groupStyles } from './GroupDetails';

export const everyoneWarning =
  'Everyone must approve. If one person loses their key, the funds are stuck for good.';

export function ChangeLines({
  view,
  name,
}: {
  view: ChangeView;
  name: (account: string) => string;
}) {
  const styles = useThemedStyles(groupStyles);
  const {
    added,
    removed,
    updated,
    threshold: [old, k],
    size: [before, n],
  } = view;
  return (
    <>
      {added.map((m) => (
        <MemberText style={styles.change} key={m.account}>
          Add {name(m.account)}
        </MemberText>
      ))}
      {removed.map((m) => (
        <MemberText style={styles.change} key={m.account}>
          Remove {name(m.account)}
        </MemberText>
      ))}
      {updated.map(({ after }) => (
        <MemberText style={styles.change} key={after.account}>
          Update {name(after.account)}&apos;s key
        </MemberText>
      ))}
      <Text style={styles.change}>
        Approvals needed: {old} of {before} → {k} of {n}
      </Text>
    </>
  );
}

export function ChangeWarnings({
  view,
  address,
}: {
  view: ChangeView;
  address: string;
}) {
  const styles = useThemedStyles(groupStyles);
  const {
    removed,
    threshold: [old, k],
    size: [before, n],
  } = view;
  return (
    <>
      <Text style={styles.warning}>
        Approvals can&apos;t be taken back. If enough people approve, this
        changes who can approve payments from the group.
      </Text>
      {removed.length > 0 && (
        <Text style={styles.warning}>
          Removed people keep what they could already read, but not new
          messages.
        </Text>
      )}
      {removed.some((m) => m.account === address) && (
        <Text style={styles.warning}>
          You&apos;ll leave the group. You won&apos;t be able to approve its
          payments or read new messages.
        </Text>
      )}
      {k === n && <Text style={styles.warning}>{everyoneWarning}</Text>}
      {old !== k && (
        <Text style={styles.warning}>
          Payments will need {k} of {n} approvals instead of {old} of {before}.
        </Text>
      )}
      {k === 1 && (
        <Text style={styles.warning}>
          Any one member will be able to move the group&apos;s funds alone.
        </Text>
      )}
    </>
  );
}
