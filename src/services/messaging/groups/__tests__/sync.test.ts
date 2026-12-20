import algosdk from 'algosdk';
import {
  chain,
  client,
  history,
  health,
  known,
  lastRound,
  message,
  newest,
  noteText,
  page,
  readSigner,
  row,
  rows,
  search,
  text,
} from './reads';
import {
  a,
  b,
  c,
  auth,
  bytes,
  chat,
  created,
  creation,
  list,
  nonce,
  outsider,
  payment,
  ring,
  update,
} from './fixtures';
import { GroupService as service } from '..';
import { decodeNote, encodeNote } from '../codec';
import { seal } from '../groupKeys';
import { clearGroupSession, pendingCreations, groupSession } from '../session';
import {
  readAccountGroups,
  readGroup,
  saveGroup,
  updateAccountGroups,
} from '../storage';
import { addKeyUpdates } from '../updates';
import { acceptKeyUpdate } from '../trust';
import type { KeyEnvelope } from '../types';
import { runWipeResets } from '@/services/wipe/gate';

// Real signatures in JavaScript: over 5 s on a busy machine.
jest.setTimeout(30_000);

beforeEach(() => {
  runWipeResets();
});
afterEach(() => clearGroupSession());

function addCreate(sender = a, round = 20, intra = 1, signer = sender) {
  const { group, fields } = creation(
    { ...list, name: 'Group ' + round },
    undefined,
    sender.addr
  );
  const tx = payment(
    encodeNote(fields),
    group,
    sender.addr,
    signer,
    round,
    intra
  );
  chain.push(tx);
  if (sender !== b)
    chain.push(
      payment(
        encodeNote({ type: 3, group }),
        b.addr,
        sender.addr,
        sender,
        round,
        intra + 1
      )
    );
  return tx;
}

/** An update that repeats another one's commitment and opens for nobody. */
function copyOf(
  update: ReturnType<typeof payment>,
  round: number,
  intra?: number
) {
  const fields = decodeNote(noteText(update)) as KeyEnvelope & { type: 2 };
  const wraps = fields.wraps.map(() => bytes(99, 48));
  return payment(
    encodeNote({ ...fields, wraps }),
    update.paymentTransaction!.receiver,
    a.addr,
    a,
    round,
    intra
  );
}

it.each([a, b, c])(
  'takes the first valid creation before a later one by $addr',
  async (later) => {
    addCreate(later, 30);
    const first = addCreate();
    const group = first.paymentTransaction!.receiver;
    await service.discover(ring, { ...known, includeUnknown: true });
    expect((await readGroup(group))?.file.create.txId).toBe(first.id);
  }
);

it('orders same-round creates by their position even when the invites are reversed', async () => {
  const first = addCreate(c, 20, 1);
  addCreate(b, 20, 2);
  await service.discover(ring, { includeUnknown: true });
  expect(
    (await readGroup(first.paymentTransaction!.receiver))?.file.create.txId
  ).toBe(first.id);
});

it('skips an invalid earlier signature and opens the genuine invite', async () => {
  addCreate(a, 18, 1, outsider);
  const real = addCreate();
  const { known: groups } = await service.discover(ring, known);
  expect((await readGroup(groups[0]))?.file.create.txId).toBe(real.id);
});

it('retries the earliest unread candidate before accepting a later own create', async () => {
  const first = addCreate();
  const group = first.paymentTransaction!.receiver;
  addCreate(b, 30);
  const other = creation({ ...list, threshold: 1 });
  chain.push(other.invite, other.candidate());
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.address === group && q.min === 20 && q.max === 20)
      throw Error('offline');
    return read(q);
  });
  const result = await service.syncAccount(ring, known);
  expect(await readGroup(group)).toBeNull();
  expect(result.failed).toEqual([group]);
  expect(result.known).toEqual([other.group]);
  expect(result.account.discovered).toBe(false);
  search.mockImplementation(read);
  await service.syncAccount(ring, known);
  expect((await readGroup(group))?.file.create.txId).toBe(first.id);
});

it('finds a recent invite among the newest 10,000 of 10,001', async () => {
  const real = creation();
  const old = creation({ ...list, threshold: 1 });
  chain.push(real.candidate(), real.invite, old.candidate(), old.invite);
  const junk = payment(
    encodeNote({ type: 3, group: real.group }),
    b.addr,
    outsider.addr,
    outsider,
    20
  );
  const invites = [real.invite, ...Array(9999).fill(junk), old.invite];
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (!q.prefix.endsWith('AwAA')) return read(q);
    const start = Number(q.next ?? 0);
    const end = start + q.size;
    return {
      transactions: invites.slice(start, end),
      nextToken: end < invites.length ? String(end) : undefined,
    };
  });
  expect(await service.discover(ring, known)).toMatchObject({
    known: [real.group],
    discoveryFailed: false,
  });
  expect(
    search.mock.calls.filter(([q]) => q.prefix.endsWith('AwAA'))
  ).toHaveLength(50);
});

it('recovers own creates and joins on a new phone through a failed invite search', async () => {
  const joined = await history();
  const own = creation({ ...list, threshold: 1 }, undefined, b.addr);
  chain.push(own.candidate(b));
  search.mockRejectedValueOnce(Error('offline'));
  const result = await service.syncAccount(ring, known);
  expect(result).toMatchObject({
    discoveryFailed: true,
    failed: [],
    account: {
      discovered: false,
      groups: {
        [joined.group]: { state: 'joined' },
        [own.group]: { state: 'joined' },
      },
    },
  });
});

