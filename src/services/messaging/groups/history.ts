import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { getNetworkConfig } from '@/services/network/config';
import { NetworkService } from '@/services/network';
import { sameBytes } from '@/services/transactions/groupAssembly';
import { messagingNetworkId } from '../messagingNetwork';
import { isEarlier } from '../chatKeys';
import { withMessagingDeadline } from '../requestDeadline';
import { decodeNote } from './codec';
import { listHash } from './groupKeys';
import { findNotes, findKeyUpdates } from './notes';
import { readRekeys } from './joinReads';
import { checkGroupRound } from './round';
import { wasRestoredChange } from './groupFile';
import {
  acceptMembers,
  acceptNote,
  oldestFirst,
  originNote,
  payment,
  type Binding,
  type AcceptedKeyNote,
} from './trust';
import { GroupHistory, type groupSession, type OpenGroup } from './session';
import type { GroupNote, GroupRing } from './types';
import type { GroupFile } from './storage';
import { addKeyUpdates, restoreUpdates } from './updates';

type Tx = algosdk.indexerModels.Transaction;
type Position = { round: number; intra: number };
type ReadAuth = (address: string) => Promise<string>;
export type HistoryStatus = 'ok' | 'readOnly' | 'unchecked';
export interface AcceptedChange extends Position {
  readonly txId: string;
  readonly rekeyTo: string;
  readonly lease: string;
  readonly proposal?: GroupNote;
}
const accepted = new WeakMap<AcceptedChange, string>();
export function verifiedChange(change: AcceptedChange, address: string) {
  return accepted.get(change) === address || wasRestoredChange(change, address);
}
function confirmed(
  group: string,
  change: AcceptedChange,
  proposal?: GroupNote
) {
  const { txId, round, intra, rekeyTo, lease } = change;
  const record = Object.freeze({
    txId,
    round,
    intra,
    rekeyTo,
    lease,
    ...(proposal ? { proposal: Object.freeze({ ...proposal }) } : {}),
  });
  accepted.set(record, group);
  return record;
}

export { GroupHistory } from './session';
function verify(tx: Tx, group: string, signer: string) {
  try {
    const p = tx.paymentTransaction,
      m = tx.signature?.multisig;
    const config = getNetworkConfig(messagingNetworkId());
    const genesisHash = algosdk.base64ToBytes(config.genesisHash);
    const round = Number(tx.confirmedRound),
      intra = Number(tx.intraRoundOffset);
    if (
      tx.txType !== 'pay' ||
      tx.sender !== group ||
      p?.receiver !== group ||
      p.amount !== 0n ||
      p.closeRemainderTo ||
      !tx.rekeyTo ||
      tx.lease?.length !== 32 ||
      !tx.id ||
      !Number.isSafeInteger(round) ||
      round <= 0 ||
      !Number.isSafeInteger(intra) ||
      intra < 0 ||
      tx.confirmedRound! < tx.firstValid ||
      tx.confirmedRound! > tx.lastValid ||
      tx.lastValid - tx.firstValid > 1000n ||
      tx.genesisId !== config.genesisId ||
      (tx.genesisHash && !sameBytes(tx.genesisHash, genesisHash)) ||
      m?.version !== 1 ||
      !m.threshold ||
      !m.subsignature ||
      tx.signature?.sig ||
      tx.signature?.pqsig ||
      tx.signature?.logicsig ||
      (tx.authAddr && tx.authAddr.toString() !== signer)
    )
      return;
    // Reconstruct the signed fields from the indexer's payment, including any group ID.
    const txn = algosdk.Transaction.fromEncodingData(
      new Map<string, unknown>([
        ['type', 'pay'],
        ['snd', algosdk.decodeAddress(group)],
        ['rcv', algosdk.decodeAddress(group)],
        ['amt', 0n],
        ['fee', tx.fee],
        ['fv', tx.firstValid],
        ['lv', tx.lastValid],
        ['gen', tx.genesisId],
        ['gh', genesisHash],
        ['lx', tx.lease],
        ['rekey', tx.rekeyTo],
        ['note', tx.note ?? new Uint8Array()],
        ['grp', tx.group],
      ])
    );
    const msig = {
      v: m.version,
      thr: m.threshold,
      subsig: m.subsignature.map((s) => ({ pk: s.publicKey!, s: s.signature })),
    };
    if (
      txn.txID() !== tx.id ||
      !algosdk.verifyMultisig(
        txn.bytesToSign(),
        msig,
        algosdk.decodeAddress(signer).publicKey
      )
    )
      return;
    return {
      txId: tx.id,
      round,
      intra,
      rekeyTo: tx.rekeyTo.toString(),
      lease: algosdk.bytesToBase64(tx.lease),
    };
  } catch {
    return;
  }
}

