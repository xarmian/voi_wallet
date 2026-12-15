import {
  history,
  chain,
  rows,
  row,
  known,
  search,
  writes,
  disk,
  lookupTransaction,
} from './reads';
import { NetworkService } from '@/services/network';
import { GroupService } from '..';
import { a, b, ring } from './fixtures';
import { bodies, carried, params, group } from './proposalFixtures';
import { clearGroupSession } from '../session';
import { GROUP_PREFIX } from '../groupFile';
import { readGroup } from '../storage';

jest.setTimeout(30_000);

beforeEach(() => {
  const service = NetworkService.getInstance();
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    ...service,
    getSuggestedParams: async () => params,
  } as NetworkService);
});
afterEach(() => {
  clearGroupSession();
  jest.restoreAllMocks();
});
it('rereads a version one group from the chain and keeps the account version', async () => {
  await history();
  await GroupService.syncAccount(ring, known);
  const path = GROUP_PREFIX + group;
  disk.set(path, JSON.stringify({ ...JSON.parse(disk.get(path)!), v: 1 }));
  clearGroupSession();
  search.mockClear();
  await GroupService.syncGroup(ring, group);
  expect(search.mock.calls.some(([q]) => q.prefix === 'voi-grp:v1:AQAA')).toBe(
    true
  );
  expect((await readGroup(group))?.file.v).toBe(2);
  expect(JSON.parse(disk.get('@messages/groups/account/' + b.addr)!).v).toBe(1);
});
it('stores only distinct ciphertext, retries missing proofs and clears proposal text on lock', async () => {
  const { create } = await history();
  const [p, s, r, w] = bodies();
  const txs = [
    carried(create, p),
    carried(create, s, b),
    carried(create, r, b),
    carried(create, w, a),
  ];
  txs.forEach((tx, i) =>
    rows.push(row(tx, i + 1), { ...row(tx, i + 5), txid: 'copy' + i })
  );
  rows.sort((x, y) => x.id - y.id);
  chain.push(txs[3]);
  await GroupService.syncAccount(ring, known);
  const saved = await readGroup(group);
  expect(saved?.notes.map((n) => n.note)).toEqual(
    txs.map((t) => new TextDecoder().decode(t.note))
  );
  expect(lookupTransaction).toHaveBeenCalledTimes(2);
  chain.push(txs[2]);
  lookupTransaction.mockClear();
  const live = await GroupService.syncGroup(ring, group);
  expect(lookupTransaction).toHaveBeenCalledTimes(1);
  expect(lookupTransaction).toHaveBeenCalledWith(txs[2].id);
  const state = live.proposals[0];
  expect(state.status).toBe('withdrawn');
  expect(state.proposal.description).toBe(p.proposal.description);
  expect(state.rejects.get(b.addr)).toBe(r.reason);
  expect(JSON.stringify(writes.mock.calls)).not.toMatch(
    /Private trip amount|Private refusal|123456789/
  );
  clearGroupSession();
  expect(live.proposals).toHaveLength(0);
  expect(state.proposal.description).toBe('');
  expect(state.rejects.size).toBe(0);
});
