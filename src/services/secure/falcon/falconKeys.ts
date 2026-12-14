/**
 * Falcon-1024 (post-quantum) key derivation and signing core.
 *
 * This is the only module that loads `@algorandfoundation/react-native-falcon`
 * or uses algosdk's post-quantum key and address primitives
 * (falconImportBoundary.test.ts pins that). Callers pass the 32-byte account
 * entropy; this module stores nothing and decides no fees.
 *
 * Rules, from go-algorand (pinned byte-exact by the known-answer suites):
 *  - keygen seed = SHA512_256("PQK" || "f1" || entropy). This equals algosdk
 *    `pq25WordMnemonicToSeed(mnemonicFromSeed(entropy), FALCON_1024_SCHEME)`;
 *    it is computed here directly so no mnemonic string and no library-held
 *    copy of the entropy is created.
 *  - address = the salted post-quantum address hash of "f1" || salt || pk with
 *    the canonical salt: the lowest 0..255 whose address is off the ed25519
 *    curve (algosdk `addressFromPQKey`; saltScan.ts computes the other salts).
 *  - a signature covers "TX" || msgpack(txn); `sgnr` is set only when the
 *    sender is not the Falcon address.
 *
 * Secrets: entropy, seeds and secret keys are never logged and never put in an
 * error message. The wallet zeroes what it owns, in `finally`: the keygen
 * hash input, the keygen seed and the secret key the native module returns.
 * Copies made inside libraries are out of reach: the native binding copies the
 * seed and the secret key into fresh ArrayBuffers on every call (and its C
 * state holds them while it runs), and those copies are left to the garbage
 * collector.
 *
 * Availability: the public API throws FalconUnavailableError until
 * runFalconSelfTest() (selfTest.ts) has passed in this process. Nothing runs
 * it at app start, so a caller awaits runFalconSelfTest() before calling in.
 * The native module is loaded lazily, and there is no JS fallback.
 */
import algosdk from 'algosdk';
import { sha512_256 } from '@noble/hashes/sha512';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import type { NonCanonicalPQAddress } from './saltScan';

type FalconModule = typeof import('@algorandfoundation/react-native-falcon');

/** Length of the account entropy a Falcon key is derived from. */
export const FALCON_ENTROPY_BYTES = 32;

/** Length of a Falcon-1024 public key. */
export const FALCON_PUBLIC_KEY_BYTES = 1793;

export class FalconUnavailableError extends Error {
  constructor() {
    super('Falcon is unavailable on this device');
    this.name = 'FalconUnavailableError';
  }
}

/** The entropy is not a Uint8Array of FALCON_ENTROPY_BYTES bytes. */
export class FalconEntropyLengthError extends RangeError {
  /** Names only the length or the type, never the value. */
  constructor(entropy: unknown) {
    const got =
      entropy instanceof Uint8Array
        ? `${entropy.length} bytes`
        : entropy === null
          ? 'null'
          : typeof entropy;
    super(
      `Falcon entropy must be a ${FALCON_ENTROPY_BYTES}-byte Uint8Array, got ${got}`
    );
    this.name = 'FalconEntropyLengthError';
  }
}

export type FalconSelfCheck =
  'decode' | 'scheme' | 'salt' | 'address' | 'sgnr' | 'txid' | 'verify';

/** A signed transaction failed the check run on it before it is returned. */
export class FalconSelfCheckError extends Error {
  readonly check: FalconSelfCheck;

  constructor(check: FalconSelfCheck) {
    super(`Falcon signature self-check failed: ${check}`);
    this.name = 'FalconSelfCheckError';
    this.check = check;
  }
}

const F1 = algosdk.FALCON_1024_SCHEME;
const PQK = new Uint8Array([0x50, 0x51, 0x4b]); // "PQK"

const now = (): number => globalThis.performance?.now?.() ?? Date.now();

// undefined: not tried yet; null: tried and unavailable.
let native: FalconModule | null | undefined;
let selfTestPassed = false;

