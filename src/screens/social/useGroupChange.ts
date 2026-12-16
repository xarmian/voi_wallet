import { useEffect, useMemo, useRef, useState } from 'react';
import algosdk from 'algosdk';
import {
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import {
  blockTime,
  proposalWindow,
} from '@/services/messaging/groups/blockTime';
import { buildChange } from '@/services/messaging/groups/changeShape';
import { listBytes, parseList } from '@/services/messaging/groups/groupKeys';
import {
  MAX_GROUP_MEMBERS,
  type GroupList,
  type Member,
} from '@/services/messaging/groups/types';
import { groupRestriction, type GroupRow } from '@/store/groupsDisplay';
import { useGroupThread } from '@/store/groupsStore';
import {
  useGroupRead,
  type GroupNavigation,
  type GroupProps,
} from './GroupRoute';
import { useGroupMembers } from './useGroupMembers';
import { useMemberNames } from './useMemberNames';
import {
  approvalCopy,
  balanceReason,
  groupNetwork,
  holdDraft,
  noteFee,
  useApprovalReason,
  useChangeFee,
  useGroupBalance,
  usePaymentSignal,
} from './useGroupProposals';

async function draftChange(
  group: string,
  account: string,
  current: GroupList,
  proposed: GroupList,
  until: number | undefined,
  description: string
) {
  const network = groupNetwork();
  const [params, round, seconds] = await Promise.all([
    network.getSuggestedParams(),
    network.getLastRound(),
    blockTime(),
  ]);
  const window = proposalWindow(round, seconds, Date.now(), until);
  const next = { ...proposed, name: current.name };
  const txn = buildChange(
    group,
    current,
    next,
    { ...params, flatFee: true, fee: params.minFee },
    window
  );
  const change = listBytes(next);
  const draft = {
    group,
    account,
    description,
    txns: [txn],
    window: window.window,
    change,
    current: listBytes(current),
  };
  const fee = await noteFee(account, group, {
    type: 10,
    change,
    proposal: {
      description,
      window: window.window,
      txns: [txn.toByte()],
      signatures: [new Uint8Array(64)],
    },
  });
  return { draft, fee };
}

function useDraftInputs(row: GroupRow | null) {
  const list = row?.list;
  const raw = row?.rawList;
  const listKey = list && algosdk.bytesToBase64(raw ?? listBytes(list));
  const alerts = row?.alerts.filter((a) => a.kind === 'changed');
  const alertKey = alerts
    ?.map(({ account, signer, chatKey }) =>
      [account, signer, chatKey && algosdk.bytesToBase64(chatKey)].join(':')
    )
    .join(',');
  // Polls replace the row, including unchanged keys and list bytes.
  const [inputs, setInputs] = useState({
    listKey,
    alertKey,
    list,
    raw,
    alerts,
  });
  if (inputs.listKey !== listKey || inputs.alertKey !== alertKey) {
    const next = { listKey, alertKey, list, raw, alerts };
    setInputs(next);
    return next;
  }
  return inputs;
}

export function useGroupChange({ group, address, ready }: GroupProps) {
  const navigation = useNavigation<GroupNavigation>();
  const { params } =
    useRoute<RouteProp<FriendsStackParamList, 'GroupChange'>>();
  const row = useGroupThread(group);
  const read = useGroupRead(group, ready);
  const { list: current, raw, alerts } = useDraftInputs(row);
  const signingList = useMemo(
    () => (raw ? parseList(raw) : current),
    [raw, current]
  );
  const reason = useApprovalReason(row, address, ready, {
    backgroundRefresh: true,
  });
  const { balance, failed, retry: retryBalance } = useGroupBalance(row, ready);
  const { fee, retryFee } = useChangeFee(ready);
  const signal = usePaymentSignal();
  const [removed, setRemoved] = useState<string[]>(
    params.remove ? [params.remove] : []
  );
  const [updates, setUpdates] = useState<string[]>(
    params.update ? [params.update] : []
  );
  const [edited, setEdited] = useState<number>();
  const [description, setDescription] = useState('');
  const [until, setUntil] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const additions = useGroupMembers(address, ready, true);
  const { choices } = additions;
  const name = useMemberNames([
    ...(current?.members.map((m) => m.account) ?? []),
    ...additions.accounts,
  ]);
  const n =
    (current?.members.filter((m) => !removed.includes(m.account)).length ?? 0) +
    choices.length;
  const k = Math.max(1, Math.min(edited ?? current?.threshold ?? 1, n));
  const full = n >= MAX_GROUP_MEMBERS;
  const next = useMemo(() => {
    if (!current || n < 2 || n > MAX_GROUP_MEMBERS) return;
    const members: Member[] = [];
    for (const m of current.members) {
      if (removed.includes(m.account)) continue;
      const alert = alerts?.find((a) => a.account === m.account);
      members.push(
        updates.includes(m.account) && alert?.signer && alert.chatKey
          ? { account: m.account, signer: alert.signer, chatKey: alert.chatKey }
          : m
      );
    }
    for (const { address: account, signer, chatKey } of choices) {
      if (
        !signer ||
        !chatKey ||
        current.members.some((m) => m.account === account)
      )
        return;
      members.push({ account, signer, chatKey });
    }
    if (
      k === current.threshold &&
      members.length === current.members.length &&
      members.every((m, i) => m.signer === current.members[i].signer)
    )
      return;
    return { members, name: current.name, threshold: k };
  }, [current, removed, updates, alerts, k, n, choices]);
  const duplicate = next?.members.find((m, i) =>
    next.members.some((p, j) => j < i && m.signer === p.signer)
  );
  const problem =
    groupRestriction(row) ??
    (reason
      ? approvalCopy[reason]
      : failed
        ? "Couldn't read the group balance."
        : balanceReason(balance, fee)) ??
    (n < 2
      ? 'A group needs at least 2 people.'
      : n > MAX_GROUP_MEMBERS
        ? 'A group can have up to 16 people.'
        : (additions.blocking?.reason ??
          (duplicate
            ? `${name(duplicate.account)} shares a key with another member.`
            : undefined)));
  const request = useMemo(
    () =>
      signingList && next && !problem
        ? { current: signingList, next, description, until, attempt }
        : undefined,
    [signingList, next, problem, description, until, attempt]
  );
  const [quote, setQuote] = useState<{
    request: typeof request;
    fee?: bigint;
    error?: string;
  }>();
  const [busy, setBusy] = useState(false);
  const building = useRef(false);
  const release = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => release.current?.(), []);
  useEffect(() => {
    if (!request) return;
    let active = true;
    const run = () =>
      void draftChange(
        group,
        address,
        request.current,
        request.next,
        request.until,
        request.description
      ).then(
        ({ fee }) => {
          if (active) setQuote({ request, fee });
        },
        (error) => {
          if (active)
            setQuote({
              request,
              error:
                error instanceof Error &&
                error.message.startsWith('Choose a time')
                  ? error.message
                  : "Couldn't check the fee. Try again.",
            });
        }
      );
    const timer = request.description ? setTimeout(run, 300) : undefined;
    if (!timer) run();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [group, address, request]);
  const shown = quote?.request === request ? quote : undefined;
  const valid = !!request && read.finished && !busy && shown?.fee !== undefined;
  async function review() {
    const active = signal.current;
    if (!valid || !request || !active || active.aborted || building.current)
      return;
    building.current = true;
    setBusy(true);
    try {
      const { draft } = await draftChange(
        group,
        address,
        request.current,
        request.next,
        request.until,
        request.description
      );
      if (active.aborted) return;
      release.current?.();
      release.current = holdDraft(draft);
      navigation.navigate('GroupProposalReview', {
        groupAddress: group,
        mode: 'propose',
        proposalId: draft.txns[0].txID(),
      });
    } catch {
      if (!active.aborted)
        setQuote({
          request,
          error: "Couldn't prepare this change. Try again.",
        });
    } finally {
      building.current = false;
      setBusy(false);
    }
  }
  const waiting = [
    ...(row?.proposals ?? []),
    ...(row?.localProposals ?? []),
  ].filter((p) =>
    ['waiting', 'scheduled', 'sending', 'posting'].includes(p.status)
  );
  return {
    current,
    alerts: row?.alerts,
    name,
    additions,
    removed,
    updates,
    k,
    n,
    full,
    description,
    setDescription,
    until,
    setUntil,
    setEdited,
    toggleRemoval: (account: string) =>
      setRemoved((old) => toggle(old, account)),
    toggleUpdate: (account: string) =>
      setUpdates((old) => toggle(old, account)),
    waitingChange: waiting.some((p) => p.view.kind === 'change'),
    waitingPayment: waiting.some((p) => p.view.kind !== 'change'),
    fee,
    note: shown?.fee,
    problem: problem ?? shown?.error,
    valid,
    busy,
    review,
    retry:
      failed ||
      fee === null ||
      shown?.error ||
      row?.historyStatus === 'unchecked' ||
      (read.finished && !current)
        ? () => {
            setAttempt((t) => t + 1);
            read.retry();
            retryBalance();
            retryFee();
          }
        : undefined,
  };
}
function toggle(items: string[], account: string) {
  return items.includes(account)
    ? items.filter((a) => a !== account)
    : [...items, account];
}
