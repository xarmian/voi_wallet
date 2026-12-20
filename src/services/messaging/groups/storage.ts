import type { AcceptedChange } from './history';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  readGroupFile,
  read,
  GROUP_PREFIX,
  MAX_CHUNKS,
  address,
  parseAccount,
  sameCreate,
  noteRow,
} from './groupFile';
import { wipedSince, wipeEpoch } from '@/services/wipe/gate';
import type { ChatKeyPosition } from '../chatKeyRecords';
import { decodeNote, GROUP_NOTE_PREFIX } from './codec';
import { keyId } from './groupKeys';
import {
  onGroupSessionCleared,
  clearGroupSession,
  type OpenGroup,
} from './session';
import type { AcceptedKeyNote } from './trust';
import type { GroupNote } from './types';

const ACCOUNT_PREFIX = '@messages/groups/account/';
const NOTES_PREFIX = '@messages/groups/notes/';
const BLOCKED_KEY = '@messages/groups/blocked';
const CHUNK_SIZE = 100;
const MAX_UPDATES = 50;
const MAX_OLDER_UPDATES = 100;

export interface ReadCursor {
  id: number | null;
  round: number | null;
}
export interface GroupFile {
  v: 3;
  changes: AcceptedChange[];
  listNotes: AcceptedKeyNote[];
  create: AcceptedKeyNote;
  keyUpdates: AcceptedKeyNote[];
  cursor: ReadCursor;
  chunks: { first: number; last: number } | null;
}
export interface LocalGroup {
  state: 'invited' | 'joined' | 'ignored';
  createRound: number;
  createIntra?: number;
  creator: string;
  cannotOpen?: true;
  joinedAt?: ChatKeyPosition;
  readTo?: ChatKeyPosition;
  hidden?: true;
  muted?: true;
  member?: boolean;
  // Number of accepted changes in the history the member flag was checked against.
  memberChanges?: number;
}
export interface AccountGroups {
  v: 1;
  discovered: boolean;
  invites: ReadCursor;
  groups: Record<string, LocalGroup>;
}
export interface GroupSnapshot {
  file: GroupFile;
  notes: GroupNote[];
}

const emptyCursor = (): ReadCursor => ({ id: null, round: null });
function chunkNote(n: GroupNote) {
  const fields = decodeNote(n.note);
  if (!fields || (fields !== 'unknown' && !('keyId' in fields))) return [];
  const row = publicRow(n);
  if (fields === 'unknown') row.note = row.note.slice(0, 15);
  return row;
}
function publicRow({
  txId,
  sender,
  receiver,
  round,
  intra,
  time,
  note,
}: GroupNote) {
  return { txId, sender, receiver, round, intra, time, note };
}

function write(path: string, value: unknown, epoch: number) {
  if (wipedSince(epoch)) throw Error('Group data was wiped');
  return value === null
    ? AsyncStorage.removeItem(path)
    : AsyncStorage.setItem(path, JSON.stringify(value));
}
const pending = new Map<string, Promise<unknown>>();
function serialize<T>(
  path: string,
  job: (epoch: number) => Promise<T>
): Promise<T> {
  const epoch = wipeEpoch();
  const previous = pending.get(path) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(() => job(epoch))
    .finally(() => {
      if (pending.get(path) === run) pending.delete(path);
    });
  pending.set(path, run);
  return run;
}

export async function readBlocked(): Promise<string[]> {
  const data = await read(BLOCKED_KEY);
  return Array.isArray(data) && data.every(address) ? data : [];
}
export function saveBlocked(blocked: string[]) {
  if (!blocked.every(address)) throw Error('Invalid address');
  return write(BLOCKED_KEY, blocked, wipeEpoch());
}
export async function readAccountGroups(
  account: string
): Promise<AccountGroups> {
  return (
    parseAccount(await read(ACCOUNT_PREFIX + account)) ?? {
      v: 1,
      discovered: false,
      invites: emptyCursor(),
      groups: {},
    }
  );
}
function joinedGroups(data: AccountGroups) {
  return Object.entries(data.groups)
    .filter(([, local]) => local.state === 'joined')
    .map(([address, local]) => ({ address, muted: !!local.muted }));
}

