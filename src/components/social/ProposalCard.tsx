import { stripDappText } from '@/utils/dappText';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { GlassButton } from '@/components/common/GlassButton';
import AccountAvatar from '@/components/account/AccountAvatar';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { Theme } from '@/constants/themes';
import type { GroupNavigation } from '@/screens/social/GroupRoute';
import {
  approvalCopy,
  byteCount,
  noteFee,
  paymentAmount,
  paymentError,
  usePaymentSignal,
  useProposalWindow,
  voi,
  type ApprovalReason,
} from '@/screens/social/useGroupProposals';
import {
  PROPOSAL_DELAY_MS,
  discardProposal,
  retryProposal,
  rejectProposal,
  withdrawProposal,
} from '@/services/messaging/groups/approve';
import { checkSend } from '@/services/messaging/groups/sendReads';
import { sendGroupInvites } from '@/services/messaging/groups/send';
import { ChangeLines } from './ChangeLines';
import type { AnyState } from '@/services/messaging/groups/proposals';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { useGroupsStore, type GroupRow } from '@/store/groupsStore';
import type { AccountBalance } from '@/types/wallet';
import { getTransactionUrl } from '@/utils/blockExplorer';

interface Props {
  state: AnyState | GroupRow['localProposals'][number];
  row: GroupRow;
  address: string;
  name: (address: string) => string;
  approvalReason?: ApprovalReason;
  balance?: AccountBalance;
}

