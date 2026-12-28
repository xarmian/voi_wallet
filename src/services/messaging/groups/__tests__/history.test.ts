import {
  chain,
  history,
  lastRound,
  lookupTransaction,
  known,
  rows,
  row,
  readSigner,
  search,
  disk,
} from './reads';
import { NetworkService } from '@/services/network';
import { details } from '@/store/groupsDisplay';
import {
  a,
  b,
  c,
  auth,
  bytes,
  chat,
  creation,
  key,
  list,
  member,
  outsider,
  payment,
  ring,
  update,
} from './fixtures';
import { bodies, carried, group, params, pay } from './proposalFixtures';
import {
  addressOf,
  bigger,
  changeTx,
  firstKey,
  hash,
  proposal,
  rawList,
  rekey,
  sealedNote,
  smaller,
  threshold,
} from './changeFixtures';
import { GroupService } from '..';
import { refreshHistory } from '../history';
import { clearGroupSession, groupSession } from '../session';
import {
  readAccountGroups,
  readGroup,
  saveGroup,
  readJoinedGroups,
  onJoinedGroupsChanged,
  updateAccountGroups,
} from '../storage';
import * as submissions from '../submit';
import { GROUP_PREFIX } from '../groupFile';
import { encodeNote } from '../codec';
import { exportRecord } from '../exportRecord';
import { addKeyUpdates } from '../updates';
import * as proofs from '../../txnProof';
import { keyToSendUnder } from '../sendKey';
import { newestKey } from '../trust';
import algosdk from 'algosdk';
import type { GroupList } from '../types';
import { memberAlerts } from '../members';

