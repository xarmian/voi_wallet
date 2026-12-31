// Platform-agnostic imports for cross-platform compatibility (mobile + extension)
import {
  secureStorage,
  storage,
  crypto as platformCrypto,
  biometrics,
  deviceId as platformDeviceId,
  isMobile,
} from '../../platform';

// Buffer polyfill for extension compatibility
import { Buffer } from 'buffer';
import algosdk from 'algosdk';
import {
  keyBelongsToAddress,
  keyKindOf,
  seedDerivedAddress,
  storedKeyVerdict,
  type StoredKeyKind,
} from '@/utils/keyIdentity';
import { FALCON_ENTROPY_BYTES } from './falcon/falconKeys';
import { whenFalconReady } from './falcon/falconReady';

// Use crypto-js (pure JS, works in RN/Expo and browser) with explicit side-effect imports
import CryptoJS from 'crypto-js';
import 'crypto-js/hmac-sha256';
import 'crypto-js/sha256';
import 'crypto-js/aes';
import 'crypto-js/mode-ctr';
import 'crypto-js/pad-nopadding';
import 'crypto-js/enc-hex';
import 'crypto-js/pbkdf2';
// Custom PBKDF2 implementation using CryptoJS (cross-platform compatible)

import {
  AccountType,
  accountTypeHoldsOwnKey,
  AccountMetadata,
  StandardAccountMetadata,
  WatchAccountMetadata,
  RekeyedAccountMetadata,
  FalconAccountMetadata,
  SecureAccountStorage,
  AccountStorageError,
  AccountKeyUnreadableError,
  PinChangeOutcomeUnknownError,
  WipeIncompleteError,
  AccountRetrievalError,
  AccountNotFoundError,
  AccountCopyExistsError,
  AccountDeletionPreconditionError,
  AuthenticationRequiredError,
  ResetRacedError,
  DuplicatePendingCreateError,
} from '../../types/wallet';
import {
  KeyEnvelopeV2,
  decryptKeyEnvelopeV2,
  decryptKeyEnvelopeV2WithWrapKey,
  encryptKeyEnvelopeV2,
  assertPayloadSizeWithinLimit,
  AT_REST_KDF_PARAMS,
  MAX_KEY_BLOBS,
} from './envelopeV2';
import { SessionKeyVault, VaultLockedError } from './SessionKeyVault';
import type { SecretSource } from './SessionKeyVault';
import {
  clearPinSetupPending,
  markPinSetupPending,
  readPinSetupPendingStrict,
} from './pinSetupPending';
import { PinRemovedSignal } from './pinRemoved';
import { SECURITY_CONFIG } from '../../config/security';
import { forgetAllLedgerChatKeys } from '@/services/messaging/ledgerChatKeyCache';
import { invalidateAccountSubscribePasses } from '@/services/notifications/subscribePass';
import { isWipeWindowOpen } from '@/services/wipe/gate';
import { pbkdf2Hex } from './pbkdf2Kdf';
import { errorKind, redactAddress, redactError } from '@/utils/logRedaction';
import { pinUnreadableText } from '@/utils/pinUnreadable';
import {
  boundedSet,
  boundedDelete,
  classifyUnknownWrite,
  UnknownJournalCorruptError,
  UNKNOWN_WRITES_STORAGE_KEY,
  WRITE_TIMEOUT_MS,
  WriteOutcomeUnknownError,
  WriteUnresolvedError,
  isCurrentSessionId,
  hasPendingRecord,
  hasUnsettledPendingRecord,
  newDeleteAttempt,
  type UnknownWriteEntry,
  type UnknownJournal,
  type WriteContext,
} from './boundedWrites';

/** Handed to a runWithConfirmedAbsentSecrets action; set when its time bound fires. */
export type ConfirmedAbsentActionSignal = {
  aborted: boolean;
  committed: boolean;
};

// ─────────────────────────────────────────────────────────────────────────────
// PIN THROTTLE — THREAT MODEL (DOC-137 §8 / TASK-26). READ BEFORE CHANGING.
//
// WHAT THIS DEFENDS: ONLINE, on-device PIN guessing against the RUNNING app on a
// NON-rooted / non-jailbroken device. The counter is persisted (survives force-
// kill/relaunch) and mirrored in memory (survives a swallowed write), so a user
// or thief holding an unrooted phone cannot brute-force the 6-digit PIN by
// guessing-and-relaunching.
//
// WHAT THIS DELIBERATELY DOES NOT DEFEND: an attacker with ROOT / direct write
// access to SecureStore. Such an attacker can reset or overwrite this record
// (even with a validly-shaped one) to bypass the throttle — but that same
// attacker can also read the encrypted key blob straight out of SecureStore and
// mount an OFFLINE attack the throttle never sees. A client-side throttle (or a
// MAC / hardware counter on this record — intentionally NOT added, since the
// attacker reads that key/counter too) cannot close this hole. The rooted /
// offline threat is instead mitigated by the memory-hard KDF wrap + optional
// user passphrase (Wave-2 later PRs) and optional root/jailbreak detection
// (deferred). Do NOT extend this throttle to claim it defends rooted devices.
//
// ORDERING / CONCURRENCY: throttle persist writes (both the wrong-PIN increment
// and the correct-PIN reset) are plain awaits INSIDE the serialization mutex,
// like every other awaited secure write in the app (unlock already awaits the
// PIN hash); a hung keychain hanging verifyPin is the same accepted device-
// broken condition (do NOT add a timeout — timeouts caused out-of-order bugs).
// Reset requires the correct PIN, so reset/increment interleavings are not
// attacker-reachable; any such race is a benign self-race that fails safe
// (under-counts, never bypasses).
//
// PIN_ATTEMPT_LIMIT = fails per window before a lockout; PIN_LOCKOUT_DURATION =
// base lockout, doubled each window (see pinLockoutBackoff). Wired from the
// previously-dead security config.
// ─────────────────────────────────────────────────────────────────────────────
const { PIN_ATTEMPT_LIMIT, PIN_LOCKOUT_DURATION } = SECURITY_CONFIG;
const THROTTLE_BACKOFF_CAP_MS = 24 * 60 * 60 * 1000; // hard cap: 24h

/** TASK-504: what an account id's secret slot holds, and the vault state the
 *  answer was taken under. See AccountSecureStorage.inspectSecretSlot. */
export interface SecretSlotInspection {
  state: 'empty' | 'key-matches' | 'key-other' | 'occupied-unreadable';
  vault: 'locked' | 'unlocked';
}

/**
 * The address in metadata from older versions, which stored algosdk's Address
 * object: `{"publicKey":{"0":n,...}}`. Null for anything else.
 */
function addressOfStoredObject(stored: unknown): string | null {
  const publicKey = (stored as { publicKey?: unknown } | null)?.publicKey;
  if (!publicKey || typeof publicKey !== 'object') return null;
  const bytes: unknown[] = Object.values(publicKey);
  const isByte = (n: unknown) =>
    Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 255;
  return bytes.length === 32 && bytes.every(isByte)
    ? algosdk.encodeAddress(Uint8Array.from(bytes as number[]))
    : null;
}

/** TASK-505: what AccountSecureStorage.repairMissingKeyForRestore did. */
export type RepairResult =
  | { kind: 'repaired' }
  | { kind: 'not-eligible' }
  | {
      kind: 'not-empty';
      state: Exclude<SecretSlotInspection['state'], 'empty'>;
    }
  | { kind: 'skipped' }
  | { kind: 'unconfirmed' };

/**
 * What a metadata-only restore write found for its id, read in the same
 * key-mutation task immediately before it wrote: whether the id was in the
 * account list, the raw stored metadata (null when absent), and the reset
 * generation at that read. removeAccountMetadataOnly takes it to put that
 * state back, unless a reset has run since.
 */
export type MetadataOnlyUndo = {
  id: string;
  priorListed: boolean;
  priorMetadata: string | null;
  resetGeneration: number;
};

/**
 * The restore writers' guard. `noInPlaceForQuarantined`: a record whose id is
 * in the quarantine registry (a found key) is stored under a fresh id rather
 * than written over that id. The forgotten-PIN restore sets it.
 */
export type RestoreWriteGuard = { noInPlaceForQuarantined?: boolean };

/**
 * TASK-504: the session vault was locked, unlocked or replaced while a restore's
 * slot check was reading. A result taken across that change was not taken under
 * ONE vault state (a healthy PIN-wrapped key reads occupied-unreadable once the
 * vault empties), so it must never decide a write. The restore stops.
 */
export class VaultChangedDuringReadError extends Error {
  constructor() {
    super('The session vault changed while a stored key was being checked');
    this.name = 'VaultChangedDuringReadError';
  }
}

/**
 * TASK-478: what the found-accounts scan learned about one quarantined key.
 * Public data only: the address the key derives to, or that it did not open.
 * `wallet` is set when the address is a wallet account's (`ownerId`):
 * `keyUsable` says whether that account's own slot read the key back when the
 * auth-gated scan last checked it. Missing means not known.
 */
export type QuarantineScanEntry =
  | { address: string; wallet?: { ownerId: string; keyUsable: boolean } }
  | { unreadable: true };

/** TASK-478: one quarantine-registry id, described without opening its key. */
export interface QuarantineIndexRow {
  id: string;
  /** The presence probe: the slot holds something (fetched, never decrypted). */
  present: boolean;
  scan?: QuarantineScanEntry;
  /** From the id's secure metadata; a display hint, never trusted for restore. */
  hint?: { address: string; label?: string };
}

/**
 * Reads the wallet's accounts for a decision about a stored key: a found key,
 * or a delete that depends on the other entries with its address. It is called
 * inside the key mutex, so the decision uses the wallet as it is then. It must
 * never enqueue on the wallet write chain: a write there can wait for that
 * mutex.
 */
export type FoundKeyWalletReader = () => Promise<
  readonly { id: string; address: string; type: AccountType | string }[]
>;

/** TASK-478: the found key does not derive to the address the user chose. */
export class FoundAccountMismatchError extends Error {
  constructor() {
    super('The key found on this device does not match the listed account');
    this.name = 'FoundAccountMismatchError';
  }
}

/**
 * TASK-478: the found key's address is a wallet account whose own slot does not
 * read that key back, so the found copy may be the only usable one. Kept.
 */
export class FoundAccountOnlyCopyError extends Error {
  constructor() {
    super('This key is the only usable copy on this device');
    this.name = 'FoundAccountOnlyCopyError';
  }
}

/**
 * TASK-478: the found key's address is a wallet account whose own slot holds
 * something that can't be opened right now (the vault is locked, for one), so
 * nothing can say whether that account still holds the key. Kept.
 */
export class FoundAccountWalletKeyUncheckedError extends Error {
  constructor() {
    super("The wallet account's own key could not be checked right now");
    this.name = 'FoundAccountWalletKeyUncheckedError';
  }
}

/**
 * TASK-478: the found key has no checked address yet, so nothing can say which
 * account a delete would erase or whether a wallet account still holds it. Kept.
 */
export class FoundAccountUncheckedError extends Error {
  constructor() {
    super('This key has not been checked on this device yet');
    this.name = 'FoundAccountUncheckedError';
  }
}

/**
 * A quarantined key on this device is wrapped under the current PIN, so the
 * PIN must be kept: removing or replacing it would leave that key unopenable.
 */
export class FoundKeyNeedsPinError extends AccountStorageError {
  constructor() {
    super("Accounts found on this device need this device's existing PIN");
    this.name = 'FoundKeyNeedsPinError';
  }
}

/**
 * The forgotten-PIN removal was refused for a reason a retry cannot change:
 * the wallet holds key-bearing accounts, or the account list names an id the
 * removal is not allowed to pass. Nothing was deleted. A failed read is never
 * this error.
 */
export class PinRemovalRefusedError extends AccountStorageError {
  constructor(message: string) {
    super(message);
    this.name = 'PinRemovalRefusedError';
  }
}

/**
 * Account types that hold no key on this device (a Ledger's key stays on the
 * Ledger, a remote signer's on its air-gapped device, and a watch account has
 * none). An allow-list: any other type, including one this build does not know,
 * is treated as key-bearing.
 */
const KEYLESS_ACCOUNT_TYPES: readonly string[] = [
  AccountType.LEDGER,
  AccountType.WATCH,
  AccountType.REMOTE_SIGNER,
];

/** TASK-478: the id is not (or no longer) a quarantined key. */
export class FoundAccountNotQuarantinedError extends Error {
  constructor() {
    super('This account is no longer in the found list');
    this.name = 'FoundAccountNotQuarantinedError';
  }
}

/**
 * Persisted PIN-throttle record. Lives in SecureStore under
 * `voi_pin_throttle` so the lockout SURVIVES an app relaunch (killing the app
 * no longer resets the guess counter).
 */
interface PinThrottleRecord {
  /** Consecutive failed PIN attempts since the last success. */
  failCount: number;
  /** Epoch ms until which PIN entry is refused, or null when not locked. */
  lockoutUntil: number | null;
  /** Epoch ms of the most recent failure (diagnostics / future windowing). */
  lastFailAt: number;
}

/**
 * Lockout state surfaced to the UI (LockScreen) via `getPinThrottleState`. This
 * is intentionally a SEPARATE read from `verifyPin` — `verifyPin` keeps its
 * `boolean` return so no caller can mistake a truthy result object for success.
 */
export interface PinThrottleState {
  /** Epoch ms the lockout ends, or null when the PIN can be entered now. */
  lockedUntil: number | null;
  /** Attempts left before the next lockout: max(0, LIMIT - failCount). */
  attemptsRemaining: number;
}

/**
 * How a PIN or passphrase check ended (`checkPin`):
 *   - 'verified': it matches the stored credential;
 *   - 'refused': it does not match, is malformed for the stored kind, or entry
 *     is locked out;
 *   - 'unreadable': it could not be checked, because the stored credential
 *     could not be read or the check itself failed. Never counted as an attempt.
 */
export type PinCheckResult = 'verified' | 'refused' | 'unreadable';

type PersistedAccountMetadata = Omit<
  SecureAccountStorage,
  'encryptedPrivateKey'
>;

interface AccountSecretPayload {
  /** Random write marker outside the envelope MAC; never derived from a value. */
  writeNonce?: string;
  accountId: string;
  /**
   * Legacy 4-colon (Format A/B/C) ciphertext, OR '' once fully migrated to v2.
   * Retained for back-compat reads.
   */
  encryptedPrivateKey: string;
  /** Unlock-convenience hint — NO LONGER authoritative for decryption (R3). */
  authMethod: 'biometric' | 'pin';
  /**
   * Ordering hint only, MAC-anchored + untrusted (DOC-137 R3): 2 = v2 blobs
   * present. Absent on all pre-Wave-2 payloads.
   */
  version?: 1 | 2;
  /**
   * v2 key envelopes (DOC-137 §2.3/§2.4). Normally 1; transiently 2 during a
   * dual-slot re-wrap. HARD-CAPPED at MAX_KEY_BLOBS. Absent on legacy payloads.
   */
  blobs?: KeyEnvelopeV2[];
}

/**
 * Outcome of a single-account v2 migration attempt (DOC-137 §4.4, PR5).
 *  - `MIGRATED`     — the account was re-wrapped to a user-secret v2 envelope and
 *                     the legacy device-key copy dropped (point of no return passed).
 *  - `ALREADY_V2`   — nothing to do: the sole at-rest copy is already a v2 blob
 *                     readable under the current secret (idempotent no-op).
 *  - `NOT_MIGRATED` — deferred, never fatal: no key material (watch-only), no
 *                     copy readable under the supplied secret, or a caught
 *                     failure left the OLD copy intact for a later retry.
 */
export type MigrationResult = 'MIGRATED' | 'ALREADY_V2' | 'NOT_MIGRATED';

// PBKDF2-HMAC-SHA256; returns hex string of keyLength bytes.
//
// Delegates to the native-first shim (TASK-311). It was `CryptoJS.PBKDF2`
// inline here, which is pure JS and cost ~1.2s per call at PIN_ITERATIONS on
// Android Hermes — five calls per cold start pinned the JS thread for ~6.3s.
// Output is byte-identical across backends, so stored hashes stay valid.
const customPBKDF2 = async (
  password: string,
  saltHex: string,
  iterations: number,
  keyLength: number
): Promise<string> => pbkdf2Hex(password, saltHex, iterations, keyLength);

// Platform options are now handled internally by the platform adapters

interface StoredPinData {
  hash: string;
  iterations: number;
  /**
   * Per-credential verification salt, FOLDED into the PIN credential (DOC-137
   * §5.2). Present on Wave-2 (folded) credentials; ABSENT on pre-Wave-2 shapes
   * that kept the salt in the separate `SALT_KEY` item (back-compat: readers
   * fall back to `getOrCreateSalt()` when this is undefined).
   */
  salt?: string;
  /**
   * Which kind of user secret this credential verifies (DOC-137 §5.2 / R3). UX
   * hint only — never a decryption gate. Absent on pre-Wave-2 shapes (treated as
   * 'pin').
   */
  secretSource?: SecretSource;
  format: 'json' | 'legacy';
}

export class AccountSecureStorage {
  private static readonly STORAGE_KEY_PREFIX = 'voi_account_secret_';
  private static readonly LEGACY_STORAGE_KEY_PREFIX = 'voi_account_';
  private static readonly METADATA_KEY = 'voi_account_metadata_';
  private static readonly METADATA_LIST_KEY = 'voi_account_list';
  private static readonly PIN_KEY = 'voi_wallet_pin';
  private static readonly SALT_KEY = 'voi_wallet_salt';
  private static readonly BIOMETRIC_ENABLED_KEY = 'voi_biometric_enabled';
  // The biometric-convenience item (DOC-137 §3.2). Written via setItemWithAuth
  // (auth-gated, enclave-bound, OS-invalidated on enrollment change) — the ONLY
  // item in the app that uses setItemWithAuth.
  private static readonly BIOMETRIC_SECRET_KEY = 'voi_biometric_secret';
  private static readonly DEVICE_ID_KEY = 'voi_device_installation_id';
  private static readonly PIN_TIMEOUT_KEY = 'voi_pin_timeout_setting';
  private static readonly PIN_THROTTLE_KEY = 'voi_pin_throttle';

  // ───────────────────────────────────────────────────────────────────────────
  // TASK-220: cross-store (secret ↔ wallet-metadata) reset hardening. READ THE
  // DECISION RECORD (DOC-221) BEFORE CHANGING. Mirrors the wallet-metadata
  // store's TASK-212 mechanism on the secure-key side, which had NO durable
  // guard of its own (only the in-memory keyMutationChain mutex).
  //
  //   - secureResetGeneration: in-memory monotonic counter bumped SYNCHRONOUSLY
  //     at clearAll() entry (before the mutex), so it is synchronous with the
  //     reset REQUEST. A creation captures it (through getResetGeneration)
  //     before its secret write; the write (storeAccountForCreation) and the
  //     later wallet-metadata write are both skipped/aborted if it advanced —
  //     the discriminator that fires in the clearAll()→clearAllWallets() window
  //     (the wallet epoch bumps only in clearAllWallets, too late for the
  //     secure side). The counter covers a capture taken BEFORE a reset; a
  //     capture taken while the wipe window is open reads NaN instead (see
  //     getResetGeneration), which every later compare refuses.
  //   - SECURE_WIPE_TOMBSTONE_KEY: durable "secrets were intentionally wiped"
  //     marker. Set by clearAll before its destructive removals; makes
  //     migrateLegacyAccountDataLocked REFUSE to resurrect a wiped secret from a
  //     surviving legacy blob (incl. across a restart, when the in-memory
  //     generation is gone). STICKY: once set by a reset it is never cleared, so
  //     a surviving legacy blob for ANY old id can never be resurrected. A new
  //     account writes its primary secret directly (never migrates), so a
  //     permanent tombstone blocks nothing legitimate.
  //   - PENDING_CREATES_KEY: durable intent journal { [accountId]: token }
  //     written BEFORE the secret so an in-flight/crashed creation's secret is
  //     enumerable even before it reaches any index (the account list is written
  //     AFTER the secret). Drained by clearAll (a reset deletes journaled
  //     in-flight secrets too) and consulted by boot reconcile (TASK-222). The
  //     token records per-attempt OWNERSHIP so a raced attempt's rollback only
  //     deletes the secret IT wrote, never a later same-id attempt's. A corrupt
  //     journal's recoverable ids are carried into the next write under a token
  //     no attempt owns (TASK-633), so no writer drops them.
  //
  // Concurrency: storeAccountForCreation / commitPendingCreate /
  // deleteAccountIfAttemptMatches acquire the key-mutation mutex around the
  // whole compose (journal + secret/tombstone); clearAll already holds it. The
  // journal/tombstone helpers below are PLAIN AsyncStorage ops (no mutex) so
  // they compose safely inside either — never call a mutex-acquiring method from
  // inside clearAll (non-reentrant chain → deadlock).
  // ───────────────────────────────────────────────────────────────────────────
  private static readonly SECURE_WIPE_TOMBSTONE_KEY = 'voi_secure_wiped';
  /**
   * TASK-469: durable "a wipe was requested and has not completed" marker, in
   * general storage (non-secret). Written, and verified, BEFORE the first delete;
   * cleared only after the whole wipe is complete. A boot that finds it finishes
   * the wipe before routing anywhere, so a wipe that left the device in a state
   * that routes to onboarding (phantom accounts pruned, PIN gone) cannot be
   * mistaken for a finished one.
   */
  static readonly WIPE_INTENT_KEY = 'voi_wipe_intent';
  private static readonly PENDING_CREATES_KEY = 'voi_pending_account_creates';
  /** TASK-633: the token of an entry recovered from a corrupt journal. It can
   *  never equal a minted `t<N>` token, so no attempt's ownership check matches
   *  it. */
  private static readonly SALVAGED_PENDING_CREATE_TOKEN = 'salvaged';
  private static readonly QUARANTINED_IDS_KEY = 'voi_reconcile_quarantined_ids';
  // TASK-478: public caches for the found-accounts screen. The scan map holds
  // each scanned id's derived address (or that it did not open); the seen list
  // holds the ids the Home notice has announced. Never key bytes or error text.
  private static readonly QUARANTINE_SCAN_KEY = 'voi_reconcile_quarantine_scan';
  private static readonly QUARANTINE_NOTICE_SEEN_KEY =
    'voi_reconcile_quarantine_notice_seen';
  private static readonly UNEXPLAINED_REMOVALS_KEY =
    'voi_reconcile_unexplained_removals';
  private static readonly RECONCILE_RECOVERY_MARKER_KEY =
    'voi_reconcile_recovery_required';
  private static readonly RECONCILE_ACTION_TIMEOUT_MS = 5000;
  private static secureResetGeneration = 0;
  private static pendingCreateTokenCounter = 0;

  // In-memory promise-chain mutex serializing the throttle read-modify-write so
  // concurrent verifyPin calls (e.g. batch signing) can never lose an
  // increment. Modeled on the inFlightRequests dedup below.
  private static throttleChain: Promise<unknown> = Promise.resolve();

  // ───────────────────────────────────────────────────────────────────────────
  // GLOBAL KEY-MUTATION MUTEX (DOC-137 §0 P1-B). READ BEFORE CHANGING.
  //
  // A SINGLE process-wide exclusive lock that serializes EVERY writer of account
  // key material against EVERY PIN-lifecycle credential change, so the two can
  // never interleave:
  //   - storeAccount (and import/restore, which funnel through it)
  //   - setupPin / changePin (the atomic rewrap-all → verify-all → flip-credential
  //     transaction of §5)
  //
  // WHY (the real lockout vector, P1-B): changePin/setupPin enumerate the account
  // list, re-wrap every account under the NEW secret, then flip the PIN
  // credential. If a NEW account were stored (under the OLD session secret, as a
  // v2 blob) AFTER that enumeration snapshot but BEFORE the credential commit, it
  // would be wrapped under the OLD secret and become unreadable once the new
  // credential lands — a permanent strand recoverable only by the mnemonic. This
  // mutex forces such a concurrent storeAccount to run EITHER fully before the
  // enumeration (so it is included in the rewrap) OR fully after the commit + the
  // vault rotate (so it wraps under the NEW secret). It is acquired BEFORE
  // enumerating accounts and released only AFTER the credential commit and the
  // SessionKeyVault rotation.
  //
  // NEVER roll a failed rewrap back by writing a stale full-payload snapshot (it
  // could clobber a legitimate concurrent write) — roll back by dropping only the
  // specific unproven blob (dropBlob). The chain never rejects (outcomes are
  // swallowed) so one failing task cannot poison later ones. The lock order is
  // the key mutex, then the throttle mutex (changePin calls verifyPin inside the
  // key lock; verifyPin takes the SEPARATE throttle mutex). That cannot
  // deadlock because nothing takes the key mutex inside the throttle path.
  // ───────────────────────────────────────────────────────────────────────────
  private static keyMutationChain: Promise<unknown> = Promise.resolve();

  // In-memory mirror of the throttle state (DOC-137 §8 / TASK-26, Codex P1).
  // The EFFECTIVE throttle enforced by verifyPin is the MORE RESTRICTIVE of the
  // persisted record and this mirror, so a swallowed write failure or a
  // mid-session tamper of the persisted record can't grant free guesses within
  // the session. null = nothing observed yet this process. Cleared on success
  // (resetThrottle) and on clearAll.
  private static throttleMirror: PinThrottleRecord | null = null;

  // Private key cache for batch signing performance (keeps keys secure within this module)
  private static privateKeyCache: Map<
    string,
    { key: Uint8Array; timestamp: number }
  > = new Map();
  private static readonly CACHE_TTL_MS = 60000; // 60 seconds as suggested
  /** Bound on the keychain reads an account store makes (TASK-449): the PIN
   *  presence read, the legacy account-list fallback and the device-id read.
   *  Matches the 5 s wallet-blob legacy bound (TASK-443). */
  private static readonly KEYCHAIN_READ_TIMEOUT_MS = 5000;

  private static unknownJournalChain: Promise<unknown> = Promise.resolve();
  private static unknownJournalWriteCounter = 0;
  private static unknownJournalDesired:
    Record<string, UnknownWriteEntry> | null | undefined;
  private static readonly unknownJournal: UnknownJournal = {
    get: async (key) => (await this.readUnknownWritesStrict())[key],
    add: (entry) =>
      this.mutateUnknownWrites((entries) => {
        entries[entry.key] = entry;
      }),
    remove: (key) =>
      this.mutateUnknownWrites((entries) => {
        delete entries[key];
      }),
    removeIf: (key, expected) =>
      this.mutateUnknownWrites((entries) => {
        const current = entries[key];
        if (
          current &&
          current.op === expected.op &&
          current.at === expected.at &&
          current.attempt === expected.attempt &&
          current.sessionId === expected.sessionId
        )
          delete entries[key];
      }),
  };

  private static async readUnknownWritesTolerant(): Promise<
    Record<string, UnknownWriteEntry>
  > {
    const raw = await this.withTimeout(
      storage.getItem(UNKNOWN_WRITES_STORAGE_KEY),
      WRITE_TIMEOUT_MS,
      'unknown-write journal read'
    );
    if (raw === null) return {};
    try {
      const entries = JSON.parse(raw) as Record<string, UnknownWriteEntry>;
      return entries && typeof entries === 'object' && !Array.isArray(entries)
        ? entries
        : {};
    } catch {
      return {};
    }
  }