describe('own create candidates', () => {
  function recordJoined(group: string, creator: string) {
    return updateAccountGroups(b.addr, (data) => {
      data.groups[group] = { state: 'joined', creator, createRound: 20 };
    });
  }

  function failInvites(exact: boolean) {
    const read = search.getMockImplementation()!;
    search.mockImplementation(async (q) => {
      if (
        q.prefix.endsWith('AwAA') ||
        (exact && q.prefix.startsWith('voi-grp:v1:Aw'))
      )
        throw Error('offline');
      return read(q);
    });
  }

  it('syncs a joined group while every invite search fails', async () => {
    const own = addCreate(b);
    const group = own.paymentTransaction!.receiver;
    await recordJoined(group, b.addr);
    failInvites(true);
    const result = await service.syncAccount(ring, known);
    expect(result).toMatchObject({ failed: [], discoveryFailed: true });
    expect((await readGroup(group))?.file.create.txId).toBe(own.id);
  });

  it.each(['complete', 'failed'])(
    'checks for an older invite after discovery fails and the exact search is %s',
    async (outcome) => {
      const first = addCreate();
      const group = first.paymentTransaction!.receiver;
      addCreate(b, 30);
      failInvites(outcome === 'failed');
      const result = await service.syncAccount(ring, known);
      expect(result.discoveryFailed).toBe(true);
      if (outcome === 'failed') {
        expect(result.failed).toEqual([group]);
        expect(result.account.groups[group]).toBeUndefined();
        expect(await readGroup(group)).toBeNull();
      } else {
        expect(result.failed).toEqual([]);
        expect((await readGroup(group))?.file.create.txId).toBe(first.id);
        expect(result.account.groups[group].state).toBe('invited');
      }
    }
  );

  it('refuses a create note from another round than the recorded one', async () => {
    const own = addCreate(b, 30);
    const group = own.paymentTransaction!.receiver;
    await recordJoined(group, b.addr);
    const result = await service.syncAccount(ring, known);
    expect(result.failed).toEqual([group]);
    expect(await readGroup(group)).toBeNull();
  });

  it.each([true, false])(
    'uses only the recorded creator for a missing file (invite available: %s)',
    async (available) => {
      const own = addCreate(b, 20);
      const group = own.paymentTransaction!.receiver;
      const first = available && addCreate(a, 20, 2);
      await recordJoined(group, a.addr);
      const result = await service.syncAccount(ring, known);
      expect(result.failed).toEqual(available ? [] : [group]);
      const saved = await readGroup(group);
      if (first) expect(saved?.file.create.txId).toBe(first.id);
      else expect(saved).toBeNull();
    }
  );
});

it('searches one range for 50 invites and takes the oldest matching valid create', async () => {
  const first = addCreate(a, 30);
  const group = first.paymentTransaction!.receiver;
  addCreate(a, 69);
  const invite = encodeNote({ type: 3, group });
  for (let round = 20; round < 69; round++) {
    if (round !== 30) chain.push(payment(invite, b.addr, a.addr, a, round));
  }
  const wrong = creation(list, group, c.addr);
  chain.push(payment(encodeNote(wrong.fields), group, c.addr, c, 21));
  await service.discover(ring, known);
  expect((await readGroup(group))?.file.create.txId).toBe(first.id);
  const queries = search.mock.calls
    .map(([q]) => q)
    .filter((q) => q.address === group && q.prefix.endsWith('AQAA'));
  expect(queries).toMatchObject([{ role: 'receiver', min: 20, max: 69 }]);
});

it('discards a partial range even when it contains a valid create and continues with other groups', async () => {
  const first = addCreate(a, 20);
  const group = first.paymentTransaction!.receiver;
  const later = addCreate(a, 30);
  const other = creation({ ...list, threshold: 1 });
  chain.push(other.invite, other.candidate());
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.address !== group || q.min !== 20 || q.max !== 30) return read(q);
    if (q.next) throw Error('offline');
    return { transactions: [later], nextToken: 'more' };
  });
  const result = await service.discover(ring, known);
  expect(result.failed).toEqual([group]);
  expect(result.known).toEqual([other.group]);
  expect(await readGroup(group)).toBeNull();
  expect(groupSession(ring).get(group)).toBeUndefined();
});

