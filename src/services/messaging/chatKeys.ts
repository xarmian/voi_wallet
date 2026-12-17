/**
 * Chat keys derived from an account's current auth key.
 *
 * Pure crypto: nothing here reads a stored key or the network. Secrets passed
 * in belong to the caller, who zeroes them. Every secret made here on the way
 * to a result is zeroed, also when a step fails.
 */

import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha2';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import type { ChatKeyPosition, ChatKeyRecords } from './chatKeyRecords';
import { decryptMessageV2, generateNonce } from './crypto';
import type { EncryptedMessagePayloadV2 } from './types';

const HKDF_SALT = 'voi-chat-v3';
const PREVIOUS_INFO = 'voi-chat-v3-prev';
const SECRET_BYTES = 32;

/** The kind of auth key a chat key is derived from. */
export type ChatKeyScheme = 'ed25519' | 'falcon1024';
export const LEDGER_CHAT_METHOD = 'ledger-auth-v1';
export type ChatKeyMethod = ChatKeyScheme | typeof LEDGER_CHAT_METHOD;

export function isWeakChatKey(publicKey: Uint8Array): boolean {
  // X25519 clamps this fixed scalar to 2^254, killing all small-order points.
  return !nacl.scalarMult(new Uint8Array(32), publicKey).some(Boolean);
}

/** One X25519 chat key. `pk` is the public key in base64. */
export interface RingKey {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
  pk: string;
}

/** Every chat key this device can use to read an account's messages. */
export interface KeyRing {
  accountAddress: string;
  authAddress: string;
  scheme: ChatKeyScheme;
  current: RingKey;
  previous: readonly RingKey[];
  /** The public key of the old signature-derived key, if it is in the ring. */
  signaturePk?: string;
  /** The records were read in full and all that can be recovered here was. */
  complete: boolean;
  /** The public keys the account has registered. */
  registered: ReadonlySet<string>;
  /** The secrets were zeroed. A failure to decrypt then means nothing. */
  readonly revoked: boolean;
}

/** Whether `a` comes before `b` on chain. */
export function isEarlier(a: ChatKeyPosition, b: ChatKeyPosition): boolean {
  return a.round === b.round ? a.intra < b.intra : a.round < b.round;
}

/**
 * Throws on zeros too: a lock zeroes secrets in place, and a key made from
 * zeros is public.
 */
export function assertUsableSecret(secret: Uint8Array): void {
  if (secret.length !== SECRET_BYTES || secret.every((byte) => byte === 0))
    throw new Error('Not a usable 32-byte secret');
}

/**
 * HKDF-SHA512 (RFC 5869) with a 32-byte output, which is one expand block. It
 * is written with HMAC because the library's own HKDF leaves a copy of the
 * output in memory.
 */
function hkdfRaw(secret: Uint8Array, info: string): Uint8Array {
  let prk: Uint8Array | undefined;
  let block: Uint8Array | undefined;
  try {
    prk = hmac(sha512, utf8ToBytes(HKDF_SALT), secret);
    block = hmac(sha512, prk, concatBytes(utf8ToBytes(info), Uint8Array.of(1)));
    return block.slice(0, SECRET_BYTES);
  } finally {
    prk?.fill(0);
    block?.fill(0);
  }
}

function hkdf(secret: Uint8Array, info: string): Uint8Array {
  assertUsableSecret(secret);
  return hkdfRaw(secret, info);
}

function clamp(secretKey: Uint8Array): void {
  // X25519 clamping (RFC 7748)
  secretKey[0] &= 248;
  secretKey[31] &= 127;
  secretKey[31] |= 64;
}

/** Takes over `secretKey`: it is zeroed if the public key can't be computed. */
function toRingKey(secretKey: Uint8Array): RingKey {
  try {
    const publicKey = nacl.scalarMult.base(secretKey);
    return { secretKey, publicKey, pk: encodeBase64(publicKey) };
  } catch (error) {
    secretKey.fill(0);
    throw error;
  }
}

