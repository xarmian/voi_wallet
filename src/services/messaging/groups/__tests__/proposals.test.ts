import {
  markOldKeys,
  proposalStates,
  withProposalFacts,
  withWithdrawalCheck,
} from '../proposals';
import { a, b, c, list, outsider } from './fixtures';
import { bodies, funded, pay, signatures, params } from './proposalFixtures';
import { event } from './proposalEvents';
import type { ProposalEvent, ProposalFacts } from '../proposals';
jest.setTimeout(30_000);

const [propose, approve, reject, withdraw] = bodies();
async function fold(
  notes: ProposalEvent[],
  now = 30,
  facts: ProposalFacts = {}
) {
  return proposalStates(notes, list, now, facts)[0];
}
it('credits the listed signer of a relayed approval, including before the proposal arrives', async () => {
  const relayed = await event(
    { ...approve, signatures: signatures([pay()], c) },
    b
  );
  const bogus = await event(
    { ...approve, signatures: signatures([pay()], outsider) },
    b
  );
  const state = await fold([relayed, bogus, await event(propose, a, 25)]);
  markOldKeys([state], list, new Map([[c.addr, outsider.addr]]));
  expect([...state.approvals.keys()]).toEqual([a.addr, c.addr]);
  expect(state.approvals.get(c.addr)?.oldKey).toBe(true);
});
it('requires one signer on both transactions', async () => {
  const txns = funded();
  const [proposal, approval] = bodies(txns);
  approval.signatures[1] = signatures(txns, c)[1];
  expect(
    (await fold([await event(proposal), await event(approval, b)])).approvals
      .size
  ).toBe(1);
});
it('counts repeated approvals and rejects once per member and ignores another member withdrawing', async () => {
  const sign = await event(approve, b),
    decline = await event(reject, c);
  const copies = [1, 2, 3].flatMap((i) =>
    [sign, decline].map((e) => ({
      ...e,
      note: { ...e.note, txId: e.type + '-' + i },
    }))
  );
  const state = await fold([
    await event(propose),
    ...copies,
    await event(withdraw, b),
  ]);
  expect(state.approvals.size).toBe(2);
  expect(state.rejects.size).toBe(1);
  expect(state.rejects.get(c.addr)).toBe(reject.reason);
  expect(state.withdrawn).toBe(false);
});
it('uses the earliest valid proposer by position', async () => {
  const later = await event(bodies([pay()], b)[0], b, 27);
  const state = await fold([later, await event(propose)]);
  expect(state.proposer).toBe(a.addr);
  expect(state.approvals.size).toBe(1);
});
it('folds waiting, declined, approved, withdrawn, expired and confirmed notes', async () => {
  const first = await event(propose),
    second = await event(approve, b);
  const declined = [first, await event(reject, b), await event(reject, c)];
  const ready = [...declined, second],
    id = pay().txID();
  expect((await fold([first])).status).toBe('waiting');
  expect((await fold(declined)).status).toBe('declined');
  expect((await fold(ready)).status).toBe('sending');
  expect(
    await fold(ready, 30, {
      submitted: new Map([[id, { status: 'rejected', reason: 'balance' }]]),
    })
  ).toMatchObject({ status: 'notSent', reason: 'balance' });
  expect((await fold([...ready, await event(withdraw)])).status).toBe(
    'withdrawn'
  );
  expect((await fold(ready, 1021)).status).toBe('expired');
  expect((await fold(ready, 1021, { confirmed: new Set([id]) })).status).toBe(
    'sent'
  );
});
it('schedules a future window until its first round', async () => {
  const [p, s] = bodies([
    pay({ suggestedParams: { ...params, firstValid: 50 } }),
  ]);
  p.proposal.window = 2;
  const notes = [await event(p), await event(s, b)];
  expect((await fold(notes)).status).toBe('scheduled');
  expect((await fold(notes, 50)).status).toBe('sending');
});

it('counts a withdrawal only after the proposal in round and intra-round order', async () => {
  const first = await event(propose);
  const reply = await event(withdraw, a, first.note.round);
  for (const offset of [-1, 0, 1]) {
    reply.note.intra = first.note.intra + offset;
    expect((await fold([reply, first])).status).toBe(
      offset > 0 ? 'withdrawn' : 'waiting'
    );
  }
});

it('keeps a submitted payment as sending while a withdrawal is being checked', async () => {
  const ready = [await event(propose), await event(approve, b)];
  const id = pay().txID();
  expect((await fold(ready)).status).toBe('sending');
  const held = { ...(await fold(ready)), unconfirmedWithdraw: true };
  expect(withProposalFacts(held, list, 30, {}).status).toBe('checking');
  const submitted = withProposalFacts(held, list, 30, {
    submitted: new Map([[id, { status: 'sending' }]]),
  });
  expect(submitted.status).toBe('sending');
  expect(withWithdrawalCheck(submitted, true, 30).status).toBe('sending');
  const unsent = withProposalFacts(
    { ...held, unconfirmedWithdraw: undefined },
    list,
    30,
    {}
  );
  expect(withWithdrawalCheck(unsent, true, 30).status).toBe('checking');
});
