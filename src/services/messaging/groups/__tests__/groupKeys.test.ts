import algosdk from 'algosdk';
import { sha512_256 } from '@noble/hashes/sha512';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { chooseAddress, groupAddress } from '../address';
import { encodeNote } from '../codec';
import { commit, context, keyId, seal, unwrap, wrap } from '../groupKeys';
import { keyToSendUnder, sealMessage, SendKey } from '../sendKey';
import {
  a,
  authMap,
  b,
  bytes,
  chat,
  created,
  creation,
  ephemeral,
  key,
  list,
  nonce,
  pair,
} from './fixtures';

it('matches all the published bytes', async () => {
  const roster = { ...list, members: pair };
  const { group, fields } = creation(roster);
  expect(group).toBe(
    'OZM7LWK3LWSTQ3EF672N3OZFKL6EWPOEOJNEHQ4FWVWAKPBLGJNRGUK7UE'
  );
  const hash = commit(group, key);
  expect(bytesToHex(hash)).toBe(
    '873dc8c91fc5b2b241670fadf4e57bb94f47d09bac2993fe80b432b30d8b292c'
  );
  const id = keyId(hash);
  expect(bytesToHex(context(5, group, a.addr, id))).toBe(
    '56d54d0da4134528c46edef4d3f81b595a7f1a5ebd4f6cf9557a58850905b373'
  );
  expect(fields.wraps.map((w) => bytesToHex(w))).toEqual([
    'f7362ea7447159c0ec51eac3e92c7f374b42d3203cc8e441bac1bd6b7c3b5903ea103e8b519e7d1fdef179b47341a28e',
    'bdd60f04ec310f555b3a2d264f2bccfb6caf2880ba9fb63447ba944fa1e616df76d2ee09cccedbea6f6822cb85b4b052',
  ]);
  expect(encodeNote({ type: 3, group })).toBe(
    'voi-grp:v1:AwAAdln12VtdpThshff03bslUvxLPcRyWkPDhbVsBTwrMls='
  );
  expect(
    encodeNote({
      type: 4,
      keyId: id,
      sealed: seal({ type: 4 }, group, a.addr, key, nonce),
    })
  ).toBe(
    'voi-grp:v1:BAAAhz3IyR/FsrJBZw+t9OV7uQcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB3uaBY4SssBLiNivGr75297A9zdSvwLGa/T1aJqArJ/XyaYhkCtB8Dt60u35GpHBFw=='
  );
  const note = encodeNote(fields);
  expect(note).toHaveLength(599);
  expect(bytesToHex(sha512_256(utf8ToBytes(note)))).toBe(
    'fc4aad0f33c5f9bfb986d64ce4d0fa656118d288b5d5f6a946947a893c0f9f62'
  );
  const send = keyToSendUnder(await created(roster), authMap)!;
  expect(sealMessage(send, a.addr, 'hello', nonce)).toBe(
    'voi-grp:v1:BQAAhz3IyR/FsrJBZw+t9OV7uQcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB4UoBSIl8H1bkaHgm/qCMlqxHtfWo9VjF9Gjs3/oUPTkgoBszamWIdsXlWS7B0++dA/IOGKDaw=='
  );
});

it('refuses a low-order peer in both directions', () => {
  expect(() => wrap(ephemeral, bytes(0), bytes(1), key)).toThrow();
  expect(
    unwrap(chat(3).secretKey, bytes(0), bytes(1), bytes(1, 48))
  ).toBeNull();
});

it('requires the signer check even when called from JavaScript', async () => {
  const opened = await created();
  // @ts-expect-error Only the factory can construct a SendKey.
  expect(() => new SendKey(opened)).toThrow();
  // @ts-expect-error A group key alone cannot authorize sending.
  expect(() => sealMessage(key, a.addr, 'hello', nonce)).toThrow();
  expect(keyToSendUnder(opened, authMap)).not.toBeNull();
});

it('tries both orders even with repeated randomness, skipping a rekeyed group and ignoring outsider creates', async () => {
  const first = jest
    .fn(async () => true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  const result = await chooseAddress(2, pair, {
    randomBytes: async (n) => bytes(0, n),
    hasAuthAddress: first,
    createSenders: async () => ['outsider'],
  });
  expect(first).toHaveBeenCalledTimes(2);
  expect(result?.group).toBe(
    groupAddress(
      2,
      result!.members.map((m) => m.signer)
    )
  );
  expect(first.mock.calls[0]).not.toEqual(first.mock.calls[1]);
});
it.each([2, 3, 10])(
  'exhausts at most ten distinct orders with %i members',
  async (n) => {
    const members = Array.from({ length: n }, (_, i) => ({
      ...pair[0],
      signer: algosdk.encodeAddress(chat(i + 3).publicKey),
    }));
    const seen = new Set<string>();
    const result = await chooseAddress(1, members, {
      randomBytes: async (size) => bytes(1, size),
      hasAuthAddress: async () => false,
      createSenders: async (group) => {
        seen.add(group);
        return [a.addr];
      },
    });
    expect(result).toBeNull();
    expect(seen.size).toBe(n === 2 ? 2 : n === 3 ? 6 : 10);
  }
);
it('keeps signer order and threshold in the address', () => {
  expect(
    new Set(
      [1, 2].flatMap((t) => [
        groupAddress(t, [a.addr, b.addr]),
        groupAddress(t, [b.addr, a.addr]),
      ])
    ).size
  ).toBe(4);
});
