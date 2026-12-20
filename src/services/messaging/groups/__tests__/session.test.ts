import {
  chain,
  readSigner,
  lookupTransaction,
  history,
  known,
  rows,
  row,
  message,
  noteText,
  search,
  page,
  deferred,
  writes,
  disk,
  text,
} from './reads';
import algosdk from 'algosdk';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import { AppLockSignal } from '@/services/secure/appLockState';
import { runWipeResets } from '@/services/wipe/gate';
import {
  a,
  b,
  c,
  bytes,
  chat,
  created,
  creation,
  laterCreation,
  list,
  key,
  nonce,
  outsider,
  payment,
  ring,
  update,
  auth,
  authMap,
} from './fixtures';
import { decodeNote, encodeNote, GROUP_NOTE_PREFIX } from '../codec';
import * as groupKeys from '../groupKeys';
import { keyToSendUnder, sealMessage } from '../sendKey';
import { acceptCreate, acceptKeyUpdate, acceptNote } from '../trust';
import { wrap, seal } from '../groupKeys';
import * as proof from '../../txnProof';

import { GroupService as service } from '..';
import * as storage from '../storage';
import * as session from '../session';

afterEach(() => session.clearGroupSession());
const empty = { id: null, round: null };
const joined = { state: 'joined', creator: a.addr, createRound: 20 } as const;

it('saves the invite cursor and syncs both other groups when the first cannot open', async () => {
  const first = algosdk.encodeAddress(bytes(40));
  const second = await created();
  const third = await created({ ...list, threshold: 1 });
  const account = await storage.readAccountGroups(b.addr);
  account.discovered = true;
  account.groups[first] = joined;
  for (const create of [second, third]) {
    await storage.saveGroup(create.note, [], [], empty);
    account.groups[create.note.receiver] = joined;
    rows.push(row(message(create), rows.length + 1));
  }
  await storage.updateAccountGroups(b.addr, () => account);
  rows.push(row(creation().invite, 3));

  const result = await service.syncAccount(ring, known);
  expect(result.failed).toEqual([first]);
  const saved = await storage.readAccountGroups(b.addr);
  expect(saved.discovered).toBe(true);
  expect(saved.invites).toEqual({ id: 3, round: 20 });
  for (const { note } of [second, third]) {
    expect(saved.groups[note.receiver].readTo).toEqual({ round: 24, intra: 2 });
    expect((await storage.readGroup(note.receiver))?.notes).toHaveLength(1);
  }
  await expect(service.syncGroup(ring, first)).rejects.toThrow(
    'Cannot open group'
  );
});

it('finishes discovery and reaches the next batch when a joined group the account created fails', async () => {
  const own = { ...ring, accountAddress: a.addr, current: chat(3) };
  const first = creation();
  const last = creation({ ...list, threshold: 1 });
  chain.push(first.candidate(), last.candidate());
  const failed = [
    first.group,
    ...[41, 42, 43].map((seed) => algosdk.encodeAddress(bytes(seed))),
  ];
  await storage.updateAccountGroups(a.addr, (account) => {
    for (const group of [...failed, last.group]) account.groups[group] = joined;
  });
  const lookup = search.getMockImplementation()!;
  search.mockImplementation(async (query) => {
    if (query.address === first.group) throw Error('unavailable');
    return lookup(query);
  });

  expect((await service.syncAccount(own)).failed).toEqual(failed);
  const saved = await storage.readAccountGroups(a.addr);
  expect(saved.discovered).toBe(true);
  expect(saved.groups[last.group].readTo).toEqual({ round: 20, intra: 2 });
});

it('aborts account sync when removal revokes a group in flight', async () => {
  const { group } = await history();
  await service.discover(ring, known);
  const started = deferred(),
    finish = deferred();
  page
    .mockResolvedValueOnce({ data: [row(creation().invite, 1)] })
    .mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
      return { data: [] };
    });
  const pending = service.syncAccount(ring, known);
  await started.promise;
  await storage.forgetAccountGroups(b.addr);
  writes.mockClear();
  finish.resolve();
  await expect(pending).rejects.toThrow('Group session unavailable');
  expect(writes).not.toHaveBeenCalled();
  expect(
    (await storage.readAccountGroups(b.addr)).groups[group]
  ).toBeUndefined();
});

it.each([false, true])(
  'merges a concurrent ignore, mute and read while discovering invites (found join %s)',
  async (foundJoin) => {
    const { group } = await history();
    if (!foundJoin) chain.pop();
    const extra = creation({ ...list, threshold: 3 });
    chain.push(extra.invite, extra.candidate());
    const other = await created({ ...list, threshold: 1 });
    const address = other.note.receiver;
    await storage.saveGroup(other.note, [], [], empty);
    await storage.updateAccountGroups(b.addr, (account) => {
      account.discovered = true;
      account.groups[group] = { ...joined, state: 'invited' };
      account.groups[address] = { ...joined, readTo: { round: 21, intra: 0 } };
    });
    const started = deferred(),
      finish = deferred();
    page.mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
      return { data: [row(extra.invite, 1)] };
    });
    const pending = service.syncAccount(ring, known);
    await started.promise;
    const readTo = { round: 30, intra: 1 };
    await storage.updateAccountGroups(b.addr, (current) => {
      current.groups[group].state = 'ignored';
      current.groups[address].muted = true;
      current.groups[address].readTo = readTo;
    });
    finish.resolve();

    const result = await pending;
    const saved = await storage.readAccountGroups(b.addr);
    expect(saved.groups[address]).toMatchObject({ muted: true, readTo });
    expect(saved.groups[group].state).toBe(foundJoin ? 'joined' : 'ignored');
    if (foundJoin)
      expect(saved.groups[group].joinedAt).toEqual({ round: 22, intra: 2 });
    expect(saved.groups[extra.group].state).toBe('invited');
    expect(saved.invites).toEqual({ id: 1, round: 20 });
    expect(result.account).toEqual(saved);
    expect(result.known).toEqual([extra.group]);
  }
);

