import algosdk from 'algosdk';
import { AccountType } from '@/types/wallet';
import {
  FALCON_ENTROPY_BYTES,
  falconEntropyControls,
  isFalconAvailable,
} from '@/services/secure/falcon/falconKeys';

/**
 * TASK-421 (b) U2: the address a 64-byte Algorand secret key actually controls,
 * derived from its SEED (the first 32 bytes), which is also what the recovery
 * phrase encodes. Checking only the appended public half is not enough: a
 * buffer of A's seed followed by B's public key would pass for B and reveal A's
 * phrase. Returns null for a key of the wrong length. The re-derived key copy
 * is wiped before returning.
 */
export function seedDerivedAddress(secretKey: Uint8Array): string | null {
  if (secretKey.length !== 64) return null;
  const derived = algosdk.mnemonicToSecretKey(
    algosdk.secretKeyToMnemonic(secretKey)
  );
  try {
    return derived.addr.toString();
  } finally {
    derived.sk.fill(0);
  }
}

/** True only if the key's seed AND its appended public half are `address`'s. */
export function keyBelongsToAddress(
  secretKey: Uint8Array,
  address: string
): boolean {
  if (secretKey.length !== 64) return false;
  return (
    seedDerivedAddress(secretKey) === address &&
    algosdk.encodeAddress(secretKey.slice(32, 64)) === address
  );
}

/**
 * What a record's secret slot is expected to hold, decided by the RECORD'S
 * type, never by the stored key's length: a post-quantum record holds 32 bytes
 * of Falcon entropy, every other type a 64-byte ed25519 key.
 */
export type StoredKeyKind = 'ed25519' | 'falcon';

export function keyKindOf(type: AccountType | string): StoredKeyKind {
  return type === AccountType.FALCON ? 'falcon' : 'ed25519';
}

/**
 * Whether a key read from a slot of `kind` controls `address`:
 *  - 'match': it is the expected length for its kind and derives `address`;
 *  - 'other': it is the expected length and derives another address;
 *  - 'unreadable': anything else. A key of the wrong length for its kind, an
 *    unknown kind, and a Falcon key while Falcon is unavailable all land here,
 *    so a 32-byte value in an ed25519 slot is never read as Falcon entropy and
 *    a 64-byte value in a Falcon slot is never read as an ed25519 key.
 * It never logs and never throws.
 */
export function storedKeyVerdict(
  kind: StoredKeyKind,
  key: Uint8Array,
  address: string
): 'match' | 'other' | 'unreadable' {
  if (kind === 'ed25519') {
    if (!(key instanceof Uint8Array) || key.length !== 64) return 'unreadable';
    return keyBelongsToAddress(key, address) ? 'match' : 'other';
  }
  if (kind === 'falcon') {
    if (
      !(key instanceof Uint8Array) ||
      key.length !== FALCON_ENTROPY_BYTES ||
      !isFalconAvailable()
    )
      return 'unreadable';
    try {
      return falconEntropyControls(key, address) ? 'match' : 'other';
    } catch {
      // Falcon became unavailable, or the native module failed: unknown is
      // never "does not control".
      return 'unreadable';
    }
  }
  return 'unreadable';
}
