import {
  disk,
  writes,
  message,
  history,
  row,
  rows,
  known,
  text,
  chain,
  page,
  search,
} from './reads';
import {
  a,
  b,
  authMap,
  created,
  laterCreation,
  key,
  list,
  ring,
  update,
  auth,
  outsider,
} from './fixtures';
import { keyToSendUnder, sealMessage } from '../sendKey';
import { parseAccount } from '../groupFile';
import { decodeNote, encodeNote } from '../codec';
import {
  acceptKeyUpdate,
  payment,
  reopenKeyNote,
  type AcceptedKey,
} from '../trust';
import { redactKeyName } from '@/services/wipe/allowList';
import { SEALED_OVERHEAD, type GroupNote } from '../types';

import * as storage from '../storage';
import { clearGroupSession, groupSession } from '../session';
import { GroupService } from '..';

// Real signatures in JavaScript: over 5 s on a busy machine.
jest.setTimeout(30_000);

afterEach(() => clearGroupSession());
const cursor = { id: 1, round: 24 };
const empty = { id: null, round: null };
const invited = { state: 'invited', creator: a.addr, createRound: 20 } as const;
const base: storage.AccountGroups = {
  v: 1,
  discovered: false,
  invites: empty,
  groups: {},
};

it('parses an optional natural create position and rejects invalid offsets', () => {
  const parse = (createIntra?: number) =>
    parseAccount({
      ...base,
      groups: {
        [a.addr]:
          createIntra === undefined ? invited : { ...invited, createIntra },
      },
    });
  expect(parse()?.groups[a.addr]).toEqual(invited);
  expect(parse(0)?.groups[a.addr].createIntra).toBe(0);
  expect(parse(3)?.groups[a.addr].createIntra).toBe(3);
  expect(parse(-1)).toBeNull();
  expect(parse(1.5)).toBeNull();
});

it('preserves boolean membership and rejects non-boolean values', () => {
  const parse = (member: unknown) =>
    parseAccount({
      ...base,
      groups: { [a.addr]: { ...invited, state: 'joined', member } },
    });
  expect(parse(false)?.groups[a.addr].member).toBe(false);
  expect(parse(true)?.groups[a.addr].member).toBe(true);
  expect(parse('false')).toBeNull();
  expect(parse(null)).toBeNull();
});

it('preserves natural membership change counts and rejects invalid values', () => {
  const parse = (memberChanges: unknown) =>
    parseAccount({
      ...base,
      groups: { [a.addr]: { ...invited, state: 'joined', memberChanges } },
    });
  expect(parse(0)?.groups[a.addr].memberChanges).toBe(0);
  expect(parse(3)?.groups[a.addr].memberChanges).toBe(3);
  expect(parse(-1)).toBeNull();
  expect(parse(1.5)).toBeNull();
  expect(parse('1')).toBeNull();
});

it('serializes account changes including callbacks that replace the record', async () => {
  const [, result] = await Promise.all([
    storage.updateAccountGroups(b.addr, (data) => {
      data.groups[a.addr] = invited;
    }),
    storage.updateAccountGroups(b.addr, (data) => ({
      ...data,
      discovered: true,
    })),
  ]);
  expect(result).toEqual({
    ...base,
    discovered: true,
    groups: { [a.addr]: invited },
  });
  expect(await storage.readAccountGroups(b.addr)).toEqual(result);
});

it('merges only fields changed by sync and leaves the inputs intact', () => {
  const readTo = { round: 21, intra: 0 };
  const before = { ...base, groups: { g: { ...invited, readTo } } };
  const synced: storage.AccountGroups = {
    ...base,
    discovered: true,
    invites: cursor,
    groups: {
      g: {
        ...invited,
        state: 'joined',
        joinedAt: readTo,
        readTo: { ...readTo },
      },
    },
  };
  const current: storage.AccountGroups = {
    ...base,
    groups: {
      g: {
        ...invited,
        state: 'ignored',
        hidden: true,
        readTo: { round: 25, intra: 1 },
      },
    },
  };
  const inputs = JSON.stringify([before, synced, current]);
  expect(storage.mergeAccountGroups(before, synced, current)).toEqual({
    ...synced,
    groups: { g: { ...current.groups.g, state: 'joined', joinedAt: readTo } },
  });
  expect(JSON.stringify([before, synced, current])).toBe(inputs);
});

