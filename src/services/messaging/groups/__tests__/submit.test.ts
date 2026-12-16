import { deferred } from './reads';
import { proposalStates } from '../proposals';
import { submitProposal } from '../submit';
import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import {
  TransactionRejectedError,
  TransactionMaybeSubmittedError,
} from '@/types/network';
import { a, b, c, list } from './fixtures';
import {
  pay,
  funded,
  signatures,
  params,
  bodies,
  raisedScalar,
} from './proposalFixtures';
import { event } from './proposalEvents';
import { messagingNetworkId } from '../../messagingNetwork';
import { addressOf, smaller } from './changeFixtures';

jest.setTimeout(30_000);

const submit = jest.fn();
beforeEach(() => {
  submit.mockReset();
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    submitTransaction: submit,
    getAccountRekeyInfo: async () => ({ isRekeyed: false }),
  } as unknown as NetworkService);
});
afterEach(() => jest.restoreAllMocks());
async function ready(amount: number, txns = [pay({ amount })]) {
  const [p, s] = bodies(txns);
  p.proposal.window = 2;
  const notes = await Promise.all([
    event(p, a),
    event({ ...s, signatures: signatures(txns, c) }, c),
    event(s, b),
  ]);
  const state = proposalStates(notes, list, 30)[0];
  submit.mockResolvedValue({ txId: state.view.id, confirmed: true });
  return { state, run: (now = 30) => submitProposal(state, list, now) };
}
it('submits the first threshold in list order once across concurrent calls and later syncs', async () => {
  const { run, state } = await ready(1, funded());
  const wait = deferred();
  submit.mockImplementationOnce(async () => {
    await wait.promise;
    return { txId: state.view.id, confirmed: true };
  });
  const jobs = [run(), run()];
  wait.resolve();
  await Promise.all(jobs);
  await run();
  expect(submit).toHaveBeenCalledTimes(1);
  expect(NetworkService.getInstance).toHaveBeenCalledWith(messagingNetworkId());
  const blobs = submit.mock.calls[0][0] as Uint8Array[];
  expect(blobs).toHaveLength(2);
  for (const blob of blobs) {
    const { txn, msig } = algosdk.decodeSignedTransaction(blob);
    expect(msig!.subsig.map((s) => !!s.s)).toEqual([true, true, false]);
    expect(
      algosdk.verifyMultisig(txn.bytesToSign(), msig!, txn.sender.publicKey)
    ).toBe(true);
  }
});
it('skips withdrawn and expired proposals', async () => {
  const { state, run } = await ready(2);
  await run(1021);
  state.withdrawn = true;
  await run();
  expect(submit).not.toHaveBeenCalled();
});
it('submits nothing while a proposer withdrawal is unverified, then submits once it clears', async () => {
  const { state, run } = await ready(6);
  state.unconfirmedWithdraw = true;
  await run();
  expect(submit).not.toHaveBeenCalled();
  state.unconfirmedWithdraw = undefined;
  await run();
  expect(submit).toHaveBeenCalledTimes(1);
});
it('waits 30 seconds after a refusal', async () => {
  const { state, run } = await ready(3);
  let now = 50000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  submit.mockRejectedValueOnce(
    new TransactionRejectedError(state.view.id, 'balance')
  );
  expect(await run()).toMatchObject({ status: 'rejected', reason: 'balance' });
  now += 29999;
  await run();
  expect(submit).toHaveBeenCalledTimes(1);
  now++;
  await run();
  expect(submit).toHaveBeenCalledTimes(2);
});
it('does not retry an ambiguous submit', async () => {
  const { run } = await ready(4);
  submit.mockRejectedValueOnce(new TransactionMaybeSubmittedError());
  await run();
  await run();
  expect(submit).toHaveBeenCalledTimes(1);
});
it('submits a scheduled proposal only inside its window', async () => {
  const { run } = await ready(5, [
    pay({ amount: 5, suggestedParams: { ...params, firstValid: 55 } }),
  ]);
  await run(54);
  expect(submit).not.toHaveBeenCalled();
  await run(55);
  expect(submit).toHaveBeenCalledTimes(1);
});

it('credits and assembles the canonical approval after a noncanonical copy', async () => {
  const [p, s] = bodies([pay({ amount: 991 })]);
  const bad = { ...s, signatures: s.signatures.map(raisedScalar) };
  const state = proposalStates(
    [await event(p), await event(bad, b, 25), await event(s, b, 26)],
    list,
    30
  )[0];
  expect(state.approvals.get(b.addr)?.signatures).toEqual(s.signatures);
  await submitProposal(state, list, 30);
  expect(
    algosdk.decodeSignedTransaction(submit.mock.calls[0][0][0]).msig!.subsig[1]
      .s
  ).toEqual(s.signatures[0]);
});
it('refuses to assemble a noncanonical signature', async () => {
  const { state, run } = await ready(992);
  const approval = state.approvals.get(b.addr)!;
  approval.signatures = approval.signatures.map(raisedScalar);
  await expect(run()).rejects.toThrow('Invalid group approval');
  expect(submit).not.toHaveBeenCalled();
});

it('sets the current multisig as the signing address and verifies its signatures', async () => {
  const { state } = await ready(101);
  const signer = addressOf(smaller);
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    submitTransaction: submit,
    getAccountRekeyInfo: async () => ({
      isRekeyed: true,
      authAddress: signer,
    }),
  } as unknown as NetworkService);
  await submitProposal(state, smaller, 30);
  const { sgnr, msig, txn } = algosdk.decodeSignedTransaction(
    submit.mock.calls[0][0][0]
  );
  expect(sgnr?.toString()).toBe(signer);
  expect(
    algosdk.verifyMultisig(txn.bytesToSign(), msig!, sgnr!.publicKey)
  ).toBe(true);
});
it('refuses submission when the fresh signer differs', async () => {
  const { state, run } = await ready(102);
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    submitTransaction: submit,
    getAccountRekeyInfo: async () => ({
      isRekeyed: true,
      authAddress: b.addr,
    }),
  } as unknown as NetworkService);
  await run();
  expect(submit).not.toHaveBeenCalled();
  expect(state.status).toBe('membersChanged');
});