export function ProposalCard({
  state,
  row,
  address,
  name,
  approvalReason,
  balance,
}: Props) {
  const navigation = useNavigation<GroupNavigation>();
  const styles = useThemedStyles(createStyles);
  const { view, proposal, status } = state;
  const synced = 'note' in state ? state : undefined;
  const local = 'note' in state ? undefined : state;
  const proposer = synced?.proposer ?? address;
  const approved = synced
    ? synced.approvals.has(address) || row.localApprovals?.includes(view.id)
    : status === 'waiting';
  const waitingSince =
    local?.status === 'posting' ? local.submittedAt : local?.confirmedAt;
  const [delayedSince, setDelayedSince] = useState<number>();
  const delayed = waitingSince !== undefined && delayedSince === waitingSince;
  useEffect(() => {
    if (waitingSince === undefined) return;
    const remaining = waitingSince + PROPOSAL_DELAY_MS - Date.now();
    const timer = setTimeout(
      () => setDelayedSince(waitingSince),
      Math.max(0, remaining)
    );
    return () => clearTimeout(timer);
  }, [waitingSince]);
  const { group } = row;
  const actionable =
    row.membership === 'member' &&
    row.historyStatus === 'ok' &&
    status !== 'membersChanged';
  const open = actionable && (status === 'waiting' || status === 'scheduled');
  const clock = useProposalWindow(
    view,
    row.proposalRound,
    row.proposalTime,
    status === 'waiting' && proposal.window === 1
  );
  const reason = approved ? 'approved' : approvalReason;
  const [rejecting, setRejecting] = useState(false);
  const [text, setText] = useState('');
  const [quote, setQuote] = useState<{ text: string; fee: bigint }>();
  const quotedFee = quote?.text === text ? quote.fee : undefined;
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const signal = usePaymentSignal();
  const count = byteCount(text);
  const again = status === 'expired' || status === 'declined';
  const pending = row.pendingApprovals.includes(view.id);
  const canWithdraw =
    !!synced &&
    !synced.fromEarlierList &&
    status !== 'changed' &&
    address === proposer &&
    !['withdrawn', 'expired', 'sent'].includes(status);

  const first = view.txns[0];
  const rejectionFee = useCallback(
    () =>
      noteFee(address, group, {
        type: 8,
        proposalId: first.rawTxID(),
        reason: text,
      }),
    [address, group, first, text]
  );
  useEffect(() => {
    const active = signal.current;
    if (!rejecting || !open || busy || !active || quote?.text === text) return;
    let canceled = false;
    const timer = setTimeout(async () => {
      if (active.aborted) return;
      try {
        const fee = await rejectionFee();
        if (!canceled && !active.aborted) setQuote({ text, fee });
      } catch (error) {
        if (!canceled && !active.aborted) paymentError(error);
      }
    }, 300);
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [rejecting, open, busy, signal, quote?.text, text, rejectionFee]);

  async function respond(withdrawFee?: bigint) {
    const active = signal.current;
    const maxFee = withdrawFee ?? quotedFee;
    if (!active || active.aborted || lock.current || maxFee === undefined)
      return;
    setBusy(true);
    lock.current = true;
    try {
      const input = {
        account: address,
        group,
        id: view.id,
        signal: active,
        maxFee,
      };
      const result = await (withdrawFee !== undefined
        ? withdrawProposal(input)
        : rejectProposal({ ...input, reason: text }));
      if (active.aborted) return;
      setRejecting(false);
      setText('');
      if (!result.confirmed)
        Alert.alert('Group payment', 'Waiting for confirmation.');
      void useGroupsStore.getState().refresh();
    } catch (error) {
      if (!active.aborted)
        paymentError(error, (fee) => setQuote({ text, fee }));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function prepare(withdraw: boolean) {
    const active = signal.current;
    if (!active || active.aborted || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const price = await (withdraw
        ? noteFee(address, group, { type: 9, proposalId: first.rawTxID() })
        : rejectionFee());
      if (active.aborted) return;
      if (withdraw)
        Alert.alert(
          'Withdraw this proposal?',
          `Approvals already given can't be taken back.\n\nNote fee: ${voi(price)}`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Withdraw',
              style: 'destructive',
              onPress: () => {
                if (!active.aborted) void respond(price);
              },
            },
          ]
        );
      else {
        setQuote({ text, fee: price });
        setRejecting(true);
      }
    } catch (error) {
      if (!active.aborted) paymentError(error);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function invite(maxFee?: bigint) {
    const active = signal.current;
    if (!active || active.aborted || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      if (maxFee === undefined) {
        const plan = await checkSend(address, group, 0);
        if (active.aborted) return;
        if (!plan.first && !plan.invites.length) {
          void useGroupsStore.getState().refresh();
          return;
        }
        const fee = plan.quote.total - plan.message;
        Alert.alert(
          'Send invites',
          `Network fee: ${voi(fee)}. This sends the group key and invites without another review.`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Send invites',
              onPress: () => {
                if (!active.aborted) void invite(fee);
              },
            },
          ]
        );
      } else {
        await sendGroupInvites(address, group, maxFee);
        if (!active.aborted) void useGroupsStore.getState().refresh();
      }
    } catch (error) {
      if (!active.aborted) paymentError(error);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const copy = {
    changed: 'Members changed.',
    membersChanged: 'Members changed before this was sent. Propose again.',
    posting: 'Posting proposal...',
    failed: "Couldn't post this proposal.",
    waiting: `${(row.threshold ?? 0) - (synced?.approvals.size ?? 1)} more needed`,
    scheduled: `Approved. ${clock.range} if someone in the group has the app open.`,
    checking:
      view.kind === 'change'
        ? "Checking a withdrawal. This change won't be sent until that's done."
        : "Checking a withdrawal. This payment won't be sent until that's done.",
    sending: 'Sending...',
    sent: 'Sent',
    notSent: 'Not sent: ' + synced?.reason,
    declined: 'Declined',
    expired: 'Expired',
    withdrawn: `Withdrawn. Approvals already given could still be used until ${clock.end}.`,
  }[status];
  return (
    <View style={styles.wrap}>
      <View style={styles.card}>
        <Text style={styles.muted}>{name(proposer)} proposed</Text>
        {view.kind === 'change' ? (
          <ChangeLines view={view} name={name} />
        ) : (
          <>
            <Text style={styles.heading}>{paymentAmount(view, balance)}</Text>
            {view.kind !== 'optIn' && (
              <Text style={styles.body}>To {name(view.receiver)}</Text>
            )}
          </>
        )}
        {!!proposal.description && (
          <Text style={styles.body}>
            “{stripDappText(proposal.description)}”
          </Text>
        )}
        <View style={styles.row}>
          {row.members?.map(({ account }) => {
            const credit = synced?.approvals.get(account);
            const checked = !!credit || (account === address && approved);
            const label = name(account) + (credit?.oldKey ? ' (old key)' : '');
            return (
              <View
                key={account}
                style={styles.member}
                accessible
                accessibilityLabel={
                  label + (checked ? ', approved' : ', no approval')
                }
              >
                <View style={!checked && styles.empty}>
                  <AccountAvatar
                    address={account}
                    size={30}
                    showActiveIndicator={false}
                    showRekeyIndicator={false}
                    useEnvoiAvatar={false}
                  />
                </View>
                <Text style={styles.muted}>{label}</Text>
                {checked && <Text style={styles.check}>✓</Text>}
              </View>
            );
          })}
        </View>
        <Text style={styles.status}>{copy}</Text>
        {status === 'changed' && view.kind === 'change' && (
          <Text style={styles.body}>
            {view.threshold[1]} of {view.size[1]} must approve
          </Text>
        )}
        {local && delayed && (
          <Text style={styles.muted}>Still waiting for the network...</Text>
        )}
        {local?.status === 'failed' && (
          <Text style={styles.muted}>Note fee: {voi(local.maxFee)}</Text>
        )}
        {status === 'waiting' && (
          <Text style={styles.muted}>
            {proposal.window === 1 ? clock.countdown : clock.range}
          </Text>
        )}
        {(open || status === 'sending' || status === 'sent') &&
          reason === 'approved' && (
            <Text style={styles.body}>{approvalCopy.approved}</Text>
          )}
        {open && reason && reason !== 'approved' && (
          <Text style={styles.body}>{approvalCopy[reason]}</Text>
        )}
        {actionable && (
          <View style={styles.row}>
            {status === 'changed' &&
              view.kind === 'change' &&
              view.added.length > 0 &&
              row.inviteChange === view.id && (
                <GlassButton
                  label="Send invites"
                  disabled={busy}
                  onPress={() => void invite()}
                />
              )}
            {local?.status === 'failed' && (
              <GlassButton
                label="Try again"
                onPress={() =>
                  void retryProposal({
                    account: address,
                    group,
                    id: view.id,
                    signal: signal.current,
                  }).catch((error) => paymentError(error))
                }
              />
            )}
            {(local?.status === 'failed' ||
              (local?.status === 'posting' && delayed)) && (
              <GlassButton
                label="Discard"
                variant="secondary"
                onPress={() =>
                  discardProposal({ account: address, group, id: view.id })
                }
              />
            )}
            {synced && open && !reason && (
              <GlassButton
                label={pending ? 'Send approval again' : 'Approve'}
                disabled={busy || synced.unconfirmedWithdraw}
                onPress={() =>
                  navigation.navigate('GroupProposalReview', {
                    groupAddress: group,
                    mode: 'approve',
                    proposalId: view.id,
                  })
                }
              />
            )}
            {synced && open && !synced.rejects.has(address) && (
              <GlassButton
                label="Reject"
                variant="secondary"
                disabled={busy}
                onPress={() => void prepare(false)}
              />
            )}
            {canWithdraw && (
              <GlassButton
                label="Withdraw"
                variant="ghost"
                disabled={busy}
                onPress={() => void prepare(true)}
              />
            )}
            {again && !approvalReason && (
              <GlassButton
                label="Propose again"
                onPress={() =>
                  view.kind === 'change'
                    ? navigation.navigate('GroupChange', {
                        groupAddress: group,
                      })
                    : navigation.navigate('GroupPropose', {
                        groupAddress: group,
                      })
                }
              />
            )}
            {status === 'sent' && (
              <GlassButton
                label="View in explorer"
                variant="secondary"
                onPress={() =>
                  void Linking.openURL(
                    getTransactionUrl(view.id, messagingNetworkId())
                  ).catch(() => Alert.alert("Couldn't open the explorer."))
                }
              />
            )}
          </View>
        )}
      </View>
      {synced &&
        [...synced.rejects].map(([member, reply]) => (
          <Text style={styles.reply} key={member}>
            {name(member)} declined
            {stripDappText(reply) ? ': ' + stripDappText(reply) : ''}
          </Text>
        ))}
      {rejecting && open && (
        <Modal
          transparent
          animationType="slide"
          onRequestClose={() => setRejecting(false)}
        >
          <KeyboardAvoidingView
            style={styles.overlay}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
            <ScrollView
              style={styles.sheet}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.content}
            >
              <Text style={styles.heading}>Reject proposal</Text>
              <Text style={styles.body}>Reason (optional)</Text>
              <TextInput
                accessibilityLabel="Reason (optional)"
                style={styles.input}
                multiline
                editable={!busy}
                value={text}
                onChangeText={(value) => {
                  if (byteCount(value) <= 140) setText(value);
                }}
              />
              <Text style={styles.muted}>{count}/140 bytes</Text>
              {quote && (
                <Text style={styles.body}>Note fee: {voi(quote.fee)}</Text>
              )}
              <GlassButton
                label="Send rejection"
                loading={busy}
                disabled={busy || quotedFee === undefined}
                onPress={() => void respond()}
              />
              <GlassButton
                label="Cancel"
                variant="ghost"
                disabled={busy}
                onPress={() => setRejecting(false)}
              />
            </ScrollView>
          </KeyboardAvoidingView>
        </Modal>
      )}
    </View>
  );
}
const createStyles = (t: Theme) =>
  StyleSheet.create({
    wrap: { margin: t.spacing.md, gap: t.spacing.sm },
    card: {
      padding: t.spacing.md,
      gap: t.spacing.sm,
      borderRadius: t.borderRadius.lg,
      backgroundColor: t.colors.surface,
      borderWidth: 1,
      borderColor: t.colors.border,
    },
    heading: { ...t.typography.heading3, color: t.colors.text },
    status: { ...t.typography.body, color: t.colors.text, fontWeight: '700' },
    body: { ...t.typography.body, color: t.colors.text },
    muted: {
      ...t.typography.bodySmall,
      color: t.colors.textMuted,
      flexShrink: 1,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: t.spacing.sm,
    },
    member: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.xs,
      maxWidth: '100%',
    },
    check: { color: t.colors.primary, fontWeight: 'bold' },
    empty: { opacity: 0.35 },
    reply: {
      ...t.typography.bodySmall,
      color: t.colors.text,
      marginLeft: t.spacing.md,
      paddingLeft: t.spacing.sm,
      borderLeftWidth: 2,
      borderColor: t.colors.border,
    },
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: t.colors.surface,
      flexGrow: 0,
      borderTopLeftRadius: t.borderRadius.lg,
      borderTopRightRadius: t.borderRadius.lg,
    },
    content: {
      padding: t.spacing.lg,
      paddingBottom: t.spacing.xxl,
      gap: t.spacing.md,
    },
    input: {
      ...t.typography.body,
      color: t.colors.text,
      borderWidth: 1,
      borderColor: t.colors.border,
      padding: t.spacing.sm,
      borderRadius: t.borderRadius.md,
      minHeight: 68,
    },
  });