it('drops only unchanged groups and preserves additions on both sides', () => {
  const before = { ...base, groups: { dropped: invited, edited: invited } };
  const synced = { ...base, groups: { found: invited } };
  const edited = { ...invited, muted: true } as const;
  const current = {
    ...base,
    groups: { dropped: { ...invited }, edited, added: invited },
  };
  expect(storage.mergeAccountGroups(before, synced, current).groups).toEqual({
    found: invited,
    edited,
    added: invited,
  });
});

const chunk = (group: string, i = 0) =>
  '@messages/groups/notes/' + group + '/' + i;
async function fixture() {
  const create = await created();
  const group = create.note.receiver;
  const note: GroupNote = {
    ...create.note,
    note: row(message(create), 1).note,
    round: 24,
    txId: 'first',
  };
  const send = keyToSendUnder(create, authMap)!;
  function distinct(i: number) {
    const nonce = new Uint8Array(24);
    new DataView(nonce.buffer).setUint32(0, i);
    return sealMessage(send, a.addr, text, nonce);
  }
  return { create, group, note, distinct };
}

async function expectConflict(
  save: Promise<storage.GroupSnapshot>,
  createRound: number,
  before: Map<string, string>
) {
  await expect(save).rejects.toMatchObject({
    message: 'Group already created',
    creator: a.addr,
    createRound,
  });
  await expect(save).rejects.toBeInstanceOf(storage.GroupListConflict);
  expect(disk).toEqual(before);
}

it('rejects a different create without a claim and preserves the file and chunks', async () => {
  const { create, note } = await fixture();
  const later = await laterCreation();
  await storage.saveGroup(later.create.note, [], [note], cursor);
  const before = new Map(disk);
  const save = storage.saveGroup(create.note, [], [], empty);
  await expectConflict(save, 20, before);
});

it.each([
  [30, 2],
  [20, 3],
])(
  'replaces an unjoined file at round %i offset %i and clears its chunks and cursor for an older invite',
  async (round, intra) => {
    const { create, group, note } = await fixture();
    const later = await laterCreation(ring, round, intra);
    const notes = Array.from({ length: 101 }, (_, i) => ({
      ...note,
      txId: String(i),
      note: 'voi-grp:v2:x',
    }));
    await storage.saveGroup(later.create.note, [], notes, {
      id: 101,
      round: 40,
    });
    expect(disk.has(chunk(group, 1))).toBe(true);
    await storage.saveGroup(create.note, [], [], cursor, false, 'invited');
    expect(await storage.readGroup(group)).toMatchObject({
      file: { create: create.note, chunks: null, cursor },
      notes: [],
    });
    expect(disk.has(chunk(group))).toBe(false);
    expect(disk.has(chunk(group, 1))).toBe(false);
  }
);

it('rejects a newer invite when the older list is unjoined', async () => {
  const create = await created();
  const later = await laterCreation();
  await storage.saveGroup(create.note, [], [], cursor);
  const before = new Map(disk);
  const save = storage.saveGroup(
    later.create.note,
    [],
    [],
    empty,
    false,
    'invited'
  );
  await expectConflict(save, 30, before);
});

it('replaces an unjoined create for a later joined list', async () => {
  const create = await created();
  const later = await laterCreation();
  await storage.saveGroup(create.note, [], [], cursor);
  await storage.saveGroup(later.create.note, [], [], empty, false, 'joined');
  expect((await storage.readGroup(create.note.receiver))?.file.create).toEqual(
    later.create.note
  );
});

it.each(['invited', 'joined'] as const)(
  'protects a joined list against an older %s claim',
  async (claim) => {
    const create = await created();
    const later = await laterCreation();
    await storage.saveGroup(later.create.note, [], [], cursor);
    await storage.updateAccountGroups(b.addr, ({ groups }) => {
      groups[create.note.receiver] = {
        ...invited,
        state: 'joined',
        createRound: 30,
      };
    });
    const before = new Map(disk);
    const save = storage.saveGroup(create.note, [], [], empty, false, claim);
    await expectConflict(save, 20, before);
  }
);

