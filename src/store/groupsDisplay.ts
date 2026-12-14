import type { ChatKeyPosition } from '@/services/messaging/chatKeyRecords';
import { isEarlier } from '@/services/messaging/chatKeys';
import type { OpenGroup } from '@/services/messaging/groups/session';
import type { LocalGroup } from '@/services/messaging/groups/storage';
import type { GroupNote } from '@/services/messaging/groups/types';

type Line = Pick<GroupNote, 'txId' | 'sender' | 'round' | 'intra' | 'time'>;
interface Details {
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

export interface GroupRow extends Details {
  group: string;
  creator: string;
  createRound: number;
  messages: (Line & { text: string; direction: 'sent' | 'received' })[];
  joins: Line[];
  keyChanges: (Line & { changed: string[] })[];
  unreadable: Line[];
  unknown: boolean;
  leftOut: string[];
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

export function details({ create }: OpenGroup) {
  const { name, threshold, members } = create.list;
  return {
    name,
    threshold,
    createdAt: create.note.time,
    members: members.map(({ account, signer }) => ({ account, signer })),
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
    joins: [],
    keyChanges: [],
    unreadable: [],
    unknown: false,
    leftOut: [],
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
        ).length
      : 0,
  };
}

export function openedRow(
  account: string,
  live: OpenGroup,
  row: GroupRow
): GroupRow {
  const { messages, accepts, unreadable, unknown, olderDropped, newest } = live;
  const { members } = live.create.list;
  const keys = live.keys.slice().sort((a, b) => order(a.note, b.note));
  const latest = keys.at(-1)!;
  const leftOut =
    latest.kind === 'opened'
      ? members
          .filter((_, i) => !latest.keys[i].some(Boolean))
          .map((m) => m.account)
      : [];
  const keyChanges = keys.slice(1).map((key, index) => {
    const before = keys[index];
    const changed =
      key.kind === 'opened' && before.kind === 'opened'
        ? members
            .filter((_, i) =>
              key.keys[i].some((byte, j) => byte !== before.keys[i][j])
            )
            .map((m) => m.account)
        : [];
    return { ...line(key.note), changed };
  });
  const ids = new Set(messages.map((m) => m.note.txId));
  return {
    ...row,
    ...details(live),
    loading: false,
    failed: false,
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
    keyChanges,
    unknown,
    leftOut,
    olderDropped: !!olderDropped,
    newest: newest && { round: newest.round, intra: newest.intra },
    latestActivity: newest?.time ?? live.create.note.time,
    outgoing: row.outgoing.filter((m) => !m.txId || !ids.has(m.txId)),
  };
}
