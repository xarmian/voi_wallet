import type { GroupRow } from '@/store/groupsStore';
import type { Message } from '@/services/messaging/types';

type Item = { id: string } & (
  | {
      kind: 'proposal';
      state: GroupRow['proposals'][number] | GroupRow['localProposals'][number];
    }
  | { kind: 'changed'; change: GroupRow['changes'][number] }
  | { kind: 'message'; message: Message; sender: string }
  | { kind: 'created' | 'joined' | 'updated'; sender: string }
  | { kind: 'unreadable'; count: number }
  | { kind: 'unknown' }
);
type Event = { round: number; intra: number; item: Item };

export function groupTimeline(row: GroupRow, address: string) {
  const events: Event[] = [];
  for (const change of row.changes)
    events.push({
      ...change,
      item: { kind: 'changed', id: 'changed-' + change.txId, change },
    });
  for (const state of row.proposals)
    events.push({
      round: state.note.round,
      intra: state.note.intra,
      item: { kind: 'proposal', id: 'proposal-' + state.view.id, state },
    });
  for (const m of row.messages)
    events.push({
      ...m,
      item: {
        kind: 'message',
        id: m.txId,
        sender: m.sender,
        message: {
          id: m.txId,
          threadId: row.group,
          direction: m.direction,
          content: m.text,
          timestamp: m.time,
          confirmedRound: m.round,
          status: 'confirmed',
        },
      },
    });
  for (const join of row.joins)
    events.push({
      ...join,
      item: { kind: 'joined', id: join.txId, sender: join.sender },
    });
  for (const key of row.keyChanges)
    events.push({
      ...key,
      item: { kind: 'updated', id: key.txId, sender: key.sender },
    });
  for (const missed of row.unreadable)
    events.push({
      ...missed,
      item: { kind: 'unreadable', id: missed.txId, count: 1 },
    });
  events.sort((a, b) => a.round - b.round || a.intra - b.intra);
  const lines: Item[] = row.closedOrigin
    ? []
    : [{ kind: 'created', id: 'created', sender: row.creator }];
  for (const { item } of events) {
    const last = lines.at(-1);
    if (item.kind === 'unreadable' && last?.kind === 'unreadable') last.count++;
    else lines.push(item);
  }
  if (row.unknown) lines.push({ kind: 'unknown', id: 'unknown' });
  for (const m of row.outgoing)
    lines.push({
      kind: 'message',
      id: 'local-' + m.id,
      sender: address,
      message: {
        id: m.status === 'confirmed' ? (m.txId ?? 'pending-' + m.id) : m.id,
        threadId: row.group,
        content: m.text,
        direction: 'sent',
        timestamp: m.attemptedAt,
        status: m.status === 'unsettled' ? 'pending' : m.status,
        unsettled: m.status === 'unsettled',
      },
    });
  for (const state of row.localProposals) {
    lines.push({ kind: 'proposal', id: 'proposal-' + state.view.id, state });
  }
  return lines.reverse();
}