it('allows replacement when the account joined a different round', async () => {
  const create = await created();
  const later = await laterCreation();
  await storage.saveGroup(later.create.note, [], [], cursor);
  await storage.updateAccountGroups(b.addr, ({ groups }) => {
    groups[create.note.receiver] = { ...invited, state: 'joined' };
  });
  await storage.saveGroup(create.note, [], [], empty, false, 'joined');
  expect((await storage.readGroup(create.note.receiver))?.file.create).toEqual(
    create.note
  );
});

it('protects a same-round file until the joined record identifies a different create position', async () => {
  const create = await created();
  const group = create.note.receiver;
  const later = await laterCreation(ring, 20, 3);
  await storage.saveGroup(create.note, [], [], cursor);
  await storage.updateAccountGroups(b.addr, ({ groups }) => {
    groups[group] = { ...invited, state: 'joined' };
  });
  const replace = () =>
    storage.saveGroup(later.create.note, [], [], empty, false, 'joined');
  await expect(replace()).rejects.toBeInstanceOf(storage.GroupListConflict);
  await storage.updateAccountGroups(b.addr, ({ groups }) => {
    groups[group].createIntra = 3;
  });
  await replace();
  expect((await storage.readGroup(group))?.file.create).toEqual(
    later.create.note
  );
});

it('blocks replacement when an account record is damaged', async () => {
  const create = await created();
  const later = await laterCreation();
  await storage.saveGroup(create.note, [], [], cursor);
  disk.set('@messages/groups/account/' + b.addr, '{');
  const before = new Map(disk);
  const save = storage.saveGroup(
    later.create.note,
    [],
    [],
    empty,
    false,
    'joined'
  );
  await expectConflict(save, 30, before);
});

it('stores only unknown headers and preserves known notes and row metadata', async () => {
  const { create, group } = await history();
  const note = payment(message(create))!;
  const unknown = [
    'voi-grp:v1:BQEA',
    'voi-grp:v1:BQAB',
    'voi-grp:v1:BgAA',
    'voi-grp:v9999:',
  ].map((prefix, i) => ({ ...note, txId: String(i), note: prefix + 'AAAA' }));
  await storage.saveGroup(create.note, [], [...unknown, note], cursor);
  const saved = (await storage.readGroup(group))!.notes;
  expect(saved.slice(0, -1).map((n) => decodeNote(n.note))).toEqual(
    unknown.map(() => 'unknown')
  );
  expect(saved).toEqual([
    ...unknown.map((n) => ({ ...n, note: n.note.slice(0, 15) })),
    note,
  ]);
});

it('keeps 1,000 unknown notes of 4,096 bytes under 400 KB and shows the line after restart', async () => {
  const { group, tx } = await history();
  const sample = { ...row(tx, 1), note: 'voi-grp:v9999:'.padEnd(4096, 'x') };
  for (let id = 1; id <= 1000; id++)
    rows.push({ ...sample, id, txid: String(id).padStart(52, 'A') });
  await GroupService.syncAccount(ring, known);
  expect((await storage.readGroup(group))?.notes).toHaveLength(1000);
  expect([...disk.values()].join('').length).toBeLessThan(400_000);
  clearGroupSession();
  rows.length = 0;
  expect((await GroupService.syncGroup(ring, group)).unknown).toBe(true);
});

it('leaves a group cursor advanced by a concurrent save alone', async () => {
  const { create, group, note } = await fixture();
  await storage.saveGroup(create.note, [], [], cursor);
  const next = { id: 2, round: 25 };
  await Promise.all([
    storage.saveGroup(create.note, [], [note], next),
    storage.rewindGroupCursor(group, cursor.id),
  ]);
  expect((await storage.readGroup(group))?.file.cursor).toEqual(next);
});