jest.setTimeout(30000);
const submit = jest.fn();
function signer(next: GroupList, address = group) {
  readSigner.mockImplementation(async (account) =>
    account === address
      ? { isRekeyed: true, authAddress: addressOf(next) }
      : { isRekeyed: false }
  );
}
beforeEach(async () => {
  const service = NetworkService.getInstance();
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    ...service,
    getSuggestedParams: async () => params,
    submitTransaction: submit,
  } as unknown as NetworkService);
});
afterEach(() => {
  clearGroupSession();
  jest.restoreAllMocks();
});
async function setup() {
  const fixture = await history();
  await GroupService.discover(ring, known);
  return fixture;
}
const sync = () => GroupService.syncGroup(ring, group);
function install(next = smaller) {
  chain.push(proposal(next), rekey(list, next), firstKey(next));
  signer(next);
}
async function refresh() {
  const session = groupSession(ring);
  return refreshHistory(
    session,
    session.get(group)!,
    undefined,
    async (address) => (await readSigner(address)).authAddress ?? address
  );
}
it('leaves a new signer unchecked until the indexer catches up', async () => {
  await setup();
  lastRound.mockResolvedValue(30n);
  signer(smaller);
  const indexed = search.getMockImplementation()!;
  search.mockResolvedValue({ currentRound: 29n, transactions: [] });
  expect((await refresh()).historyStatus).toBe('unchecked');
  chain.push(proposal(), rekey());
  search.mockImplementation(async (q) => ({
    ...(await indexed(q)),
    currentRound: 30n,
  }));
  expect((await refresh()).historyStatus).toBe('ok');
});
it('requires a complete second rekey read before reporting a signer mismatch', async () => {
  await setup();
  chain.push(proposal(), rekey());
  search.mockClear();
  expect((await refresh()).historyStatus).toBe('readOnly');
  expect(search.mock.calls.filter(([q]) => q.rekey)).toHaveLength(2);
});
it('keeps an invite while membership is unknown and drops it after removal is confirmed', async () => {
  const { invite, candidate } = creation();
  chain.push(invite, candidate());
  const discover = async () =>
    (await GroupService.discover(ring, known)).account.groups[group];
  expect((await discover())?.state).toBe('invited');
  const next = { ...list, members: [list.members[0], list.members[2]] };
  chain.push(rekey(list, next));
  signer(next);
  const pending = await discover();
  const live = groupSession(ring).get(group)!;
  expect(live.historyStatus).toBe('readOnly');
  expect(pending?.state).toBe('invited');
  chain.push(proposal(next));
  expect(await discover()).toBeUndefined();
  expect(groupSession(ring).get(group)?.membership).toBe('removed');
});
it.each([
  ['outsider', outsider, 5, 0],
  ['member', a, 2, 1],
] as const)(
  'bounds key update searches for %s proposals with unknown keys',
  async (_, sender, count, searches) => {
    await setup();
    for (let i = 0; i < count; i++)
      chain.push(proposal(smaller, list, 24, bytes(40 + i), group, sender));
    chain.push(proposal(), rekey());
    signer(smaller);
    search.mockClear();
    const live = await refresh();
    expect(live.historyStatus).toBe('ok');
    expect(live.lists.current?.list).toEqual(smaller);
    expect(
      search.mock.calls.filter(([q]) => q.prefix === 'voi-grp:v1:AgAA')
    ).toHaveLength(searches);
  }
);
it.each([10, 11])(
  'cleans the type %i list name and preserves the exact bytes',
  async (type) => {
    const original = { ...list, name: ' \u200b\u202e ' };
    const next = { ...smaller, name: original.name };
    await history(b, original);
    await GroupService.discover(ring, known);
    chain.push(
      rekey(original, next),
      type === 10 ? proposal(next, original) : firstKey(next)
    );
    signer(next);
    const live = await refresh();
    expect(live.historyStatus).toBe('ok');
    expect(live.lists.current?.list.name).toBe('Unnamed group');
    expect(live.lists.current?.raw).toEqual(rawList(next));
  }
);
it('checks both changes even when the signer returns to its original address', async () => {
  await setup();
  install();
  chain.push(rekey(smaller, list, 40), firstKey(list, 41, bytes(18)));
  signer(list);
  const live = await sync();
  expect(live.historyStatus).toBe('ok');
  expect(live.lists.listAt(30, 2)?.list).toEqual(list);
  expect(live.lists.listAt(30, 3)?.list).toEqual(smaller);
  expect(live.lists.listAt(40, 3)?.list).toEqual(list);
  search.mockClear();
  await sync();
  expect(search).toHaveBeenCalledWith(
    expect.objectContaining({ address: group, rekey: true, min: 40 })
  );
  clearGroupSession();
  expect(live.lists.changes).toHaveLength(0);
});
it.each([
  'wrong preimage',
  'forged row',
  'wrong lease',
  'closed list',
  'different node signer',
  'failed read',
])('blocks writes after a %s', async (reason) => {
  await setup();
  const tx =
    reason === 'wrong preimage'
      ? rekey(threshold)
      : rekey(
          list,
          smaller,
          30,
          group,
          reason === 'wrong lease'
            ? changeTx(smaller, { lease: bytes(2) })
            : undefined
        );
  if (reason === 'forged row')
    tx.signature!.multisig!.subsignature![0].signature![1] ^= 1;
  chain.push(tx);
  if (reason !== 'closed list') chain.push(firstKey());
  if (reason !== 'different node signer') signer(smaller);
  if (reason === 'failed read') readSigner.mockRejectedValue(Error('offline'));
  const live = await sync();
  expect(live.historyStatus).toBe(
    reason === 'failed read' ? 'unchecked' : 'readOnly'
  );
  if (reason === 'forged row' || reason === 'wrong preimage')
    expect(live.lists.changes).toHaveLength(0);
});
it('keeps only earlier messages from removed senders and rejects old keys and old contexts', async () => {
  await setup();
  install();
  const text = (n: number) => Uint8Array.of(0, n);
  const notes = [
    sealedNote(5, text(65), 27, list, key, c),
    sealedNote(5, text(66), 32, smaller, bytes(17), c),
    sealedNote(5, text(67), 33, smaller, key),
    sealedNote(5, text(68), 34, smaller, bytes(17), a, group, a, list),
    sealedNote(5, text(69), 35, smaller, bytes(17)),
  ];
  rows.push(...notes.map((tx, i) => row(tx, i + 1)));
  const live = await sync();
  expect(live.messages.map((m) => m.text)).toEqual(['A', 'E']);
  expect(live.unreadable.map((m) => m.txId)).toEqual([
    notes[2].id,
    notes[3].id,
  ]);
});

async function setupRemoval() {
  await setup();
  const local = (await readAccountGroups(b.addr)).groups[group];
  await updateAccountGroups(c.addr, (data) => {
    data.groups[group] = { ...local };
  });
  install();
  const removed = { ...ring, accountAddress: c.addr, current: chat(9) };
  return () => GroupService.syncGroup(removed, group);
}

it('keeps a later message for a current member when a removed account syncs first', async () => {
  const syncRemoved = await setupRemoval();
  const message = sealedNote(5, Uint8Array.of(0, 65), 32, smaller, bytes(17));
  rows.push(row(message, 1));

  const removed = await syncRemoved();
  expect(removed.membership).toBe('removed');
  expect(removed.messages).toEqual([]);
  expect((await sync()).messages.map((m) => m.text)).toEqual(['A']);
});

it('keeps messages and proposals when a removed account cannot open the next list', async () => {
  const syncRemoved = await setupRemoval();
  const next = {
    ...smaller,
    members: [...smaller.members, member(outsider, 13)],
  };
  const secret = bytes(18);
  chain.push(rekey(smaller, next, 40), firstKey(next, 41, secret));
  signer(next);
  const message = sealedNote(5, Uint8Array.of(0, 65), 42, next, secret);
  const change = proposal({ ...next, threshold: 1 }, next, 43, secret);
  rows.push(row(message, 1), row(change, 2));

  const removed = await syncRemoved();
  expect(removed.lists.changes).toHaveLength(2);
  expect(removed.lists.current).toBeUndefined();
  expect(removed.membership).toBe('removed');
  expect(removed.historyStatus).toBe('ok');
  expect(removed.messages).toEqual([]);
  expect(removed.changeProposals).toEqual([]);
  expect((await readGroup(group))?.file.cursor.id).toBe(2);

  const current = await sync();
  expect(current.messages.map((m) => m.text)).toEqual(['A']);
  expect(current.changeProposals.map((p) => p.note.txId)).toEqual([change.id]);
});

