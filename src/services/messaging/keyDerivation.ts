/**
 * Key Derivation Service for Signature-Based Messaging Encryption
 *
 * This module derives X25519 messaging keypairs from Ed25519 signatures.
 * The key insight is that Ed25519 signatures are deterministic (RFC 8032),
 * so signing a fixed challenge message always produces the same signature,
 * which can be used to derive a stable keypair.
 *
 * Benefits:
 * - Private key is never directly used in ECDH operations
 * - Compatible with hardware wallets (Ledger) that only expose signing
 * - Deterministic: same keypair derived every session
 */

import nacl from 'tweetnacl';
import { encodeBase64 } from 'tweetnacl-util';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  createMessagingChallenge,
  KDF_DOMAIN_DECRYPTION_KEY,
  MESSAGING_KEY_CACHE_TTL_MS,
  MessagingKeyPair,
} from './types';
import type { ChatKeyRecords } from './chatKeyRecords';
import type { ChatKeyScheme, KeyRing, RingKey } from './chatKeys';

/**
 * Type for a function that signs arbitrary bytes.
 * For software wallets: uses nacl.sign.detached directly
 * For Ledger wallets: calls the hardware wallet to sign
 */
export type SignFunction = (message: Uint8Array) => Promise<Uint8Array>;

/**
 * Cache a freshly derived messaging keypair — UNLESS the app is locked (Codex
 * P1-E race fix). A derivation can START while unlocked and RESOLVE after a lock
 * (its `getPrivateKey` scrypt straddled the lock, or the poll raced the lock),
 * and repopulating the ~30 min cache then would let a locked device keep
 * decrypting messages. When locked, the freshly derived secret is zeroed and the
 * cache is left untouched; the returned keypair carries a zeroed secret and is
 * therefore unusable while locked. When unlocked, this replaces any stale entry
 * and caches the new keypair. This guards ALL derive paths (poll and direct
 * thread-fetch) at the single point where the cache is written.
 */
function cacheKeyPairUnlessLocked(
  accountAddress: string,
  keyPair: MessagingKeyPair
): MessagingKeyPair {
  if (!AppLockSignal.isUnlocked()) {
    keyPair.secretKey.fill(0);
    return keyPair;
  }
  // Clear old cache entry if exists, then cache the new keypair.
  dropKeyPair(accountAddress);
  keyCache.set(accountAddress, keyPair);
  return keyPair;
}

/**
 * In-memory cache for derived messaging keypairs.
 * Keyed by account address.
 */
const keyCache = new Map<string, MessagingKeyPair>();

/** The keys behind an account's ring, held for reading its messages. */
export interface HeldRing {
  readonly accountAddress: string;
  readonly authAddress: string;
  readonly scheme: ChatKeyScheme;
  readonly current: RingKey;
  /** From the account's own ed25519 key, when this device has it. */
  readonly signatureKey?: RingKey;
  /** From the account's records: carried in one, or from its auth key. */
  readonly recovered: RingKey[];
  registered: ReadonlySet<string>;
  complete: boolean;
  /** The account's own key is here but couldn't be read. */
  readonly isOwnKeyUnread: boolean;
  /** When to read the records again. */
  readRecordsAt: number;
  /**
   * A read of the records under way. Never rejects. It gives the records if
   * the ring is complete with them.
   */
  recordsRead?: Promise<ChatKeyRecords | undefined>;
  readonly expiresAt: number;
  revoked: boolean;
}

/** One ring per account: a rekey replaces it. */
const heldRings = new Map<string, HeldRing>();

/** Moves on with every clear, so a ring begun before one is not kept. */
let clears = 0;
export const keyCacheClears = () => clears;

/** Every key in a ring. */
export function keysOf(held: HeldRing): RingKey[] {
  const { current, recovered, signatureKey } = held;
  return [current, ...recovered, ...(signatureKey ? [signatureKey] : [])];
}

/** Zero a ring's secrets in place, also for a fetch still using them. */
function revokeRing(held: HeldRing): void {
  held.revoked = true;
  for (const { secretKey } of keysOf(held)) secretKey.fill(0);
}

function dropRing(accountAddress: string): void {
  const held = heldRings.get(accountAddress);
  if (!held) return;
  heldRings.delete(accountAddress);
  revokeRing(held);
}

/**
 * The ring held for an account, if any. One that has expired, or that came
 * from another auth key than `authAddress`, is revoked instead.
 */