function loadNative(): FalconModule | null {
  if (native !== undefined) return native;
  try {
    // Static literal so Metro bundles the native module. It throws when the
    // native side is not linked; there is no JS fallback.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod: FalconModule = require('@algorandfoundation/react-native-falcon');
    const api = mod?.falcon1024;
    native =
      api &&
      typeof api.generateKey === 'function' &&
      typeof api.signCompressed === 'function' &&
      typeof api.verifyCompressed === 'function'
        ? mod
        : null;
  } catch {
    native = null;
  }
  return native;
}

function requireNative(): FalconModule {
  const mod = loadNative();
  if (!mod) throw new FalconUnavailableError();
  return mod;
}

function requireAvailable(): void {
  if (!selfTestPassed) throw new FalconUnavailableError();
  requireNative();
}

/** True once the native module has loaded and the self-test has passed. */
export function isFalconAvailable(): boolean {
  return selfTestPassed && loadNative() !== null;
}

// The instanceof check matters: a 32-character string or number[] that slips
// past the types would otherwise pass, and Uint8Array.set would silently coerce
// it into key entropy (a non-numeric character becomes 0).
function hasEntropyLength(entropy: Uint8Array): boolean {
  return (
    entropy instanceof Uint8Array && entropy.length === FALCON_ENTROPY_BYTES
  );
}

function assertEntropy(entropy: Uint8Array): void {
  if (!hasEntropyLength(entropy)) {
    throw new FalconEntropyLengthError(entropy);
  }
}

/** SHA512_256("PQK" || "f1" || entropy). The caller zeroes the result. */
function keygenSeed(entropy: Uint8Array): Uint8Array {
  const input = new Uint8Array(PQK.length + F1.length + entropy.length);
  try {
    input.set(PQK, 0);
    input.set(F1, PQK.length);
    input.set(entropy, PQK.length + F1.length);
    return sha512_256(input);
  } finally {
    input.fill(0);
  }
}

interface KeyPair {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
  keygenMs: number;
}

/** The caller zeroes `privateKey`. */
function keygen(mod: FalconModule, entropy: Uint8Array): KeyPair {
  const seed = keygenSeed(entropy);
  try {
    const t0 = now();
    const { publicKey, privateKey } = mod.falcon1024.generateKey(seed);
    return { publicKey, privateKey, keygenMs: now() - t0 };
  } finally {
    seed.fill(0);
  }
}

/** Native verify, where only a VerificationError means "does not verify". */
function verify(
  mod: FalconModule,
  publicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array
): boolean {
  try {
    return mod.falcon1024.verifyCompressed(publicKey, signature, message);
  } catch (e) {
    if (e instanceof mod.VerificationError) return false;
    throw e;
  }
}

export function verifyFalconSignature(
  message: Uint8Array,
  proof: algosdk.indexerModels.TransactionSignaturePQsig,
  signer: string
): boolean {
  requireAvailable();
  const { publicKey, signature } = proof;
  if (
    proof.scheme !== 'f1' ||
    !(publicKey instanceof Uint8Array) ||
    publicKey.length !== FALCON_PUBLIC_KEY_BYTES ||
    !(signature instanceof Uint8Array)
  )
    return false;
  const { address, salt } = algosdk.addressFromPQKey(F1, publicKey);
  return (
    address.toString() === signer &&
    salt === proof.salt &&
    verify(requireNative(), publicKey, signature, message)
  );
}

interface DerivedCore {
  address: algosdk.Address;
  salt: number;
  publicKey: Uint8Array;
  keygenMs: number;
}

