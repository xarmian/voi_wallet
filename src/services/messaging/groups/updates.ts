import nacl from 'tweetnacl';
import type algosdk from 'algosdk';
import { turnTaker } from '../turnTaker';
import type { groupSession, OpenGroup } from './session';
import {
  acceptKeyUpdate,
  oldestFirst,
  reopenKeyNote,
  type AcceptedKeyNote,
} from './trust';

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
    const binding = live.lists.at(note);
    if (!binding) continue;
    const result = reopenKeyNote(note, ring, binding);
    if (result.kind !== 'rejected') install(live, result);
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
  for (const tx of transactions.sort(oldestFirst)) {
    if (!tx.id || holds(live, tx.id)) continue;
    const binding = live.lists.listAt(
      Number(tx.confirmedRound),
      Number(tx.intraRoundOffset)
    );
    const listed = binding?.list.members.find(
      (m) => m.account === tx.sender
    )?.signer;
    if (!binding || !listed) continue;
    const refusal = live.refusedUpdates.get(tx.id);
    if (refusal === null) continue;
    let auth: string | undefined;
    const signer = async (account: string) =>
      (auth ??= await readAuth(account));
    if (
      refusal &&
      refusal.listed === listed &&
      refusal.auth === (await signer(tx.sender))
    )
      continue;
    check(live);
    const key = await acceptKeyUpdate(tx, binding, ring, signer);
    if (live.revoked || ring.revoked) {
      if (key.kind === 'opened') key.groupKey.fill(0);
      check(live);
    }
    if (key.kind === 'rejected') {
      // Only a verified signature binds the indexer's ID to the rejected body.
      if (key.reason === 'context' || key.reason === 'list-id')
        live.refusedUpdates.set(tx.id, null);
      else if (key.reason === 'signature' && auth)
        live.refusedUpdates.set(tx.id, { listed, auth });
    } else if (holds(live, tx.id)) {
      // A sync and a send can read the same update at once.
      if (key.kind === 'opened') key.groupKey.fill(0);
    } else {
      install(live, key);
    }
    await takeTurns();
    check(live);
    if (key.kind === 'rejected' && key.reason === 'auth-unavailable')
      throw Error('Group signer unavailable');
  }
  live.checkedUpdates = true;
}

function install(live: OpenGroup, key: OpenGroup['keys'][number]) {
  const index = live.lists.index(key.note);
  if (
    live.keys.some(
      (k) => live.lists.index(k.note) < index && nacl.verify(k.keyId, key.keyId)
    )
  ) {
    if (key.kind === 'opened') key.groupKey.fill(0);
    return;
  }
  live.keys.push(key);
}
