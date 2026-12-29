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
  lastRound,
  readSigner,
  health,
  idReply,
  searchById,
  message,
  text,
} from './reads';
import algosdk from 'algosdk';
import { TransactionMaybeSubmittedError } from '@/types/network';
import { NetworkService } from '@/services/network';
import { GroupService } from '..';
import {
  a,
  b,
  c,
  outsider,
  ring,
  list,
  creation,
  key,
  nonce,
  payment,
  created,
} from './fixtures';
import { bodies, carried, params, group, pay } from './proposalFixtures';
import { clearGroupSession } from '../session';
import { GROUP_PREFIX } from '../groupFile';
import { readGroup } from '../storage';
import { runWipeResets } from '@/services/wipe/gate';
import { encodeNote } from '../codec';
import { seal } from '../groupKeys';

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
  expect((await readGroup(group))?.file.v).toBe(3);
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

async function setup(count = 1, approved = true) {
  runWipeResets();
  const { create } = await history();
  await GroupService.discover(ring, known);
  for (let i = 0; i < count; i++) {
    const [p, s] = bodies([pay({ amount: i + 1 })]);
    rows.push(row(carried(create, p), rows.length + 1));
    if (approved) rows.push(row(carried(create, s, b), rows.length + 1));
  }
  const submitTransaction = jest.fn().mockRejectedValue(Error('offline'));
  const pending = jest.fn();
  const getSuggestedParams = jest.fn().mockResolvedValue(params);
  jest.mocked(NetworkService.getInstance).mockReturnValue({
    ...NetworkService.getInstance(),
    getAlgodClient: () => ({
      pendingTransactionInformation: (id: string) => ({
        do: () => pending(id),
      }),
    }),
    submitTransaction,
    getSuggestedParams,
  } as unknown as NetworkService);
  return {
    create,
    submitTransaction,
    getSuggestedParams,
    pending,
    sync: () => GroupService.syncGroup(ring, group),
  };
}
it('keeps a transport failure pending until a missing transaction is checked past the last round and caches expiration', async () => {
  const { sync } = await setup();
  await sync();
  lastRound.mockResolvedValue(1021n);
  searchById.mockResolvedValue(idReply(1000));
  let time = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => time);
  expect((await sync()).proposals[0].status).toBe('sending');
  searchById.mockResolvedValue(idReply(1021));
  time += 29999;
  expect((await sync()).proposals[0].status).toBe('sending');
  expect(searchById).toHaveBeenCalledTimes(1);
  time++;
  expect((await sync()).proposals[0].status).toBe('expired');
  time += 31000;
  await sync();
  expect(searchById).toHaveBeenCalledTimes(2);
});
it('skips lookups for a stored expiration even after the lookup cooldown', async () => {
  const { sync } = await setup();
  lastRound.mockResolvedValue(1021n);
  searchById.mockResolvedValue(idReply(1022));
  expect((await sync()).proposals[0].status).toBe('expired');
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000);
  await sync();
  expect(searchById).toHaveBeenCalledTimes(1);
});
it('expires fifty proposals below the threshold without transaction lookups', async () => {
  const { sync } = await setup(50, false);
  lastRound.mockResolvedValue(1021n);
  const { proposals } = await sync();
  expect(proposals.map((p) => p.status)).toEqual(Array(50).fill('expired'));
  expect(searchById).not.toHaveBeenCalled();
});
it('waits for a payment confirmed in its last round while the indexer is behind', async () => {
  const { sync } = await setup();
  lastRound.mockResolvedValue(1021n);
  health.mockResolvedValue({ round: 1021n });
  lookupTransaction.mockRejectedValue({ response: { status: 404 } });
  searchById.mockResolvedValue(idReply(1019));
  expect((await sync()).proposals[0].status).toBe('sending');
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 30000);
  searchById.mockImplementation(async (id) =>
    idReply(1021, [{ id, round: 1020 }])
  );
  expect((await sync()).proposals[0].status).toBe('sent');
});
it('keeps a payment pending when its first lookup after the last round fails', async () => {
  const { sync } = await setup();
  lastRound.mockResolvedValue(1021n);
  lookupTransaction.mockRejectedValue(Error('offline'));
  searchById.mockRejectedValue(Error('offline'));
  expect((await sync()).proposals[0].status).toBe('sending');
});
it('limits simultaneous lookups and keeps remote payments pending until the indexer confirms them', async () => {
  const { sync } = await setup(9);
  lastRound.mockResolvedValue(1021n);
  let active = 0,
    peak = 0;
  searchById.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active--;
    return idReply(1000);
  });
  const first = await sync();
  expect(peak).toBeLessThanOrEqual(4);
  expect(first.proposals.map((p) => p.status)).toEqual(
    Array(9).fill('sending')
  );
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000);
  searchById.mockImplementation(async (id) =>
    idReply(1021, [{ id, round: 1020 }])
  );
  expect((await sync()).proposals.map((p) => p.status)).toEqual(
    Array(9).fill('sent')
  );
});
it.each(['params', 'round'])(
  'keeps new messages and earlier proposals after a failed %s read',
  async (field) => {
    const { create, sync, getSuggestedParams } = await setup(1, false);
    const previous = (await sync()).proposals;
    rows.push(row(message(create, 32), 3));
    (field === 'params' ? getSuggestedParams : lastRound).mockRejectedValue(
      Error('offline')
    );
    const live = await sync();
    expect(live.messages[0].text).toBe(text);
    expect(live.proposals).toBe(previous);
    expect((await GroupService.syncAccount(ring, known)).failed).toContain(
      group
    );
  }
);
it('reads the signers of credited members only', async () => {
  const { sync } = await setup(1, false);
  await sync();
  readSigner.mockClear();
  readSigner.mockImplementation(async (address) =>
    address === a.addr
      ? { isRekeyed: true, authAddress: outsider.addr }
      : { isRekeyed: false }
  );
  const [state] = (await sync()).proposals;
  const read = readSigner.mock.calls.map(([address]) => address);
  expect(read).toContain(a.addr);
  expect(read).not.toContain(b.addr);
  expect(read).not.toContain(c.addr);
  expect([...state.approvals.keys()]).toEqual([a.addr]);
  expect(state.approvals.get(a.addr)?.oldKey).toBe(true);
});
it('finishes the thread and another group while a payment submit never resolves', async () => {
  const { sync, submitTransaction } = await setup();
  const other = creation({ ...list, threshold: 3 });
  const opened = await created({ ...list, threshold: 3 });
  chain.push(other.invite, other.candidate());
  chain.push(
    payment(
      encodeNote({
        type: 4,
        keyId: opened.keyId,
        sealed: seal(
          { type: 4, listHash: opened.listHash },
          other.group,
          b.addr,
          key,
          nonce
        ),
      }),
      other.group,
      b.addr,
      b,
      22
    )
  );
  await GroupService.discover(ring, known);
  submitTransaction.mockReturnValue(new Promise(() => {}));
  await sync();
  expect(submitTransaction).toHaveBeenCalledTimes(1);
  await expect(
    GroupService.syncGroup(ring, other.group)
  ).resolves.toBeDefined();
});
it('shows an opened proposal with an unsupported transaction as unknown', async () => {
  const { create, sync } = await setup(0);
  rows.push(row(carried(create, bodies([pay({ amount: 0 })])[0]), 1));
  expect((await sync()).unknown).toBe(true);
});

