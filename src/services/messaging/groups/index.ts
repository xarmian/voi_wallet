import type algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { readAuthAddress, type ChatKeyPosition } from '../chatKeyRecords';
import { isEarlier } from '../chatKeys';
import { withMessagingDeadline } from '../requestDeadline';
import { turnTaker } from '../turnTaker';
import { decodeNote } from './codec';
import { findNotes, readNewNotes } from './notes';
import { groupSession, type OpenGroup } from './session';
import {
  mergeAccountGroups,
  readAccountGroups,
  readBlocked,
  readGroup,
  saveGroup,
  updateAccountGroups,
  type AccountGroups,
  type GroupSnapshot,
} from './storage';
import {
  acceptCreate,
  acceptKeyUpdate,
  acceptNote,
  newestKey,
  payment,
  reopenKeyNote,
} from './trust';
import type { GroupNote, GroupRing } from './types';

type Transaction = algosdk.indexerModels.Transaction;
type Session = ReturnType<typeof groupSession>;
interface Options {
  known?: ReadonlySet<string>;
  includeUnknown?: boolean;
  refresh?: boolean;
}
interface Invitation {
  group: string;
  row: GroupNote;
  tx: Transaction;
}
const initial = { id: null, round: null };
const auth = (a: string) =>
  withMessagingDeadline(readAuthAddress(a, { fresh: true }), 'group signer');
const position = ({ round, intra }: ChatKeyPosition) => ({ round, intra });
const member = (live: OpenGroup, sender: string) =>
  live.create.list.members.some((m) => m.account === sender);
const newestFirst = (a: ChatKeyPosition, b: ChatKeyPosition) =>
  b.round - a.round || b.intra - a.intra;

class Reader {
  private searched = new Set<string>();
  private joins?: Transaction[];
  private deferredCreates = new Map<string, Transaction[]>();
  private takeTurns = turnTaker();

  constructor(
    private session: Session,
    private data: AccountGroups
  ) {}

  private async updates(live: OpenGroup) {
    const { check, ring } = this.session;
    const address = live.create.note.receiver;
    if (this.searched.has(address)) return;
    const transactions = await findNotes({
      address,
      role: 'receiver',
      type: 2,
      minRound: newestKey(live.keys).note.round,
    });
    check(live);
    this.searched.add(address);
    const known = new Set(live.keys.map((k) => k.note.txId));
    for (const tx of transactions) {
      if (!member(live, tx.sender) || !tx.id || known.has(tx.id)) continue;
      const key = await acceptKeyUpdate(tx, live.create, ring, auth);
      if (live.revoked || ring.revoked) {
        if (key.kind === 'opened') key.groupKey.fill(0);
        check(live);
      }
      if (key.kind === 'rejected') {
        if (key.reason === 'auth-unavailable')
          throw Error('Group signer unavailable');
        continue;
      }
      known.add(tx.id);
      live.keys.push(key);
      await this.takeTurns();
      check(live);
    }
    live.checkedUpdates = true;
  }

  private async open(
    address: string,
    saved: GroupSnapshot | null,
    invite?: Transaction,
    candidates?: Transaction[]
  ) {
    const { ring, check, get, install } = this.session;
    let live = get(address);
    if (!live) {
      if (saved) {
        const create = reopenKeyNote(saved.file.create, ring);
        if (create.kind === 'rejected') return;
        live = install(create);
      } else {
        const round = Number(
          invite?.confirmedRound ?? this.data.groups[address]?.createRound
        );
        const txs =
          candidates ??
          (await findNotes({
            address,
            role: 'receiver',
            type: 1,
            minRound: round,
            maxRound: round,
          }));
        check();
        const create = await acceptCreate({ candidates: txs, invite, ring });
        if (create.kind === 'rejected') {
          check();
          return;
        }
        live = install(create);
      }
    }
    check(live);
    const held = new Set(live.keys.map((k) => k.note.txId));
    for (const note of saved?.file.keyUpdates ?? []) {
      if (held.has(note.txId)) continue;
      const result = reopenKeyNote(note, ring, live.create);
      if (result.kind !== 'rejected') live.keys.push(result);
      await this.takeTurns();
      check(live);
    }
    if (!live.checkedUpdates) {
      await this.updates(live);
      check(live);
    }
    if (
      !saved ||
      live.keys.some(
        (k) =>
          k !== live.create &&
          !saved.file.keyUpdates.some((n) => n.txId === k.note.txId)
      )
    ) {
      await saveGroup(
        live.create.note,
        live.keys.slice(1).map((k) => k.note),
        [],
        saved?.file.cursor ?? initial
      );
      check(live);
    }
    return live;
  }