export async function readJoinedGroups(
  accounts: string[],
  currentOnly = false
) {
  const joined = new Map<string, ReturnType<typeof joinedGroups>>();
  const changeCounts = new Map<string, number>();
  try {
    for (const account of new Set(accounts)) {
      // A missing record is empty. A damaged one must never cause a deletion.
      const raw = await AsyncStorage.getItem(ACCOUNT_PREFIX + account);
      if (raw === null) {
        joined.set(account, []);
        continue;
      }
      const data = parseAccount(JSON.parse(raw));
      if (!data) return null;
      const groups = joinedGroups(data);
      if (!currentOnly) {
        joined.set(account, groups);
        continue;
      }
      const wanted = [];
      for (const group of groups) {
        const { address } = group;
        let member = membership.get(address)?.has(account);
        if (member === undefined) {
          let changes = changeCounts.get(address);
          if (changes === undefined) {
            changes = (await readGroupFile(address))?.changes.length ?? 0;
            changeCounts.set(address, changes);
          }
          // Trust a flag only if it covers the saved history. Without a current
          // flag, keep push only when there are no saved changes.
          const local = data.groups[address];
          member =
            local.member !== undefined && changes <= (local.memberChanges ?? 0)
              ? local.member
              : changes === 0;
        }
        if (member) wanted.push(group);
      }
      joined.set(account, wanted);
    }
    return joined;
  } catch {
    return null;
  }
}

const membership = new Map<string, Set<string>>();
onGroupSessionCleared(() => membership.clear());
export function forgetMembership(group: string) {
  if (!membership.delete(group)) return;
  notifyMembership();
}

function notifyMembership() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Subscription refresh failures cannot invalidate verified history.
    }
  }
}

export function updateMembership(group: string, accounts: string[]) {
  const current = new Set(accounts),
    previous = membership.get(group);
  membership.set(group, current);
  if (
    previous &&
    previous.size === current.size &&
    accounts.every((a) => previous.has(a))
  )
    return;
  notifyMembership();
}
const listeners = new Set<() => void>();
export function onJoinedGroupsChanged(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function unmutedGroups(data: AccountGroups) {
  return joinedGroups(data)
    .filter((g) => !g.muted)
    .map(({ address }) => {
      const { member, memberChanges } = data.groups[address];
      return `${member}:${memberChanges}:${address}`;
    })
    .sort()
    .join(',');
}

export function updateAccountGroups(
  account: string,
  change: (data: AccountGroups) => AccountGroups | void
): Promise<AccountGroups> {
  const path = ACCOUNT_PREFIX + account;
  return serialize(path, async (epoch) => {
    const data = await readAccountGroups(account);
    const before = JSON.stringify(data);
    const unmuted = unmutedGroups(data);
    const clean = parseAccount(change(data) ?? data);
    if (!clean) throw Error('Invalid group state');
    if (JSON.stringify(clean) === before) return clean;
    await write(path, clean, epoch);
    if (!wipedSince(epoch) && unmutedGroups(clean) !== unmuted) {
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          // A listener cannot undo a saved change.
        }
      }
    }
    return clean;
  });
}

function changedFields(before: LocalGroup | undefined, after: LocalGroup) {
  const fields = Object.keys({ ...before, ...after }) as (keyof LocalGroup)[];
  return fields.filter((field) => {
    const a = before?.[field];
    const b = after[field];
    if (typeof a === 'object' && typeof b === 'object')
      return order(a, b) !== 0;
    return a !== b;
  });
}

