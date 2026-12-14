import type algosdk from 'algosdk';
import { turnTaker } from '../turnTaker';
import type { groupSession, OpenGroup } from './session';
import { acceptKeyUpdate, reopenKeyNote, type AcceptedKeyNote } from './trust';

type Session = ReturnType<typeof groupSession>;

const holds = (live: OpenGroup, txId: string) =>
  live.keys.some((k) => k.note.txId === txId);

export async function restoreUpdates(
  { check, ring }: Session,
  live: OpenGroup,
  notes: AcceptedKeyNote[],
  takeTurns = turnTaker()
) {
  for (const note of notes) {
    if (holds(live, note.txId)) continue;
    const result = reopenKeyNote(note, ring, live.create);
    if (result.kind !== 'rejected') live.keys.push(result);
    await takeTurns();
    check(live);
  }
}

export async function addKeyUpdates(
  { check, ring }: Session,
  live: OpenGroup,
  transactions: algosdk.indexerModels.Transaction[],
  readAuth: (account: string) => Promise<string>,
  takeTurns = turnTaker()
) {
  for (const tx of transactions) {
    if (
      !tx.id ||
      live.refusedUpdates.has(tx.id) ||
      !live.create.list.members.some((m) => m.account === tx.sender) ||
      holds(live, tx.id)
    )
      continue;
    const key = await acceptKeyUpdate(tx, live.create, ring, readAuth);
    if (live.revoked || ring.revoked) {
      if (key.kind === 'opened') key.groupKey.fill(0);
      check(live);
    }
    if (key.kind === 'rejected') {
      // Only a verified signature binds the indexer's ID to the rejected body.
      if (key.reason === 'context' || key.reason === 'list-id')
        live.refusedUpdates.add(tx.id);
      if (key.reason === 'auth-unavailable')
        throw Error('Group signer unavailable');
      continue;
    }
    // A sync and a send can read the same update at once.
    if (holds(live, tx.id)) {
      if (key.kind === 'opened') key.groupKey.fill(0);
      continue;
    }
    live.keys.push(key);
    await takeTurns();
    check(live);
  }
  live.checkedUpdates = true;
}