  private async verifyJoin(live: OpenGroup) {
    const { account, check } = this.session;
    for (const tx of this.joins ?? []) {
      if (
        tx.sender !== account ||
        tx.paymentTransaction?.receiver !== live.create.note.receiver
      )
        continue;
      const result = await acceptNote(
        tx,
        live.create,
        live.keys,
        account,
        auth
      );
      check(live);
      if (result.kind === 'accept') return position(result.note);
    }
  }

  private async discoverGroup(
    group: string,
    invite?: Invitation,
    candidates?: Transaction[]
  ) {
    const { account, check } = this.session;
    const local = this.data.groups[group];
    if (local?.state === 'ignored') return;
    const saved = await readGroup(group);
    check();
    if (
      saved &&
      invite &&
      (saved.file.create.sender !== invite.row.sender ||
        saved.file.create.round !== invite.row.round)
    )
      return;
    const live = await this.open(group, saved, invite?.tx, candidates);
    check(live);
    if (!live) {
      if (!saved && local?.state === 'invited') delete this.data.groups[group];
      return;
    }
    const note = live.create.note;
    const joinedAt =
      note.sender === account ? position(note) : await this.verifyJoin(live);
    check(live);
    this.data.groups[group] = {
      ...local,
      creator: note.sender,
      createRound: note.round,
      state: joinedAt || local?.state === 'joined' ? 'joined' : 'invited',
      joinedAt: local?.joinedAt ?? joinedAt,
    };
    return true;
  }

  async discover(options: Options, blocked: Set<string>, full: boolean) {
    const { account, check } = this.session;
    const [invites, creates, joins] = await Promise.all([
      findNotes({ address: account, role: 'receiver', type: 3 }),
      findNotes({ address: account, role: 'sender', type: 1 }),
      findNotes({ address: account, role: 'sender', type: 4 }),
    ]);
    check();
    this.joins = joins;
    const own = new Map<string, Transaction[]>();
    for (const tx of creates) {
      const row = payment(tx);
      if (!row || row.sender !== account) continue;
      const pending = own.get(row.receiver) ?? [];
      pending.push(tx);
      own.set(row.receiver, pending);
    }
    for (const [group, txs] of own) {
      // Open joined groups inside their batch so a failure stays local to the group.
      if (!full && this.data.groups[group]?.state === 'joined') {
        this.deferredCreates.set(group, txs);
        continue;
      }
      await this.discoverGroup(group, undefined, txs);
      check();
    }
    const pending: Invitation[] = [];
    for (const tx of invites) {
      const row = payment(tx);
      if (!row || row.receiver !== account || blocked.has(row.sender)) continue;
      const note = decodeNote(row.note);
      if (!note || note === 'unknown' || note.type !== 3) continue;
      const local = this.data.groups[note.group];
      if (local?.state === 'ignored' || local?.state === 'joined') continue;
      pending.push({ group: note.group, row, tx });
    }
    pending.sort((a, b) => newestFirst(a.row, b.row));
    const joinedGroups = new Set(
      joins.map((tx) => tx.paymentTransaction?.receiver)
    );
    const seen = new Set<string>();
    const counts = [0, 0];
    const accepted = new Set<string>();
    for (const invite of pending) {
      const { group, row } = invite;
      const known = options.known?.has(row.sender);
      const pair = group + '/' + row.sender;
      if (accepted.has(group) || seen.has(pair)) continue;
      seen.add(pair);
      if (!joinedGroups.has(group)) {
        const section = known ? 0 : 1;
        if (counts[section] >= 20) continue;
        counts[section]++;
      }
      if (!known && !options.includeUnknown && !joinedGroups.has(group)) {
        this.data.groups[group] ??= {
          state: 'invited',
          creator: row.sender,
          createRound: row.round,
        };
        continue;
      }
      const opened = await this.discoverGroup(group, invite);
      check();
      if (opened) accepted.add(group);
    }
    this.data.discovered = true;
  }

