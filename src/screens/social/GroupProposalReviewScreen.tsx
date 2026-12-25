import { MemberText } from '@/components/social/MemberText';
import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassSurface } from '@/components/common/GlassSurface';
import WholeWordText from '@/components/common/WholeWordText';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import algosdk from 'algosdk';
import { ChangeLines, ChangeWarnings } from '@/components/social/ChangeLines';
import {
  classifyChange,
  listSigner,
  type ChangeView,
} from '@/services/messaging/groups/changeShape';
import { listBytes } from '@/services/messaging/groups/groupKeys';
import { getNetworkConfig } from '@/services/network/config';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { sameBytes } from '@/services/transactions/groupAssembly';
import { groupRestriction } from '@/store/groupsDisplay';
import { plainQuotes, stripDappText } from '@/utils/dappText';
import React, {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useMemo,
  useLayoutEffect,
} from 'react';
import { Text } from 'react-native';
import {
  useFocusEffect,
  useRoute,
  useNavigation,
  type RouteProp,
} from '@react-navigation/native';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import { GlassButton } from '@/components/common/GlassButton';
import { groupStyles } from '@/components/social/GroupDetails';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import { useGroupsStore, useGroupThread } from '@/store/groupsStore';
import {
  approveProposal,
  approveChange,
  proposeChange,
  checkEntries,
  MemberKeyChangedError,
  proposeToGroup,
} from '@/services/messaging/groups/approve';
import { withFreshAuth } from '@/services/secure/freshAuth';
import type { ProposalView } from '@/services/messaging/groups/proposalShape';
import type { AssetParams } from '@/types/wallet';
import {
  GroupRoute,
  useGroupRead,
  type GroupNavigation,
  type GroupProps,
} from './GroupRoute';
import { useMemberNames } from './useMemberNames';
import {
  approvalCopy,
  memberCheckMessage,
  balanceReason,
  decodePayment,
  groupNetwork,
  noteFee,
  paymentAmount,
  paymentError,
  readDraft,
  useApprovalCheck,
  useGroupBalance,
  usePaymentSignal,
  useProposalWindow,
  voi,
} from './useGroupProposals';

export default function GroupProposalReviewScreen() {
  return <GroupRoute title="Review proposal" screen={Review} />;
}
interface Details {
  view: ProposalView | ChangeView;
  params: algosdk.SuggestedParams;
  current?: Uint8Array;
  changedKey?: string;
  round: number;
  time: number;
  fee: bigint;
  optIn?: AssetParams;
}