it('tries the genuine invite after a newer one from another unknown sender', async () => {
  const { group } = await history();
  chain.pop();
  const note = encodeNote({ type: 3, group });
  chain.push(payment(note, b.addr, outsider.addr, outsider, 30));
  const result = await service.discover(ring, { includeUnknown: true });
  expect(result.unknown).toEqual([group]);
  expect(result.account.groups[group]).toMatchObject({
    creator: a.addr,
    createRound: 20,
  });
});

it('reuses verified accepts on an unchanged poll', async () => {
  const { group, create, accept } = await history();
  rows.push(row(accept, 1), row(message(create), 2));
  const signature = jest.spyOn(proof, 'checkPaymentSignature');
  try {
    await service.syncAccount(ring, known);
    expect(signature).toHaveBeenCalled();
    signature.mockClear();
    search.mockClear();
    await service.syncAccount(ring, known);
    expect(
      session
        .groupSession(ring)
        .get(group)
        ?.accepts.map((n) => n.txId)
    ).toEqual([accept.id]);
    expect(signature).not.toHaveBeenCalled();
    expect(search.mock.calls).toEqual([
      [expect.objectContaining({ address: group, rekey: true, min: 20 })],
    ]);
  } finally {
    signature.mockRestore();
  }
});

it.each(['accept', 'create'])(
  'leaves a planted list invited after an own %s signed by its invented signer',
  async (kind) => {
    const roster = {
      ...list,
      members: list.members.map((m) =>
        m.account === b.addr ? { ...m, signer: outsider.addr } : m
      ),
    };
    const { group, candidate, invite, fields } = creation(
      roster,
      undefined,
      kind === 'create' ? b.addr : a.addr
    );
    if (kind === 'create') chain.push(candidate(outsider));
    else {
      const create = await created(roster);
      chain.push(
        invite,
        candidate(),
        payment(
          encodeNote({
            type: 4,
            keyId: fields.commit.slice(0, 16),
            sealed: seal(
              { type: 4, listHash: create.listHash },
              group,
              b.addr,
              key,
              nonce
            ),
          }),
          group,
          b.addr,
          outsider,
          22
        )
      );
    }
    const result = await service.syncAccount(ring, known);
    expect(result.account.groups[group].state).toBe('invited');
    expect(result.account.groups[group].joinedAt).toBeUndefined();
  }
);

function ownHistory() {
  readSigner.mockResolvedValue({ isRekeyed: true, authAddress: outsider.addr });
  const pk = ring.current.pk;
  const v3 = Buffer.from(
    JSON.stringify({ pk, auth: b.addr, m: 'ed25519' })
  ).toString('base64');
  const proof = payment('voi-msg-key:v3:' + v3, b.addr, b.addr, b, 10, 1);
  chain.push(payment('voi-msg-key:v1:' + pk, b.addr, b.addr, b, 10, 0), proof);
  return payment('', b.addr, b.addr, b, 23, 0, outsider.addr);
}

it.each(['accept', 'create'])(
  'recovers our %s after a rekey only once the full history is available',
  async (kind) => {
    const { group, candidate } = creation(list, undefined, b.addr);
    if (kind === 'create') chain.push(candidate(b));
    else await history();
    const change = ownHistory();
    const read = search.getMockImplementation()!;
    const outer = payment('', a.addr, a.addr, a, 23, 0);
    outer.innerTxns = [change];
    let offline = true;
    search.mockImplementation(async (q) => {
      if (!q.rekey || q.address !== b.addr) return read(q);
      if (!q.next)
        return { transactions: [], nextToken: 'more', currentRound: 30n };
      if (offline) throw Error('offline');
      return { transactions: [outer], currentRound: 30n };
    });
    const failed = await service.syncAccount(ring, known);
    expect(failed.account.groups[group]).toBeUndefined();
    expect(failed.account.discovered).toBe(false);
    offline = false;
    const restored = await service.syncAccount(ring, known);
    expect(restored.account.groups[group]).toMatchObject({
      state: 'joined',
      joinedAt: { round: kind === 'create' ? 20 : 22, intra: 2 },
    });
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        address: b.addr,
        role: 'sender',
        rekey: true,
        size: 200,
        next: 'more',
      })
    );
    expect(lookupTransaction).not.toHaveBeenCalled();
    session.clearGroupSession();
    readSigner.mockRejectedValue(Error('offline'));
    const saved = await service.syncAccount(ring, { ...known, refresh: true });
    expect(saved.account.groups[group]).toEqual(restored.account.groups[group]);
  }
);

it.each(['missing round', 'behind', 'stalled', 'too many pages'])(
  'defers recovery with an incomplete rekey search (%s)',
  async (why) => {
    const { group } = await history();
    const change = ownHistory();
    const read = search.getMockImplementation()!;
    let pages = 0;
    search.mockImplementation(async (q) => {
      if (!q.rekey || q.address !== b.addr) return read(q);
      pages++;
      return {
        transactions: [change],
        currentRound:
          why === 'missing round' ? undefined : why === 'behind' ? 19n : 30n,
        nextToken:
          why === 'stalled'
            ? 'same'
            : why === 'too many pages'
              ? String(pages)
              : undefined,
      };
    });
    const result = await service.syncAccount(ring, known);
    expect(result.failed).toEqual([group]);
    expect(result.account.discovered).toBe(false);
    expect(result.account.groups[group]).toBeUndefined();
    expect(pages).toBe(
      why === 'too many pages' ? 50 : why === 'stalled' ? 2 : 1
    );
  }
);

