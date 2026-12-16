import { randomBytes } from 'crypto';
import {
  vector,
  vectors,
  changeVector,
  membersVector,
} from './proposalVectors';
import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { sha512_256 } from '@noble/hashes/sha512';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import { chooseAddress, groupAddress } from '../address';
import { encodeNote, decodeNote } from '../codec';
import {
  commit,
  context,
  keyId,
  listHash,
  open,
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
  envelope,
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
  expect(create.commit).toEqual(hash);
  expect(bytesToHex(context(1, group, a.addr, hash))).toBe(
    '66f7cfb56531666bb11edfce5c1c92b589206e36312b0203fb640d2f0cf31a21'
  );
  expect(bytesToHex(context(2, group, a.addr, hash, digest))).toBe(
    '204fce464ee71067fe8b9a068705d35ddc408ea94e5bf831bd1b6b2e0371f368'
  );
  expect(bytesToHex(context(4, group, a.addr, hash, digest))).toBe(
    'a33044efe910abc3c47b16fba83e3ab0391ff76c56b9599094bdc5493ab73aa5'
  );
  expect(bytesToHex(context(5, group, a.addr, hash, digest))).toBe(
    '0defc3e9ec561c29ff94113ed611d3648ad1f7e4fd951e4635251d42347d9668'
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
    'voi-grp:v1:BAAAhz3IyR/FsrJBZw+t9OV7uQcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwBu39QXS7GEoFepyBhVjJ1E+9407taN/NG2e3CTltUN4eCB/0JgFLLWUvl3NP03og=='
  );
  const note = encodeNote(fields);
  expect(note).toHaveLength(599);
  expect(bytesToHex(sha512_256(utf8ToBytes(note)))).toBe(
    'cee621366732e293b2a3f9d4c9abf1f68d325231e2352c641cbd59d40b0871a2'
  );
  const send = keyToSendUnder(create, authMap)!;
  expect(sealMessage(send, a.addr, 'hello', nonce)).toBe(
    'voi-grp:v1:BQAAhz3IyR/FsrJBZw+t9OV7uQcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB0fDFPQ6O24C8qHJc0HuN+DqJFky65A6FupZfLXtuTzZUi6Bd+lMU2R3yiF8Ojebbw/IOGKDaw=='
  );
});

it('matches the published key update', async () => {
  const roster = { ...list, members: pair };
  const { group, fields } = creation(roster);
  const { listHash } = await created(roster);
  const note = encodeNote({
    ...fields,
    type: 2,
    sealed: seal(
      {
        type: 2,
        listHash,
        listId: listHash.slice(0, 16),
        keys: pair.map((m) => m.chatKey),
      },
      group,
      a.addr,
      key,
      nonce
    ),
  });
  expect(note).toHaveLength(435);
  expect(bytesToHex(sha512_256(utf8ToBytes(note)))).toBe(
    '368834b1eb1a7599aa233050acad9b4e47c469a08efa66a446ef8be909b8ea35'
  );
});