it('stores ciphertext when the list read fails and shows it after recovery', async () => {
  await setup();
  install();
  const message = sealedNote(5, Uint8Array.of(0, 65), 32, smaller, bytes(17));
  rows.push(row(message, 1));
  const indexed = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.prefix === 'voi-grp:v1:CwAA') throw Error('offline');
    return indexed(q);
  });

  const unchecked = await sync();
  expect(unchecked.historyStatus).toBe('unchecked');
  expect(unchecked.lists.current).toBeUndefined();
  expect(unchecked.messages).toEqual([]);
  expect((await readAccountGroups(b.addr)).groups[group].member).toBe(true);
  const saved = await readGroup(group);
  expect(saved?.file.cursor.id).toBe(1);
  expect(saved?.notes.map((n) => n.txId)).toEqual([message.id]);

  search.mockImplementation(indexed);
  expect((await sync()).messages.map((m) => m.text)).toEqual(['A']);
});

it('searches for change proposals only while a list is missing', async () => {
  await setup();
  install();
  expect((await sync()).lists.current?.list).toEqual(smaller);
  const indexed = search.getMockImplementation()!;
  search.mockClear();
  search.mockImplementation(async (q) => {
    if (q.prefix === 'voi-grp:v1:CgAA') throw Error('offline');
    return indexed(q);
  });

  for (const searches of [1, 2]) {
    expect((await sync()).historyStatus).toBe('ok');
    const prefixes = search.mock.calls.map(([q]) => q.prefix);
    expect(prefixes.filter((p) => p === 'voi-grp:v1:CwAA')).toHaveLength(
      searches
    );
    expect(prefixes).not.toContain('voi-grp:v1:CgAA');
  }
});

it('keeps a waiting threshold proposal for a current member when a removed account syncs first', async () => {
  const syncRemoved = await setupRemoval();
  const change = proposal({ ...smaller, threshold: 1 }, smaller, 32, bytes(17));
  rows.push(row(change, 1));

  expect((await syncRemoved()).changeProposals).toEqual([]);
  const current = await sync();
  expect(current.changeProposals.map((p) => p.status)).toEqual(['waiting']);
  expect(current.changeProposals[0].note.txId).toBe(change.id);
});

it('stores only member notes when removed and current accounts sync the same group', async () => {
  const syncRemoved = await setupRemoval();
  const body = Uint8Array.of(0, 65);
  const message = sealedNote(5, body, 32, smaller, bytes(17));
  rows.push(
    row(message, 1),
    row(sealedNote(5, body, 33, smaller, bytes(17), outsider), 2)
  );
  await syncRemoved();
  const stored = async () => (await readGroup(group))?.notes.map((n) => n.txId);
  expect(await stored()).toEqual([message.id]);

  rows.push(row(sealedNote(5, body, 34, smaller, bytes(17), outsider), 3));
  await sync();
  expect(await stored()).toEqual([message.id]);
});

async function syncBeforeJoinIsIndexed() {
  const { accept } = await setup();
  chain.splice(chain.indexOf(accept), 1);
  rows.push(row(accept, 1));
  expect((await sync()).accepts).toEqual([]);
  return accept;
}

it('stores its own join and shows it once the indexer catches up', async () => {
  const accept = await syncBeforeJoinIsIndexed();
  const stored = await readGroup(group);
  expect(stored?.notes.map((n) => n.txId)).toContain(accept.id);

  chain.push(accept);
  expect((await sync()).accepts.map((n) => n.txId)).toContain(accept.id);
});

it('shows another account the stored join after the indexer catches up', async () => {
  const accept = await syncBeforeJoinIsIndexed();
  const local = (await readAccountGroups(b.addr)).groups[group];
  await updateAccountGroups(c.addr, (data) => {
    data.groups[group] = { ...local };
  });
  chain.push(accept);
  const other = { ...ring, accountAddress: c.addr, current: chat(9) };
  const live = await GroupService.syncGroup(other, group);
  expect(live.accepts.map((n) => n.txId)).toContain(accept.id);
});

