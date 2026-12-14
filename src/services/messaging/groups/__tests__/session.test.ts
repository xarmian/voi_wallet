import {
  chain,
  history,
  known,
  rows,
  row,
  message,
  search,
  page,
  deferred,
  writes,
  disk,
  text,
} from './reads';
import algosdk from 'algosdk';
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
  list,
  outsider,
  payment,
  ring,
  update,
  auth,
} from './fixtures';
import { encodeNote } from '../codec';
import { acceptKeyUpdate } from '../trust';
import { wrap } from '../groupKeys';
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
    expect([signature.mock.calls.length, search.mock.calls.length]).toEqual([
      0, 0,
    ]);
  } finally {
    signature.mockRestore();
  }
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
  expect(reads).toHaveLength(40);
  expect(reads.every(([q]) => q.min! > 30)).toBe(true);
});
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
