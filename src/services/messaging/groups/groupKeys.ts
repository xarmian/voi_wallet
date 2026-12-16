import algosdk from 'algosdk';
import { hmac } from '@noble/hashes/hmac';
import { sha512, sha512_256 } from '@noble/hashes/sha2';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import nacl from 'tweetnacl';
import { assertUsableSecret } from '../chatKeys';
import { noteHeader } from './codec';
import type { OpenedKey } from './trust';
import {
  MAX_GROUP_TEXT_BYTES,
  MAX_NAME_BYTES,
  type GroupList,
  type ControlBody,
  type Envelope,
  type Plaintext,
  type ProposalNote,
} from './types';

const publicKey = (address: string) => algosdk.decodeAddress(address).publicKey;
const zeroNonce = new Uint8Array(24);
const wrapSalt = utf8ToBytes('voi-grp-v1-wrap');

export function commit(group: string, groupKey: Uint8Array) {
  assertUsableSecret(groupKey);
  return sha512_256
    .create()
    .update(utf8ToBytes('voi-grp-v1-commit'))
    .update(publicKey(group))
    .update(groupKey)
    .digest();
}

export function keyId(hash: Uint8Array) {
  if (hash.length !== 32) throw Error('Invalid commitment');
  return hash.slice(0, 16);
}

export function listHash(group: string, list: Uint8Array) {
  return sha512_256
    .create()
    .update(utf8ToBytes('voi-grp-v1-list'))
    .update(publicKey(group))
    .update(list)
    .digest();
}

type ContextFields = [group: string, sender: string, commitment: Uint8Array];

export function context(
  ...[type, group, sender, commitment, hash]:
    | [type: 1 | 11, ...ContextFields]
    | [
        type: 2 | 4 | 5 | ProposalNote['type'],
        ...ContextFields,
        listHash: Uint8Array,
      ]
) {
  if (commitment.length !== 32) throw Error('Invalid commitment');
  if (type !== 1 && type !== 11 && hash?.length !== 32)
    throw Error('Invalid list hash');
  return sha512_256(
    concatBytes(
      utf8ToBytes('voi-grp-v1-context'),
      noteHeader(type),
      publicKey(group),
      publicKey(sender),
      commitment,
      ...(type === 1 || type === 11 ? [] : [hash!])
    )
  );
}

function withWrapKey<T>(
  secret: Uint8Array,
  peer: Uint8Array,
  epk: Uint8Array,
  chatKey: Uint8Array,
  hash: Uint8Array,
  operation: (key: Uint8Array) => T
): T {
  assertUsableSecret(secret);
  if (hash.length !== 32) throw Error('Invalid commitment');
  const shared = nacl.scalarMult(secret, peer);
  let prk: Uint8Array | undefined;
  let block: Uint8Array | undefined;
  try {
    assertUsableSecret(shared);
    prk = hmac(sha512, wrapSalt, shared);
    block = hmac(
      sha512,
      prk,
      concatBytes(epk, chatKey, hash, Uint8Array.of(1))
    );
    return operation(block.subarray(0, 32));
  } finally {
    shared.fill(0);
    prk?.fill(0);
    block?.fill(0);
  }
}

export function wrap(
  ephemeralSecret: Uint8Array,
  chatKey: Uint8Array,
  hash: Uint8Array,
  groupKey: Uint8Array
) {
  assertUsableSecret(groupKey);
  return withWrapKey(
    ephemeralSecret,
    chatKey,
    nacl.scalarMult.base(ephemeralSecret),
    chatKey,
    hash,
    (k) => nacl.secretbox(groupKey, zeroNonce, k)
  );
}

export function unwrap(
  chatSecret: Uint8Array,
  epk: Uint8Array,
  hash: Uint8Array,
  wrapped: Uint8Array | readonly Uint8Array[]
): Uint8Array | null {
  const slots = wrapped instanceof Uint8Array ? [wrapped] : wrapped;
  try {
    return withWrapKey(
      chatSecret,
      epk,
      epk,
      nacl.scalarMult.base(chatSecret),
      hash,
      (k) => {
        // The list is encrypted, so try all slots with one key agreement.
        for (const slot of slots) {
          if (slot.length !== 48) continue;
          const key = nacl.secretbox.open(slot, zeroNonce, k);
          if (key) return key;
        }
        return null;
      }
    );
  } catch {
    return null;
  }
}

function shortText(text: string) {
  const bytes = utf8ToBytes(text);
  if (bytes.length > 140) throw Error('Text exceeds 140 bytes');
  return bytes;
}