  private async process(live: OpenGroup, notes: GroupNote[]) {
    const { account, check } = this.session;
    const accepted: GroupNote[] = [];
    const seen = new Set<string>();
    const cached = new Map(live.messages.map((m) => [m.note.txId, m]));
    const cachedAccepts = new Map(live.accepts.map((n) => [n.txId, n]));
    const messages: OpenGroup['messages'] = [];
    const unreadable: GroupNote[] = [];
    const accepts: GroupNote[] = [];
    let unknown = false;
    for (const note of notes) {
      if (!member(live, note.sender) || seen.has(note.txId)) continue;
      seen.add(note.txId);
      const previous = cached.get(note.txId);
      if (previous) {
        accepted.push(previous.note);
        messages.push(previous);
        continue;
      }
      const accept = cachedAccepts.get(note.txId);
      if (accept) {
        accepted.push(accept);
        accepts.push(accept);
        continue;
      }
      const fields = decodeNote(note.note);
      if (!fields) continue;
      if (fields !== 'unknown') {
        if (
          fields.type === 2 ||
          ('keyId' in fields &&
            !live.keys.some((k) => nacl.verify(k.keyId, fields.keyId)))
        ) {
          await this.updates(live);
          check(live);
        }
        if ('wraps' in fields || fields.type === 3) continue;
      }
      let input: GroupNote | Transaction = note;
      if (
        fields !== 'unknown' &&
        fields.type === 4 &&
        note.sender === account
      ) {
        this.joins ??= await findNotes({
          address: account,
          role: 'sender',
          type: 4,
        });
        check(live);
        const tx = this.joins.find(
          (t) => t.id === note.txId && t.sender === account
        );
        if (!tx) continue;
        input = tx;
      }
      const result = await acceptNote(
        input,
        live.create,
        live.keys,
        account,
        auth
      );
      check(live);
      if (result.kind === 'rejected') {
        if (
          (result.reason !== 'unknown-key' && result.reason !== 'closed') ||
          fields === 'unknown' ||
          fields.type !== 5
        )
          continue;
        unreadable.push(note);
        accepted.push(note);
      } else {
        accepted.push(result.note);
        if (result.kind === 'message') messages.push(result);
        else if (result.kind === 'accept') accepts.push(result.note);
        else unknown = true;
      }
      await this.takeTurns();
      check(live);
    }
    return { accepted, messages, accepts, unreadable, unknown };
  }

  async syncGroup(group: string) {
    const { account, check } = this.session;
    const creates = this.deferredCreates.get(group);
    if (creates) {
      await this.discoverGroup(group, undefined, creates);
      check();
    }
    const local = this.data.groups[group];
    if (local?.state !== 'joined') throw Error('Group not joined');
    const saved = await readGroup(group);
    check();
    let invite: Transaction | undefined;
    if (!saved && local.creator !== account) {
      const invites = await findNotes({
        address: account,
        role: 'receiver',
        type: 3,
        minRound: local.createRound,
        maxRound: local.createRound,
      });
      check();
      invite = invites.find((t) => {
        const row = payment(t);
        const fields = row && decodeNote(row.note);
        return (
          row?.sender === local.creator &&
          fields &&
          fields !== 'unknown' &&
          fields.type === 3 &&
          fields.group === group
        );
      });
    }
    const live = await this.open(group, saved, invite);
    check(live);
    if (!live) throw Error('Cannot open group');
    let notes = saved?.notes ?? [];
    const held = new Set(notes.map((n) => n.txId));
    await readNewNotes(
      group,
      saved?.file.cursor ?? initial,
      async (batch, cursor) => {
        check(live);
        const fresh = batch.filter((n) => !held.has(n.txId));
        const { accepted } = await this.process(live, fresh);
        check(live);
        const snapshot = await saveGroup(
          live.create.note,
          live.keys.slice(1).map((k) => k.note),
          accepted,
          cursor
        );
        check(live);
        notes = snapshot.notes;
        for (const n of notes) held.add(n.txId);
      }
    );
    check(live);
    const previousKeyCount = live.keys.length;
    const result = await this.process(live, notes);
    check(live);
    if (live.keys.length !== previousKeyCount) {
      await saveGroup(
        live.create.note,
        live.keys.slice(1).map((k) => k.note),
        [],
        initial
      );
      check(live);
    }
    live.messages = result.messages;
    live.accepts = result.accepts;
    live.unreadable = result.unreadable;
    live.unknown = result.unknown;
    if (!local.readTo) {
      let last = local.joinedAt ?? live.create.note;
      for (const n of [...result.accepted, newestKey(live.keys).note])
        if (isEarlier(last, n)) last = n;
      this.data.groups[group] = { ...local, readTo: position(last) };
    }
    return live;
  }
}