export function getHeldRing(
  accountAddress: string,
  authAddress?: string
): HeldRing | undefined {
  const held = heldRings.get(accountAddress);
  if (!held) return undefined;
  const isRekeyed = !!authAddress && held.authAddress !== authAddress;
  if (!isRekeyed && Date.now() < held.expiresAt) return held;
  dropRing(accountAddress);
  return undefined;
}

/**
 * Hold a new ring, and return the one to use. It comes back revoked if the app
 * is locked, or if the cache was cleared since `since` (a `keyCacheClears`
 * value read before the first key was).
 */
export function holdRing(held: HeldRing, since: number): HeldRing {
  if (!AppLockSignal.isUnlocked() || clears !== since) {
    revokeRing(held);
    return held;
  }
  // Another call may have finished first, and its ring may be in use.
  const existing = getHeldRing(held.accountAddress, held.authAddress);
  if (existing) {
    revokeRing(held);
    return existing;
  }
  heldRings.set(held.accountAddress, held);
  return held;
}

/**
 * The ring as it is now. Only `revoked` changes afterwards, so `complete`
 * stays true to the keys a message was tried with.
 */
export function ringOf(held: HeldRing, complete = held.complete): KeyRing {
  const { accountAddress, authAddress, scheme, registered } = held;
  const [current, ...previous] = keysOf(held);
  return {
    accountAddress,
    authAddress,
    scheme,
    current,
    previous,
    signaturePk: held.signatureKey?.pk,
    complete,
    registered,
    get revoked() {
      return held.revoked;
    },
  };
}

/**
 * Derive an X25519 keypair from a signature.
 *
 * The signature is hashed with domain separation to produce a 32-byte
 * X25519 secret key. The public key is computed from the secret.
 *
 * @param signature - 64-byte Ed25519 signature
 * @returns X25519 keypair (32-byte secret, 32-byte public)
 */
function deriveKeyPairFromSignature(signature: Uint8Array): {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
} {
  if (signature.length !== 64) {
    throw new Error(
      `Invalid signature length: expected 64 bytes, got ${signature.length}`
    );
  }

  // Create KDF input with domain separation
  const domainBytes = new TextEncoder().encode(KDF_DOMAIN_DECRYPTION_KEY);
  const kdfInput = new Uint8Array(domainBytes.length + signature.length);
  kdfInput.set(domainBytes, 0);
  kdfInput.set(signature, domainBytes.length);

  // Hash to derive key material (SHA-512 -> 64 bytes)
  const keyMaterial = nacl.hash(kdfInput);

  // Use first 32 bytes as X25519 secret key
  const secretKey = keyMaterial.slice(0, 32);

  // Apply X25519 clamping (RFC 7748)
  // This ensures the key is in the correct form for scalar multiplication
  secretKey[0] &= 248;
  secretKey[31] &= 127;
  secretKey[31] |= 64;

  // Derive public key: publicKey = secretKey * basepoint
  const publicKey = nacl.scalarMult.base(secretKey);

  // Zero-fill ALL key material (security: prevent key leakage)
  keyMaterial.fill(0);
  kdfInput.fill(0);

  return { secretKey, publicKey };
}

/**
 * The chat key that comes from an account's own ed25519 key. Nothing is
 * cached; the caller zeroes the result.
 */
export function deriveSignatureKey(
  ed25519SecretKey: Uint8Array,
  accountAddress: string
): RingKey {
  const challenge = createMessagingChallenge(accountAddress);
  const signature = nacl.sign.detached(
    new TextEncoder().encode(challenge),
    ed25519SecretKey
  );
  try {
    const key = deriveKeyPairFromSignature(signature);
    return { ...key, pk: encodeBase64(key.publicKey) };
  } finally {
    signature.fill(0);
  }
}

/**
 * Derive messaging keypair for a software wallet.
 *
 * For software wallets, we have access to the Ed25519 secret key,
 * so we can sign the challenge programmatically without user interaction.
 *
 * @param ed25519SecretKey - 64-byte Ed25519 secret key
 * @param accountAddress - Account address for cache key
 * @returns Derived X25519 messaging keypair
 */