it('accepts only signed members notes in force from the indexer and sends under the newest', async () => {
  await setup();
  install();
  const latest = firstKey(smaller, 37, bytes(21));
  chain.push(
    firstKey(smaller, 29),
    firstKey(threshold, 35),
    firstKey(smaller, 36, bytes(20), group, b),
    latest
  );
  rows.push(row(firstKey(smaller, 38, bytes(22)), 1));
  const live = await sync();
  expect(live.keys.map((k) => k.note.txId)).toEqual([
    live.create.note.txId,
    firstKey().id,
    latest.id,
  ]);
  const newest = newestKey(live.keys);
  expect(
    newest.kind === 'opened' &&
      keyToSendUnder(newest, new Map([[a.addr, a.addr]]))
  ).toBeTruthy();
});
it('stops a waiting payment when the list changes', async () => {
  const { create } = await setup();
  rows.push(row(carried(create, bodies()[0]), 1));
  install();
  expect((await sync()).allProposals[0].status).toBe('membersChanged');
  expect(submit).not.toHaveBeenCalled();
});
it.each([1000, 1021])(
  'shows a payment confirmed before a member change as sent at round %i',
  async (round) => {
    const { create } = await setup();
    const tx = pay({ amount: round });
    const [p, approval] = bodies([tx]);
    rows.push(row(carried(create, p), 1), row(carried(create, approval, b), 2));
    install();
    lastRound.mockResolvedValue(BigInt(round));
    lookupTransaction.mockImplementation(async (id) => ({
      transaction:
        id === tx.txID()
          ? { id, confirmedRound: 28n }
          : chain.find((t) => t.id === id),
    }));
    const start = jest.spyOn(submissions, 'startSubmission');
    const live = await sync();
    expect(live.allProposals[0]).toMatchObject({
      status: 'sent',
      submittedId: tx.txID(),
    });
    expect(lookupTransaction).toHaveBeenCalledWith(tx.txID());
    expect(start).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  }
);
it.each([1000, 1021])(
  'shows a payment confirmed elsewhere as sent with fewer local approvals at round %i',
  async (round) => {
    const { create } = await setup();
    const tx = pay({ amount: round + 1 });
    const [p] = bodies([tx]);
    rows.push(row(carried(create, p), 1));
    install();
    lastRound.mockResolvedValue(BigInt(round));
    lookupTransaction.mockImplementation(async (id) => ({
      transaction:
        id === tx.txID()
          ? { id, confirmedRound: 28n }
          : chain.find((t) => t.id === id),
    }));
    const start = jest.spyOn(submissions, 'startSubmission');
    const live = await sync();
    expect(live.allProposals[0].approvals.size).toBeLessThan(2);
    expect(live.allProposals[0].status).toBe('sent');
    expect(start).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  }
);
it.each(['withdrawn', 'declined', 'expired'])(
  'keeps the %s status of a payment after a member change',
  async (status) => {
    const { create } = await setup();
    const [p, , reject, withdraw] = bodies();
    const notes = [carried(create, p)];
    if (status === 'withdrawn') notes.push(carried(create, withdraw));
    if (status === 'declined')
      notes.push(carried(create, reject, b), carried(create, reject, c));
    if (status === 'expired') lastRound.mockResolvedValue(1021n);
    chain.push(...notes);
    rows.push(...notes.map((tx, i) => row(tx, i + 1)));
    install(threshold);
    const start = jest.spyOn(submissions, 'startSubmission');
    expect((await sync()).allProposals[0].status).toBe(status);
    expect(start).not.toHaveBeenCalled();
  }
);
it('checks a ready payment without submitting it when the original signer returns', async () => {
  const { create } = await setup();
  const tx = pay({ amount: 42 });
  const [p, approval] = bodies([tx]);
  rows.push(row(carried(create, p), 1), row(carried(create, approval, b), 2));
  install();
  chain.push(rekey(smaller, list, 40), firstKey(list, 41, bytes(18)));
  signer(list);
  const start = jest.spyOn(submissions, 'startSubmission');
  lookupTransaction.mockRejectedValue({ response: { status: 404 } });
  expect((await sync()).allProposals[0].status).toBe('membersChanged');
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000);
  expect((await sync()).allProposals[0].status).toBe('membersChanged');
  expect(lookupTransaction).toHaveBeenCalledWith(tx.txID());
  expect(start).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});
