import algosdk from 'algosdk';
import { hmac } from '@noble/hashes/hmac';
import { sha512, sha512_256 } from '@noble/hashes/sha2';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import nacl from 'tweetnacl';
import { assertUsableSecret } from '../chatKeys';
import {
  MAX_GROUP_TEXT_BYTES,
  MAX_NAME_BYTES,
  type ControlBody,
  type Envelope,
  type Plaintext,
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

export function context(
  type: 1 | 2 | 4 | 5,
  group: string,
  sender: string,
  id: Uint8Array
) {
  if (id.length !== 16) throw Error('Invalid key ID');
  return sha512_256(
    concatBytes(
      utf8ToBytes('voi-grp-v1-context'),
      Uint8Array.of(type),
      publicKey(group),
      publicKey(sender),
      id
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

function controlBytes(body: ControlBody) {
  switch (body.type) {
    case 1: {
      const { name, threshold, members } = body.list;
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
    case 2:
      if (body.listId.length !== 16 || body.keys.some((k) => k.length !== 32))
        throw Error('Invalid group keys');
      return concatBytes(body.listId, ...body.keys);
    case 4:
      return new Uint8Array();
    default:
      throw Error('Invalid control note');
  }
}

export function seal(
  body: ControlBody,
  group: string,
  sender: string,
  groupKey: Uint8Array,
  nonce: Uint8Array
) {
  const digest = context(
    body.type,
    group,
    sender,
    keyId(commit(group, groupKey))
  );
  const plain = concatBytes(digest, controlBytes(body));
  return concatBytes(nonce, nacl.secretbox(plain, nonce, groupKey));
}

function readBody(
  note: Exclude<Envelope, { type: 3 }>,
  data: Uint8Array
): Plaintext | null {
  const decode = (bytes: Uint8Array) =>
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  switch (note.type) {
    case 1: {
      const size = data[0];
      if (
        !size ||
        size > MAX_NAME_BYTES ||
        data.length !== 2 + size + note.wraps.length * 96
      )
        return null;
      const name = decode(data.subarray(1, 1 + size));
      const members = note.wraps.map((_, i) => {
        const offset = 2 + size + i * 96;
        return {
          account: algosdk.encodeAddress(data.slice(offset, offset + 32)),
          signer: algosdk.encodeAddress(data.slice(offset + 32, offset + 64)),
          chatKey: data.slice(offset + 64, offset + 96),
        };
      });
      return { type: 1, list: { name, threshold: data[1 + size], members } };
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
  groupKey: Uint8Array
): Plaintext | null {
  let plain: Uint8Array | null = null;
  try {
    const hash = commit(group, groupKey);
    const id = keyId(hash);
    if (
      'commit' in note
        ? !nacl.verify(hash, note.commit)
        : !nacl.verify(id, note.keyId)
    )
      return null;
    plain = nacl.secretbox.open(
      note.sealed.subarray(24),
      note.sealed.subarray(0, 24),
      groupKey
    );
    if (
      !plain ||
      !nacl.verify(plain.subarray(0, 32), context(note.type, group, sender, id))
    )
      return null;
    return readBody(note, plain.subarray(32));
  } catch {
    return null;
  } finally {
    plain?.fill(0);
  }
}
