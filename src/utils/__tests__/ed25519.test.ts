/**
 * Unit tests for src/utils/ed25519.ts.
 *
 * The signatures here are real: forgeries are found by search and checked
 * against tweetnacl itself, so each one is a signature the raw library accepts.
 */

import nacl from 'tweetnacl';

import { isSmallOrderPublicKey, verifyEd25519 } from '../ed25519';

/** The 7 small-order y encodings (sign bit clear), little-endian hex. */
const SMALL_ORDER_Y: [string, string][] = [
  ['0', '0000000000000000000000000000000000000000000000000000000000000000'],
  ['1', '0100000000000000000000000000000000000000000000000000000000000000'],
  [
    'order 8, first',
    '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  ],
  [
    'order 8, second',
    'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  ],
  ['p - 1', 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'],
  [
    'p (non-canonical 0)',
    'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  ],
  [
    'p + 1 (non-canonical 1)',
    'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  ],
];

const SMALL_ORDER_KEYS = SMALL_ORDER_Y.flatMap(([name, hex]) =>
  [0, 0x80].map((sign): [string, Uint8Array] => {
    const key = new Uint8Array(Buffer.from(hex, 'hex'));
    key[31] |= sign;
    return [`y = ${name}, sign bit ${sign ? 'set' : 'clear'}`, key];
  })
);

/** Find a message and signature tweetnacl accepts for `key`, with no secret key. */
function forge(key: Uint8Array): {
  message: Uint8Array;
  signature: Uint8Array;
} {
  for (let n = 0; n < 100; n++) {
    const message = new Uint8Array(40).fill(n);
    for (const [, r] of SMALL_ORDER_KEYS) {
      const signature = new Uint8Array(64); // S = 0
      signature.set(r);
      if (nacl.sign.detached.verify(message, signature, key)) {
        return { message, signature };
      }
    }
  }
  throw new Error('test setup: no forgery found within the search bound');
}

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
    const forged = forge(key);
    expect(
      nacl.sign.detached.verify(forged.message, forged.signature, key)
    ).toBe(true);

    expect(verifyEd25519(forged.message, forged.signature, key)).toBe(false);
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