describe('rechecking group cursors', () => {
  const high = { id: 9_000_000_000, round: 40 };

  async function joined() {
    const { group, create } = await history();
    await service.discover(ring, known);
    await saveGroup(create.note, [], [], high);
    newest.mockResolvedValue({ data: [{ id: 50 }] });
    const tx = message(create);
    rows.push(row(tx, 51));
    return { group, tx };
  }

  it('rewinds a joined group on refresh before reading and saving the next note', async () => {
    const { group, tx } = await joined();
    const read = page.getMockImplementation()!;
    let before;
    page.mockImplementation(async (...args) => {
      if (args[0] === group) before = (await readGroup(group))?.file.cursor;
      return read(...args);
    });
    const result = await service.syncAccount(ring, { ...known, refresh: true });
    expect(result.failed).toEqual([]);
    expect(newest.mock.calls).toEqual([[group]]);
    expect(before).toEqual({ id: null, round: 40 });
    expect(page).toHaveBeenCalledWith(group, 0, 100);
    const saved = await readGroup(group);
    expect(saved?.file.cursor).toEqual({ id: 51, round: 40 });
    expect(saved?.notes.map((note) => note.txId)).toContain(tx.id);
    expect(groupSession(ring).get(group)?.messages[0].text).toBe(text);
  });

  it('polls joined groups and invites without rechecking either cursor', async () => {
    const { group } = await joined();
    await updateAccountGroups(b.addr, (data) => {
      data.invites = high;
    });
    await service.syncAccount(ring, { ...known, refresh: false });
    expect(newest).not.toHaveBeenCalled();
    expect(page).toHaveBeenCalledWith(group, high.id, 100);
    expect(page).toHaveBeenCalledWith(b.addr, high.id, 100);
    expect((await readGroup(group))?.file.cursor).toEqual(high);
    expect((await readAccountGroups(b.addr)).invites).toEqual(high);
  });

  it('keeps reading a joined group when the newest id is unavailable', async () => {
    const { group } = await joined();
    newest.mockRejectedValueOnce(Error('offline'));
    await service.syncAccount(ring, { ...known, refresh: true });
    expect(newest).toHaveBeenCalledWith(group);
    expect(page).toHaveBeenCalledWith(group, high.id, 100);
    expect((await readGroup(group))?.file.cursor).toEqual(high);
  });

  it('rewinds invites on refresh and saves the new invite id with the checked round', async () => {
    const item = creation();
    chain.push(item.candidate(), item.invite);
    rows.push(row(item.invite, 51));
    await updateAccountGroups(b.addr, (data) => {
      data.discovered = true;
      data.invites = high;
    });
    newest.mockResolvedValueOnce({ data: [{ id: 50 }] });
    const result = await service.syncAccount(ring, { ...known, refresh: true });
    expect(newest.mock.calls).toEqual([[b.addr]]);
    expect(page).toHaveBeenCalledWith(b.addr, 0, 100);
    expect((await readAccountGroups(b.addr)).invites).toEqual({
      id: 51,
      round: 40,
    });
    expect(result.known).toEqual([item.group]);
  });
});

it('syncs joined groups through a failed invite search and retries discovery', async () => {
  const { group, create } = await history();
  await service.discover(ring, known);
  rows.push(row(message(create), 1));
  search.mockRejectedValueOnce(Error('too many pages'));
  const result = await service.syncAccount(ring, { ...known, refresh: true });
  expect(result).toMatchObject({
    discoveryFailed: true,
    failed: [],
    account: { discovered: false },
  });
  expect(groupSession(ring).get(group)?.messages[0].text).toBe(text);
  search.mockClear();
  expect((await service.syncAccount(ring, known)).account.discovered).toBe(
    true
  );
  expect(search.mock.calls.some(([q]) => q.prefix.endsWith('AwAA'))).toBe(true);
});

it('reports successful discovery and syncs the newly joined group', async () => {
  const { group, create } = await history();
  rows.push(row(message(create), 1));
  expect(await service.syncAccount(ring, known)).toMatchObject({
    discoveryFailed: false,
    failed: [],
    account: { discovered: true },
  });
  expect(groupSession(ring).get(group)?.messages).toHaveLength(1);
});

it('finds the signed update by sender after three full group pages', async () => {
  const { group, change, opened } = await history();
  chain.push(change, payment(noteText(change), c.addr));
  rows.push(row(message(opened), 1));
  const read = search.getMockImplementation()!;
  const junk = payment('voi-grp:v1:AgAA', group, outsider.addr, outsider);
  search.mockImplementation(async (q) =>
    q.address === group && q.prefix.endsWith('AgAA')
      ? { transactions: [junk], nextToken: String(Number(q.next ?? 0) + 1) }
      : read(q)
  );
  await service.syncAccount(ring, known);
  const queries = search.mock.calls
    .map(([q]) => q)
    .filter((q) => q.prefix.endsWith('AgAA'));
  expect(queries.filter((q) => q.address === group)).toHaveLength(3);
  expect(
    queries
      .filter((q) => q.role === 'sender' && q.min === 20)
      .map((q) => q.address)
  ).toEqual(list.members.map((m) => m.account));
  expect(groupSession(ring).get(group)?.messages[0].text).toBe(text);
});

it('keeps a complete third page without searching by member', async () => {
  const { group, change, opened } = await history();
  rows.push(row(message(opened), 1));
  const read = search.getMockImplementation()!;
  const junk = payment('voi-grp:v1:AgAA', group, outsider.addr, outsider);
  search.mockImplementation(async (q) =>
    q.prefix.endsWith('AgAA')
      ? q.next === '2'
        ? { transactions: [change] }
        : { transactions: [junk], nextToken: q.next ? '2' : '1' }
      : read(q)
  );
  await service.syncAccount(ring, known);
  expect(
    search.mock.calls
      .filter(([q]) => q.prefix.endsWith('AgAA'))
      .map(([q]) => q.address)
  ).toEqual([group, group, group]);
  expect(groupSession(ring).get(group)?.messages[0].text).toBe(text);
});

it('retains the newest 50 updates and the older key used by a saved message', async () => {
  const { group, create, change, opened } = await history();
  chain.push(change);
  rows.push(row(message(opened), 1));
  await service.syncAccount(ring, known);
  const changes = Array.from({ length: 51 }, (_, i) =>
    payment(encodeNote(update(create, i + 10).fields), group, a.addr, a, 25 + i)
  );
  chain.push(...changes.slice().reverse());
  rows.push(row(changes[50], 2));
  const live = await service.syncGroup(ring, group);
  const saved = (await readGroup(group))!;
  const ids = [change, ...changes.slice(1)].map((tx) => tx.id);
  expect(saved.file.keyUpdates.map((n) => n.txId)).toEqual(ids);
  expect(live.keys[0]).toBe(live.create);
  expect(
    live.keys
      .slice(1)
      .map((k) => k.note.txId)
      .sort()
  ).toEqual(ids.slice().sort());
  clearGroupSession();
  search.mockClear();
  const again = await service.syncGroup(ring, group);
  expect(again.messages[0].text).toBe(text);
  expect(
    search.mock.calls.find(([q]) => q.prefix.endsWith('AgAA'))?.[0].min
  ).toBe(75);
}, 60_000);