export async function findOrigin(group: string, ring: GroupRing) {
  const first = (await readRekeys(group, 0, 0)).sort(oldestFirst)[0];
  if (!first || !verify(first, group, group)) return;
  const keys = first.signature!.multisig!.subsignature!.map((s) =>
    algosdk.encodeAddress(s.publicKey!)
  );
  const creates = await findNotes({
    address: group,
    role: 'receiver',
    type: 1,
    maxRound: Number(first.confirmedRound),
  });
  for (const tx of creates.sort(oldestFirst)) {
    if (ring.revoked || oldestFirst(tx, first) >= 0) return;
    const note = await originNote(tx, keys);
    if (note) return note;
  }
}

export function keyNotes(live: OpenGroup, type: 2 | 11) {
  return live.keys
    .map((k) => k.note)
    .filter((note) => {
      const fields = decodeNote(note.note);
      return fields && fields !== 'unknown' && fields.type === type;
    });
}
export function listProofs(live: OpenGroup) {
  return { changes: live.lists.changes, listNotes: keyNotes(live, 11) };
}

function cachedList(lists: GroupHistory, change: AcceptedChange, i: number) {
  return lists.changes[i]?.txId === change.txId
    ? lists.lists[i + 1]
    : undefined;
}

export async function refreshHistory(
  session: ReturnType<typeof groupSession>,
  live: OpenGroup,
  file: GroupFile | undefined,
  readAuth: ReadAuth,
  reads = { readRekeys, findNotes },
  local: readonly GroupNote[] = []
) {
  const { account, ring, check } = session;
  const group = live.create.note.receiver;
  const saved = file?.create.txId === live.create.note.txId ? file : undefined;
  const base =
    live.lists.changes.length > (saved?.changes.length ?? 0)
      ? live.lists.changes
      : (saved?.changes ?? []);
  const since = base.at(-1)?.round ?? live.create.note.round;
  const lists = new GroupHistory(live.lists.lists[0]);
  let status: HistoryStatus = 'ok';
  const changes = [...base];
  const ids = new Set(base.map((c) => c.txId));
  const signer = () => changes.at(-1)?.rekeyTo ?? group;
  async function applyRekeys(txs: Tx[]) {
    await checkGroupRound(
      txs.reduce(
        (n, t) =>
          t.confirmedRound && t.confirmedRound > n ? t.confirmedRound : n,
        0n
      )
    );
    check(live);
    for (const tx of txs.sort(oldestFirst)) {
      if (tx.id && ids.has(tx.id)) continue;
      const next = verify(tx, group, signer());
      if (!next || !isEarlier(changes.at(-1) ?? live.create.note, next))
        return false;
      changes.push(next);
      ids.add(next.txId);
    }
    return true;
  }
  try {
    const [auth, txs] = await Promise.all([
      readAuth(group),
      reads.readRekeys(group, since, since),
    ]);
    if (!(await applyRekeys(txs))) status = 'readOnly';
    else if (signer() !== auth) {
      // The indexer may not have reached the round of the node's signer yet.
      const round = await withMessagingDeadline(
        NetworkService.getInstance(messagingNetworkId()).getLastRound(),
        'group node round'
      );
      check(live);
      const complete = await reads.readRekeys(group, round, since);
      if (!(await applyRekeys(complete)) || signer() !== auth)
        status = 'readOnly';
    }
  } catch {
    status = 'unchecked';
  }
  check(live);
  const rows: GroupNote[] = local.filter(
    (n) => n.receiver === group && n.note.startsWith('voi-grp:v1:CgAA')
  );
  let indexed: Tx[] = [];
  const retained = [...(saved?.listNotes ?? []), ...keyNotes(live, 11)];
  for (const c of changes) if (c.proposal) rows.push(c.proposal);
  if (changes.length) {
    // A proposal can precede confirmation by many rounds. Retry from the
    // start of its signing list while a previously visible list is missing.
    const gap = changes.findIndex(
      (c, i) => !c.proposal && !!live.lists.lists[i]
    );
    const minRound =
      gap < 0 ? since : (changes[gap - 1]?.round ?? live.create.note.round);
    try {
      const query = { address: group, role: 'receiver' as const, minRound };
      const [proposals, members] = await Promise.all([
        changes.some((c, i) => !cachedList(live.lists, c, i))
          ? reads.findNotes({ ...query, type: 10 })
          : [],
        reads.findNotes({ ...query, type: 11 }),
      ]);
      indexed = members;
      for (const tx of proposals) {
        const row = payment(tx);
        if (row) rows.push(row);
      }
    } catch {
      status = 'unchecked';
    }
  }
  check(live);
  const previous = live.lists;
  const work = { ...live, lists };
  const knownIds = new Set(live.keys.map((k) => k.note.txId));
  let fee: bigint | undefined;
  const restored = saved?.keyUpdates ?? [];
  for (const [i, c] of changes.entries()) {
    const before = lists.current;
    const after = changes[i + 1];
    const cached = cachedList(previous, c, i);
    let binding: Binding | undefined = cached;
    let source: GroupNote | undefined = cached
      ? previous.changes[i].proposal
      : undefined;
    if (before && !binding) {
      const inRange = (n: Position) =>
        isEarlier(before.note, n) && isEarlier(n, c);
      await restoreUpdates(session, work, restored.filter(inRange));
      const candidates = rows.filter(inRange);
      let searchedUpdates = false;
      for (const row of candidates) {
        if (!before.list.members.some((m) => m.account === row.sender))
          continue;
        const fields = decodeNote(row.note);
        if (!fields || fields === 'unknown' || fields.type !== 10) continue;
        try {
          if (
            !searchedUpdates &&
            !lists
              .keysFor(live.keys)
              .some((k) => nacl.verify(fields.keyId, k.keyId))
          ) {
            searchedUpdates = true;
            const updates = await findKeyUpdates(
              group,
              before.list.members,
              before.note.round
            );
            await addKeyUpdates(
              session,
              work,
              updates.filter((t) =>
                inRange({
                  round: Number(t.confirmedRound),
                  intra: Number(t.intraRoundOffset),
                })
              ),
              readAuth
            );
          }
          fee ??= BigInt(
            (
              await withMessagingDeadline(
                NetworkService.getInstance(
                  messagingNetworkId()
                ).getSuggestedParams(),
                'group minimum fee'
              )
            ).minFee
          );
          const event = await acceptNote(
            row,
            before,
            lists.keysFor(live.keys),
            account,
            readAuth,
            undefined,
            { minFee: fee, readPayment: async () => undefined }
          );
          if (
            event.kind !== 'proposal' ||
            event.type !== 10 ||
            event.view.id !== c.txId
          )
            continue;
          const digest = listHash(group, event.change);
          if (algosdk.bytesToBase64(digest) !== c.lease) continue;
          binding = {
            list: event.view.list,
            listHash: digest,
            raw: event.change,
            note: { ...row, round: c.round, intra: c.intra },
          };
          source = row;
          break;
        } catch {
          status = 'unchecked';
        }
      }
    }
    check(live);
    const members = new Map<string, Tx | AcceptedKeyNote>();
    for (const n of [...indexed, ...retained]) {
      const row = 'txId' in n ? n : payment(n);
      if (
        row &&
        row.receiver === group &&
        row.round > c.round &&
        (!after || isEarlier(row, after))
      )
        members.set(row.txId, n);
    }
    for (const [id, n] of members) {
      if (binding && knownIds.has(id)) continue;
      let result;
      try {
        result = await acceptMembers(n, c, binding, ring, readAuth);
      } catch {
        status = 'unchecked';
        continue;
      }
      check(live);
      if (!result) continue;
      const { key } = result;
      if (key.kind === 'opened') {
        binding ??= result.binding;
        source ??= key.note;
      }
      if (
        knownIds.has(key.note.txId) ||
        live.keys.some(
          (k) => lists.index(k.note) < i + 1 && nacl.verify(k.keyId, key.keyId)
        )
      ) {
        if (key.kind === 'opened') key.groupKey.fill(0);
        continue;
      }
      live.keys.push(key);
      knownIds.add(key.note.txId);
    }
    check(live);
    lists.changes.push(confirmed(group, c, source));
    lists.lists.push(binding);
  }
  check(live);
  let joined = false;
  let removed = false;
  for (const entry of lists.lists) {
    if (!entry) {
      // Later lists can be sealed to the remaining members after removal.
      if (joined && !removed && status === 'ok') status = 'readOnly';
      continue;
    }
    const member = entry.list.members.some((m) => m.account === account);
    if (member) joined = true;
    removed = joined && !member;
  }
  if (!lists.current && !removed && status === 'ok') status = 'readOnly';
  if (previous.changes.length !== changes.length) {
    live.verifiedResponses.clear();
    live.earlyApprovals.clear();
    live.pendingApprovals.clear();
    live.alertTime = undefined;
    live.messages = [];
    live.accepts = [];
    live.proposals = [];
    live.changeProposals = [];
    live.allProposals = [];
    live.searchedHistory = false;
  }
  if (live.lists !== previous) throw Error('Group history changed. Try again.');
  live.lists = lists;
  live.create.history = lists;
  live.historyStatus = status;
  live.membership =
    status !== 'ok'
      ? 'unknown'
      : lists.current?.list.members.some((m) => m.account === account)
        ? 'member'
        : 'removed';
  if (live.create.closedOrigin && lists.current)
    live.create.list = lists.current.list;
  return live;
}
