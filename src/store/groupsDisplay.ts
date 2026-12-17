import type { ChatKeyPosition } from '@/services/messaging/chatKeyRecords';
import { isEarlier } from '@/services/messaging/chatKeys';
import { exportRecord } from '@/services/messaging/groups/exportRecord';
import type {
  LocalProposal,
  OpenGroup,
} from '@/services/messaging/groups/session';
import type { LocalGroup } from '@/services/messaging/groups/storage';
import type { GroupNote, GroupList } from '@/services/messaging/groups/types';

type Line = Pick<GroupNote, 'txId' | 'sender' | 'round' | 'intra' | 'time'>;
interface Details {
  inviter?: string;
  name?: string;
  threshold?: number;
  members?: { account: string; signer: string }[];
  createdAt?: number;
}

export interface GroupInvite extends Details {
  group: string;
  creator: string;
  createRound: number;
  section: 'known' | 'unknown' | 'ignored';
  cannotOpen: boolean;
  failed: boolean;
  waiting: boolean;
  joining: boolean;
}

export interface OutgoingMessage {
  id: string;
  text: string;
  attemptedAt: number;
  txId?: string;
  status: 'pending' | 'confirmed' | 'failed' | 'unsettled';
}

export type LocalCard = Pick<
  LocalProposal,
  'view' | 'proposal' | 'submittedAt' | 'confirmedAt' | 'maxFee'
> & { status: LocalProposal['status'] | 'membersChanged' };

export function proposalDisplay(live: OpenGroup) {
  return {
    proposals: live.allProposals,
    localProposals: Array.from(
      live.localProposals?.values() ?? [],
      ({
        view,
        proposal,
        status,
        submittedAt,
        confirmedAt,
        maxFee,
        revision,
      }): LocalCard => ({
        view,
        proposal,
        status:
          revision === live.lists.changes.at(-1)?.txId
            ? status
            : 'membersChanged',
        submittedAt,
        confirmedAt,
        maxFee,
      })
    ),
    localApprovals: [...(live.localApprovals?.keys() ?? [])],
    pendingApprovals: [...(live.pendingApprovals?.keys() ?? [])],
    proposalRound: live.proposalRound,
    proposalTime: live.proposalTime,
  };
}

export interface GroupRow extends Details {
  account?: string;
  record?: ReturnType<typeof exportRecord>;
  list?: GroupList;
  rawList?: Uint8Array;
  historyStatus?: OpenGroup['historyStatus'];
  membership?: OpenGroup['membership'];
  alerts: OpenGroup['alerts'];
  changes: {
    txId: string;
    round: number;
    intra: number;
    added: string[];
    removed: string[];
    threshold: number;
    size: number;
  }[];
  closedOrigin?: boolean;
  inviteChange?: string;
  proposals: OpenGroup['allProposals'];
  localProposals: LocalCard[];
  localApprovals: string[];
  pendingApprovals: string[];
  proposalRound?: number;
  proposalTime?: number;
  group: string;
  creator: string;
  createRound: number;
  messages: (Line & { text: string; direction: 'sent' | 'received' })[];
  joins: Line[];
  keyChanges: Line[];
  unreadable: Line[];
  unknown: boolean;
  olderDropped: boolean;
  latestActivity: number;
  newest?: ChatKeyPosition;
  readTo?: ChatKeyPosition;
  unreadCount: number;
  hidden: boolean;
  muted: boolean;
  loading: boolean;
  failed: boolean;
  outgoing: OutgoingMessage[];
}

export function groupRestriction(row: GroupRow | null) {
  if (row?.historyStatus === 'unchecked') return "Couldn't check this group";
  if (row?.historyStatus === 'readOnly')
    return "This group's approvers were changed outside Voi Wallet, so it can't be used here.";
  if (row?.membership === 'removed')
    return "You're no longer a member of this group. You can still read what was sent before.";
}