it('keeps one of the older updates that share a commitment in use', async () => {
  const { group, create, change, opened } = await history();
  chain.push(change);
  rows.push(row(message(opened), 1));
  await service.syncAccount(ring, known);
  const copies = [26, 27, 28].map((round) => copyOf(change, round));
  const changes = Array.from({ length: 50 }, (_, i) =>
    payment(encodeNote(update(create, i + 10).fields), group, a.addr, a, 30 + i)
  );
  chain.push(...copies, ...changes);
  rows.push(row(changes[49], 2));
  await service.syncGroup(ring, group);
  expect((await readGroup(group))!.file.keyUpdates.map((n) => n.txId)).toEqual(
    [change, ...changes].map((tx) => tx.id)
  );
  clearGroupSession();
  const again = await service.syncGroup(ring, group);
  expect(again.messages.map((m) => m.text)).toEqual([text]);
}, 60_000);

it('finds the update that opens again after a restart when an earlier copy was saved', async () => {
  const { group, create, change, opened } = await history();
  const copy = copyOf(change, 20, 3);
  chain.push(copy, change);
  rows.push(row(message(opened), 1));
  await service.syncAccount(ring, known);
  const changes = Array.from({ length: 50 }, (_, i) =>
    payment(encodeNote(update(create, i + 10).fields), group, a.addr, a, 30 + i)
  );
  chain.push(...changes);
  rows.push(row(changes[49], 2));
  await service.syncGroup(ring, group);
  for (let restart = 0; restart < 2; restart++) {
    clearGroupSession();
    expect((await readGroup(group))!.file.keyUpdates[0].txId).toBe(copy.id);
    const live = await service.syncGroup(ring, group);
    expect(live.messages.map((m) => m.text)).toEqual([text]);
  }
}, 60_000);

it('reads the signer of a member once for all their updates in a search', async () => {
  const { group, create } = await history();
  await service.syncAccount(ring, known);
  const refused = [21, 22, 23].map((round) =>
    payment(
      encodeNote(update(create, round).fields),
      group,
      a.addr,
      outsider,
      round
    )
  );
  chain.push(...refused);
  rows.push(row(refused[0], 1));
  readSigner.mockClear();
  const live = await service.syncGroup(ring, group);
  expect(live.keys).toHaveLength(1);
  expect(readSigner.mock.calls.filter(([who]) => who === a.addr)).toHaveLength(
    1
  );
  rows.push(row(refused[1], 2));
  await service.syncGroup(ring, group);
  expect(readSigner.mock.calls.filter(([who]) => who === a.addr)).toHaveLength(
    2
  );
});

it('keeps the first copy until the indexer supplies the real position and ID', async () => {
  const { group, create } = await history();
  const tx = message(create);
  rows.push(
    { ...row(tx, 1), txid: 'first', round: 27 },
    { ...row(tx, 2), txid: 'second', round: 26 }
  );
  await service.syncAccount(ring, known);
  expect((await readGroup(group))?.notes.map((n) => n.txId)).toEqual(['first']);
  chain.push(tx);
  client.mockReturnValue(null);
  const live = await service.syncGroup(ring, group);
  expect(live.messages.map((m) => m.note.txId)).toEqual([tx.id]);
  expect(live.messages[0].note.round).toBe(24);
  clearGroupSession();
  expect(
    (await readGroup(group))?.notes
      .filter((n) => n.sender === a.addr)
      .map((n) => n.txId)
  ).toEqual([tx.id]);
});

it('falls back without saving any of a MIMIR answer ahead of the node', async () => {
  const { group, create } = await history();
  const tx = message(create);
  chain.push(tx);
  rows.push(row(message(create, 25), 1), row(message(create, 26), 2));
  lastRound.mockResolvedValue(25n);
  await service.syncAccount(ring, known);
  const saved = (await readGroup(group))!;
  expect(saved.file.cursor).toEqual({ id: null, round: 24 });
  expect(
    groupSession(ring)
      .get(group)
      ?.messages.map((m) => m.note.txId)
  ).toEqual([tx.id]);
});

it('shares one node read across honest groups and skips it on empty polls', async () => {
  const { group, create } = await history();
  const extra = creation({ ...list, threshold: 1 }, undefined, b.addr);
  chain.push(extra.candidate(b));
  await service.syncAccount(ring, known);
  expect(lastRound).toHaveBeenCalledTimes(1);
  rows.push(
    row(message(create), 1),
    row(message(create, 25), 2),
    row(payment('voi-grp:v2:x', extra.group), 3)
  );
  lastRound.mockResolvedValue(25n);
  await service.syncAccount(ring, known);
  expect(lastRound).toHaveBeenCalledTimes(1);
  expect(
    groupSession(ring)
      .get(group)
      ?.messages.map((m) => m.text)
  ).toEqual([text, text]);
  expect((await readGroup(extra.group))?.file.cursor.id).toBe(3);
});