const running = new Map<string, Promise<unknown>>();
async function run<T>(
  source: GroupRing,
  work: (reader: Reader, data: AccountGroups, session: Session) => Promise<T>
) {
  const session = groupSession(source);
  const { account, check } = session;
  const previous = running.get(account);
  const job = (async () => {
    await previous?.catch(() => undefined);
    check();
    const before = await readAccountGroups(account);
    check();
    const data = { ...before, groups: { ...before.groups } };
    const result = await work(new Reader(session, data), data, session);
    check();
    const merged = await updateAccountGroups(account, (current) => {
      check();
      return mergeAccountGroups(before, data, current);
    });
    check();
    return { result, merged };
  })();
  running.set(account, job);
  try {
    const result = await job;
    check();
    return result;
  } finally {
    if (running.get(account) === job) running.delete(account);
  }
}

function inbox(data: AccountGroups, options: Options, blocked: Set<string>) {
  const known: string[] = [],
    unknown: string[] = [];
  for (const [group, local] of Object.entries(data.groups).sort(
    (a, b) => b[1].createRound - a[1].createRound
  )) {
    if (local.state !== 'invited' || blocked.has(local.creator)) continue;
    const section = options.known?.has(local.creator) ? known : unknown;
    if (section.length < 20) section.push(group);
  }
  return { known, unknown, account: data };
}

async function sync(ring: GroupRing, options: Options, full: boolean) {
  const failed: string[] = [];
  const { result: blocked, merged } = await run(
    ring,
    async (reader, data, { account, check }) => {
      const blocked = new Set(await readBlocked());
      check();
      let discover =
        full || options.refresh || options.includeUnknown || !data.discovered;
      if (!discover) {
        await readNewNotes(account, data.invites, async (notes, cursor) => {
          check();
          data.invites = cursor;
          if (
            notes.some((n) => {
              const fields = decodeNote(n.note);
              return (
                !blocked.has(n.sender) &&
                fields &&
                fields !== 'unknown' &&
                fields.type === 3
              );
            })
          )
            discover = true;
        });
        check();
      }
      if (discover) {
        await reader.discover(options, blocked, full);
        check();
      }
      if (!full) {
        const joined = Object.keys(data.groups).filter(
          (g) => data.groups[g].state === 'joined'
        );
        for (let i = 0; i < joined.length; i += 4) {
          const results = await Promise.allSettled(
            joined.slice(i, i + 4).map((g) => reader.syncGroup(g))
          );
          check();
          results.forEach((result, offset) => {
            if (result.status === 'rejected') failed.push(joined[i + offset]);
          });
        }
      }
      return blocked;
    }
  );
  return { ...inbox(merged, options, blocked), failed };
}

export const GroupService = {
  discover: (ring: GroupRing, options: Options = {}) =>
    sync(ring, options, true),
  syncAccount: (ring: GroupRing, options: Options = {}) =>
    sync(ring, options, false),
  syncGroup: async (ring: GroupRing, group: string) => {
    const { result } = await run(ring, (reader) => reader.syncGroup(group));
    return result;
  },
};