export function details({ create, lists, inviter, membership }: OpenGroup) {
  const binding =
    lists.current ??
    (membership === 'removed' ? lists.lists.filter(Boolean).at(-1) : undefined);
  const { name, threshold, members } = binding?.list ?? {};
  return {
    name,
    threshold,
    inviter,
    createdAt: create.note.time,
    members: members?.map(({ account, signer }) => ({ account, signer })),
  };
}

const order = (a: ChatKeyPosition, b: ChatKeyPosition) =>
  a.round - b.round || a.intra - b.intra;
const line = ({ txId, sender, round, intra, time }: GroupNote): Line => ({
  txId,
  sender,
  round,
  intra,
  time,
});

export function localRow(
  group: string,
  local: LocalGroup,
  previous?: GroupRow
): GroupRow {
  const readTo = local.readTo;
  const messages = previous?.messages ?? [];
  return {
    group,
    creator: local.creator,
    createRound: local.createRound,
    messages,
    alerts: [],
    changes: [],
    proposals: [],
    pendingApprovals: [],
    localProposals: [],
    localApprovals: [],
    joins: [],
    keyChanges: [],
    unreadable: [],
    unknown: false,
    olderDropped: false,
    latestActivity: 0,
    loading: true,
    failed: false,
    outgoing: [],
    ...previous,
    readTo,
    hidden: !!local.hidden,
    muted: !!local.muted,
    unreadCount: readTo
      ? messages.filter(
          (m) => m.direction === 'received' && isEarlier(readTo, m)
        ).length +
        (previous?.proposals.filter(
          (p) => p.proposer !== previous.account && isEarlier(readTo, p.note)
        ).length ?? 0)
      : 0,
  };
}

function membershipChanges(live: OpenGroup) {
  return live.lists.changes.flatMap(({ txId, round, intra }, index) => {
    const before = live.lists.lists[index]?.list;
    const after = live.lists.lists[index + 1]?.list;
    if (!after) return [];
    const accounts = after.members.map((m) => m.account);
    const previous = before?.members.map((m) => m.account);
    return [
      {
        txId,
        round,
        intra,
        threshold: after.threshold,
        size: accounts.length,
        added: previous ? accounts.filter((a) => !previous.includes(a)) : [],
        removed: previous?.filter((a) => !accounts.includes(a)) ?? [],
      },
    ];
  });
}

export function openedRow(
  account: string,
  live: OpenGroup,
  row: GroupRow
): GroupRow {
  const { messages, accepts, unreadable, unknown, olderDropped, newest } = live;
  const ids = new Set(messages.map((m) => m.note.txId));
  return {
    ...row,
    ...details(live),
    loading: false,
    failed: !!live.proposalReadFailed,
    account,
    list: live.lists.current?.list,
    rawList: live.lists.current?.raw,
    membership: live.membership,
    historyStatus: live.historyStatus,
    closedOrigin: !live.lists.lists[0],
    changes: membershipChanges(live),
    alerts: live.alerts.map((alert) => ({ ...alert })),
    inviteChange:
      live.lists.changes.length &&
      !live.lists
        .keysFor(live.keys)
        .some((k) => k.note.note.startsWith('voi-grp:v1:CwAA'))
        ? live.lists.changes.at(-1)?.txId
        : undefined,
    record: live.lists.current ? exportRecord(live.create) : undefined,
    ...proposalDisplay(live),
    messages: messages
      .map(({ note, text }) => ({
        ...line(note),
        text,
        direction:
          note.sender === account ? ('sent' as const) : ('received' as const),
      }))
      .sort(order),
    joins: accepts.map(line).sort(order),
    unreadable: unreadable.map(line).sort(order),
    keyChanges: live.keys
      .filter(
        (key) =>
          key.note.txId !== live.create.note.txId &&
          !key.note.note?.startsWith('voi-grp:v1:CwAA')
      )
      .map((key) => line(key.note))
      .sort(order),
    unknown,
    olderDropped: !!olderDropped,
    newest: newest && { round: newest.round, intra: newest.intra },
    latestActivity: newest?.time ?? live.create.note.time,
    outgoing: row.outgoing.filter((m) => !m.txId || !ids.has(m.txId)),
  };
}