it('retries the older update after a signer read fails before keeping the newer one', async () => {
  const { group, create, opened, change } = await history();
  await service.syncAccount(ring, known);
  const earlier = payment(noteText(change), group, a.addr, outsider, 21);
  const later = payment(
    encodeNote(update(create, 76).fields),
    group,
    a.addr,
    a,
    22
  );
  const next = await acceptKeyUpdate(later, create, ring, auth);
  if (next.kind !== 'opened') throw Error('Expected open update');
  chain.push(later, earlier);
  rows.push(
    row(earlier, 1),
    row(message(opened), 2),
    row(message(next, 25), 3)
  );
  let offline = true;
  readSigner.mockImplementation(async (address) => {
    if (address !== a.addr) return { isRekeyed: false };
    if (offline) {
      offline = false;
      throw Error('offline');
    }
    return { isRekeyed: true, authAddress: outsider.addr };
  });
  await expect(service.syncGroup(ring, group)).rejects.toThrow(
    'signer unavailable'
  );
  const live = await service.syncGroup(ring, group);
  expect(live.messages.map((m) => m.text)).toEqual([text, text]);
  expect(live.keys.slice(1).map((k) => k.note.txId)).toEqual([
    earlier.id,
    later.id,
  ]);
});

it('yields after each refused update and checks for revocation before continuing', async () => {
  const session = groupSession(ring);
  const create = await created();
  const live = session.install(create);
  const txs = Array.from({ length: 12 }, (_, i) =>
    payment('voi-grp:v1:AgAA', create.note.receiver, a.addr, a, 21 + i)
  );
  const turn = jest.fn(async () => {});
  await addKeyUpdates(session, live, txs, auth, turn);
  expect(turn).toHaveBeenCalledTimes(txs.length);
  turn.mockImplementationOnce(async () => clearGroupSession());
  await expect(addKeyUpdates(session, live, txs, auth, turn)).rejects.toThrow(
    'session unavailable'
  );
  expect(turn).toHaveBeenCalledTimes(txs.length + 1);
});

it('rejects a future update without advancing the next search past an honest one', async () => {
  const { group, change, opened, create } = await history();
  await service.syncAccount(ring, known);
  const future = payment(
    encodeNote(update(create).fields),
    group,
    a.addr,
    a,
    1200
  );
  chain.push(future);
  rows.push(row(change, 1), row(message(opened), 2));
  await expect(service.syncGroup(ring, group)).rejects.toThrow('ahead');
  expect((await readGroup(group))?.file.keyUpdates).toEqual([]);
  chain.pop();
  chain.push(change);
  const live = await service.syncGroup(ring, group);
  expect(live.keys.map((k) => k.note.txId)).toEqual([
    create.note.txId,
    change.id,
  ]);
  expect(live.messages[0].text).toBe(text);
});

it('recovers a joined group once the node catches up to the indexer', async () => {
  const { group, change, opened } = await history();
  chain.push(change);
  rows.push(row(message(opened), 1));
  lastRound.mockResolvedValue(19n);
  await expect(service.discover(ring, known)).rejects.toThrow('ahead');
  expect(await readGroup(group)).toBeNull();
  lastRound.mockResolvedValue(24n);
  expect((await service.syncAccount(ring, known)).failed).toEqual([]);
  expect(groupSession(ring).get(group)?.messages[0].text).toBe(text);
});

function partial(tx: ReturnType<typeof payment>, next?: string) {
  return { transactions: [tx], nextToken: String(Number(next ?? 0) + 1) };
}