export function mergeAccountGroups(
  before: AccountGroups,
  synced: AccountGroups,
  current: AccountGroups
): AccountGroups {
  const groups = { ...current.groups };
  for (const [group, original] of Object.entries(before.groups)) {
    if (
      !synced.groups[group] &&
      groups[group] &&
      !changedFields(original, groups[group]).length
    )
      delete groups[group];
  }
  for (const [group, local] of Object.entries(synced.groups)) {
    const changes = changedFields(before.groups[group], local);
    if (!changes.length) continue;
    const merged = { ...(groups[group] ?? local) };
    for (const field of changes) {
      if (
        field === 'readTo' &&
        merged.readTo &&
        (!local.readTo || order(merged.readTo, local.readTo) >= 0)
      )
        continue;
      if (
        field === 'state' &&
        merged.state !== before.groups[group]?.state &&
        local.state !== 'joined'
      )
        continue;
      Object.assign(merged, { [field]: local[field] });
    }
    groups[group] = merged;
  }
  // A reset during the sync asks for another full search.
  const discovered =
    synced.discovered && (current.discovered || !before.discovered);
  return { ...synced, discovered, groups };
}

const chunkPath = (group: string, n: number) => NOTES_PREFIX + group + '/' + n;
async function load(group: string): Promise<GroupSnapshot | null> {
  const file = await readGroupFile(group);
  if (!file) return null;
  const notes: GroupNote[] = [];
  if (file.chunks) {
    const { first, last } = file.chunks;
    for (let i = first; i <= last; i++) {
      const data = await read(chunkPath(group, i));
      if (
        !Array.isArray(data) ||
        !data.length ||
        data.length > CHUNK_SIZE ||
        !data.every((n) => noteRow(n, group))
      ) {
        return {
          file: { ...file, cursor: emptyCursor(), chunks: null },
          notes: [],
        };
      }
      notes.push(...data.flatMap(chunkNote));
    }
  }
  return { file, notes: uniqueNotes(notes) };
}
export function readGroup(group: string) {
  return serialize(GROUP_PREFIX + group, () => load(group));
}

/** Another account may have synced this group while the query was in flight. */
export function rewindGroupCursor(group: string, expectedId: number) {
  const path = GROUP_PREFIX + group;
  return serialize(path, async (epoch) => {
    const file = await readGroupFile(group);
    if (!file) return emptyCursor();
    if (file.cursor.id !== expectedId) return file.cursor;
    file.cursor = { ...file.cursor, id: null };
    await write(path, file, epoch);
    return file.cursor;
  });
}

const order = (a: ChatKeyPosition, b: ChatKeyPosition) =>
  a.round - b.round || a.intra - b.intra;
function merge<T extends GroupNote>(existing: T[], incoming: T[]) {
  const held = new Map(existing.map((n) => [n.txId, n]));
  for (const n of incoming) if (!held.has(n.txId)) held.set(n.txId, n);
  return [...held.values()].sort(order);
}
export function uniqueNotes(notes: GroupNote[]) {
  const ids = new Set<string>();
  const messages = new Set<string>();
  return notes.filter(({ txId, sender, note }) => {
    if (ids.has(txId)) return false;
    ids.add(txId);
    if (
      !note.startsWith(GROUP_NOTE_PREFIX) ||
      !/^(BQ|Bg|Bw|CA|CQ|Cg)AA/.test(note.slice(GROUP_NOTE_PREFIX.length))
    )
      return true;
    const key = sender + note;
    if (messages.has(key)) return false;
    messages.add(key);
    return true;
  });
}

