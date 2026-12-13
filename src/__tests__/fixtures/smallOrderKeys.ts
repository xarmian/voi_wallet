/**
 * Small-order Ed25519 public keys, and forged signatures for them.
 *
 * With no secret key, anyone can make a signature that tweetnacl accepts for
 * one of these keys. The forgeries here are found by search and checked against
 * tweetnacl itself.
 */

import algosdk from 'algosdk';
import nacl from 'tweetnacl';

/** The 7 small-order y encodings (sign bit clear), little-endian hex. */
export const SMALL_ORDER_Y: [name: string, hex: string][] = [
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

/** All 14 encodings: each y with the sign bit clear, then set. */
export const SMALL_ORDER_KEYS = SMALL_ORDER_Y.flatMap(([name, hex]) =>
  [0, 0x80].map((sign): [name: string, key: Uint8Array] => {
    const key = new Uint8Array(Buffer.from(hex, 'hex'));
    key[31] |= sign;
    return [`y = ${name}, sign bit ${sign ? 'set' : 'clear'}`, key];
  })
);

/** A point of order 8; unlike the all-zero key, algosdk encodes it in full. */
export const SMALL_ORDER_KEY = SMALL_ORDER_KEYS[4][1];
export const SMALL_ORDER_ADDR = algosdk.encodeAddress(SMALL_ORDER_KEY);

/**
 * Vary the message through `messageFor(n)` until tweetnacl accepts a signature
 * made of a small-order R and S = 0 for `key`.
 */
export function forgeSignature(
  messageFor: (n: number) => Uint8Array,
  key: Uint8Array = SMALL_ORDER_KEY
): { n: number; signature: Uint8Array } {
  for (let n = 0; n < 100; n++) {
    const message = messageFor(n);
    // Not the all-zero R: algosdk drops an all-zero signature when encoding.
    for (const [, r] of SMALL_ORDER_KEYS.slice(1)) {
      const signature = new Uint8Array(64);
      signature.set(r);
      if (nacl.sign.detached.verify(message, signature, key)) {
        return { n, signature };
      }
    }
  }
  throw new Error('test setup: no forgery found within the search bound');
}