it('keeps an invite during a failed signer read and retries without a refresh', async () => {
  const { group, accept } = await history();
  chain.pop();
  const before = await service.discover(ring, known);
  chain.push(accept);
  readSigner.mockRejectedValueOnce(Error('offline'));
  const failed = await service.syncAccount(ring, { ...known, refresh: true });
  expect(failed.account.groups[group]).toEqual(before.account.groups[group]);
  expect(failed.account.discovered).toBe(false);
  expect(
    (await service.syncAccount(ring, known)).account.groups[group].state
  ).toBe('joined');
});

it('requires both prior proofs and never substitutes the current signer for an own accept', async () => {
  const { group } = await history(outsider);
  const change = ownHistory();
  chain.push(change);
  expect(
    (await service.discover(ring, known)).account.groups[group].state
  ).toBe('invited');
  chain.length = 0;
  await history();
  chain.push(change);
  expect(
    (await service.discover(ring, known)).account.groups[group].state
  ).toBe('invited');
  ownHistory();
  change.confirmedRound = 18n;
  expect(
    (await service.discover(ring, known)).account.groups[group].state
  ).toBe('invited');
});

it('restores a verified join with history already read', async () => {
  const { group, create, accept } = await history();
  rows.push(row(message(create), 1));
  await service.syncAccount(ring, known);
  const saved = await storage.readAccountGroups(b.addr);
  expect(saved.discovered).toBe(true);
  expect(saved.groups[group]).toMatchObject({
    state: 'joined',
    joinedAt: { round: Number(accept.confirmedRound), intra: 2 },
    readTo: { round: 24, intra: 2 },
  });
  expect(search.mock.calls.map(([q]) => q)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        prefix: 'voi-grp:v1:AQAA',
        address: group,
        min: 20,
        max: 20,
        role: 'receiver',
      }),
      expect.objectContaining({
        prefix: 'voi-grp:v1:BAAA',
        address: b.addr,
        role: 'sender',
      }),
    ])
  );
});
it('keeps a forged join invited even with a matching MIMIR accept', async () => {
  const { group, accept } = await history(outsider);
  rows.push(row(accept, 1));
  const result = await service.syncAccount(ring, known);
  expect(result.known).toEqual([group]);
  expect((await storage.readAccountGroups(b.addr)).groups[group].state).toBe(
    'invited'
  );
  expect(page.mock.calls.some(([r]) => r === group)).toBe(false);
});
it('recognizes a creator without an invite or accept', async () => {
  const { group } = await history();
  const own = { ...ring, accountAddress: a.addr, current: chat(3) };
  await service.syncAccount(own);
  expect((await storage.readAccountGroups(a.addr)).groups[group].state).toBe(
    'joined'
  );
});
it('does not mark incomplete discovery complete', async () => {
  search.mockRejectedValueOnce(Error('down'));
  await expect(service.discover(ring, known)).rejects.toThrow();
  expect((await storage.readAccountGroups(b.addr)).discovered).toBe(false);
});
it('defers unknown groups and drops blocked invitations before a lookup', async () => {
  const { group } = await history();
  chain.pop();
  const result = await service.discover(ring);
  expect(result.unknown).toEqual([group]);
  expect(result.known).toEqual([]);
  expect(search.mock.calls.some(([q]) => q.address === group)).toBe(false);
  await storage.saveBlocked([a.addr]);
  expect(
    (await service.discover(ring, { includeUnknown: true })).unknown
  ).toEqual([]);
  expect(search.mock.calls.some(([q]) => q.address === group)).toBe(false);
  await storage.saveBlocked([]);
  await service.discover(ring, { includeUnknown: true });
  expect(search.mock.calls.some(([q]) => q.address === group)).toBe(true);
});
it('keeps an ignored invite across a restart', async () => {
  const { group } = await history();
  chain.pop();
  await service.discover(ring, known);
  await storage.updateAccountGroups(b.addr, (account) => {
    account.groups[group].state = 'ignored';
  });
  await jest.isolateModulesAsync(async () => {
    require('@/services/secure/appLockState').AppLockSignal.setUnlocked(true);
    expect(
      (await require('..').GroupService.discover(ring, known)).known
    ).toEqual([]);
    expect(
      (await require('../storage').readAccountGroups(b.addr)).groups[group]
        .state
    ).toBe('ignored');
  });
});

