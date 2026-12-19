import type { TransactionInfo } from '@/types/wallet';
import { sortTransactionsNewestFirst } from '../transactions';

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