it('submits a change once with the current multisig after the second approval', async () => {
  // A prior rekey makes the 2-of-3 signer distinct from the group address.
  const { group: address } = await history(b, threshold);
  await GroupService.discover(ring, known);
  const currentKey = bytes(17);
  chain.push(
    rekey(threshold, list, 23, address),
    firstKey(list, 24, currentKey, address)
  );
  signer(list, address);
  const syncChange = () => GroupService.syncGroup(ring, address);
  const tx = changeTx(bigger, {}, address);
  rows.push(row(proposal(bigger, list, 26, currentKey, address), 1));
  const [pending] = (await syncChange()).changeProposals;
  expect(pending.approvals.size).toBe(1);
  expect(submit).not.toHaveBeenCalled();

  const approval = bodies([tx])[1];
  rows.push(
    row(
      sealedNote(
        7,
        Uint8Array.of(...approval.proposalId, ...approval.signatures[0]),
        27,
        list,
        currentKey,
        b,
        address
      ),
      2
    )
  );
  submit.mockResolvedValueOnce({ confirmed: true, txId: tx.txID() });
  await syncChange();
  expect(submit).toHaveBeenCalledTimes(1);
  const [blobs] = submit.mock.calls[0];
  expect(blobs).toHaveLength(1);
  const { txn, sgnr, msig } = algosdk.decodeSignedTransaction(blobs[0]);
  expect(txn.sender.toString()).toBe(address);
  expect(txn.payment?.receiver.toString()).toBe(address);
  expect(txn.payment?.amount).toBe(0n);
  expect(txn.rekeyTo?.toString()).toBe(addressOf(bigger));
  expect(txn.lease).toEqual(hash(bigger, address));
  expect(txn.toByte()).toEqual(pending.proposal.txns[0]);
  expect(sgnr?.toString()).toBe(addressOf(list));
  expect(msig!.subsig.map((s) => s.s && algosdk.encodeAddress(s.pk))).toEqual([
    a.addr,
    b.addr,
    undefined,
  ]);
  expect(
    algosdk.verifyMultisig(txn.bytesToSign(), msig!, sgnr!.publicKey)
  ).toBe(true);
  await syncChange();
  expect(submit).toHaveBeenCalledTimes(1);
});
it('credits competing changes to their original list and marks only the confirmed one changed', async () => {
  await setup();
  install();
  for (const next of [smaller, threshold]) {
    const tx = changeTx(next);
    const sig = bodies([tx])[1];
    rows.push(
      row(proposal(next), rows.length + 1),
      row(
        sealedNote(
          7,
          Uint8Array.of(...sig.proposalId, ...sig.signatures[0]),
          27,
          list,
          key,
          b
        ),
        rows.length + 2
      )
    );
  }
  const live = await sync();
  expect(live.changeProposals.map((p) => [p.status, p.approvals.size])).toEqual(
    [
      ['changed', 2],
      ['membersChanged', 2],
    ]
  );
  expect(submit).not.toHaveBeenCalled();
});
it('rebuilds version two files and retains the change independently of the last thousand notes', async () => {
  const { create } = await setup();
  const path = GROUP_PREFIX + group;
  disk.set(path, JSON.stringify({ ...JSON.parse(disk.get(path)!), v: 2 }));
  clearGroupSession();
  search.mockClear();
  chain.push(rekey(), proposal());
  signer(smaller);
  rows.push(row(proposal(), 1));
  await sync();
  expect(search.mock.calls.some(([q]) => q.prefix === 'voi-grp:v1:AQAA')).toBe(
    true
  );
  const saved = await readGroup(group);
  expect(saved?.file).toMatchObject({
    v: 3,
    changes: [{ proposal: { txId: proposal().id } }],
    listNotes: [],
  });
  await saveGroup(
    create.note,
    [],
    Array.from({ length: 1000 }, (_, i) => ({
      ...create.note,
      round: 50 + i,
      txId: String(i),
      note: 'voi-grp:v1:DAAA',
    })),
    { id: null, round: null }
  );
  const proposalId = proposal().id;
  expect(
    (await readGroup(group))?.notes.some((n) => n.txId === proposalId)
  ).toBe(false);
  clearGroupSession();
  chain.splice(
    chain.findIndex((tx) => tx.id === proposalId),
    1
  );
  expect((await sync()).lists.current?.list).toEqual(smaller);
  expect(disk.get(path)).not.toContain(list.name);
});
it('exports the current signer and change IDs', async () => {
  await setup();
  install();
  const live = await sync();
  const { record } = exportRecord(live.create);
  const { version, threshold, signers } = record.multisig;
  expect(record.authAddress).toBe(addressOf(smaller));
  expect(
    algosdk.multisigAddress({ version, threshold, addrs: signers }).toString()
  ).toBe(record.authAddress);
  expect(record.changes).toEqual([{ round: 30, txId: rekey().id }]);
});
function seedOldAccount() {
  disk.set(
    '@messages/groups/account/' + b.addr,
    JSON.stringify({
      v: 1,
      discovered: true,
      invites: { id: null, round: null },
      groups: {
        [group]: { state: 'joined', creator: a.addr, createRound: 20 },
      },
    })
  );
}

it('drops stale push membership after another account saves a removal and the session clears', async () => {
  await setupRemoval();
  expect((await readAccountGroups(c.addr)).groups[group].member).toBe(true);
  await sync();
  clearGroupSession();
  expect((await readJoinedGroups([c.addr], true))?.get(c.addr)).toEqual([]);
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([
    { address: group, muted: false },
  ]);
});

it('saves the number of changes checked even when membership stays true', async () => {
  await setup();
  const local = async () => (await readAccountGroups(b.addr)).groups[group];
  await sync();
  expect((await local()).memberChanges).toBe(0);
  install();
  await sync();
  expect(await local()).toMatchObject({ member: true, memberChanges: 1 });
});