describe('ignored invite stubs', () => {
  async function ignoredStub() {
    const { group, create } = await history();
    chain.pop();
    const { account } = await service.discover(ring);
    expect(account.groups[group].state).toBe('invited');
    expect(account.groups[group].createIntra).toBeUndefined();
    await expect(storage.readGroup(group)).resolves.toBeNull();
    const saved = await storage.updateAccountGroups(b.addr, (data) => {
      data.groups[group].state = 'ignored';
    });
    session.clearGroupSession();
    return { group, create, stub: saved.groups[group] };
  }

  beforeAll(() => {
    jest.doMock('../sendReads', () => ({
      fees: async () => ({ message: 1000n, total: 1000n }),
    }));
  });
  afterAll(() => {
    jest.dontMock('../sendReads');
  });

  it('opens an ignored invite whose create was never accepted', async () => {
    const { group, create } = await ignoredStub();
    await expect(service.openInvite(ring, group)).resolves.toMatchObject({
      kind: 'allowed',
      fee: 1000n,
    });
    expect(
      (await storage.readAccountGroups(b.addr)).groups[group]
    ).toMatchObject({
      state: 'ignored',
      createIntra: create.note.intra,
    });
    await expect(storage.readGroup(group)).resolves.not.toBeNull();
  });

  it('leaves the ignored record untouched after a failed read and opens it later', async () => {
    const { group, stub } = await ignoredStub();
    const read = search.getMockImplementation()!;
    search.mockImplementation(async (q) => {
      if (q.address === group) throw Error('unavailable');
      return read(q);
    });
    const failed = await service
      .openInvite(ring, group)
      .catch((error) => error);
    expect(
      (await storage.readAccountGroups(b.addr)).groups[group]
    ).toStrictEqual(stub);
    search.mockImplementation(read);
    await expect(service.openInvite(ring, group)).resolves.toMatchObject({
      kind: 'allowed',
    });
    expect(failed).toEqual(Error('unavailable'));
  });

  it('skips the ignored stub during normal sync', async () => {
    const { group, stub } = await ignoredStub();
    search.mockClear();
    await service.syncAccount(ring, { includeUnknown: true, ...known });
    expect(search.mock.calls.some(([q]) => q.address === group)).toBe(false);
    expect(
      (await storage.readAccountGroups(b.addr)).groups[group]
    ).toStrictEqual(stub);
  });
});

it('opens at most the newest 20 invitations per section', async () => {
  for (const sender of [a, c]) {
    for (let i = 0; i < 21; i++) {
      const group = algosdk.encodeAddress(bytes(i + (sender === a ? 1 : 31)));
      chain.push(
        payment(
          encodeNote({ type: 3, group }),
          b.addr,
          sender.addr,
          sender,
          30 + i
        )
      );
    }
  }
  await service.discover(ring, { ...known, includeUnknown: true });
  const reads = search.mock.calls.filter(([q]) => q.address !== b.addr);
  const creates = reads.filter(([q]) => q.prefix === 'voi-grp:v1:AQAA');
  const members = reads.filter(([q]) => q.prefix === 'voi-grp:v1:CwAA');
  expect(reads).toHaveLength(80);
  expect(creates).toHaveLength(40);
  expect(creates.every(([q]) => q.min! > 30)).toBe(true);
  expect(members.map(([q]) => q.address)).toEqual(
    creates.map(([q]) => q.address)
  );
});
it('keeps the member copy and damaged message as unreadable', async () => {
  const { group, create } = await history();
  const original = noteText(message(create));
  const copy = payment(original, group, c.addr, c, 25);
  const fields = decodeNote(original);
  if (!fields || fields === 'unknown' || fields.type !== 5)
    throw Error('Expected message');
  fields.sealed[24] ^= 1;
  const damaged = payment(encodeNote(fields), group, a.addr, a, 27);
  rows.push(
    row(copy, 1),
    row(payment(original, group, outsider.addr, outsider, 26), 2),
    row(damaged, 3)
  );
  await service.syncAccount(ring, known);
  session.clearGroupSession();
  const live = await service.syncGroup(ring, group);
  expect(live.messages).toHaveLength(0);
  expect(live.unreadable.map((n) => n.txId)).toEqual([copy.id, damaged.id]);
  expect((await storage.readGroup(group))?.notes.map((n) => n.txId)).toEqual([
    copy.id,
    damaged.id,
  ]);
}, 30_000);

it('does not look for key updates again because of an unreadable message', async () => {
  const { group, create } = await history();
  const note = encodeNote({
    type: 5,
    keyId: create.keyId,
    sealed: bytes(1, 80),
  });
  rows.push(row(payment(note, group, a.addr, a, 27), 1));
  await service.syncAccount(ring, known);
  search.mockClear();
  const live = await service.syncGroup(ring, group);
  expect(live.unreadable).toHaveLength(1);
  expect(search.mock.calls).toEqual([
    [expect.objectContaining({ address: group, rekey: true, min: 20 })],
  ]);
}, 30_000);

it('reads both messages and joins when a later key has the same label', async () => {
  const id = groupKeys.keyId(creation().fields.commit);
  const label = jest.spyOn(groupKeys, 'keyId').mockReturnValue(id);
  try {
    const { group, create, opened, change, accept } = await history();
    expect(create.keyId).toEqual(opened.keyId);
    expect(create.commit).not.toEqual(opened.commit);
    await service.syncAccount(ring, known);
    const joinUnder = (secret: Uint8Array, round: number) => {
      const sealed = seal(
        { type: 4, listHash: create.listHash },
        group,
        c.addr,
        secret,
        nonce
      );
      return payment(
        encodeNote({ type: 4, keyId: id, sealed }),
        group,
        c.addr,
        c,
        round
      );
    };
    const join = joinUnder(opened.groupKey, 23);
    const first = message(create);
    const second = message(opened, 25);
    const damaged = encodeNote({ type: 5, keyId: id, sealed: bytes(1, 80) });
    const bad = payment(damaged, group, c.addr, c, 26);
    const badJoin = joinUnder(bytes(95), 27);
    chain.push(change);
    rows.push(
      row(accept, 1),
      row(change, 2),
      row(join, 3),
      row(first, 4),
      row(second, 5),
      row(bad, 6),
      row(badJoin, 7)
    );
    const live = await service.syncGroup(ring, group);
    expect(live.keys).toHaveLength(2);
    expect(live.accepts.map((n) => n.txId)).toEqual([accept.id, join.id]);
    expect(live.messages.map((m) => [m.note.txId, m.text])).toEqual([
      [first.id, text],
      [second.id, text],
    ]);
    expect(live.unreadable.map((n) => n.txId)).toEqual([bad.id]);
  } finally {
    label.mockRestore();
  }
}, 30_000);