describe('older key updates', () => {
  async function withNewerUpdate() {
    const data = await history();
    const later = payment(
      encodeNote(update(data.create, 76).fields),
      data.group,
      a.addr,
      a,
      23
    );
    chain.push(later);
    return { ...data, later };
  }

  const searches = () =>
    search.mock.calls
      .filter(
        ([q]) => q.prefix.endsWith('AgAA') && q.role === 'receiver' && !q.next
      )
      .map(([q]) => q.min);

  it('opens a message once the older signature can be checked', async () => {
    const { group, change, opened, later } = await withNewerUpdate();
    const signature = change.signature;
    change.signature = undefined;
    chain.push(change);
    await service.discover(ring, known);
    expect(
      (await readGroup(group))?.file.keyUpdates.map((n) => n.txId)
    ).toEqual([later.id]);
    change.signature = signature;
    search.mockClear();
    rows.push(row(message(opened), 1));
    const live = await service.syncGroup(ring, group);
    expect(live.messages.map((m) => m.text)).toEqual([text]);
    expect(searches()).toEqual([23, 20]);
  });

  it('recovers an omitted key for a signed join during discovery', async () => {
    const { group, change, opened, create, accept } = await withNewerUpdate();
    chain.splice(chain.indexOf(accept), 1);
    await service.discover(ring, known);
    const sealed = seal(
      { type: 4, listHash: create.listHash },
      group,
      b.addr,
      opened.groupKey,
      nonce
    );
    const join = payment(
      encodeNote({ type: 4, keyId: opened.keyId, sealed }),
      group,
      b.addr,
      b,
      24
    );
    chain.push(change, join);
    rows.push(row(join, 1));
    const result = await service.syncAccount(ring, { ...known, refresh: true });
    expect(result.account.groups[group].state).toBe('joined');
    expect(
      groupSession(ring)
        .get(group)
        ?.accepts.map((n) => n.txId)
    ).toEqual([join.id]);
  });

  it.each([
    ['', false],
    [' and a newer one repeats its commitment', true],
  ])(
    'keeps the first of 60 updates when its message arrives after opening the invite%s',
    async (_, copied) => {
      const { group, change, create, opened, accept } = await history();
      chain.splice(chain.indexOf(accept), 1, change);
      if (copied) chain.push(copyOf(change, 81));
      for (let i = 1; i < (copied ? 59 : 60); i++)
        chain.push(
          payment(
            encodeNote(update(create, 75 + i).fields),
            group,
            a.addr,
            a,
            21 + i
          )
        );
      const invited = await service.discover(ring, known);
      expect(invited.account.groups[group].state).toBe('invited');
      expect(groupSession(ring).get(group)?.keys).toHaveLength(51);
      expect((await readGroup(group))?.file.keyUpdates).toHaveLength(50);
      chain.push(accept);
      rows.push(row(message(opened), 1));
      await service.syncAccount(ring, { ...known, refresh: true });
      expect(
        groupSession(ring)
          .get(group)
          ?.messages.map((m) => m.text)
      ).toEqual([text]);
      expect((await readGroup(group))?.file.keyUpdates[0].txId).toBe(change.id);
      clearGroupSession();
      chain.splice(chain.indexOf(change), 1);
      expect(
        (await service.syncGroup(ring, group)).messages.map((m) => m.text)
      ).toEqual([text]);
    },
    60_000
  );

  it.each(['complete', 'failed', 'cut'])(
    'saves both messages and limits retries when the full search is %s',
    async (outcome) => {
      const { group, change, create, opened, later } = await withNewerUpdate();
      await service.discover(ring, known);
      const missing = message(opened);
      const next = message(create, 25);
      rows.push(row(missing, 1), row(next, 2));
      search.mockClear();
      const read = search.getMockImplementation()!;
      search.mockImplementation(async (q) => {
        if (q.prefix.endsWith('AgAA') && q.min === 20) {
          if (outcome === 'failed') throw Error('offline');
          if (outcome === 'cut') return partial(later, q.next);
        }
        return read(q);
      });
      const live = await service.syncGroup(ring, group);
      expect(live.unreadable.map((n) => n.txId)).toEqual([missing.id]);
      expect(live.messages.map((m) => m.text)).toEqual([text]);
      expect((await readGroup(group))?.notes.map((n) => n.txId)).toEqual([
        missing.id,
        next.id,
      ]);
      expect(searches()).toEqual([23, 20]);
      search.mockImplementation(read);
      chain.push(change);
      await service.syncGroup(ring, group);
      if (outcome === 'failed') {
        expect(searches()).toEqual([23, 20, 23, 20]);
        expect(live.messages).toHaveLength(2);
        expect((await readGroup(group))?.file.keyUpdates[0].txId).toBe(
          change.id
        );
      } else {
        expect(searches()).toEqual([23, 20, 23]);
        expect(live.unreadable).toHaveLength(1);
        clearGroupSession();
        expect((await service.syncGroup(ring, group)).messages).toHaveLength(2);
        expect(searches()).toEqual([23, 20, 23, 23, 20]);
      }
    }
  );

  it.each(['lock', 'wipe'])(
    'ends the sync on %s during the full search',
    async (action) => {
      const { group, opened } = await withNewerUpdate();
      await service.discover(ring, known);
      rows.push(row(message(opened), 1));
      const read = search.getMockImplementation()!;
      search.mockImplementation(async (q) => {
        if (q.min === 20 && q.prefix.endsWith('AgAA')) {
          if (action === 'lock') clearGroupSession();
          else runWipeResets();
          throw Error('offline');
        }
        return read(q);
      });
      await expect(service.syncGroup(ring, group)).rejects.toThrow(
        'session unavailable'
      );
      expect((await readGroup(group))?.notes).toEqual([]);
    }
  );
});

it('recovers a joined group hidden beyond the invite limit', async () => {
  const { group } = await history();
  const junk = payment(
    encodeNote({ type: 3, group: a.addr }),
    b.addr,
    outsider.addr,
    outsider
  );
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) =>
    q.prefix.endsWith('AwAA') ? partial(junk, q.next) : read(q)
  );
  expect(await service.discover(ring, known)).toMatchObject({
    account: { discovered: true, groups: { [group]: { state: 'joined' } } },
    failed: [],
  });
});

it('asks nothing more about a joined group when the invite search is cut', async () => {
  const { group, invite } = { ...(await history()), ...creation() };
  await service.syncAccount(ring, known);
  const junk = payment(
    encodeNote({ type: 3, group: a.addr }),
    b.addr,
    outsider.addr,
    outsider
  );
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) =>
    q.prefix.endsWith('AwAA') ? partial(junk, q.next) : read(q)
  );
  search.mockClear();
  const result = await service.discover(ring, known);
  expect(result.account.groups[group].state).toBe('joined');
  expect(result.failed).toEqual([]);
  expect(
    search.mock.calls.filter(([q]) => q.prefix === noteText(invite))
  ).toEqual([]);
});

it('keeps an unopened invite whose exact search finds nothing', async () => {
  const { group } = await history();
  const otherRing = { ...ring, current: chat(90) };
  const first = await service.discover(otherRing, known);
  expect(first.known).toEqual([group]);
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.prefix.endsWith('AwAA')) throw Error('offline');
    return q.prefix.startsWith('voi-grp:v1:Aw')
      ? { transactions: [] }
      : read(q);
  });
  const result = await service.discover(otherRing, known);
  expect(result.known).toEqual([group]);
});

it('opens a later create after one that no chat key here opens', async () => {
  const { group, fields } = creation();
  const closed = { ...fields, wraps: fields.wraps.map(() => bytes(1, 48)) };
  chain.push(
    payment(encodeNote({ type: 3, group }), b.addr, a.addr, a, 18),
    payment(encodeNote(closed), group, a.addr, a, 18, 2)
  );
  const only = await service.discover(ring, known);
  expect(only.account.groups[group]).toMatchObject({
    cannotOpen: true,
    createRound: 18,
  });
  const real = creation();
  chain.push(real.invite, real.candidate());
  const result = await service.discover(ring, known);
  expect(result.account.groups[group].cannotOpen).toBeUndefined();
  expect((await readGroup(group))?.file.create.txId).toBe(real.candidate().id);
});