it('saves the removal when the removed account syncs against the shared history', async () => {
  const syncRemoved = await setupRemoval();
  await sync();
  clearGroupSession();
  await syncRemoved();
  expect((await readAccountGroups(c.addr)).groups[group]).toMatchObject({
    member: false,
    memberChanges: 1,
  });
  clearGroupSession();
  expect((await readJoinedGroups([c.addr], true))?.get(c.addr)).toEqual([]);
});

it('trusts an unstamped member flag only until the first saved change', async () => {
  const syncRemoved = await setupRemoval();
  await updateAccountGroups(b.addr, ({ groups }) => {
    groups[group].member = true;
    delete groups[group].memberChanges;
  });
  clearGroupSession();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toHaveLength(1);
  await syncRemoved();
  clearGroupSession();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
});

it.each([true, false])(
  'uses member=%s when the flag was checked ahead of the saved history',
  async (member) => {
    await setup();
    const check = async () => {
      await updateAccountGroups(b.addr, ({ groups }) => {
        groups[group] = { ...groups[group], member, memberChanges: 2 };
      });
      clearGroupSession();
      expect(
        (await readJoinedGroups([b.addr], true))?.get(b.addr)
      ).toHaveLength(member ? 1 : 0);
    };
    await check();
    install();
    await sync();
    await check();
  }
);