it('keeps the first old update with a saved join label when trimming', async () => {
  const label = jest.spyOn(groupKeys, 'keyId').mockReturnValue(bytes(9, 16));
  try {
    const { create, opened, accept } = await history();
    const live = session.groupSession(ring).install(create);
    const second = await acceptKeyUpdate(
      update(create, 76).txn(a, 2),
      create,
      ring,
      auth
    );
    const latest = await acceptKeyUpdate(
      update(create, 77).txn(a, 3),
      create,
      ring,
      auth
    );
    if (second.kind !== 'opened' || latest.kind !== 'opened')
      throw Error('Expected updates');
    live.keys.push(opened, second, ...Array(50).fill(latest));
    storage.trimUpdates(live, [{ ...create.note, note: noteText(accept) }]);
    expect(live.keys.includes(opened)).toBe(true);
    expect(live.keys.includes(second)).toBe(false);
    expect(second.groupKey).toEqual(new Uint8Array(32));
    expect(opened.groupKey).not.toEqual(new Uint8Array(32));
  } finally {
    label.mockRestore();
  }
}, 30_000);

it('keeps notes from two same-round lists separate even with the same group key', async () => {
  const { group, tx: later } = await history();
  const first = creation({ ...list, name: 'Trip\u200b fund' });
  first.fields.wraps[1] = bytes(0, 48);
  const earlier = first.candidate(a, 1);
  chain.push(earlier);
  const other = await acceptCreate({
    candidates: [earlier, later],
    ring: { ...ring, accountAddress: c.addr, current: chat(9) },
    invite: payment(encodeNote({ type: 3, group }), c.addr),
  });
  if (other.kind !== 'opened') throw Error('Expected first list');
  expect(other.note.txId).toBe(earlier.id);
  const change = update(other).txn();
  const accept = encodeNote({
    type: 4,
    keyId: other.keyId,
    sealed: seal(
      { type: 4, listHash: other.listHash },
      group,
      c.addr,
      key,
      nonce
    ),
  });
  const sent = message(other);
  chain.push(change);
  rows.push(row(payment(accept, group, c.addr, c, 23), 1), row(sent, 2));
  await service.syncAccount(ring, known);
  const live = await service.syncGroup(ring, group);
  expect(live.create.note.txId).toBe(later.id);
  expect(live.create.groupKey).toEqual(other.groupKey);
  expect(live.create.list).toEqual(other.list);
  expect(await acceptKeyUpdate(change, live.create, ring, auth)).toMatchObject({
    kind: 'rejected',
    reason: 'context',
  });
  expect(live.keys).toHaveLength(1);
  expect(live.accepts).toHaveLength(0);
  expect(live.messages).toHaveLength(0);
  expect(live.unreadable.map((n) => n.txId)).toEqual([sent.id]);
  expect((await storage.readGroup(group))?.notes.map((n) => n.txId)).toEqual([
    sent.id,
  ]);
}, 30_000);

it('exchanges messages after name cleaning and reopening the create from storage', async () => {
  const { group, candidate, invite } = creation({
    ...list,
    name: 'Trip\u200b fund',
  });
  const tx = candidate();
  const sender = await acceptCreate({
    candidates: [tx],
    ring: { ...ring, accountAddress: a.addr, current: chat(3) },
  });
  if (sender.kind !== 'opened') throw Error('Expected creator key');
  expect(sender.list.name).toBe(list.name);
  expect(sender.listHash).not.toEqual((await created()).listHash);
  chain.push(invite, tx);
  await service.discover(ring, known);
  await storage.updateAccountGroups(b.addr, (data) => {
    data.groups[group].state = 'joined';
  });
  for (const round of [24, 25]) {
    rows.push(row(message(sender, round), rows.length + 1));
    const live = await service.syncGroup(ring, group);
    expect(live.create.listHash).toEqual(sender.listHash);
    expect(live.messages.map((m) => m.text)).toEqual(rows.map(() => text));
    const reply = sealMessage(
      keyToSendUnder(live.create, authMap)!,
      b.addr,
      'reply',
      bytes(round + 2, 24)
    );
    expect(
      await acceptNote(
        payment(reply, group, b.addr, b),
        sender,
        [sender],
        a.addr,
        auth
      )
    ).toMatchObject({ kind: 'message', text: 'reply' });
    session.clearGroupSession();
  }
}, 30_000);

it('shows one unknown line and saves nothing from non-members', async () => {
  const { group, create } = await history();
  rows.push(
    row(payment('voi-grp:v2:x', group), 1),
    row(payment('voi-grp:v1:BgAA', group), 2),
    row(payment('voi-grp:v2:x', group, outsider.addr, outsider), 3),
    { ...row(message(create), 4), sender: outsider.addr }
  );
  await service.syncAccount(ring, known);
  const live = await service.syncGroup(ring, group);
  expect(live.unknown).toBe(true);
  expect(live.messages).toHaveLength(0);
  expect(live.unreadable).toHaveLength(0);
  expect((await storage.readGroup(group))?.notes.map((n) => n.sender)).toEqual([
    a.addr,
    a.addr,
  ]);
});
function reservedNotes(note: string) {
  const data = decodeBase64(note.slice(GROUP_NOTE_PREFIX.length));
  return [1, 2].flatMap((offset) => {
    const changed = data.slice();
    changed[offset] = 1;
    return [changed, changed.slice(0, 3)].map(
      (bytes) => GROUP_NOTE_PREFIX + encodeBase64(bytes)
    );
  });
}

