import { a, auth, b, c, created, outsider } from './fixtures';
import { bodies, carried, params, pay, raisedScalar } from './proposalFixtures';
import { acceptNote, payment, type AcceptedCreate } from '../trust';
jest.setTimeout(30_000);

let create: AcceptedCreate;
beforeAll(async () => {
  create = await created();
});
const [proposal, approval, reject, withdraw] = bodies();
function read(
  tx: ReturnType<typeof carried>,
  copy: typeof tx | undefined,
  signer = auth
) {
  const lookup = jest.fn(async () => copy);
  return {
    result: acceptNote(
      payment(tx)!,
      create,
      [create],
      b.addr,
      signer,
      undefined,
      { readPayment: lookup, minFee: 1000n }
    ),
    lookup,
  };
}
it('accepts the listed proposer and refuses a different signature', async () => {
  expect(await read(carried(create, proposal), undefined).result).toMatchObject(
    { kind: 'proposal', type: 6 }
  );
  expect(
    await read(carried(create, bodies([pay()], c)[0]), undefined).result
  ).toMatchObject({ kind: 'rejected', reason: 'signature' });
});
it('checks the confirmed round against the window', async () => {
  const body = bodies([
    pay({ suggestedParams: { ...params, firstValid: 31n } }),
  ])[0];
  expect(await read(carried(create, body), undefined).result).toMatchObject({
    kind: 'rejected',
  });
  body.proposal.window = 2;
  expect(await read(carried(create, body), undefined).result).toMatchObject({
    kind: 'proposal',
  });
  expect(
    await read(carried(create, body, a, a, 1020), undefined).result
  ).toMatchObject({ kind: 'rejected' });
});
it('opens an approval without a payment lookup', async () => {
  const { result, lookup } = read(carried(create, approval), undefined);
  expect(await result).toMatchObject({ kind: 'proposal', type: 7 });
  expect(lookup).not.toHaveBeenCalled();
});
it.each([reject, withdraw])(
  'requires the matching indexed signature for type $type',
  async (body) => {
    const tx = carried(create, body);
    const bad = carried(create, body, a, outsider);
    expect(await read(tx, undefined).result).toMatchObject({
      kind: 'rejected',
    });
    expect(await read(bad, bad).result).toMatchObject({ kind: 'rejected' });
    expect(await read(tx, carried(create, body, b)).result).toMatchObject({
      kind: 'rejected',
    });
    expect(await read(tx, tx).result).toMatchObject({
      kind: 'proposal',
      type: body.type,
    });
    const changed = carried(create, body, a, c);
    expect(
      await read(changed, changed, async () => c.addr).result
    ).toMatchObject({ kind: 'proposal' });
  }
);

it('rejects a proposer signature with the group order added to S', async () => {
  const [body] = bodies();
  body.proposal.signatures[0] = raisedScalar(body.proposal.signatures[0]);
  expect(await read(carried(create, body), undefined).result).toMatchObject({
    kind: 'rejected',
    reason: 'signature',
  });
});
