/**
 * Unit tests for src/utils/ed25519.ts.
 *
 * The signatures here are real: forgeries are found by search and checked
 * against tweetnacl itself, so each one is a signature the raw library accepts.
 */

import nacl from 'tweetnacl';

import {
  SMALL_ORDER_KEYS,
  SMALL_ORDER_Y,
  forgeSignature,
} from '@/__tests__/fixtures/smallOrderKeys';
import { isSmallOrderPublicKey, verifyEd25519 } from '../ed25519';

const keyPair = (seedByte: number): nacl.SignKeyPair =>
  nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seedByte));

describe('isSmallOrderPublicKey', () => {
  it('lists 14 distinct encodings', () => {
    const distinct = new Set(
      SMALL_ORDER_KEYS.map(([, key]) => Buffer.from(key).toString('hex'))
    );
    expect(distinct.size).toBe(14);
  });

  it.each(SMALL_ORDER_KEYS)('is true for %s', (_name, key) => {
    expect(isSmallOrderPublicKey(key)).toBe(true);
  });

  it('is false for real keys', () => {
    for (let seedByte = 1; seedByte <= 20; seedByte++) {
      expect(isSmallOrderPublicKey(keyPair(seedByte).publicKey)).toBe(false);
    }
  });

  it('is false for a key one bit away from a listed encoding', () => {
    const listed = new Set(SMALL_ORDER_Y.map(([, hex]) => hex));
    let neighborsThatAreListed = 0;
    for (const hex of listed) {
      // Every bit except the sign bit, which does not change the answer.
      for (let bit = 0; bit < 255; bit++) {
        const key = new Uint8Array(Buffer.from(hex, 'hex'));
        key[bit >> 3] ^= 1 << (bit & 7);
        if (listed.has(Buffer.from(key).toString('hex'))) {
          neighborsThatAreListed++;
          continue;
        }
        expect(isSmallOrderPublicKey(key)).toBe(false);
      }
    }
    // 0 and 1, p - 1 and p, p - 1 and p + 1, each counted from both sides.
    expect(neighborsThatAreListed).toBe(6);
  });

  it('is false for a key that is not 32 bytes', () => {
    expect(isSmallOrderPublicKey(new Uint8Array(0))).toBe(false);
    expect(isSmallOrderPublicKey(new Uint8Array(31))).toBe(false);
    expect(isSmallOrderPublicKey(new Uint8Array(33))).toBe(false);
  });

  it('does not change the key it is given', () => {
    const key = SMALL_ORDER_KEYS[1][1].slice();
    isSmallOrderPublicKey(key);
    expect(key[31]).toBe(0x80);
  });
});

describe('verifyEd25519', () => {
  const message = new Uint8Array([1, 2, 3, 4]);
  const { publicKey, secretKey } = keyPair(1);
  const signature = nacl.sign.detached(message, secretKey);

  it.each(SMALL_ORDER_KEYS)('refuses a forgery for %s', (_name, key) => {
    const messageFor = (n: number) => new Uint8Array(40).fill(n);
    const forged = forgeSignature(messageFor, key);
    const forgedMessage = messageFor(forged.n);
    expect(
      nacl.sign.detached.verify(forgedMessage, forged.signature, key)
    ).toBe(true);

    expect(verifyEd25519(forgedMessage, forged.signature, key)).toBe(false);
  });

  it('accepts a real signature', () => {
    expect(verifyEd25519(message, signature, publicKey)).toBe(true);
  });

  it('refuses a tampered signature or message', () => {
    const badSignature = signature.slice();
    badSignature[0] ^= 1;
    expect(verifyEd25519(message, badSignature, publicKey)).toBe(false);
    expect(
      verifyEd25519(new Uint8Array([1, 2, 3, 5]), signature, publicKey)
    ).toBe(false);
  });

  it('is false, without throwing, for a wrong-length key or signature', () => {
    expect(verifyEd25519(message, signature, publicKey.slice(0, 31))).toBe(
      false
    );
    expect(verifyEd25519(message, signature, new Uint8Array(33))).toBe(false);
    expect(verifyEd25519(message, signature.slice(0, 63), publicKey)).toBe(
      false
    );
    expect(verifyEd25519(message, new Uint8Array(0), publicKey)).toBe(false);
  });
});