function Review({ group, address, ready }: GroupProps) {
  const tabBar = useTabBarLayout();
  const {
    params: { proposalId: id, mode },
  } = useRoute<RouteProp<FriendsStackParamList, 'GroupProposalReview'>>();
  const navigation = useNavigation<GroupNavigation>();
  const styles = useThemedStyles(groupStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const row = useGroupThread(group);
  const { finished, retry } = useGroupRead(group, ready);
  const proposing = mode === 'propose';
  const draft = proposing ? readDraft(id, group, address) : undefined;
  const state = proposing
    ? undefined
    : row?.proposals.find((p) => p.view.id === id);
  const source = draft ?? state?.proposal;
  const change = draft?.change ?? state?.change;
  const current =
    change && row?.list ? (row.rawList ?? listBytes(row.list)) : undefined;
  const revision = current && algosdk.bytesToBase64(current);
  const restriction = groupRestriction(row);
  const canReview =
    !!source &&
    !restriction &&
    row?.membership === 'member' &&
    (!change ||
      (!!current && (!draft?.current || sameBytes(draft.current, current)))) &&
    (proposing ||
      (!!state &&
        ['waiting', 'scheduled'].includes(state.status) &&
        !state.unconfirmedWithdraw &&
        !state.approvals.has(address) &&
        !row?.localApprovals?.includes(id) &&
        !row?.failed));
  const { balance, failed, retry: retryBalance } = useGroupBalance(row, ready);
  const { reason, settled } = useApprovalCheck(row, address, ready);
  const signal = usePaymentSignal();
  const [details, setDetails] = useState<Details>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<Details>();
  const sending = useRef(false);
  const [attempt, setAttempt] = useState(0);

  const proposer = state?.proposer ?? address;
  const view = details?.view;
  const name = useMemberNames(
    !view
      ? []
      : [
          proposer,
          ...(view.kind === 'change'
            ? [...view.list.members, ...view.removed].map((m) => m.account)
            : [view.receiver]),
        ]
  );
  // Polls replace the state object even when the accepted note is identical.
  const sourceRef = useRef({ source, change, current, list: row?.list });
  useLayoutEffect(() => {
    sourceRef.current = { source, change, current, list: row?.list };
  }, [source, change, current, row]);
  const noteId = state?.note.txId;
  const request = useMemo(
    () => ({ noteId, attempt, id, revision }),
    [noteId, attempt, id, revision]
  );
  useFocusEffect(
    useCallback(() => {
      if (!ready || !canReview) return;
      const { source: input, change, current, list } = sourceRef.current;
      if (!input) return;
      let active = true;
      setDetails(undefined);
      setError(undefined);
      async function load() {
        if (!input) return;
        const network = groupNetwork();
        const [params, round] = await Promise.all([
          network.getSuggestedParams(),
          network.getLastRound(),
        ]);
        const time = Date.now();
        const config = getNetworkConfig(messagingNetworkId());
        const txn = input.txns[0];
        const view =
          change && current && list && input.txns.length === 1
            ? classifyChange(
                txn instanceof Uint8Array ? txn : txn.toByte(),
                change,
                {
                  group,
                  current,
                  groupSigner: listSigner(list),
                  genesisID: config.genesisId,
                  genesisHash: algosdk.base64ToBytes(config.genesisHash),
                  minFee: BigInt(params.minFee),
                }
              )
            : decodePayment(group, input.txns, BigInt(params.minFee));
        if (
          view.kind === 'unsupported' ||
          view.id !== request.id ||
          !!change !== (view.kind === 'change')
        ) {
          if (active) setError(approvalCopy.unknown);
          return;
        }
        if (round > view.lastValid) {
          if (active) setError('This proposal is no longer available.');
          return;
        }
        let changedKey: string | undefined;
        if (view.kind === 'change' && !proposing) {
          try {
            await checkEntries(view);
          } catch (error) {
            if (!(error instanceof MemberKeyChangedError)) throw error;
            changedKey = error.account;
          }
        }
        const signatures = view.txns.map(() => new Uint8Array(64));
        const fee = await noteFee(
          address,
          group,
          proposing
            ? {
                ...(change
                  ? { type: 10 as const, change }
                  : { type: 6 as const }),
                proposal: {
                  window: input.window,
                  description: input.description,
                  txns: view.txns.map((t) => t.toByte()),
                  signatures,
                },
              }
            : { type: 7, proposalId: view.txns[0].rawTxID(), signatures }
        );
        const optIn =
          view.kind === 'optIn'
            ? await network.getCachedAssetParams(view.assetId!)
            : undefined;
        if (active)
          setDetails({
            view,
            params,
            current,
            changedKey,
            round: Number(round),
            time,
            fee,
            optIn: optIn ?? undefined,
          });
      }
      void load().catch((error) => {
        if (active)
          setError(
            memberCheckMessage(error) ?? 'Check your connection and try again.'
          );
      });
      return () => {
        active = false;
      };
    }, [ready, canReview, group, address, proposing, request])
  );
  const funding =
    details?.view.kind === 'change'
      ? balanceReason(balance, details.view.fee)
      : undefined;
  async function confirm() {
    const active = signal.current;
    if (
      !details ||
      details.changedKey ||
      funding ||
      !source ||
      !canReview ||
      reason ||
      sending.current ||
      !active ||
      active.aborted
    )
      return;
    if (!settled) {
      setWaiting(details);
      return;
    }
    sending.current = true;
    setBusy(true);
    const input = {
      account: address,
      group,
      maxFee: details.fee,
      signal: active,
    };
    try {
      const { view } = details;
      if (view.kind === 'change') {
        if (proposing) {
          await withFreshAuth(
            'propose_group_change',
            (cap) =>
              proposeChange(
                {
                  ...input,
                  newList: view.list,
                  current: details.current,
                  reviewedId: view.id,
                  params: { ...details.params, flatFee: true, fee: view.fee },
                  window: {
                    window: source.window,
                    firstValid: view.firstValid,
                    lastValid: view.lastValid,
                  },
                  description: source.description,
                },
                cap
              ),
            { signal: active }
          );
        } else
          await withFreshAuth(
            'approve_group_change',
            (cap) => approveChange({ ...input, id }, cap),
            { signal: active }
          );
      } else if (proposing)
        await withFreshAuth(
          'propose_group_payment',
          (cap) =>
            proposeToGroup(
              {
                ...input,
                txns: details.view.txns,
                window: source.window,
                description: source.description,
              },
              cap
            ),
          { signal: active }
        );
      else
        await withFreshAuth(
          'approve_group_payment',
          (cap) => approveProposal({ ...input, id }, cap),
          { signal: active }
        );
      if (active.aborted) return;
      if (proposing)
        navigation.popTo('GroupChat', { groupAddress: group, proposalId: id });
      else navigation.goBack();
    } catch (e) {
      if (active.aborted) return;
      if (
        details.view.kind === 'change' &&
        e instanceof MemberKeyChangedError
      ) {
        setDetails({ ...details, changedKey: e.account });
        return;
      }
      paymentError(e, (fee) => setDetails({ ...details, fee }));
      if (!proposing) void useGroupsStore.getState().refresh();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const canConfirm =
    finished &&
    canReview &&
    !!source &&
    !!details &&
    !!balance &&
    !error &&
    !failed &&
    !reason &&
    !details.changedKey &&
    !funding;
  // A key read that is still running may find a changed key, so a press waits for
  // it before asking the user to authenticate. The press is only for the details
  // the user saw, and goes ahead from the render that has the answer. It ends
  // when the button would be off or gone.
  const pressStands = canConfirm && details === waiting;
  const keepWaiting = pressStands && !settled;
  const endWait = useEffectEvent(() => {
    setWaiting(undefined);
    if (pressStands) void confirm();
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A press goes ahead or ends as soon as the render it waits for is in.
    if (waiting && !keepWaiting) endWait();
  }, [waiting, keepWaiting]);
  const amount = details?.view;
  const unavailable = finished && !canReview;
  return (
    <>
      <UniversalHeader
        scrollY={scrollY}
        title={
          change
            ? 'Review change'
            : source
              ? 'Review payment'
              : 'Review proposal'
        }
        showBackButton
        showAccountSelector={false}
        onBackPress={() => navigation.goBack()}
        rightAction={<NetworkBadge compact />}
      />
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={tabBar.content(styles.content)}
      >
        {unavailable ? (
          <Text style={styles.warning}>
            {restriction ?? 'This proposal is no longer available.'}
          </Text>
        ) : error || failed ? (
          <>
            <Text style={styles.warning}>
              {error ?? "Couldn't read the group balance."}
            </Text>
            <GlassButton
              label="Retry"
              onPress={() => {
                retry();
                retryBalance();
                setAttempt((n) => n + 1);
              }}
            />
          </>
        ) : canReview && source && details && amount && balance ? (
          <GlassSurface level={2} style={styles.section}>
            {amount.kind === 'change' ? (
              <ChangeLines view={amount} name={name} />
            ) : (
              <>
                <WholeWordText style={styles.amount}>
                  {paymentAmount(amount, balance, details.optIn)}
                </WholeWordText>
                <MemberText style={[styles.center, styles.name]}>
                  To{' '}
                  {amount.kind === 'optIn' ? row?.name : name(amount.receiver)}
                </MemberText>
                <Text selectable style={styles.muted}>
                  {amount.receiver}
                </Text>
              </>
            )}
            <Text style={styles.name}>
              Group fee:{' '}
              {voi(amount.kind === 'change' ? amount.fee : amount.fees)}
            </Text>
            <Text style={styles.name}>Note fee: {voi(details.fee)}</Text>
            <WindowLine details={details} scheduled={source.window === 2} />
            {amount.kind === 'arc200' && amount.txns.length === 2 && (
              <Text style={styles.name}>
                Includes 0.0285 VOI for the token&apos;s storage.
              </Text>
            )}
            {amount.kind === 'optIn' && (
              <Text style={styles.name}>Locks 0.1 VOI in the group.</Text>
            )}
            {amount.kind !== 'change' && (
              <Text style={styles.name}>
                Group balance after:{' '}
                {voi(
                  BigInt(balance.amount) -
                    amount.fees -
                    (amount.kind === 'pay'
                      ? amount.amount
                      : amount.txns.length === 2
                        ? 28500n
                        : 0n)
                )}
              </Text>
            )}
            {!!source.description && (
              <>
                <MemberText style={styles.muted}>
                  {name(proposer)} wrote:
                </MemberText>
                <Text style={styles.name}>
                  {'"' + plainQuotes(stripDappText(source.description)) + '"'}
                </Text>
              </>
            )}
            {amount.kind === 'change' ? (
              <ChangeWarnings view={amount} address={address} />
            ) : (
              <Text style={styles.warning}>
                Approvals can&apos;t be taken back. If enough people approve,
                this is sent.
              </Text>
            )}
            {details.changedKey && (
              <MemberText style={styles.warning}>
                {name(details.changedKey)}&apos;s key changed since this was
                proposed. Propose again.
              </MemberText>
            )}
            {funding && <Text style={styles.warning}>{funding}</Text>}
            {reason && <Text style={styles.muted}>{approvalCopy[reason]}</Text>}
            <GlassButton
              label={
                proposing
                  ? 'Propose'
                  : row?.pendingApprovals.includes(id)
                    ? 'Send approval again'
                    : 'Approve'
              }
              disabled={!canConfirm || busy || !!waiting}
              loading={busy || !!waiting}
              onPress={() => void confirm()}
            />
          </GlassSurface>
        ) : (
          <Text style={styles.muted}>Loading...</Text>
        )}
      </Animated.ScrollView>
    </>
  );
}
function WindowLine({
  details: { view, round, time },
  scheduled,
}: {
  details: Details;
  scheduled: boolean;
}) {
  const styles = useThemedStyles(groupStyles);
  const clock = useProposalWindow(view, round, time, !scheduled);
  return (
    <Text style={styles.name}>{scheduled ? clock.range : clock.countdown}</Text>
  );
}