function retainedUpdates(
  updates: AcceptedKeyNote[],
  notes: GroupNote[],
  changes: AcceptedChange[]
) {
  if (!changes.length) return retainedForList(updates, notes);
  const result: AcceptedKeyNote[] = [];
  const named = [
    ...notes,
    ...changes.flatMap((c) => (c.proposal ? [c.proposal] : [])),
  ];
  for (let i = 0; i <= changes.length; i++) {
    const inList = (n: GroupNote) =>
      (!i || order(changes[i - 1], n) < 0) &&
      (i === changes.length || order(n, changes[i]) <= 0);
    const used = named.filter(inList);
    if (i === changes.length || used.length)
      result.push(...retainedForList(updates.filter(inList), used));
  }
  return result;
}
function retainedForList(updates: AcceptedKeyNote[], notes: GroupNote[]) {
  const cutoff = updates.length - MAX_UPDATES;
  if (cutoff <= 0) return updates;
  const used = new Set<string>();
  for (const note of notes) {
    const fields = decodeNote(note.note);
    if (fields && fields !== 'unknown' && 'keyId' in fields)
      used.add(fields.keyId.join(','));
  }
  // Any member can repeat a commitment, so only its first update is kept.
  const older = updates.slice(0, cutoff).filter((n) => {
    const fields = decodeNote(n.note);
    return (
      fields &&
      fields !== 'unknown' &&
      fields.type === 2 &&
      used.delete(keyId(fields.commit).join(','))
    );
  });
  return [...older.slice(-MAX_OLDER_UPDATES), ...updates.slice(cutoff)];
}

export function trimUpdates(live: OpenGroup, notes: GroupNote[]) {
  if (live.revoked || live.keys.length <= MAX_UPDATES + 1) return;
  const updates = live.keys
    .map((k) => k.note)
    .filter((n) => {
      const f = decodeNote(n.note);
      return f && f !== 'unknown' && f.type === 2;
    })
    .sort(order);
  const keep = new Set(retainedUpdates(updates, notes, live.lists.changes));
  live.keys = live.keys.filter((k) => {
    if (!updates.includes(k.note) || keep.has(k.note)) return true;
    if (k.kind === 'opened') k.groupKey.fill(0);
    return false;
  });
}

function greatest(a: number | null, b: number | null) {
  return a === null ? b : b === null ? a : Math.max(a, b);
}

export class GroupListConflict extends Error {
  constructor(
    readonly creator: string,
    readonly createRound: number,
    readonly createIntra: number
  ) {
    super('Group already created');
  }
}

async function joinedHere(group: string, create: AcceptedKeyNote) {
  for (const key of await AsyncStorage.getAllKeys()) {
    if (!key.startsWith(ACCOUNT_PREFIX)) continue;
    const data = parseAccount(await read(key));
    // A damaged record may be the only evidence of a join.
    if (!data) return true;
    const local = data.groups[group];
    if (local?.state === 'joined' && sameCreate(local, create)) return true;
  }
  return false;
}