it('does not list an invite whose create opens but is refused', async () => {
  const refused = addCreate(a, 20, 1, outsider);
  const result = await service.discover(ring, known);
  expect(result.known).toEqual([]);
  expect(
    result.account.groups[refused.paymentTransaction!.receiver]
  ).toBeUndefined();
});

it('searches an inviter over all their invites when the create range is cut', async () => {
  const refused = addCreate(a, 20, 1, outsider);
  const group = refused.paymentTransaction!.receiver;
  const real = addCreate(a, 30);
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) =>
    q.address === group && q.prefix.endsWith('AQAA')
      ? partial(refused, q.next)
      : read(q)
  );
  await service.discover(ring, known);
  expect((await readGroup(group))?.file.create.txId).toBe(real.id);
});

it('finds the first create by searching creator rounds when outsiders copy the exact invite', async () => {
  addCreate(a, 30);
  const first = addCreate();
  const group = first.paymentTransaction!.receiver;
  const prefix = encodeNote({ type: 3, group });
  const copy = payment(prefix, b.addr, outsider.addr, outsider, 40);
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) =>
    q.role === 'receiver' &&
    q.address === b.addr &&
    (q.prefix.endsWith('AwAA') || q.prefix === prefix)
      ? partial(copy, q.next)
      : read(q)
  );
  const result = await service.discover(ring, {
    ...known,
    includeUnknown: true,
  });
  expect(result).toMatchObject({
    failed: [],
    discoveryFailed: false,
    account: { discovered: true },
  });
  expect((await readGroup(group))?.file.create.txId).toBe(first.id);
  const creatorSearches = search.mock.calls.filter(
    ([q]) => q.role === 'sender' && q.address === a.addr && q.prefix === prefix
  );
  expect(creatorSearches).toEqual([
    [expect.objectContaining({ min: 20, max: 30 })],
  ]);
});

it('skips a create sender whose own invite search is cut', async () => {
  const first = addCreate();
  addCreate(outsider, 30);
  const group = first.paymentTransaction!.receiver;
  const prefix = encodeNote({ type: 3, group });
  const copy = payment(prefix, b.addr, outsider.addr, outsider, 40);
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) =>
    (q.role === 'receiver' &&
      q.address === b.addr &&
      (q.prefix.endsWith('AwAA') || q.prefix === prefix)) ||
    (q.role === 'sender' && q.address === outsider.addr && q.prefix === prefix)
      ? partial(copy, q.next)
      : read(q)
  );
  const result = await service.discover(ring, {
    ...known,
    includeUnknown: true,
  });
  expect(result).toMatchObject({
    failed: [],
    discoveryFailed: false,
    account: { discovered: true },
  });
  expect((await readGroup(group))?.file.create.txId).toBe(first.id);
  expect(search).toHaveBeenCalledWith(
    expect.objectContaining({ role: 'sender', address: outsider.addr, prefix })
  );
});

it('fails discovery visibly when too many accounts sent creates to the group', async () => {
  const first = addCreate();
  const invite = chain.at(-1)!;
  const group = first.paymentTransaction!.receiver;
  const junk = Array.from({ length: 64 }, (_, i) =>
    payment(
      noteText(first),
      group,
      algosdk.generateAccount().addr.toString(),
      outsider,
      30 + i
    )
  );
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (
      q.role === 'receiver' &&
      q.address === b.addr &&
      (q.prefix.endsWith('AwAA') || q.prefix === noteText(invite))
    )
      return partial(invite, q.next);
    if (q.address === group && q.prefix.endsWith('AQAA')) {
      const { transactions } = await read(q);
      return { transactions: [...transactions, ...junk] };
    }
    return read(q);
  });
  expect(await service.syncAccount(ring, known)).toMatchObject({
    failed: [group],
    account: { discovered: false },
    discoveryFailed: true,
  });
  expect(
    search.mock.calls.filter(
      ([q]) => q.role === 'sender' && q.prefix === noteText(invite)
    )
  ).toEqual([]);
});

it('retries discovery on the next sync when exact invites and creates are cut', async () => {
  const first = addCreate();
  const invite = chain.at(-1)!;
  const group = first.paymentTransaction!.receiver;
  const junk = payment(noteText(first), group, outsider.addr, outsider);
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (
      q.role === 'receiver' &&
      q.address === b.addr &&
      (q.prefix.endsWith('AwAA') || q.prefix === noteText(invite))
    )
      return partial(invite, q.next);
    if (q.address === group && q.prefix.endsWith('AQAA'))
      return partial(junk, q.next);
    return read(q);
  });
  for (let sync = 0; sync < 2; sync++) {
    expect(await service.syncAccount(ring, known)).toMatchObject({
      failed: [group],
      account: { discovered: false },
      discoveryFailed: true,
    });
    expect(await readGroup(group)).toBeNull();
  }
});

it.each([false, true])(
  'never chooses a later create from partial invites when exact search is cut: %s',
  async (cut) => {
    const first = addCreate();
    const group = first.paymentTransaction!.receiver;
    addCreate(c, 30);
    const laterInvite = chain.at(-1)!;
    // The indexer answers newest first.
    chain.reverse();
    const read = search.getMockImplementation()!;
    search.mockImplementation(async (q) =>
      q.role === 'receiver' &&
      q.address === b.addr &&
      (q.prefix.endsWith('AwAA') || (cut && q.prefix === noteText(laterInvite)))
        ? partial(laterInvite, q.next)
        : read(q)
    );
    const result = await service.discover(ring, { includeUnknown: true });
    expect(result.failed).toEqual([]);
    expect(result.account.discovered).toBe(true);
    expect((await readGroup(group))?.file.create.txId).toBe(first.id);
  }
);

