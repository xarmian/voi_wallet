import { buildChange, classifyChange } from '../changeShape';
import {
  bigger,
  smaller,
  threshold,
  rotated,
  malformed,
  rawList,
} from './changeFixtures';
import { ctx, group, params } from './proposalFixtures';
import { list } from './fixtures';

const context = { ...ctx, groupSigner: group, current: rawList(list) };
it.each([
  ['add', bigger],
  ['remove', smaller],
  ['threshold', threshold],
  ['update', rotated],
] as const)('builds and classifies a change to %s', (kind, next) => {
  const txn = buildChange(group, list, next, params, params);
  const result = classifyChange(txn.toByte(), rawList(next), context);
  expect(result).toMatchObject({
    kind: 'change',
    id: txn.txID(),
    list: next,
    threshold: [2, next.threshold],
    size: [3, next.members.length],
  });
  if (result.kind === 'change')
    expect([
      result.added.length,
      result.removed.length,
      result.updated.length,
    ]).toEqual(['add', 'remove', 'update'].map((x) => Number(x === kind)));
});
it.each(malformed())('refuses %s', (name, tx, next) => {
  expect(classifyChange(tx.toByte(), rawList(next), context).kind).toBe(
    'unsupported'
  );
});
