import {
  chain,
  client,
  history,
  known,
  lastRound,
  message,
  noteText,
  row,
  rows,
  search,
  text,
} from './reads';
import {
  a,
  b,
  c,
  creation,
  list,
  outsider,
  payment,
  ring,
  update,
} from './fixtures';
import { GroupService as service } from '..';
import { encodeNote } from '../codec';
import { clearGroupSession, groupSession } from '../session';
import { readGroup } from '../storage';

// Real signatures in JavaScript: over 5 s on a busy machine.
jest.setTimeout(30_000);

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
  chain.push(real.candidate(), old.candidate());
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
}, 30000);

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
  expect(lastRound).not.toHaveBeenCalled();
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