it.each(['complete', 'cut', 'failed'])(
  'searches each inviter when the create range is cut and the first inviter search is %s',
  async (outcome) => {
    const first = addCreate(c, 20);
    const group = first.paymentTransaction!.receiver;
    const later = addCreate(a, 30);
    const other = creation({ ...list, threshold: 1 });
    chain.push(other.invite, other.candidate());
    const read = search.getMockImplementation()!;
    search.mockImplementation(async (q) => {
      if (!q.prefix.endsWith('AQAA')) return read(q);
      if (q.address === group) return partial(later, q.next);
      if (q.address === c.addr && q.role === 'sender') {
        if (outcome === 'cut') return partial(first, q.next);
        if (outcome === 'failed') throw Error('offline');
      }
      return read(q);
    });
    const result = await service.discover(ring, known);
    expect(result.known).toContain(other.group);
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'sender',
        address: c.addr,
        min: 20,
        max: 20,
        prefix: 'voi-grp:v1:AQAA',
      })
    );
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'sender',
        address: a.addr,
        min: 30,
        max: 30,
        prefix: 'voi-grp:v1:AQAA',
      })
    );
    if (outcome === 'failed') {
      expect(result.failed).toEqual([group]);
      expect(await readGroup(group)).toBeNull();
    } else {
      expect(result.failed).toEqual([]);
      expect((await readGroup(group))?.file.create.txId).toBe(
        outcome === 'cut' ? later.id : first.id
      );
    }
  }
);

it('finds our own create when outsiders fill the group search', async () => {
  const own = addCreate(b);
  const group = own.paymentTransaction!.receiver;
  const junk = addCreate(outsider, 30);
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) =>
    q.address === group && q.prefix.endsWith('AQAA')
      ? partial(junk, q.next)
      : read(q)
  );
  const result = await service.discover(ring, known);
  expect(result.failed).toEqual([]);
  expect(result.account.groups[group].state).toBe('joined');
  expect((await readGroup(group))?.file.create.txId).toBe(own.id);
});

it.each(['known', 'unknown'] as const)(
  'lists a matching invite that cannot be opened in the %s section',
  async (section) => {
    const { group, invite, candidate } = creation();
    const missing = creation({ ...list, threshold: 1 });
    chain.push(invite, candidate(), missing.invite);
    const otherRing = { ...ring, current: chat(90) };
    if (section === 'unknown') await service.discover(otherRing);
    const result = await service.discover(
      otherRing,
      section === 'known' ? known : { includeUnknown: true }
    );
    expect(result[section]).toEqual([group]);
    expect((await readAccountGroups(b.addr)).groups[group]).toMatchObject({
      state: 'invited',
      creator: a.addr,
      createRound: 20,
      cannotOpen: true,
    });
    expect(await readGroup(group)).toBeNull();
    const reopened = await service.discover(ring, known);
    expect(reopened.account.groups[group].cannotOpen).toBeUndefined();
    expect((await readGroup(group))?.file.create.txId).toBe(candidate().id);
    const closedAgain = await service.discover(otherRing, known);
    expect(closedAgain.account.groups[group].cannotOpen).toBe(true);
  }
);

describe('pending creation', () => {
  const account = b.addr;
  const group = creation().group;
  beforeEach(async () => {
    await updateAccountGroups(account, (data) => {
      data.discovered = true;
    });
    pendingCreations.set(account, { group, lastValid: 1000n });
  });
  it('searches again until joined, even if discovery previously completed', async () => {
    const result = await service.syncAccount(ring);
    expect(
      search.mock.calls.some(
        ([q]) =>
          q.address === account &&
          q.role === 'sender' &&
          q.prefix.endsWith('AQAA')
      )
    ).toBe(true);
    expect(result.account.discovered).toBe(false);
    expect(result.discoveryFailed).toBe(false);
    expect(pendingCreations.has(account)).toBe(true);
    addCreate(b);
    const found = await service.syncAccount(ring);
    expect(found.account.groups[group]?.state).toBe('joined');
    expect(pendingCreations.has(account)).toBe(false);
  });
  it('leaves a recovery search on disk across session teardown and restart', async () => {
    await service.syncAccount(ring);
    clearGroupSession(account);
    expect(pendingCreations.has(account)).toBe(true);
    expect((await readAccountGroups(account)).discovered).toBe(false);
    runWipeResets();
    expect(pendingCreations.has(account)).toBe(false);
    addCreate(b);
    expect((await service.syncAccount(ring)).account.groups[group]?.state).toBe(
      'joined'
    );
  });
  it('expires only after the indexer passed lastValid before the search', async () => {
    const read = search.getMockImplementation()!;
    search.mockImplementation((q) => {
      health.mockResolvedValue({ round: 1001n });
      return read(q);
    });
    await service.syncAccount(ring);
    expect(pendingCreations.has(account)).toBe(true);
    await service.syncAccount(ring);
    expect(pendingCreations.has(account)).toBe(false);
  });
  it.each(['deferred', 'round', 'search', 'unverified'])(
    'does not release on %s',
    async (kind) => {
      health.mockResolvedValue({ round: 1001n });
      if (kind === 'round') health.mockRejectedValue(Error('offline'));
      if (kind === 'search') search.mockRejectedValue(Error('offline'));
      if (kind === 'unverified') addCreate(b, 20, 1, outsider);
      const result = await service.syncAccount(ring, {
        deferDiscovery: kind === 'deferred',
      });
      if (kind === 'deferred') expect(search).not.toHaveBeenCalled();
      expect(result.account.discovered).toBe(false);
      expect(pendingCreations.has(account)).toBe(true);
    }
  );
});