it.each(['MIMIR', 'indexer'])(
  'treats reserved headers from %s as unknown only for members',
  async (source) => {
    const { group, tx, change, accept, create } = await history();
    await service.syncAccount(ring, known);
    const notes = [tx, change, chain[0], accept, message(create)].flatMap((t) =>
      reservedNotes(noteText(t))
    );
    const from = (sender: string) =>
      notes.map(
        (note, i) =>
          new algosdk.indexerModels.Transaction({
            ...tx,
            sender,
            id: sender + i,
            note: new TextEncoder().encode(note),
          })
      );
    const members = from(a.addr);
    const outsiders = from(outsider.addr);
    if (source === 'indexer') {
      chain.length = 0;
      chain.push(...outsiders, ...members);
      page.mockRejectedValueOnce(Error('offline'));
    } else {
      rows.push(...[...outsiders, ...members].map((t, i) => row(t, i + 1)));
    }
    const live = await service.syncGroup(ring, group);
    expect(live.unknown).toBe(true);
    expect(live.keys).toEqual([live.create]);
    expect(live.accepts).toHaveLength(0);
    expect(live.messages).toHaveLength(0);
    expect(live.unreadable).toHaveLength(0);
    const saved = await storage.readGroup(group);
    expect(saved?.notes.map((n) => n.txId)).toEqual(members.map((t) => t.id));
    expect(saved?.file.create.txId).toBe(tx.id);
    expect(saved?.file.keyUpdates).toEqual([]);
  },
  30_000
);

it('checks the header before reusing a cached accept by transaction ID', async () => {
  const { group, accept } = await history();
  rows.push(row(accept, 1));
  await service.syncAccount(ring, known);
  expect((await service.syncGroup(ring, group)).accepts).toHaveLength(1);
  accept.note = new TextEncoder().encode(reservedNotes(noteText(accept))[0]);
  page.mockRejectedValueOnce(Error('offline'));
  const live = await service.syncGroup(ring, group);
  expect(live.unknown).toBe(true);
  expect(live.accepts).toHaveLength(0);
  expect((await storage.readAccountGroups(b.addr)).groups[group].state).toBe(
    'joined'
  );
}, 30_000);

it('drops reserved invites even when the indexer returns them for a type search', async () => {
  const { invite, candidate, group } = creation();
  const invites = reservedNotes(noteText(invite)).map((note) =>
    payment(note, b.addr)
  );
  chain.push(candidate());
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) =>
    q.prefix.endsWith('AwAA') ? { transactions: invites } : read(q)
  );
  const result = await service.discover(ring, known);
  expect(result.account.groups[group]).toBeUndefined();
  expect(await storage.readGroup(group)).toBeNull();
}, 30_000);

it('searches once for many messages naming an unknown key and verifies the indexer copy', async () => {
  const { group, opened, change, create } = await history();
  await service.syncAccount(ring, known);
  search.mockClear();
  const forged = update(create, 16).txn(outsider);
  chain.push(forged, change);
  rows.push(row(message(opened), 1), row(message(opened, 25), 2));
  const live = await service.syncGroup(ring, group);
  expect(
    search.mock.calls.filter(([q]) => q.prefix === 'voi-grp:v1:AgAA')
  ).toHaveLength(1);
  expect(live.messages.map((m) => m.text)).toEqual([text, text]);
  expect(
    (await storage.readGroup(group))?.file.keyUpdates.map((n) => n.txId)
  ).toEqual([change.id]);
});
it('retries a saved closed update when the ring gains a key', async () => {
  const { group, create } = await history();
  const { fields, next, txn } = update(create, 17);
  fields.wraps[1] = wrap(bytes(57), chat(80).publicKey, fields.commit, next);
  const change = txn();
  const changed = { ...ring, current: chat(80), previous: [ring.current] };
  const open = await acceptKeyUpdate(change, create, changed, auth);
  if (open.kind !== 'opened') throw Error('fixture');
  chain.push(change);
  rows.push(row(message(open), 1));
  await service.syncAccount(ring, known);
  expect((await service.syncGroup(ring, group)).unreadable).toHaveLength(1);
  chain.pop();
  const live = await service.syncGroup(changed, group);
  expect(live.unreadable).toHaveLength(0);
  expect(live.messages[0].text).toBe(text);
});
it.each(['lock', 'wipe'])(
  'revokes in-flight sync on %s and reopens only after unlock',
  async (action) => {
    const { group, create, change, opened } = await history();
    chain.push(change);
    rows.push(row(message(create), 1), row(message(opened, 25), 2));
    await service.syncAccount(ring, known);
    const live = await service.syncGroup(ring, group);
    expect(live.messages).toHaveLength(2);
    const keys = live.keys.flatMap((k) =>
      k.kind === 'opened' ? [k.groupKey] : []
    );
    expect(keys).toHaveLength(2);
    const started = deferred(),
      finish = deferred();
    page.mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
      return { data: [row(message(create, 26), 3)] };
    });
    const pending = service.syncGroup(ring, group);
    await started.promise;
    writes.mockClear();
    if (action === 'lock') {
      AppLockSignal.setUnlocked(false);
      session.clearGroupSession();
    } else {
      runWipeResets();
      disk.clear();
    }
    expect(live.revoked).toBe(true);
    expect(live.create.list.name).toBe('');
    expect(live.messages).toHaveLength(0);
    expect(keys.every((k) => !k.some(Boolean))).toBe(true);
    finish.resolve();
    await expect(pending).rejects.toThrow();
    expect(writes).not.toHaveBeenCalled();
    if (action === 'lock') {
      await expect(service.syncGroup(ring, group)).rejects.toThrow();
      AppLockSignal.setUnlocked(true);
      const restored = await service.syncGroup(ring, group);
      expect(restored.create.list.name).toBe(list.name);
      expect(restored.messages.map((m) => m.text)).toEqual([text, text]);
    }
  }
);