it('serializes concurrent appends and writes the chunk before its cursor', async () => {
  const { create, group, note, distinct } = await fixture();
  await Promise.all([
    storage.saveGroup(create.note, [], [note], cursor),
    storage.saveGroup(
      create.note,
      [],
      [{ ...note, note: distinct(1), txId: 'second', round: 25 }],
      { id: 2, round: 25 }
    ),
  ]);
  expect(writes.mock.calls.map(([k]) => k)).toEqual([
    chunk(group),
    '@messages/groups/group/' + group,
    chunk(group),
    '@messages/groups/group/' + group,
  ]);
  expect((await storage.readGroup(group))?.notes.map((n) => n.txId)).toEqual([
    'first',
    'second',
  ]);
});
it('leaves the old cursor when a chunk write fails and retries', async () => {
  const { create, group, note } = await fixture();
  await storage.saveGroup(create.note, [], [], empty);
  writes.mockRejectedValueOnce(Error('disk'));
  await expect(
    storage.saveGroup(create.note, [], [note], cursor)
  ).rejects.toThrow('disk');
  expect((await storage.readGroup(group))?.file.cursor).toEqual(empty);
  await storage.saveGroup(create.note, [], [note], cursor);
  expect((await storage.readGroup(group))?.file.cursor).toEqual(cursor);
});
it('drops a whole oldest chunk on the 1,001st note', async () => {
  const { create, group, note, distinct } = await fixture();
  const batch = Array.from({ length: 1001 }, (_, i) => ({
    ...note,
    note: distinct(i),
    round: i + 24,
    txId: String(i),
  }));
  await storage.saveGroup(create.note, [], batch.slice(0, 1000), cursor);
  expect(JSON.parse(disk.get(chunk(group))!)).toHaveLength(100);
  await storage.saveGroup(create.note, [], batch.slice(-1), {
    id: 1001,
    round: 1024,
  });
  expect(disk.has(chunk(group))).toBe(false);
  const stored = await storage.readGroup(group);
  expect(stored?.notes.map((n) => n.txId)).toEqual(
    batch.slice(100).map((n) => n.txId)
  );
  expect(stored?.file.chunks).toEqual({ first: 1, last: 10 });
});
it('keeps the newest 50 updates and at most 100 older ones that are in use', async () => {
  const create = await created();
  const live = groupSession(ring).install(create);
  const { fields } = update(create);
  const notes: GroupNote[] = [];
  for (let i = 0; i < 200; i++) {
    const commit = new Uint8Array(32).fill(i + 1);
    const keyId = commit.slice(0, 16);
    const note = {
      ...create.note,
      txId: 'update' + i,
      round: 21 + i,
      note: encodeNote({ ...fields, commit }),
    };
    live.keys.push({ kind: 'closed', note, keyId, count: 3 } as AcceptedKey);
    notes.push({
      ...note,
      txId: 'join' + i,
      note: encodeNote({
        type: 4,
        keyId,
        sealed: new Uint8Array(SEALED_OVERHEAD),
      }),
    });
  }
  storage.trimUpdates(live, notes);
  expect(live.keys[0]).toBe(live.create);
  expect(live.keys.slice(1).map((k) => k.note.txId)).toEqual(
    Array.from({ length: 150 }, (_, i) => 'update' + (i + 50))
  );
});