it('refreshes push when only the membership change count changes', async () => {
  await setup();
  const refreshed = jest.fn();
  const stop = onJoinedGroupsChanged(refreshed);
  try {
    await updateAccountGroups(b.addr, ({ groups }) => {
      groups[group].memberChanges = 1;
    });
    expect(refreshed).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it('keeps push for an older account until a saved change requires a membership sync', async () => {
  const syncRemoved = await setupRemoval();
  clearGroupSession();
  seedOldAccount();
  const subscriptions = async () =>
    (await readJoinedGroups([b.addr], true))?.get(b.addr);
  expect((await readGroup(group))?.file.changes).toHaveLength(0);
  expect(await subscriptions()).toHaveLength(1);

  await syncRemoved();
  clearGroupSession();
  expect((await readGroup(group))?.file.changes).toHaveLength(1);
  expect(await subscriptions()).toEqual([]);

  await sync();
  clearGroupSession();
  expect((await readAccountGroups(b.addr)).groups[group].member).toBe(true);
  expect(await subscriptions()).toHaveLength(1);
});

it('refreshes push when an older account first finds an unmatched signer', async () => {
  await setup();
  clearGroupSession();
  seedOldAccount();
  signer(smaller);
  const refreshed = jest.fn();
  const stop = onJoinedGroupsChanged(refreshed);
  try {
    expect((await sync()).historyStatus).toBe('readOnly');
    expect(refreshed).toHaveBeenCalled();
  } finally {
    stop();
  }
  clearGroupSession();
  expect((await readAccountGroups(b.addr)).groups[group].member).toBe(false);
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
});

it('keeps only current members subscribed to a changed group after lock', async () => {
  await setup();
  install();
  await sync();
  const local = (await readAccountGroups(b.addr)).groups[group];
  await updateAccountGroups(c.addr, (data) => {
    data.groups[group] = { ...local, member: undefined };
  });
  clearGroupSession();
  const joined = await readJoinedGroups([b.addr, c.addr], true);
  expect(joined?.get(b.addr)).toEqual([{ address: group, muted: false }]);
  expect(joined?.get(c.addr)).toEqual([]);
  expect((await readJoinedGroups([c.addr]))?.get(c.addr)).toHaveLength(1);
});
it('marks membership on sync, clears it on removal and sets it again on rejoining', async () => {
  await setup();
  const next = {
    ...list,
    members: [list.members[0], list.members[2]],
    threshold: 1,
  };
  install(next);
  expect((await sync()).membership).toBe('removed');
  const local = async () => (await readAccountGroups(b.addr)).groups[group];
  expect((await local()).member).toBe(false);
  clearGroupSession();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
  chain.push(rekey(next, list, 40), firstKey(list, 41, bytes(18)));
  signer(list);
  expect((await sync()).membership).toBe('member');
  expect((await local()).member).toBe(true);
  clearGroupSession();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toHaveLength(1);
});
it('keeps a removed account removed when a later list is closed to it', async () => {
  await setup();
  const next = {
    ...list,
    members: [list.members[0], list.members[2]],
    threshold: 1,
  };
  install(next);
  let live = await sync();
  expect(live.membership).toBe('removed');
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
  chain.push(rekey(next, threshold, 40));
  signer(threshold);
  live = await sync();
  expect(live.historyStatus).toBe('ok');
  expect(live.membership).toBe('removed');
  expect(live.lists.current).toBeUndefined();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
});
it('saves removal and excludes the account from push when the first sync also finds a closed list', async () => {
  await setup();
  const next = {
    ...list,
    members: [list.members[0], list.members[2]],
    threshold: 1,
  };
  install(next);
  chain.push(rekey(next, threshold, 40));
  signer(threshold);
  const live = await sync();
  expect(live.historyStatus).toBe('ok');
  expect(live.membership).toBe('removed');
  expect((await readAccountGroups(b.addr)).groups[group].member).toBe(false);
  clearGroupSession();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
});
it('drops a cached push roster when one sync finds the removal and a closed list', async () => {
  await setup();
  install(bigger);
  expect((await sync()).membership).toBe('member');
  const subscribed = async () =>
    (await readJoinedGroups([b.addr], true))?.get(b.addr);
  expect(await subscribed()).toHaveLength(1);

  const removal = {
    ...bigger,
    members: bigger.members.filter((m) => m.account !== b.addr),
    threshold: 1,
  };
  const closed = { ...removal, threshold: 2 };
  chain.push(
    proposal(removal, bigger, 40, bytes(17)),
    rekey(bigger, removal, 41),
    rekey(removal, closed, 50)
  );
  signer(closed);
  const live = await sync();
  expect(live.historyStatus).toBe('ok');
  expect(live.membership).toBe('removed');
  expect(await subscribed()).toEqual([]);
});
it('shows the removal list details after two more closed changes', async () => {
  await setup();
  const removal = {
    ...list,
    members: [list.members[0], list.members[2]],
    threshold: 1,
  };
  install(removal);
  const next = {
    ...removal,
    members: [...removal.members, member(outsider, 13)],
  };
  const last = { ...next, threshold: 2 };
  chain.push(
    rekey(removal, next, 40),
    firstKey(next, 41, bytes(18)),
    rekey(next, last, 50),
    firstKey(last, 51, bytes(19))
  );
  signer(last);

  const live = await sync();
  expect(live.lists.lists.slice(2)).toEqual([undefined, undefined]);
  const display = details(live);
  expect(display.name).toBe(removal.name);
  expect(display.threshold).toBe(removal.threshold);
  expect(display.members?.map((m) => m.account)).toEqual([a.addr, c.addr]);
  expect(live.historyStatus).toBe('ok');
  expect(live.membership).toBe('removed');
});
it('goes read-only when a closed list follows a readable re-addition', async () => {
  const syncRemoved = await setupRemoval();
  const closed = { ...smaller, threshold: 1 };
  chain.push(rekey(smaller, closed, 40), firstKey(closed, 41, bytes(18)));
  signer(closed);
  expect((await syncRemoved()).membership).toBe('removed');

  chain.push(rekey(closed, list, 50), firstKey(list, 51, bytes(19)));
  signer(list);
  const rejoined = await syncRemoved();
  expect(rejoined.historyStatus).toBe('ok');
  expect(rejoined.membership).toBe('member');

  chain.push(rekey(list, threshold, 60));
  signer(threshold);
  const live = await syncRemoved();
  expect(live.historyStatus).toBe('readOnly');
  expect(live.membership).toBe('unknown');
  expect(live.lists.current).toBeUndefined();
  expect(details(live).name).toBeUndefined();
});
it('drops push for a member once the group turns read-only', async () => {
  await setup();
  install();
  await sync();
  expect((await readAccountGroups(b.addr)).groups[group].member).toBe(true);
  chain.push(rekey(smaller, threshold, 40));
  signer(threshold);
  expect((await sync()).historyStatus).toBe('readOnly');
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
  clearGroupSession();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
});
it('stops push and refreshes subscriptions when an unchanged group is rekeyed outside the app', async () => {
  await setup();
  expect((await sync()).historyStatus).toBe('ok');
  expect((await readAccountGroups(b.addr)).groups[group].member).toBe(true);
  clearGroupSession();
  const refreshed = jest.fn();
  const stop = onJoinedGroupsChanged(refreshed);
  signer(smaller);
  const live = await sync();
  stop();
  expect(live.historyStatus).toBe('readOnly');
  expect(live.lists.changes).toHaveLength(0);
  expect((await readAccountGroups(b.addr)).groups[group].member).toBe(false);
  expect(refreshed).toHaveBeenCalled();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
  clearGroupSession();
  expect((await readJoinedGroups([b.addr], true))?.get(b.addr)).toEqual([]);
});
it('restores membership from an old accept signed before two key changes', async () => {
  const old = {
    ...list,
    members: [
      list.members[0],
      { ...member(b, 4), signer: outsider.addr },
      list.members[2],
    ],
    threshold: 1,
  };
  const address = addressOf(old);
  const { invite, candidate } = creation(old);
  const tx = candidate();
  const accept = sealedNote(
    4,
    new Uint8Array(),
    22,
    old,
    key,
    b,
    address,
    outsider
  );
  chain.push(invite, tx, accept);
  readSigner.mockImplementation(async (address) =>
    address === b.addr
      ? { isRekeyed: true, authAddress: a.addr }
      : { isRekeyed: false }
  );
  expect(
    (await GroupService.discover(ring, known)).account.groups[address].state
  ).toBe('invited');
  clearGroupSession();
  disk.clear();
  const next = {
    ...list,
    members: [list.members[0], member(b, 14), list.members[2]],
  };
  chain.push(
    rekey(old, next, 30, address),
    firstKey(next, 31, bytes(17), address)
  );
  readSigner.mockImplementation(async (x) =>
    x === address
      ? { isRekeyed: true, authAddress: addressOf(next) }
      : { isRekeyed: false }
  );
  const fresh = { ...ring, current: chat(14), previous: [ring.current] };
  expect(
    (await GroupService.discover(fresh, known)).account.groups[address].state
  ).toBe('joined');
});
it.each(['open', 'unconfirmed', 'removed', 'closed after addition'])(
  'discovers an added member with earlier closed history when the newest list is %s',
  async (mode) => {
    const first = { ...smaller, threshold: 1 };
    const address = addressOf(first);
    const added = { ...ring, accountAddress: c.addr, current: chat(9) };
    const invite = payment(
      encodeNote({ type: 3, group: address }),
      c.addr,
      a.addr,
      a,
      44
    );
    chain.push(
      creation(first).candidate(),
      rekey(first, smaller, 30, address),
      firstKey(smaller, 31, bytes(17), address),
      invite,
      firstKey(list, 41, bytes(18), address)
    );
    if (mode !== 'unconfirmed') chain.push(rekey(smaller, list, 40, address));
    const removed = mode === 'removed';
    if (removed || mode === 'closed after addition')
      chain.push(rekey(list, smaller, 50, address));
    if (removed) chain.push(proposal(smaller, list, 45, bytes(18), address));
    const next = mode === 'open' ? list : smaller;
    readSigner.mockImplementation(async (x) =>
      x === address
        ? { isRekeyed: true, authAddress: addressOf(next) }
        : { isRekeyed: false }
    );
    const result = await GroupService.discover(added, known);
    expect(result.failed).toEqual([]);
    const live = groupSession(added).get(address);
    if (mode !== 'open') {
      expect(
        search.mock.calls.some(
          ([q]) => q.address === address && q.prefix === 'voi-grp:v1:CwAA'
        )
      ).toBe(true);
      expect(result.known).not.toContain(address);
      if (mode === 'closed after addition')
        expect(live?.historyStatus).toBe('readOnly');
      return;
    }
    expect(result.known).toContain(address);
    expect(live?.inviter).toBe(a.addr);
    expect(live?.lists.listAt(39, 0)).toBeUndefined();
    expect(live?.historyStatus).toBe('ok');
    chain.push(
      sealedNote(4, new Uint8Array(), 46, list, bytes(18), c, address)
    );
    rows.push(
      row(
        sealedNote(5, Uint8Array.of(0, 65), 34, smaller, bytes(17), a, address),
        1
      ),
      row(
        sealedNote(5, Uint8Array.of(0, 66), 47, list, bytes(18), a, address),
        2
      )
    );
    clearGroupSession();
    disk.clear();
    chain.splice(chain.indexOf(invite), 1);
    expect(
      (await GroupService.discover(added, known)).account.groups[address].state
    ).toBe('joined');
    expect(
      (await GroupService.syncGroup(added, address)).messages.map((m) => m.text)
    ).toEqual(['B']);
  }
);
it('rechecks refused update signatures only when either signer changes', async () => {
  const { create } = await setup();
  const session = groupSession(ring),
    live = session.get(group)!;
  const check = jest.spyOn(proofs, 'checkPaymentSignature');
  const tx = update(create).txn(outsider);
  await addKeyUpdates(session, live, [tx], auth);
  await addKeyUpdates(session, live, [tx], auth);
  expect(check).toHaveBeenCalledTimes(1);
  await addKeyUpdates(session, live, [tx], async () => b.addr);
  expect(check).toHaveBeenCalledTimes(3);
  const initial = live.lists.current!;
  initial.list.members[0].signer = c.addr;
  await addKeyUpdates(session, live, [tx], async () => b.addr);
  expect(check).toHaveBeenCalledTimes(5);
});
it.each(['ok', 'changed', 'cantApprove', 'noChatKey', 'self'] as const)(
  'returns the %s member alert',
  (kind) => {
    const account = kind === 'self' ? a.addr : b.addr;
    const authAddress = kind === 'ok' ? a.addr : outsider.addr;
    const state = {
      authAddress,
      canApprove: kind !== 'cantApprove',
      chatKey: kind === 'noChatKey' ? undefined : chat(11).publicKey,
    };
    expect(
      memberAlerts(list, account, new Map([[a.addr, state]]))[0]
    ).toMatchObject({ kind, account: a.addr });
  }
);