/**
 * Derive an account's chat key.
 *
 * @param secret32 - The 32-byte seed (ed25519) or entropy (falcon1024) of the
 *   account's current auth key. The caller zeroes it.
 * @param account - The account the key is for, which may not be the address
 *   the auth key belongs to
 */
export function deriveChatKey(
  secret32: Uint8Array,
  scheme: ChatKeyScheme,
  account: string
): RingKey {
  const secretKey = hkdf(secret32, `${scheme}:${account}`);
  clamp(secretKey);
  return toRingKey(secretKey);
}

export const ringKeyFromSecret = toRingKey;

/** The caller owns the signature and must zero it after use. */
export function deriveLedgerChatKey(
  signature: Uint8Array,
  account: string
): RingKey {
  if (signature.length !== 64 || !signature.some(Boolean))
    throw Error('Not a usable 64-byte signature');
  const secretKey = hkdfRaw(signature, `${LEDGER_CHAT_METHOD}:${account}`);
  clamp(secretKey);
  return toRingKey(secretKey);
}

/** Seal the previous chat secret so that only the next one opens it. */
export async function sealPrevious(
  prev: Uint8Array,
  next: Uint8Array
): Promise<{ n: string; c: string }> {
  const nonce = await generateNonce();
  // Checked after the wait, because a lock can zero either one during it.
  assertUsableSecret(prev);
  const key = hkdf(next, PREVIOUS_INFO);
  try {
    const sealed = nacl.secretbox(prev, nonce, key);
    return { n: encodeBase64(nonce), c: encodeBase64(sealed) };
  } finally {
    key.fill(0);
  }
}

/** The secret sealed by `sealPrevious`, or null if it can't be opened. */
export function openPrevious(
  p: { n: string; c: string },
  secret: Uint8Array
): Uint8Array | null {
  let key: Uint8Array | undefined;
  let opened: Uint8Array | null = null;
  try {
    key = hkdf(secret, PREVIOUS_INFO);
    opened = nacl.secretbox.open(decodeBase64(p.c), decodeBase64(p.n), key);
    if (opened) assertUsableSecret(opened);
    return opened;
  } catch {
    opened?.fill(0);
    return null;
  } finally {
    key?.fill(0);
  }
}

/**
 * The earlier chat keys that `known` leads to, through the previous secrets
 * the account's records carry. A key counts only if the account registered it
 * before the record that carries it. Returns only keys not in `known`.
 */
export function recoverPrevious(
  known: readonly RingKey[],
  records: ChatKeyRecords
): RingKey[] {
  const recovered: RingKey[] = [];
  // Records can lead back to a key already seen, so each is followed once.
  const seen = new Set(known.map(({ pk }) => pk));
  const toFollow = [...known];
  try {
    for (let key = toFollow.pop(); key; key = toFollow.pop()) {
      for (const record of records.v3) {
        if (record.pk !== key.pk || !record.prev) continue;
        const secret = openPrevious(record.prev, key.secretKey);
        if (!secret) continue;
        const previous = toRingKey(secret);
        const registered = records.v1.some(
          (v1) => v1.pk === previous.pk && isEarlier(v1, record)
        );
        if (!registered || seen.has(previous.pk)) {
          secret.fill(0);
          continue;
        }
        seen.add(previous.pk);
        recovered.push(previous);
        toFollow.push(previous);
      }
    }
    return recovered;
  } catch (error) {
    for (const { secretKey } of recovered) secretKey.fill(0);
    throw error;
  }
}

/**
 * Decrypt a message with any key in the ring. Null means that none opened it,
 * which says nothing about the message if the ring is revoked.
 */
export function decryptWithRing(
  p: EncryptedMessagePayloadV2,
  ring: KeyRing
): string | null {
  if (ring.revoked) return null;
  for (const { secretKey, publicKey } of [ring.current, ...ring.previous]) {
    try {
      return decryptMessageV2(p, secretKey, publicKey);
    } catch {
      // Not this key.
    }
  }
  return null;
}