export function saveGroup(
  create: AcceptedKeyNote,
  updates: AcceptedKeyNote[],
  incoming: GroupNote[],
  next: ReadCursor,
  indexed = false,
  claim?: 'joined' | 'invited',
  proofs?: Pick<GroupFile, 'changes' | 'listNotes'>
): Promise<GroupSnapshot> {
  const group = create.receiver;
  const path = GROUP_PREFIX + group;
  return serialize(path, async (epoch) => {
    const { isAcceptedKeyNote } = await import('./trust');
    const trusted = (n: AcceptedKeyNote, type: 1 | 2 | 11) => {
      if (!isAcceptedKeyNote(n) || n.receiver !== group) return false;
      const fields = decodeNote(n.note);
      return fields && fields !== 'unknown' && fields.type === type;
    };
    if (proofs) {
      const { verifiedChange } = await import('./history');
      if (
        !proofs.listNotes.every((n) => trusted(n, 11)) ||
        !proofs.changes.every(
          (c, i) =>
            verifiedChange(c, group) &&
            order(i ? proofs.changes[i - 1] : create, c) < 0
        )
      )
        throw Error('Unverified group change');
    }
    if (!trusted(create, 1) || !updates.every((n) => trusted(n, 2)))
      throw Error('Unverified group key note');
    let old = await load(group);
    if (old && old.file.create.txId !== create.txId) {
      const { create: saved, chunks } = old.file;
      if (
        !claim ||
        (claim !== 'joined' && order(create, saved) >= 0) ||
        (await joinedHere(group, saved))
      )
        throw new GroupListConflict(create.sender, create.round, create.intra);
      if (chunks) {
        for (let i = chunks.first; i <= chunks.last; i++)
          await write(chunkPath(group, i), null, epoch);
      }
      old = null;
    }
    const before = old?.notes ?? [];
    const fresh = incoming.filter((n) => noteRow(n, group)).flatMap(chunkNote);
    const all = uniqueNotes(
      indexed ? [...fresh, ...before] : [...before, ...fresh]
    ).sort(order);
    const first = old?.file.chunks?.first ?? 0;
    const count = Math.ceil(all.length / CHUNK_SIZE);
    const start = Math.max(0, count - MAX_CHUNKS);
    const chunks = count
      ? { first: first + start, last: first + count - 1 }
      : null;
    const notes = all.slice(start * CHUNK_SIZE);
    const previous = old?.file.cursor ?? emptyCursor();
    const changes = [...(old?.file.changes ?? [])];
    for (const [i, c] of (proofs?.changes ?? []).entries()) {
      if (changes[i] && changes[i].txId !== c.txId)
        throw Error('Group history changed');
      if (!changes[i]?.proposal || c.proposal) changes[i] = c;
    }
    const file: GroupFile = {
      v: 3,
      changes,
      listNotes: merge(old?.file.listNotes ?? [], proofs?.listNotes ?? []),
      create,
      keyUpdates: retainedUpdates(
        merge(old?.file.keyUpdates ?? [], updates),
        notes,
        changes
      ),
      cursor: {
        id: greatest(previous.id, next.id),
        round: greatest(previous.round, next.round),
      },
      chunks,
    };
    // A late note can shift later chunks. Copy the tail before overwriting its source.
    for (let i = count - 1; i >= start; i--) {
      const offset = i * CHUNK_SIZE;
      const part = all.slice(offset, offset + CHUNK_SIZE);
      if (
        part.length === Math.min(CHUNK_SIZE, before.length - offset) &&
        part.every((n, j) => before[offset + j] === n)
      )
        continue;
      await write(chunkPath(group, first + i), part, epoch);
    }
    const asKey = (n: AcceptedKeyNote) => ({
      ...publicRow(n),
      signer: n.signer,
    });
    await write(
      path,
      {
        ...file,
        create: asKey(create),
        listNotes: file.listNotes.map(asKey),
        changes: changes.map(
          ({ txId, round, intra, rekeyTo, lease, proposal }) => ({
            txId,
            round,
            intra,
            rekeyTo,
            lease,
            proposal: proposal && publicRow(proposal),
          })
        ),
        keyUpdates: file.keyUpdates.map(asKey),
      },
      epoch
    );
    for (
      let i = first;
      i < first + start && i <= (old?.file.chunks?.last ?? -1);
      i++
    )
      await write(chunkPath(group, i), null, epoch);
    return { file, notes };
  });
}

export async function forgetAccountGroups(account: string) {
  const epoch = wipeEpoch();
  clearGroupSession(account);
  const path = ACCOUNT_PREFIX + account;
  const removed = await serialize(path, async () => {
    const own = await readAccountGroups(account);
    await write(path, null, epoch);
    return own;
  });
  const unused = new Set(Object.keys(removed.groups));
  if (!unused.size) return;
  const paths = await AsyncStorage.getAllKeys();
  for (const key of paths) {
    if (!key.startsWith(ACCOUNT_PREFIX)) continue;
    const other = parseAccount(await read(key));
    if (!other) return;
    for (const [group, local] of Object.entries(other.groups))
      if (local.state === 'joined') unused.delete(group);
  }
  for (const group of unused) {
    await serialize(GROUP_PREFIX + group, async () => {
      const prefix = NOTES_PREFIX + group + '/';
      for (const key of await AsyncStorage.getAllKeys())
        if (key.startsWith(prefix)) await write(key, null, epoch);
      await write(GROUP_PREFIX + group, null, epoch);
    });
  }
}