export function deriveMessagingKeyPairFromSecret(
  ed25519SecretKey: Uint8Array,
  accountAddress: string
): MessagingKeyPair {
  // Check cache first
  const cached = keyCache.get(accountAddress);
  const now = Date.now();

  if (cached && now - cached.derivedAt < MESSAGING_KEY_CACHE_TTL_MS) {
    return cached;
  }

  const { secretKey, publicKey } = deriveSignatureKey(
    ed25519SecretKey,
    accountAddress
  );

  // Create keypair object
  const keyPair: MessagingKeyPair = {
    secretKey,
    publicKey,
    accountAddress,
    derivedAt: now,
  };

  // Cache the new keypair — unless the app locked while we derived (P1-E).
  return cacheKeyPairUnlessLocked(accountAddress, keyPair);
}

/**
 * Derive messaging keypair using a sign function (for Ledger/hardware wallets).
 *
 * For hardware wallets, we pass a sign function that prompts the user
 * to approve signing on their device. This only needs to happen once
 * per session.
 *
 * @param signFunction - Function that signs bytes (calls hardware wallet)
 * @param accountAddress - Account address for cache key
 * @returns Derived X25519 messaging keypair
 */
export async function deriveMessagingKeyPairWithSign(
  signFunction: SignFunction,
  accountAddress: string
): Promise<MessagingKeyPair> {
  // Check cache first
  const cached = keyCache.get(accountAddress);
  const now = Date.now();

  if (cached && now - cached.derivedAt < MESSAGING_KEY_CACHE_TTL_MS) {
    return cached;
  }

  // Sign the account-specific challenge message (user approves on hardware wallet)
  const challenge = createMessagingChallenge(accountAddress);
  const challengeBytes = new TextEncoder().encode(challenge);
  const signature = await signFunction(challengeBytes);

  // Derive keypair from signature
  const { secretKey, publicKey } = deriveKeyPairFromSignature(signature);

  // Zero-fill the signature
  signature.fill(0);

  // Create keypair object
  const keyPair: MessagingKeyPair = {
    secretKey: new Uint8Array(secretKey),
    publicKey: new Uint8Array(publicKey),
    accountAddress,
    derivedAt: now,
  };

  // Cache the new keypair — unless the app locked while we derived (P1-E).
  return cacheKeyPairUnlessLocked(accountAddress, keyPair);
}

/**
 * Get a cached messaging keypair if available and not expired.
 *
 * @param accountAddress - Account address to look up
 * @returns Cached keypair or null if not found/expired
 */
export function getCachedKeyPair(
  accountAddress: string
): MessagingKeyPair | null {
  const cached = keyCache.get(accountAddress);
  if (!cached) return null;

  const now = Date.now();
  if (now - cached.derivedAt >= MESSAGING_KEY_CACHE_TTL_MS) {
    dropKeyPair(accountAddress);
    return null;
  }

  return cached;
}

/** Drop a cached messaging keypair, zeroing the secret key. */
function dropKeyPair(accountAddress: string): void {
  const cached = keyCache.get(accountAddress);
  if (cached) {
    // Zero-fill the secret key
    cached.secretKey.fill(0);
    cached.publicKey.fill(0);
    keyCache.delete(accountAddress);
  }
}

/**
 * Clear every key cached for an account, zeroing the secrets.
 *
 * @param accountAddress - Account address to clear
 */
export function clearCachedKey(accountAddress: string): void {
  clears++;
  dropKeyPair(accountAddress);
  dropRing(accountAddress);
}

/**
 * Clear all cached messaging keys.
 * Should be called when user logs out or app is backgrounded.
 */
export function clearAllCachedKeys(): void {
  clears++;
  for (const address of [...keyCache.keys()]) dropKeyPair(address);
  for (const address of [...heldRings.keys()]) dropRing(address);
}

/**
 * Clear the derived messaging key cache on session lock (DOC-137 §6.5 / Codex
 * P1-E). Named entry point invoked by AuthContext.lock() (via
 * `clearSessionSecurity`) so a locked device stops holding — and stops being
 * able to decrypt with — the ~30 min-cached X25519 secret keys. Zeroes every
 * cached secret key and revokes every ring. Idempotent.
 */
export function clearMessagingKeyCache(): void {
  clearAllCachedKeys();
}

/**
 * Get the base64-encoded messaging public key for an account.
 * Useful for key registration.
 *
 * @param accountAddress - Account address
 * @returns Base64-encoded public key or null if not cached
 */
export function getMessagingPublicKeyBase64(
  accountAddress: string
): string | null {
  const cached = getCachedKeyPair(accountAddress);
  if (!cached) return null;
  return encodeBase64(cached.publicKey);
}