it('discards a broken chunk cursor and rejects malformed saved key notes', async () => {
  const { create, group, note } = await fixture();
  await storage.saveGroup(create.note, [], [note], cursor);
  const path = '@messages/groups/group/' + group;
  const file = JSON.parse(disk.get(path)!);
  disk.set(chunk(group), '[');
  expect((await storage.readGroup(group))?.file.cursor ?? empty).toEqual(empty);
  disk.set(chunk(group), JSON.stringify([note]));
  for (const bad of [
    { signer: 1 },
    { sender: 'bad' },
    { receiver: b.addr },
    { note: note.note },
    { round: -1 },
  ]) {
    disk.set(
      path,
      JSON.stringify({ ...file, create: { ...file.create, ...bad } })
    );
    expect(await storage.readGroup(group)).toBeNull();
  }
});
it('rechecks the saved list, signer and update context when reopening', async () => {
  const { create, group } = await fixture();
  const result = await acceptKeyUpdate(
    update(create).txn(),
    create,
    ring,
    auth
  );
  if (result.kind === 'rejected') throw Error('fixture');
  await storage.saveGroup(create.note, [result.note], [], empty);
  const { file } = (await storage.readGroup(group))!;
  expect(reopenKeyNote(file.create, ring)).toMatchObject({
    kind: 'opened',
    list,
  });
  disk.set(
    '@messages/groups/group/' + group,
    JSON.stringify({
      ...file,
      create: { ...file.create, signer: b.addr },
      keyUpdates: [{ ...file.keyUpdates[0], sender: b.addr }],
    })
  );
  const changed = (await storage.readGroup(group))!.file;
  expect(reopenKeyNote(changed.create, ring)).toMatchObject({
    kind: 'rejected',
    reason: 'signature',
  });
  expect(reopenKeyNote(changed.keyUpdates[0], ring, create)).toMatchObject({
    kind: 'rejected',
    reason: 'context',
  });
  expect(reopenKeyNote(file.keyUpdates[0], ring, create)).toMatchObject({
    kind: 'opened',
  });
});
it('never writes a name, text or key during discovery, join recovery, sync and display', async () => {
  const { group, change, opened } = await history();
  chain.push(change);
  rows.push(row(message(opened), 1));
  await GroupService.discover(ring, known);
  expect((await storage.readAccountGroups(b.addr)).groups[group].state).toBe(
    'joined'
  );
  const live = await GroupService.syncGroup(ring, group);
  expect(live.create.list.name).toBe(list.name);
  expect(live.messages[0].text).toBe(text);
  expect(writes.mock.calls.length).toBeGreaterThanOrEqual(3);
  for (const call of writes.mock.calls) {
    for (const secret of [
      Buffer.from(list.name),
      Buffer.from(text),
      Buffer.from(key),
      Buffer.from(opened.groupKey),
    ]) {
      for (const encoding of ['utf8', 'hex', 'base64'] as const) {
        const value = secret.toString(encoding);
        for (const field of call)
          expect(
            field.includes(value) ||
              field.includes(JSON.stringify(value).slice(1, -1))
          ).toBe(false);
      }
    }
  }
});
it('rejects MIMIR creates and updates even after a planted chunk and a fresh registry', async () => {
  const { group, create, change, opened } = await history();
  rows.push(row(change, 1), row(message(opened), 2));
  await GroupService.syncAccount(ring, known);
  const planted = { ...create.note, note: rows[0].note, txId: change.id! };
  await storage.saveGroup(create.note, [], [create.note, planted], cursor);
  expect(disk.get(chunk(group))).not.toContain(planted.note);
  expect(disk.get(chunk(group))).not.toContain(create.note.note);
  const saved = JSON.parse(disk.get(chunk(group))!);
  disk.set(chunk(group), JSON.stringify([...saved, create.note, planted]));
  rows.length = 0;
  await jest.isolateModulesAsync(async () => {
    require('@/services/secure/appLockState').AppLockSignal.setUnlocked(true);
    const restarted = await require('../storage').readGroup(group);
    expect(restarted.notes).toHaveLength(1);
    expect(restarted.file.keyUpdates).toEqual([]);
    const live = await require('..').GroupService.syncGroup(ring, group);
    expect(live.keys).toHaveLength(1);
    expect(live.messages).toHaveLength(0);
  });
});
it('deduplicates the outage overlap and recovers a late MIMIR row', async () => {
  const { group, create } = await history();
  await GroupService.discover(ring, known);
  const first = message(create);
  rows.push(row(first, 1));
  await GroupService.syncGroup(ring, group);
  const batch = Array.from({ length: 101 }, (_, i) => ({
    ...row(message(create, 25 + i), i + 2),
    txid: 'm' + i,
    round: 25 + i,
  }));
  rows.push(...batch);
  chain.push(first, message(create, 200));
  page
    .mockResolvedValueOnce({ data: batch.slice(0, 100) })
    .mockRejectedValueOnce(Error('offline'));
  await GroupService.syncGroup(ring, group);
  expect(search.mock.calls.some(([q]) => q.prefix === 'voi-grp:')).toBe(true);
  rows.push(row(chain[chain.length - 1], 103));
  const live = await GroupService.syncGroup(ring, group);
  expect(live.messages).toHaveLength(103);
  const saved = (await storage.readGroup(group))!.notes;
  expect(new Set(saved.map((n) => n.txId)).size).toBe(saved.length);
  expect(saved.filter((n) => n.sender === a.addr)).toHaveLength(103);
  expect(saved.filter((n) => n.sender === b.addr)).toHaveLength(1);
});
it('forgets shared history only after the last joined account leaves', async () => {
  const { create, group, note } = await fixture();
  await storage.saveGroup(create.note, [], [note], cursor);
  for (const owner of [a, b, outsider]) {
    await storage.updateAccountGroups(owner.addr, () => ({
      v: 1,
      discovered: true,
      invites: empty,
      groups: {
        [group]: {
          creator: a.addr,
          createRound: 20,
          state: owner === outsider ? 'invited' : 'joined',
        },
      },
    }));
  }
  await storage.forgetAccountGroups(a.addr);
  expect((await storage.readAccountGroups(a.addr)).groups).toEqual({});
  expect((await storage.readGroup(group))?.notes).toHaveLength(1);
  await storage.forgetAccountGroups(b.addr);
  expect(await storage.readGroup(group)).toBeNull();
  expect(disk.has(chunk(group))).toBe(false);
});
it.each(['account', 'group', 'notes'])(
  'redacts the %s key after its own prefix',
  (kind) => {
    const prefix = '@messages/groups/' + kind + '/';
    const name = redactKeyName(
      prefix + a.addr + (kind === 'notes' ? '/1' : '')
    );
    expect(name.startsWith(prefix)).toBe(true);
    expect(name).not.toContain(a.addr);
  }
);

