import {
  history,
  known,
  rows,
  row,
  chain,
  readSigner,
  disk,
  lookupTransaction,
} from './reads';
import {
  approveProposal,
  withdrawProposal,
  proposeToGroup,
  rejectProposal,
  proposeChange,
  retryProposal,
  approveChange,
} from '../approve';
import { runWipeResets } from '@/services/wipe/gate';
import { GroupService } from '..';
import { NetworkService } from '@/services/network';
import { AppLockSignal } from '@/services/secure/appLockState';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  registerFreshAuthPrompter,
  withFreshAuth,
} from '@/services/secure/freshAuth';
import messaging from '../../index';
import * as send from '../send';
import * as submissions from '../submit';
import { clearGroupSession, groupSession } from '../session';
import { updateAccountGroups } from '../storage';
import { a, b, c, list, ring } from './fixtures';
import {
  bodies,
  carried,
  group,
  params,
  pay,
  signatures,
} from './proposalFixtures';
import { TransactionRejectedError } from '@/types/network';

import {
  proposal,
  changeTx,
  bigger,
  rotated,
  smaller,
  rawList,
} from './changeFixtures';
import * as records from '../../chatKeyRecords';

jest.setTimeout(30_000);

const input = { account: b.addr, group, id: pay().txID(), maxFee: 1000n };
const post = jest.fn();
const sign = jest.fn();
const submit = jest.fn();
let unregister: () => void;
let setup: Awaited<ReturnType<typeof history>>;
beforeEach(async () => {
  runWipeResets();
  setup = await history();
  const service = NetworkService.getInstance();
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    ...service,
    getSuggestedParams: async () => params,
    submitTransaction: submit,
  } as unknown as NetworkService);
  await GroupService.discover(ring, known);
  rows.push(row(carried(setup.create, bodies()[0]), 1));
  jest.spyOn(messaging, 'getKeyRing').mockResolvedValue(ring as never);
  unregister = registerFreshAuthPrompter(async () => true);
  post.mockReset().mockResolvedValue({ confirmed: true, txId: 'note' });
  sign.mockReset().mockResolvedValue(signatures([pay()], b));
  submit.mockReset().mockResolvedValue({ confirmed: true, txId: input.id });
  jest.spyOn(send, 'sendProposalNote').mockImplementation(post);
  jest.spyOn(SecureKeyManager, 'signGroupApproval').mockImplementation(sign);
});
afterEach(() => {
  unregister();
  clearGroupSession();
  jest.restoreAllMocks();
});
async function approve() {
  return withFreshAuth('approve_group_payment', (cap) =>
    approveProposal(input, cap)
  );
}
async function syncApproval() {
  rows.push(row(carried(setup.create, bodies()[1], b), rows.length + 1));
  return GroupService.syncGroup(ring, group);
}
it.each([false, true])(
  'refuses a changed signer after rediscovery %s',
  async (rebuild) => {
    if (rebuild) {
      clearGroupSession();
      disk.clear();
      await GroupService.discover(ring, known);
    }
    readSigner.mockResolvedValue({ isRekeyed: true, authAddress: c.addr });
    await expect(approve()).rejects.toThrow('signing key');
    expect(readSigner).toHaveBeenCalledWith(b.addr, true, true);
    expect(sign).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  }
);
it.each(['joined', 'position', 'create'])(
  'requires a matching joined record for %s',
  async (field) => {
    await updateAccountGroups(b.addr, ({ groups }) => {
      if (field === 'joined') groups[group].state = 'invited';
      else groups[group].createIntra = field === 'position' ? undefined : 7;
    });
    await expect(approve()).rejects.toThrow('Group');
    expect(sign).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  }
);
it('refuses an approval when locked before signing', async () => {
  AppLockSignal.setUnlocked(false);
  await expect(approve()).rejects.toThrow(/locked|session/);
  expect(sign).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
it('stops before the note if the wallet locks during signing', async () => {
  sign.mockImplementationOnce(async () => {
    AppLockSignal.setUnlocked(false);
    return signatures([pay()], b);
  });
  await expect(approve()).rejects.toThrow(/locked|session/);
  expect(sign).toHaveBeenCalledTimes(1);
  expect(post).not.toHaveBeenCalled();
});
it('rereads a withdrawal before signing', async () => {
  const tx = carried(setup.create, bodies()[3], a);
  chain.push(tx);
  rows.push(row(tx, 2));
  await expect(approve()).rejects.toThrow(/available/);
  expect(sign).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
it.each(['404', 'auth-unavailable', 'unsupported'])(
  'holds approval and submission until a proposer withdrawal verifies after %s',
  async (failure) => {
    const [, approval, , withdraw] = bodies();
    const tx = carried(
      setup.create,
      withdraw,
      a,
      failure === 'auth-unavailable' ? c : a
    );
    rows.push(row(tx, 2));
    let pending = true;
    lookupTransaction.mockImplementation(async () => {
      if (pending && failure === '404') throw { response: { status: 404 } };
      return {
        transaction:
          pending && failure === 'unsupported'
            ? { ...tx, signature: undefined }
            : tx,
      };
    });
    readSigner.mockImplementation(async (address) => {
      if (address !== a.addr || failure !== 'auth-unavailable')
        return { isRekeyed: false };
      if (pending) return { unavailable: true };
      return { isRekeyed: true, authAddress: c.addr };
    });
    await expect(approve()).rejects.toThrow('Proposal no longer available');
    expect(sign).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();

    rows.push(row(carried(setup.create, approval, b), 3));
    const sync = () => GroupService.syncGroup(ring, group);
    const held = (await sync()).proposals[0];
    expect(held.approvals.size).toBe(2);
    expect(held.unconfirmedWithdraw).toBe(true);
    expect(submit).not.toHaveBeenCalled();

    pending = false;
    expect((await sync()).proposals[0].status).toBe('withdrawn');
    expect(submit).not.toHaveBeenCalled();
  }
);
it('allows approval and submission when a missing withdrawal turns up with a bad signature', async () => {
  const tx = carried(setup.create, bodies()[3], a, b);
  rows.push(row(tx, 2));
  chain.push(tx);
  lookupTransaction.mockRejectedValueOnce({ response: { status: 404 } });
  readSigner.mockImplementation(async (address) =>
    address === a.addr
      ? { isRekeyed: true, authAddress: c.addr }
      : { isRekeyed: false }
  );
  await expect(approve()).rejects.toThrow('Proposal no longer available');
  await approve();
  await syncApproval();
  expect(sign).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledTimes(1);
});
it('submits once when sync verifies the threshold approval', async () => {
  await approve();
  expect(post).toHaveBeenCalledWith(
    b.addr,
    group,
    bodies()[1],
    1000n,
    undefined,
    undefined,
    expect.any(Function)
  );
  expect(submit).not.toHaveBeenCalled();
  await syncApproval();
  expect(submit).toHaveBeenCalledTimes(1);
  await GroupService.syncGroup(ring, group);
  expect(submit).toHaveBeenCalledTimes(1);
});
it('sends a new proposal with its own approval and allows a rejection without signing a transaction for the group', async () => {
  const txns = [pay({ amount: 9 })];
  sign.mockResolvedValue(signatures(txns, b));
  await withFreshAuth('propose_group_payment', (cap) =>
    proposeToGroup({ ...input, txns, description: 'Trip', window: 1 }, cap)
  );
  expect(post.mock.calls[0][2]).toMatchObject({
    type: 6,
    proposal: { description: 'Trip', signatures: signatures(txns, b) },
  });
  await rejectProposal({ ...input, reason: 'Later' });
  expect(post.mock.calls[1][2]).toMatchObject({ type: 8, reason: 'Later' });
  expect(sign).toHaveBeenCalledTimes(1);
});
it('retains a failed approval only until it is resent or the session ends', async () => {
  post.mockRejectedValueOnce(Error('offline'));
  await expect(approve()).rejects.toThrow('offline');
  const live = await GroupService.syncGroup(ring, group);
  expect(live.pendingApprovals.has(input.id)).toBe(true);
  await withFreshAuth('approve_group_payment', (cap) =>
    approveProposal(input, cap)
  );
  expect(sign).toHaveBeenCalledTimes(1);
  expect(live.pendingApprovals.size).toBe(0);
});
it('refuses to withdraw another account’s proposal', async () => {
  await expect(withdrawProposal(input)).rejects.toThrow('proposer');
  expect(post).not.toHaveBeenCalled();
});

it('withdraws a refused payment before a retry can send it', async () => {
  const txns = [pay({ amount: 56 })];
  const [proposal, , , withdraw] = bodies(txns, b);
  const id = txns[0].txID();
  rows.push(
    row(carried(setup.create, proposal, b), 2),
    row(
      carried(
        setup.create,
        {
          type: 7,
          proposalId: txns[0].rawTxID(),
          signatures: signatures(txns, a),
        },
        a
      ),
      3
    )
  );
  submit.mockRejectedValue(new TransactionRejectedError(id, 'balance'));
  const sync = () => GroupService.syncGroup(ring, group);
  await sync();
  expect((await sync()).proposals.find((p) => p.view.id === id)?.status).toBe(
    'notSent'
  );
  await withdrawProposal({ ...input, id });
  expect(post.mock.calls[0][2]).toEqual(withdraw);
  const tx = carried(setup.create, withdraw, b);
  chain.push(tx);
  rows.push(row(tx, 4));
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000);
  expect((await sync()).proposals.find((p) => p.view.id === id)?.status).toBe(
    'withdrawn'
  );
  expect(submit).toHaveBeenCalledTimes(1);
});
it('finishes syncing a confirmed approval while the group payment is still submitting', async () => {
  submit.mockReturnValue(new Promise(() => {}));
  await expect(approve()).resolves.toMatchObject({ confirmed: true });
  await syncApproval();
  expect(submit).toHaveBeenCalledTimes(1);
});

it('allows approval after two early rejects and counts both later rejects', async () => {
  const reject = bodies()[2];
  function addRejects(round: number) {
    for (const member of [b, c]) {
      const tx = carried(
        setup.create,
        { ...reject, reason: 'Declined at ' + round },
        member,
        member,
        round
      );
      chain.push(tx);
      rows.push(row(tx, rows.length + 1));
    }
  }
  addRejects(23);
  const sync = () => GroupService.syncGroup(ring, group);
  expect((await sync()).proposals[0].status).toBe('waiting');
  post.mockResolvedValueOnce({ confirmed: false });
  await approve();
  expect(post).toHaveBeenCalledTimes(1);
  addRejects(25);
  expect((await sync()).proposals[0].status).toBe('declined');
});

it.each(['submissionStatus', 'startSubmission'] as const)(
  'keeps the previous proposal and allows another approval and submit when %s throws',
  async (method) => {
    const other = pay({ amount: 2 });
    const [proposal, approval] = bodies([other]);
    rows.push(row(carried(setup.create, proposal), 2));
    const sync = () => GroupService.syncGroup(ring, group);
    const previous = (await sync()).proposals.find(
      (p) => p.view.id === other.txID()
    );
    rows.push(row(carried(setup.create, approval, b), 3));
    const { submissionStatus, startSubmission } = submissions;
    if (method === 'submissionStatus') {
      jest.spyOn(submissions, method).mockImplementation(async (...args) => {
        if (args[0].view.id === other.txID()) throw Error('unavailable');
        return submissionStatus(...args);
      });
    } else {
      jest.spyOn(submissions, method).mockImplementation((...args) => {
        if (args[0].view.id === other.txID()) throw Error('unavailable');
        return startSubmission(...args);
      });
    }
    const live = await sync();
    expect(live.proposalReadFailed).toBe(false);
    expect(live.proposals.find((p) => p.view.id === other.txID())).toEqual(
      previous
    );
    await approve();
    await syncApproval();
    expect(post).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
  }
);

it('allows approval and submission while a reject lookup times out', async () => {
  const tx = carried(setup.create, bodies()[2], c);
  rows.push(row(tx, 2));
  lookupTransaction.mockRejectedValue(Error('timeout'));
  await approve();
  await syncApproval();
  expect(submit).toHaveBeenCalledTimes(1);
  const live = await GroupService.syncGroup(ring, group);
  expect(live.proposalReadFailed).toBe(false);
  expect(live.proposals[0].rejects.size).toBe(0);
});

it('pauses approval for an unverified proposer withdrawal until its proof fails', async () => {
  const tx = carried(setup.create, bodies()[3], a, c);
  rows.push(row(tx, 2));
  chain.push(tx);
  lookupTransaction
    .mockRejectedValueOnce(Error('timeout'))
    .mockRejectedValueOnce(Error('timeout'));
  const live = await GroupService.syncGroup(ring, group);
  expect(live.proposals[0]).toMatchObject({
    status: 'waiting',
    unconfirmedWithdraw: true,
  });
  await expect(approve()).rejects.toThrow(/available/);
  expect(sign).not.toHaveBeenCalled();
  await approve();
  await syncApproval();
  expect(submit).toHaveBeenCalledTimes(1);
});

describe.each(['propose', 'approve'] as const)('%s a change', (action) => {
  it.each([
    'added signer',
    'added chat key',
    'updated signer',
    'updated chat key',
    'unreadable added member',
    'unreadable updated member',
    'unverifiable updated member',
    'valid',
  ])('checks the %s before signing', async (field) => {
    const unreadable = field.startsWith('unreadable');
    const next = field.includes('updated') ? rotated : bigger;
    const target = next.members.at(-1)!;
    const read = jest.spyOn(records, 'readChatKeyState').mockResolvedValue({
      kind: 'current',
      signerKind: 'ed25519',
      authAddress: field.endsWith('signer') ? a.addr : target.signer,
      publicKey: field.endsWith('chat key')
        ? ring.current.publicKey
        : target.chatKey,
    });
    if (unreadable) read.mockRejectedValue(new Error('timed out'));
    const unverifiable = field.startsWith('unverifiable');
    if (unverifiable)
      read.mockResolvedValue({ kind: 'unchecked', reason: 'unsupported' });
    const tx = changeTx(next);
    if (action === 'approve') rows.push(row(proposal(next), 2));
    sign.mockResolvedValue(signatures([tx], b));
    post.mockResolvedValue({ confirmed: false });
    const job =
      action === 'approve'
        ? withFreshAuth('approve_group_change', (cap) =>
            approveChange({ ...input, id: tx.txID() }, cap)
          )
        : withFreshAuth('propose_group_change', (cap) =>
            proposeChange(
              {
                ...input,
                newList: next,
                params,
                window: {
                  window: 1,
                  firstValid: params.firstValid,
                  lastValid: params.lastValid,
                },
                description: 'Trip',
              },
              cap
            )
          );
    if (field === 'valid') {
      await job;
      expect(sign).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0][2].type).toBe(action === 'approve' ? 7 : 10);
    } else {
      await expect(job).rejects.toMatchObject({
        account: target.account,
        ...(unreadable || unverifiable
          ? { reason: unreadable ? 'failed' : 'unchecked' }
          : { message: expect.stringMatching(/key changed/) }),
      });
      expect(sign).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
    }
    expect(read).toHaveBeenCalledWith(target.account, { fresh: true });
  });
});
it.each([true, false])(
  'blocks payment approval when group history is unavailable or mismatched %s',
  async (failed) => {
    readSigner.mockImplementation(async (x) =>
      x === group
        ? failed
          ? { unavailable: true }
          : { isRekeyed: true, authAddress: c.addr }
        : { isRekeyed: false }
    );
    await expect(approve()).rejects.toThrow(/Group/);
    expect(sign).not.toHaveBeenCalled();
  }
);

it('holds a posted change approval outside the fold and prevents duplicate approvals', async () => {
  const tx = changeTx();
  rows.push(row(proposal(), 2));
  sign.mockResolvedValue(signatures([tx], b));
  const approveMembers = () =>
    withFreshAuth('approve_group_change', (cap) =>
      approveChange({ ...input, id: tx.txID() }, cap)
    );
  await approveMembers();
  expect(submit).not.toHaveBeenCalled();
  await expect(approveMembers()).rejects.toThrow('Already approved');
  expect(sign).toHaveBeenCalledTimes(1);
});
function proposeMembers(
  newList = smaller,
  reviewedId?: string,
  current?: Uint8Array
) {
  return withFreshAuth('propose_group_change', (cap) =>
    proposeChange(
      {
        ...input,
        newList,
        reviewedId,
        current,
        params,
        window: {
          window: 1,
          firstValid: params.firstValid,
          lastValid: params.lastValid,
        },
        description: 'Trip',
      },
      cap
    )
  );
}
it('proposes the raw create name when the displayed name was cleaned', async () => {
  clearGroupSession();
  disk.clear();
  chain.length = rows.length = 0;
  const original = { ...list, name: ' \u200b\u202e ' };
  await history(b, original);
  await GroupService.discover(ring, known);
  const displayed = groupSession(ring).get(group)!.lists.current!.list;
  expect(displayed.name).toBe('Unnamed group');
  const next = { ...smaller, name: original.name };
  const tx = changeTx(next);
  sign.mockResolvedValue(signatures([tx], b));
  await proposeMembers(
    { ...smaller, name: displayed.name },
    tx.txID(),
    rawList(original)
  );
  expect(sign.mock.calls[0][0].change).toEqual(rawList(next));
  expect(post.mock.calls[0][2]).toMatchObject({
    type: 10,
    change: rawList(next),
  });
});
it('retries the exact change bytes after the local card name changes and clears them on lock', async () => {
  const tx = changeTx();
  const id = tx.txID();
  sign.mockResolvedValue(signatures([tx], b));
  post.mockRejectedValueOnce(Error('offline'));
  await proposeMembers();
  const live = groupSession(ring).get(group)!;
  const { view } = live.localProposals.get(id)!;
  if (view.kind !== 'change') throw Error('Expected a change');
  view.list.name = 'Changed display name';
  await retryProposal({ ...input, id });
  const body = post.mock.calls[1][2];
  expect(body).toMatchObject({ type: 10, change: rawList(smaller) });
  expect(sign).toHaveBeenCalledTimes(1);
  clearGroupSession();
  expect(body.change).toEqual(new Uint8Array(rawList(smaller).length));
});
it('holds a local change until discovery and rejects duplicate proposals', async () => {
  const tx = changeTx();
  sign.mockResolvedValue(signatures([tx], b));
  await proposeMembers();
  await expect(proposeMembers()).rejects.toThrow('Proposal already exists');
  expect(sign).toHaveBeenCalledTimes(1);
});