it('saves a late signed update even when only saved messages trigger the search', async () => {
  const { group, change, opened } = await history();
  rows.push(row(message(opened), 1));
  await service.syncAccount(ring, known);
  chain.push(change);
  const live = await service.syncGroup(ring, group);
  expect(live.messages[0].text).toBe(text);
  expect(
    (await storage.readGroup(group))?.file.keyUpdates.map((n) => n.txId)
  ).toEqual([change.id]);
});

const cRing = { ...ring, accountAddress: c.addr, current: chat(9) };

async function discoverConflictingInvite() {
  const { group } = await history();
  const first = await service.discover(ring, known);
  expect(first.account.groups[group]).toMatchObject({
    ...joined,
    createIntra: 2,
  });
  expect((await storage.readGroup(group))?.file.create.round).toBe(20);
  const { tx, invite } = await laterCreation(cRing);
  chain.push(tx, invite);

  const result = await service.discover(cRing, known);
  expect(result.failed).toContain(group);
  expect(result.account.groups[group]).toMatchObject({
    state: 'invited',
    createRound: 30,
  });
  return group;
}

it('skips a cached invite that lost a list conflict without checking signers', async () => {
  const group = await discoverConflictingInvite();
  const onInvite = jest.fn();
  await service.syncAccount(cRing, { ...known, onInvite });
  expect(onInvite).not.toHaveBeenCalled();

  const reads = readSigner.mock.calls.length;
  await expect(service.openInvite(cRing, group)).resolves.toEqual({
    kind: 'retry',
  });
  expect(readSigner).toHaveBeenCalledTimes(reads);
});

it('keeps an invite that lost a list conflict unavailable across restart and rediscovery', async () => {
  const group = await discoverConflictingInvite();
  session.clearGroupSession();
  await expect(service.openInvite(cRing, group)).resolves.toEqual({
    kind: 'retry',
  });

  expect((await service.discover(cRing, known)).failed).toContain(group);
  readSigner.mockRejectedValueOnce(Error('offline'));
  const reads = readSigner.mock.calls.length;
  const result = await service.openInvite(cRing, group);
  expect(readSigner).toHaveBeenCalledTimes(reads);
  expect(result).toEqual({ kind: 'retry' });
});

it('reopens a joined group from its own saved create without searching or rewriting it', async () => {
  const { group, candidate } = creation(list, undefined, b.addr);
  const tx = candidate(b);
  chain.push(tx);
  const first = await service.discover(ring, known);
  expect(first.account.groups[group]).toMatchObject({
    ...joined,
    creator: b.addr,
    createIntra: 2,
  });
  expect((await storage.readGroup(group))?.file.create.txId).toBe(tx.id);
  session.clearGroupSession();
  search.mockClear();
  writes.mockClear();

  const result = await service.discover(ring, known);
  expect(result.failed).toEqual([]);
  expect(session.groupSession(ring).get(group)?.create.note.txId).toBe(tx.id);
  expect(search).not.toHaveBeenCalledWith(
    expect.objectContaining({
      address: group,
      role: 'receiver',
      prefix: GROUP_NOTE_PREFIX + 'AQAA',
    })
  );
  expect(writes).not.toHaveBeenCalledWith(
    '@messages/groups/group/' + group,
    expect.any(String)
  );
});

function sameRoundCreates(closedMember: 1 | 2) {
  const first = creation({ ...list, name: 'First trip' });
  first.fields.wraps[closedMember] = bytes(0, 48);
  const { group, invite, candidate } = creation();
  const earlier = first.candidate(a, 2);
  const later = candidate(a, 3);
  chain.push(
    later,
    earlier,
    invite,
    payment(encodeNote({ type: 3, group }), c.addr)
  );
  return { group, earlier, later };
}

it('recovers a joined create after another account saves an earlier create in the same round', async () => {
  const { group, earlier, later } = sameRoundCreates(1);
  const create = await created();
  const accept = encodeNote({
    type: 4,
    keyId: create.keyId,
    sealed: seal(
      { type: 4, listHash: create.listHash },
      group,
      b.addr,
      key,
      nonce
    ),
  });
  chain.push(payment(accept, group, b.addr, b, 22));
  await service.discover(cRing, known);
  expect((await storage.readGroup(group))?.file.create.txId).toBe(earlier.id);

  const result = await service.discover(ring, known);
  expect(result.account.groups[group]).toMatchObject({
    ...joined,
    createIntra: 3,
  });
  expect((await storage.readGroup(group))?.file.create.txId).toBe(later.id);
  expect((await service.syncGroup(ring, group)).create.note.txId).toBe(
    later.id
  );
  const other = await service.discover(cRing, known);
  expect(other.failed).toContain(group);
  expect(other.account.groups[group].createIntra).toBe(2);
});