function deriveCore(entropy: Uint8Array): DerivedCore {
  assertEntropy(entropy);
  const mod = requireNative();
  const { publicKey, privateKey, keygenMs } = keygen(mod, entropy);
  try {
    const { address, salt } = algosdk.addressFromPQKey(F1, publicKey);
    return { address, salt, publicKey, keygenMs };
  } finally {
    privateKey.fill(0);
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function selfCheck(
  mod: FalconModule,
  signed: Uint8Array,
  txn: algosdk.Transaction,
  address: algosdk.Address,
  salt: number
): void {
  let decoded: algosdk.SignedTransaction;
  try {
    decoded = algosdk.decodeSignedTransaction(signed);
  } catch {
    throw new FalconSelfCheckError('decode');
  }
  const pq = decoded.pqsig;
  if (!pq) throw new FalconSelfCheckError('decode');
  if (!bytesEqual(pq.sch, F1)) throw new FalconSelfCheckError('scheme');
  if (pq.slt !== salt) throw new FalconSelfCheckError('salt');
  if (!algosdk.addressFromPQKey(F1, pq.pk).address.equals(address)) {
    throw new FalconSelfCheckError('address');
  }
  const sgnrOk = txn.sender.equals(address)
    ? decoded.sgnr === undefined
    : decoded.sgnr !== undefined && decoded.sgnr.equals(address);
  if (!sgnrOk) throw new FalconSelfCheckError('sgnr');
  if (decoded.txn.txID() !== txn.txID()) {
    throw new FalconSelfCheckError('txid');
  }
  let verified = false;
  try {
    verified = verify(mod, pq.pk, pq.sig, txn.bytesToSign());
  } catch {
    verified = false;
  }
  if (!verified) throw new FalconSelfCheckError('verify');
}

interface SignedCore {
  stxn: Uint8Array;
  signMs: number;
}

async function signCore(
  entropy: Uint8Array,
  txn: algosdk.Transaction
): Promise<SignedCore> {
  assertEntropy(entropy);
  const mod = requireNative();
  const { publicKey, privateKey } = keygen(mod, entropy);
  try {
    const { address, salt } = algosdk.addressFromPQKey(F1, publicKey);
    let signMs = 0;
    const signers = algosdk.addressWithSignersFromRawFalcon1024Signer({
      falcon1024PublicKey: publicKey,
      falcon1024Signer: async (bytesToSign: Uint8Array) => {
        const t0 = now();
        const sig = mod.falcon1024.signCompressed(privateKey, bytesToSign);
        signMs += now() - t0;
        return sig;
      },
    });
    // The raw signer runs only inside this await, so zeroing the secret key
    // in `finally` cannot race it.
    const [stxn] = await signers.txnSigner([txn], [0]);
    selfCheck(mod, stxn, txn, address, salt);
    return { stxn, signMs };
  } finally {
    privateKey.fill(0);
  }
}

/**
 * Derives the Falcon account for 32 bytes of entropy.
 * @throws FalconEntropyLengthError for anything but a 32-byte Uint8Array
 * @throws FalconUnavailableError until the self-test has passed
 */
export function deriveFalcon(entropy: Uint8Array): {
  address: string;
  salt: number;
  publicKey: Uint8Array;
} {
  assertEntropy(entropy);
  requireAvailable();
  const { address, salt, publicKey } = deriveCore(entropy);
  return { address: address.toString(), salt, publicKey };
}

/**
 * Whether `entropy` derives the Falcon account `address`. False for anything
 * but a 32-byte Uint8Array, or for a different address.
 * @throws FalconUnavailableError until the self-test has passed: an unknown
 *   must never read as "does not control".
 */
export function falconEntropyControls(
  entropy: Uint8Array,
  address: string
): boolean {
  if (!hasEntropyLength(entropy)) return false;
  return deriveFalcon(entropy).address === address;
}

/**
 * Signs `txn` with the Falcon key derived from `entropy` and returns the
 * encoded signed transaction, after checking it (salt, address, sgnr, txid
 * and the signature itself).
 * @throws FalconEntropyLengthError, FalconUnavailableError,
 *   FalconSelfCheckError (as rejections)
 */
export async function signWithEntropy(
  entropy: Uint8Array,
  txn: algosdk.Transaction
): Promise<Uint8Array> {
  assertEntropy(entropy);
  requireAvailable();
  return (await signCore(entropy, txn)).stxn;
}

/**
 * What a Falcon-signed transaction says about its signer, read from the
 * encoded signed transaction: the salt in the signature, the canonical
 * address of its public key, and the authorizing address (`sgnr`) when set.
 * The signing caller compares these with the account RECORD, a second check
 * beside the one signWithEntropy runs against the key it derived. JS only (no
 * native call), so it needs no availability gate.
 * @throws FalconSelfCheckError when it isn't an f1 Falcon signature
 */
export function falconSignatureFacts(stxn: Uint8Array): {
  salt: number;
  address: string;
  sgnr?: string;
} {
  let decoded: algosdk.SignedTransaction;
  try {
    decoded = algosdk.decodeSignedTransaction(stxn);
  } catch {
    throw new FalconSelfCheckError('decode');
  }
  const pq = decoded.pqsig;
  if (!pq) throw new FalconSelfCheckError('decode');
  if (!bytesEqual(pq.sch, F1)) throw new FalconSelfCheckError('scheme');
  return {
    salt: pq.slt,
    address: algosdk.addressFromPQKey(F1, pq.pk).address.toString(),
    sgnr: decoded.sgnr?.toString(),
  };
}

/** Lowercase hex of a Falcon public key, as a record stores it. */
export function falconPublicKeyHex(publicKey: Uint8Array): string {
  return bytesToHex(publicKey);
}

/**
 * The Falcon public key a post-quantum record stores (`falconPublicKey`),
 * decoded, only when it is lowercase hex of exactly a Falcon-1024 public key
 * whose canonical address and salt are the record's own. Null for anything
 * else (absent, malformed, or another key); never throws. Every reader of the
 * stored key goes through here. JS only (no native call), so it needs no
 * availability gate. The key is public: it is for the read-only salt scan,
 * and nothing signs with it.
 */
export function storedFalconPublicKey(record: {
  address: string;
  salt: number;
  falconPublicKey?: string;
}): Uint8Array | null {
  try {
    const stored: unknown = record.falconPublicKey;
    if (
      typeof stored !== 'string' ||
      stored.length !== FALCON_PUBLIC_KEY_BYTES * 2 ||
      !/^[0-9a-f]+$/.test(stored)
    ) {
      return null;
    }
    const publicKey = hexToBytes(stored);
    if (publicKey.length !== FALCON_PUBLIC_KEY_BYTES) return null;
    const { address, salt } = algosdk.addressFromPQKey(F1, publicKey);
    return address.toString() === record.address && salt === record.salt
      ? publicKey
      : null;
  } catch {
    return null;
  }
}

/**
 * The address Pera Wallet 7.1.0 gave these 32 bytes of entropy: that release
 * fed Falcon keygen the raw entropy, skipping the PQK step, which gives a
 * different (valid) key and so a different address. For a read-only lookup
 * only: the result carries the watch-only brand and never becomes a
 * post-quantum record, a rekey target or a signer. Only the address leaves
 * this module; the secret key is zeroed.
 * @throws FalconEntropyLengthError, FalconUnavailableError
 */
export function derivePeraLegacyAddress(
  entropy: Uint8Array
): NonCanonicalPQAddress {
  assertEntropy(entropy);
  requireAvailable();
  const mod = requireNative();
  const { publicKey, privateKey } = mod.falcon1024.generateKey(entropy);
  try {
    return algosdk
      .addressFromPQKey(F1, publicKey)
      .address.toString() as NonCanonicalPQAddress;
  } finally {
    privateKey.fill(0);
  }
}

/**
 * Ungated primitives for selfTest.ts only, which must exercise keygen and
 * signing before Falcon is available (falconImportBoundary.test.ts pins the
 * single caller). `record` sets availability from the self-test's result.
 */
export const falconSelfTestHooks = {
  nativeLoaded: (): boolean => loadNative() !== null,
  derive: deriveCore,
  sign: signCore,
  verify: (
    publicKey: Uint8Array,
    signature: Uint8Array,
    message: Uint8Array
  ): boolean => verify(requireNative(), publicKey, signature, message),
  record(ok: boolean): void {
    selfTestPassed = ok;
  },
};