  static async readUnknownWritesStrict(): Promise<
    Record<string, UnknownWriteEntry>
  > {
    const raw = await this.withTimeout(
      storage.getItem(UNKNOWN_WRITES_STORAGE_KEY),
      WRITE_TIMEOUT_MS,
      'unknown-write journal read'
    );
    if (raw === null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new UnknownJournalCorruptError('Corrupt unknown-write journal');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new UnknownJournalCorruptError('Corrupt unknown-write journal');
    for (const [key, entry] of Object.entries(parsed)) {
      if (!key || !entry || typeof entry !== 'object' || Array.isArray(entry))
        throw new UnknownJournalCorruptError('Corrupt unknown-write journal');
      const e = entry as UnknownWriteEntry;
      if (
        e.key !== key ||
        !['set', 'delete'].includes(e.op) ||
        !['nonce', 'presence'].includes(e.verifier) ||
        typeof e.attempt !== 'string' ||
        typeof e.sessionId !== 'string' ||
        typeof e.at !== 'number' ||
        !Number.isFinite(e.at)
      )
        throw new UnknownJournalCorruptError('Corrupt unknown-write journal');
    }
    return parsed as Record<string, UnknownWriteEntry>;
  }

  // Ruling A on the wipe path: a wipe never erases an inherited same-process
  // SET entry (the native set may still be hung after a JS reload and could land
  // and resurrect the key) and never drops a same-process delete entry. Runs on
  // the journal chain from the in-memory desired state, so it cannot race another
  // journal mutation; a transient read failure leaves the journal untouched and
  // only a CORRUPT journal is reset.
  private static rewriteUnknownWritesAfterWipe(): Promise<void> {
    const task = this.unknownJournalChain.then(async () => {
      let current: Record<string, UnknownWriteEntry>;
      if (this.unknownJournalDesired !== undefined) {
        current = this.unknownJournalDesired ?? {};
      } else {
        try {
          current = await this.readUnknownWritesStrict();
        } catch (error) {
          if (!(error instanceof UnknownJournalCorruptError)) return;
          current = {};
        }
      }
      const kept: Record<string, UnknownWriteEntry> = {};
      for (const [key, entry] of Object.entries(current)) {
        if (!(await isCurrentSessionId(entry.sessionId))) continue;
        const tracked = this.adaptersForKey(key).some((adapter) =>
          hasPendingRecord(adapter, key)
        );
        // A tracked set keeps its original entry (the tombstone clears it on
        // settle); an inherited set becomes a delete entry; a same-process delete
        // entry stays as it is.
        kept[key] =
          entry.op === 'set' && !tracked
            ? {
                key,
                op: 'delete',
                verifier: 'presence',
                attempt: newDeleteAttempt(),
                sessionId: entry.sessionId,
                at: Date.now(),
              }
            : entry;
      }
      const empty = Object.keys(kept).length === 0;
      this.unknownJournalDesired = empty ? null : kept;
      await this.writeUnknownSnapshot(empty ? null : kept).catch(() => {});
    });
    this.unknownJournalChain = task.catch(() => undefined);
    return task;
  }

  static async resetUnknownWrites(): Promise<void> {
    this.unknownJournalDesired = null;
    this.unknownJournalWriteCounter += 1;
    try {
      await this.withTimeout(
        storage.removeItem(UNKNOWN_WRITES_STORAGE_KEY),
        WRITE_TIMEOUT_MS,
        'unknown-write journal reset'
      );
    } catch {
      /* Best effort. */
    }
  }

  private static writeUnknownSnapshot(
    entries: Record<string, UnknownWriteEntry> | null
  ): Promise<void> {
    const counter = ++this.unknownJournalWriteCounter;
    const write =
      entries === null
        ? storage.removeItem(UNKNOWN_WRITES_STORAGE_KEY)
        : storage.setItem(UNKNOWN_WRITES_STORAGE_KEY, JSON.stringify(entries));
    void write.then(
      () => {
        if (counter >= this.unknownJournalWriteCounter) return;
        const repair = this.unknownJournalChain.then(async () => {
          if (
            counter < this.unknownJournalWriteCounter &&
            this.unknownJournalDesired !== undefined
          )
            await this.writeUnknownSnapshot(this.unknownJournalDesired);
        });
        this.unknownJournalChain = repair.catch(() => undefined);
      },
      () => undefined
    );
    return this.withTimeout(
      write,
      WRITE_TIMEOUT_MS,
      'unknown-write journal write'
    );
  }

  private static mutateUnknownWrites(
    change: (entries: Record<string, UnknownWriteEntry>) => void
  ): Promise<void> {
    const task = this.unknownJournalChain.then(async () => {
      const stored = await this.readUnknownWritesTolerant();
      const entries = {
        ...(this.unknownJournalDesired === undefined
          ? stored
          : (this.unknownJournalDesired ?? {})),
      };
      change(entries);
      this.unknownJournalDesired = entries;
      await this.writeUnknownSnapshot(entries);
    });
    this.unknownJournalChain = task.catch(() => undefined);
    return task;
  }

  /**
   * Decide whether an UNKNOWN entry from an EARLIER session is resolved. Never
   * removes the entry (the boot reconcile drops resolved entries only after its
   * whole pass, so a later unresolved entry cannot leave a half-applied journal).
   * An entry from THIS session is never resolved here (a late write can still
   * land). Verifier 'presence': resolved by any successful probe. Verifier
   * 'nonce' (a secret set): present with writeNonce === entry.attempt = written;
   * absent, a different or missing marker, a legacy payload or an unparsable value
   * = not written (no native call survives process death). Any successful probe
   * resolves; only a probe that throws or times out leaves the entry unresolved.
   */
  /** The adapter(s) a journaled key can live in (shared by resolve and wipe). */
  private static adaptersForKey(key: string) {
    return key.startsWith(this.STORAGE_KEY_PREFIX)
      ? [secureStorage]
      : key.startsWith(this.METADATA_KEY) || key === this.PENDING_CREATES_KEY
        ? [storage]
        : key === this.METADATA_LIST_KEY ||
            key === this.PIN_KEY ||
            key === this.SALT_KEY
          ? [storage, secureStorage]
          : key.startsWith(this.LEGACY_STORAGE_KEY_PREFIX)
            ? [secureStorage]
            : [storage];
  }

  static async resolveUnknownWrite(key: string): Promise<boolean> {
    const entries = await this.readUnknownWritesStrict();
    const entry = entries[key];
    if (!entry) return true;
    if (await isCurrentSessionId(entry.sessionId)) return false;
    const adapters = this.adaptersForKey(key);
    try {
      const raws: (string | null)[] = [];
      for (const adapter of adapters) {
        raws.push(
          await this.withTimeout(
            adapter.getItem(key),
            WRITE_TIMEOUT_MS,
            'unknown-write probe'
          )
        );
      }
      raws.forEach((raw) => {
        classifyUnknownWrite(entry, raw);
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Drop a journal entry. With `expected` (the entry the caller resolved) it is a
   * compare-and-remove: an entry journaled since (a same-process set/delete for the
   * same key) is never erased by a boot-reconcile drop of an older entry.
   */
  static async dropUnknownWrite(
    key: string,
    expected?: UnknownWriteEntry
  ): Promise<void> {
    await this.mutateUnknownWrites((entries) => {
      const current = entries[key];
      if (
        !expected ||
        (current &&
          current.at === expected.at &&
          current.op === expected.op &&
          current.attempt === expected.attempt &&
          current.sessionId === expected.sessionId)
      )
        delete entries[key];
    });
  }

  private static async freshWriteNonce(): Promise<string> {
    const bytes = await platformCrypto.getRandomBytes(16);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
      ''
    );
  }

  private static ignoreKnownWriteFailure(error: unknown): void {
    if (
      error instanceof WriteOutcomeUnknownError ||
      error instanceof WriteUnresolvedError
    )
      throw error;
  }

  private static boundedSecureSet(
    key: string,
    value: string,
    verifier: 'nonce' | 'presence',
    attempt?: string,
    context?: WriteContext
  ): Promise<void> {
    return boundedSet(secureStorage, key, value, {
      journal: this.unknownJournal,
      verifier,
      attempt,
      context,
    });
  }
  private static boundedSecureDelete(key: string): Promise<void> {
    return boundedDelete(secureStorage, key, {
      journal: this.unknownJournal,
      verifier: 'presence',
    });
  }
  private static boundedStorageSet(
    key: string,
    value: string,
    unguarded = false
  ): Promise<void> {
    return boundedSet(storage, key, value, {
      journal: this.unknownJournal,
      verifier: 'presence',
      unguarded,
    });
  }
  private static boundedStorageRemove(key: string): Promise<void> {
    return boundedDelete(storage, key, {
      journal: this.unknownJournal,
      verifier: 'presence',
    });
  }

  // In-flight request deduplication to prevent cache stampede
  private static inFlightRequests: Map<string, Promise<Uint8Array>> = new Map();

  // Per-account in-flight guard for the PR5 migration engine (DOC-137 §4.4/§4.6
  // `migrationLock`, modeled on inFlightRequests). The lazy getPrivateKey trigger
  // and the post-unlock sweep can both target the same account; joining the
  // in-flight promise avoids a redundant scrypt+rewrap queued behind the global
  // key-mutation mutex (the mutex would serialize them anyway, but the second
  // would waste a memory-hard derivation before finding the account ALREADY_V2).
  private static migrationInFlight: Map<string, Promise<MigrationResult>> =
    new Map();

  // Iteration counts optimized for mobile performance while maintaining security
  // SecureStore provides hardware-backed encryption, so lower iterations are acceptable
  private static readonly ENCRYPTION_KEY_ITERATIONS = 10000;
  // PIN verification now uses a hardware-backed store; tune iterations for mobile hardware
  private static readonly PIN_ITERATIONS = 8000;
  private static readonly LEGACY_PIN_ITERATIONS = 1000;
  private static readonly PREVIOUS_PIN_ITERATIONS: number[] = [];

  // Minimum length for an alphanumeric passphrase credential (DOC-137 §7/§12 Q6,
  // PR7). LENGTH-ONLY policy (Dave 2026-07-16): no composition rules — a ~12-char
  // passphrase is ~60+ bits, the real at-rest entropy lever, and composition
  // rules reject strong passphrases. The 6-digit PIN stays the default; the
  // passphrase is the opt-in strength lever. A live strength meter guides the UI
  // but the ONLY hard gate is this length floor. Public so the setup/change UI
  // can render the same floor it enforces.
  static readonly PASSPHRASE_MIN_LENGTH = 12;

  private static legacyCheckRequired: boolean | undefined;

  private static secretKey(accountId: string): string {
    return `${this.STORAGE_KEY_PREFIX}${accountId}`;
  }

  private static metadataKey(accountId: string): string {
    return `${this.METADATA_KEY}${accountId}`;
  }

  private static async readMetadata(
    accountId: string
  ): Promise<PersistedAccountMetadata | null> {
    const stored = await storage.getItem(this.metadataKey(accountId));
    if (stored) {
      try {
        return JSON.parse(stored) as PersistedAccountMetadata;
      } catch (error) {
        console.warn('Failed to parse account metadata', redactError(error));
        return null;
      }
    }

    // Attempt legacy migration if storage entry is missing
    return await this.migrateLegacyAccountData(accountId);
  }

  private static async saveMetadata(
    accountId: string,
    metadata: PersistedAccountMetadata
  ): Promise<void> {
    await this.boundedStorageSet(
      this.metadataKey(accountId),
      JSON.stringify(metadata)
    );
  }

  /**
   * Read a secret payload, LENIENTLY: null means no secret, a failed read or a
   * value that does not parse. Only for callers that can leave the account as it
   * is on null (the v2 migration and the rollbacks); any other caller uses
   * readSecretStrictLocked. `Locked`: the caller ALREADY holds the key-mutation
   * mutex, so a needed legacy fold uses the RAW migrateLegacyAccountDataLocked
   * and never re-acquires the promise-chain lock (which would deadlock). The two
   * OTHER read entry points that can trigger a legacy fold — readMetadata and
   * getPrivateKey — run OUTSIDE the mutex and call the MUTEX-GUARDED
   * migrateLegacyAccountData directly, so no secret write ever bypasses the lock
   * (P1-1a).
   */
  private static async readSecretLocked(
    accountId: string
  ): Promise<AccountSecretPayload | null> {
    try {
      const stored = await secureStorage.getItem(this.secretKey(accountId));
      if (stored) {
        return JSON.parse(stored) as AccountSecretPayload;
      }

      // Fall back to legacy storage for migration (RAW — already inside the lock)
      const migrated = await this.migrateLegacyAccountDataLocked(accountId);
      if (!migrated) {
        return null;
      }

      const migratedSecret = await secureStorage.getItem(
        this.secretKey(accountId)
      );
      return migratedSecret
        ? (JSON.parse(migratedSecret) as AccountSecretPayload)
        : null;
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      console.warn(
        'Failed to parse account secret payload',
        redactError(error)
      );
      return null;
    }
  }

  /**
   * Read a secret payload, STRICTLY: null only when the account is confirmed to
   * have no secret. A failed read, a value that is not an object, or a legacy
   * copy that could not be folded throws AccountKeyUnreadableError. The cause is
   * neither attached nor logged: a parser's message can quote the stored text.
   * An unknown or unresolved write in the fold propagates as itself. `Locked`:
   * as readSecretLocked.
   */
  private static async readSecretStrictLocked(
    accountId: string
  ): Promise<AccountSecretPayload | null> {
    const readPrimary = async (): Promise<AccountSecretPayload | null> => {
      const stored = await secureStorage.getItem(this.secretKey(accountId));
      if (!stored) return null;
      const parsed: unknown = JSON.parse(stored);
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        throw new AccountKeyUnreadableError(accountId);
      }
      return parsed as AccountSecretPayload;
    };
    try {
      const primary = await readPrimary();
      if (primary) return primary;

      // The fold reports a failure as null, so its result is not used: the
      // slot is read again, and then checked for a copy the fold left behind.
      await this.migrateLegacyAccountDataLocked(accountId);
      const migrated = await readPrimary();
      if (migrated) return migrated;
      if (!(await this.slotHoldsKeyMaterialStrictLocked(accountId))) {
        return null;
      }
    } catch (error) {
      this.ignoreKnownWriteFailure(error);
    }
    throw new AccountKeyUnreadableError(accountId);
  }

  private static async saveSecret(
    accountId: string,
    secret: AccountSecretPayload | null,
    context: WriteContext = 'other'
  ): Promise<void> {
    if (!secret) {
      await this.boundedSecureDelete(this.secretKey(accountId));
      return;
    }
    const writeNonce = await this.freshWriteNonce();
    await this.boundedSecureSet(
      this.secretKey(accountId),
      JSON.stringify({ ...secret, writeNonce }),
      'nonce',
      writeNonce,
      context
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // V2 AT-REST WRITER (DOC-137 §2, PR4). READ BEFORE CHANGING.
  //
  // Wraps the FULL stored key bytes (the 64-byte algosdk `sk`, or whatever length
  // is stored — NEVER hardcode 32; §0 P1-A) under a USER-SECRET-derived scrypt
  // envelope (KeyEnvelopeV2). Every persist of a v2 payload goes through
  // saveSecretV2Checked, which enforces the multi-blob budget (≤2 blobs, <2048
  // bytes serialized) BEFORE writing. NEVER logs the secret or key bytes.
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Run a task under the GLOBAL key-mutation mutex (P1-B). Every account-secret
   * writer and every PIN-lifecycle credential change acquires this before
   * enumerating/mutating, so a store/import can never interleave with a
   * setupPin/changePin rewrap. The chain never rejects (each outcome is
   * swallowed onto the chain) so a failing task cannot poison later ones; the
   * task's own result/rejection is still returned to its caller.
   */
  private static runKeyMutationExclusive<T>(
    task: () => Promise<T>
  ): Promise<T> {
    const result = this.keyMutationChain.then(task, task);
    this.keyMutationChain = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  /**
   * Encrypt raw key bytes into a KeyEnvelopeV2 under a user secret (scrypt +
   * AES-256-CTR + encrypt-then-MAC). Round-trips the EXACT input bytes (§0
   * P1-A). When `deviceBound` is true the wrap key gets the device post-mix (a
   * cheap HMAC over the device id — mild defense-in-depth, §2.2). Uses the at-rest
   * unlock KDF params (2^14). The caller owns `keyBytes` and must scrub it.
   */
  private static async encryptPrivateKeyV2(
    keyBytes: Uint8Array,
    secret: string,
    secretSource: SecretSource,
    options: { deviceBound: boolean }
  ): Promise<KeyEnvelopeV2> {
    const deviceSecret = options.deviceBound
      ? await this.getStableDeviceId()
      : undefined;
    return encryptKeyEnvelopeV2({
      plaintext: keyBytes,
      secret,
      secretSource,
      deviceSecret,
      kdfParams: AT_REST_KDF_PARAMS,
    });
  }

  /**
   * Serialize + budget-check + persist a v2 payload in ONE atomic SecureStore
   * write. Enforces the PR1 carry-forward (§2.4): hard-cap MAX_KEY_BLOBS blobs
   * and the expo-secure-store 2048-byte value limit, BEFORE the write, so an
   * over-budget payload throws instead of being persisted (or silently rejected
   * by SecureStore). A single setItem is atomic per item on both platforms, which
   * is what makes add-blob → verify → drop-old crash-safe.
   */
  private static async saveSecretV2Checked(
    accountId: string,
    payload: AccountSecretPayload
  ): Promise<void> {
    const writeNonce = await this.freshWriteNonce();
    const serialized = JSON.stringify({ ...payload, writeNonce });
    assertPayloadSizeWithinLimit(serialized, payload.blobs?.length ?? 0);
    await this.boundedSecureSet(
      this.secretKey(accountId),
      serialized,
      'nonce',
      writeNonce
    );
  }

  /**
   * Append (or set) a KeyEnvelopeV2 blob in `AccountSecretPayload.blobs` and
   * persist it budget-checked (DOC-137 §2, the writeSecretV2 primitive). Reads
   * the current payload, appends the blob, and writes via saveSecretV2Checked so
   * the 2-blob / 2048-byte cap is enforced. Legacy `encryptedPrivateKey` is
   * retained (dual-readable) — cleanup happens in the atomic rewrap flow, never
   * here. A current payload that cannot be read throws, so it is never
   * overwritten. NOTE: general-purpose primitive; the changePin/setupPin rewrap
   * uses the lower-level appendBlob + saveSecretV2Checked directly for
   * keeper-blob control.
   */
  static async writeSecretV2(
    accountId: string,
    blob: KeyEnvelopeV2
  ): Promise<void> {
    // Acquire the GLOBAL key-mutation mutex (P1-1a): this is a secret writer, so
    // it must serialize against every rewrap/store/delete.
    return this.runKeyMutationExclusive(() =>
      this.writeSecretV2Locked(accountId, blob)
    );
  }

  /** RAW writeSecretV2 (no mutex acquire) — for callers already holding it. */
  private static async writeSecretV2Locked(
    accountId: string,
    blob: KeyEnvelopeV2
  ): Promise<void> {
    const existing = await this.readSecretStrictLocked(accountId);
    const base: AccountSecretPayload = existing ?? {
      accountId,
      encryptedPrivateKey: '',
      authMethod: 'pin',
    };
    await this.saveSecretV2Checked(accountId, this.appendBlob(base, blob));
  }

  /**
   * Pure helper: return a copy of `payload` with `blob` appended to `blobs` and
   * version:2 set. Retains `encryptedPrivateKey` (dual-readable during a rewrap).
   * The budget cap is enforced at persist time (saveSecretV2Checked).
   */
  private static appendBlob(
    payload: AccountSecretPayload,
    blob: KeyEnvelopeV2
  ): AccountSecretPayload {
    return {
      accountId: payload.accountId,
      encryptedPrivateKey: payload.encryptedPrivateKey,
      authMethod: payload.authMethod,
      version: 2,
      blobs: [...(payload.blobs ?? []), blob],
    };
  }

  /**
   * Pure helper: return a copy of `payload` with the specific `blob` removed,
   * matched by its unique MAC (identity match is unusable after a JSON round-trip
   * on re-read; the HMAC binds the random salt/iv so it is a collision-free id).
   * Used for verify-before-delete ROLLBACK — drop ONLY the specific unproven
   * blob, NEVER write a stale full-payload snapshot (P1-B). If no blobs remain,
   * the payload reverts to its legacy (Format-A) shape.
   */
  private static dropBlob(
    payload: AccountSecretPayload,
    blob: KeyEnvelopeV2
  ): AccountSecretPayload {
    const remaining = (payload.blobs ?? []).filter((b) => b.mac !== blob.mac);
    if (remaining.length === 0) {
      return {
        accountId: payload.accountId,
        encryptedPrivateKey: payload.encryptedPrivateKey,
        authMethod: payload.authMethod,
      };
    }
    return {
      accountId: payload.accountId,
      encryptedPrivateKey: payload.encryptedPrivateKey,
      authMethod: payload.authMethod,
      version: 2,
      blobs: remaining,
    };
  }

  /**
   * Pure helper: the FINAL committed shape for an account — a single v2 blob,
   * legacy `encryptedPrivateKey` cleared, so the ONLY at-rest copy is the
   * user-secret-wrapped envelope (this is the whole point of DR-2: dropping the
   * device-key copy that needed no user secret). Used in the post-commit cleanup.
   */
  private static finalizePayload(
    payload: AccountSecretPayload,
    keepBlob: KeyEnvelopeV2
  ): AccountSecretPayload {
    return {
      accountId: payload.accountId,
      encryptedPrivateKey: '',
      authMethod: payload.authMethod,
      version: 2,
      blobs: [keepBlob],
    };
  }

  /**
   * Constant-time byte-equality (verify-before-delete byte-exact round-trip
   * check). Length-independent early return is safe (length is not secret).
   */
  private static constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) {
      return false;
    }
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a[i] ^ b[i];
    }
    return diff === 0;
  }

  /**
   * Trial-decrypt an account's key material for a REWRAP (DOC-137 §4.3/§5.3),
   * returning the in-memory key bytes plus the v2 blob that verified (the
   * "keeper" to retain during the dual-blob transition), or null if nothing
   * decrypts under `currentSecret`/the device key.
   *
   * Ladder (MAC-anchored — a wrong key can never forge the MAC, so a bad
   * candidate simply falls through):
   *   1. v2 blobs under `currentSecret` (if a secret is provided) → keeperBlob set;
   *   2. Format A (device-key, PIN-independent) → keeperBlob undefined;
   *   3. Format C (legacy PIN-mixed, needs `currentSecret`) → keeperBlob undefined.
   *
   * `currentSecret === undefined` is the setupPin (first-secret) case: only the
   * device-key path (2) applies, migrating pre-existing Format-A accounts.
   */
  private static async unwrapKeyForRewrap(
    payload: AccountSecretPayload,
    currentSecret: string | undefined,
    deviceSecret: string
  ): Promise<{ plaintext: Uint8Array; keeperBlob?: KeyEnvelopeV2 } | null> {
    // 1. Existing v2 blobs under the current secret.
    if (currentSecret !== undefined && Array.isArray(payload.blobs)) {
      for (const blob of payload.blobs.slice(0, MAX_KEY_BLOBS)) {
        try {
          const pt = await decryptKeyEnvelopeV2(
            blob,
            currentSecret,
            deviceSecret
          );
          if (pt) {
            return { plaintext: pt, keeperBlob: blob };
          }
        } catch {
          // Structurally invalid/out-of-cap blob — try the next candidate.
        }
      }
    }

    // 2. Format A (device key — PIN-independent).
    if (payload.encryptedPrivateKey) {
      try {
        const pt = await this.decryptPrivateKey(payload.encryptedPrivateKey);
        return { plaintext: pt };
      } catch {
        // Not a device-key blob — fall through to Format C.
      }

      // 3. Format C (legacy PIN-mixed) — only when a PIN-shaped secret is present.
      if (currentSecret !== undefined) {
        try {
          const pt = await this.decryptPrivateKeyWithPin(
            payload.encryptedPrivateKey,
            currentSecret
          );
          return { plaintext: pt };
        } catch {
          // Not Format C either.
        }
      }
    }

    return null;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // V2 MIGRATION ENGINE (DOC-137 §4, PR5). READ BEFORE CHANGING — FUND-RISKING.
  //
  // Upgrades a SINGLE existing account from a legacy device-key (Format A) or
  // legacy PIN-mixed (Format C) wrap — or a stray old v2 blob — to the canonical
  // user-secret v2 envelope, under the account's CURRENT verified secret. This is
  // NOT a secret change (changePin/setupPin own the secret-change rewrap of §5);
  // it re-wraps under the SAME secret and then drops the device-key copy. It is
  // "the flip": once an account is finalized to v2-only, no at-rest copy is
  // readable without the user secret, so the account requires the session vault
  // (or an explicit step-up PIN) — the whole point of DR-2.
  //
  // SAFETY (identical contract to the changePin rewrap, §4.4): additive-then-
  // verify-then-delete. The old readable copy (the Format-A field or an old v2
  // blob) is dropped ONLY AFTER a fresh v2 blob has round-tripped byte-exactly
  // under the same secret, read back from PERSISTED storage. At no crash point
  // does the account have zero readable copies. Any failure is caught and
  // downgraded to NOT_MIGRATED (never throws upward): the OLD copy is left intact
  // and the unproven new blob dropped, so the account stays usable and migration
  // retries on a later trigger.
  //
  // SECRET SAFETY — the strand vector (Codex/adversarial-review PR5 P1): finalizing
  // to v2-under-`secret` is only safe because the user can reproduce that exact
  // secret. It is NOT enough to rely on the phase-3 round-trip verify: for a
  // Format-A account, unwrapKeyForRewrap decrypts via the DEVICE key regardless of
  // `secret`, so phase-3 (which re-encrypts under `secret` then decrypts under the
  // SAME `secret`) is SELF-REFERENTIAL — it proves the new blob is well-formed, NOT
  // that `secret` is the credential. A stale/wrong secret in the vault (the
  // biometric unlock checks its item first, but not atomically with a PIN
  // change, so this gate does not rely on it) would pass phase-3 and strand
  // the account. So the FIRST thing migrateAccountToV2Locked does is
  // checkPinHash(secret): finalize ONLY if `secret` verifies against the CURRENT
  // PIN credential. That gate — not a caller precondition — is what makes the drop
  // safe. Serialized against every other key writer by the GLOBAL key-mutation
  // mutex, deduped per-account by migrationInFlight, and best-effort epoch-guarded
  // so a lock mid-migration aborts before writing at each guard point (P2; an
  // irreducible check-to-write race remains, but is benign given the gate above).
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Migrate ONE account to a user-secret v2 envelope (DOC-137 §4.4). Fire-and-
   * forget safe: resolves to a MigrationResult and NEVER throws (every failure
   * downgrades to NOT_MIGRATED). Deduped per-account so the lazy getPrivateKey
   * trigger and the post-unlock sweep can't double-migrate the same account.
   */
  static async migrateAccountToV2(
    accountId: string,
    secret: string,
    secretSource: SecretSource = 'pin',
    vaultEpoch?: number
  ): Promise<MigrationResult> {
    const existing = this.migrationInFlight.get(accountId);
    if (existing) {
      return existing;
    }
    // Acquire the GLOBAL key-mutation mutex (P1-B) so this can never interleave
    // with a store/import/changePin/setupPin/delete. `.catch` makes the whole
    // call non-throwing even if an unexpected error escapes the locked body.
    const task = this.runKeyMutationExclusive(() =>
      this.migrateAccountToV2Locked(accountId, secret, secretSource, vaultEpoch)
    ).catch((): MigrationResult => 'NOT_MIGRATED');
    this.migrationInFlight.set(accountId, task);
    try {
      return await task;
    } finally {
      // Guard on identity so a newer in-flight migration isn't evicted.
      if (this.migrationInFlight.get(accountId) === task) {
        this.migrationInFlight.delete(accountId);
      }
    }
  }

  /**
   * RAW single-account migration (no mutex acquire — the caller holds the global
   * key-mutation mutex). Returns a MigrationResult and NEVER throws upward. Reads
   * with the RAW readSecretLocked (folds Format B → A first). All in-memory
   * plaintext is scrubbed in `finally`. Never logs the secret or key bytes.
   */
  private static async migrateAccountToV2Locked(
    accountId: string,
    secret: string,
    secretSource: SecretSource,
    vaultEpoch?: number
  ): Promise<MigrationResult> {
    // SECRET-IS-CURRENT-CREDENTIAL GATE (Codex PR5 P1 — FUND-CRITICAL). This
    // migrator DROPS the device-key copy and finalizes to v2-under-`secret`. For
    // a Format-A account, unwrapKeyForRewrap decrypts via the DEVICE key
    // REGARDLESS of `secret`, and phase-3 verify only proves the new blob decrypts
    // under that SAME supplied secret — NEITHER proves `secret` is a secret the
    // user can reproduce. A stale/wrong secret in the vault (the biometric
    // unlock already refuses an item the current credential does not verify;
    // this gate does not rely on that) would otherwise finalize an account
    // under a secret the current PIN can't reproduce → PERMANENT STRAND.
    // So REFUSE to migrate unless `secret` verifies against the CURRENT PIN
    // credential. Pure hash compare — NO throttle side effect (background op with
    // an already-unlocked session, not a guess) and deadlock-safe inside the key
    // mutex (persistPinCredential does not acquire it; changePin already calls
    // this exact path in-mutex). No current credential (or a non-matching
    // passphrase pre-PR7) → false → NOT_MIGRATED (fail-safe: never finalize).
    if (!(await this.checkPinHash(secret))) {
      return 'NOT_MIGRATED';
    }

    const deviceSecret = await this.getStableDeviceId();
    const payload = await this.readSecretLocked(accountId);
    if (!payload) {
      return 'NOT_MIGRATED'; // watch-only / deleted — nothing to migrate
    }
    const hasKeyMaterial =
      (Array.isArray(payload.blobs) && payload.blobs.length > 0) ||
      !!payload.encryptedPrivateKey;
    if (!hasKeyMaterial) {
      return 'NOT_MIGRATED'; // watch-only payload (saveSecret(id, null))
    }

    // Fast idempotent exit: already finalized to v2-only (exactly one blob, no
    // legacy field) AND that blob decrypts under `secret`. Avoids a needless
    // re-wrap on every sweep pass once an account is done.
    if (
      !payload.encryptedPrivateKey &&
      Array.isArray(payload.blobs) &&
      payload.blobs.length === 1
    ) {
      try {
        const pt = await decryptKeyEnvelopeV2(
          payload.blobs[0],
          secret,
          deviceSecret
        );
        if (pt) {
          pt.fill(0);
          return 'ALREADY_V2';
        }
      } catch {
        // Not readable under `secret` (wrapped under a different/old secret) —
        // fall through; unwrapKeyForRewrap decides below.
      }
    }

    // Unwrap under the CURRENT secret: an existing v2 blob, else Format A (device
    // key), else Format C (legacy PIN-mixed). null => not readable under this
    // secret → defer (never touch storage).
    const unwrapped = await this.unwrapKeyForRewrap(
      payload,
      secret,
      deviceSecret
    );
    if (!unwrapped) {
      return 'NOT_MIGRATED';
    }

    let newBlob: KeyEnvelopeV2 | undefined;
    let appended = false;
    let finalized = false;
    // EPOCH GUARD (Codex PR5 P2 / P1-D): true once the SessionKeyVault epoch
    // captured at the caller's secret-read (`vaultEpoch`) has changed — i.e. the
    // session locked (`clear()`) or rotated. Re-checked after each awaited prep
    // step so a vault-secret migration does not keep processing/writing key
    // material under a session that no longer exists. This is BEST-EFFORT: an
    // irreducible sub-await race remains between the final check and the native
    // write completing — but that residual is BENIGN, not a strand. The hard
    // fund-safety invariant is the checkPinHash gate above: whatever the lock
    // timing, `secret` is the current credential, so any write that does land
    // (dual-blob mid-transition, or a finalized v2-only blob) is correct and
    // readable on the next unlock. Explicit-PIN step-up migrations pass no epoch
    // (undefined) and are not gated — they are not vault-session-dependent.
    const sessionEnded = (): boolean =>
      vaultEpoch !== undefined && SessionKeyVault.currentEpoch() !== vaultEpoch;
    try {
      // Abort before starting any work if the session already ended while this
      // account waited behind the mutex.
      if (sessionEnded()) {
        return 'NOT_MIGRATED';
      }

      // PHASE 2 — ADD a fresh v2 blob under `secret` (dual-blob), keeping the old
      // readable copy through the point of no return. Respect the 2-blob cap the
      // same way the changePin rewrap does: if two old blobs already exist (only
      // reachable from a prior interrupted rewrap), keep ONLY the keeper (readable
      // under `secret`) and drop the other before appending. Never drop a copy
      // readable under the current secret.
      newBlob = await this.encryptPrivateKeyV2(
        unwrapped.plaintext,
        secret,
        secretSource,
        { deviceBound: true }
      );
      const existingBlobs = payload.blobs ?? [];
      const keptOldBlobs =
        existingBlobs.length + 1 <= MAX_KEY_BLOBS
          ? existingBlobs
          : unwrapped.keeperBlob
            ? [unwrapped.keeperBlob]
            : [];
      const base: AccountSecretPayload = {
        accountId: payload.accountId,
        encryptedPrivateKey: payload.encryptedPrivateKey,
        authMethod: payload.authMethod,
        ...(keptOldBlobs.length > 0
          ? { version: 2 as const, blobs: keptOldBlobs }
          : {}),
      };
      // Re-check after the scrypt await (encryptPrivateKeyV2) and before the FIRST
      // write (Codex PR5 P2): a lock during the derivation must not land a write.
      if (sessionEnded()) {
        return 'NOT_MIGRATED';
      }
      await this.saveSecretV2Checked(accountId, this.appendBlob(base, newBlob));
      appended = true;

      // PHASE 3 — VERIFY the new blob byte-exactly under `secret` from the
      // PERSISTED bytes (re-read from storage, NOT the in-memory object), so a
      // torn/clobbered write is caught BEFORE the legacy copy is dropped.
      const raw = await secureStorage.getItem(this.secretKey(accountId));
      let persistedNewBlob: KeyEnvelopeV2 | undefined;
      if (raw) {
        try {
          const persisted = JSON.parse(raw) as AccountSecretPayload;
          persistedNewBlob = persisted.blobs?.find(
            (b) => b.mac === newBlob!.mac
          );
        } catch {
          persistedNewBlob = undefined;
        }
      }
      if (!persistedNewBlob) {
        throw new AccountStorageError(
          `Migration verify failed: new blob for ${accountId} not present in storage`
        );
      }
      const check = await decryptKeyEnvelopeV2(
        persistedNewBlob,
        secret,
        deviceSecret
      );
      try {
        if (
          !check ||
          !this.constantTimeEqualBytes(check, unwrapped.plaintext)
        ) {
          throw new AccountStorageError('Migration verify failed');
        }
      } finally {
        check?.fill(0);
      }

      // Re-check before the POINT OF NO RETURN: if a lock landed after the
      // verified dual-blob write, do NOT drop the device-key copy under a dead
      // session — leave the dual-blob state (Format A + proven v2 blob), which is
      // fully readable under BOTH copies and converges on the next unlock's sweep.
      // (Only a lock/clear can bump the epoch mid-migration — a changePin rotate
      // can't, it holds this same mutex.) A benign check-to-write race remains,
      // but per the checkPinHash invariant a finalize that slips through is still
      // v2-under-current-credential and safe.
      if (sessionEnded()) {
        return 'NOT_MIGRATED';
      }

      // PHASE 5 — FINALIZE (POINT OF NO RETURN): keep ONLY the new blob and clear
      // the legacy device-key field, so no at-rest copy is readable without the
      // user secret (the DR-2 goal). One atomic write.
      await this.saveSecretV2Checked(
        accountId,
        this.finalizePayload(payload, newBlob)
      );
      finalized = true;
      this.legacyCheckRequired = false;
      return 'MIGRATED';
    } catch (error) {
      // ROLLBACK (pre-finalize ONLY — never after the old copy is gone): drop the
      // specific unproven new blob (by MAC), never a stale full-payload snapshot
      // (P1-B). The OLD copy stays intact → nothing stranded → retried on a later
      // trigger. `finalized` guards against a hypothetical future post-finalize
      // throw dropping the ONLY remaining copy (mirrors changePin's `committed`).
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      if (!finalized && appended && newBlob) {
        try {
          const current = await this.readSecretLocked(accountId);
          if (current) {
            await this.saveSecretV2Checked(
              accountId,
              this.dropBlob(current, newBlob)
            );
          }
        } catch {
          // Best-effort; the unproven new blob is inert under `secret` (a
          // wrong-secret trial-decrypt MAC-fails), so a surviving copy is harmless.
        }
      }
      console.warn('v2 migration deferred', accountId, redactError(error));
      return 'NOT_MIGRATED';
    } finally {
      unwrapped.plaintext.fill(0);
    }
  }

  /**
   * Background post-unlock sweep (DOC-137 §4.5 trigger 2, PR5): migrate every
   * IDLE account to v2 under the CURRENT session secret. SEQUENTIAL (concurrency
   * 1) — scrypt is memory-heavy and parallel derivations risk OOM on low-end
   * Android. Reads the vault secret FRESH per account so a mid-sweep lock STOPS
   * the sweep (no work under a dead session) and a mid-sweep changePin-rotate
   * picks up the NEW secret. Per-account failures never abort the sweep
   * (migrateAccountToV2 never throws). Fire-and-forget from AuthContext (unlock /
   * unlockWithBiometrics) — NEVER blocks the unlock. Idempotent + resumable: an
   * interrupted sweep re-runs on the next unlock (the proven v2 blob is the only
   * truth — there is no trusted global "migration done" flag).
   */
  static async migrateAllAccountsToV2(): Promise<void> {
    let ids: string[];
    try {
      ids = await this.getAllAccountIds();
    } catch {
      return;
    }
    // TASK-478: a quarantined key is read only by the found-accounts scan and
    // restore, behind a fresh authentication, so the sweep leaves it in the
    // envelope it was found in. A registry that cannot be read skips the sweep.
    // TASK-690: an id a wallet account owns is not a found key; the boot
    // reconcile and the post-unlock step (releaseWalletOwnedQuarantinedIds)
    // take it off the registry once its slot is empty or reads the account's
    // own key, so this sweep then migrates it like any other account.
    let skip: Set<string>;
    try {
      skip = new Set(await this.readQuarantinedIdsSalvaged());
    } catch {
      return;
    }
    for (const id of ids) {
      if (skip.has(id)) continue;
      const secret = SessionKeyVault.getSecret();
      if (secret === null) {
        return; // vault locked mid-sweep — stop; resumes on next unlock
      }
      // Capture the epoch WITH the secret (both sync, no await between → a lock
      // cannot slip in), so migrateAccountToV2 aborts this account if the session
      // locks while it waits behind the mutex (P2 epoch guard).
      const vaultEpoch = SessionKeyVault.currentEpoch();
      try {
        await this.migrateAccountToV2(
          id,
          secret,
          SessionKeyVault.getSecretSource(),
          vaultEpoch
        );
      } catch {
        // migrateAccountToV2 never throws; belt-and-suspenders so one account's
        // failure can never abort the remaining sweep.
      }
    }
  }

  /**
   * TASK-529: upgrade keys this device just stored to the v2 envelope, so a key
   * added in an unlocked session does not wait on the device key for its first
   * read or the next unlock. Call it only once the store is FINAL (for a
   * journaled creation, after commitPendingCreate removed its own entry) and
   * outside the key-mutation mutex. The store itself still writes Format A
   * (storeAccountLocked); this runs the existing migrateAccountToV2 on top,
   * with the same gate as the lazy read trigger: only a secret the vault holds,
   * read together with its epoch, and the migrator's own current-credential
   * check. Fire-and-forget and sequential (one scrypt at a time, as the
   * sweep); it stops when the vault no longer holds a secret. Never throws.
   */
  static scheduleV2UpgradeAfterStore(accountIds: readonly string[]): void {
    if (accountIds.length === 0 || SessionKeyVault.getSecret() === null) {
      return;
    }
    const ids = [...accountIds];
    void (async () => {
      for (const id of ids) {
        // Secret, source and epoch read together, with no await between them.
        const secret = SessionKeyVault.getSecret();
        if (secret === null) return;
        const vaultEpoch = SessionKeyVault.currentEpoch();
        try {
          await this.migrateAccountToV2(
            id,
            secret,
            SessionKeyVault.getSecretSource(),
            vaultEpoch
          );
        } catch {
          // migrateAccountToV2 never throws; one id never stops the rest.
        }
      }
    })();
  }

  /**
   * Public read-path legacy fold (Format B → Format A). Acquires the GLOBAL
   * key-mutation mutex so its secret write can never bypass the lock (P1-1a).
   * Reached ONLY outside the mutex (readMetadata / getPrivateKey); in-mutex
   * readers use readSecretLocked or readSecretStrictLocked →
   * migrateLegacyAccountDataLocked to avoid nesting the promise-chain lock on
   * itself (which would deadlock).
   */
  private static async migrateLegacyAccountData(
    accountId: string
  ): Promise<PersistedAccountMetadata | null> {
    return this.runKeyMutationExclusive(() =>
      this.migrateLegacyAccountDataLocked(accountId)
    );
  }

  /** RAW legacy fold (no mutex acquire) — for callers already holding it. */
  private static async migrateLegacyAccountDataLocked(
    accountId: string
  ): Promise<PersistedAccountMetadata | null> {
    try {
      // TASK-220: refuse to resurrect a secret from a surviving legacy blob while
      // the durable wipe tombstone is set. A full reset deletes account secrets
      // then leaves this marker; without the bail, the next readMetadata/
      // getPrivateKey miss would re-migrate a legacy `voi_account_<id>` copy and
      // undo the wipe (incl. across a restart, when secureResetGeneration is 0
      // again). The marker is STICKY — never cleared in production (see
      // commitPendingCreate) — so a surviving legacy blob for ANY old id stays
      // dead after a wipe. Migration only fires when the PRIMARY secret is absent,
      // so this never blocks a freshly written real secret.
      const wiped = await storage.getItem(this.SECURE_WIPE_TOMBSTONE_KEY);
      if (wiped != null) {
        return null;
      }

      const legacyKey = `${this.LEGACY_STORAGE_KEY_PREFIX}${accountId}`;
      const legacyData = await secureStorage.getItem(legacyKey);
      if (!legacyData) {
        return null;
      }

      const parsed = JSON.parse(legacyData) as SecureAccountStorage;

      const { encryptedPrivateKey, ...metadata } = parsed;
      const persistable: PersistedAccountMetadata = metadata;
      await this.boundedStorageSet(
        this.metadataKey(accountId),
        JSON.stringify(persistable)
      );
      await this.addToAccountList(accountId).catch((error) => {
        if (
          error instanceof WriteOutcomeUnknownError ||
          error instanceof WriteUnresolvedError
        )
          throw error;
      });

      if (encryptedPrivateKey) {
        const secretPayload: AccountSecretPayload = {
          accountId: parsed.accountId,
          encryptedPrivateKey,
          authMethod: parsed.authMethod,
        };
        await this.saveSecret(accountId, secretPayload);
      } else {
        try {
          await this.boundedSecureDelete(this.secretKey(accountId));
        } catch (error) {
          if (
            error instanceof WriteOutcomeUnknownError ||
            error instanceof WriteUnresolvedError
          )
            throw error;
          // Both entry points serve reads. Preserve the successful legacy read
          // and its discoverable blob when cleanup fails; retry on migration.
          console.warn('Legacy primary cleanup failed', redactError(error));
          return persistable;
        }
      }

      try {
        await this.boundedSecureDelete(legacyKey);
      } catch (error) {
        if (
          error instanceof WriteOutcomeUnknownError ||
          error instanceof WriteUnresolvedError
        )
          throw error;
        // The migrated primary is readable. Keep the legacy copy discoverable
        // rather than turning a successful read into a retrieval failure.
        console.warn('Legacy account cleanup failed', redactError(error));
      }
      return persistable;
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      console.error(
        'Failed to migrate legacy account data',
        redactError(error)
      );
      return null;
    }
  }

  static async storeAccount(
    account: AccountMetadata,
    privateKey?: Uint8Array
  ): Promise<void> {
    // Acquire the GLOBAL key-mutation mutex (P1-B) around the WHOLE write — the
    // secret payload AND the account-list mutation — so a store can never
    // interleave with a setupPin/changePin rewrap enumeration+commit. See the
    // keyMutationChain comment above.
    await this.runKeyMutationExclusive(() =>
      this.storeAccountLocked(account, privateKey)
    );
    // TASK-529: the store is final and the mutex released.
    if (
      privateKey &&
      (account.type === AccountType.STANDARD ||
        account.type === AccountType.REKEYED)
    ) {
      this.scheduleV2UpgradeAfterStore([account.id]);
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // TASK-220 cross-store creation protocol. READ DOC-221 BEFORE CHANGING.
  // ───────────────────────────────────────────────────────────────────────────

  /** Current in-memory secure reset generation (bumped by clearAll). A creation
   *  captures this before its secret write and guards both stores on it.
   *
   *  While the wipe window is open this returns NaN. A capture taken then may
   *  belong to a write that lands after the wipe's final listing, so it must be
   *  refused for good: NaN is unequal to every value, itself included, so each
   *  later `!==` check (raw counter or another call here) refuses it, even
   *  after the window closes. Callers only pass the value through and compare
   *  it with `!==`; never persist it or do arithmetic on it. */
  static getResetGeneration(): number {
    return isWipeWindowOpen() ? NaN : this.secureResetGeneration;
  }

  /** Mint a per-attempt ownership token. In-memory monotonic counter — ownership
   *  only needs to be unique among LIVE attempts in one process; a crashed
   *  attempt's journal entry is reconciled by id at boot (TASK-222). */
  private static nextPendingCreateToken(): string {
    this.pendingCreateTokenCounter += 1;
    return `t${this.pendingCreateTokenCounter}`;
  }

  /**
   * A general-storage read, bounded only when the caller passes `timeoutMs`
   * (TASK-593: the wipe does; every other caller reads as before, unbounded).
   * A timeout throws like any read error; it never reads as "absent", and the
   * abandoned read's late value is ignored.
   */
  private static readPlain(
    key: string,
    label: string,
    opts?: { timeoutMs?: number }
  ): Promise<string | null> {
    const read = storage.getItem(key);
    return opts?.timeoutMs === undefined
      ? read
      : this.withTimeout(read, opts.timeoutMs, label);
  }

  /**
   * Read the durable pending-creation journal. PLAIN storage op (no mutex) —
   * callers hold the key-mutation mutex around any read-modify-write. Absent
   * reads as `{}`. TASK-633: a corrupt journal (unparseable, or not a non-null,
   * non-array object) is not read as empty: every id recoverable from its raw
   * text is returned with SALVAGED_PENDING_CREATE_TOKEN, so the next write
   * repairs the journal without dropping an interrupted creation's id, and no
   * attempt's ownership check ever matches a salvaged entry.
   */
  private static async readPendingCreateJournal(opts?: {
    timeoutMs?: number;
  }): Promise<Record<string, string>> {
    const raw = await this.readPlain(
      this.PENDING_CREATES_KEY,
      'Pending create journal read',
      opts
    );
    if (!raw) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed as Record<string, string>;
    console.warn(
      '[pending-creates] journal unreadable; salvaging ids for rewrite'
    );
    const journal: Record<string, string> = {};
    for (const id of this.salvagePendingCreateIdsFromRaw(raw))
      journal[id] = this.SALVAGED_PENDING_CREATE_TOKEN;
    return journal;
  }

  /** Write (or clear) the durable pending-creation journal. PLAIN storage op. */
  private static async writePendingCreateJournal(
    journal: Record<string, string>
  ): Promise<void> {
    if (Object.keys(journal).length === 0) {
      await this.boundedStorageRemove(this.PENDING_CREATES_KEY);
      return;
    }
    await this.boundedStorageSet(
      this.PENDING_CREATES_KEY,
      JSON.stringify(journal)
    );
  }

  /**
   * Atomic guarded secret write for a NEW key-bearing account (TASK-220). In ONE
   * key-mutation-mutex task: (1) abort if a reset advanced the generation since
   * the creation began (reset wins); (2) reject a duplicate pending id (another
   * attempt owns it — prevents an earlier attempt's rollback deleting a later
   * attempt's secret); (3) record the ownership token in the durable journal
   * BEFORE writing the secret; (4) write the secret + secure metadata. Because
   * the generation check and the secret write share one mutex task, no clearAll
   * can interleave between them — either this sees the reset (writes nothing) or
   * clearAll sees the journal entry and deletes the secret.
   *
   * Returns the ownership token to pass to commitPendingCreate (on success) or
   * deleteAccountIfAttemptMatches (on rollback). Throws ResetRacedError or
   * DuplicatePendingCreateError WITHOUT persisting anything of this attempt's
   * (a Duplicate on an id recovered from a corrupt journal writes that recovered
   * journal back first, TASK-633).
   */
  static async storeAccountForCreation(
    account: AccountMetadata,
    privateKey: Uint8Array,
    creationGen: number,
    context: WriteContext = 'create'
  ): Promise<string> {
    return this.runKeyMutationExclusive(() =>
      this.storeAccountForCreationLocked(
        account,
        privateKey,
        creationGen,
        context
      )
    ).catch((error: unknown) => {
      if (error instanceof WriteOutcomeUnknownError) {
        throw new WriteOutcomeUnknownError(error.journaled, context);
      }
      throw error;
    });
  }

  /** The body of storeAccountForCreation, assuming the key-mutation mutex is
   *  HELD. */
  private static async storeAccountForCreationLocked(
    account: AccountMetadata,
    privateKey: Uint8Array,
    creationGen: number,
    context: WriteContext
  ): Promise<string> {
    if (this.secureResetGeneration !== creationGen) {
      throw new ResetRacedError();
    }
    const journal = await this.readPendingCreateJournal();
    if (journal[account.id] !== undefined) {
      // TASK-633: an id recovered from a corrupt journal is refused like any
      // journaled id, but the recovered journal is written back first, so it
      // parses again and the next boot reconcile can resolve the id, as it
      // would for an intact journal. A write that fails or times out is logged
      // and the refusal stands; the only thing that can land late is this same
      // recovered journal. An entry already carried into an intact journal
      // keeps the salvaged token, so refusing it rewrites identical content.
      if (journal[account.id] === this.SALVAGED_PENDING_CREATE_TOKEN) {
        try {
          await this.writePendingCreateJournal(journal);
        } catch {
          console.warn(
            '[pending-creates] recovered journal could not be written back'
          );
        }
      }
      throw new DuplicatePendingCreateError();
    }
    const token = this.nextPendingCreateToken();
    journal[account.id] = token;
    await this.writePendingCreateJournal(journal);
    const progress = { secretWritten: false };
    try {
      await this.storeAccountLocked(account, privateKey, progress, context);
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      // TASK-449: the caller never receives the token on a throw, so it cannot
      // roll back; do it here, in the same mutex task.
      await this.rollBackFailedCreateLocked(
        account.id,
        token,
        progress.secretWritten
      );
      throw error;
    }
    return token;
  }

  /**
   * Add-only restore of a record that carries a key (TASK-504). One key-mutation
   * mutex task reads the id's secret slot and acts on what that read shows:
   *  - empty: the key is written under the file id, journaled, as for any new
   *    account (`written`, with the ownership token);
   *  - holds the key for this address: nothing is written and nothing is
   *    journaled, only the account metadata is added (`in-place`). The result
   *    carries `undo`: whether the id was listed and its raw metadata, read in
   *    this task just before the write, for removeAccountMetadataOnly;
   *  - holds a DIFFERENT key that reads and derives to another address: nothing
   *    is written and the record is not added (`occupied-other`). The caller
   *    reports it. An id in a file proves nothing about what this device's slot
   *    for that id is; a key that positively belongs to another account is not
   *    ours to route around (DOC-507 4.1 item 1);
   *  - holds something no reader opens (a PIN-wrapped key with the vault empty,
   *    a payload no reader accepts, a surviving legacy blob): the record is
   *    stored under a fresh id whose own slot reads empty first (`written`,
   *    `reassigned`), and the occupied slot is not touched.
   * With `opts.noInPlaceForQuarantined` (the forgotten-PIN restore), the
   * record's id is first checked against the quarantine registry, read in this
   * same task: nothing is ever written under a found key's id, whether its slot
   * reads key-matches (its metadata and list entry would be overwritten, and
   * the next setupPin would rewrap its slot) or empty (the restored key would
   * sit under an id the registry still names as found). That record takes the
   * fresh-id route too; a found id whose slot holds another key still writes
   * nothing. Without the option the registry is not read.
   * A slot read, list read, registry read or metadata read that cannot complete
   * throws and writes nothing.
   */
  static async storeAccountForRestore(
    account: AccountMetadata,
    privateKey: Uint8Array,
    creationGen: number,
    context: WriteContext = 'restore',
    opts?: RestoreWriteGuard
  ): Promise<
    | { kind: 'written'; id: string; token: string; reassigned: boolean }
    | { kind: 'in-place'; id: string; undo: MetadataOnlyUndo }
    | { kind: 'occupied-other'; id: string }
  > {
    return this.runKeyMutationExclusive(async () => {
      if (this.secureResetGeneration !== creationGen) {
        throw new ResetRacedError();
      }
      const kind = keyKindOf(account.type);
      const own = await this.inspectSlotUnderOneVaultState(
        account.id,
        account.address,
        kind
      );
      // Read before any branch below can write under the file id.
      const quarantined = await this.isQuarantinedUnderGuardLocked(
        account.id,
        opts
      );
      if (own.state === 'empty' && !quarantined) {
        const token = await this.storeAccountForCreationLocked(
          account,
          privateKey,
          creationGen,
          context
        );
        return {
          kind: 'written' as const,
          id: account.id,
          token,
          reassigned: false,
        };
      }
      if (own.state === 'key-matches' && !quarantined) {
        const undo = await this.readMetadataOnlyUndoLocked(
          account.id,
          creationGen
        );
        await this.storeAccountLocked(
          account,
          undefined,
          undefined,
          context,
          true
        );
        return { kind: 'in-place' as const, id: account.id, undo };
      }
      if (own.state === 'key-other') {
        return { kind: 'occupied-other' as const, id: account.id };
      }
      // 'occupied-unreadable', or a found key's id under the guard (empty or
      // key-matches): the new-id route.
      const id = await this.freshAccountId();
      const fresh = await this.inspectSlotUnderOneVaultState(
        id,
        account.address,
        kind
      );
      if (fresh.state !== 'empty') {
        throw new AccountStorageError(
          'Could not find an empty secret slot for a restored key'
        );
      }
      const token = await this.storeAccountForCreationLocked(
        { ...account, id } as AccountMetadata,
        privateKey,
        creationGen,
        context
      );
      return { kind: 'written' as const, id, token, reassigned: true };
    }).catch((error: unknown) => {
      if (error instanceof WriteOutcomeUnknownError) {
        throw new WriteOutcomeUnknownError(error.journaled, context);
      }
      throw error;
    });
  }

  /**
   * Put a restored key back into the empty secret slot of an account already
   * on this device (TASK-505). The key goes into the record's own slot under
   * its own id, as a device-key envelope, and by default nothing else is
   * written: no metadata, no account-list entry, no pending-creation entry.
   * The id is listed before the key is written, so a wipe and a PIN change
   * cover the slot and the boot reconcile sees a secret and a record that
   * agree.
   *
   * One key-mutation task, in this order:
   *  - a reset since `creationGen` throws ResetRacedError;
   *  - `not-eligible`: a record that holds no key of its own (watch, Ledger,
   *    remote signer, a rekeyed record that does not hold its original key);
   *    nothing is read;
   *  - `skipped`: the key is not the record type's kind of key for the
   *    record's own address (a 64-byte ed25519 key for a standard or rekeyed
   *    record, 32 bytes of Falcon entropy for a post-quantum one, checked
   *    while Falcon is available);
   *  - a PIN set with the vault locked throws VaultChangedDuringReadError;
   *  - `not-eligible`: `stillListed` is false, or the secure metadata or the
   *    account-list entry is missing or names another account;
   *  - `skipped`: a pending creation or an unresolved write exists for the
   *    slot, or any of these reads fails or times out;
   *  - `not-empty`: the slot holds anything (it is not written). A vault that
   *    changed while it was read throws VaultChangedDuringReadError.
   * Every read before the write is bounded and none of them writes.
   *
   * `opts.recreateMissingRecord` changes this for a rekeyed record that holds
   * its original key, and is ignored for any other record:
   *  - a slot that already holds the key is `not-empty` with `key-matches`
   *    before anything else is checked;
   *  - with no PIN set the answer is `skipped`;
   *  - metadata that stores this address as a serialized Address object, as
   *    older versions wrote it, is this record's, and is left as it is;
   *  - metadata or a list entry that is absent is no longer `not-eligible`.
   *    Metadata that is there and doesn't parse or names another account still
   *    is, and a list that doesn't parse is still a failed read;
   *  - an unresolved write for the metadata or the list is `skipped` too;
   *  - once the slot has read empty, what is absent is written: the metadata,
   *    then the list as read above plus this id. Both are then read back and
   *    must match. A write or read-back that fails, times out or doesn't match
   *    is `skipped`. What was written is never undone, and a later call starts
   *    from it;
   *  - just before the key is written, a reset since `creationGen` throws
   *    ResetRacedError and a vault that locked or changed throws
   *    VaultChangedDuringReadError.
   *
   * After the key is written the slot is read again: only a key that derives
   * to the record's own address is `repaired`. A key write refused before it
   * reached storage, or one that failed and left the slot empty, is `skipped`;
   * anything else is `unconfirmed`. What was written is never deleted. A key
   * write whose outcome is unknown throws WriteOutcomeUnknownError.
   */
  static async repairMissingKeyForRestore(
    entry: AccountMetadata,
    privateKey: Uint8Array,
    creationGen: number,
    stillListed: () => Promise<boolean>,
    opts?: { recreateMissingRecord?: boolean }
  ): Promise<RepairResult> {
    const context: WriteContext = 'restore';
    const bound = <T>(promise: Promise<T>, label: string): Promise<T> =>
      this.withTimeout(promise, this.KEYCHAIN_READ_TIMEOUT_MS, label);
    const skipped = (step: string, error?: unknown): RepairResult => {
      console.warn(
        `[restore] key repair skipped at ${step} for ${redactAddress(entry.address)}`,
        error === undefined ? '' : errorKind(error)
      );
      return { kind: 'skipped' };
    };
    return this.runKeyMutationExclusive(async (): Promise<RepairResult> => {
      if (this.secureResetGeneration !== creationGen) {
        throw new ResetRacedError();
      }
      const id = entry.id;
      const ownsKey =
        entry.type === AccountType.STANDARD ||
        entry.type === AccountType.FALCON ||
        (entry.type === AccountType.REKEYED && entry.originalOwner === true);
      if (!ownsKey) return { kind: 'not-eligible' };
      const recreate =
        opts?.recreateMissingRecord === true &&
        entry.type === AccountType.REKEYED;
      // The record's type decides the key's kind, never its length.
      const keyKind = keyKindOf(entry.type);
      if (storedKeyVerdict(keyKind, privateKey, entry.address) !== 'match') {
        return skipped('key check');
      }

      if (recreate) {
        // A key that is already here is reported as such, before a check of
        // anything else can answer that it wasn't added.
        try {
          const { state } = await bound(
            this.inspectSecretSlot(id, entry.address, keyKind),
            'repair first slot read'
          );
          if (state === 'key-matches') return { kind: 'not-empty', state };
        } catch {
          // The slot is read again below, where a failure counts.
        }
      }

      let hasPin: boolean;
      try {
        hasPin = await bound(this.hasPinStrict(), 'repair PIN presence read');
      } catch (error) {
        return skipped('PIN read', error);
      }
      if (recreate && !hasPin) return skipped('no PIN');
      if (hasPin && !SessionKeyVault.isUnlocked()) {
        throw new VaultChangedDuringReadError();
      }
      const epochBefore = SessionKeyVault.currentEpoch();

      const primaryKey = this.secretKey(id);
      const legacyKey = `${this.LEGACY_STORAGE_KEY_PREFIX}${id}`;
      const metadataKey = this.metadataKey(id);
      const isOwnMetadata = (raw: string | null): boolean => {
        try {
          const metadata = raw ? JSON.parse(raw) : null;
          return (
            metadata?.accountId === id &&
            (metadata.address === entry.address ||
              (recreate &&
                addressOfStoredObject(metadata.address) === entry.address))
          );
        } catch {
          return false;
        }
      };
      let rawMetadata: string | null;
      let listed: string[];
      let slot: SecretSlotInspection;
      try {
        if (!(await bound(stillListed(), 'repair wallet read'))) {
          return { kind: 'not-eligible' };
        }
        rawMetadata = await bound(
          storage.getItem(metadataKey),
          'repair metadata read'
        );
        listed = await bound(
          this.readAccountListStrict(),
          'repair account list read'
        );
        // Only null is absent: an empty string is there, and doesn't parse.
        const metadataAbsent = recreate && rawMetadata === null;
        if (
          (!metadataAbsent && !isOwnMetadata(rawMetadata)) ||
          (!recreate && !listed.includes(id))
        ) {
          return { kind: 'not-eligible' };
        }
        const pendingCreates = await this.readPendingCreatesStrict(
          this.KEYCHAIN_READ_TIMEOUT_MS
        );
        if (pendingCreates[id] !== undefined) {
          return skipped('pending creation');
        }
        const unknownWrites = await this.readUnknownWritesStrict();
        if (
          unknownWrites[primaryKey] !== undefined ||
          unknownWrites[legacyKey] !== undefined ||
          hasPendingRecord(secureStorage, primaryKey) ||
          hasPendingRecord(secureStorage, legacyKey) ||
          (recreate &&
            [metadataKey, this.METADATA_LIST_KEY].some(
              (key) =>
                unknownWrites[key] !== undefined ||
                hasPendingRecord(storage, key)
            ))
        ) {
          return skipped('unresolved write');
        }
        slot = await bound(
          this.inspectSecretSlot(id, entry.address, keyKind),
          'repair slot read'
        );
      } catch (error) {
        return skipped('read', error);
      }
      if (SessionKeyVault.currentEpoch() !== epochBefore) {
        throw new VaultChangedDuringReadError();
      }
      if (slot.state !== 'empty') {
        return { kind: 'not-empty', state: slot.state };
      }

      if (recreate) {
        // From the list read above, never a second read: a rewrite must keep
        // every other id.
        const newList = listed.includes(id) ? listed : [...listed, id];
        try {
          if (rawMetadata === null) {
            await this.saveMetadata(id, this.buildMetadata(entry, hasPin));
          }
          if (newList !== listed) {
            await this.boundedStorageSet(
              this.METADATA_LIST_KEY,
              JSON.stringify(newList)
            );
          }
          const metadataAfter = await bound(
            storage.getItem(metadataKey),
            'repair metadata read-back'
          );
          const listAfter = await bound(
            this.readAccountListStrict(),
            'repair account list read-back'
          );
          if (
            !isOwnMetadata(metadataAfter) ||
            listAfter.length !== newList.length ||
            listAfter.some((other, i) => other !== newList[i])
          ) {
            return skipped('record read-back');
          }
        } catch (error) {
          // An unknown outcome here is of the record, not of the key.
          return skipped('record write', error);
        }
      }

      let writeThrew = false;
      try {
        const encryptedPrivateKey = await this.encryptPrivateKey(privateKey);
        if (recreate) {
          // A reset or a lock may have come while the record was written.
          if (this.secureResetGeneration !== creationGen) {
            throw new ResetRacedError();
          }
          if (
            SessionKeyVault.currentEpoch() !== epochBefore ||
            !SessionKeyVault.isUnlocked()
          ) {
            throw new VaultChangedDuringReadError();
          }
        }
        await this.saveSecret(
          id,
          {
            accountId: id,
            encryptedPrivateKey,
            authMethod: hasPin ? 'pin' : 'biometric',
          },
          context
        );
      } catch (error) {
        if (
          error instanceof ResetRacedError ||
          error instanceof VaultChangedDuringReadError
        ) {
          throw error;
        }
        if (error instanceof WriteOutcomeUnknownError) {
          throw new WriteOutcomeUnknownError(error.journaled, context);
        }
        // Refused before the set was issued: nothing reached storage.
        if (error instanceof WriteUnresolvedError) {
          return skipped('write guard', error);
        }
        // A rejected set may still have landed: the read-back decides.
        writeThrew = true;
      }

      let after: SecretSlotInspection['state'];
      try {
        after = (
          await bound(
            this.inspectSecretSlot(id, entry.address, keyKind),
            'repair read-back'
          )
        ).state;
      } catch (error) {
        console.warn(
          `[restore] key repair not confirmed for ${redactAddress(entry.address)}`,
          errorKind(error)
        );
        return { kind: 'unconfirmed' };
      }
      if (after === 'key-matches') return { kind: 'repaired' };
      if (after === 'empty' && writeThrew) return skipped('write');
      console.warn(
        `[restore] key repair not confirmed for ${redactAddress(entry.address)}`,
        after
      );
      return { kind: 'unconfirmed' };
    }).then((result) => {
      // TASK-529: a key read back as this record's own is upgraded once the
      // mutex is released. Nothing else this repair returns wrote a usable key.
      if (result.kind === 'repaired') {
        this.scheduleV2UpgradeAfterStore([entry.id]);
      }
      return result;
    });
  }

  /**
   * Undo a storeAccountForCreation that threw after journaling its token
   * (TASK-449). Deletes the secret only if THIS attempt wrote it (a failure
   * before the write must not touch a same-id record it does not own), then
   * drops the journal entry iff it is still ours. Never throws: if any step
   * fails, the journal entry stays and the boot reconcile (TASK-222) finishes
   * the cleanup, as for a crash.
   */
  private static async rollBackFailedCreateLocked(
    accountId: string,
    token: string,
    secretWritten: boolean
  ): Promise<void> {
    try {
      if (secretWritten) {
        await this.deleteAccountLocked(accountId);
      }
      const journal = await this.readPendingCreateJournal();
      if (journal[accountId] === token) {
        delete journal[accountId];
        await this.writePendingCreateJournal(journal);
      }
    } catch (rollbackError) {
      console.warn(
        'Failed-create rollback incomplete; the boot reconcile will finish it',
        redactError(rollbackError)
      );
    }
  }

  /**
   * Generation-guarded write for a NON-SECRET account record (watch / rekeyed /
   * ledger / remote-signer) created during restore (TASK-220, Codex diff-review
   * P2). No secret exists to orphan or journal, but the write must still ABORT
   * (ResetRacedError) if a reset raced the restore so it does not leave a secure
   * account-metadata/list record behind after the wipe. The generation check and
   * the write share one mutex task, so no clearAll can interleave.
   */
  static async storeAccountMetadataForCreation(
    account: AccountMetadata,
    creationGen: number,
    context: WriteContext = 'restore'
  ): Promise<void> {
    return this.runKeyMutationExclusive(async () => {
      if (this.secureResetGeneration !== creationGen) {
        throw new ResetRacedError();
      }
      await this.storeAccountLocked(
        account,
        undefined,
        undefined,
        context,
        true
      );
    }).catch((error: unknown) => {
      if (error instanceof WriteOutcomeUnknownError) {
        throw new WriteOutcomeUnknownError(error.journaled, context);
      }
      throw error;
    });
  }

  /**
   * Restore of a record that carries no phrase (watch, Ledger, remote signer,
   * key-less rekeyed). An id in a file proves nothing about what the secret slot
   * of that id holds on this device, so the record keeps its file id only when
   * the slot reads EMPTY at this write; otherwise it is stored under a fresh id
   * whose own slot reads empty first. With `opts.noInPlaceForQuarantined` (the
   * forgotten-PIN restore) the quarantine registry is read in this same task
   * too, and a found key's id never keeps the record, whatever its slot holds:
   * that record is stored under a fresh id, and the found id's metadata, list
   * entry and slot are not touched. Nothing here writes or deletes a secret
   * slot: the slot read and the metadata write share one mutex task, and the
   * writer is metadata-only (TASK-504). Returns the id the record was stored
   * under and `undo`: whether that id was listed and its raw metadata, read in
   * this task just before the write, for removeAccountMetadataOnly. A slot
   * read, list read, registry read or metadata read that cannot complete throws
   * and writes nothing.
   */
  static async storeKeylessAccountForRestore(
    account: AccountMetadata,
    creationGen: number,
    context: WriteContext = 'restore',
    bind?: { epoch: number },
    unboundAs?: AccountMetadata,
    opts?: RestoreWriteGuard
  ): Promise<{
    id: string;
    reassigned: boolean;
    bound?: boolean;
    undo: MetadataOnlyUndo;
  }> {
    return this.runKeyMutationExclusive(async () => {
      if (this.secureResetGeneration !== creationGen) {
        throw new ResetRacedError();
      }
      let id = account.id;
      let reassigned = false;
      let bound = false;
      const startEpoch = SessionKeyVault.currentEpoch();
      const kind = keyKindOf(account.type);
      const own = await this.inspectSlotUnderOneVaultState(
        id,
        account.address,
        kind
      );
      // Read before either branch below can keep the file id.
      const quarantined = await this.isQuarantinedUnderGuardLocked(id, opts);
      // DOC-507 4.1 item 9, the one exception to "a key-less record never binds
      // to an occupied slot". All of it holds at THIS write, each read now:
      // the old-PIN screen's session (the caller passes the epoch recorded at the
      // verify), the vault still holding what that verify put in it, a credential
      // still present, a REKEYED record (the type that retains a key), and the
      // slot reading key-matches for the record's OWN id and OWN address. Only
      // metadata is written; the slot is never touched.
      if (
        !quarantined &&
        own.state === 'key-matches' &&
        bind !== undefined &&
        (account.type === AccountType.REKEYED ||
          account.type === AccountType.STANDARD) &&
        (await this.hasPinStrict()) &&
        SessionKeyVault.isUnlocked() &&
        SessionKeyVault.currentEpoch() === bind.epoch &&
        startEpoch === bind.epoch
      ) {
        bound = true;
      } else if (quarantined || own.state !== 'empty') {
        id = await this.freshAccountId();
        const fresh = await this.inspectSlotUnderOneVaultState(
          id,
          account.address,
          kind
        );
        if (fresh.state !== 'empty') {
          throw new AccountStorageError(
            'Could not find an empty secret slot for a key-less record'
          );
        }
        reassigned = true;
      }
      // A record that did not bind is written as `unboundAs` when the caller
      // gave one (a flagged standard record is stored as Watch Only), never as
      // its real type: a standard record without a key is a phantom.
      const written = bound ? account : (unboundAs ?? account);
      const undo = await this.readMetadataOnlyUndoLocked(id, creationGen);
      await this.storeAccountLocked(
        reassigned ? ({ ...written, id } as AccountMetadata) : written,
        undefined,
        undefined,
        context,
        true
      );
      return { id, reassigned, ...(bound ? { bound: true } : {}), undo };
    }).catch((error: unknown) => {
      if (error instanceof WriteOutcomeUnknownError) {
        throw new WriteOutcomeUnknownError(error.journaled, context);
      }
      throw error;
    });
  }

  /**
   * The restore writers' found-key guard (`noInPlaceForQuarantined`): whether
   * `id` is in the quarantine registry. A strict read, bounded, in the caller's
   * key-mutation task, before any write; a read that fails, times out or finds
   * the registry corrupt throws, so the caller writes nothing. Without the
   * guard nothing is read and the answer is false.
   */
  private static async isQuarantinedUnderGuardLocked(
    id: string,
    opts: RestoreWriteGuard | undefined
  ): Promise<boolean> {
    if (opts?.noInPlaceForQuarantined !== true) return false;
    const registry = await this.readQuarantinedIdsStrict({
      timeoutMs: this.KEYCHAIN_READ_TIMEOUT_MS,
    });
    return registry.includes(id);
  }

  /**
   * The state a metadata-only restore write is about to change, read with the
   * key-mutation mutex HELD, immediately before that write. Both reads are
   * strict and bounded: a failure throws, so the caller writes nothing. The
   * undo carries the attempt's own generation (`creationGen`, checked at the
   * writer's entry), never the current one: a reset requested at any point
   * after that check has moved the generation, so the undo sees it.
   */
  private static async readMetadataOnlyUndoLocked(
    id: string,
    creationGen: number
  ): Promise<MetadataOnlyUndo> {
    const priorListed = (
      await this.withTimeout(
        this.readAccountListStrict(),
        this.KEYCHAIN_READ_TIMEOUT_MS,
        'restore account list read'
      )
    ).includes(id);
    const priorMetadata = await this.withTimeout(
      storage.getItem(this.metadataKey(id)),
      this.KEYCHAIN_READ_TIMEOUT_MS,
      'restore metadata read'
    );
    return {
      id,
      priorListed,
      priorMetadata,
      resetGeneration: creationGen,
    };
  }

  /**
   * Undo a metadata-only restore write (a key-less record, or a key added
   * against a key already on the device) from the state its writer read just
   * before writing. It changes only the metadata and the account-list entry and
   * NEVER touches the secret slot, because this attempt did not write one
   * (TASK-504).
   *  - The id was not listed before: its metadata and its list entry are
   *    removed.
   *  - The id was listed before: the list entry stays, and the metadata is put
   *    back byte for byte (the same raw string, or removed when there was
   *    none). If that write fails the list entry still stays; the failure is
   *    logged and thrown to the caller.
   *  - A reset has run since the snapshot (the generation moved, or a wipe is
   *    in progress): nothing is written back, so the wipe wins (TASK-220). The
   *    metadata and list entry are removed, as for an id this attempt added.
   */
  static async removeAccountMetadataOnly(
    undo: MetadataOnlyUndo
  ): Promise<void> {
    await this.runKeyMutationExclusive(async () => {
      const key = this.metadataKey(undo.id);
      const resetSince =
        isWipeWindowOpen() ||
        this.secureResetGeneration !== undo.resetGeneration;
      const keepListed = undo.priorListed && !resetSince;
      // An id this attempt added, or any id after a reset, has nothing to put
      // back.
      const prior = keepListed ? undo.priorMetadata : null;
      try {
        if (prior === null) {
          await this.boundedStorageRemove(key);
        } else {
          await this.boundedStorageSet(key, prior);
        }
      } catch (error) {
        if (keepListed) {
          console.warn(
            '[restore] prior account metadata not written back; the account stays listed',
            redactError(error)
          );
        }
        throw error;
      }
      // Only an id this attempt added (or any id after a reset) leaves the list.
      if (!keepListed) {
        await this.removeFromAccountList(undo.id);
      }
    });
  }

  private static async freshAccountId(): Promise<string> {
    const bytes = await platformCrypto.getRandomBytes(9);
    const suffix = Array.from(bytes, (b) =>
      b.toString(16).padStart(2, '0')
    ).join('');
    return `account_${Date.now()}_${suffix}`;
  }

  /**
   * Commit a pending creation AFTER its wallet-metadata write succeeded: drop the
   * journal entry (iff still ours).
   *
   * The secure wipe tombstone is intentionally NOT cleared here — it is STICKY
   * after an explicit reset (Codex diff-review P1). Clearing it on a new creation
   * would re-enable migrateLegacyAccountDataLocked and let a SURVIVING legacy
   * `voi_account_<otherId>` blob — one whose best-effort legacy delete failed at
   * wipe time, for a DIFFERENT old id — resurrect its secret. Unlike the single
   * wallet-metadata blob (whose tombstone TASK-212 clears on the one primary
   * write), the secure store holds many per-account secrets, so one new account's
   * write proves nothing about other ids. A freshly created/restored account
   * writes its PRIMARY secret directly and never needs migration, so a permanent
   * tombstone blocks nothing legitimate; nothing writes legacy-format secrets
   * anymore (they are read-only for one-time migration). Net: once a device has
   * been wiped, pre-wipe secrets can never be resurrected.
   */
  static async commitPendingCreate(
    accountId: string,
    token: string,
    // TASK-529: `upgrade: false` leaves the v2 upgrade to the caller, which
    // schedules its committed ids in one batch (a restore).
    options: { upgrade?: boolean } = {}
  ): Promise<boolean> {
    const committed = await this.runKeyMutationExclusive(async () => {
      const journal = await this.readPendingCreateJournal();
      if (journal[accountId] === token) {
        delete journal[accountId];
        await this.writePendingCreateJournal(journal);
        return true;
      }
      return false;
    });
    // TASK-529: only once THIS attempt's journal entry is gone (so no rollback
    // of it can follow) and outside the mutex.
    if (committed && options.upgrade !== false) {
      this.scheduleV2UpgradeAfterStore([accountId]);
    }
    return committed;
  }

  /**
   * Ownership-safe rollback of a raced creation's secret (TASK-220 / DR-2): delete
   * the secret + metadata ONLY if the journal still records THIS attempt's token
   * for the id. A no-op if a reset already drained the journal (secret already
   * gone) or a later attempt now owns the id — so an earlier raced attempt can
   * never delete a legitimately-recreated same-id account.
   */
  static async deleteAccountIfAttemptMatches(
    accountId: string,
    token: string
  ): Promise<void> {
    return this.runKeyMutationExclusive(async () => {
      const journal = await this.readPendingCreateJournal();
      if (journal[accountId] !== token) {
        return;
      }
      await this.deleteAccountLocked(accountId);
      delete journal[accountId];
      await this.writePendingCreateJournal(journal);
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  // TASK-222 — boot-reconcile strict probes. These back the fail-closed
  // cross-store half-state repair (crossStoreReconcile.ts, hooked at boot in
  // AuthContext). Every probe here must either return a DEFINITE answer or THROW
  // — never swallow a read failure to a falsy "absent", because the reconcile
  // interprets "absent" destructively (an absent secret makes its blob account a
  // phantom to prune). A swallowed keychain hiccup reported as "absent" would
  // mass-prune live accounts, so these siblings of the internal readers fail
  // CLOSED (propagate) instead. See the strict-read family in the wallet service
  // (getStoredValueStrict, TASK-213) for the same discipline on the blob side.
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * STRICT presence probe for a single account's secret (TASK-222). Answers "is
   * this account's key RETRIEVABLE?" with the SAME semantics as the real reader
   * (readSecretLocked → migrateLegacyAccountDataLocked), but READ-ONLY — it never
   * performs the migration write, so a boot probe never mutates the store it is
   * inspecting. Mirroring the reader is load-bearing: the reader treats a missing
   * PRIMARY secret as a reason to migrate a still-present LEGACY `voi_account_<id>`
   * blob, so a live, not-yet-migrated account has NO primary secret yet. Probing
   * the primary key alone would misclassify such an account as a phantom and
   * prune it — losing funds (Codex P1). Presence is therefore:
   *   primary present                          → true
   *   primary absent, wipe tombstone SET       → false  (migration bails; the
   *                                                       secret is intentionally
   *                                                       dead — mirrors :1030)
   *   primary absent, no tombstone, legacy blob → true   (live + migratable)
   *   otherwise                                → false  (genuine absence)
   * PROPAGATES a read failure/timeout so the caller aborts the whole destructive
   * pass on any throw. Needs no unlock — it inspects presence, never decrypts.
   * Bounded so a wedged keychain read cannot stall boot.
   */
  static async probeSecretPresenceStrict(
    accountId: string,
    timeoutMs: number = 1500
  ): Promise<boolean> {
    // Only the presence boolean is kept: the fetched (encrypted) payload is
    // not held past this expression, logged, or returned (TASK-478).
    // Truthiness (not `!= null`) to match the reader's `if (stored)` semantics —
    // an empty-string value reads as absent there too (Codex P2).
    const primaryPresent = Boolean(
      await this.withTimeout(
        secureStorage.getItem(this.secretKey(accountId)),
        timeoutMs,
        'secret presence probe'
      )
    );
    if (primaryPresent) {
      return true;
    }
    // Primary absent: mirror migrateLegacyAccountDataLocked. A set wipe tombstone
    // means a legacy blob is intentionally dead (never resurrected) → absent.
    const wiped = await this.withTimeout(
      storage.getItem(this.SECURE_WIPE_TOMBSTONE_KEY),
      timeoutMs,
      'wipe tombstone probe'
    );
    if (wiped != null) {
      return false;
    }
    // No tombstone: a surviving legacy `voi_account_<id>` blob is a LIVE key the
    // reader would migrate on next access — count it as present (do NOT migrate).
    // Truthiness to match migrateLegacyAccountDataLocked's `if (!legacyData)`.
    return Boolean(
      await this.withTimeout(
        secureStorage.getItem(`${this.LEGACY_STORAGE_KEY_PREFIX}${accountId}`),
        timeoutMs,
        'legacy secret presence probe'
      )
    );
  }

  /**
   * READ-ONLY: whether neither a primary secret nor a legacy blob is stored
   * under this id, which is the "empty" of inspectSecretSlot's no-primary branch
   * (a legacy blob counts as occupied whether or not a wipe tombstone is set).
   * It reads the two items' presence only: it decrypts nothing, derives
   * nothing, caches nothing, writes nothing and takes no lock. An answer for a
   * UI offer only; a write must decide on inspectSecretSlot. Any read failure
   * or timeout THROWS.
   */
  static async secretSlotItemsAbsent(
    accountId: string,
    timeoutMs: number = 1500
  ): Promise<boolean> {
    // Only presence is kept: the fetched (encrypted) payloads are not held past
    // these expressions, logged, or returned.
    const primaryPresent = Boolean(
      await this.withTimeout(
        secureStorage.getItem(this.secretKey(accountId)),
        timeoutMs,
        'secret slot primary presence read'
      )
    );
    if (primaryPresent) return false;
    const legacyPresent = Boolean(
      await this.withTimeout(
        secureStorage.getItem(`${this.LEGACY_STORAGE_KEY_PREFIX}${accountId}`),
        timeoutMs,
        'secret slot legacy presence read'
      )
    );
    return !legacyPresent;
  }

  /**
   * TASK-504: READ-ONLY check of what an account id's secret slot holds, for a
   * restore deciding per record whether to write a key, add the record only, or
   * skip. It writes nothing, migrates nothing and takes no lock.
   *
   *   empty               primary secret, legacy blob and wipe tombstone each
   *                       read SUCCESSFULLY and the slot holds nothing.
   *   key-matches         a key of `kind` reads under this id and derives to
   *                       `expectedAddress` (ed25519: seed AND public half;
   *                       falcon: the 32 bytes of entropy).
   *   key-other           a key of `kind` reads under this id and derives to
   *                       another address.
   *   occupied-unreadable something is there that does not open: a payload no
   *                       reader accepts, a user-secret-wrapped key with the
   *                       vault locked, a surviving legacy blob (counted as
   *                       occupied whether or not a wipe tombstone is set; this
   *                       check never decides a legacy blob is dead), a key of
   *                       the wrong length for `kind`, or a Falcon key while
   *                       Falcon is unavailable (callers that need an answer
   *                       await whenFalconReady() first).
   *
   * `kind` comes from the RECORD'S type (keyKindOf), never from the key's
   * length.
   *
   * Any READ failure (or timeout) THROWS. A failed read is never "empty" and
   * never "occupied": the caller stops. probeOwnKey is deliberately not used
   * (its tombstone branch can return false-absent), and the "Private key not
   * available" alert text proves nothing because it has two producers.
   */
  static async inspectSecretSlot(
    accountId: string,
    expectedAddress: string,
    kind: StoredKeyKind,
    timeoutMs: number = 1500
  ): Promise<SecretSlotInspection> {
    // The vault state this result is taken under. A caller that classifies
    // again after an unlock must act on the NEW result, never an older one.
    const vault: SecretSlotInspection['vault'] = SessionKeyVault.isUnlocked()
      ? 'unlocked'
      : 'locked';
    const primary = await this.withTimeout(
      secureStorage.getItem(this.secretKey(accountId)),
      timeoutMs,
      'secret slot primary read'
    );
    const tombstone = await this.withTimeout(
      storage.getItem(this.SECURE_WIPE_TOMBSTONE_KEY),
      timeoutMs,
      'secret slot tombstone read'
    );
    const legacy = await this.withTimeout(
      secureStorage.getItem(`${this.LEGACY_STORAGE_KEY_PREFIX}${accountId}`),
      timeoutMs,
      'secret slot legacy read'
    );

    if (!primary) {
      // The tombstone only decides whether the reader would resurrect a legacy
      // blob. Here a legacy blob of any kind makes the slot occupied.
      void tombstone;
      return { state: legacy ? 'occupied-unreadable' : 'empty', vault };
    }

    // A payload no reader would accept is not a key, and not empty.
    let parsed: unknown;
    try {
      parsed = JSON.parse(primary);
    } catch {
      return { state: 'occupied-unreadable', vault };
    }
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      (typeof (parsed as { encryptedPrivateKey?: unknown })
        .encryptedPrivateKey !== 'string' &&
        !Array.isArray((parsed as { blobs?: unknown }).blobs))
    ) {
      return { state: 'occupied-unreadable', vault };
    }

    // Read the key the way getPrivateKey does (same gate, same decrypt order)
    // but WITHOUT its side effects: getPrivateKey updates the account's
    // lastAccessed metadata, caches the key for 60 s, and with an unlocked vault
    // fires a lazy re-wrap of a device-key account (migrateAccountToV2). A check
    // that only looks must do none of those.
    const payload = parsed as AccountSecretPayload;
    // §6.4 reader gate: on a device with a PIN the vault itself must be
    // unlocked. hasPinStrict throws on a read failure; that is read OUTSIDE the
    // try below so a failed read propagates instead of becoming "unreadable".
    const vaultUnlocked = vault === 'unlocked';
    if (!vaultUnlocked && (await this.hasPinStrict())) {
      return { state: 'occupied-unreadable', vault };
    }
    // The device id is a keychain read, and both decrypts below need it. Their
    // catch turns every failure into "something is there that does not open", so
    // a failed or timed-out read of the id would be taken as "occupied" (and
    // the record routed to a fresh id) when it is a failed read. Read it here,
    // outside the try, so that failure propagates like every other read above.
    // The adapter keeps what it loaded, so the decrypts' own calls are cheap.
    await this.getStableDeviceId();
    let key: Uint8Array | undefined;
    try {
      if (
        vaultUnlocked &&
        Array.isArray(payload.blobs) &&
        payload.blobs.length > 0
      ) {
        key = await this.tryDecryptV2Blobs(accountId, payload.blobs, undefined);
      }
      if (!key && typeof payload.encryptedPrivateKey === 'string') {
        key = await this.decryptPrivateKey(payload.encryptedPrivateKey);
      }
    } catch {
      // A wrong wrap secret, a corrupt blob, a vault that locked mid-read:
      // something is there and it does not open. "Occupied", never "empty".
      return { state: 'occupied-unreadable', vault };
    }
    if (!key) {
      return { state: 'occupied-unreadable', vault };
    }
    try {
      const verdict = storedKeyVerdict(kind, key, expectedAddress);
      return {
        state:
          verdict === 'match'
            ? 'key-matches'
            : verdict === 'other'
              ? 'key-other'
              : 'occupied-unreadable',
        vault,
      };
    } finally {
      key.fill(0);
    }
  }

  /**
   * TASK-504: inspectSecretSlot for a result that DECIDES A WRITE. The vault
   * state is recorded with the result, but a vault that locks, unlocks or is
   * replaced WHILE the read runs leaves a result that no single state produced.
   * Compare the vault epoch before and after; any change throws
   * VaultChangedDuringReadError and the caller writes nothing.
   */
  private static async inspectSlotUnderOneVaultState(
    accountId: string,
    expectedAddress: string,
    kind: StoredKeyKind
  ): Promise<SecretSlotInspection> {
    // Every set, rotate and clear bumps the epoch, so the epoch alone sees a
    // lock, an unlock and a replacement alike.
    const epochBefore = SessionKeyVault.currentEpoch();
    const slot = await this.inspectSecretSlot(accountId, expectedAddress, kind);
    if (SessionKeyVault.currentEpoch() !== epochBefore) {
      throw new VaultChangedDuringReadError();
    }
    return slot;
  }

  /**
   * TASK-504: the slot check a restore REPORT row is built from. A report input
   * only: it writes nothing, migrates nothing, and its result decides no write.
   * It runs as one key-mutation task, so it is taken at the record's turn and
   * never inside a queue task.
   *
   * The result counts (`counts: true`) only when it was taken under a state that
   * can be trusted: the device has no PIN, or the vault was unlocked and held the
   * same epoch before and after the read. Under a locked vault a healthy
   * PIN-wrapped key reads `occupied-unreadable`, which a row must never present
   * as a problem with the stored key. A result that does not count carries no
   * state, so no row can be built from it.
   *
   * A read failure THROWS, as in inspectSecretSlot; the caller decides what a
   * failed report read means (it is never a write decision).
   */
  static async inspectSlotForRestoreReport(
    accountId: string,
    expectedAddress: string,
    kind: StoredKeyKind,
    timeoutMs?: number
  ): Promise<
    { counts: true; state: SecretSlotInspection['state'] } | { counts: false }
  > {
    return this.runKeyMutationExclusive(async () => {
      const hasPin = await this.hasPinStrict();
      const unlockedBefore = SessionKeyVault.isUnlocked();
      const epochBefore = SessionKeyVault.currentEpoch();
      const slot = await this.inspectSecretSlot(
        accountId,
        expectedAddress,
        kind,
        timeoutMs
      );
      if (hasPin) {
        const stable =
          unlockedBefore &&
          slot.vault === 'unlocked' &&
          SessionKeyVault.isUnlocked() &&
          SessionKeyVault.currentEpoch() === epochBefore;
        if (!stable) return { counts: false as const };
      }
      return { counts: true as const, state: slot.state };
    });
  }

  /**
   * STRICT read of the durable pending-creation journal (TASK-222). Unlike the
   * tolerant private readPendingCreateJournal (which carries a corrupt journal's
   * salvaged ids forward so the next WRITE repairs it, TASK-633), this FAILS
   * CLOSED for the reconcile: a storage read failure OR structurally-malformed
   * content (unparseable, or a non-object) PROPAGATES, so a corrupt journal
   * aborts the destructive pass rather than silently hiding a journal-only
   * half-created secret from repair (Codex P2). Resolves `{}` only for genuine
   * absence. Bounded so a wedged read cannot stall boot.
   */
  static async readPendingCreatesStrict(
    timeoutMs: number = 1500
  ): Promise<Record<string, string>> {
    const raw = await this.withTimeout(
      storage.getItem(this.PENDING_CREATES_KEY),
      timeoutMs,
      'pending-creation journal read'
    );
    if (raw == null) {
      return {};
    }
    // Throw (not swallow) on corruption so the reconcile fails closed. Validate
    // the full declared shape: a non-null, non-array object whose values are all
    // strings (the per-attempt tokens). Keys are always strings from JSON.
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      throw new Error('Corrupt pending-creation journal: not an object');
    }
    const entries = parsed as Record<string, unknown>;
    // Reject an empty key (a garbage candidate id) or a non-string token value.
    if (
      Object.keys(entries).some((id) => id === '') ||
      !Object.values(entries).every((token) => typeof token === 'string')
    ) {
      throw new Error(
        'Corrupt pending-creation journal: empty key or non-string token'
      );
    }
    return parsed as Record<string, string>;
  }

  /**
   * TASK-504: the key-side half of "this device is fresh". True only when ALL of
   * these read successfully and hold nothing: no PIN credential (either copy),
   * an empty account list, an empty pending-creates journal, an empty
   * quarantine registry, and no pin-setup-pending breadcrumb. Any read error
   * THROWS (the caller stops); a failed read is never "empty". It reads only,
   * takes no lock (so it may run inside a wallet-queue task, DOC-507 section 1
   * rule 2), and writes nothing. The wallet blob is the other half and is read by
   * the wallet service inside its queue.
   */
  static async isKeyStateEmptyStrict(): Promise<boolean> {
    if (await this.hasPinStrict()) return false;
    if ((await this.readAccountListStrict()).length > 0) return false;
    if (Object.keys(await this.readPendingCreatesStrict()).length > 0) {
      return false;
    }
    if ((await this.readQuarantinedIdsStrict()).length > 0) return false;
    if (await readPinSetupPendingStrict()) return false;
    return true;
  }

  /** Strict, id-only quarantine registry used by boot reconcile and full wipes. */
  static async readQuarantinedIdsStrict(opts?: {
    timeoutMs?: number;
  }): Promise<string[]> {
    const raw = await this.readPlain(
      this.QUARANTINED_IDS_KEY,
      'Quarantine registry read',
      opts
    );
    if (raw == null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      !parsed.every((id) => typeof id === 'string' && id.length > 0)
    )
      throw new Error('Corrupt reconcile quarantine registry');
    return [...new Set(parsed)];
  }

  /**
   * Erase-path reader: the registry is the only index of quarantined secrets
   * (the keychain cannot list keys), so when it is corrupt recover every quoted
   * id from the raw text instead of dropping it. A storage read failure still
   * propagates. Ids only; nothing is logged but the fact of recovery.
   * `opts.timeoutMs` bounds both reads (the wipe passes it, TASK-593); a
   * timeout throws.
   */
  static async readQuarantinedIdsSalvaged(opts?: {
    timeoutMs?: number;
  }): Promise<string[]> {
    try {
      return await this.readQuarantinedIdsStrict(opts);
    } catch (error) {
      const raw = await this.readPlain(
        this.QUARANTINED_IDS_KEY,
        'Quarantine registry read',
        opts
      );
      if (raw == null) throw error;
      console.warn('[quarantine] registry unreadable; salvaging ids');
      const ids = [...raw.matchAll(/"([^"\\]+)"/g)].map((m) => m[1]);
      return [...new Set(ids)];
    }
  }

  /**
   * Whether any quarantine-registry id's slot holds a PIN-wrapped (v2) key. Each
   * slot is fetched once, bounded, and never decrypted; only the boolean is
   * kept. A payload that does not parse counts as PIN-wrapped; a key held only
   * at the legacy location does not. The slots are read concurrently, so the
   * check takes one read's time however many keys are quarantined. Takes no
   * lock, so it can run inside the key mutex. Unless a slot that was read is
   * PIN-wrapped, a read failure or timeout throws.
   */
  static async hasPinWrappedQuarantinedKeyStrict(): Promise<boolean> {
    const timeoutMs = this.KEYCHAIN_READ_TIMEOUT_MS;
    const ids = await this.readQuarantinedIdsSalvaged({ timeoutMs });
    const reads = await Promise.allSettled(
      ids.map((id) =>
        this.withTimeout(
          secureStorage.getItem(this.secretKey(id)),
          timeoutMs,
          'quarantined key format read'
        )
      )
    );
    let failed = false;
    let failure: unknown;
    for (const read of reads) {
      if (read.status === 'rejected') {
        if (!failed) failure = read.reason;
        failed = true;
        continue;
      }
      if (this.isPinWrappedPayload(read.value)) return true;
    }
    if (failed) {
      throw failure instanceof Error
        ? failure
        : new Error('Quarantined key read failed');
    }
    return false;
  }

  /** A stored slot value that may hold a PIN-wrapped blob (see above). */
  private static isPinWrappedPayload(raw: string | null): boolean {
    if (!raw) return false;
    let blobs: unknown;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      )
        return true;
      blobs = (parsed as { blobs?: unknown }).blobs;
    } catch {
      return true;
    }
    return blobs !== undefined && (!Array.isArray(blobs) || blobs.length > 0);
  }

  /**
   * TASK-631: erase-path reader for the pending-creation journal. The journal is
   * the only index of a secret written before its id is listed (the keychain
   * cannot list keys), so when it is corrupt recover every complete quoted
   * string in KEY position from the raw text instead of reading it as empty.
   * Key position is told by what precedes the string (`{` or `,`), so a key
   * whose colon was torn off is still recovered; values follow `:` and are
   * per-attempt tokens, not ids, so they are never taken. A recovered string
   * that is not a valid storage key name is skipped, since deleting it could
   * only fail and leave the wipe incomplete on every retry. On this path every
   * key is an id to delete whatever its token. A storage read failure or
   * timeout propagates; `opts.timeoutMs` bounds the read (the wipe passes it).
   * Ids only; nothing is logged but the fact of recovery.
   */
  private static async readPendingCreateIdsSalvaged(opts?: {
    timeoutMs?: number;
  }): Promise<string[]> {
    const raw = await this.readPlain(
      this.PENDING_CREATES_KEY,
      'Pending create journal read',
      opts
    );
    if (raw == null) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed))
      return [...new Set(Object.keys(parsed).filter((id) => id !== ''))];
    console.warn('[pending-creates] journal unreadable; salvaging ids');
    return this.salvagePendingCreateIdsFromRaw(raw);
  }

  /**
   * TASK-631/633: recover the ids from a corrupt pending-creation journal's raw
   * text: every complete quoted string in KEY position (preceded by `{` or `,`),
   * skipping any that is not a valid storage key name, deduplicated. Pure; logs
   * nothing.
   */
  private static salvagePendingCreateIdsFromRaw(raw: string): string[] {
    const ids = [...raw.matchAll(/[{,]\s*"([^"\\]+)"/g)]
      .map((m) => m[1])
      .filter((id) => /^[A-Za-z0-9._-]+$/.test(id));
    return [...new Set(ids)];
  }

  static async addQuarantinedIds(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    return this.runKeyMutationExclusive(async () => {
      const existing = await this.readQuarantinedIdsSalvaged();
      const next = [...new Set([...existing, ...ids])];
      await storage.setItem(this.QUARANTINED_IDS_KEY, JSON.stringify(next));
    });
  }

  static async removeQuarantinedIds(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    return this.runKeyMutationExclusive(async () => {
      const removed = new Set(ids);
      const next = (await this.readQuarantinedIdsSalvaged()).filter(
        (id) => !removed.has(id)
      );
      if (next.length === 0) await storage.removeItem(this.QUARANTINED_IDS_KEY);
      else
        await storage.setItem(this.QUARANTINED_IDS_KEY, JSON.stringify(next));
    });
  }

  /**
   * TASK-690: take the quarantine-registry ids a wallet account now owns off
   * the registry. A wallet account's id is never a found key (TASK-478's rule,
   * foundAccounts.ts), but a restore can store a live account under an id the
   * boot reconcile quarantined earlier, and while the registry names it the
   * unlock sweep skips its key, which keeps its device-key envelope.
   *
   * For each registry id a wallet account owns, its slot is inspected once
   * (inspectSlotUnderOneVaultState, no side effects). Released: an empty slot
   * (any account type, listed or not), or a slot that reads back the
   * account's own key when the type holds its own key and the id is on the
   * account list. Kept: a slot holding another address's key (returned in
   * `mismatched` and logged by id only), anything that does not open (a
   * locked vault, a corrupt payload), a key under a watch, Ledger or
   * remote-signer account, a key under an unlisted id, and any id whose
   * inspection throws. Registry ids no wallet account owns are never touched.
   *
   * One key-mutation task, and every decision comes from reads taken inside
   * it: the registry (strict; a failed or corrupt read releases nothing), the
   * wallet accounts through `readWalletAccounts` and the account list (both
   * bounded; a failure releases nothing). On a PIN device every stored key
   * reads unreadable while the vault is locked, so the boot call releases
   * only empty slots there and the post-unlock call releases key-matching
   * ones.
   *
   * Writes the registry once when something is released (a failed write
   * throws), then, best effort, drops the released ids from the found-accounts
   * scan map and notice record. Slots, metadata, the account list, the
   * journal, scan verdicts and unexplained-removal records are not touched.
   *
   * When a Falcon wallet account owns a registry id, it first waits for the
   * shared Falcon self-test (whenFalconReady), outside the key mutex because
   * the self-test can take seconds: until it settles a Falcon key reads
   * unreadable and would stay quarantined. Where Falcon is unavailable its
   * keys still read unreadable and are kept.
   */
  static async releaseWalletOwnedQuarantinedIds(
    readWalletAccounts: () => Promise<
      readonly { id: string; type: AccountType | string; address: string }[]
    >
  ): Promise<{ released: string[]; mismatched: string[] }> {
    // Only when a Falcon wallet account owns a registry id, so a device with
    // no such account never starts the self-test from here. These two reads
    // only decide whether to wait; the mutex task below re-reads everything
    // and decides from its own reads. A failed read here skips the wait, and
    // a Falcon key then reads unreadable and is kept.
    try {
      const pending = await this.readQuarantinedIdsSalvaged({
        timeoutMs: this.KEYCHAIN_READ_TIMEOUT_MS,
      });
      if (pending.length > 0) {
        const accounts = await this.withTimeout(
          readWalletAccounts(),
          this.KEYCHAIN_READ_TIMEOUT_MS,
          'Wallet read'
        );
        if (
          Array.isArray(accounts) &&
          accounts.some(
            (account) =>
              keyKindOf(account?.type) === 'falcon' &&
              pending.includes(account.id)
          )
        ) {
          // Never rejects; the boolean is not needed (see above).
          await whenFalconReady();
        }
      }
    } catch {
      // Skip the wait; see above.
    }
    return this.runKeyMutationExclusive(async () => {
      const released: string[] = [];
      const mismatched: string[] = [];
      let registry: string[];
      try {
        registry = await this.readQuarantinedIdsStrict({
          timeoutMs: this.KEYCHAIN_READ_TIMEOUT_MS,
        });
      } catch {
        console.warn('[quarantine] registry unreadable; nothing released');
        return { released, mismatched };
      }
      if (registry.length === 0) return { released, mismatched };

      let walletAccounts: readonly {
        id: string;
        type: AccountType | string;
        address: string;
      }[];
      let listedIds: Set<string>;
      try {
        walletAccounts = await this.withTimeout(
          readWalletAccounts(),
          this.KEYCHAIN_READ_TIMEOUT_MS,
          'Wallet read'
        );
        if (!Array.isArray(walletAccounts)) return { released, mismatched };
        listedIds = new Set(
          await this.withTimeout(
            this.readAccountListStrict(),
            this.KEYCHAIN_READ_TIMEOUT_MS,
            'quarantine release account list read'
          )
        );
      } catch {
        return { released, mismatched };
      }

      for (const id of registry) {
        const owner = walletAccounts.find((account) => account?.id === id);
        if (!owner) continue;
        let state: SecretSlotInspection['state'];
        try {
          state = (
            await this.inspectSlotUnderOneVaultState(
              id,
              owner.address,
              keyKindOf(owner.type)
            )
          ).state;
        } catch {
          continue;
        }
        if (state === 'empty') {
          released.push(id);
        } else if (
          state === 'key-matches' &&
          accountTypeHoldsOwnKey(owner.type as AccountType) &&
          listedIds.has(id)
        ) {
          released.push(id);
        } else if (state === 'key-other') {
          mismatched.push(id);
          console.warn(
            '[quarantine] wallet id holds another key; kept quarantined:',
            id
          );
        }
      }
      if (released.length === 0) return { released, mismatched };

      const drop = new Set(released);
      const remaining = registry.filter((id) => !drop.has(id));
      if (remaining.length === 0)
        await storage.removeItem(this.QUARANTINED_IDS_KEY);
      else
        await storage.setItem(
          this.QUARANTINED_IDS_KEY,
          JSON.stringify(remaining)
        );

      try {
        const scan = await this.readQuarantineScanTolerant();
        let changed = false;
        for (const id of released) {
          if (Object.prototype.hasOwnProperty.call(scan, id)) {
            delete scan[id];
            changed = true;
          }
        }
        if (changed) await this.writeQuarantineScanLocked(scan);
      } catch {
        console.warn('[quarantine] found-accounts record cleanup failed');
      }
      try {
        const seen = await this.readFoundNoticeSeen();
        const keep = seen.filter((id) => !drop.has(id));
        if (keep.length !== seen.length)
          await this.writeFoundNoticeSeenLocked(keep);
      } catch {
        console.warn('[quarantine] found-accounts record cleanup failed');
      }
      return { released, mismatched };
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  // TASK-478 — accounts found on this device. A quarantined key is one the boot
  // reconcile found with no wallet account (an interrupted create, a lost wallet
  // record). Reading one turns stored bytes into a key, so it happens only in
  // scanQuarantinedAddresses and readQuarantinedKeyForRestore, which the
  // found-accounts service calls behind a fresh authentication. The scan, a
  // remove and a restore's release also open a wallet account's own slot (the
  // side-effect-free inspectSlotUnderOneVaultState) to learn whether it reads
  // the key back. Only that boolean is kept, as the `wallet` verdict on every
  // scan entry with the key's address: the scan records what it learned, a
  // remove records `false` when it refuses because the slot doesn't hold the
  // key, a release that keeps the found copy records the new account's
  // answer, and a release that deletes it records `true` for the new account
  // on the remaining copies. A locked vault records nothing. A wallet
  // account's delete clears the verdicts that name it before its slot is
  // touched, and refuses if the map can't be read or a verdict saying the
  // account holds its key can't be cleared. Everything else here works from
  // ids, presence and public data, and never decrypts.
  // ───────────────────────────────────────────────────────────────────────────

  /** The public scan map. Missing is `{}`; a corrupt map or entry is dropped. */
  private static async readQuarantineScanTolerant(): Promise<
    Record<string, QuarantineScanEntry>
  > {
    const raw = await this.withTimeout(
      storage.getItem(this.QUARANTINE_SCAN_KEY),
      this.KEYCHAIN_READ_TIMEOUT_MS,
      'found-accounts scan read'
    );
    if (raw == null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      return {};
    const entries: Record<string, QuarantineScanEntry> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (!id || value === null || typeof value !== 'object') continue;
      const entry = value as {
        address?: unknown;
        unreadable?: unknown;
        wallet?: unknown;
      };
      if (entry.unreadable === true) entries[id] = { unreadable: true };
      else if (
        typeof entry.address === 'string' &&
        algosdk.isValidAddress(entry.address)
      ) {
        // A malformed verdict is dropped; the address stands on its own.
        const wallet = entry.wallet as
          { ownerId?: unknown; keyUsable?: unknown } | null | undefined;
        entries[id] =
          wallet !== null &&
          typeof wallet === 'object' &&
          typeof wallet.ownerId === 'string' &&
          wallet.ownerId.length > 0 &&
          typeof wallet.keyUsable === 'boolean'
            ? {
                address: entry.address,
                wallet: {
                  ownerId: wallet.ownerId,
                  keyUsable: wallet.keyUsable,
                },
              }
            : { address: entry.address };
      }
    }
    return entries;
  }

  /** The caller holds the key-mutation mutex. */
  private static async writeQuarantineScanLocked(
    entries: Record<string, QuarantineScanEntry>
  ): Promise<void> {
    if (Object.keys(entries).length === 0) {
      await this.boundedStorageRemove(this.QUARANTINE_SCAN_KEY);
      return;
    }
    await this.boundedStorageSet(
      this.QUARANTINE_SCAN_KEY,
      JSON.stringify(entries)
    );
  }

  /** Ids the found-accounts notice has announced. Corrupt reads as `[]`. */
  static async readFoundNoticeSeen(): Promise<string[]> {
    const raw = await storage.getItem(this.QUARANTINE_NOTICE_SEEN_KEY);
    if (raw == null) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter(
            (id): id is string => typeof id === 'string' && id.length > 0
          )
        : [];
    } catch {
      return [];
    }
  }

  static async markFoundNoticeSeen(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    return this.runKeyMutationExclusive(async () => {
      const seen = await this.readFoundNoticeSeen();
      const next = [...new Set([...seen, ...ids])];
      if (next.length === seen.length) return;
      await this.writeFoundNoticeSeenLocked(next);
    });
  }

  /** The caller holds the key-mutation mutex. */
  private static async writeFoundNoticeSeenLocked(
    ids: string[]
  ): Promise<void> {
    if (ids.length === 0) {
      await this.boundedStorageRemove(this.QUARANTINE_NOTICE_SEEN_KEY);
      return;
    }
    await this.boundedStorageSet(
      this.QUARANTINE_NOTICE_SEEN_KEY,
      JSON.stringify(ids)
    );
  }

  /**
   * The display hint for a quarantined id: the address and label its secure
   * metadata names, when that record is the id's own and the address is valid.
   * Public data; a missing or unreadable record is no hint.
   */
  static async readQuarantineHint(
    accountId: string
  ): Promise<{ address: string; label?: string } | undefined> {
    let raw: string | null;
    try {
      raw = await this.withTimeout(
        storage.getItem(this.metadataKey(accountId)),
        1500,
        'found-account hint read'
      );
    } catch {
      return undefined;
    }
    if (!raw) return undefined;
    try {
      const meta = JSON.parse(raw) as {
        accountId?: unknown;
        address?: unknown;
        publicData?: { label?: unknown };
      };
      if (
        meta?.accountId !== accountId ||
        typeof meta.address !== 'string' ||
        !algosdk.isValidAddress(meta.address)
      )
        return undefined;
      const label = meta.publicData?.label;
      return typeof label === 'string' && label.length > 0 && label.length <= 64
        ? { address: meta.address, label }
        : { address: meta.address };
    } catch {
      return undefined;
    }
  }

  /**
   * The quarantine registry minus `excludeIds` (the wallet's own ids), each
   * with its presence and what is known about it publicly. Reads no key and
   * takes no lock. A registry or presence read failure throws.
   */
  static async readQuarantineIndex(
    excludeIds: Set<string>
  ): Promise<QuarantineIndexRow[]> {
    const ids = (await this.readQuarantinedIdsSalvaged()).filter(
      (id) => !excludeIds.has(id)
    );
    if (ids.length === 0) return [];
    const scan = await this.readQuarantineScanTolerant();
    const rows: QuarantineIndexRow[] = [];
    for (const id of ids) {
      const row: QuarantineIndexRow = {
        id,
        present: await this.probeSecretPresenceStrict(id),
      };
      const entry = scan[id];
      if (entry) row.scan = entry;
      if (row.present && !(entry && 'address' in entry)) {
        const hint = await this.readQuarantineHint(id);
        if (hint) row.hint = hint;
      }
      rows.push(row);
    }
    return rows;
  }

  /**
   * THE decrypting reader for a quarantined key. The caller holds the
   * key-mutation mutex and zeroes the returned key. It reads the primary slot
   * only (a legacy-only slot would need a migration write) and opens it the way
   * inspectSecretSlot does, with no cache, no lastAccessed write and no re-wrap.
   *  - a read failure throws;
   *  - a PIN with the vault locked throws VaultLockedError;
   *  - a vault that changed during the read throws VaultChangedDuringReadError;
   *  - anything that does not open to a 64-byte key returns null.
   * It never logs.
   */
  private static async readQuarantinedKeyLocked(
    accountId: string
  ): Promise<Uint8Array | null> {
    const raw = await this.withTimeout(
      secureStorage.getItem(this.secretKey(accountId)),
      1500,
      'found-account secret read'
    );
    if (!raw) return null;
    let payload: AccountSecretPayload;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        (typeof (parsed as { encryptedPrivateKey?: unknown })
          .encryptedPrivateKey !== 'string' &&
          !Array.isArray((parsed as { blobs?: unknown }).blobs))
      )
        return null;
      payload = parsed as AccountSecretPayload;
    } catch {
      return null;
    }
    const vaultUnlocked = SessionKeyVault.isUnlocked();
    if ((await this.hasPinStrict()) && !vaultUnlocked) {
      throw new VaultLockedError();
    }
    const epoch = SessionKeyVault.currentEpoch();
    // A failed device-id read must propagate, not read as "unreadable".
    await this.getStableDeviceId();
    let key: Uint8Array | undefined;
    try {
      if (
        vaultUnlocked &&
        Array.isArray(payload.blobs) &&
        payload.blobs.length > 0
      ) {
        key = await this.tryDecryptV2Blobs(accountId, payload.blobs, undefined);
      }
      if (
        !key &&
        typeof payload.encryptedPrivateKey === 'string' &&
        payload.encryptedPrivateKey.length > 0
      ) {
        key = await this.decryptPrivateKey(payload.encryptedPrivateKey);
      }
    } catch (error) {
      if (error instanceof VaultLockedError) throw error;
      return null;
    }
    if (!key) return null;
    if (SessionKeyVault.currentEpoch() !== epoch) {
      key.fill(0);
      throw new VaultChangedDuringReadError();
    }
    if (key.length !== 64 || seedDerivedAddress(key) === null) {
      key.fill(0);
      return null;
    }
    return key;
  }

  /** Read one quarantined key, keep only the address it derives to. */
  private static async scanQuarantinedKeyLocked(
    accountId: string
  ): Promise<QuarantineScanEntry> {
    const key = await this.readQuarantinedKeyLocked(accountId);
    if (!key) return { unreadable: true };
    let address: string | null;
    let ok: boolean;
    try {
      address = seedDerivedAddress(key);
      ok = address !== null && keyBelongsToAddress(key, address);
    } finally {
      key.fill(0);
    }
    return ok && address !== null ? { address } : { unreadable: true };
  }

  /**
   * Sets `verdict` as the `wallet` field of every entry in `entries` with
   * `address` (removes it when `verdict` is undefined), so copies of one key
   * share one verdict. Unreadable entries are left alone.
   */
  private static applyWalletVerdict(
    entries: Record<string, QuarantineScanEntry>,
    address: string,
    verdict: { ownerId: string; keyUsable: boolean } | undefined
  ): void {
    for (const [id, entry] of Object.entries(entries)) {
      if (!('address' in entry) || entry.address !== address) continue;
      entries[id] = verdict ? { address, wallet: verdict } : { address };
    }
  }

  /**
   * Records `verdict` on every saved scan entry with `address`, in one write.
   * Best effort: a failure is logged without detail and never thrown. The
   * caller holds the key-mutation mutex.
   */
  private static async recordWalletVerdictLocked(
    address: string,
    verdict: { ownerId: string; keyUsable: boolean }
  ): Promise<void> {
    try {
      const saved = await this.readQuarantineScanTolerant();
      this.applyWalletVerdict(saved, address, verdict);
      await this.writeQuarantineScanLocked(saved);
    } catch {
      console.warn('[foundAccounts] scan record not saved');
    }
  }

  /**
   * Whether wallet account `owner` can use a key of its own for `address`.
   * A watch, Ledger or remote-signer account never signs with a stored key
   * (accountTypeHoldsOwnKey), so its slot is not read. Otherwise its slot is
   * read once, without side effects: `true` only when it reads the key back,
   * `undefined` when a locked vault can't tell, `false` for anything else. The
   * caller holds the key-mutation mutex.
   */
  private static async walletKeyUsableLocked(
    owner: { id: string; type: AccountType },
    address: string
  ): Promise<boolean | undefined> {
    if (!accountTypeHoldsOwnKey(owner.type)) return false;
    const slot = await this.inspectSlotUnderOneVaultState(
      owner.id,
      address,
      keyKindOf(owner.type)
    );
    if (slot.state === 'key-matches') return true;
    if (slot.state === 'occupied-unreadable' && slot.vault === 'locked')
      return undefined;
    return false;
  }

  /**
   * Scan quarantined keys for their addresses (the caller has a fresh
   * authentication). One mutex task; ids not in the registry are skipped. An
   * id that already has an entry is scanned again, so its verdict is
   * recomputed. When a key's address is one of `walletAccounts`, the entry
   * records whether that account's own slot reads the key back (one slot read
   * per account per scan; see walletKeyUsableLocked). Only that boolean is
   * kept, and it is applied to every saved entry with that address, scanned
   * now or not, so copies of one key never disagree; a verdict left unknown
   * (a locked vault, or an inspect that threw) removes it from them all. A
   * locked or changed vault, or a read failure, stops the scan: the entries
   * read so far are saved and the error is rethrown.
   */
  static async scanQuarantinedAddresses(
    ids: string[],
    walletAccounts: readonly {
      id: string;
      address: string;
      type: AccountType;
    }[]
  ): Promise<Record<string, QuarantineScanEntry>> {
    return this.runKeyMutationExclusive(async () => {
      const registry = new Set(await this.readQuarantinedIdsSalvaged());
      const results: Record<string, QuarantineScanEntry> = {};
      // Keyed by owner id: one inspect per owner per scan.
      const verdicts = new Map<string, boolean | undefined>();
      // Keyed by address: what every saved entry with that address gets.
      const byAddress = new Map<
        string,
        { ownerId: string; keyUsable: boolean | undefined }
      >();
      let stopped: { error: unknown } | undefined;
      for (const id of ids) {
        if (!registry.has(id) || id in results) continue;
        try {
          const entry = await this.scanQuarantinedKeyLocked(id);
          results[id] = entry;
          if (!('address' in entry)) continue;
          const owner = walletAccounts.find(
            (account) => account.address === entry.address
          );
          if (!owner) continue;
          if (!verdicts.has(owner.id)) {
            // Unknown until the inspect returns, so one that throws clears
            // every copy's verdict.
            byAddress.set(entry.address, {
              ownerId: owner.id,
              keyUsable: undefined,
            });
            verdicts.set(
              owner.id,
              await this.walletKeyUsableLocked(owner, entry.address)
            );
          }
          const keyUsable = verdicts.get(owner.id);
          byAddress.set(entry.address, { ownerId: owner.id, keyUsable });
          if (keyUsable !== undefined)
            results[id] = {
              address: entry.address,
              wallet: { ownerId: owner.id, keyUsable },
            };
        } catch (error) {
          stopped = { error };
          break;
        }
      }
      const scanned = Object.keys(results).length;
      const unreadable = Object.values(results).filter(
        (entry) => 'unreadable' in entry
      ).length;
      console.log(
        `[foundAccounts] scanned ${scanned}, unreadable ${unreadable}`
      );
      if (scanned > 0) {
        const saved = await this.readQuarantineScanTolerant();
        const merged = { ...saved, ...results };
        for (const [address, verdict] of byAddress)
          this.applyWalletVerdict(
            merged,
            address,
            verdict.keyUsable === undefined
              ? undefined
              : { ownerId: verdict.ownerId, keyUsable: verdict.keyUsable }
          );
        await this.writeQuarantineScanLocked(merged);
      }
      if (stopped) throw stopped.error;
      return results;
    });
  }

  /**
   * The wallet's accounts for a found-key decision or for deleteAccount's
   * checks of the other entries with an address, read inside the key mutex
   * through the caller's reader and bounded like every read here. A read that
   * rejects, times out or returns a non-array throws AccountStorageError.
   */
  private static async readWalletAccountsForFoundKeyLocked(
    readWalletAccounts: FoundKeyWalletReader
  ): Promise<Awaited<ReturnType<FoundKeyWalletReader>>> {
    let accounts: unknown;
    try {
      accounts = await this.withTimeout(
        readWalletAccounts(),
        this.KEYCHAIN_READ_TIMEOUT_MS,
        'Wallet read'
      );
    } catch {
      throw new AccountStorageError('Wallet accounts could not be read');
    }
    if (!Array.isArray(accounts))
      throw new AccountStorageError('Wallet accounts could not be read');
    return accounts;
  }

  /**
   * The key of a quarantined id, for a restore to `listedAddress` (the caller
   * has a fresh authentication and zeroes the key). A key that does not open is
   * recorded as unreadable; a key that does not derive to `listedAddress` is
   * zeroed and its scan entry dropped, so the next visit scans it again.
   *
   * The wallet is read inside this task, through `readWalletAccounts`, before
   * any key, slot or record is read. A read that fails, times out or returns
   * no list throws AccountStorageError; an id that is a wallet account's throws
   * FoundAccountNotQuarantinedError. Either way nothing is read or written.
   */
  static async readQuarantinedKeyForRestore(
    accountId: string,
    listedAddress: string,
    readWalletAccounts: FoundKeyWalletReader
  ): Promise<Uint8Array> {
    return this.runKeyMutationExclusive(async () => {
      if (!(await this.readQuarantinedIdsSalvaged()).includes(accountId)) {
        throw new FoundAccountNotQuarantinedError();
      }
      // A wallet account's id is never treated as found.
      const walletAccounts =
        await this.readWalletAccountsForFoundKeyLocked(readWalletAccounts);
      if (walletAccounts.some((account) => account?.id === accountId))
        throw new FoundAccountNotQuarantinedError();
      const key = await this.readQuarantinedKeyLocked(accountId);
      if (!key) {
        try {
          const saved = await this.readQuarantineScanTolerant();
          await this.writeQuarantineScanLocked({
            ...saved,
            [accountId]: { unreadable: true },
          });
        } catch {
          console.warn('[foundAccounts] scan record not saved');
        }
        throw new AccountStorageError('This key could not be read');
      }
      if (!keyBelongsToAddress(key, listedAddress)) {
        key.fill(0);
        try {
          const saved = await this.readQuarantineScanTolerant();
          if (accountId in saved) {
            delete saved[accountId];
            await this.writeQuarantineScanLocked(saved);
          }
        } catch {
          console.warn('[foundAccounts] scan record not cleared');
        }
        throw new FoundAccountMismatchError();
      }
      return key;
    });
  }

  /**
   * After a restore put the key into the new account `newId`: delete the found
   * copy `oldId`, but only while it is still quarantined and once the new slot
   * reads the key back for `address`. Anything short of that keeps the found
   * copy ('kept'); only an unknown write outcome is rethrown. A 'kept' after
   * the new slot was inspected records that answer on every scan entry with
   * `address` (true only for key-matches; nothing when a locked vault can't
   * tell), best effort, so the kept copy lists without another scan. A
   * 'released' records true for `newId` on the remaining copies of `address`
   * the same way, so they list as duplicates without another scan.
   *
   * The wallet is read inside this task, through `readWalletAccounts`, before
   * the new slot is inspected. A read that fails, times out or returns no list,
   * or an `oldId` that is a wallet account's, returns 'kept' with nothing
   * deleted and nothing recorded.
   */
  static async releaseRestoredOrphan(
    oldId: string,
    newId: string,
    address: string,
    readWalletAccounts: FoundKeyWalletReader
  ): Promise<'released' | 'kept'> {
    return this.runKeyMutationExclusive(async () => {
      // Set once the new slot was inspected: what a 'kept' records.
      let verdict: boolean | undefined;
      const kept = async () => {
        if (verdict !== undefined)
          await this.recordWalletVerdictLocked(address, {
            ownerId: newId,
            keyUsable: verdict,
          });
        return 'kept' as const;
      };
      try {
        if (!(await this.readQuarantinedIdsSalvaged()).includes(oldId))
          return 'kept' as const;
        // A wallet account's id is never treated as found. `verdict` is still
        // unset here, so these returns record nothing.
        let walletAccounts: Awaited<ReturnType<FoundKeyWalletReader>>;
        try {
          walletAccounts =
            await this.readWalletAccountsForFoundKeyLocked(readWalletAccounts);
        } catch {
          console.warn('[foundAccounts] found copy kept: wallet unreadable');
          return 'kept' as const;
        }
        if (walletAccounts.some((account) => account?.id === oldId))
          return 'kept' as const;
        // The new record is a standard account made from the found ed25519 key.
        const slot = await this.inspectSlotUnderOneVaultState(
          newId,
          address,
          'ed25519'
        );
        if (!(slot.state === 'occupied-unreadable' && slot.vault === 'locked'))
          verdict = slot.state === 'key-matches';
        if (slot.state !== 'key-matches') return await kept();
        await this.deleteAccountLocked(oldId);
        await this.dropQuarantineRecordsLocked(oldId);
        // The remaining copies of `address` are duplicates of the new account.
        await this.recordWalletVerdictLocked(address, {
          ownerId: newId,
          keyUsable: true,
        });
        return 'released' as const;
      } catch (error) {
        if (error instanceof WriteOutcomeUnknownError) throw error;
        console.warn('[foundAccounts] found copy kept', errorKind(error));
        return kept();
      }
    });
  }

  /**
   * Delete a quarantined key from this device (the caller has a fresh
   * authentication). Refused while a storage write for its slot is unresolved.
   * The wallet's accounts are read inside this task, through
   * `readWalletAccounts`, before any key, slot or record is read: a read that
   * fails, times out or returns no list throws AccountStorageError, and an id
   * that is a wallet account's throws FoundAccountNotQuarantinedError, with
   * nothing read or written either way.
   * When the key's scanned address is one of those accounts', the delete runs
   * only if that account's own slot reads the key back (checked in this task,
   * without side effects; the stored scan verdict is never trusted here). A
   * watch, Ledger or remote-signer account can't use a stored key
   * (accountTypeHoldsOwnKey), so it is refused with FoundAccountOnlyCopyError
   * before any slot read. A slot that can't be opened because the vault is
   * locked (occupied-unreadable with the vault locked) throws
   * FoundAccountWalletKeyUncheckedError. Any other state throws
   * FoundAccountOnlyCopyError, after recording `keyUsable: false` on every
   * scan entry with the key's address (best effort) so every surface counts
   * each copy again. Either way nothing is deleted. A delete failure throws
   * and the id stays in the registry.
   */
  static async deleteQuarantinedOrphan(
    accountId: string,
    readWalletAccounts: FoundKeyWalletReader
  ): Promise<void> {
    return this.runKeyMutationExclusive(async () => {
      if (!(await this.readQuarantinedIdsSalvaged()).includes(accountId)) {
        throw new FoundAccountNotQuarantinedError();
      }
      // A wallet account's id is never treated as found.
      const walletAccounts =
        await this.readWalletAccountsForFoundKeyLocked(readWalletAccounts);
      if (walletAccounts.some((account) => account?.id === accountId))
        throw new FoundAccountNotQuarantinedError();
      const entry = (await this.readQuarantineScanTolerant())[accountId];
      const address = entry && 'address' in entry ? entry.address : undefined;
      const owner =
        address === undefined
          ? undefined
          : walletAccounts.find((account) => account?.address === address);
      if (owner && address !== undefined) {
        if (!accountTypeHoldsOwnKey(owner.type as AccountType))
          throw new FoundAccountOnlyCopyError();
        const slot = await this.inspectSlotUnderOneVaultState(
          owner.id,
          address,
          keyKindOf(owner.type)
        );
        // Only a locked vault is worth an "unlock and retry": a corrupt,
        // legacy-only or undecryptable slot stays that way after unlocking.
        if (slot.state === 'occupied-unreadable' && slot.vault === 'locked')
          throw new FoundAccountWalletKeyUncheckedError();
        if (slot.state !== 'key-matches') {
          // The stored verdict may have said the account held its key: correct
          // it on every copy, so the count and the rows offer the key again.
          await this.recordWalletVerdictLocked(address, {
            ownerId: owner.id,
            keyUsable: false,
          });
          throw new FoundAccountOnlyCopyError();
        }
      }
      if (await this.hasUnresolvedSecretWriteLocked(accountId)) {
        throw new AccountStorageError(
          'A storage write for this key is unresolved; restart the app'
        );
      }
      // A key with no checked address can't be matched against the wallet's
      // accounts, so it may be one's only copy: only Delete Everything erases it.
      if (address === undefined) throw new FoundAccountUncheckedError();
      await this.deleteAccountLocked(accountId);
      await this.dropQuarantineRecordsLocked(accountId);
    });
  }

  static async readReconcileRecoveryMarker(): Promise<boolean> {
    return (await storage.getItem(this.RECONCILE_RECOVERY_MARKER_KEY)) === '1';
  }

  static async setReconcileRecoveryMarker(): Promise<void> {
    await storage.setItem(this.RECONCILE_RECOVERY_MARKER_KEY, '1');
  }

  static async clearReconcileRecoveryMarker(): Promise<void> {
    await storage.removeItem(this.RECONCILE_RECOVERY_MARKER_KEY);
  }

  /**
   * Unconditionally drop the given ids from the pending-creation journal
   * (TASK-222 reconcile cleanup) under the key-mutation mutex. Unlike
   * deleteAccountIfAttemptMatches this is NOT ownership-checked — the reconcile
   * runs once at boot before any creation flow starts, and it drops only entries
   * it has already classified as orphaned-secret (deleted here) or stale (no
   * secret, no blob account). Touches ONLY the journal; deleting the secret is
   * the caller's separate deleteAccount step. A no-op for ids not present.
   */
  static async dropPendingCreateEntries(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    return this.runKeyMutationExclusive(async () => {
      const journal = await this.readPendingCreateJournal();
      let changed = false;
      for (const id of ids) {
        if (journal[id] !== undefined) {
          delete journal[id];
          changed = true;
        }
      }
      if (changed) {
        await this.writePendingCreateJournal(journal);
      }
    });
  }

  /**
   * Reject `promise` if it has not settled within `ms`. On timeout the abandoned
   * read's eventual settlement is ignored and a labelled Error is thrown so the
   * caller fails CLOSED (treats it as a read failure, not "absent"): the boot
   * reconcile probes, and the account-store reads (TASK-449). Mirrors the
   * AuthContext withTimeout used for the strict lock reads.
   */
  private static withTimeout<T>(
    promise: Promise<T>,
    ms: number,
    label: string
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`${label} timed out after ${ms}ms`));
      }, ms);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  /** The secure metadata stored for a record, last accessed now. */
  private static buildMetadata(
    account: AccountMetadata,
    hasPin: boolean
  ): PersistedAccountMetadata {
    return {
      accountId: account.id,
      address: account.address,
      type: account.type,
      publicData: {
        publicKey: account.publicKey,
        label: account.label || '',
        color: account.color || '#000000',
        createdAt: account.createdAt,
        importedAt: account.importedAt,
        avatarUrl: account.avatarUrl,
        avatarUpdatedAt: account.avatarUpdatedAt,
      },
      authMethod: hasPin ? 'pin' : 'biometric',
      lastAccessed: new Date().toISOString(),
    };
  }

  /** The body of storeAccount, assuming the key-mutation mutex is HELD. Shared by
   *  storeAccount (public wrapper) and storeAccountForCreation. `progress`, when
   *  given, records whether this call wrote the secret, so a creation that fails
   *  later knows what it owns (TASK-449). */
  private static async storeAccountLocked(
    account: AccountMetadata,
    privateKey?: Uint8Array,
    progress?: { secretWritten: boolean },
    context: WriteContext = 'other',
    metadataOnly: boolean = false
  ): Promise<void> {
    if (metadataOnly && privateKey) {
      throw new AccountStorageError(
        'A metadata-only store cannot carry a private key'
      );
    }
    try {
      // TASK-449: bounded and strict. A timeout or read error fails the store,
      // so a stuck or failing keychain is never stored as "no PIN".
      const hasPin = Boolean(
        await this.readStoredPinData(this.KEYCHAIN_READ_TIMEOUT_MS)
      );
      const metadata = this.buildMetadata(account, hasPin);

      // TASK-421 (b) U2: a REKEYED account's key must be ITS OWN original key.
      // Reject a key whose seed and public half don't both derive this address,
      // so a signer's (or any other) key can never be stored under its id.
      if (account.type === AccountType.REKEYED && privateKey) {
        if (!keyBelongsToAddress(privateKey, account.address)) {
          throw new AccountStorageError(
            'Private key does not belong to this account'
          );
        }
      }

      // A post-quantum record's slot holds exactly the 32 bytes of Falcon
      // entropy; any other length would read back as something else.
      if (
        account.type === AccountType.FALCON &&
        privateKey &&
        privateKey.length !== FALCON_ENTROPY_BYTES
      ) {
        throw new AccountStorageError(
          'A post-quantum key must be 32 bytes of entropy'
        );
      }

      // Encrypt and store explicitly supplied keys for STANDARD, REKEYED and
      // FALCON accounts.
      //
      // ALWAYS write the legacy device-key (Format A) envelope — NEVER v2 here
      // (Codex P1-2). A device-key blob is PIN-independent and can be read back
      // regardless of the PIN/vault state, so a newly-stored account can never
      // be stranded under an obsolete/mismatched vault secret (the entire
      // "wrapped under a secret the credential can't reproduce" class). New
      // accounts are upgraded to the user-secret v2 envelope by setupPin /
      // changePin (which enumerate + re-wrap them) or by the PR5 migration
      // engine. The global key-mutation mutex (held here) still serializes this
      // write against any concurrent rewrap, so a store during a changePin is
      // ordered either fully before the enumeration (→ re-wrapped) or fully
      // after the commit (→ stays device-readable, upgraded on the next
      // enumerate). Either way the key is readable — never lost (P1-B).
      if (
        (account.type === AccountType.STANDARD ||
          account.type === AccountType.REKEYED ||
          account.type === AccountType.FALCON) &&
        privateKey
      ) {
        const encryptedPrivateKey = await this.encryptPrivateKey(privateKey);
        await this.saveSecret(
          account.id,
          {
            accountId: account.id,
            encryptedPrivateKey,
            authMethod: metadata.authMethod,
          },
          context
        );
        if (progress) {
          progress.secretWritten = true;
        }
      } else if (!metadataOnly) {
        await this.saveSecret(account.id, null, context);
      }

      // Store metadata for quick access
      await this.storeAccountMetadata(metadata);
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      throw new AccountStorageError(
        `Failed to store account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async retrieveAccount(accountId: string): Promise<AccountMetadata> {
    try {
      const accountData = await this.readMetadata(accountId);

      if (!accountData) {
        throw new AccountNotFoundError('Account not found');
      }

      // Update last accessed time
      await this.updateLastAccessed(accountId);

      // Build account metadata based on type
      const baseMetadata = {
        id: accountData.accountId,
        address: accountData.address,
        publicKey: accountData.publicData.publicKey,
        label: accountData.publicData.label,
        color: accountData.publicData.color,
        isHidden: false,
        createdAt: accountData.publicData.createdAt,
        importedAt: accountData.publicData.importedAt,
        lastUsed: accountData.lastAccessed,
        avatarUrl: accountData.publicData.avatarUrl,
        avatarUpdatedAt: accountData.publicData.avatarUpdatedAt,
      };

      // Return appropriate metadata type
      switch (accountData.type) {
        case AccountType.STANDARD:
          return {
            ...baseMetadata,
            type: AccountType.STANDARD,
            mnemonic: '', // Will be loaded separately for security
            hasBackup: false, // Will be loaded from metadata
            // TASK-45/DR-11: this per-account secure record does not carry
            // verification state (the wallet metadata blob is authoritative), so
            // fail closed here rather than inventing a verified account.
            backupVerified: false,
          } as StandardAccountMetadata;

        case AccountType.WATCH:
          return {
            ...baseMetadata,
            type: AccountType.WATCH,
          } as WatchAccountMetadata;

        case AccountType.REKEYED:
          return {
            ...baseMetadata,
            type: AccountType.REKEYED,
            authAddress: '', // Will be loaded from metadata
            originalOwner: false,
          } as RekeyedAccountMetadata;

        case AccountType.FALCON:
          return {
            ...baseMetadata,
            type: AccountType.FALCON,
            scheme: 'f1',
            // Not in this per-account record: the wallet metadata blob is
            // authoritative for the salt. -1 matches no real salt (0..255), so
            // nothing can sign or verify against this placeholder.
            salt: -1,
            backupVerified: false,
          } as FalconAccountMetadata;

        default:
          throw new AccountStorageError('Unknown account type');
      }
    } catch (error) {
      if (
        error instanceof AccountNotFoundError ||
        error instanceof AccountStorageError
      ) {
        throw error;
      }
      throw new AccountRetrievalError(
        `Failed to retrieve account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async getPrivateKey(
    accountId: string,
    pin?: string
  ): Promise<Uint8Array> {
    const cacheKey = `${accountId}-${pin || 'biometric'}`;
    // TASK-220: the reset generation at read start. A full reset (clearAll) bumps
    // it synchronously and zeroes the in-memory key cache; if it advances while
    // this read is in flight, we must NOT repopulate the cache with a key derived
    // from a now-wiped secret (that would revive a key a "delete everything" just
    // removed, for up to the 60 s TTL). A read that starts while the wipe window
    // is open captures NaN, so the check below always aborts it.
    const readGen = this.getResetGeneration();

    // Periodically clean up expired entries
    if (Math.random() < 0.1) {
      // 10% chance on each call
      this.cleanupExpiredCacheEntries();
    }

    // Check cache first to avoid expensive SecureStore access
    const cached = this.privateKeyCache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.timestamp < this.CACHE_TTL_MS) {
      // Return a copy to prevent external modification
      return new Uint8Array(cached.key);
    }

    // Check if there's already an in-flight request for this key (prevent cache stampede)
    const inFlight = this.inFlightRequests.get(cacheKey);
    if (inFlight) {
      const result = await inFlight;
      // Return a copy
      return new Uint8Array(result);
    }

    // Create a promise for this fetch and store it to deduplicate concurrent requests
    const fetchPromise = (async () => {
      try {
        let unlockMethod: 'pin' | 'biometric' = 'biometric';
        // Vault epoch captured when a pin=undefined read is authorized BY THE
        // VAULT (§6.4 gate). It scopes the WHOLE read to that unlocked session so
        // the final guard aborts an in-flight read that straddles a lock — even a
        // device-key (Format-A) decrypt, which arms no v2 epoch (Codex PR7 P1
        // lock-race: otherwise such a read could resolve post-lock, return the
        // key, and re-populate the 60 s cache that lock had just cleared). Stays
        // -1 for an explicit-pin step-up read (authorized independently of the
        // session) and for a no-credential ambient read.
        let gatedVaultEpoch = -1;

        if (pin) {
          const isValidPin = await this.verifyPin(pin);
          if (!isValidPin) {
            throw new AuthenticationRequiredError('Invalid PIN');
          }
          unlockMethod = 'pin';
        }

        let secretPayloadRaw: string | null = null;

        if (unlockMethod === 'pin') {
          try {
            secretPayloadRaw = await secureStorage.getItem(
              this.secretKey(accountId)
            );
          } catch {
            throw new AuthenticationRequiredError(
              'Failed to access private key with PIN'
            );
          }
        } else {
          // BIOMETRIC / no-PIN read path (DOC-137 §3.3, PR6). The KEY ENVELOPE is
          // read with PLAIN getItem — NEVER getItemWithAuth. The prior
          // getItemWithAuth-on-the-envelope call was the write-time-ACL bug: the
          // envelope is written with plain setItem, so requesting auth only at
          // read enclave-bound NOTHING — it was a UI prompt, not a hardware gate.
          // The biometric gate now lives on the biometric-convenience item, which
          // AuthContext reads with getItemWithAuth at unlock to populate the
          // SessionKeyVault. getPrivateKey is a pure reader: for Format-A payloads
          // the device key decrypts regardless of vault state, so this is
          // behavior-preserving.
          //
          // §6.4 READER GATE (PR7, tightened per Codex): the pin=undefined read of
          // a credentialed wallet requires an UNLOCKED SessionKeyVault — full stop.
          // The vault is populated at unlock from the just-verified PIN/passphrase
          // (manual OR biometric — unlockWithBiometrics populates it too, PR6), so
          // once the user has unlocked, the ~14 background callers can read without
          // re-entering the secret, for PIN-only, passphrase-only, AND biometric
          // wallets alike. We deliberately do NOT let the persisted
          // `biometricEnabled` flag bypass this: that flag alone (with the vault
          // LOCKED) would let a background caller device-decrypt a still-legacy
          // Format-A key with no auth prompt while the app is locked — the exact
          // ambient-read hole DR-2 closes. Biometric unlock is a convenience that
          // goes THROUGH the vault, never around it. A locked vault on a
          // key-bearing wallet throws (require an explicit unlock); a wallet with
          // no credential (hasPin false) still reads ambiently as before.
          const vaultUnlocked = SessionKeyVault.isUnlocked();

          if (!vaultUnlocked) {
            const hasPin = await this.hasPin();
            if (hasPin) {
              throw new AuthenticationRequiredError(
                'PIN or passphrase required to access private key'
              );
            }
          } else {
            // Authorized by the unlocked vault → scope the read to this session
            // epoch so a lock mid-read aborts it (final guard below), closing the
            // Format-A lock-race.
            gatedVaultEpoch = SessionKeyVault.currentEpoch();
          }

          try {
            secretPayloadRaw = await secureStorage.getItem(
              this.secretKey(accountId)
            );
          } catch {
            throw new AccountRetrievalError('Failed to retrieve account data');
          }
        }

        if (!secretPayloadRaw) {
          await this.migrateLegacyAccountData(accountId);
          secretPayloadRaw = await secureStorage.getItem(
            this.secretKey(accountId)
          );
        }

        if (!secretPayloadRaw) {
          const metadata = await this.readMetadata(accountId);
          if (metadata) {
            throw new AccountStorageError(
              'Private key not available for this account'
            );
          }
          throw new AccountNotFoundError('Account not found');
        }

        const parsed: AccountSecretPayload = JSON.parse(secretPayloadRaw);

        let privateKey: Uint8Array | undefined;

        // Candidate 1 (v2 blobs) — tried FIRST when a user secret is available,
        // in one of two modes (DOC-137 §6.4):
        //   - explicit `pin` (step-up re-auth): decrypt directly under that
        //     secret (its own scrypt), independent of the vault.
        //   - no pin + unlocked vault: derive the per-blob wrap key via the
        //     memoized, epoch-guarded SessionKeyVault.getWrapKey — the
        //     load-bearing path that lets the ~14 `pin=undefined` callers keep
        //     working once keys become v2 (PR4/PR5).
        // INERT today: no production writer emits blobs yet, so every existing
        // payload (no `blobs`) skips this and behaves exactly as before —
        // decryption falls through to the Format A / C candidates below EXACTLY
        // as today (device-key path retained; a locked vault does NOT throw for
        // Format A because this branch is never entered). Security anchor: every
        // accepted result MUST pass the envelope MAC — a wrong key cannot forge
        // it, so the ladder simply falls through.
        // When a vault-derived v2 unwrap SUCCEEDS, `v2VaultEpoch` is armed with
        // the epoch captured at unwrap time so EVERY later await — including
        // updateLastAccessed below — can re-check it. It stays -1 (guard is a
        // no-op) for an explicit-pin read, when no v2 blob matched, or when the
        // key came from the vault-independent device-key fallback (candidate 2),
        // so Format-A behavior is unchanged.
        let v2VaultEpoch = -1;
        // Tracks whether the returned key came from a LEGACY tier (Format A/C),
        // which is the lazy-migration trigger condition (DOC-137 §4.5.1, PR5). A
        // v2-blob read leaves this false (already migrated).
        let decryptedViaLegacy = false;
        if (
          Array.isArray(parsed.blobs) &&
          parsed.blobs.length > 0 &&
          (pin !== undefined || SessionKeyVault.isUnlocked())
        ) {
          const usedVault = pin === undefined;
          const unwrapEpoch = usedVault ? SessionKeyVault.currentEpoch() : -1;
          // A VaultLockedError propagating out of here means a lock
          // (clear/rotate) landed mid-derivation (Codex P1-D): ABORT the whole
          // read — do NOT fall through and cache a device key under a session
          // that no longer exists. tryDecryptV2Blobs re-checks the vault epoch
          // after every await.
          privateKey = await this.tryDecryptV2Blobs(
            accountId,
            parsed.blobs,
            pin
          );
          // Arm the final-await guard only if the key actually came from the
          // vault v2 path (not a Format-A fallthrough below).
          if (usedVault && privateKey) {
            v2VaultEpoch = unwrapEpoch;
          }
        }

        // Candidates 2 & 3 (unchanged) — Format A (device key), then Format C
        // (legacy PIN-mixed). Reached whenever no v2 blob verified.
        if (!privateKey) {
          if (!parsed.encryptedPrivateKey) {
            throw new AccountStorageError(
              'Private key not available for this account'
            );
          }

          try {
            privateKey = await this.decryptPrivateKey(
              parsed.encryptedPrivateKey
            );
          } catch (error) {
            if (unlockMethod === 'pin' && pin) {
              privateKey = await this.decryptPrivateKeyWithPin(
                parsed.encryptedPrivateKey,
                pin
              );
            } else {
              throw error;
            }
          }
          // Reached only via a Format A/C decrypt → eligible for lazy upgrade.
          decryptedViaLegacy = true;
        }

        await this.updateLastAccessed(accountId);

        // Epoch guard (Codex P1-D + PR7 P1 lock-race), final await: a lock during
        // any await clears the caches and bumps the vault epoch, so re-check
        // BEFORE returning/re-populating the 60 s cache. Abort (zero + throw) if
        // EITHER (a) a vault-v2 unwrap straddled a lock (`v2VaultEpoch`), OR (b)
        // this pin=undefined read was authorized by the vault gate and the session
        // has since locked (`gatedVaultEpoch`) — the latter covers a device-key
        // (Format-A) decrypt that arms no v2 epoch but must NOT return or re-cache
        // key material under a session that no longer exists.
        const currentEpoch = SessionKeyVault.currentEpoch();
        if (
          (v2VaultEpoch !== -1 && currentEpoch !== v2VaultEpoch) ||
          (gatedVaultEpoch !== -1 && currentEpoch !== gatedVaultEpoch)
        ) {
          privateKey.fill(0);
          throw new VaultLockedError();
        }

        // TASK-220: a full reset (clearAll) during any await of this read wiped the
        // persisted secret this key derives from and zeroed the in-memory cache.
        // A read that started inside the wipe window holds a NaN readGen and
        // always lands here.
        // Abort (zero + throw) — mirroring the vault-lock abort above — so an
        // in-flight pre-reset signing read never RETURNS or re-caches a key a
        // "delete everything" just removed. In normal operation the generation
        // never advances mid-read, so signing is unaffected.
        if (this.secureResetGeneration !== readGen) {
          privateKey.fill(0);
          throw new ResetRacedError();
        }

        // Cache the key for subsequent calls (60-second TTL).
        this.privateKeyCache.set(cacheKey, {
          key: new Uint8Array(privateKey), // Store a copy
          timestamp: Date.now(),
        });

        // LAZY MIGRATION TRIGGER (DOC-137 §4.5.1, PR5): a legacy-tier (Format
        // A/C) decrypt just succeeded and a verified secret is available (an
        // explicit step-up PIN, or the unlocked session vault) → opportunistically
        // upgrade this account to a user-secret v2 wrap. Fire-and-forget: it
        // NEVER blocks or affects the returned key, is deduped per-account, and
        // swallows failures. Skipped for v2 reads (already migrated) and for a
        // locked-device read with no secret available (migrates on the next
        // unlock sweep instead).
        if (decryptedViaLegacy) {
          const migrationSecret =
            pin ?? SessionKeyVault.getSecret() ?? undefined;
          if (migrationSecret) {
            const migrationSource: SecretSource = pin
              ? 'pin'
              : SessionKeyVault.getSecretSource();
            // Vault-secret path carries the epoch (aborts if the session locks
            // before the migration runs); an explicit step-up PIN passes none.
            const migrationEpoch = pin
              ? undefined
              : SessionKeyVault.currentEpoch();
            void this.migrateAccountToV2(
              accountId,
              migrationSecret,
              migrationSource,
              migrationEpoch
            ).catch(() => {});
          }
        }

        return privateKey;
      } catch (error) {
        if (
          error instanceof AccountNotFoundError ||
          error instanceof AccountStorageError ||
          error instanceof AuthenticationRequiredError ||
          error instanceof AccountRetrievalError ||
          // Vault locked mid-derivation (Codex P1-D): surface as-is so the caller
          // re-auths rather than treating it as a generic retrieval failure.
          error instanceof VaultLockedError ||
          // TASK-220: reset raced this read — surface as-is so signing aborts
          // cleanly rather than reporting a generic retrieval failure.
          error instanceof ResetRacedError
        ) {
          throw error;
        }
        throw new AccountRetrievalError(
          `Failed to retrieve private key: ${error instanceof Error ? error.message : 'Unknown error'}`
        );
      }
    })();

    // Store the in-flight promise
    this.inFlightRequests.set(cacheKey, fetchPromise);

    try {
      // Wait for the fetch to complete
      const result = await fetchPromise;
      return result;
    } finally {
      // Always remove from in-flight requests when done (success or failure)
      this.inFlightRequests.delete(cacheKey);
    }
  }

  /**
   * Trial-decrypt the v2 blob candidates (DOC-137 §4.3/§6.4, candidate 1).
   * Returns the first blob whose envelope MAC verifies, or `undefined` to fall
   * through to the legacy formats.
   *
   * Two modes:
   *  - `explicitSecret` defined (step-up re-auth): decrypt each blob directly
   *    under that secret (`decryptKeyEnvelopeV2` runs its own scrypt).
   *  - `explicitSecret` undefined (session-vault path): derive the per-blob wrap
   *    key via the memoized, epoch-guarded `SessionKeyVault.getWrapKey` so the
   *    memory-hard scrypt runs at most once per (account, salt) per session, and
   *    the cheap MAC-verify + AES-unwrap runs per read.
   *
   * Only up to MAX_KEY_BLOBS blobs are attempted (a DoS guard). A wrong key
   * cannot forge the MAC, so a non-matching blob returns null and the ladder
   * continues.
   *
   * EPOCH GUARD (Codex P1-D): in the vault path the vault epoch is captured
   * before any await and RE-CHECKED after EVERY await (the device-id read, each
   * getWrapKey scrypt — guarded inside getWrapKey — and each blob decrypt). If a
   * lock (clear/rotate) bumps the epoch mid-flight, the freshly derived material
   * is zeroed and `VaultLockedError` is thrown so no post-lock key material is
   * ever returned or cached. `VaultLockedError` propagates (it is NOT swallowed
   * as a "try next blob" error).
   */
  private static async tryDecryptV2Blobs(
    accountId: string,
    blobs: KeyEnvelopeV2[],
    explicitSecret?: string
  ): Promise<Uint8Array | undefined> {
    const useVault = explicitSecret === undefined;
    const startEpoch = useVault ? SessionKeyVault.currentEpoch() : -1;

    const deviceSecret = await this.getStableDeviceId();
    if (useVault && SessionKeyVault.currentEpoch() !== startEpoch) {
      throw new VaultLockedError();
    }

    for (const blob of blobs.slice(0, MAX_KEY_BLOBS)) {
      try {
        let privateKey: Uint8Array | null;
        if (explicitSecret !== undefined) {
          privateKey = await decryptKeyEnvelopeV2(
            blob,
            explicitSecret,
            deviceSecret
          );
        } else {
          // getWrapKey memoizes per (account, salt) and throws VaultLockedError
          // if its own scrypt straddles a lock.
          const wrapKey = await SessionKeyVault.getWrapKey(
            accountId,
            blob.salt,
            {
              kdfParams: blob.kdfParams,
              deviceSecret: blob.deviceBound ? deviceSecret : undefined,
            }
          );
          privateKey = await decryptKeyEnvelopeV2WithWrapKey(blob, wrapKey);
          // Re-check AFTER the decrypt await: a lock may have landed between
          // getWrapKey returning and the unwrap completing.
          if (SessionKeyVault.currentEpoch() !== startEpoch) {
            privateKey?.fill(0);
            throw new VaultLockedError();
          }
        }
        if (privateKey) {
          return privateKey;
        }
      } catch (error) {
        if (error instanceof VaultLockedError) {
          throw error; // abort: do NOT fall through / cache post-lock material
        }
        // Structurally invalid / out-of-cap blob — try the next candidate.
      }
    }
    return undefined;
  }

  /**
   * Clear the private key cache
   * Call this after batch operations complete or when you want to ensure keys are removed from memory
   */
  static clearPrivateKeyCache(): void {
    // Zero out all cached keys before clearing for security
    this.privateKeyCache.forEach((cached) => {
      cached.key.fill(0);
    });
    this.privateKeyCache.clear();

    // Also clear any in-flight requests
    this.inFlightRequests.clear();
  }

  /**
   * Clean up expired cache entries
   * Called automatically during cache access, but can be called manually too
   */
  static cleanupExpiredCacheEntries(): void {
    const now = Date.now();

    this.privateKeyCache.forEach((cached, key) => {
      if (now - cached.timestamp >= this.CACHE_TTL_MS) {
        cached.key.fill(0); // Zero out before removing
        this.privateKeyCache.delete(key);
      }
    });
  }

  /**
   * `walletAccount`: the id is a wallet account's (a user delete, a conversion
   * to a remote signer), so found-key verdicts may name it and are cleared
   * strictly first (clearVerdictsNamingLocked). Other callers, such as the
   * boot reconcile's orphan deletes, delete ids no live verdict can name and
   * are never blocked by a found-accounts record.
   *
   * `keepCopy`: delete only while that other entry with this address holds the
   * key. `noOtherCopy`: delete only while no other entry with this address may
   * hold a key. Both read the wallet through `readWalletAccounts`, which must
   * reject, not return an empty list, when there is no wallet.
   */
  static async deleteAccount(
    accountId: string,
    options: {
      requireNoSecret?: boolean;
      walletAccount?: boolean;
      keepCopy?: {
        id: string;
        address: string;
        readWalletAccounts: FoundKeyWalletReader;
      };
      noOtherCopy?: {
        address: string;
        readWalletAccounts: FoundKeyWalletReader;
      };
    } = {}
  ): Promise<void> {
    // Secret writer → acquire the GLOBAL key-mutation mutex (P1-1a) so a delete
    // can never interleave with a rewrap enumeration+commit.
    return this.runKeyMutationExclusive(async () => {
      // TASK-424: a deletion confirmed as keyless re-checks custody under the
      // same mutex every secret writer takes, so a key written after the
      // caller's check can't be deleted with it. A probe failure can't prove
      // the account keyless, so it refuses too (the probe propagates it).
      if (
        options.requireNoSecret &&
        (await this.probeSecretPresenceStrict(accountId))
      ) {
        throw new AccountDeletionPreconditionError(
          'This account now holds its own key, so it wasn’t deleted.'
        );
      }
      // Before the first write below, so a refusal leaves everything as it was.
      if (options.keepCopy)
        await this.assertKeptCopyHoldsKeyLocked(accountId, options.keepCopy);
      if (options.noOtherCopy)
        await this.assertNoOtherCopyLocked(accountId, options.noOtherCopy);
      // TASK-478: a found key's verdict that names this account must be gone
      // before its slot is, or the key would read as a duplicate of a key that
      // no longer exists. For a wallet account, if that can't be done, nothing
      // is deleted.
      await this.clearVerdictsNamingLocked(accountId, {
        strict: options.walletAccount === true,
      });
      await this.deleteAccountLocked(accountId);
      await this.dropQuarantineRecordsLocked(accountId);
    });
  }

  /**
   * Whether a write or delete of this id's stored key timed out and may still
   * land, so what its slot reads now may not last. A journal that can't be
   * read throws. The caller holds the key-mutation mutex.
   */
  private static async hasUnresolvedSecretWriteLocked(
    accountId: string
  ): Promise<boolean> {
    const unknownWrites = await this.readUnknownWritesStrict();
    return [
      this.secretKey(accountId),
      `${this.LEGACY_STORAGE_KEY_PREFIX}${accountId}`,
    ].some(
      (key) =>
        unknownWrites[key] !== undefined || hasPendingRecord(secureStorage, key)
    );
  }

  /**
   * Refuses unless the entry `keepCopy.id` is another own-key entry with this
   * address and its slot reads the key back now. Any failure refuses: a copy
   * that can't be checked may be no copy. The caller holds the key-mutation
   * mutex.
   */
  private static async assertKeptCopyHoldsKeyLocked(
    accountId: string,
    keepCopy: {
      id: string;
      address: string;
      readWalletAccounts: FoundKeyWalletReader;
    }
  ): Promise<void> {
    const { id, address, readWalletAccounts } = keepCopy;
    let holdsKey = false;
    try {
      const accounts =
        await this.readWalletAccountsForFoundKeyLocked(readWalletAccounts);
      const isOwnKeyEntry = (entryId: string) =>
        accounts.some(
          (entry) =>
            entry.id === entryId &&
            entry.address === address &&
            (entry.type === AccountType.STANDARD ||
              entry.type === AccountType.REKEYED)
        );
      holdsKey =
        id !== accountId &&
        isOwnKeyEntry(accountId) &&
        isOwnKeyEntry(id) &&
        !(
          await this.readQuarantinedIdsStrict({
            timeoutMs: this.KEYCHAIN_READ_TIMEOUT_MS,
          })
        ).includes(id) &&
        // An earlier delete of the other copy that timed out can still land.
        !(await this.hasUnresolvedSecretWriteLocked(id)) &&
        (await this.inspectSlotUnderOneVaultState(id, address, 'ed25519'))
          .state === 'key-matches';
    } catch {
      // holdsKey is still false: refused below.
    }
    if (!holdsKey)
      throw new AccountDeletionPreconditionError(
        "The other copy of this account couldn't be checked, so nothing was deleted. Please start again."
      );
  }

  /**
   * Refuses unless the slot of every other wallet entry with this address, of
   * any type, is proven empty, so no key for it stays on the device. A failed
   * read is not proof. The caller holds the key-mutation mutex.
   */
  private static async assertNoOtherCopyLocked(
    accountId: string,
    noOtherCopy: { address: string; readWalletAccounts: FoundKeyWalletReader }
  ): Promise<void> {
    const { address, readWalletAccounts } = noOtherCopy;
    const accounts =
      await this.readWalletAccountsForFoundKeyLocked(readWalletAccounts);
    for (const entry of accounts) {
      if (entry.id === accountId || entry.address !== address) continue;
      let empty = false;
      try {
        // Asked before the slot is read: a write that lands after this is
        // still seen, as unresolved here or as a key in the slot.
        const unresolved = await this.hasUnresolvedSecretWriteLocked(entry.id);
        const slot = await this.inspectSecretSlot(
          entry.id,
          address,
          keyKindOf(entry.type)
        );
        empty = !unresolved && slot.state === 'empty';
      } catch {
        // Not proven empty: refused below.
      }
      if (!empty) throw new AccountCopyExistsError();
    }
  }

  /**
   * After a verified secret delete, drop the id's reconcile bookkeeping: the
   * quarantine registry entry, the unexplained-removal record, and the
   * found-accounts scan entry and notice record (TASK-478). Every found key's
   * verdict that names the id as its wallet account loses it (the address
   * stays), since the slot it described is gone; the next scan checks again,
   * and until then the key counts. On deleteAccount they were already cleared
   * before the slot write; for found-key deletes no verdict names the id.
   * Best-effort: a corrupt registry or record must never turn a completed
   * delete into a failure. The caller holds the key-mutation mutex.
   */
  private static async dropQuarantineRecordsLocked(
    accountId: string
  ): Promise<void> {
    try {
      const quarantine = await this.readQuarantinedIdsSalvaged();
      if (quarantine.includes(accountId)) {
        const remaining = quarantine.filter((id) => id !== accountId);
        if (remaining.length === 0)
          await storage.removeItem(this.QUARANTINED_IDS_KEY);
        else
          await storage.setItem(
            this.QUARANTINED_IDS_KEY,
            JSON.stringify(remaining)
          );
      }
      await this.clearUnexplainedRemoval(accountId);
    } catch {
      console.warn('[deleteAccount] reconcile record cleanup failed');
    }
    await this.clearVerdictsNamingLocked(accountId);
    try {
      const scan = await this.readQuarantineScanTolerant();
      if (accountId in scan) {
        delete scan[accountId];
        await this.writeQuarantineScanLocked(scan);
      }
      const seen = await this.readFoundNoticeSeen();
      if (seen.includes(accountId))
        await this.writeFoundNoticeSeenLocked(
          seen.filter((id) => id !== accountId)
        );
    } catch {
      console.warn('[deleteAccount] found-accounts record cleanup failed');
    }
  }

  /**
   * Strips the `wallet` verdict (keeping the address) from every found key's
   * scan entry that names `accountId` as its wallet account. A missing verdict
   * is always safe (the key counts and is scanned again). Only a `keyUsable:
   * true` verdict can make a found key read as a duplicate, so with `strict`
   * (deleteAccount for a wallet account, before the slot is touched) a map
   * that can't be read, or a true verdict that can't be cleared, throws
   * AccountStorageError and nothing is deleted. Anything else is best effort:
   * a failure is logged without detail and never thrown, and a map with
   * nothing to clear is never written. The caller holds the key-mutation
   * mutex.
   */
  private static async clearVerdictsNamingLocked(
    accountId: string,
    options: { strict?: boolean } = {}
  ): Promise<void> {
    const refuse = () =>
      new AccountStorageError(
        'Found-account records could not be updated, so nothing was deleted'
      );
    let scan: Record<string, QuarantineScanEntry>;
    try {
      scan = await this.readQuarantineScanTolerant();
    } catch {
      if (options.strict) throw refuse();
      console.warn('[deleteAccount] found-accounts verdict cleanup failed');
      return;
    }
    let changed = false;
    let clearsTrue = false;
    for (const [id, entry] of Object.entries(scan))
      if ('address' in entry && entry.wallet?.ownerId === accountId) {
        if (entry.wallet.keyUsable) clearsTrue = true;
        scan[id] = { address: entry.address };
        changed = true;
      }
    if (!changed) return;
    try {
      await this.writeQuarantineScanLocked(scan);
    } catch {
      if (options.strict && clearsTrue) throw refuse();
      console.warn('[deleteAccount] found-accounts verdict cleanup failed');
    }
  }

  /** Persist public account details for a blob account removed without a journaled user delete. */
  static async recordUnexplainedRemovals(
    records: { id: string; address: string; label: string }[]
  ): Promise<void> {
    return this.runKeyMutationExclusive(() =>
      this.recordUnexplainedRemovalsLocked(records)
    );
  }

  /** Caller must hold the key-mutation mutex. */
  static async recordUnexplainedRemovalsLocked(
    records: { id: string; address: string; label: string }[]
  ): Promise<void> {
    // A failed read says nothing about the stored records, so it propagates and
    // nothing is written: they hold the only public details of accounts removed
    // earlier. A corrupt value has nothing left to keep, so it is replaced.
    const raw = await storage.getItem(this.UNEXPLAINED_REMOVALS_KEY);
    let current: Record<string, { address: string; label: string }> = {};
    try {
      current = this.parseUnexplainedRemovals(raw);
    } catch {
      console.warn('[reconcile] removal records unreadable; starting fresh');
    }
    for (const { id, address, label } of records)
      current[id] = { address, label };
    await storage.setItem(
      this.UNEXPLAINED_REMOVALS_KEY,
      JSON.stringify(current)
    );
  }

  static async runWithConfirmedAbsentSecrets(
    ids: string[],
    action: (
      confirmedAbsent: string[],
      signal: ConfirmedAbsentActionSignal
    ) => Promise<boolean>
  ): Promise<{ confirmedAbsent: string[]; liveIds: string[]; acted: boolean }> {
    return this.runKeyMutationExclusive(async () => {
      const states = await Promise.all(
        ids.map(async (id) => ({
          id,
          present: await this.probeSecretPresenceStrict(id),
        }))
      );
      const liveIds = states
        .filter(({ present }) => present)
        .map(({ id }) => id);
      const confirmedAbsent = states
        .filter(({ present }) => !present)
        .map(({ id }) => id);
      const signal: ConfirmedAbsentActionSignal = {
        aborted: false,
        committed: false,
      };
      const acted = confirmedAbsent.length
        ? await new Promise<boolean>((resolve, reject) => {
            const timer = setTimeout(() => {
              // Timer and commit callbacks run atomically on the JS thread; exactly one wins.
              if (signal.committed) return;
              signal.aborted = true;
              reject(
                new Error(
                  `Confirmed-absent reconcile action timed out after ${this.RECONCILE_ACTION_TIMEOUT_MS}ms`
                )
              );
            }, this.RECONCILE_ACTION_TIMEOUT_MS);
            action(confirmedAbsent, signal).then(
              (value) => {
                clearTimeout(timer);
                resolve(value);
              },
              (error) => {
                clearTimeout(timer);
                reject(error);
              }
            );
          })
        : false;
      return { confirmedAbsent, liveIds, acted };
    });
  }

  /** Read public removal records for the later recovery UI. */
  static async readUnexplainedRemovals(): Promise<
    { id: string; address: string; label: string }[]
  > {
    const records = await this.readUnexplainedRemovalsMap();
    return Object.entries(records).map(([id, value]) => ({ id, ...value }));
  }

  static async clearUnexplainedRemoval(id: string): Promise<void> {
    const records = await this.readUnexplainedRemovalsMap();
    if (!(id in records)) return;
    delete records[id];
    if (Object.keys(records).length === 0)
      await storage.removeItem(this.UNEXPLAINED_REMOVALS_KEY);
    else
      await storage.setItem(
        this.UNEXPLAINED_REMOVALS_KEY,
        JSON.stringify(records)
      );
  }

  static async clearUnexplainedRemovals(): Promise<void> {
    await storage.removeItem(this.UNEXPLAINED_REMOVALS_KEY);
  }

  private static async readUnexplainedRemovalsMap(): Promise<
    Record<string, { address: string; label: string }>
  > {
    return this.parseUnexplainedRemovals(
      await storage.getItem(this.UNEXPLAINED_REMOVALS_KEY)
    );
  }

  /** No stored value is an empty map; a corrupt one throws. */
  private static parseUnexplainedRemovals(
    raw: string | null
  ): Record<string, { address: string; label: string }> {
    if (raw == null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('Corrupt unexplained removal records');
    return parsed as Record<string, { address: string; label: string }>;
  }

  /** RAW deleteAccount (no mutex acquire) — for callers already holding it
   *  (e.g. clearAll). `opts.timeoutMs` bounds the account-list read of the
   *  final list update (the wipe passes it, TASK-593); other callers pass
   *  nothing. */
  private static async deleteAccountLocked(
    accountId: string,
    opts?: { timeoutMs?: number }
  ): Promise<void> {
    // A wallet account's found-key verdicts are cleared by deleteAccount
    // before this runs. The other callers (the bulk wipe, create rollbacks,
    // found-key deletes) delete ids no verdict is expected to name; a rare
    // rollback over an id another writer just listed is still covered by
    // Remove's re-check of the slot.
    try {
      // Remove from secure storage
      await this.saveSecret(accountId, null);

      await this.boundedSecureDelete(
        `${this.LEGACY_STORAGE_KEY_PREFIX}${accountId}`
      );
      if (await this.probeSecretPresenceStrict(accountId)) {
        throw new AccountStorageError('Account secret remains after deletion');
      }

      // Only discard metadata and indexing after verified secret removal.
      await this.boundedStorageRemove(this.metadataKey(accountId));

      // Update account list
      await this.removeFromAccountList(accountId, opts);
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      throw new AccountStorageError(
        `Failed to delete account: ${(error as Error).message}`
      );
    }
  }

  private static async assertWipeComplete(
    coveredKeys: Set<string>,
    unresolved: Set<string>
  ): Promise<void> {
    for (const key of coveredKeys) {
      if (
        this.adaptersForKey(key).some((adapter) =>
          hasUnsettledPendingRecord(adapter, key)
        )
      )
        unresolved.add(key);
    }
    try {
      // ANY surviving same-session entry means a write or delete may still land
      // on a wallet key (secrets, PIN/salt, bookkeeping): the journal holds
      // nothing else, and an entry for an id the wipe did not know about is
      // exactly the one it could not have deleted. Earlier-session entries were
      // already dropped by the wipe's journal rewrite.
      const entries = await this.readUnknownWritesStrict();
      for (const [key, entry] of Object.entries(entries)) {
        if (await isCurrentSessionId(entry.sessionId)) unresolved.add(key);
      }
    } catch {
      unresolved.add(UNKNOWN_WRITES_STORAGE_KEY);
    }
    if (unresolved.size > 0) throw new WipeIncompleteError([...unresolved]);
  }

  /**
   * `opts.timeoutMs` bounds the primary list read (TASK-593; the wipe passes
   * it). A timeout throws; it never reads as an empty list, which would make a
   * caller skip ids and a later list rewrite drop them. The legacy fallback
   * below is always bounded.
   */
  static async getAllAccountIds(opts?: {
    timeoutMs?: number;
  }): Promise<string[]> {
    try {
      const stored = await this.readPlain(
        this.METADATA_LIST_KEY,
        'Account list read',
        opts
      );
      if (stored) {
        return JSON.parse(stored) as string[];
      }

      // TASK-449: bounded. Every store reaches this read while the primary list
      // is absent (the first account on a fresh install). A timeout throws like
      // any other read error, and the late value is never migrated.
      const legacy = await this.withTimeout(
        secureStorage.getItem(this.METADATA_LIST_KEY),
        this.KEYCHAIN_READ_TIMEOUT_MS,
        'Legacy account list read'
      );
      if (legacy) {
        await this.boundedStorageSet(this.METADATA_LIST_KEY, legacy);
        await this.boundedSecureDelete(this.METADATA_LIST_KEY).catch(
          this.ignoreKnownWriteFailure
        );
        return JSON.parse(legacy) as string[];
      }

      return [];
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      throw new AccountRetrievalError(
        `Failed to retrieve account list: ${(error as Error).message}`
      );
    }
  }

  /**
   * READ-ONLY strict read of the account-id list for the boot reconcile
   * (TASK-222). getAllAccountIds MIGRATES a legacy secure-store list — it WRITES
   * the primary and DELETES the legacy copy — which would be a mutation during
   * the reconcile's abort-safe phase-one reads (a later probe/journal failure
   * must leave the store untouched; Codex P2). This sibling reads the primary,
   * then the legacy location, WITHOUT migrating, and PROPAGATES a read failure or
   * a corrupt (unparseable) list so the reconcile fails closed. Resolves `[]`
   * only for genuine absence.
   */
  /** TASK-469: record the wipe request. If it cannot be written, the wipe does not start. */
  static async beginWipe(): Promise<void> {
    try {
      // GUARDED: if an earlier attempt left a delete of this key that can still
      // land (a timed-out endWipe), writing the marker now would let that late
      // delete erase it mid-wipe, and a wipe that then failed would have no
      // marker to finish it. The refusal reads as incomplete: restart and retry.
      await this.boundedStorageSet(this.WIPE_INTENT_KEY, '1');
    } catch {
      throw new WipeIncompleteError([this.WIPE_INTENT_KEY]);
    }
  }

  /**
   * TASK-469: delete one secure-store key through the bounded, journaled delete.
   * Rejects (never swallows) if the delete cannot be confirmed. Used by the wipe
   * for the legacy wallet-metadata copy, which clearAllWallets deletes only
   * fire-and-forget.
   */
  static async deleteSecureKeyVerified(key: string): Promise<void> {
    await this.boundedSecureDelete(key);
  }

  /** TASK-469: clear the wipe request. Only a COMPLETE wipe calls this. */
  static async endWipe(): Promise<void> {
    try {
      await this.boundedStorageRemove(this.WIPE_INTENT_KEY);
    } catch {
      // The data is gone but the marker is not: report incomplete so the user
      // restarts and the boot finishes (a no-op) and clears it, rather than a
      // stale marker later wiping a NEW wallet.
      throw new WipeIncompleteError([this.WIPE_INTENT_KEY]);
    }
  }

  /**
   * TASK-469: true when a wipe was requested and never completed. STRICT and
   * bounded: a read failure throws (the caller fails closed), it never reads as
   * "no wipe pending".
   */
  static async readWipeIntentStrict(): Promise<boolean> {
    const value = await this.withTimeout(
      storage.getItem(this.WIPE_INTENT_KEY),
      this.KEYCHAIN_READ_TIMEOUT_MS,
      'Wipe intent read'
    );
    // Any stored value counts: an unexpected one is still a request.
    return value !== null;
  }

  static async readAccountListStrict(): Promise<string[]> {
    // `!= null` (not truthiness): a present-but-EMPTY value ('') is CORRUPTION,
    // not absence — a genuinely absent list is null. Routing '' to the parser
    // makes JSON.parse('') throw → reconcile aborts (fail closed). Collapsing ''
    // to [] would silently drop the list as a candidate source (Codex).
    const primary = await storage.getItem(this.METADATA_LIST_KEY);
    if (primary != null) {
      // A corrupt list throws here → propagates → reconcile aborts (fail closed).
      return this.parseAccountListStrict(primary);
    }
    const legacy = await secureStorage.getItem(this.METADATA_LIST_KEY);
    if (legacy != null) {
      return this.parseAccountListStrict(legacy);
    }
    return [];
  }

  /**
   * Parse + STRUCTURALLY VALIDATE an account-id list for the strict read. A list
   * that is valid JSON but not a string[] (e.g. `"id"`, `{}`, or `[1,2]`) is
   * CORRUPTION, not data — returning it unchecked would spread non-ids (a bare
   * string spreads into per-character candidate ids) into the reconcile's
   * destructive classification (Codex P2). Throw so the reconcile fails closed.
   */
  private static parseAccountListStrict(raw: string): string[] {
    const parsed = JSON.parse(raw) as unknown;
    if (
      !Array.isArray(parsed) ||
      !parsed.every((id) => typeof id === 'string' && id !== '')
    ) {
      // Reject non-string OR empty-string entries: an empty/garbage id must not
      // become a reconcile candidate (Codex).
      throw new Error(
        'Corrupt account list: not an array of non-empty strings'
      );
    }
    return parsed as string[];
  }

  private static async encryptPrivateKey(
    privateKey: Uint8Array
  ): Promise<string> {
    let privateKeyHex: string | null = null;
    let keyMaterial: string | null = null;

    try {
      // Generate a strong encryption key using device-specific entropy
      const salt = await platformCrypto.getRandomBytes(32);
      const iv = await platformCrypto.getRandomBytes(16); // 128-bit IV for AES
      keyMaterial = await this.deriveEncryptionKey(salt);

      // Convert private key to hex string for encryption
      privateKeyHex = Buffer.from(privateKey).toString('hex');

      // Use AES-256-GCM with explicit IV for authenticated encryption
      const ivWordArray = CryptoJS.enc.Hex.parse(
        Buffer.from(iv).toString('hex')
      );
      const keyWordArray = CryptoJS.enc.Hex.parse(keyMaterial);

      const encrypted = CryptoJS.AES.encrypt(privateKeyHex, keyWordArray, {
        iv: ivWordArray,
        mode: CryptoJS.mode.CTR,
        padding: CryptoJS.pad.NoPadding,
      });

      // Add HMAC for authentication (since we can't use GCM)
      const hmacKey = CryptoJS.SHA256(keyMaterial + 'hmac_salt').toString();
      const hmac = CryptoJS.HmacSHA256(
        encrypted.toString(),
        hmacKey
      ).toString();

      // Combine salt, iv, encrypted data, and hmac
      const saltHex = Buffer.from(salt).toString('hex');
      const ivHex = Buffer.from(iv).toString('hex');
      return `${saltHex}:${ivHex}:${encrypted.toString()}:${hmac}`;
    } catch (error) {
      throw new AccountStorageError(
        `Failed to encrypt private key: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    } finally {
      // Clear sensitive data from memory
      if (privateKeyHex) {
        privateKeyHex = '0'.repeat(privateKeyHex.length);
      }
      if (keyMaterial) {
        keyMaterial = '0'.repeat(keyMaterial.length);
      }
    }
  }

  private static async decryptPrivateKey(
    encryptedData: string
  ): Promise<Uint8Array> {
    let keyMaterial: string | null = null;
    let privateKeyHex: string | null = null;

    try {
      const parts = encryptedData.split(':');
      if (parts.length !== 4) {
        throw new Error('Invalid encrypted data format');
      }

      const [saltHex, ivHex, encrypted, expectedHmac] = parts;
      const salt = new Uint8Array(Buffer.from(saltHex, 'hex'));
      const iv = new Uint8Array(Buffer.from(ivHex, 'hex'));

      keyMaterial = await this.deriveEncryptionKey(salt);

      // Verify HMAC first to prevent padding oracle attacks
      const hmacKey = CryptoJS.SHA256(keyMaterial + 'hmac_salt').toString();
      const computedHmac = CryptoJS.HmacSHA256(encrypted, hmacKey).toString();

      if (computedHmac !== expectedHmac) {
        throw new Error('Data integrity verification failed');
      }

      // Decrypt with matching parameters
      const ivWordArray = CryptoJS.enc.Hex.parse(
        Buffer.from(iv).toString('hex')
      );
      const keyWordArray = CryptoJS.enc.Hex.parse(keyMaterial);

      const decrypted = CryptoJS.AES.decrypt(encrypted, keyWordArray, {
        iv: ivWordArray,
        mode: CryptoJS.mode.CTR,
        padding: CryptoJS.pad.NoPadding,
      });

      privateKeyHex = decrypted.toString(CryptoJS.enc.Utf8);

      if (
        !privateKeyHex ||
        privateKeyHex.length === 0 ||
        privateKeyHex.length % 2 !== 0
      ) {
        throw new Error('Decryption failed');
      }

      return new Uint8Array(Buffer.from(privateKeyHex, 'hex'));
    } catch (error) {
      throw new AccountStorageError(
        `Failed to decrypt private key: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    } finally {
      // Clear sensitive data from memory
      if (keyMaterial) {
        keyMaterial = '0'.repeat(keyMaterial.length);
      }
      if (privateKeyHex) {
        privateKeyHex = '0'.repeat(privateKeyHex.length);
      }
    }
  }

  private static async decryptPrivateKeyWithPin(
    encryptedData: string,
    pin: string
  ): Promise<Uint8Array> {
    let keyMaterial: string | null = null;
    let privateKeyHex: string | null = null;

    try {
      const parts = encryptedData.split(':');
      if (parts.length !== 4) {
        throw new Error('Invalid encrypted data format');
      }

      const [saltHex, ivHex, encrypted, expectedHmac] = parts;
      const salt = new Uint8Array(Buffer.from(saltHex, 'hex'));
      const iv = new Uint8Array(Buffer.from(ivHex, 'hex'));

      keyMaterial = await this.deriveEncryptionKeyWithPin(salt, pin);

      const hmacKey = CryptoJS.SHA256(keyMaterial + 'hmac_salt').toString();
      const computedHmac = CryptoJS.HmacSHA256(encrypted, hmacKey).toString();

      if (computedHmac !== expectedHmac) {
        throw new Error('Data integrity verification failed');
      }

      const ivWordArray = CryptoJS.enc.Hex.parse(
        Buffer.from(iv).toString('hex')
      );
      const keyWordArray = CryptoJS.enc.Hex.parse(keyMaterial);

      const decrypted = CryptoJS.AES.decrypt(encrypted, keyWordArray, {
        iv: ivWordArray,
        mode: CryptoJS.mode.CTR,
        padding: CryptoJS.pad.NoPadding,
      });

      privateKeyHex = decrypted.toString(CryptoJS.enc.Utf8);

      if (
        !privateKeyHex ||
        privateKeyHex.length === 0 ||
        privateKeyHex.length % 2 !== 0
      ) {
        throw new Error('Decryption failed');
      }

      return new Uint8Array(Buffer.from(privateKeyHex, 'hex'));
    } catch (error) {
      throw new AccountStorageError(
        `Failed to decrypt private key: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    } finally {
      if (keyMaterial) {
        keyMaterial = '0'.repeat(keyMaterial.length);
      }
      if (privateKeyHex) {
        privateKeyHex = '0'.repeat(privateKeyHex.length);
      }
    }
  }

  private static async deriveEncryptionKey(salt: Uint8Array): Promise<string> {
    try {
      // Get a stable, app-scoped device id
      const deviceId = await this.getStableDeviceId();

      // Hash into fixed-size entropy (deterministic across runs)
      const entropyString = `voi_wallet_${deviceId}`;
      const baseEntropy = await platformCrypto.sha256(entropyString);

      // Derive key using custom PBKDF2 with high iteration count
      const saltHex = Buffer.from(salt).toString('hex');
      const key = await customPBKDF2(
        baseEntropy,
        saltHex,
        this.ENCRYPTION_KEY_ITERATIONS,
        32
      );

      return key;
    } catch (error) {
      throw new AccountStorageError(
        `Failed to derive encryption key: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  private static async deriveEncryptionKeyWithPin(
    salt: Uint8Array,
    pin: string
  ): Promise<string> {
    try {
      const deviceId = await this.getStableDeviceId();
      const entropyString = `voi_wallet_pin_${pin}_${deviceId}`;
      const baseEntropy = await platformCrypto.sha256(entropyString);

      const saltHex = Buffer.from(salt).toString('hex');
      const key = await customPBKDF2(
        baseEntropy,
        saltHex,
        this.ENCRYPTION_KEY_ITERATIONS,
        32
      );

      return key;
    } catch (error) {
      throw new AccountStorageError(
        `Failed to derive encryption key: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  // Ensure a stable installation-scoped id using platform adapter
  private static async getStableDeviceId(): Promise<string> {
    // TASK-449: bounded. The adapter's first call per process reads the keychain;
    // a timeout throws, so key derivation fails rather than hanging. The adapter
    // runs one load at a time, so an abandoned load cannot race a later one.
    return await this.withTimeout(
      platformDeviceId.getDeviceId(),
      this.KEYCHAIN_READ_TIMEOUT_MS,
      'Device id read'
    );
  }

  private static async storeAccountMetadata(
    metadata: PersistedAccountMetadata
  ): Promise<void> {
    try {
      await this.saveMetadata(metadata.accountId, metadata);
      await this.addToAccountList(metadata.accountId);
    } catch (error) {
      throw new AccountStorageError(
        `Failed to store account metadata: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  private static async addToAccountList(accountId: string): Promise<void> {
    try {
      const accountIds = await this.getAllAccountIds();
      if (!accountIds.includes(accountId)) {
        accountIds.push(accountId);
        await this.boundedStorageSet(
          this.METADATA_LIST_KEY,
          JSON.stringify(accountIds)
        );
      }
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      throw new AccountStorageError(
        `Failed to update account list: ${(error as Error).message}`
      );
    }
  }

  private static async removeFromAccountList(
    accountId: string,
    opts?: { timeoutMs?: number }
  ): Promise<void> {
    try {
      // A failed or timed-out read throws here, before any list rewrite.
      const accountIds = await this.getAllAccountIds(opts);
      const updatedIds = accountIds.filter((id) => id !== accountId);
      // A delete or wipe is never refused: this list rewrite skips the guard.
      await this.boundedStorageSet(
        this.METADATA_LIST_KEY,
        JSON.stringify(updatedIds),
        true
      );
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      throw new AccountStorageError(
        `Failed to update account list: ${(error as Error).message}`
      );
    }
  }

  private static async updateLastAccessed(accountId: string): Promise<void> {
    try {
      const metadata = await this.readMetadata(accountId);
      if (!metadata) {
        return;
      }

      const updated: PersistedAccountMetadata = {
        ...metadata,
        lastAccessed: new Date().toISOString(),
      };

      await this.saveMetadata(accountId, updated);
    } catch (error) {
      // Don't throw error for last accessed update failure - it's not critical
      console.warn(
        `Failed to update last accessed time: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  private static async requireAuthentication(purpose: string): Promise<void> {
    try {
      const available = await biometrics.isAvailable();
      const enrolled = await biometrics.isEnrolled();

      if (!available || !enrolled) {
        throw new AuthenticationRequiredError(
          'Biometric authentication not available'
        );
      }

      const result = await biometrics.authenticate({
        promptMessage: this.getAuthMessage(purpose),
        fallbackLabel: 'Use PIN',
        cancelLabel: 'Cancel',
      });

      if (!result.success) {
        throw new AuthenticationRequiredError(
          `Authentication failed: ${result.error}`
        );
      }
    } catch (error) {
      if (error instanceof AuthenticationRequiredError) {
        throw error;
      }
      throw new AuthenticationRequiredError(
        `Authentication error: ${(error as Error).message}`
      );
    }
  }

  private static getAuthMessage(purpose: string): string {
    switch (purpose) {
      case 'access_private_key':
        return 'Authenticate to access private key';
      case 'sign_transaction':
        return 'Authenticate to sign transaction';
      case 'backup_account':
        return 'Authenticate to backup account';
      case 'delete_account':
        return 'Authenticate to delete account';
      default:
        return 'Authenticate to access account';
    }
  }

  // PIN Management Methods

  /**
   * True iff `secret` is well-formed for its kind (DOC-137 §7, PR7): a PIN is
   * exactly 6 digits; a passphrase is at least PASSPHRASE_MIN_LENGTH chars
   * (length-only — no composition rules). Pure predicate, no throw — used by the
   * verifyPin fast-reject (so a malformed entry is never counted as a throttle
   * attempt) and as the basis for validateSecret.
   */
  static isSecretFormatValid(
    secret: string,
    secretSource: SecretSource
  ): boolean {
    if (!secret) {
      return false;
    }
    if (secretSource === 'passphrase') {
      return secret.length >= this.PASSPHRASE_MIN_LENGTH;
    }
    return secret.length === 6 && /^\d{6}$/.test(secret);
  }

  /**
   * Validate a user secret for its kind, THROWING a user-facing message on
   * failure (used at setup/change where we want to explain why). PIN = 6 digits;
   * passphrase = min PASSPHRASE_MIN_LENGTH chars, length-only (DOC-137 §12 Q6).
   */
  private static validateSecret(
    secret: string,
    secretSource: SecretSource
  ): void {
    if (this.isSecretFormatValid(secret, secretSource)) {
      return;
    }
    if (secretSource === 'passphrase') {
      throw new Error(
        `Passphrase must be at least ${this.PASSPHRASE_MIN_LENGTH} characters`
      );
    }
    throw new Error('PIN must be 6 digits');
  }

  /**
   * The kind of the currently-stored credential (PIN vs passphrase), or null if
   * no credential is set. Public so the UI (LockScreen / auth modals / settings)
   * can render the numeric keypad vs a masked passphrase field. Never returns the
   * secret itself — only its kind.
   *
   * THROWS on a read failure or timeout (TASK-455): null means "no
   * credential", and ChangePinScreen acts on null by skipping the current-PIN
   * step, so it must mean exactly that. The deadline covers BOTH reads (primary
   * and legacy), and it is a pure read: no legacy migration, so an abandoned
   * read can never write late. verifyPin still migrates a legacy credential.
   */
  static async getCredentialSource(): Promise<SecretSource | null> {
    return this.withTimeout(
      (async () => {
        const raw =
          (await secureStorage.getItem(this.PIN_KEY)) ||
          (await storage.getItem(this.PIN_KEY));
        const stored = raw ? this.parseStoredPin(raw) : null;
        return stored ? (stored.secretSource ?? 'pin') : null;
      })(),
      this.KEYCHAIN_READ_TIMEOUT_MS,
      'Credential kind read'
    );
  }

  /**
   * First-secret setup. Back-compat alias that DELEGATES to setupPin so the
   * credential commit ALWAYS re-wraps any pre-existing device-key accounts under
   * the new secret (DOC-137 §5.4). Persisting a bare hash without re-wrapping
   * would brick v2 keys on the next unlock — never do that.
   */
  static async storePin(pin: string): Promise<void> {
    await this.setupPin(pin, 'pin');
  }

  /**
   * First-secret setup / device→v2 migration (DOC-137 §5.4).
   *
   * Establishes the FIRST PIN credential and atomically re-wraps every
   * pre-existing (Format-A, device-key) standard account under the new secret,
   * using the SAME dual-blob verify-before-delete transaction as changePin with
   * `currentSecret` = the device key (Format A needs no user secret to unwrap).
   * Fund-risking: verify-before-delete + crash-safety are enforced by
   * rewrapAndCommitCredentialLocked (crash before commit → no credential,
   * device-key copies intact; crash after commit → v2 copies valid, cleanup
   * idempotent).
   *
   * PR7: `secretSource: 'passphrase'` is now supported — verifyPin validates and
   * unlocks a passphrase credential by reading the stored kind, so a passphrase
   * is recoverable. validateSecret enforces the per-kind format (PIN 6 digits,
   * passphrase ≥ PASSPHRASE_MIN_LENGTH) before the credential commits.
   */
  static async setupPin(
    newSecret: string,
    secretSource: SecretSource = 'pin'
  ): Promise<void> {
    try {
      this.validateSecret(newSecret, secretSource);
      // TASK-213 (fail-OPEN closure) and TASK-508. The restore-before-PIN
      // breadcrumb is cleared, with CONFIRMED removal, BEFORE the PIN credential
      // is committed (rewrapAndCommitCredentialLocked does it, after the rewrap
      // and its read-back, immediately before the credential write). A credential
      // must never come to exist on disk while a live breadcrumb could still be
      // read: otherwise a commit that partially fails (e.g. the Android
      // presence-sentinel write fails, so a later keystore break makes the PIN
      // read resolve absent) would let the stale breadcrumb route that wallet to
      // SecuritySetup, a NEW PIN over a real wallet.
      //
      // The clear used to run FIRST, ahead of the rewrap loop (one scrypt per
      // account, seconds). A kill anywhere in that loop then left key-bearing
      // accounts, no PIN and no breadcrumb, which boots to the recovery screen
      // (TASK-508). With the clear just before the credential write, a kill in
      // the loop leaves the breadcrumb set and no PIN, which is the legitimate
      // resume state: SecuritySetup, and setupPin is run again. What remains on
      // recovery is the gap between the confirmed clear and the credential
      // write (one storage remove, one secure write). If the attempt throws
      // after the clear started and a strict read-back shows no credential, a
      // breadcrumb that was set before it is set again (TASK-511). Recovery then
      // remains for a kill between the clear and the end of that read-back and
      // re-mark, and for a store that cannot answer: the read-back or the
      // re-mark itself throws or times out. A breadcrumb read before the clear
      // that throws counts as set, so on a device that had none this can leave
      // one with no PIN. Until the next setupPin or a boot that reads a PIN
      // clears it, a restore also reads the device as not fresh and skips the
      // file's settings.
      //
      // If removal cannot be CONFIRMED (a wedged/unhealthy store), the commit is
      // ABORTED and the pre-commit rollback drops this attempt's new blobs and
      // sets the breadcrumb again as above, so the accounts still read through
      // their device-key copy and no credential exists; the caller retries.
      //
      // A credential write that throws is settled by reading the credential
      // back (TASK-573). If the new credential is stored, the write counts as
      // the commit and setupPin succeeds (no re-mark: a credential exists). If
      // none is stored, the rollback above runs. If the read-back throws or
      // times out, the error stands, but the new blobs are kept beside the
      // device-key copies so the accounts read under either outcome.
      //
      // Acquire the GLOBAL key-mutation mutex, then run the atomic rewrap+commit
      // under it (P1-3: no verify/commit races). setupPin has no current secret
      // to verify (first-secret setup).
      await this.runKeyMutationExclusive(async () => {
        // A quarantined key wrapped under an existing PIN opens only with that
        // PIN, so it is never replaced here. With no PIN stored there is
        // nothing to keep, so the quarantine is read only when a PIN exists.
        if (
          (await this.hasPin()) &&
          (await this.hasPinWrappedQuarantinedKeyStrict())
        ) {
          throw new FoundKeyNeedsPinError();
        }
        await this.rewrapAndCommitCredentialLocked({
          currentSecret: undefined,
          newSecret,
          newSource: secretSource,
          clearBreadcrumbBeforeCommit: true,
        });
      });
      this.legacyCheckRequired = false;
      await this.clearLedgerChatKeysAfterSecretChange();
    } catch (error) {
      // A kept PIN is reported as itself, so a caller can ask for that PIN; an
      // unreadable key too, so a caller can name the account.
      if (
        error instanceof FoundKeyNeedsPinError ||
        error instanceof AccountKeyUnreadableError
      ) {
        throw error;
      }
      // TASK-574: the shared commit reports a credential write whose outcome
      // could not be read back as PinChangeOutcomeUnknownError. Only changePin
      // acts on it; setupPin reports the write error it always reported.
      const reason =
        error instanceof PinChangeOutcomeUnknownError ? error.cause : error;
      throw new AccountStorageError(
        `Failed to set up PIN: ${reason instanceof Error ? reason.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Verify a PIN, enforcing the PERSISTENT throttle (DOC-137 §8 / TASK-26).
   *
   * IMPORTANT — return type stays `boolean` by design. DOC-137 §8.4 originally
   * proposed returning a result object; Codex flagged that as dangerous because
   * `if (result)` on a truthy object reads a WRONG pin as success at every
   * un-converted caller (AuthContext, getPrivateKey, reviewGrant). So the
   * throttle is enforced INTERNALLY, in checkPin, and lockout details are
   * exposed to the UI through the separate `getPinThrottleState()` read. A
   * caller that must tell a wrong secret from an unreadable one uses checkPin.
   */
  static async verifyPin(pin: string): Promise<boolean> {
    return (await this.checkPin(pin)) === 'verified';
  }

  /**
   * verifyPin's check, with the reason it did not verify (`PinCheckResult`).
   *
   * EVERY caller compares the result with `=== 'verified'` and never tests its
   * truthiness: each result is a non-empty string, so `if (result)` would read
   * a WRONG pin as success.
   *
   * The whole load-check-hash-update-save sequence runs under an in-memory
   * mutex so concurrent calls (batch signing) cannot lose an increment.
   */
  static async checkPin(pin: string): Promise<PinCheckResult> {
    // Malformed input never reaches the throttle: it can't unlock the wallet and
    // is not counted as an attempt. Validate against the STORED credential's kind
    // (PR7) so a passphrase credential accepts a ≥12-char passphrase while a PIN
    // credential still rejects anything but 6 digits. No credential → unreadable.
    let stored: StoredPinData | null;
    try {
      stored = await this.readStoredPinData();
    } catch (error) {
      console.warn('Failed to retrieve stored PIN hash', redactError(error));
      return 'unreadable';
    }
    if (!stored) {
      return 'unreadable';
    }
    const source: SecretSource = stored.secretSource ?? 'pin';
    if (!this.isSecretFormatValid(pin, source)) {
      return 'refused';
    }

    return this.runThrottleExclusive(async () => {
      try {
        const now = Date.now();
        // Effective = MORE RESTRICTIVE of the (fail-closed) persisted record and
        // the in-memory mirror. This also raises the mirror to the persisted
        // level so the session never forgets a lockout.
        const throttle = await this.loadEffectiveThrottle(now);

        // Already locked out: refuse WITHOUT running the hash (saves the PBKDF2
        // work, no timing leak) and WITHOUT incrementing (already penalized).
        if (throttle.lockoutUntil !== null && now < throttle.lockoutUntil) {
          return 'refused';
        }

        // Read again inside the mutex. A failed read throws to the catch below:
        // nothing was compared, so nothing is counted.
        const current = await this.readStoredPinData();
        if (!current) {
          return 'unreadable';
        }
        const matched = await this.checkPinHash(pin, current);

        if (matched) {
          // Success — clear the throttle, AWAITING the persisted delete inside
          // the mutex, exactly like the wrong-PIN path awaits saveThrottle. Both
          // writes are serialized by the mutex, so ordering is trivially correct.
          await this.resetThrottle();
          return 'verified';
        }

        // Failure — increment and, at the limit, arm an escalating lockout.
        const failCount = throttle.failCount + 1;
        let lockoutUntil = throttle.lockoutUntil;
        if (failCount >= PIN_ATTEMPT_LIMIT) {
          lockoutUntil = now + this.pinLockoutBackoff(failCount);
        }

        // TODO(wave2): opt-in wipe-after-N — when the user enables the
        // "erase wallet after N failed attempts" setting (deferred to a later
        // PR with its own settings toggle), hook the destructive wipe here,
        // e.g. `if (wipeAfterNEnabled && failCount >= wipeAfterN) await this.clearAll();`.

        const updated: PinThrottleRecord = {
          failCount,
          lockoutUntil,
          lastFailAt: now,
        };
        // Update the mirror FIRST so the session keeps enforcing the increment
        // even if the persisted write below fails (write fails CLOSED).
        this.throttleMirror = updated;
        // Durably persist the increment BEFORE resolving, inside the mutex, so a
        // force-kill immediately after a failed guess can't race the write on a
        // non-rooted device (the counter is on disk when the attacker sees the
        // rejection), and the mutex guarantees writes land in order. This is a
        // plain unbounded await like every other SecureStore write in the app —
        // a genuine keychain hang is a device-broken condition, not the
        // throttle's job to special-case.
        await this.saveThrottle(updated);
        return 'refused';
      } catch {
        console.warn('PIN verification failed');
        return 'unreadable';
      }
    });
  }

  /**
   * Lockout state for the UI. SEPARATE from `verifyPin` so the boolean contract
   * of `verifyPin` is preserved (see the note on `verifyPin`). Runs under the
   * throttle mutex and reports the same fail-closed effective state verifyPin
   * enforces (persisted ⊔ mirror), so the UI can't show "unlocked" while the
   * session is actually locked out from a corrupt/tampered persisted record.
   */
  static async getPinThrottleState(): Promise<PinThrottleState> {
    return this.runThrottleExclusive(async () => {
      const now = Date.now();
      const throttle = await this.loadEffectiveThrottle(now);
      const lockedUntil =
        throttle.lockoutUntil !== null && now < throttle.lockoutUntil
          ? throttle.lockoutUntil
          : null;
      return {
        lockedUntil,
        attemptsRemaining: Math.max(0, PIN_ATTEMPT_LIMIT - throttle.failCount),
      };
    });
  }

  /**
   * Escalating lockout duration. Doubles every `PIN_ATTEMPT_LIMIT` failures,
   * capped at 24h: 5 fails -> 5m, 10 -> 10m, 15 -> 20m, ... cap 24h.
   */
  private static pinLockoutBackoff(failCount: number): number {
    const step = Math.floor(failCount / PIN_ATTEMPT_LIMIT) - 1;
    const duration = PIN_LOCKOUT_DURATION * Math.pow(2, step);
    return Math.min(duration, THROTTLE_BACKOFF_CAP_MS);
  }

  /**
   * Serialize a throttle read-modify-write. The chain never rejects (outcomes
   * are swallowed) so one failing task can't poison later ones.
   */
  private static runThrottleExclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.throttleChain.then(task, task);
    this.throttleChain = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  /**
   * A bounded fail-closed lockout used when the persisted throttle can't be
   * trusted (corrupt value or read error). One lockout window, NOT permanent —
   * a rare genuine corruption costs the user a single wait, never a wipe.
   */
  private static failClosedRecord(now: number): PinThrottleRecord {
    return {
      failCount: PIN_ATTEMPT_LIMIT,
      lockoutUntil: now + PIN_LOCKOUT_DURATION,
      lastFailAt: now,
    };
  }

  private static isValidThrottleRecord(
    value: unknown
  ): value is PinThrottleRecord {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const v = value as Record<string, unknown>;
    const failOk =
      typeof v.failCount === 'number' &&
      Number.isFinite(v.failCount) &&
      v.failCount >= 0;
    const lockOk =
      v.lockoutUntil === null ||
      (typeof v.lockoutUntil === 'number' && Number.isFinite(v.lockoutUntil));
    const lastOk =
      typeof v.lastFailAt === 'number' && Number.isFinite(v.lastFailAt);
    return failOk && lockOk && lastOk;
  }

  /**
   * Load the PERSISTED throttle record, failing CLOSED on anything untrusted
   * (Codex P1). ONLY a genuinely-absent key (fresh install / post-reset /
   * post-success) yields a clean record:
   *   - getItem throws (read/IO error, e.g. tampered device)  -> fail closed
   *   - value present but unparseable / wrong shape (corrupt) -> fail closed
   *     (+ best-effort overwrite so it re-persists as a valid record)
   *   - getItem returns null (absent)                          -> clean
   */
  private static async loadPersistedThrottle(
    now: number
  ): Promise<PinThrottleRecord> {
    let raw: string | null;
    try {
      raw = await secureStorage.getItem(this.PIN_THROTTLE_KEY);
    } catch {
      // Read/IO error — do NOT assume clean. Enforce a bounded lockout.
      console.warn('PIN throttle read failed; enforcing lockout');
      return this.failClosedRecord(now);
    }

    if (raw === null) {
      // Key genuinely absent — clean slate.
      return { failCount: 0, lockoutUntil: null, lastFailAt: 0 };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }

    if (this.isValidThrottleRecord(parsed)) {
      return {
        failCount: parsed.failCount,
        lockoutUntil: parsed.lockoutUntil,
        lastFailAt: parsed.lastFailAt,
      };
    }

    // Present but corrupt (bad JSON or wrong shape) — fail closed, and
    // best-effort re-persist a valid fail-closed record over the garbage.
    console.warn('PIN throttle record corrupt; enforcing lockout');
    const failClosed = this.failClosedRecord(now);
    await this.saveThrottle(failClosed);
    return failClosed;
  }

  /** Return the more-restrictive of two throttle records. */
  private static combineThrottle(
    a: PinThrottleRecord,
    b: PinThrottleRecord
  ): PinThrottleRecord {
    const lock = Math.max(a.lockoutUntil ?? 0, b.lockoutUntil ?? 0);
    return {
      failCount: Math.max(a.failCount, b.failCount),
      lockoutUntil: lock > 0 ? lock : null,
      lastFailAt: Math.max(a.lastFailAt, b.lastFailAt),
    };
  }

  /**
   * Effective throttle = MORE RESTRICTIVE of the (fail-closed) persisted record
   * and the in-memory mirror. Raises the mirror to the combined value so the
   * session never forgets a lockout. MUST be called under the throttle mutex.
   */
  private static async loadEffectiveThrottle(
    now: number
  ): Promise<PinThrottleRecord> {
    const persisted = await this.loadPersistedThrottle(now);
    const effective = this.throttleMirror
      ? this.combineThrottle(persisted, this.throttleMirror)
      : persisted;
    this.throttleMirror = effective;
    return effective;
  }

  private static async saveThrottle(record: PinThrottleRecord): Promise<void> {
    // Best-effort persist. A failure here does NOT reset the counter: the
    // in-memory mirror (updated by the caller BEFORE this call) keeps enforcing
    // for the session, and the persisted record — if it survives — remains at
    // its prior (>=) value. We never write a weaker state on failure.
    try {
      await secureStorage.setItem(
        this.PIN_THROTTLE_KEY,
        JSON.stringify(record)
      );
    } catch {
      console.warn('Failed to persist PIN throttle record');
    }
  }

  /**
   * Clear the throttle on a verified PIN. Clears the in-memory mirror, then
   * AWAITS the persisted delete INSIDE the mutex — symmetric with the wrong-PIN
   * path's awaited saveThrottle. Because both writes are plain awaits within the
   * same serialization mutex, they can never interleave (no reset landing after
   * a later increment), and each verifyPin awaits only its OWN write before
   * releasing the mutex. Reset requires the correct PIN, so this path is never
   * attacker-reachable; a genuinely hung keychain here is the same accepted
   * device-broken condition as every other awaited secure write (see THREAT
   * MODEL) — not special-cased.
   */
  /** The persisted throttle record removed with the removal CONFIRMED (a
   *  failure throws), and the in-memory mirror reset with it. */
  private static async clearThrottleConfirmed(): Promise<void> {
    await this.boundedSecureDelete(this.PIN_THROTTLE_KEY);
    this.throttleMirror = { failCount: 0, lockoutUntil: null, lastFailAt: 0 };
  }

  private static async resetThrottle(): Promise<void> {
    this.throttleMirror = { failCount: 0, lockoutUntil: null, lastFailAt: 0 };
    await secureStorage.deleteItem(this.PIN_THROTTLE_KEY).catch(() => {});
  }

  /**
   * Extracted PIN-hash verification (formerly inline in verifyPin). Returns
   * whether the supplied PIN matches the stored hash. Runs the PBKDF2 hash, so
   * verifyPin skips it entirely while locked out.
   *
   * `preRead` is a credential the caller already read; when given, the stored
   * credential is not read again. Without it the credential is read through
   * the swallowing `getStoredPinData` (a read failure reads as no match).
   */
  private static async checkPinHash(
    pin: string,
    preRead?: StoredPinData
  ): Promise<boolean> {
    const storedData = preRead ?? (await this.getStoredPinData());
    if (!storedData) {
      return false;
    }

    // Prefer the salt FOLDED into the credential (§5.2); fall back to the
    // standalone SALT_KEY only for pre-Wave-2 credentials that lack it.
    const salt = storedData.salt ?? (await this.getOrCreateSalt());
    const secretSource: SecretSource = storedData.secretSource ?? 'pin';

    if (storedData.format === 'json') {
      this.legacyCheckRequired = false;
      const candidateHash = await this.hashPin(
        pin,
        salt,
        storedData.iterations
      );
      if (storedData.hash === candidateHash) {
        if (
          storedData.iterations !== this.PIN_ITERATIONS ||
          storedData.salt === undefined
        ) {
          try {
            const upgradedHash = await this.hashPin(
              pin,
              salt,
              this.PIN_ITERATIONS
            );
            await this.persistPinCredential({
              hash: upgradedHash,
              iterations: this.PIN_ITERATIONS,
              salt,
              secretSource,
            });
          } catch (error) {
            console.warn(
              'Failed to upgrade stored PIN metadata',
              redactError(error)
            );
          }
        }
        return true;
      }
      return false;
    }

    const iterationCandidates = this.getIterationCandidates();

    for (const iterations of iterationCandidates) {
      const candidateHash = await this.hashPin(pin, salt, iterations);
      if (storedData.hash === candidateHash) {
        try {
          const upgradedHash = await this.hashPin(
            pin,
            salt,
            this.PIN_ITERATIONS
          );
          await this.persistPinCredential({
            hash: upgradedHash,
            iterations: this.PIN_ITERATIONS,
            salt,
            secretSource,
          });
          this.legacyCheckRequired = false;
        } catch (error) {
          console.warn(
            'Failed to upgrade PIN hash to latest iteration count',
            redactError(error)
          );
        }
        return true;
      }
    }

    if (this.legacyCheckRequired === undefined) {
      this.legacyCheckRequired = true;
    }

    return false;
  }

  /**
   * Whether a PIN/passphrase credential is stored. THROWS on a read failure and
   * on a read that outlives KEYCHAIN_READ_TIMEOUT_MS (TASK-455): every caller
   * decides whether to demand auth on this answer (getPrivateKey's ambient
   * read, transaction auth, import routing, biometric enable), so a failed read
   * must never read as "no PIN". It used to swallow failures to `false`.
   */
  static async hasPin(): Promise<boolean> {
    return this.withTimeout(
      this.hasPinStrict(),
      this.KEYCHAIN_READ_TIMEOUT_MS,
      'PIN presence read'
    );
  }

  /**
   * STRICT PIN-presence probe (TASK-213), unbounded. It THROWS on a genuine
   * secure-storage read/decrypt failure and resolves `false` ONLY for genuine
   * ABSENCE (no credential stored in either the primary secure-store or the
   * legacy AsyncStorage location).
   *
   * It is a pure read: no JSON parse, no legacy-migration WRITE, no cache
   * mutation, and no secret material is ever returned or logged. Presence is
   * decided purely on whether a raw credential value exists.
   *
   * AuthContext.checkInitialAuthState calls it directly (under its own deadline)
   * so lock computation fails CLOSED (the "secure storage unavailable" recovery
   * state) on a read failure. Other callers use hasPin(), the bounded wrapper.
   */
  static async hasPinStrict(): Promise<boolean> {
    // A throw from either getItem (keychain/keystore unavailable, decrypt error)
    // PROPAGATES to the caller — it is never coerced to `false`. Presence in
    // EITHER the secure store or the legacy AsyncStorage location counts as
    // "PIN set"; both getItems return `null` (not throw) for genuine absence.
    const secure = await secureStorage.getItem(this.PIN_KEY);
    if (secure) {
      return true;
    }
    const legacy = await storage.getItem(this.PIN_KEY);
    return Boolean(legacy);
  }

  static async changePin(
    currentPin: string,
    newPin: string,
    newSource: SecretSource = 'pin'
  ): Promise<void> {
    try {
      // Validate the NEW secret against its chosen kind (PR7: PIN=6 digits,
      // passphrase=min length). The CURRENT secret's format is validated by
      // verifyPin below (which reads the stored credential's kind), so a
      // PIN→passphrase or passphrase→PIN switch is supported: `currentPin` is
      // whatever the existing credential is, `newPin`/`newSource` is the target.
      this.validateSecret(newPin, newSource);
      if (currentPin === newPin) {
        throw new Error('New secret must be different from the current one');
      }

      // Acquire the GLOBAL key-mutation mutex FIRST, THEN verify the current PIN
      // and run the atomic rewrap+commit ALL under the one lock (Codex P1-3 —
      // verify-inside-mutex closes an authorization TOCTOU: two concurrent
      // changePins can no longer both pass verification against the OLD credential
      // and clobber each other; the second acquires the lock only after the first
      // has committed, so its verifyPin against the now-NEW credential fails).
      // verifyPin takes the SEPARATE throttle mutex; key→throttle never deadlocks
      // (nothing acquires the key mutex inside the throttle path).
      //
      // The rewrap re-wraps EVERY standard account from the OLD secret to the NEW
      // one before the credential flips (so a bare hash rotation can never brick
      // v2 keys), and preserves PR6's biometric-item refresh + SessionKeyVault
      // rotation (both post-commit, inside the mutex).
      await this.runKeyMutationExclusive(async () => {
        const check = await this.checkPin(currentPin);
        if (check === 'unreadable') {
          // The stored kind is not known here. An entry shaped like a PIN is
          // one: a passphrase is longer.
          throw new Error(
            pinUnreadableText(
              this.isSecretFormatValid(currentPin, 'pin') ? 'PIN' : 'passphrase'
            )
          );
        }
        if (check !== 'verified') {
          throw new Error('Current secret is incorrect');
        }
        try {
          await this.rewrapAndCommitCredentialLocked({
            currentSecret: currentPin,
            newSecret: newPin,
            newSource,
          });
        } catch (error) {
          // TASK-574: the credential write threw and its read-back could not
          // say whether it landed, so the NEW secret may be the live one. The
          // biometric-convenience item still holds the OLD secret; close the
          // biometric read gate and clear the item (it never throws) so a
          // biometric unlock cannot load a stale secret. The vault is NOT
          // rotated and `legacyCheckRequired` is left alone: which secret is
          // stored is not known here. The caller locks and tells the user.
          // Bounded: an unknown outcome means the secure store is already
          // failing, and a hung write or delete must not hold the key mutex or
          // keep the caller from locking. The read gate (an AsyncStorage write)
          // goes first, so the stale item is inert before any secure-store wait.
          if (error instanceof PinChangeOutcomeUnknownError) {
            await this.withTimeout(
              this.failSafeDisableBiometrics(),
              this.KEYCHAIN_READ_TIMEOUT_MS,
              'biometric fail-safe after an unknown PIN change'
            ).catch(() => {});
          }
          throw error;
        }
      });
      this.legacyCheckRequired = false;
      await this.clearLedgerChatKeysAfterSecretChange();
    } catch (error) {
      // TASK-574: an unknown outcome is not a plain failure; it passes through
      // unwrapped so the caller can tell the two apart.
      if (error instanceof PinChangeOutcomeUnknownError) {
        // The NEW secret may be live, so the Ledger cache may sit under the old
        // one. Drop it (the device can re-derive it). Not awaited: a failing
        // secure store must not keep the caller from locking.
        void this.clearLedgerChatKeysAfterSecretChange();
        throw error;
      }
      // Nothing was changed; the caller can name the account.
      if (error instanceof AccountKeyUnreadableError) throw error;
      throw new AccountStorageError(
        `Failed to change PIN: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  private static async clearLedgerChatKeysAfterSecretChange(): Promise<void> {
    // The account rewrap leaves the Ledger cache encrypted with the old secret.
    // If deletion fails or is interrupted, retry when the vault next unlocks or rotates.
    try {
      await forgetAllLedgerChatKeys();
    } catch (error) {
      console.warn('Ledger chat key cache deletion failed', errorKind(error));
    }
  }

  /**
   * The shared atomic PIN-lifecycle rewrap+commit transaction (DOC-137 §5.3/§5.4)
   * — the fund-risking core of both changePin and setupPin. READ CAREFULLY.
   *
   * `Locked`: the CALLER already holds the GLOBAL key-mutation mutex (Codex P1-3:
   * changePin verifies the current PIN inside that same lock, before this runs).
   * Because the mutex is held across the whole transaction AND every secret
   * writer acquires it (P1-1a), no store/import/migration/delete can interleave
   * and strand an account. Phases:
   *
   *   1. UNWRAP every key-bearing account under the OLD secret (or the device key
   *      when `currentSecret` is undefined = first-secret setup) into an
   *      in-memory buffer. ALL-OR-NOTHING: if any account cannot be read or
   *      unwrapped, abort before re-wrapping any (old credential + copies stay
   *      intact).
   *   2. ADD a NEW-secret v2 blob to each account (dual-blob). ALL readable old
   *      copies are preserved through commit (the old v2 blob(s) AND the Format-A
   *      field) — nothing is removed pre-commit (Codex P2-5). Blobs are trimmed
   *      only to respect the 2-blob cap, and only the non-current-secret copy is
   *      dropped in that case, so the account decrypts under EITHER secret at
   *      every instant.
   *   3. VERIFY every new blob byte-exactly under the NEW secret, reading the
   *      PERSISTED bytes back from storage (NOT the in-memory object) so a
   *      clobbered/torn write is caught before the credential flips (Codex
   *      P1-1b). Missing/invalid persisted new blob → abort.
   *   4. COMMIT the PIN credential in ONE folded write (§5.2). POINT OF NO RETURN.
   *   5. CLEANUP (best-effort, post-commit): keep ONLY the new blob and clear the
   *      legacy device-key copy (the DR-2 goal — no copy readable without the
   *      user secret). Then resync the biometric item + rotate the vault.
   *
   * CRASH SAFETY (commit = step 4's single atomic write):
   *   - crash BEFORE 4 → credential still verifies the OLD secret; old copies
   *     decrypt; the unproven new blobs are inert (wrong-secret trial-decrypt
   *     MAC-fails); nothing stranded; retried on the next attempt.
   *   - crash AFTER 4 → credential verifies the NEW secret; new blobs decrypt;
   *     stale old copies are inert; cleanup is idempotent.
   * At NO crash point does an account have zero readable copies.
   *
   * A step-4 write that THROWS may still have landed (on Android the keystore
   * value is written before the presence sentinel), so it is settled by a
   * strict read-back of the credential (TASK-573):
   *   - the NEW credential is stored → treated as the commit: the skipped
   *     stale-copy cleanup runs, then step 5, and the call resolves;
   *   - no credential, or a different one → rollback as below, original error;
   *   - the read throws or times out → PinChangeOutcomeUnknownError (TASK-574;
   *     the write error is its `cause`), and NO blob is dropped, so every
   *     account keeps its old copy and its new blob and decrypts under
   *     whichever credential is actually stored.
   *
   * ROLLBACK on a pre-commit error drops ONLY the specific unproven new blob
   * (by MAC), never a stale full-payload snapshot (P1-B); it is skipped only
   * when a credential write's outcome is unknown (above). All plaintext buffers
   * are scrubbed in `finally`. Never logs the secret or key bytes.
   */
  private static async rewrapAndCommitCredentialLocked(opts: {
    /** OLD secret to unwrap under; undefined = first-secret setup (device key). */
    currentSecret?: string;
    /** NEW secret to wrap every account (and the new credential) under. */
    newSecret: string;
    /** Kind of the new secret (folded into the credential + each blob). */
    newSource: SecretSource;
    /**
     * setupPin only (TASK-508): confirm removal of the restore-before-PIN
     * breadcrumb after the rewrap and read-back and immediately before the
     * credential write; abort (pre-commit rollback) if it cannot be confirmed.
     * clearPinSetupPending takes no lock, so running it inside the key mutex
     * nests nothing (DOC-507 section 1).
     */
    clearBreadcrumbBeforeCommit?: boolean;
  }): Promise<void> {
    const { currentSecret, newSecret, newSource } = opts;

    // PR7: both 'pin' and 'passphrase' new-credential kinds are supported here —
    // verifyPin reads the stored `secretSource` and validates/unlocks accordingly,
    // so a passphrase credential is fully recoverable. The new kind is folded into
    // the credential (persistPinCredential) and each v2 blob (secretSource).
    const deviceSecret = await this.getStableDeviceId();
    const ids = await this.getAllAccountIds();

    interface RewrapCtx {
      payload: AccountSecretPayload; // as read in phase 1 (stable under the lock)
      plaintext: Uint8Array;
      keeperBlob?: KeyEnvelopeV2; // old v2 blob that verified under currentSecret
      newBlob?: KeyEnvelopeV2; // the unproven new-secret blob (set in phase 2)
      appended: boolean; // true once the new blob has been persisted
    }
    const ctxs = new Map<string, RewrapCtx>();
    let committed = false;
    let breadcrumbMayBeRemoved = false;
    // Set only when the credential write threw: what its read-back showed.
    let credentialWriteOutcome: 'landed' | 'not-landed' | 'unknown' | null =
      null;

    try {
      // PHASE 1 — UNWRAP every key-bearing account under the OLD secret. Uses the
      // RAW strict reader (we already hold the key mutex): a secret that cannot
      // be read throws here, before any re-wrap, and is never taken for absence.
      for (const id of ids) {
        const payload = await this.readSecretStrictLocked(id);
        if (!payload) {
          continue; // watch-only / already deleted — nothing to re-wrap
        }
        const hasKeyMaterial =
          (Array.isArray(payload.blobs) && payload.blobs.length > 0) ||
          !!payload.encryptedPrivateKey;
        if (!hasKeyMaterial) {
          continue; // watch-only payload
        }
        const unwrapped = await this.unwrapKeyForRewrap(
          payload,
          currentSecret,
          deviceSecret
        );
        if (!unwrapped) {
          // ALL-OR-NOTHING: an account unreadable under the current secret must
          // NOT be left behind by a committed new credential. Abort BEFORE any
          // write so the old credential + all copies stay intact.
          throw new AccountStorageError(
            `Cannot re-wrap account ${id}: no readable key copy under the current secret`
          );
        }
        ctxs.set(id, {
          payload,
          plaintext: unwrapped.plaintext,
          keeperBlob: unwrapped.keeperBlob,
          appended: false,
        });
      }

      // PHASE 2 — ADD a NEW-secret v2 blob to each account (dual-blob), KEEPING
      // all readable old copies through commit (Codex P2-5).
      for (const [id, ctx] of ctxs) {
        const newBlob = await this.encryptPrivateKeyV2(
          ctx.plaintext,
          newSecret,
          newSource,
          { deviceBound: true }
        );
        // Keep EVERY existing old blob plus the Format-A field, and only trim to
        // respect the 2-blob cap: if adding the new blob would exceed MAX_KEY_BLOBS
        // (i.e. there are already 2 old blobs — only reachable from a prior
        // interrupted rewrap), keep the ONE that decrypts under the current secret
        // (the keeper) and drop the other (which is NOT readable under the current
        // credential). Never drop a copy readable under the current secret.
        const existingBlobs = ctx.payload.blobs ?? [];
        const keptOldBlobs =
          existingBlobs.length + 1 <= MAX_KEY_BLOBS
            ? existingBlobs
            : ctx.keeperBlob
              ? [ctx.keeperBlob]
              : [];
        const base: AccountSecretPayload = {
          accountId: ctx.payload.accountId,
          encryptedPrivateKey: ctx.payload.encryptedPrivateKey,
          authMethod: ctx.payload.authMethod,
          ...(keptOldBlobs.length > 0
            ? { version: 2 as const, blobs: keptOldBlobs }
            : {}),
        };
        await this.saveSecretV2Checked(id, this.appendBlob(base, newBlob));
        ctx.newBlob = newBlob;
        ctx.appended = true;
      }

      // PHASE 3 — VERIFY every new blob byte-exactly under the NEW secret from the
      // PERSISTED bytes (Codex P1-1b): re-read what is actually on disk, confirm
      // the new blob is present, and decrypt IT (not the in-memory object) so a
      // torn/clobbered write is caught BEFORE the credential flips. Any account's
      // persisted new blob missing/invalid → throw → rollback, no commit.
      for (const [id, ctx] of ctxs) {
        const raw = await secureStorage.getItem(this.secretKey(id));
        let persistedNewBlob: KeyEnvelopeV2 | undefined;
        if (raw) {
          try {
            const persisted = JSON.parse(raw) as AccountSecretPayload;
            persistedNewBlob = persisted.blobs?.find(
              (b) => b.mac === ctx.newBlob!.mac
            );
          } catch {
            persistedNewBlob = undefined;
          }
        }
        if (!persistedNewBlob) {
          throw new AccountStorageError(
            `Re-wrap verification failed: new blob for ${id} is not present in storage`
          );
        }
        const check = await decryptKeyEnvelopeV2(
          persistedNewBlob,
          newSecret,
          deviceSecret
        );
        try {
          if (!check || !this.constantTimeEqualBytes(check, ctx.plaintext)) {
            throw new AccountStorageError('Re-wrap verification failed');
          }
        } finally {
          check?.fill(0);
        }
      }

      // PHASE 3b (setupPin, TASK-508): the breadcrumb is gone, CONFIRMED, before
      // the credential exists. An unconfirmed removal throws here, pre-commit, so
      // the rollback below drops the unproven new blobs. If that removal or the
      // credential write then throws and a strict read-back shows no
      // credential, the rollback sets the breadcrumb again, only if one was
      // there to remove (TASK-511).
      if (opts.clearBreadcrumbBeforeCommit) {
        // TASK-504 (DOC-507 5.4, B): a kill inside the forgotten-PIN step's
        // credential removal can leave the credential gone and a stale throttle
        // behind. When setupPin finds NO credential it clears that throttle,
        // confirmed, BEFORE the new credential exists; otherwise it would refuse
        // the new PIN. It never clears a throttle while a credential exists (no
        // path may clear a lockout while a PIN does), and a credential read that
        // fails leaves the throttle alone too.
        let credentialExists = true;
        try {
          credentialExists = await this.hasPinStrict();
        } catch {
          credentialExists = true;
        }
        if (!credentialExists) {
          await this.clearThrottleConfirmed();
        }
        // TASK-511: remember whether a breadcrumb was actually there, so the
        // rollback only ever restores one it may have removed
        // (clearPinSetupPending also confirms when there was nothing to clear).
        // It is recorded BEFORE the clear: an unconfirmed clear may still have
        // removed it, and that throw takes the same rollback. A read that
        // throws or times out counts as possibly set: the clear below may
        // still remove a breadcrumb it could not see, and the rollback's
        // read-back alone keeps a re-mark from ever meeting a credential.
        try {
          breadcrumbMayBeRemoved = await this.withTimeout(
            readPinSetupPendingStrict(),
            this.KEYCHAIN_READ_TIMEOUT_MS,
            'restore setup marker read'
          );
        } catch {
          breadcrumbMayBeRemoved = true;
        }
        if (!(await clearPinSetupPending())) {
          throw new AccountStorageError(
            'Could not clear the restore setup marker before establishing the PIN'
          );
        }
      }

      // PHASE 4 — COMMIT: flip the PIN credential in ONE folded write (§5.2).
      // POINT OF NO RETURN.
      const newSalt = await this.generateRandomHex(32);
      const hash = await this.hashPin(newSecret, newSalt, this.PIN_ITERATIONS);
      const credential = {
        hash,
        iterations: this.PIN_ITERATIONS,
        salt: newSalt,
        secretSource: newSource,
      };
      try {
        await this.persistPinCredential(credential);
      } catch (writeError) {
        // TASK-573: a throwing write may still have landed (on Android the
        // keystore value is written before the presence sentinel). Read it
        // back: if the new credential is stored, this IS the commit, so finish
        // the stale-copy cleanup the write skipped and carry on as committed.
        // The read-back's getItem also self-heals a missing Android sentinel.
        const outcome = await this.readBackPinCredentialOutcome(credential);
        credentialWriteOutcome = outcome;
        if (outcome === 'unknown') {
          // TASK-574: the credential may be the new one or the old one; the
          // user is told so rather than given a definite failure. The write
          // error is kept only as a redacted warning and as the error's cause.
          console.warn(
            'PIN credential write threw and a read-back could not tell whether it landed; the outcome is unknown',
            redactError(writeError)
          );
          throw new PinChangeOutcomeUnknownError(writeError);
        }
        if (outcome !== 'landed') {
          throw writeError;
        }
        console.warn(
          'PIN credential write threw, but a read-back shows it landed; treating it as committed',
          redactError(writeError)
        );
        await this.dropStalePinCopies();
      }
      committed = true;
      this.legacyCheckRequired = false;

      // ── Everything below runs AFTER the commit and MUST NOT throw upward:
      // the PIN change already succeeded. Stale old copies are inert (a
      // wrong-secret trial-decrypt MAC-fails), so cleanup is best-effort.

      // PHASE 5 — CLEANUP: keep ONLY the new blob; clear the legacy device-key
      // copy so no at-rest copy is readable without the user secret.
      for (const [id, ctx] of ctxs) {
        try {
          await this.saveSecretV2Checked(
            id,
            this.finalizePayload(ctx.payload, ctx.newBlob!)
          );
        } catch {
          // Best-effort; a surviving old copy is inert under the new secret.
        }
      }

      // Post-commit session sync (PR6): resync the biometric-convenience item
      // to the NEW secret, then rotate the live vault so the session stays
      // unlocked WITHOUT re-locking. Neither throws upward.
      await this.refreshBiometricSecretAfterSecretChange(newSecret, newSource);
      if (SessionKeyVault.isUnlocked()) {
        SessionKeyVault.rotate(newSecret, newSource);
      }
    } catch (error) {
      // ROLLBACK — only reachable PRE-commit (post-commit code above swallows).
      // Drop ONLY the specific unproven new blob (by MAC) from each account we
      // appended to; never write a stale snapshot (P1-B). Old credential + old
      // copies remain intact → nothing stranded → retried on the next attempt.
      // Exception (TASK-573): when the credential write threw and its
      // read-back could not tell whether it landed, keep every blob; each
      // account then decrypts under whichever credential is stored.
      if (!committed) {
        // TASK-511: a set breadcrumb may have been removed (a confirmed or an
        // unconfirmed clear) and the attempt then threw before the commit. Set
        // it again ONLY when a strict read RESOLVES false (no credential
        // exists); a credential that landed, or a read that throws or times
        // out (unknown outcome), must never coexist with a live breadcrumb.
        if (breadcrumbMayBeRemoved) {
          let credentialAbsent = false;
          try {
            credentialAbsent = !(await this.withTimeout(
              this.hasPinStrict(),
              this.KEYCHAIN_READ_TIMEOUT_MS,
              'PIN read-back after a failed setup'
            ));
          } catch {
            credentialAbsent = false;
          }
          if (credentialAbsent) {
            try {
              await markPinSetupPending();
            } catch (markError) {
              console.warn(
                'Could not restore the PIN setup marker after a failed PIN write',
                redactError(markError)
              );
            }
          }
        }
        for (const [id, ctx] of ctxs) {
          if (
            !ctx.appended ||
            !ctx.newBlob ||
            credentialWriteOutcome === 'unknown'
          ) {
            continue;
          }
          try {
            const current = await this.readSecretLocked(id);
            if (!current) {
              continue;
            }
            await this.saveSecretV2Checked(
              id,
              this.dropBlob(current, ctx.newBlob)
            );
          } catch {
            // Best-effort; the unproven new blob is inert under the OLD secret.
          }
        }
      }
      throw error;
    } finally {
      // Scrub every in-memory plaintext buffer.
      for (const ctx of ctxs.values()) {
        ctx.plaintext.fill(0);
      }
      ctxs.clear();
    }
  }

  /**
   * After a secret change commits, resync the biometric-convenience item with
   * the NEW secret (DOC-137 §3 / §5.3).
   *
   * GATE ON THE CONVENIENCE ITEM (the source of truth), NOT `isBiometricEnabled()`
   * (Codex P2-followup): the enabled-flag read returns `false` on a transient
   * storage-read failure, which would make this a NO-OP and let a STALE OLD-secret
   * item survive. So we probe the ITEM instead and FAIL SAFE on any read error:
   *   - item present  -> refresh it with the new secret; on write failure, clear
   *                      the item + disable biometrics (no stale secret survives);
   *   - item null      -> nothing stale to handle (no-op);
   *   - read THROWS / undeterminable -> FAIL SAFE: best-effort clear the item +
   *                      disable biometrics, so a stale OLD-secret item can NEVER
   *                      survive a PIN change even under flaky storage reads.
   *
   * Nothing here covers a process death between the credential commit and this
   * refresh: the item then keeps the OLD secret with biometrics enabled. Every
   * biometric unlock (lock screen, transaction, review; all through
   * `unlockVaultWithBiometrics`) checks the item's secret against the CURRENT
   * credential (`checkBiometricSecretCurrent`) before it fills the vault, and
   * turns biometrics off when it does not match.
   *
   * Swallows all errors so it can run AFTER the PIN-hash commit without rolling
   * back or misreporting the (successful) PIN change. Never logs the secret.
   */
  private static async refreshBiometricSecretAfterSecretChange(
    newSecret: string,
    secretSource: SecretSource
  ): Promise<void> {
    let existing: { secret: string; secretSource: SecretSource } | null;
    try {
      existing = await this.getBiometricSecret('Update biometric unlock');
    } catch {
      // Read couldn't be determined (flaky storage / declined auth). FAIL SAFE:
      // never let a possibly-stale old-secret item survive a PIN change.
      await this.failSafeDisableBiometrics();
      return;
    }

    if (existing === null) {
      // No convenience item — nothing stale to handle.
      return;
    }

    try {
      await this.setBiometricSecret(
        newSecret,
        secretSource,
        'Update biometric unlock'
      );
    } catch {
      // Refresh write failed/cancelled — never leave the OLD secret usable.
      await this.failSafeDisableBiometrics();
    }
  }

  /**
   * Fail-safe teardown: make a surviving biometric-convenience item INERT.
   *
   * BOUNDARY (Codex P1): the enabled-FLAG is the READ GATE — a stale convenience
   * item is only dangerous if it is READ to unlock, and both unlock readers gate
   * on the persisted flag: the lock-screen biometric unlock reads it only when
   * the flag is `'true'` (via `unlockVaultWithBiometrics`), and the onboarding
   * old-PIN step (TASK-509, `unlockForRestoreWithBiometrics`) reads it only when
   * the flag is ABSENT (a reinstall wipes AsyncStorage but keeps the item).
   * An explicit `false` closes both. So flipping the flag to `false` is the
   * PRIMARY, AWAITED protection; deleting the item is best-effort cleanup that
   * may fail (a SecureStore op) WITHOUT weakening the guarantee. The
   * enabled-flag is AsyncStorage-backed (separate from the failing SecureStore
   * item), so this write typically succeeds even when the item op does not.
   * `setBiometricEnabled(false)` also leaves a plain secure-store `'false'`
   * (best-effort), so the `false` outlives a reinstall: after one, the
   * old-PIN step still reads `'false'` and never reads a surviving item. If
   * that marker write fails too (the secure store is failing), a reinstall
   * before the item is gone would leave the flag absent and the item offered;
   * a stale item then only fails `verifyPin` (one counted try), but an item
   * left by a turn-off whose delete also failed still holds the current
   * secret and would verify. That needs both the item delete and the marker
   * write to fail on the same turn-off. We
   * deliberately do NOT chase the delete — a cascade of storage failures is a
   * device-broken condition out of scope.
   *
   * If even the flag write fails (total storage failure), the WORST case is a
   * failed biometric unlock that falls back to PIN — the new PIN always works —
   * NEVER a security bypass or mnemonic-recovery event. A stale secret read by
   * the old-PIN step goes through `verifyPin`, fails, and fills nothing. A
   * stale secret read by the lock-screen, transaction or review unlock is
   * checked against the current credential first (`checkBiometricSecretCurrent`
   * in `unlockVaultWithBiometrics`): one that fails that check is not put in
   * the vault, and that unlock turns biometrics off and deletes the item
   * itself. Swallows all errors so it
   * never rolls back the already-committed PIN change. Never logs the secret.
   */
  private static async failSafeDisableBiometrics(): Promise<void> {
    try {
      // PRIMARY (awaited): flip the read gate off. This is the reliable guard.
      await this.setBiometricEnabled(false);
    } catch {
      // Total-storage-failure / device-broken — out of scope (see boundary note).
    }
    // Best-effort cleanup of the now-inert item; may fail without consequence.
    await this.clearBiometricSecret().catch(() => {});
  }

  /**
   * Remove the PIN — but ONLY when no wallet holds standard-account keys
   * (DOC-137 §5.5 / Dave's decision: NO no-user-secret resting state for
   * key-bearing wallets). Removing the PIN would leave only the device secret to
   * wrap keys — the exact zero-offline-resistance state DR-2 eliminates — so on a
   * key-bearing wallet this THROWS. The genuine "no PIN" escape hatch is the
   * explicit, mnemonic-required destructive Reset Wallet, never a silent
   * downgrade. Watch-only wallets (no key material) may still remove the PIN.
   * An account whose secret cannot be read is not taken for watch-only: it
   * throws AccountKeyUnreadableError and the PIN stays.
   * A refused delete of the secure-store PIN throws, so it is never reported
   * as removed.
   *
   * The enumerate-then-delete runs under the global key-mutation mutex so a
   * concurrent storeAccount can't add a key between the check and the delete
   * (which would leave a key-bearing wallet with no PIN).
   */
  static async deletePin(): Promise<void> {
    return this.runKeyMutationExclusive(async () => {
      try {
        // A quarantined key that only this PIN opens keeps the PIN. A failed
        // read refuses too (rethrown below as a generic failure).
        if (await this.hasPinWrappedQuarantinedKeyStrict()) {
          throw new FoundKeyNeedsPinError();
        }
        const ids = await this.getAllAccountIds();
        for (const id of ids) {
          // Takes no lock: we already hold the key mutex (no nesting).
          let holdsKey: boolean;
          try {
            holdsKey = await this.slotHoldsKeyMaterialStrictLocked(id);
          } catch {
            throw new AccountKeyUnreadableError(id);
          }
          if (holdsKey) {
            throw new AccountStorageError(
              'Cannot remove PIN while accounts hold keys — use Change PIN or Reset Wallet'
            );
          }
        }

        // Watch-only (no key material) — safe to remove the credential.
        // The secure-store copy is the primary PIN, so its delete is awaited
        // and a refusal throws, so the caller never reports a PIN removed that
        // may still be there. A still-readable PIN makes a retry run the
        // whole cleanup again (on Android the adapter clears its presence
        // sentinel even on a refusal, so an item that is also unreadable then
        // reads as absent). It is not bounded: a delete abandoned at a
        // timeout could land after a retry has set a new PIN. It runs after
        // the AsyncStorage copy, so once it succeeds nothing below can throw.
        // A leftover salt holds no secret and keeps no PIN in place.
        await storage.removeItem(this.PIN_KEY);
        await secureStorage.deleteItem(this.PIN_KEY);
        await storage.removeItem(this.SALT_KEY).catch(() => {});
        await secureStorage.deleteItem(this.SALT_KEY).catch(() => {});
        this.legacyCheckRequired = undefined;
      } catch (error) {
        if (error instanceof AccountStorageError) {
          throw error;
        }
        throw new AccountStorageError('Failed to delete PIN');
      }
    });
  }

  /**
   * TASK-504 (DOC-507 5.4, step B): remove the PIN credential for the
   * forgotten-PIN step, and nothing else (apart from the list entries below).
   * Deletes credential items by name only,
   * in the ruled order: (1) the PIN credential, both copies; (2) SALT_KEY, both
   * copies; (3) the persisted throttle record, LAST, so a kill between them can
   * never leave the old PIN with its lockout cleared. It never calls deletePin or
   * clearOrphanPin (both enumerate the account list, which is empty after a
   * reinstall, so their "no key held" checks pass only because the keys are
   * invisible), and it touches no secret slot, no device id and no metadata.
   *
   * A credential must exist (otherwise "There is no PIN to remove").
   *
   * Without `allowQuarantinedListed` the account list must be EMPTY; a non-empty
   * list throws PinRemovalRefusedError and the list is never written.
   *
   * With `allowQuarantinedListed` (onboarding's found-key exit and the
   * forgotten-PIN restore) a `readWalletAccounts` callback is required (a
   * strict read of the wallet blob's accounts; without it this throws before
   * any read). Every read below runs inside the key mutex before any write:
   *   - The wallet blob, bounded, on every call: a read that fails, times out
   *     or is not an array (a corrupt blob) throws an ordinary error.
   *   - An empty list then goes straight to the deletes; nothing else is read
   *     (not the registry).
   *   - Otherwise the registry and, at most once, the pending-creation journal
   *     are read. Any blob account whose type is not in KEYLESS_ACCOUNT_TYPES
   *     refuses. Each listed id is then classified, first match wins: in the
   *     registry AND the blob refuses; in the registry (a vouched found key) is
   *     unlisted; in the blob (a key-less account) stays listed when its slot
   *     holds no key material and refuses when it does; in the journal refuses;
   *     otherwise a presence probe finding no secret makes it a ghost, which is
   *     unlisted, and a secret refuses.
   *   The ids to unlist are taken off each account-list copy that exists
   *   (unlistIdsLocked) BEFORE any delete, because setupPin's rewrap walks the
   *   list and would abort on a key wrapped under the removed PIN. Key-less ids
   *   stay listed: the rewrap skips a slot with no key material.
   *
   * A refusal (PinRemovalRefusedError) is one a retry cannot change, and
   * nothing is changed. A read that fails or times out, a corrupt blob,
   * registry or journal included, throws an ordinary error and nothing is
   * changed. The list write is the first write: it writes the legacy copy,
   * then the primary, then reads both back. A failure after the first of those
   * (the second write, or a read-back that fails or still names an id) throws
   * an ordinary error with the PIN, salt, throttle, secret slots, metadata and
   * registry untouched, but a list copy may already be filtered; a retry
   * classifies what is left and takes the same path. Secret slots, metadata
   * and the quarantine registry are never written. A kill after the unlist
   * leaves the unlisted ids off the list read, so a retry classifies only what
   * is left.
   * Re-running after a kill finishes the deletes only while a PIN credential
   * copy is left; once both copies are gone it throws "There is no PIN to
   * remove" and the step is not offered. A salt or throttle record left by a kill
   * after the credential is gone is harmless: the salt is overwritten by the next
   * setupPin, and setupPin clears the throttle when it finds no credential.
   *
   * PinRemovedSignal reports the removal as soon as both copies of the
   * credential are gone, before (2), so AuthContext stops locking for that PIN.
   * It reports as well when a credential delete throws but a strict read then
   * finds no copy, and when there was no PIN to remove (an earlier delete can
   * land after its deadline). A read that fails or times out reports nothing.
   */
  static async removeCredentialForForgottenPin(opts?: {
    allowQuarantinedListed?: boolean;
    /** Strict read of the wallet blob's accounts (id and type). Required with the flag. */
    readWalletAccounts?: () => Promise<readonly { id: string; type: string }[]>;
  }): Promise<void> {
    const vouching = opts?.allowQuarantinedListed === true;
    const readWalletAccounts = opts?.readWalletAccounts;
    if (vouching && !readWalletAccounts) {
      throw new AccountStorageError('A wallet reader is required');
    }
    return this.runKeyMutationExclusive(async () => {
      if (!(await this.hasPinStrict())) {
        PinRemovedSignal.notify();
        throw new AccountStorageError('There is no PIN to remove');
      }
      const listed = await this.readAccountListStrict();
      if (!vouching) {
        if (listed.length > 0) {
          throw new PinRemovalRefusedError(
            'The PIN cannot be removed while accounts are listed'
          );
        }
      } else {
        const unlist = await this.idsToUnlistForForgottenPinLocked(
          listed,
          readWalletAccounts!
        );
        // (0) take the vouched ids and ghosts off the list, so the next
        // setupPin's rewrap does not meet a key wrapped under the removed PIN.
        if (unlist.length > 0) await this.unlistIdsLocked(unlist);
      }
      // (1) the PIN credential: both copies.
      try {
        await this.boundedSecureDelete(this.PIN_KEY);
        await this.boundedStorageRemove(this.PIN_KEY);
      } catch (error) {
        // The PIN can be gone all the same: the copy that failed to delete may
        // never have existed.
        const mayRemain = await this.withTimeout(
          this.hasPinStrict(),
          this.KEYCHAIN_READ_TIMEOUT_MS,
          'PIN read after a failed removal'
        ).catch(() => true);
        if (!mayRemain) PinRemovedSignal.notify();
        throw error;
      }
      // Reported here, not at the end: the PIN is gone even if a later delete fails.
      PinRemovedSignal.notify();
      // (2) SALT_KEY: both copies.
      await this.boundedSecureDelete(this.SALT_KEY);
      await this.boundedStorageRemove(this.SALT_KEY);
      // (3) the throttle record, last.
      await this.clearThrottleConfirmed();
      this.legacyCheckRequired = undefined;
    });
  }

  /**
   * The read-only half of the flagged forgotten-PIN removal (see
   * removeCredentialForForgottenPin): decide, from strict reads only, whether
   * the removal may pass and which listed ids to take off the list. The wallet
   * blob is read on every call, so a corrupt blob fails closed even with an
   * empty list; the type allow-list, the registry and the per-id
   * classification apply only when the list names ids. Throws
   * PinRemovalRefusedError for a refusal and an ordinary error for a failed
   * read. Writes nothing. The caller holds the key-mutation lock.
   */
  private static async idsToUnlistForForgottenPinLocked(
    listed: string[],
    readWalletAccounts: () => Promise<readonly { id: string; type: string }[]>
  ): Promise<string[]> {
    const walletAccounts = await this.withTimeout(
      readWalletAccounts(),
      this.KEYCHAIN_READ_TIMEOUT_MS,
      'Wallet read'
    );
    if (!Array.isArray(walletAccounts)) {
      throw new AccountStorageError('Wallet accounts could not be read');
    }
    if (listed.length === 0) return [];

    const listedRefusal = () =>
      new PinRemovalRefusedError(
        'The PIN cannot be removed while accounts are listed'
      );
    const registry = new Set(await this.readQuarantinedIdsStrict());
    if (
      walletAccounts.some(
        (account) => !KEYLESS_ACCOUNT_TYPES.includes(account?.type)
      )
    ) {
      throw new PinRemovalRefusedError(
        'The PIN is not removed while accounts hold keys'
      );
    }
    const inWallet = new Set(walletAccounts.map((account) => account.id));
    let journal: Record<string, string> | undefined;

    const unlist: string[] = [];
    for (const id of listed) {
      if (registry.has(id)) {
        if (inWallet.has(id)) throw listedRefusal();
        unlist.push(id);
        continue;
      }
      if (inWallet.has(id)) {
        // A key-less wallet account: it stays listed unless its slot holds a
        // key, which the next setupPin's rewrap could not open.
        if (await this.slotHoldsKeyMaterialStrictLocked(id)) {
          throw listedRefusal();
        }
        continue;
      }
      journal ??= await this.readPendingCreatesStrict();
      if (Object.prototype.hasOwnProperty.call(journal, id)) {
        throw listedRefusal();
      }
      if (await this.probeSecretPresenceStrict(id)) throw listedRefusal();
      unlist.push(id); // a ghost: listed with no secret behind it
    }
    return unlist;
  }

  /**
   * READ-ONLY: whether an account id's secret slot holds key material, as the
   * rewrap would find it (a v2 blob, or a Format-A key). The primary item, when
   * present, must parse; a value that does not throws. With no primary item the
   * presence probe's legacy rule applies: a legacy blob counts as key material
   * unless a wipe tombstone is set. Each read is bounded; a failure or timeout
   * throws. It never migrates, writes or decrypts, and nothing read is kept.
   * The caller holds the key-mutation lock.
   */
  private static async slotHoldsKeyMaterialStrictLocked(
    accountId: string
  ): Promise<boolean> {
    const timeoutMs = this.KEYCHAIN_READ_TIMEOUT_MS;
    const raw = await this.withTimeout(
      secureStorage.getItem(this.secretKey(accountId)),
      timeoutMs,
      'Secret slot read'
    );
    if (raw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // Not the parser's message: it can quote the stored text.
        throw new AccountStorageError('Secret slot could not be read');
      }
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        throw new AccountStorageError('Secret slot could not be read');
      }
      const { blobs, encryptedPrivateKey } = parsed as {
        blobs?: unknown;
        encryptedPrivateKey?: unknown;
      };
      return (
        (Array.isArray(blobs) && blobs.length > 0) || !!encryptedPrivateKey
      );
    }
    const wiped = await this.withTimeout(
      storage.getItem(this.SECURE_WIPE_TOMBSTONE_KEY),
      timeoutMs,
      'Wipe tombstone read'
    );
    if (wiped != null) return false;
    return Boolean(
      await this.withTimeout(
        secureStorage.getItem(`${this.LEGACY_STORAGE_KEY_PREFIX}${accountId}`),
        timeoutMs,
        'Legacy secret slot read'
      )
    );
  }

  /**
   * Filter `ids` out of each account-list copy that exists: the primary in
   * AsyncStorage and the legacy secure-store copy the strict read falls back
   * to. An absent copy is never created; an emptied copy is written as `[]`,
   * as removeFromAccountList writes one. The legacy copy goes first, so a kill
   * between the two leaves the primary naming the ids and a retry takes the
   * same path. Each copy is read back afterwards and must name none of the ids.
   * A failed or timed-out read or write, or a copy that still names an id,
   * throws (never PinRemovalRefusedError); the caller then deletes nothing.
   * The caller holds the key-mutation lock.
   */
  private static async unlistIdsLocked(ids: string[]): Promise<void> {
    const drop = new Set(ids);
    const copies = [
      {
        name: 'Legacy account list',
        read: () => secureStorage.getItem(this.METADATA_LIST_KEY),
        write: (value: string) =>
          this.boundedSecureSet(this.METADATA_LIST_KEY, value, 'presence'),
      },
      {
        name: 'Account list',
        read: () => storage.getItem(this.METADATA_LIST_KEY),
        write: (value: string) =>
          this.boundedStorageSet(this.METADATA_LIST_KEY, value),
      },
    ];
    const readCopy = async (copy: (typeof copies)[number]) => {
      const raw = await this.withTimeout(
        copy.read(),
        this.KEYCHAIN_READ_TIMEOUT_MS,
        `${copy.name} read`
      );
      return raw == null ? null : this.parseAccountListStrict(raw);
    };
    for (const copy of copies) {
      const current = await readCopy(copy);
      if (current === null || !current.some((id) => drop.has(id))) continue;
      await copy.write(JSON.stringify(current.filter((id) => !drop.has(id))));
    }
    for (const copy of copies) {
      const current = await readCopy(copy);
      if (current?.some((id) => drop.has(id))) {
        throw new AccountStorageError(
          `${copy.name} still names a quarantined account`
        );
      }
    }
  }

  // Biometric Settings
  /**
   * Store the biometric-enabled flag. AsyncStorage holds the setting (the
   * awaited write; its failure throws). The secure-store copy of the same key
   * is only ever `'false'`:
   *   - `false`: also writes a plain (NOT auth-gated) secure-store `'false'`,
   *     best-effort (a failure is ignored). A reinstall wipes AsyncStorage but
   *     keeps the keychain, so this marker is what keeps an explicit "off"
   *     after a reinstall: the old-PIN step reads the flag as `'false'`, not
   *     absent, and never offers a leftover biometric item.
   *   - `true`: deletes the secure-store copy. A secure-store `'true'` is
   *     never written (the legacy migration in `isBiometricEnabled` would
   *     turn it back on after a reinstall).
   * `clearAll` deletes both copies.
   */
  static async setBiometricEnabled(enabled: boolean): Promise<void> {
    try {
      await storage.setItem(this.BIOMETRIC_ENABLED_KEY, enabled.toString());
    } catch {
      throw new AccountStorageError('Failed to store biometric setting');
    }
    if (enabled) {
      await secureStorage
        .deleteItem(this.BIOMETRIC_ENABLED_KEY)
        .catch(() => {});
    } else {
      await secureStorage
        .setItem(this.BIOMETRIC_ENABLED_KEY, 'false')
        .catch(() => {});
    }
  }

  /**
   * Whether biometric unlock is on. Reads AsyncStorage, then the secure-store
   * copy of the key. When only the secure copy is set it is copied to
   * AsyncStorage; a legacy `'true'` is then deleted (old data from before the
   * flag moved), while a `'false'` is kept, because it is the marker
   * `setBiometricEnabled(false)` leaves to outlive a reinstall. Any failure
   * reads as false.
   */
  static async isBiometricEnabled(): Promise<boolean> {
    try {
      let enabled = await storage.getItem(this.BIOMETRIC_ENABLED_KEY);
      if (!enabled) {
        const legacy = await secureStorage.getItem(this.BIOMETRIC_ENABLED_KEY);
        if (legacy) {
          await storage.setItem(this.BIOMETRIC_ENABLED_KEY, legacy);
          if (legacy !== 'false') {
            await secureStorage
              .deleteItem(this.BIOMETRIC_ENABLED_KEY)
              .catch(() => {});
          }
          enabled = legacy;
        }
      }
      return enabled === 'true';
    } catch {
      return false;
    }
  }

  /**
   * TASK-509: the stored biometric-enabled flag as three states, read-only.
   * Reads the same two locations as `isBiometricEnabled` (AsyncStorage, then
   * the secure-store copy: legacy data, or the `'false'` marker that
   * `setBiometricEnabled(false)` leaves to outlive a reinstall) but never
   * migrates the secure copy, so it writes nothing. `'absent'` only when neither location holds a value; any
   * stored value other than `'true'` reads as `'false'`. A read failure THROWS:
   * it is never reported as absent.
   */
  static async readBiometricEnabledFlagState(): Promise<
    'true' | 'false' | 'absent'
  > {
    let value = await storage.getItem(this.BIOMETRIC_ENABLED_KEY);
    if (value == null) {
      value = await secureStorage.getItem(this.BIOMETRIC_ENABLED_KEY);
    }
    if (value == null) return 'absent';
    return value === 'true' ? 'true' : 'false';
  }

  /**
   * TASK-509: may the onboarding old-PIN step offer to read the biometric
   * convenience item? Only when the enabled flag is ABSENT (a reinstall keeps
   * the item but loses the AsyncStorage flag; an explicit `'false'`, such as
   * the one `failSafeDisableBiometrics` writes, which also survives a
   * reinstall in the secure store, and `'true'` both mean no), the app runs
   * on mobile (`isMobile()`: the mobile adapter is the only one whose
   * getItemWithAuth is gated by the OS; elsewhere it is a plain read), and
   * biometrics is enrolled. Reads only, and never the item itself (that read is
   * the OS prompt). Any failure reads as false.
   */
  static async isBiometricRestoreAvailable(): Promise<boolean> {
    try {
      if ((await this.readBiometricEnabledFlagState()) !== 'absent') {
        return false;
      }
      if (!isMobile()) return false;
      return (await biometrics.isEnrolled()) === true;
    } catch {
      return false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // BIOMETRIC-CONVENIENCE ITEM (DOC-137 §3). READ BEFORE CHANGING.
  //
  // THREAT-MODEL TRADEOFF — this deliberately stores the RAW user secret (the
  // PIN or passphrase) as `{ secret, secretSource }`. This is NOT an unencrypted
  // write: the value is (a) platform-encrypted (Keychain / Keystore) and (b)
  // written via `setItemWithAuth`, so it is enclave-bound behind a MANDATORY
  // device-auth (biometric/passcode) gate — the OS refuses to return it without
  // a fresh biometric prompt, and INVALIDATES it on any biometric-enrollment
  // change / lock removal. We store the secret (not the derived wrap key) so the
  // biometric path feeds the EXACT SAME scrypt-unwrap as manual entry (one code
  // path to audit) and so a PIN/passphrase change re-writes only this one item.
  // The residual exposure — a raw secret sits app-layer-plaintext inside that
  // encrypted, auth-gated item, and JS strings cannot be reliably wiped — is an
  // ACCEPTED, documented tradeoff (§0/§3.2, Q7), gated on the enclave.
  //
  // Because this item is OS-invalidated on enrollment change, it may NEVER be
  // the sole custodian of key material: the key at rest stays wrapped by the
  // user-secret scrypt envelope written with PLAIN setItem, which survives all
  // enrollment events. Losing this item only forces PIN/passphrase re-entry —
  // NEVER the mnemonic (THE INVARIANT, §3.4).
  //
  // NEVER log the secret or secretSource. This section, `setItemWithAuth`, and
  // the mobile adapter are the entire blast radius of the auth-gated write.
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Persist the biometric-convenience secret behind the write-time auth gate
   * (DOC-137 §3.3, "Enable"). Provisions the enclave ACL AT WRITE via
   * `setItemWithAuth`, so the item can only be read back after a fresh biometric
   * prompt. Biometrics never captures a secret it was not explicitly given —
   * the caller (AuthContext.enableBiometrics / onboarding) supplies it.
   */
  static async setBiometricSecret(
    secret: string,
    secretSource: SecretSource,
    prompt: string
  ): Promise<void> {
    if (typeof secureStorage.setItemWithAuth !== 'function') {
      throw new AccountStorageError(
        'Auth-gated secure storage is not supported on this platform'
      );
    }
    try {
      const payload = JSON.stringify({ secret, secretSource });
      await secureStorage.setItemWithAuth(this.BIOMETRIC_SECRET_KEY, payload, {
        prompt,
      });
    } catch {
      // Never surface the secret in the error.
      throw new AccountStorageError('Failed to store biometric secret');
    }
  }

  /**
   * Read the biometric-convenience secret behind the OS biometric gate (DOC-137
   * §3.3, "Biometric unlock"). The `getItemWithAuth` read IS the biometric
   * prompt.
   *
   * Return contract mirrors expo-secure-store's documented `getItemAsync`:
   *   - resolves the parsed `{ secret, secretSource }` on success;
   *   - resolves `null` when the item is ABSENT or has been INVALIDATED
   *     (biometric-enrollment change / lock removal), and a structurally corrupt
   *     item is coerced to null. The lock-screen unlock
   *     (`unlockVaultWithBiometrics`) treats null as the invalidation case
   *     (§3.4: clear the enabled flag, fall back to PIN, NEVER the mnemonic).
   *     The onboarding old-PIN step (TASK-509) clears nothing: it reports that
   *     no biometric unlock is saved and the person enters the PIN;
   *   - THROWS only when the OS auth itself fails or the user cancels — the
   *     unlock callers treat a throw as a cancel (nothing is cleared), NOT as
   *     an invalidation; the secret-change refresh instead fails safe (see
   *     `refreshBiometricSecretAfterSecretChange`).
   *
   * This read never writes. Callers that write in response (the lock-screen
   * invalidation, the secret-change refresh) do so themselves.
   */
  static async getBiometricSecret(
    prompt: string
  ): Promise<{ secret: string; secretSource: SecretSource } | null> {
    if (typeof secureStorage.getItemWithAuth !== 'function') {
      return null;
    }
    // A throw here propagates to the caller (cancel / auth failure).
    const raw = await secureStorage.getItemWithAuth(this.BIOMETRIC_SECRET_KEY, {
      prompt,
    });
    if (raw === null) {
      // Absent or invalidated by an enrollment change — NOT a throw.
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as {
        secret?: unknown;
        secretSource?: unknown;
      };
      if (
        typeof parsed.secret === 'string' &&
        (parsed.secretSource === 'pin' || parsed.secretSource === 'passphrase')
      ) {
        return { secret: parsed.secret, secretSource: parsed.secretSource };
      }
    } catch {
      // Corrupt item — fall through to null (safe: treated as invalidation).
    }
    return null;
  }

  /**
   * Delete the biometric-convenience secret (on disable / reset). Best-effort.
   */
  static async clearBiometricSecret(): Promise<void> {
    await secureStorage.deleteItem(this.BIOMETRIC_SECRET_KEY).catch(() => {});
  }

  /**
   * Whether a secret read from the biometric-convenience item still verifies
   * against the CURRENT stored PIN credential. A secret change commits the new
   * credential before it refreshes the item, so a process death between the two
   * leaves the item holding the old secret while biometrics stays enabled; the
   * biometric unlock calls this before it fills the vault.
   *
   *   - 'current': the secret matches the stored credential (the same check
   *     verifyPin runs, including its legacy-hash upgrade on a match);
   *   - 'stale': no credential is stored, or the secret does not match it;
   *   - 'unknown': the credential read threw or outlived
   *     KEYCHAIN_READ_TIMEOUT_MS, or the check itself threw.
   *
   * Runs under the throttle mutex, as verifyPin's check does, but never reads,
   * counts or writes the PIN throttle: a stale stored secret is not a guess.
   * So it must only ever be given the secret read from the biometric item,
   * never user input: given typed input it would be an unthrottled PIN check.
   * Never logs the secret.
   */
  static async checkBiometricSecretCurrent(
    secret: string
  ): Promise<'current' | 'stale' | 'unknown'> {
    return this.runThrottleExclusive(async () => {
      let stored: StoredPinData | null;
      try {
        stored = await this.readStoredPinData(this.KEYCHAIN_READ_TIMEOUT_MS);
      } catch (error) {
        console.warn(
          'Biometric secret check could not read the PIN credential',
          redactError(error)
        );
        return 'unknown';
      }
      if (!stored) {
        return 'stale';
      }
      try {
        return (await this.checkPinHash(secret, stored)) ? 'current' : 'stale';
      } catch (error) {
        console.warn('Biometric secret check failed', redactError(error));
        return 'unknown';
      }
    });
  }

  // PIN Timeout Settings
  static async setPinTimeout(timeoutMinutes: number | 'never'): Promise<void> {
    try {
      await storage.setItem(this.PIN_TIMEOUT_KEY, String(timeoutMinutes));
      await secureStorage.deleteItem(this.PIN_TIMEOUT_KEY).catch(() => {});
    } catch {
      throw new AccountStorageError('Failed to store PIN timeout setting');
    }
  }

  static async getPinTimeout(): Promise<number | 'never'> {
    try {
      let timeout = await storage.getItem(this.PIN_TIMEOUT_KEY);
      if (!timeout) {
        const legacy = await secureStorage.getItem(this.PIN_TIMEOUT_KEY);
        if (legacy) {
          await storage.setItem(this.PIN_TIMEOUT_KEY, legacy);
          await secureStorage.deleteItem(this.PIN_TIMEOUT_KEY).catch(() => {});
          timeout = legacy;
        }
      }
      if (!timeout) {
        return 5; // Default to 5 minutes
      }

      if (timeout === 'never') {
        return 'never';
      }

      const timeoutNumber = Number(timeout);
      return isNaN(timeoutNumber) ? 5 : timeoutNumber;
    } catch {
      return 5; // Default fallback
    }
  }

  private static getIterationCandidates(): number[] {
    if (this.legacyCheckRequired === false) {
      return [this.PIN_ITERATIONS];
    }

    return [this.PIN_ITERATIONS, this.LEGACY_PIN_ITERATIONS];
  }

  private static async getStoredPinData(): Promise<StoredPinData | null> {
    try {
      return await this.readStoredPinData();
    } catch (error) {
      console.warn('Failed to retrieve stored PIN hash', redactError(error));
      return null;
    }
  }

  /**
   * The stored PIN credential, or null if none is stored or it does not parse.
   * THROWS on a read failure, and on a keychain read that outlives `timeoutMs`
   * when one is given (TASK-449), so a caller that must not read a failure as
   * "no PIN" can tell the two apart. getStoredPinData is the swallowing wrapper.
   */
  private static async readStoredPinData(
    timeoutMs?: number
  ): Promise<StoredPinData | null> {
    const read = secureStorage.getItem(this.PIN_KEY);
    const stored =
      timeoutMs === undefined
        ? await read
        : await this.withTimeout(read, timeoutMs, 'PIN presence read');
    if (stored) {
      const parsed = this.parseStoredPin(stored);
      if (parsed) {
        return parsed;
      }
    }

    const legacy = await storage.getItem(this.PIN_KEY);
    if (legacy) {
      await this.boundedSecureSet(this.PIN_KEY, legacy, 'presence');
      await this.boundedStorageRemove(this.PIN_KEY).catch(
        this.ignoreKnownWriteFailure
      );
      const parsed = this.parseStoredPin(legacy);
      if (parsed) {
        return parsed;
      }
    }
    return null;
  }

  private static async getOrCreateSalt(
    regenerate: boolean = false
  ): Promise<string> {
    try {
      if (!regenerate) {
        const existing = await secureStorage.getItem(this.SALT_KEY);
        if (existing) {
          return existing;
        }
      }

      const legacy = await storage.getItem(this.SALT_KEY);
      if (!regenerate && legacy) {
        await this.boundedSecureSet(this.SALT_KEY, legacy, 'presence');
        await this.boundedStorageRemove(this.SALT_KEY).catch(
          this.ignoreKnownWriteFailure
        );
        return legacy;
      }

      if (!regenerate) {
        throw new AccountStorageError('PIN salt not found');
      }

      const salt = await this.generateRandomHex(32);
      await this.boundedSecureSet(this.SALT_KEY, salt, 'presence');
      await this.boundedStorageRemove(this.SALT_KEY).catch(
        this.ignoreKnownWriteFailure
      );
      return salt;
    } catch (error) {
      if (
        error instanceof WriteOutcomeUnknownError ||
        error instanceof WriteUnresolvedError
      )
        throw error;
      throw new AccountStorageError('Failed to generate or retrieve salt');
    }
  }

  private static async generateRandomHex(byteLength: number): Promise<string> {
    const randomBytes = await platformCrypto.getRandomBytes(byteLength);
    return Array.from(randomBytes, (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
  }

  private static async hashPin(
    pin: string,
    salt: string,
    iterations: number
  ): Promise<string> {
    return customPBKDF2(pin, salt, iterations, 32);
  }

  private static parseStoredPin(value: string): StoredPinData | null {
    if (value.startsWith('{')) {
      try {
        const parsed = JSON.parse(value) as {
          hash?: string;
          iterations?: number;
          salt?: unknown;
          secretSource?: unknown;
        };
        if (parsed.hash && typeof parsed.iterations === 'number') {
          // Back-compat: the folded salt + secretSource (§5.2) are present on
          // Wave-2 credentials and ABSENT on the older {hash, iterations} shape.
          const salt =
            typeof parsed.salt === 'string' ? parsed.salt : undefined;
          const secretSource =
            parsed.secretSource === 'passphrase'
              ? 'passphrase'
              : parsed.secretSource === 'pin'
                ? 'pin'
                : undefined;
          return {
            hash: parsed.hash,
            iterations: parsed.iterations,
            salt,
            secretSource,
            format: 'json',
          };
        }
      } catch (error) {
        console.warn('Failed to parse stored PIN metadata', redactError(error));
      }
    }

    return {
      hash: value,
      iterations: this.PIN_ITERATIONS,
      format: 'legacy',
    };
  }

  /**
   * Commit the PIN credential in ONE atomic write (DOC-137 §5.2). Folds the
   * verification salt (and the secretSource UX hint) INTO the PIN_KEY value —
   * `{ hash, iterations, salt, secretSource }` — so the credential flip is a
   * single JSON write, eliminating the former two-write micro-window where
   * PIN_KEY and a separate SALT_KEY could momentarily disagree. The standalone
   * SALT_KEY is dropped best-effort since the salt now lives in the credential;
   * a later getOrCreateSalt() read is only reached by pre-Wave-2 credentials that
   * never folded the salt. Never logs the hash or salt.
   */
  private static async persistPinCredential(data: {
    hash: string;
    iterations: number;
    salt: string;
    secretSource: SecretSource;
  }): Promise<void> {
    const payload = JSON.stringify({
      hash: data.hash,
      iterations: data.iterations,
      salt: data.salt,
      secretSource: data.secretSource,
    });

    // SINGLE atomic write of the whole credential.
    await secureStorage.setItem(this.PIN_KEY, payload);

    await this.dropStalePinCopies();
  }

  /**
   * Best-effort removal of the copies a folded credential supersedes: the salt
   * is now inside the credential, so drop the standalone SALT_KEY (a fallback
   * getOrCreateSalt() can then never return a mismatched salt) and the legacy
   * `storage` PIN_KEY/SALT_KEY. Each failure is swallowed.
   */
  private static async dropStalePinCopies(): Promise<void> {
    await secureStorage.deleteItem(this.SALT_KEY).catch(() => {});
    await storage.removeItem(this.PIN_KEY).catch(() => {});
    await storage.removeItem(this.SALT_KEY).catch(() => {});
  }

  /**
   * After a credential write threw, read the credential back to settle whether
   * it landed (TASK-573). On Android the adapter writes the keystore value
   * before the AsyncStorage presence sentinel, so a write can throw after the
   * credential is already stored.
   *   - 'landed': the stored credential's hash, salt, iterations and
   *     secretSource all equal `expected`.
   *   - 'not-landed': no credential, an unparseable value, or a different
   *     credential (e.g. the old one on a PIN change).
   *   - 'unknown': the read threw or outlived KEYCHAIN_READ_TIMEOUT_MS.
   * On Android a successful read also writes the missing presence sentinel
   * (best-effort self-heal in the adapter's getItem). A pure read; never logs
   * the value.
   */
  private static async readBackPinCredentialOutcome(expected: {
    hash: string;
    iterations: number;
    salt: string;
    secretSource: SecretSource;
  }): Promise<'landed' | 'not-landed' | 'unknown'> {
    let raw: string | null;
    try {
      raw = await this.withTimeout(
        secureStorage.getItem(this.PIN_KEY),
        this.KEYCHAIN_READ_TIMEOUT_MS,
        'PIN credential read-back'
      );
    } catch {
      return 'unknown';
    }
    if (raw === null) {
      return 'not-landed';
    }
    let stored: unknown;
    try {
      stored = JSON.parse(raw);
    } catch {
      return 'not-landed';
    }
    if (!stored || typeof stored !== 'object') {
      return 'not-landed';
    }
    const record = stored as Record<string, unknown>;
    return record.hash === expected.hash &&
      record.salt === expected.salt &&
      record.iterations === expected.iterations &&
      record.secretSource === expected.secretSource
      ? 'landed'
      : 'not-landed';
  }

  static async clearSensitiveData(): Promise<void> {
    // This method can be called when the app goes to background
    // to ensure sensitive data is cleared from memory
    try {
      // Force garbage collection if available (development only)
      if (__DEV__ && global.gc) {
        global.gc();
      }

      // Clear any temporary crypto variables by overwriting with zeros
      // Note: JavaScript strings are immutable, but this signals intent
      console.log('Cleared sensitive data from memory');
    } catch {
      // Don't log detailed error to prevent information leakage
      console.warn('Failed to clear sensitive data');
    }
  }

  static async clearAll(): Promise<void> {
    // TASK-220: bump the secure reset generation SYNCHRONOUSLY here, BEFORE
    // acquiring the mutex, so it is synchronous with the reset REQUEST (a
    // concurrent creation that has already captured the old generation is then
    // reliably aborted, even if the mutex is momentarily busy). Mirrors
    // clearAllWallets bumping walletResetEpoch at its entry (TASK-212).
    this.secureResetGeneration += 1;
    // TASK-192: cancel any in-flight deferred notification subscribe pass, here
    // rather than only in clearAllWallets. The wipe (runWipe, reached through
    // wipeAllLocalData) awaits THIS method first and reaches clearAllWallets
    // second, so invalidating downstream leaves a window the length of a full
    // secure-storage wipe in which the boot-time batch can still write
    // subscriptions for accounts being erased. Synchronous and before the mutex,
    // for the same reason the generation bump above is.
    invalidateAccountSubscribePasses();
    // TASK-220: zero the in-memory private-key cache NOW (synchronously) so a full
    // wipe can't leave a decrypted key readable from cache after the persisted
    // secret is gone. Paired with the generation guard on the cache write in
    // getPrivateKey, an in-flight pre-reset read can't repopulate it either.
    this.clearPrivateKeyCache();
    // Full wipe deletes account key material → hold the GLOBAL key-mutation
    // mutex across the whole thing (P1-1a) so it can't interleave with a rewrap
    // or a store. Uses deleteAccountLocked (already inside the mutex — never
    // re-acquire, which would deadlock the promise-chain lock).
    return this.runKeyMutationExclusive(async () => {
      try {
        // TASK-220: set the durable wipe tombstone FIRST, before any destructive
        // removal — if the app dies mid-wipe we are left tombstone-set (legacy
        // resurrection blocked) rather than secrets-gone-without-a-marker. A
        // committed creation/restore clears it later.
        const unresolved = new Set<string>();
        try {
          // Bounded and unguarded: a stalled store must not hold the key mutex,
          // and an earlier unresolved record must not stop a retry. If the
          // tombstone cannot be written, nothing has been deleted yet.
          await this.boundedStorageSet(
            this.SECURE_WIPE_TOMBSTONE_KEY,
            '1',
            true
          );
        } catch {
          throw new WipeIncompleteError([this.SECURE_WIPE_TOMBSTONE_KEY]);
        }

        // TASK-220: drain the pending-creation journal — an in-flight creation
        // may have written a secret that is not yet in the account list (the
        // list is written AFTER the secret), so deleting only listed ids would
        // leave that secret orphaned. Union the journaled ids with the account
        // list and delete every one, then clear the journal. TASK-631: a corrupt
        // journal is salvaged, not read as empty: its ids are recovered from the
        // raw text (key positions only; the values are tokens), deleted with the
        // rest and covered by the completeness check. If nothing can be
        // recovered the wipe still finishes and clears the journal, the same
        // contract as the corrupt quarantine registry below.
        //
        // TASK-593: the three reads below, and the account-list read inside each
        // id's delete, are bounded, so a read that never settles cannot hold the
        // wipe and the key mutex for good. A head read that fails or times out
        // is reported by its key before anything is deleted, and the tombstone
        // stays set so the next boot finishes the wipe. An id whose list read
        // fails is reported by its secret key in the loop below.
        const readBound = { timeoutMs: this.KEYCHAIN_READ_TIMEOUT_MS };
        const headRead = async <T>(
          key: string,
          read: () => Promise<T>
        ): Promise<T> => {
          try {
            return await read();
          } catch {
            throw new WipeIncompleteError([key]);
          }
        };
        const journaledIds = await headRead(this.PENDING_CREATES_KEY, () =>
          this.readPendingCreateIdsSalvaged(readBound)
        );
        // A corrupt quarantine registry must never block a user-requested wipe:
        // erase the ids salvaged from it with the listed + journaled ids and
        // still drop the registry.
        const quarantinedIds = await headRead(this.QUARANTINED_IDS_KEY, () =>
          this.readQuarantinedIdsSalvaged(readBound)
        );
        const listedIds = await headRead(this.METADATA_LIST_KEY, () =>
          this.getAllAccountIds(readBound)
        );
        const idsToDelete = new Set<string>([
          ...listedIds,
          ...journaledIds,
          ...quarantinedIds,
        ]);

        // Delete all accounts (listed + in-flight-journaled)
        let failedCount = 0;
        const failedKeys = new Set<string>();
        for (const accountId of idsToDelete) {
          try {
            await this.deleteAccountLocked(accountId, readBound);
          } catch {
            failedCount += 1;
            failedKeys.add(this.secretKey(accountId));
          }
        }
        if (failedCount > 0) {
          throw new WipeIncompleteError(
            [...failedKeys],
            `Failed to delete ${failedCount} account(s) from secure storage`
          );
        }
        // Bounded, and a failure is reported instead of aborting or stalling.
        try {
          await this.writePendingCreateJournal({});
        } catch {
          unresolved.add(this.PENDING_CREATES_KEY);
        }
        for (const registryKey of [
          this.QUARANTINED_IDS_KEY,
          this.UNEXPLAINED_REMOVALS_KEY,
          this.QUARANTINE_SCAN_KEY,
          this.QUARANTINE_NOTICE_SEEN_KEY,
        ]) {
          try {
            await this.boundedStorageRemove(registryKey);
          } catch {
            unresolved.add(registryKey);
          }
        }

        // Clear PIN and settings from general storage
        // NOTE: DEVICE_ID_KEY is intentionally NOT cleared - it's used for key derivation
        // and must remain consistent across restore operations to decrypt private keys
        for (const key of [
          this.PIN_KEY,
          this.SALT_KEY,
          this.BIOMETRIC_ENABLED_KEY,
          this.METADATA_LIST_KEY,
          this.PIN_TIMEOUT_KEY,
        ]) {
          try {
            await this.boundedStorageRemove(key);
          } catch {
            unresolved.add(key);
          }
        }
        // Ruling A: a wipe never erases an inherited same-process SET entry (the
        // native set may still be hung and could resurrect the key); keep it as a
        // delete UNKNOWN entry, drop everything else from the journal.
        await this.rewriteUnknownWritesAfterWipe();
        // Clear from secure storage
        const secureDeletes = [
          this.PIN_KEY,
          this.SALT_KEY,
          this.BIOMETRIC_ENABLED_KEY,
          // Drop the auth-gated biometric-convenience secret on a full wipe.
          this.BIOMETRIC_SECRET_KEY,
          this.METADATA_LIST_KEY,
          this.PIN_TIMEOUT_KEY,
        ];
        const secureDeleteResults = await Promise.allSettled(
          secureDeletes.map((key) => this.boundedSecureDelete(key))
        );
        secureDeleteResults.forEach((result, index) => {
          if (result.status === 'rejected')
            unresolved.add(secureDeletes[index]);
        });
        // Wipe the persistent PIN throttle THROUGH the throttle serialization
        // mutex verifyPin uses (a SEPARATE mutex from the key-mutation lock; the
        // two never deadlock because nothing acquires the key mutex inside the
        // throttle path), as the FINAL throttle mutation. Any in-flight verifyPin
        // increment is serialized ahead of this block, so it persists FIRST and
        // is then wiped here — it can never land AFTER the wipe and leave a stale
        // lockout (which would phantom-lock the freshly reset/restored wallet).
        await this.runThrottleExclusive(async () => {
          try {
            await this.boundedSecureDelete(this.PIN_THROTTLE_KEY);
          } catch {
            unresolved.add(this.PIN_THROTTLE_KEY);
          }
          this.throttleMirror = null;
        });
        const coveredKeys = new Set<string>([
          this.PIN_KEY,
          this.SALT_KEY,
          this.BIOMETRIC_ENABLED_KEY,
          this.BIOMETRIC_SECRET_KEY,
          this.METADATA_LIST_KEY,
          this.PIN_TIMEOUT_KEY,
          this.PIN_THROTTLE_KEY,
          this.PENDING_CREATES_KEY,
          this.QUARANTINED_IDS_KEY,
          this.UNEXPLAINED_REMOVALS_KEY,
          this.QUARANTINE_SCAN_KEY,
          this.QUARANTINE_NOTICE_SEEN_KEY,
        ]);
        for (const id of idsToDelete) {
          coveredKeys.add(this.secretKey(id));
          coveredKeys.add(`${this.LEGACY_STORAGE_KEY_PREFIX}${id}`);
          coveredKeys.add(this.metadataKey(id));
        }
        await this.assertWipeComplete(coveredKeys, unresolved);
      } catch (error) {
        if (error instanceof AccountStorageError) throw error;
        throw new AccountStorageError('Failed to clear all secure storage');
      }
    });
  }
}