it('opens the earlier of two readable creates when the later one is saved', async () => {
  const { group, earlier, later } = sameRoundCreates(2);
  await service.discover(cRing, known);
  expect((await storage.readGroup(group))?.file.create.txId).toBe(later.id);

  const result = await service.discover(ring, known);
  expect(session.groupSession(ring).get(group)?.create.note.txId).toBe(
    earlier.id
  );
  expect(result.account.groups[group]).toMatchObject({
    state: 'invited',
    createRound: 20,
    createIntra: 2,
  });
  expect((await storage.readGroup(group))?.file.create.txId).toBe(earlier.id);
});

it('syncs the joined create position after a restart with an earlier same-round file', async () => {
  const { group, candidate, invite } = creation();
  const later = await laterCreation(ring, 20, 3);
  chain.push(invite, candidate(a, 2), later.tx);
  await storage.saveGroup((await created()).note, [], [], empty);
  await storage.updateAccountGroups(b.addr, ({ groups }) => {
    groups[group] = { ...joined, createIntra: 3 };
  });
  session.clearGroupSession();

  const live = await service.syncGroup(ring, group);
  expect(live.create.note.intra).toBe(3);
  expect((await storage.readGroup(group))?.file.create.intra).toBe(3);
});

it('lists a conflicting first invite as failed and completes discovery', async () => {
  const { group, create } = await history();
  await storage.saveGroup(create.note, [], [], empty);
  const { tx, invite } = await laterCreation(cRing);
  chain.push(tx, invite);

  const result = await service.discover(cRing, known);
  expect(result.failed).toContain(group);
  expect(result.known).toContain(group);
  expect(result.account.groups[group]).toMatchObject({
    state: 'invited',
    creator: a.addr,
    createRound: 30,
  });
  expect(result.account.groups[group].cannotOpen).toBeUndefined();
  expect(result.account.discovered).toBe(true);
  expect(result.discoveryFailed).toBe(false);
});

it('restores the joined list after another account discovers a later invite first', async () => {
  const { group } = await history();
  await storage.updateAccountGroups(b.addr, ({ groups }) => {
    groups[group] = joined;
  });
  const { tx, invite } = await laterCreation(cRing);
  chain.push(tx, invite);
  await service.discover(cRing, known);
  expect((await storage.readGroup(group))?.file.create.round).toBe(30);

  const live = await service.syncGroup(ring, group);
  expect(live.create.note.round).toBe(20);
  expect((await storage.readGroup(group))?.file.create.round).toBe(20);

  const result = await service.discover(cRing, known);
  expect(result.failed).toContain(group);
  expect(result.account.groups[group]).toMatchObject({
    state: 'invited',
    creator: a.addr,
    createRound: 30,
  });
  expect(result.account.groups[group].cannotOpen).toBeUndefined();
  expect(result.account.discovered).toBe(true);
  expect(result.discoveryFailed).toBe(false);
});

it('recovers a later joined list from a signed accept on a new phone', async () => {
  const { group, candidate } = creation();
  const { create, tx, invite } = await laterCreation();
  const accept = encodeNote({
    type: 4,
    keyId: create.keyId,
    sealed: seal(
      { type: 4, listHash: create.listHash },
      group,
      b.addr,
      key,
      nonce
    ),
  });
  chain.push(
    candidate(),
    payment(encodeNote({ type: 3, group }), c.addr),
    tx,
    invite,
    payment(accept, group, b.addr, b, 32)
  );
  await service.discover(cRing, known);
  expect((await storage.readGroup(group))?.file.create.round).toBe(20);

  const result = await service.discover(ring, known);
  expect(result.account.groups[group]).toMatchObject({
    ...joined,
    createRound: 30,
  });
  expect((await storage.readGroup(group))?.file.create.round).toBe(30);
  expect((await service.discover(cRing, known)).failed).toContain(group);
});

it('rejects sync for the other joined list and keeps the saved joined list readable', async () => {
  const { create, group } = await history();
  const { tx, invite } = await laterCreation(cRing);
  chain.push(tx, invite);
  await storage.saveGroup(create.note, [], [], empty);
  await storage.updateAccountGroups(b.addr, ({ groups }) => {
    groups[group] = joined;
  });
  await storage.updateAccountGroups(c.addr, ({ groups }) => {
    groups[group] = { ...joined, createRound: 30 };
  });
  const before = await storage.readGroup(group);
  await expect(
    service.syncGroup(cRing, group).then((live) => live.create.note.round)
  ).rejects.toThrow('Group already created');
  expect(await storage.readGroup(group)).toEqual(before);
  expect((await service.syncGroup(ring, group)).create.note.round).toBe(20);
});

it('reopens the joined list after a restart with a mismatched unjoined file', async () => {
  const { group, create } = await history();
  const later = await laterCreation(cRing);
  await storage.updateAccountGroups(b.addr, ({ groups }) => {
    groups[group] = joined;
  });
  await storage.saveGroup(later.create.note, [], [], { id: 10, round: 40 });
  rows.push(row(message(create), 1));
  session.clearGroupSession();

  const live = await service.syncGroup(ring, group);
  expect(live.create.note.round).toBe(20);
  expect(live.messages.map((m) => m.text)).toEqual([text]);
  expect((await storage.readGroup(group))?.file.create.round).toBe(20);
});

it('ignores a later create for the same group during rediscovery', async () => {
  const { group } = await history();
  chain.pop();
  await service.discover(ring, known);
  const originalInvite = chain[0];
  const later = payment(
    new TextDecoder().decode(originalInvite.note),
    b.addr,
    a.addr,
    a,
    40
  );
  chain.splice(0, chain.length, later);
  await service.discover(ring, known);
  expect(
    (await storage.readAccountGroups(b.addr)).groups[group].createRound
  ).toBe(20);
});