it.each(['transport', 'uncertain'])(
  'retries a missing %s submission on the next sync and at most once every 30 seconds',
  async (failure) => {
    const { sync, submitTransaction, pending } = await setup();
    if (failure === 'uncertain')
      submitTransaction.mockRejectedValue(new TransactionMaybeSubmittedError());
    let time = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => time);
    pending.mockRejectedValue({ response: { status: 404 } });
    await sync();
    expect(submitTransaction).toHaveBeenCalledTimes(1);
    await sync();
    expect(submitTransaction).toHaveBeenCalledTimes(2);
    expect(submitTransaction.mock.calls[1]).toEqual(
      submitTransaction.mock.calls[0]
    );
    time += 29999;
    await sync();
    expect(submitTransaction).toHaveBeenCalledTimes(2);
    time++;
    pending.mockRejectedValueOnce(Error('timeout'));
    const live = await sync();
    expect(live.proposalReadFailed).toBe(false);
    expect(live.proposals[0].status).toBe(
      failure === 'uncertain' ? 'sent' : 'sending'
    );
    expect(submitTransaction).toHaveBeenCalledTimes(2);
    await sync();
    expect(submitTransaction).toHaveBeenCalledTimes(3);
  }
);

it('pauses only the named payment until a timed out withdrawal is verified', async () => {
  const { sync, create, submitTransaction } = await setup(2);
  const tx = carried(create, bodies([pay({ amount: 1 })])[3]);
  rows.push(row(tx, 5));
  chain.push(tx);
  lookupTransaction.mockRejectedValueOnce(Error('timeout'));
  const live = await sync();
  expect(submitTransaction).toHaveBeenCalledTimes(1);
  const sent = algosdk.decodeSignedTransaction(
    submitTransaction.mock.calls[0][0][0]
  );
  expect(sent.txn.txID()).toBe(pay({ amount: 2 }).txID());
  expect(live.proposalReadFailed).toBe(false);
  expect(live.proposals[0]).toMatchObject({
    status: 'checking',
    unconfirmedWithdraw: true,
  });
  expect((await sync()).proposals[0].status).toBe('withdrawn');
  expect(submitTransaction).toHaveBeenCalledTimes(1);
  expect(lookupTransaction).toHaveBeenCalledTimes(2);
});

it('shows a scheduled payment as checking until the withdrawal is verified', async () => {
  const { sync, create, submitTransaction } = await setup(0);
  const [proposal, approval, , withdraw] = bodies([
    pay({ suggestedParams: { ...params, firstValid: 1010n } }),
  ]);
  proposal.proposal.window = 2;
  const tx = carried(create, withdraw);
  rows.push(
    row(carried(create, proposal), 1),
    row(carried(create, approval, b), 2),
    row(tx, 3)
  );
  chain.push(tx);
  lookupTransaction.mockRejectedValueOnce(Error('timeout'));
  expect((await sync()).proposals[0].status).toBe('checking');
  expect((await sync()).proposals[0].status).toBe('withdrawn');
  expect(submitTransaction).not.toHaveBeenCalled();
});

it('ignores an unverified withdrawal from a different member', async () => {
  const { sync, create, submitTransaction } = await setup();
  rows.push(row(carried(create, bodies([pay({ amount: 1 })])[3], b), 3));
  lookupTransaction.mockRejectedValue(Error('timeout'));
  await sync();
  expect(submitTransaction).toHaveBeenCalledTimes(1);
});
