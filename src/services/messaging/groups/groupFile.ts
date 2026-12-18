import type { AcceptedChange } from './history';
import { isEarlier } from '../chatKeys';
import algosdk from 'algosdk';
import type { ChatKeyPosition } from '../chatKeyRecords';
import { decodeNote } from './codec';
import type {
  AccountGroups,
  GroupFile,
  LocalGroup,
  ReadCursor,
} from './storage';
import type { AcceptedKeyNote } from './trust';
import type { GroupNote } from './types';

export const GROUP_PREFIX = '@messages/groups/group/';
export const MAX_CHUNKS = 10;

const natural = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
export const address = (s: unknown): s is string =>
  typeof s === 'string' && algosdk.isValidAddress(s);
const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
function cursor(x: unknown): x is ReadCursor {
  return (
    object(x) &&
    (x.id === null || natural(x.id)) &&
    (x.round === null || natural(x.round))
  );
}
function position(x: unknown): x is ChatKeyPosition {
  return object(x) && natural(x.round) && natural(x.intra);
}
export function noteRow(x: unknown, group: string): x is GroupNote {
  return (
    object(x) &&
    x.receiver === group &&
    typeof x.txId === 'string' &&
    !!x.txId &&
    address(x.sender) &&
    natural(x.time) &&
    typeof x.note === 'string' &&
    position(x)
  );
}
function keyNote(
  x: unknown,
  group: string,
  type: 1 | 2 | 11
): x is AcceptedKeyNote {
  if (!noteRow(x, group) || !('signer' in x) || !address(x.signer))
    return false;
  const fields = decodeNote(x.note);
  return !!fields && fields !== 'unknown' && fields.type === type;
}
const restored = new WeakSet<AcceptedKeyNote>();
function restoredNote(note: AcceptedKeyNote) {
  restored.add(note);
  return Object.freeze(note);
}
export function wasRestored(note: AcceptedKeyNote) {
  return restored.has(note);
}
export async function readGroupFile(group: string): Promise<GroupFile | null> {
  if (!address(group)) return null;
  const x = await read(GROUP_PREFIX + group);
  if (
    !object(x) ||
    x.v !== 3 ||
    !Array.isArray(x.changes) ||
    !Array.isArray(x.listNotes) ||
    !x.listNotes.every((n) => keyNote(n, group, 11)) ||
    !cursor(x.cursor) ||
    !keyNote(x.create, group, 1) ||
    !Array.isArray(x.keyUpdates) ||
    !x.keyUpdates.every((n) => keyNote(n, group, 2))
  )
    return null;
  const changes: AcceptedChange[] = [];
  for (const c of x.changes) {
    if (!storedChange(c, group) || !isEarlier(changes.at(-1) ?? x.create, c))
      return null;
    if (c.proposal) Object.freeze(c.proposal);
    restoredChanges.set(c, group);
    changes.push(Object.freeze(c));
  }
  let chunks: GroupFile['chunks'] = null;
  const c = x.chunks;
  if (c !== null) {
    if (
      !object(c) ||
      !natural(c.first) ||
      !natural(c.last) ||
      c.last < c.first ||
      c.last - c.first >= MAX_CHUNKS
    )
      return null;
    chunks = { first: c.first, last: c.last };
  }
  return {
    v: 3,
    changes,
    listNotes: x.listNotes.map(restoredNote),
    create: restoredNote(x.create),
    keyUpdates: x.keyUpdates.map(restoredNote),
    cursor: { id: x.cursor.id, round: x.cursor.round },
    chunks,
  };
}

export function sameCreate(
  local: Pick<LocalGroup, 'creator' | 'createRound' | 'createIntra'>,
  note: { sender: string; round: number; intra: number }
) {
  return (
    local.creator === note.sender &&
    local.createRound === note.round &&
    (local.createIntra === undefined || local.createIntra === note.intra)
  );
}

export function parseAccount(x: unknown): AccountGroups | null {
  if (
    !object(x) ||
    x.v !== 1 ||
    typeof x.discovered !== 'boolean' ||
    !cursor(x.invites) ||
    !object(x.groups)
  )
    return null;
  const groups: AccountGroups['groups'] = {};
  for (const [group, g] of Object.entries(x.groups)) {
    if (
      !address(group) ||
      !object(g) ||
      !address(g.creator) ||
      !natural(g.createRound) ||
      (g.createIntra !== undefined && !natural(g.createIntra)) ||
      (g.state !== 'invited' &&
        g.state !== 'joined' &&
        g.state !== 'ignored') ||
      (g.readTo !== undefined && !position(g.readTo)) ||
      (g.joinedAt !== undefined && !position(g.joinedAt)) ||
      (g.cannotOpen !== undefined && g.cannotOpen !== true) ||
      (g.hidden !== undefined && g.hidden !== true) ||
      (g.member !== undefined && typeof g.member !== 'boolean') ||
      (g.memberChanges !== undefined && !natural(g.memberChanges)) ||
      (g.muted !== undefined && g.muted !== true)
    )
      return null;
    groups[group] = {
      state: g.state,
      creator: g.creator,
      createRound: g.createRound,
      createIntra: g.createIntra,
      readTo: g.readTo && { round: g.readTo.round, intra: g.readTo.intra },
      joinedAt: g.joinedAt && {
        round: g.joinedAt.round,
        intra: g.joinedAt.intra,
      },
      cannotOpen: g.cannotOpen,
      hidden: g.hidden,
      member: g.member,
      memberChanges: g.memberChanges,
      muted: g.muted,
    };
  }
  return {
    v: 1,
    discovered: x.discovered,
    invites: { id: x.invites.id, round: x.invites.round },
    groups,
  };
}

export async function read(path: string): Promise<unknown> {
  const { default: AsyncStorage } =
    await import('@react-native-async-storage/async-storage');
  const raw = await AsyncStorage.getItem(path);
  try {
    return raw && JSON.parse(raw);
  } catch {
    return null;
  }
}

const restoredChanges = new WeakMap<AcceptedChange, string>();
export const wasRestoredChange = (change: AcceptedChange, group: string) =>
  restoredChanges.get(change) === group;
function storedChange(x: unknown, group: string): x is AcceptedChange {
  if (
    !object(x) ||
    !position(x) ||
    typeof x.txId !== 'string' ||
    !x.txId ||
    !address(x.rekeyTo) ||
    typeof x.lease !== 'string' ||
    !/^[A-Za-z0-9+/]{43}=$/.test(x.lease)
  )
    return false;
  if (algosdk.bytesToBase64(algosdk.base64ToBytes(x.lease)) !== x.lease)
    return false;
  if (x.proposal === undefined) return true;
  if (!noteRow(x.proposal, group)) return false;
  const fields = decodeNote(x.proposal.note);
  return (
    !!fields &&
    fields !== 'unknown' &&
    (fields.type === 10
      ? isEarlier(x.proposal, x)
      : fields.type === 11 && x.proposal.round > x.round)
  );
}
