import { spokenNames } from '@/utils/friendLabel';
import { MemberText } from '@/components/social/MemberText';
import { SocialRowButton } from './SocialListRow';
import { GlassSurface } from '@/components/common/GlassSurface';
import WholeWordText from '@/components/common/WholeWordText';
import { GlassSheet } from '@/components/common/GlassSheet';
import { Ionicons } from '@/components/common/Ionicons';
import LedgerPromptHost from '@/components/ledger/LedgerPromptHost';
import { useLedgerPromptClaim } from '@/components/ledger/ledgerPromptClaim';
import {
  getLedgerActivity,
  subscribeLedgerActivity,
} from '@/services/ledger/activity';
import { proposalStatusTone } from './proposalStatusTone';
import { plainQuotes, stripDappText } from '@/utils/dappText';
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Alert,
  Linking,
  ActivityIndicator,
  Platform,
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
  // iOS drops a Modal presented over another, so the Ledger prompt is drawn
  // inside the sheet there. Android stacks them.
  const inlineLedgerPrompt = Platform.OS === 'ios';
  useLedgerPromptClaim(inlineLedgerPrompt && rejecting && open);
  const ledgerActive = !!useSyncExternalStore(
    subscribeLedgerActivity,
    getLedgerActivity
  );
  const [text, setText] = useState('');
  const [quote, setQuote] = useState<{ text: string; fee: bigint }>();
  const quotedFee = quote?.text === text ? quote.fee : undefined;
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const closeRejecting = () => {
    if (!busy) setRejecting(false);
  };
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
  const tone = proposalStatusTone(status);
  const approvals =
    status === 'waiting' && synced && row.threshold !== undefined
      ? `${synced.approvals.size} of ${row.threshold} approvals`
      : undefined;
  return (
    <View style={styles.wrap}>
      <GlassSurface level={2} noBlur style={styles.card}>
        <View style={[styles.content, tone === 'muted' && styles.dim]}>
          <View style={styles.between}>
            <MemberText
              style={[styles.muted, tone === 'muted' && styles.inactive]}
            >
              {name(proposer)} proposed
            </MemberText>
            {status === 'waiting' && (
              <View style={styles.inline}>
                <Ionicons
                  name="time-outline"
                  size={16}
                  color={styles.clock.color}
                />
                <Text style={styles.clock}>
                  {proposal.window === 1 ? clock.countdown : clock.range}
                </Text>
              </View>
            )}
          </View>
          {view.kind === 'change' ? (
            <ChangeLines view={view} name={name} />
          ) : (
            <>
              <WholeWordText style={styles.heading}>
                {paymentAmount(view, balance)}
              </WholeWordText>
              {view.kind !== 'optIn' && (
                <MemberText style={styles.status}>
                  To {name(view.receiver)}
                </MemberText>
              )}
            </>
          )}
          {!!proposal.description && (
            <Text style={styles.body}>
              {'"' + plainQuotes(stripDappText(proposal.description)) + '"'}
            </Text>
          )}
          <View style={[styles.row, styles.members]}>
            {row.members?.map(({ account }) => {
              const credit = synced?.approvals.get(account);
              const checked = !!credit || (account === address && approved);
              const label =
                name(account) + (credit?.oldKey ? ' (old key)' : '');
              return (
                <View
                  key={account}
                  style={styles.member}
                  accessible
                  accessibilityLabel={
                    spokenNames(label) +
                    (checked ? ', approved' : ', no approval')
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
                  <Text
                    style={[
                      styles.muted,
                      checked && styles.approved,
                      tone === 'muted' && styles.inactive,
                    ]}
                  >
                    {label}
                  </Text>
                  {checked && (
                    <Ionicons
                      name="checkmark"
                      size={16}
                      color={styles.clock.color}
                    />
                  )}
                </View>
              );
            })}
          </View>
          <View style={styles.between}>
            <View style={styles.inline}>
              {tone === 'busy' && (
                <ActivityIndicator size="small" color={styles.clock.color} />
              )}
              {tone === 'success' && (
                <Ionicons
                  name="checkmark-circle"
                  size={18}
                  color={styles.success.color}
                />
              )}
              {tone === 'error' && (
                <Ionicons
                  name="close-circle"
                  size={18}
                  color={styles.error.color}
                />
              )}
              {tone === 'muted' && (
                <Ionicons
                  name="remove-circle-outline"
                  size={18}
                  color={styles.muted.color}
                />
              )}
              <Text style={[styles.status, tone === 'error' && styles.error]}>
                {copy}
              </Text>
            </View>
            {approvals && (
              <Text style={styles.muted} accessibilityLabel={approvals}>
                {approvals}
              </Text>
            )}
          </View>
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
          {(open || status === 'sending' || status === 'sent') &&
            reason === 'approved' && (
              <Text style={styles.body}>{approvalCopy.approved}</Text>
            )}
          {open && reason && reason !== 'approved' && (
            <Text style={styles.body}>{approvalCopy[reason]}</Text>
          )}
        </View>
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
              <SocialRowButton
                label="Discard"
                variant="secondary"
                onPress={() =>
                  discardProposal({ account: address, group, id: view.id })
                }
              />
            )}
            {synced && open && !reason && (
              <GlassButton
                icon="checkmark"
                iconPosition="right"
                style={[styles.decision, pending && styles.longDecision]}
                size="sm"
                labelStyle={styles.decisionLabel}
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
              <SocialRowButton
                label="Reject"
                size="sm"
                style={styles.decision}
                labelStyle={[styles.decisionLabel, styles.error]}
                variant="secondary"
                disabled={busy}
                onPress={() => void prepare(false)}
              />
            )}
            {canWithdraw && (
              <GlassButton
                label="Withdraw"
                fullWidth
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
              <SocialRowButton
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
      </GlassSurface>
      {synced &&
        [...synced.rejects].map(([member, reply]) => (
          <MemberText style={styles.reply} key={member}>
            {name(member)} declined
            {stripDappText(reply)
              ? ': ' + plainQuotes(stripDappText(reply))
              : ''}
          </MemberText>
        ))}
      {rejecting && open && (
        <GlassSheet
          visible={rejecting && open}
          onClose={closeRejecting}
          onLink={closeRejecting}
          title="Reject proposal"
          scrollable
          keyboardAvoiding
          overlay={
            inlineLedgerPrompt && ledgerActive && <LedgerPromptHost inline />
          }
        >
          <View style={styles.content}>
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
          </View>
        </GlassSheet>
      )}
    </View>
  );
}
const createStyles = (t: Theme) =>
  StyleSheet.create({
    wrap: { margin: t.spacing.md, gap: t.spacing.sm },
    card: {
      paddingTop: 17,
      paddingHorizontal: 19,
      paddingBottom: 18,
      borderRadius: 28,
      gap: t.spacing.md,
    },
    content: { gap: t.spacing.sm },
    dim: { opacity: 0.7 },
    heading: {
      ...t.typography.heading1,
      fontSize: 30,
      lineHeight: 36,
      color: t.colors.text,
    },
    status: {
      ...t.typography.body,
      fontSize: 15,
      color: t.colors.text,
      fontWeight: '700',
      flexShrink: 1,
    },
    body: { ...t.typography.body, fontSize: 15, color: t.colors.text },
    muted: {
      ...t.typography.bodySmall,
      fontSize: 13,
      color: t.colors.textMuted,
      flexShrink: 1,
    },
    clock: {
      fontSize: 13,
      fontWeight: '700',
      color: t.mode === 'dark' ? t.colors.primaryDark : t.colors.primary,
      flexShrink: 1,
    },
    approved: { color: t.colors.text, fontWeight: '700' },
    success: { color: t.colors.success },
    error: { color: t.colors.error },
    // The parent opacity mutes the ink once for the whole card.
    inactive: { color: t.colors.text },
    between: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    inline: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      flexShrink: 1,
    },
    members: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.glassLevels[2].border,
      paddingTop: 14,
      marginTop: 6,
      columnGap: 16,
    },
    decision: {
      flex: 1,
      paddingVertical: 8,
      minWidth: 120,
      minHeight: 44,
      borderRadius: t.borderRadius.md,
    },
    longDecision: { minWidth: 200 },
    decisionLabel: { fontWeight: '700', flexShrink: 1 },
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
    empty: { opacity: 0.4 },
    reply: {
      ...t.typography.bodySmall,
      color: t.colors.text,
      marginLeft: t.spacing.md,
      paddingLeft: t.spacing.sm,
      borderLeftWidth: 2,
      borderColor: t.glassLevels[2].border,
    },
    input: {
      ...t.typography.body,
      color: t.colors.text,
      borderWidth: 1,
      borderColor: t.glassLevels[1].border,
      backgroundColor: t.glassLevels[1].fill,
      padding: t.spacing.sm,
      borderRadius: t.borderRadius.md,
      minHeight: 68,
    },
  });