export function proposalBytes(body: ProposalNote) {
  if (body.type !== 6 && body.type !== 10 && body.proposalId.length !== 32)
    throw Error('Invalid proposal ID');
  switch (body.type) {
    case 10:
    case 6: {
      const { window, txns, signatures, description } = body.proposal;
      if (
        (window !== 1 && window !== 2) ||
        (txns.length !== 1 && txns.length !== 2) ||
        signatures.length !== txns.length ||
        signatures.some((sig) => sig.length !== 64) ||
        txns.some((t) => !t.length || t.length > 65535)
      )
        throw Error('Invalid proposal');
      const text = shortText(description);
      if (body.type === 10) {
        if (txns.length !== 1 || !parseList(body.change))
          throw Error('Invalid change');
        const sized = (v: Uint8Array) =>
          concatBytes(Uint8Array.of(v.length >> 8, v.length), v);
        return concatBytes(
          Uint8Array.of(window),
          sized(txns[0]),
          signatures[0],
          sized(body.change),
          Uint8Array.of(text.length),
          text
        );
      }
      return concatBytes(
        Uint8Array.of(window, txns.length),
        ...txns.flatMap((tx) => [Uint8Array.of(tx.length >> 8, tx.length), tx]),
        ...signatures,
        Uint8Array.of(text.length),
        text
      );
    }
    case 7:
      if (
        (body.signatures.length !== 1 && body.signatures.length !== 2) ||
        body.signatures.some((sig) => sig.length !== 64)
      )
        throw Error('Invalid approval');
      return concatBytes(body.proposalId, ...body.signatures);
    case 8:
      return concatBytes(body.proposalId, shortText(body.reason));
    case 9:
      return body.proposalId;
    default:
      throw Error('Invalid proposal note');
  }
}

export function listBytes(list: GroupList) {
  const { name, threshold, members } = list;
  const encoded = utf8ToBytes(name);
  if (
    !encoded.length ||
    encoded.length > MAX_NAME_BYTES ||
    members.some((m) => m.chatKey.length !== 32)
  )
    throw Error('Invalid group list');
  return concatBytes(
    Uint8Array.of(encoded.length),
    encoded,
    Uint8Array.of(threshold),
    ...members.flatMap((m) => [
      publicKey(m.account),
      publicKey(m.signer),
      m.chatKey,
    ])
  );
}
function controlBytes(body: ControlBody) {
  switch (body.type) {
    case 1:
      return listBytes(body.list);
    case 11:
      return body.raw ?? listBytes(body.list);
    case 2:
      if (body.listId.length !== 16 || body.keys.some((k) => k.length !== 32))
        throw Error('Invalid group keys');
      return concatBytes(body.listId, ...body.keys);
    case 4:
      return new Uint8Array();
    default:
      return proposalBytes(body);
  }
}

export function seal(
  body: ControlBody,
  group: string,
  sender: string,
  groupKey: Uint8Array,
  nonce: Uint8Array
) {
  const commitment = commit(group, groupKey);
  const digest =
    body.type === 1 || body.type === 11
      ? context(body.type, group, sender, commitment)
      : context(body.type, group, sender, commitment, body.listHash);
  const plain = concatBytes(digest, controlBytes(body));
  return concatBytes(nonce, nacl.secretbox(plain, nonce, groupKey));
}

