import {
  chain,
  client,
  lastRound,
  noteText,
  page,
  row,
  rows,
  search,
} from './reads';
import { a, b, payment } from './fixtures';
import type { GroupNote } from '../types';
import type { ReadCursor } from '../storage';

import { runWipeResets } from '@/services/wipe/gate';
import { lookupPayment } from '../joinReads';
import { checkGroupRound } from '../round';
import * as notes from '../notes';
const initial = { id: null, round: null };
const save = jest.fn<Promise<void>, [GroupNote[], ReadCursor]>(async () => {});
const sample = payment('voi-grp:v2:hello', b.addr);
beforeEach(() => {
  for (let i = 0; i < 250; i++) {
    const tx = Object.assign(Object.create(sample), {
      // A transaction ID has 52 characters of base32.
      id: String(i)
        .replace(/\d/g, (d) => 'ABCDEFGHIJ'[+d])
        .padStart(52, 'A'),
      confirmedRound: BigInt(300 + i),
      roundTime: 123,
    });
    chain.unshift(tx);
    rows.push(row(tx, i + 1));
  }
});
it('drains three MIMIR pages and obtains identical history without MIMIR', async () => {
  await notes.readNewNotes(b.addr, initial, save);
  expect(page.mock.calls).toEqual([0, 100, 200].map((n) => [b.addr, n, 100]));
  expect(search).not.toHaveBeenCalled();
  const [[held, cursor]] = save.mock.calls;
  expect(cursor).toEqual({ id: 250, round: 549 });
  expect(held.map((n) => n.round)).toEqual(rows.map((r) => r.round));
  expect(held[0]).toMatchObject({
    time: 123000,
    sender: a.addr,
    note: noteText(sample),
  });
  client.mockReturnValue(null);
  search
    .mockResolvedValueOnce({
      transactions: chain.slice(0, 200),
      nextToken: 'a',
    })
    .mockResolvedValueOnce({ transactions: chain.slice(200), nextToken: 'b' })
    .mockResolvedValueOnce({ transactions: [] });
  await notes.readNewNotes(b.addr, initial, save);
  expect(search.mock.calls.map(([q]) => q.next)).toEqual([undefined, 'a', 'b']);
  expect(search.mock.calls[0][0]).toMatchObject({
    role: 'receiver',
    address: b.addr,
    min: 0,
    prefix: 'voi-grp:',
    size: 200,
  });
  expect(save).toHaveBeenLastCalledWith(held, { id: null, round: 549 });
});
it('gives a note the ID it has on chain, however MIMIR holds it', async () => {
  const id = '5NKU6RDMVUZNGRMMILGTX47ODXOWJYMQOZU2LM4H2N2I4A25XIHA';
  // What the production table returned for that payment.
  const twice =
    'GVHEWVJWKJCE2VSVLJHEOUSNJVEUYR2ULA2DOT2ELBHVOSSZJVIU6WSVGJGE2NCIGJHDESJUIEZDKWCJJBAQ';
  const other = 'A'.repeat(84);
  const txids = [twice, id, other, '1' + twice.slice(1)];
  page.mockResolvedValueOnce({
    data: txids.map((txid, i) => ({ ...rows[i], txid })),
  });
  await notes.readNewNotes(b.addr, initial, save);
  expect(save.mock.calls[0][0].map((n) => n.txId)).toEqual([
    id,
    other,
    '1' + twice.slice(1),
  ]);
});
it('keeps the ingestion id on fallback and covers a 200 round overlap', async () => {
  page
    .mockResolvedValueOnce({ data: rows.slice(20, 120) })
    .mockRejectedValueOnce(Error('down'));
  await notes.readNewNotes(b.addr, { id: 20, round: 320 }, save);
  expect(search.mock.calls[0][0].min).toBe(120);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1]).toEqual({ id: 20, round: 549 });
});
it('never saves a partial indexer search', async () => {
  page.mockRejectedValueOnce(Error('down'));
  search
    .mockResolvedValueOnce({ transactions: [sample], nextToken: 'next' })
    .mockRejectedValueOnce(Error('down'));
  await expect(notes.readNewNotes(b.addr, initial, save)).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
});
it('does not commit a stalled drain', async () => {
  page.mockResolvedValue({ data: rows.slice(0, 100) });
  await expect(notes.readNewNotes(b.addr, initial, save)).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
});
it('never retries a failed save as a network failure', async () => {
  save.mockRejectedValueOnce(Error('disk'));
  await expect(notes.readNewNotes(b.addr, initial, save)).rejects.toThrow(
    'disk'
  );
  expect(search).not.toHaveBeenCalled();
});
it('fails a runaway search at 50 pages', async () => {
  let i = 0;
  search.mockImplementation(async () => ({
    transactions: [sample],
    nextToken: String(++i),
  }));
  await expect(
    notes.findNotes({ address: b.addr, role: 'sender', type: 4 })
  ).rejects.toThrow();
  expect(search).toHaveBeenCalledTimes(50);
});

it('shares a fresh round read only among callers ahead of a read they joined', async () => {
  runWipeResets();
  lastRound.mockResolvedValueOnce(20n).mockResolvedValueOnce(22n);
  const results = await Promise.allSettled(
    [21, 20, 21, 22, 23].map(checkGroupRound)
  );
  expect(results).toEqual([
    { status: 'rejected', reason: Error('Group note ahead of node') },
    { status: 'fulfilled', value: undefined },
    { status: 'fulfilled', value: undefined },
    { status: 'fulfilled', value: undefined },
    { status: 'rejected', reason: Error('Group note ahead of node') },
  ]);
  await checkGroupRound(22);
  expect(lastRound).toHaveBeenCalledTimes(2);
});

it('checks the indexer fallback and direct join lookup against the node across a wipe', async () => {
  runWipeResets();
  client.mockReturnValue(null);
  lastRound.mockResolvedValue(548n);
  await expect(notes.readNewNotes(b.addr, initial, save)).rejects.toThrow(
    'ahead'
  );
  expect(save).not.toHaveBeenCalled();
  lastRound.mockResolvedValue(549n);
  await notes.readNewNotes(b.addr, initial, save);
  expect(save).toHaveBeenCalledTimes(1);
  const join = payment('voi-grp:v1:BAAA', a.addr, b.addr, b, 549);
  chain.push(join);
  await expect(lookupPayment(join.id!)).resolves.toBe(join);
  expect(lastRound).toHaveBeenCalledTimes(2);
  runWipeResets();
  lastRound.mockResolvedValue(548n);
  await expect(lookupPayment(join.id!)).rejects.toThrow('ahead');
});
