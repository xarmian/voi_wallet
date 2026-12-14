import { compareKeys, neededKeys } from '../members';
import { acceptKeyUpdate, newestKey } from '../trust';
import {
  a,
  auth,
  authMap,
  bytes,
  chat,
  created,
  list,
  ring,
  update,
} from './fixtures';

const keys = list.members.map((m) => m.chatKey);
const states = list.members.map((m) => ({
  kind: 'current' as const,
  publicKey: m.chatKey,
  authAddress: m.signer,
  signerKind: 'ed25519' as const,
}));
it('uses the current key only when every slot and the signer still match', async () => {
  const create = await created();
  expect(neededKeys(states)).toEqual({ kind: 'ready', keys });
  expect(compareKeys(states, create, authMap).kind).toBe('send');
  expect(compareKeys(states, create, new Map()).kind).toBe('update');
  const changed = [
    { ...states[0], publicKey: chat(40).publicKey },
    ...states.slice(1),
  ];
  expect(compareKeys(changed, create, authMap)).toMatchObject({
    kind: 'update',
    keys: [chat(40).publicKey, ...keys.slice(1)],
  });
});
it('leaves out stale members and includes them again once current', async () => {
  const stale = [{ kind: 'out-of-date' as const }, ...states.slice(1)];
  const omitted = [bytes(0), ...keys.slice(1)];
  expect(compareKeys(stale, await created(), authMap)).toMatchObject({
    kind: 'update',
    keys: omitted,
  });
  expect(neededKeys(states)).toEqual({ kind: 'ready', keys });
});
it.each(['none', 'failed', 'v1-only'] as const)('stops for %s', (kind) => {
  expect(
    neededKeys([states[0], { kind, publicKey: keys[1] }, states[2]])
  ).toMatchObject({ kind: 'blocked', index: 1, reason: kind });
});
it('cannot fall back from a closed update', async () => {
  const create = await created();
  const closed = await acceptKeyUpdate(
    update(create).txn(),
    create,
    { ...ring, current: chat(80) },
    auth
  );
  expect(closed).toMatchObject({ kind: 'closed', note: { signer: a.addr } });
  if (closed.kind !== 'closed') throw Error('Expected closed update');
  const latest = newestKey([closed, create]);
  expect(latest).toBe(closed);
  expect(compareKeys(states, latest, authMap)).toMatchObject({
    kind: 'update',
    keys,
  });
});
it.each([
  ['falcon', a.addr, 'blocked'],
  ['falcon', states[1].authAddress, 'blocked'],
  ['unsupported', states[1].authAddress, 'blocked'],
  ['unsupported', a.addr, 'ready'],
] as const)(
  'checks %s against the listed signer with auth %s',
  (reason, authAddress, kind) => {
    const result = neededKeys([
      states[0],
      {
        kind: 'unchecked',
        reason,
        listedSigner: states[1].authAddress,
        authAddress,
      },
      states[2],
    ]);
    expect(result).toEqual(
      kind === 'ready'
        ? { kind, keys: [keys[0], bytes(0), keys[2]] }
        : { kind, index: 1, reason: 'unchecked' }
    );
  }
);
it('stops when a member state is missing even if the newest key is closed', async () => {
  const create = await created();
  const closed = await acceptKeyUpdate(
    update(create).txn(),
    create,
    { ...ring, current: chat(80) },
    auth
  );
  if (closed.kind !== 'closed') throw Error('Expected closed update');
  expect(compareKeys(states.slice(0, 2), closed, authMap)).toMatchObject({
    kind: 'blocked',
    reason: 'failed',
  });
  expect(compareKeys(states.slice(0, 2), create, authMap)).toMatchObject({
    kind: 'blocked',
    reason: 'failed',
  });
});