export function parseList(data: Uint8Array): GroupList | null {
  try {
    const count = (data.length - 2 - data[0]) / 96;
    if (!Number.isInteger(count) || count < 2 || count > 16) return null;
    const decode = (v: Uint8Array) =>
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(v);
    const size = data[0];
    if (!size || size > MAX_NAME_BYTES || data.length !== 2 + size + count * 96)
      return null;
    const name = decode(data.subarray(1, 1 + size));
    const members = Array.from({ length: count }, (_, i) => {
      const offset = 2 + size + i * 96;
      return {
        account: algosdk.encodeAddress(data.slice(offset, offset + 32)),
        signer: algosdk.encodeAddress(data.slice(offset + 32, offset + 64)),
        chatKey: data.slice(offset + 64, offset + 96),
      };
    });
    return { name, threshold: data[1 + size], members };
  } catch {
    return null;
  }
}
function readBody(
  note: Exclude<Envelope, { type: 3 }>,
  data: Uint8Array,
  group: string
): Plaintext | null {
  const decode = (bytes: Uint8Array) =>
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  switch (note.type) {
    case 11:
    case 1: {
      const list = parseList(data);
      if (!list || list.members.length !== note.wraps.length) return null;
      return {
        type: note.type,
        list,
        raw: data.slice(),
        listHash: listHash(group, data),
      };
    }
    case 10: {
      const window = data[0];
      const length = data[1] * 256 + data[2],
        end = 3 + length,
        offset = end + 64;
      if (
        (window !== 1 && window !== 2) ||
        !length ||
        offset + 2 >= data.length
      )
        return null;
      const size = data[offset] * 256 + data[offset + 1],
        last = offset + 2 + size;
      if (
        last >= data.length ||
        data[last] > 140 ||
        last + 1 + data[last] !== data.length
      )
        return null;
      const change = data.slice(offset + 2, last);
      if (!parseList(change)) return null;
      return {
        type: 10,
        change,
        proposal: {
          window,
          txns: [data.slice(3, end)],
          signatures: [data.slice(end, offset)],
          description: decode(data.subarray(last + 1)),
        },
      };
    }
    case 2:
      if (data.length !== 16 + 32 * note.wraps.length) return null;
      return {
        type: 2,
        listId: data.slice(0, 16),
        keys: note.wraps.map((_, i) => data.slice(16 + 32 * i, 48 + 32 * i)),
      };
    case 4:
      return data.length === 0 ? { type: 4 } : null;
    case 6: {
      const window = data[0],
        count = data[1];
      if ((window !== 1 && window !== 2) || (count !== 1 && count !== 2))
        return null;
      const txns: Uint8Array[] = [];
      let offset = 2;
      for (let i = 0; i < count; i++) {
        if (offset + 2 > data.length) return null;
        const length = data[offset] * 256 + data[offset + 1];
        offset += 2;
        if (!length || offset + length > data.length) return null;
        txns.push(data.slice(offset, offset + length));
        offset += length;
      }
      const end = offset + count * 64;
      if (
        end >= data.length ||
        data[end] > 140 ||
        end + 1 + data[end] !== data.length
      )
        return null;
      const signatures = txns.map((_, i) =>
        data.slice(offset + i * 64, offset + (i + 1) * 64)
      );
      return {
        type: 6,
        proposal: {
          window,
          txns,
          signatures,
          description: decode(data.subarray(end + 1)),
        },
      };
    }
    case 7:
      if (data.length !== 96 && data.length !== 160) return null;
      return {
        type: 7,
        proposalId: data.slice(0, 32),
        signatures:
          data.length === 96
            ? [data.slice(32)]
            : [data.slice(32, 96), data.slice(96)],
      };
    case 8:
      if (data.length < 32 || data.length > 172) return null;
      return {
        type: 8,
        proposalId: data.slice(0, 32),
        reason: decode(data.subarray(32)),
      };
    case 9:
      return data.length === 32 ? { type: 9, proposalId: data.slice() } : null;
    case 5: {
      const start = data[0] & 1 ? 33 : 1;
      if (data.length < start || data.length > start + MAX_GROUP_TEXT_BYTES)
        return null;
      return { type: 5, text: decode(data.subarray(start)) };
    }
  }
}

export function open(
  note: Exclude<Envelope, { type: 3 }>,
  group: string,
  sender: string,
  key: Uint8Array | OpenedKey,
  listDigest: Uint8Array | null
): Plaintext | { type: 'message-context' } | null {
  let plain: Uint8Array | null = null;
  try {
    const raw = key instanceof Uint8Array;
    const groupKey = raw ? key : key.groupKey;
    assertUsableSecret(groupKey);
    const hash = raw ? commit(group, groupKey) : key.commit;
    if ('commit' in note) {
      if (!nacl.verify(hash, note.commit)) return null;
    } else if (!nacl.verify(raw ? keyId(hash) : key.keyId, note.keyId)) {
      return null;
    }
    const commitment = 'commit' in note ? note.commit : hash;
    plain = nacl.secretbox.open(
      note.sealed.subarray(24),
      note.sealed.subarray(0, 24),
      groupKey
    );
    const expected =
      note.type === 1 || note.type === 11
        ? context(note.type, group, sender, commitment)
        : listDigest &&
          context(note.type, group, sender, commitment, listDigest);
    if (!expected) return null;
    if (!plain || !nacl.verify(plain.subarray(0, 32), expected))
      return note.type === 5 ? { type: 'message-context' } : null;
    return readBody(note, plain.subarray(32), group);
  } catch {
    return null;
  } finally {
    plain?.fill(0);
  }
}
