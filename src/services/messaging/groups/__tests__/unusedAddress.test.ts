import { chain, search } from './reads';
import { crypto } from '@/platform';
import { groupAddress } from '../address';
import { GroupSearchCut } from '../notes';
import { findUnusedAddress } from '../unusedAddress';
import { a, b, c, outsider, pair, payment } from './fixtures';

const members = [{ ...pair[0], signer: c.addr }, pair[1]];
const first = groupAddress(2, [c.addr, b.addr]);
const second = groupAddress(2, [b.addr, c.addr]);
const prefix = 'voi-grp:v1:AQAA';

beforeEach(() => {
  jest.spyOn(crypto, 'getRandomBytes').mockResolvedValue(new Uint8Array(6));
});
afterEach(() => {
  jest.restoreAllMocks();
});

function floodCandidates(cutSender?: string) {
  const junk = [first, second].map((group) =>
    payment(prefix, group, outsider.addr, outsider)
  );
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.prefix !== prefix) return read(q);
    const nextToken = String(Number(q.next ?? 0) + 1);
    if (q.role === 'sender' && q.address === cutSender)
      return { transactions: [], nextToken };
    const tx = junk.find((t) => t.paymentTransaction?.receiver === q.address);
    if (q.role === 'receiver' && tx) return { transactions: [tx], nextToken };
    return read(q);
  });
}

it('checks each distinct account and signer when outsiders fill every candidate address', async () => {
  floodCandidates();
  chain.push(payment(prefix, outsider.addr));
  expect((await findUnusedAddress(members, 2)).group).toBe(first);
  const senders = search.mock.calls
    .map(([q]) => q)
    .filter((q) => q.role === 'sender' && q.prefix === prefix)
    .map((q) => q.address);
  expect(senders.sort()).toEqual([a.addr, b.addr, c.addr].sort());
});

it('skips a flooded address where a member already created a group', async () => {
  floodCandidates();
  chain.push(payment(prefix, first, a.addr, c));
  expect((await findUnusedAddress(members, 2)).group).toBe(second);
});

it('propagates a cut in a member search after the receiver search is cut', async () => {
  floodCandidates(b.addr);
  await expect(findUnusedAddress(members, 2)).rejects.toBeInstanceOf(
    GroupSearchCut
  );
  expect(search).toHaveBeenCalledWith(
    expect.objectContaining({ role: 'sender', address: b.addr, prefix })
  );
});

it('propagates other receiver errors without searching senders', async () => {
  const error = Error('offline');
  search.mockRejectedValueOnce(error);
  await expect(findUnusedAddress(members, 2)).rejects.toBe(error);
  expect(search).toHaveBeenCalledTimes(1);
});
