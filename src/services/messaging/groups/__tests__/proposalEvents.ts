import type { ProposalEvent } from '../proposals';
import type { ProposalBody } from '../types';
import { a, b, auth, created } from './fixtures';
import { carried } from './proposalFixtures';
import { acceptNote, payment } from '../trust';
let setup: ReturnType<typeof created> | undefined;
export async function event(
  body: ProposalBody,
  owner = a,
  round?: number
): Promise<ProposalEvent> {
  const create = await (setup ??= created());
  const tx = carried(create, body, owner, owner, round);
  const result = await acceptNote(
    payment(tx)!,
    create,
    [create],
    b.addr,
    auth,
    undefined,
    { minFee: 1000n, readPayment: async () => tx }
  );
  if (result.kind !== 'proposal')
    throw Error('Expected proposal event, received ' + result.kind);
  return result;
}
