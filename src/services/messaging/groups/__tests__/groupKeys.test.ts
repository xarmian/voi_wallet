import algosdk from 'algosdk';
import { sha512_256 } from '@noble/hashes/sha512';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import { chooseAddress, groupAddress } from '../address';
import { encodeNote } from '../codec';
import {
  commit,
  context,
  keyId,
  listHash,
  seal,
  unwrap,
  wrap,
} from '../groupKeys';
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

const publishedListHash =
  '5de5cbf5524c6cbc9a12a1bc6e8439228bffeffb03dc1174d10ac50549316ccf';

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
  const create = await created(roster);
  const digest = create.listHash;
  expect(bytesToHex(digest)).toBe(publishedListHash);
  expect(bytesToHex(context(2, group, a.addr, id, digest))).toBe(
    '289a9ac0bd3676c9dc9e7e02e8b29894a5f1bddaf8de3de82a97a85d94b835d4'
  );
  expect(bytesToHex(context(4, group, a.addr, id, digest))).toBe(
    '520b11b5ab5f0ac5c77eda840bc9364b7a8f5abbf4cef2e4e72e6556fe16eb95'
  );
  expect(bytesToHex(context(5, group, a.addr, id, digest))).toBe(
    '9bc48554af872fde38542db58db7df9d77e067e9d211bee50de38724e6e6ce7f'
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
      sealed: seal({ type: 4, listHash: digest }, group, a.addr, key, nonce),
    })
  ).toBe(
    'voi-grp:v1:BAAAhz3IyR/FsrJBZw+t9OV7uQcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB7yAIwJBRngEbZW7HN9DH5G1wIturJks+tKztw8wYdn2onAsKOAXv8alwVlo8Fzmkg=='
  );
  const note = encodeNote(fields);
  expect(note).toHaveLength(599);
  expect(bytesToHex(sha512_256(utf8ToBytes(note)))).toBe(
    'fc4aad0f33c5f9bfb986d64ce4d0fa656118d288b5d5f6a946947a893c0f9f62'
  );
  const send = keyToSendUnder(create, authMap)!;
  expect(sealMessage(send, a.addr, 'hello', nonce)).toBe(
    'voi-grp:v1:BQAAhz3IyR/FsrJBZw+t9OV7uQcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBzsGLSPDVjTCwhGZsvmneeh8Dx+PqEEJ4S2ZQD62HzAgrx8ResbI88dPDLsa6KzDeA/IOGKDaw=='
  );
});

it('binds each list field and the group address to the list hash', () => {
  const { group } = creation({ ...list, members: pair });
  const name = utf8ToBytes(list.name);
  const raw = concatBytes(
    Uint8Array.of(name.length),
    name,
    Uint8Array.of(list.threshold),
    a.pk,
    a.pk,
    pair[0].chatKey,
    b.pk,
    b.pk,
    pair[1].chatKey
  );
  const digest = listHash(group, raw);
  expect(bytesToHex(digest)).toBe(publishedListHash);
  const threshold = 1 + name.length;
  for (const offset of [
    0,
    1,
    threshold,
    threshold + 1,
    threshold + 33,
    threshold + 65,
  ]) {
    const changed = raw.slice();
    changed[offset] ^= 1;
    expect(listHash(group, changed)).not.toEqual(digest);
  }
  expect(listHash(groupAddress(1, [a.addr, b.addr]), raw)).not.toEqual(digest);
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
    createSenders: async () => [{ account: 'outsider', signer: 'outsider' }],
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
        return [pair[0]];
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