it.each([1, 2])('binds the sealed bytes to reserved byte %i', (offset) => {
  const { group, fields } = creation();
  const header = Uint8Array.of(1, 0, 0);
  const digest = () =>
    sha512_256(
      concatBytes(
        utf8ToBytes('voi-grp-v1-context'),
        header,
        algosdk.decodeAddress(group).publicKey,
        a.pk,
        fields.commit
      )
    );
  const plain = nacl.secretbox.open(fields.sealed.subarray(24), nonce, key)!;
  expect(plain.slice(0, 32)).toEqual(digest());
  header[offset] = 1;
  expect(plain.slice(0, 32)).not.toEqual(digest());
  plain.set(digest());
  fields.sealed = concatBytes(nonce, nacl.secretbox(plain, nonce, key));
  expect(open(fields, group, a.addr, key, null)).toBeNull();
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

for (const { body, data } of vectors) {
  it(`seals and opens type ${body.type} with its group, list and sender`, async () => {
    const create = await created({ ...list, members: pair });
    const {
      listHash,
      keyId,
      note: { receiver: group },
    } = create;
    const expected = vector(body.type, data);
    const sealed = seal({ ...body, listHash }, group, a.addr, key, nonce);
    const envelope = { type: body.type, keyId, sealed };
    expect(encodeNote(envelope)).toEqual(expected.note);
    expect(open(envelope, group, a.addr, key, listHash)).toEqual(body);
    expect(open(envelope, group, b.addr, key, listHash)).toBeNull();
    expect(open(envelope, b.addr, a.addr, key, listHash)).toBeNull();
    expect(open(envelope, group, a.addr, key, bytes(9))).toBeNull();
  });
}
it('checks each transaction length, count, window, signature and description boundary', async () => {
  const create = await created({ ...list, members: pair });
  const {
    listHash,
    keyId,
    note: { receiver: group },
  } = create;
  function read(data: Uint8Array, type: 6 | 7 | 8 | 9 = 6) {
    return open(
      { type, keyId, sealed: vector(type, data).sealed },
      group,
      a.addr,
      key,
      listHash
    );
  }
  const {
    data,
    body: { proposal },
  } = vectors[0];
  const second = data.slice(2, 4 + proposal.txns[0].length);
  const two = concatBytes(
    Uint8Array.of(2, 2),
    second,
    second,
    proposal.signatures[0],
    proposal.signatures[0],
    Uint8Array.of(0)
  );
  expect(read(two)).toMatchObject({
    type: 6,
    proposal: { description: '', window: 2 },
  });
  for (const offset of [
    0,
    1,
    2,
    3,
    2 + second.length,
    3 + second.length,
    two.length - 1,
  ]) {
    const bad = two.slice();
    bad[offset] = 255;
    expect(read(bad)).toBeNull();
  }
  for (const bad of [
    data.slice(0, -1),
    concatBytes(data, Uint8Array.of(0)),
    concatBytes(data.slice(0, -5), Uint8Array.of(141), bytes(65, 141)),
    concatBytes(data.slice(0, -5), Uint8Array.of(1, 255)),
  ])
    expect(read(bad)).toBeNull();
  for (const [type, size] of [
    [7, 95],
    [7, 97],
    [7, 161],
    [8, 31],
    [8, 173],
    [9, 31],
    [9, 33],
  ] as const)
    expect(read(bytes(65, size), type)).toBeNull();
});
it('rejects 10,000 malformed proposal bodies without throwing', async () => {
  const {
    listHash,
    keyId,
    note: { receiver: group },
  } = await created({ ...list, members: pair });
  function read(data: Uint8Array) {
    return open(
      { type: 6, keyId, sealed: vector(6, data).sealed },
      group,
      a.addr,
      key,
      listHash
    );
  }
  expect(read(vectors[0].data)?.type).toBe(6);
  for (let i = 0; i < 10000; i++) {
    const noise = new Uint8Array(randomBytes(i % 300));
    if (noise.length > 3) {
      noise[0] = 1;
      noise[1] = 1;
      noise[2] = 255;
    }
    if (read(noise) !== null) throw Error('Accepted invalid proposal');
  }
}, 30000);

it('binds the change vector to the old list and the members vector to the new key', async () => {
  const create = await created({ ...list, members: pair });
  const {
    listHash,
    keyId,
    note: { receiver: group },
  } = create;
  const { body, data } = changeVector;
  const fields = {
    type: 10 as const,
    keyId,
    sealed: seal({ ...body, listHash }, group, a.addr, key, nonce),
  };
  expect(encodeNote(fields)).toBe(vector(10, data).note);
  expect(open(fields, group, a.addr, key, listHash)).toEqual(body);
  expect(open(fields, group, a.addr, key, bytes(8))).toBeNull();
  const members = {
    type: 11 as const,
    ...envelope(group, list.members, bytes(10)),
    sealed: seal({ type: 11, list }, group, a.addr, bytes(10), nonce),
  };
  expect(encodeNote(members)).toBe(membersVector());
  expect(open(members, group, a.addr, bytes(10), null)).toMatchObject({
    type: 11,
    list,
  });
});
it('refuses broken change lengths, invalid text and 10,000 malformed bodies', async () => {
  const {
    listHash,
    keyId,
    note: { receiver: group },
  } = await created({ ...list, members: pair });
  const { body, data } = changeVector;
  const read = (raw: Uint8Array) =>
    open(
      { type: 10, keyId, sealed: vector(10, raw).sealed },
      group,
      a.addr,
      key,
      listHash
    );
  expect(read(data)).toEqual(body);
  const offset = 3 + body.proposal.txns[0].length + 64;
  for (const i of [
    0,
    1,
    2,
    offset,
    offset + 1,
    offset + 2,
    data.length - 5,
    data.length - 1,
  ]) {
    const bad = data.slice();
    bad[i] = 255;
    expect(read(bad)).toBeNull();
  }
  expect(
    read(concatBytes(data.slice(0, -5), Uint8Array.of(141), bytes(65, 141)))
  ).toBeNull();
  const bad = body.change.slice();
  bad[0] = 1;
  const fields = decodeNote(membersVector(bad));
  if (!fields || fields === 'unknown' || fields.type !== 11)
    throw Error('Missing envelope');
  expect(open(fields, group, a.addr, bytes(10), null)).toBeNull();
  for (let i = 0; i < 10000; i++) {
    const noise = new Uint8Array(randomBytes(i % 400));
    noise[0] = 1;
    noise[1] = 255;
    if (read(noise) !== null) throw Error('Accepted malformed change');
  }
}, 30000);