it('does not promote a copied note to a verified update', async () => {
  const { create, change } = await history();
  const copy = { ...create.note, note: row(change, 1).note, txId: change.id! };
  await expect(
    storage.saveGroup(create.note, [copy], [], empty)
  ).rejects.toThrow();
  expect(writes).not.toHaveBeenCalled();
});
it('checks for a wipe between writing a chunk and committing its cursor', async () => {
  const { create, note } = await fixture();
  const { runWipeResets } = require('@/services/wipe/gate');
  writes.mockImplementationOnce(async () => {
    runWipeResets();
    disk.clear();
  });
  await expect(
    storage.saveGroup(create.note, [], [note], cursor)
  ).rejects.toThrow();
  expect(writes).toHaveBeenCalledTimes(1);
  expect(disk.size).toBe(0);
});

it('does not reopen a copied MIMIR update as a saved key', async () => {
  const { create, change } = await history();
  const copy = { ...create.note, note: row(change, 1).note, txId: change.id! };
  expect(reopenKeyNote(copy, ring, create).kind).toBe('rejected');
});

it('announces saved joins, creations and mute changes only after persistence', async () => {
  const saved: storage.AccountGroups[] = [];
  const stopThrowing = storage.onJoinedGroupsChanged(() => {
    throw Error('listener failed');
  });
  const stop = storage.onJoinedGroupsChanged(() => {
    saved.push(JSON.parse(disk.get('@messages/groups/account/' + b.addr)!));
  });
  try {
    const edit = (change: (groups: storage.AccountGroups['groups']) => void) =>
      storage.updateAccountGroups(b.addr, ({ groups }) => change(groups));
    await edit((g) => {
      g[a.addr] = { ...invited };
    });
    await edit((g) => {
      g[a.addr].state = 'ignored';
    });
    expect(saved).toHaveLength(0);
    const joined = await edit((g) => {
      g[a.addr].state = 'joined';
    });
    const createdGroup = await edit((g) => {
      g[outsider.addr] = { ...invited, creator: b.addr, state: 'joined' };
    });
    await edit((g) => {
      g[a.addr].readTo = { round: 22, intra: 1 };
    });
    await edit((g) => {
      g[a.addr].hidden = true;
    });
    const muted = await edit((g) => {
      g[a.addr].muted = true;
    });
    const unmuted = await edit((g) => {
      delete g[a.addr].muted;
    });
    writes.mockRejectedValueOnce(Error('disk full'));
    await expect(
      edit((g) => {
        g[a.addr].muted = true;
      })
    ).rejects.toThrow('disk full');
    stop();
    await edit((g) => {
      delete g[a.addr];
    });
    expect(saved).toEqual([joined, createdGroup, muted, unmuted]);
  } finally {
    stopThrowing();
    stop();
  }
});
