import type { TransactionInfo } from '@/types/wallet';
import {
  dedupeTransactions,
  sortTransactionsNewestFirst,
} from '../transactions';

function tx(
  id: string,
  timestamp: number,
  confirmedRound?: number | bigint
): TransactionInfo {
  return {
    id,
    timestamp,
    confirmedRound,
    type: 'payment',
    from: 'a',
    to: 'b',
    amount: 1,
    fee: 1,
  };
}

it('replaces an application call with its real token transfers and keeps unrelated calls', () => {
  const call: TransactionInfo = {
    ...tx('outer', 1),
    type: 'application-call',
    fee: 2000n,
    note: 'payment',
  };
  const other = { ...call, id: 'other' };
  const first: TransactionInfo = {
    ...tx('outer', 1),
    type: 'arc200-transfer',
    contractId: 42,
    fee: 0,
  };
  const second = { ...first, amount: 2n, note: 'tip' };
  const zero = { ...first, amount: 0n };
  const onlyZero = { ...zero, id: 'zero' };

  expect(
    dedupeTransactions([call, zero, first, other, second, onlyZero])
  ).toEqual([
    { ...first, fee: call.fee, note: call.note },
    other,
    { ...second, fee: call.fee },
    onlyZero,
  ]);
});

it('orders by timestamp, then by descending round without losing bigint precision', () => {
  const older = tx('older', 1, 100);
  const newer = tx('newer', 3, 1);
  const first = tx('first', 2, 9007199254740993n);
  const second = tx('second', 2, 9007199254740992n);
  const third = tx('third', 2, 3);
  expect(
    sortTransactionsNewestFirst([older, third, second, newer, first])
  ).toEqual([newer, first, second, third, older]);
});

it('preserves the original order of ties, including missing rounds', () => {
  const z = tx('z', 2, 5);
  const a = tx('a', 2, 5n);
  const y = tx('y', 1);
  const b = tx('b', 1);
  expect(sortTransactionsNewestFirst([y, z, b, a])).toEqual([z, a, y, b]);
});
