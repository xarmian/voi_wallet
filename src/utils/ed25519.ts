/**
 * Ed25519 verification that refuses small-order public keys.
 *
 * `nacl.sign.detached.verify` accepts signatures for these keys that anyone can
 * make without a secret key, so use `verifyEd25519` instead of calling it.
 * algosdk's multisig and logic-sig checks call it too; refuse a small-order
 * signer with `isSmallOrderPublicKey` before relying on them.
 */

import nacl from 'tweetnacl';

/**
 * Every y encoding that decodes to a small-order point, as little-endian hex
 * with the sign bit clear. The last two are non-canonical forms of 0 and 1.
 */
const SMALL_ORDER_Y = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000', // 0
  '0100000000000000000000000000000000000000000000000000000000000000', // 1
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', // order 8
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', // order 8
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', // p - 1
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', // p
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', // p + 1
]);

/**
 * Whether a public key is one of the 14 encodings of a small-order point: the
 * 7 y values above, each with the sign bit clear or set.
 */
export function isSmallOrderPublicKey(publicKey: Uint8Array): boolean {
  if (publicKey.length !== 32) {
    return false;
  }
  let y = '';
  for (let i = 0; i < 32; i++) {
    const byte = i === 31 ? publicKey[i] & 0x7f : publicKey[i];
    y += byte.toString(16).padStart(2, '0');
  }
  return SMALL_ORDER_Y.has(y);
}

/**
 * Verify a detached Ed25519 signature. Never throws: wrong-length input is
 * reported as a failed check.
 */
export function verifyEd25519(
  message: Uint8Array,
  signature: Uint8Array,
  publicKey: Uint8Array
): boolean {
  try {
    // A small-order R is not refused, because the network's verifier accepts it.
    return (
      !isSmallOrderPublicKey(publicKey) &&
      nacl.sign.detached.verify(message, signature, publicKey)
    );
  } catch {
    return false;
  }
}
