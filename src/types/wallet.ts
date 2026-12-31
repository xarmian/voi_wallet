import { NetworkId } from './network';

// Account Types
export enum AccountType {
  STANDARD = 'standard', // Full control with private key
  WATCH = 'watch', // Read-only monitoring
  REKEYED = 'rekeyed', // Delegated signing authority
  LEDGER = 'ledger', // Controlled by Ledger hardware device
  REMOTE_SIGNER = 'remote_signer', // Air-gapped signing via QR codes
  FALCON = 'falcon', // Post-quantum (Falcon-1024) key held on this device
}

/**
 * TASK-478: whether an account of this type can sign with a key stored in its
 * own slot on this device. A watch account has no key, a Ledger account's key
 * stays on the device, and a remote signer's key stays on the air-gapped
 * signer, so none of them ever uses a stored key, whatever its slot holds.
 */
export function accountTypeHoldsOwnKey(type: AccountType): boolean {
  return (
    type !== AccountType.WATCH &&
    type !== AccountType.LEDGER &&
    type !== AccountType.REMOTE_SIGNER
  );
}

// Base Account Metadata Interface
export interface BaseAccountMetadata {
  id: string; // Unique account identifier
  address: string; // Algorand address
  publicKey: string; // Public key in hex format
  type: AccountType; // Account type
  label?: string; // User-defined label
  color?: string; // UI color identifier
  isHidden: boolean; // Whether account is hidden in UI
  createdAt: string; // Creation timestamp
  importedAt?: string; // Import timestamp (for imported accounts)
  lastUsed: string; // Last activity timestamp
  avatarUrl?: string; // Envoi avatar only. Other networks' avatars are not persisted.
  avatarUpdatedAt?: string; // Last refresh of the persisted Envoi avatar
}

/** Per-account backup metadata shared by STANDARD, REKEYED and FALCON records. */
export interface BackupMetadata {
  /**
   * LEGACY. Despite the historical name this means "a mnemonic was supplied for
   * this account", NOT "the user proved they have it" — `importStandardAccount`
   * assigns `!!request.mnemonic`. Semantics are deliberately left untouched
   * (DR-10); nothing in the app reads it today. Use `backupVerified` for any
   * "is this account safely backed up?" decision.
   */
  hasBackup?: boolean;
  /**
   * TASK-45 / DR-10 / DR-11, amended by TASK-556 — whether the user has
   * demonstrably shown they hold this account's recovery phrase.
   *
   * - `true` on quiz success or for a phrase typed in on this device (they
   *   could only type it by holding it). A pasted or autofilled phrase, a QR
   *   scan, a private key, a restore-from-backup, and creation without the
   *   quiz (including the "Skip for now" escape) all leave it `false`. Import
   *   flows that set it derive it with `backupVerifiedAtImport()`; flows that
   *   never verify write `false` or omit it. After import, only passing the
   *   verification quiz (RecoveryPhraseScreen) sets it true.
   * - Pre-existing accounts (persisted before this field existed) migrate to
   *   `false`; it is NOT derived from `hasBackup`, which means something else.
   * - Deliberately EXCLUDED from the encrypted backup format: verification is a
   *   property of this device's user, not of the backup payload.
   *
   * Read it through `isBackupVerified()` so a legacy record that has not yet
   * been through the read-time migration can never be treated as verified.
   * Each account owns these fields; an auth account grants no verification.
   */
  backupVerified?: boolean;
  backupCreatedAt?: string; // Backup creation timestamp
}

// Standard Account (with private key)
export interface StandardAccountMetadata
  extends BaseAccountMetadata, BackupMetadata {
  type: AccountType.STANDARD;
  mnemonic: string; // 25-word recovery phrase
  derivationPath?: string; // HD derivation path if applicable
}

// Watch Account (read-only)
export interface WatchAccountMetadata extends BaseAccountMetadata {
  type: AccountType.WATCH;
  source?: string; // Source of the watch account
  notes?: string; // User notes about this account
}

// Rekeyed Account (delegated signing)
export interface RekeyedAccountMetadata
  extends BaseAccountMetadata, BackupMetadata {
  type: AccountType.REKEYED;
  authAddress: string; // Address that has signing authority
  rekeyedAt?: string; // When the account was rekeyed
  originalOwner?: boolean; // Whether this wallet was the original owner
  canSign: boolean; // Whether we have the signing key for the auth address
  rekeyedFrom?: string; // Original account address if we rekeyed it
  notes?: string; // User notes about this account
}

/**
 * A post-quantum account: its key is a Falcon-1024 key derived from 32 bytes
 * of entropy (the same entropy a 25-word phrase encodes), and its secret slot
 * holds exactly those 32 bytes. `publicKey` is the hex of the 32 address bytes,
 * as for watch accounts; the Falcon public key itself is stored separately,
 * as `falconPublicKey`, and only for the salt scan to read.
 * `salt` is the canonical salt the address was derived with.
 */
export interface FalconAccountMetadata
  extends BaseAccountMetadata, BackupMetadata {
  type: AccountType.FALCON;
  scheme: 'f1';
  salt: number;
  /** The account whose phrase this key was derived from, when it was. */
  derivedFrom?: { accountId: string; address: string };
  /**
   * Rekeys to this key that were signed and may have been sent, but are not
   * known to have settled. While one is here the record can't be deleted.
   * Device state only: never written to a backup file.
   */
  pendingUpgrades?: PendingUpgrade[];
  /** The last restore-time scan of this key's non-canonical salts. */
  saltScan?: FalconSaltScanSummary;
  /**
   * Lowercase hex of the Falcon-1024 public key (public). Written only from a
   * deriveFalcon result whose address check has just passed, never from a
   * backup file or a metadata update; never written to a backup file. Every
   * reader goes through storedFalconPublicKey (falconKeys.ts), which hands it
   * out only when it derives this record's address and salt. Nothing signs
   * with it or derives a secret from it. Older records have none.
   */
  falconPublicKey?: string;
}

/**
 * A rekey of `sourceAddress` to a post-quantum key, written before it is
 * submitted and cleared once it has landed or can no longer land.
 * `lastValid` is the transaction's last valid round, a bigint as a decimal
 * string.
 */
export interface PendingUpgrade {
  sourceAddress: string;
  networkId: NetworkId;
  txId: string;
  lastValid: string;
}

/**
 * The outcome of a restore-time scan of a post-quantum key's non-canonical
 * salts. `completedAt` (epoch ms) is set only for a complete scan.
 */
export interface FalconSaltScanSummary {
  completedAt?: number;
  status: 'complete' | 'incomplete' | 'cancelled';
  hitCount: number;
  durationMs: number;
  /**
   * Background re-runs started since the last restore-time scan (that scan
   * writes none, which resets it). Each is counted before its lookups start;
   * a record is not re-run once it reaches 3.
   */
  rescans?: number;
}

// Ledger Account (hardware-controlled)
export interface LedgerAccountMetadata extends BaseAccountMetadata {
  type: AccountType.LEDGER;
  deviceId: string; // Unique Ledger device identifier
  derivationIndex: number; // Account derivation index on device
  derivationPath: string; // BIP-44 derivation path
  deviceName?: string; // User-friendly device alias
  lastDeviceConnection?: string; // Last successful device connection timestamp
}

/**
 * Pairing authentication level for a remote signer account.
 *
 * - `'v2-signed'`   — the account was imported from an authenticated (v2)
 *   pairing whose set-bound Ed25519 self-signature verified.
 * - `'v1-unsigned'` — legacy / unauthenticated pairing (no verified signature).
 *   This is ALSO the conservative default for any record where the field is
 *   missing (legacy metadata) — always read it as `authLevel ?? 'v1-unsigned'`.
 */
export type RemoteSignerAuthLevel = 'v1-unsigned' | 'v2-signed';

/**
 * Resolve a possibly-missing pairing auth level to a concrete value, defaulting
 * conservatively to 'v1-unsigned'. Use this at EVERY read of a persisted
 * `authLevel` (legacy records predate the field). Centralised so the default is
 * single-sourced and unit-testable.
 */
export function withDefaultAuthLevel(
  level?: RemoteSignerAuthLevel
): RemoteSignerAuthLevel {
  return level ?? 'v1-unsigned';
}

// Remote Signer Account (air-gapped QR-based signing)
export interface RemoteSignerAccountMetadata extends BaseAccountMetadata {
  type: AccountType.REMOTE_SIGNER;
  signerDeviceId: string; // Unique identifier of the signer device
  signerDeviceName?: string; // User-friendly device name (e.g., "My Cold Storage Phone")
  pairedAt: string; // ISO timestamp when account was paired
  lastSigningActivity?: string; // Last time a transaction was signed
  /**
   * Pairing authentication level. Optional for backward compatibility with
   * records written before this field existed; treat a missing value as
   * 'v1-unsigned' at EVERY read site (`authLevel ?? 'v1-unsigned'`).
   */
  authLevel?: RemoteSignerAuthLevel;
}

/** Local custody evidence; pending/failed strict probes remain unresolved. */
export type KeyHolding = 'present' | 'absent' | 'unresolved';
type BackupAccount = Pick<AccountMetadata, 'type'> &
  BackupMetadata & { originalOwner?: boolean };

/**
 * Shared per-account classifier. Signer capability and auth membership grant nothing.
 * PROTECTIVE only: originalOwner counts as present without a read (TASK-419,
 * a keystore failure can read a present secret as null), but it can outlive
 * the key, so a gate that uses the key must probe instead (TASK-425 U4).
 */
export function classifyKeyHolding(
  account: BackupAccount | null | undefined,
  secretPresence: KeyHolding = 'unresolved'
): KeyHolding {
  if (!account) return 'absent';
  if (
    account.type === AccountType.STANDARD ||
    account.type === AccountType.FALCON
  )
    return 'present';
  if (account.type !== AccountType.REKEYED) return 'absent';
  return account.originalOwner === true ? 'present' : secretPresence;
}

/** Only a literal true on this account establishes backup verification. */
export function isBackupVerified(
  account: BackupAccount | null | undefined
): boolean {
  if (
    !account ||
    (account.type !== AccountType.STANDARD &&
      account.type !== AccountType.REKEYED &&
      account.type !== AccountType.FALCON)
  )
    return false;
  return account.backupVerified === true;
}

/**
 * How an account's phrase reached this device at import time (TASK-556).
 * - 'quiz': the app generated the phrase and offered the verification quiz.
 * - 'entered-phrase': the user typed the 25-word phrase in on this device
 *   (one keystroke per change, including a typed space then the next word in
 *   one field; a suggestion-chip tap counts as typing). Known limit: any paste
 *   that arrives as a single token with no whitespace (one word per field, or
 *   a comma-joined phrase that typed spaces then split) is indistinguishable
 *   from a keyboard suggestion and counts as typed.
 * - 'pasted': some change inserted more than one character at once and left a
 *   field holding several words (a clipboard paste or autofill); the phrase may
 *   only ever have lived in the clipboard.
 * - 'qr': a scanned secret (phrase or key); the user never typed it.
 * - 'private-key': a raw key; the user never saw a phrase.
 * - 'restore': restored from an encrypted backup.
 */
export type ImportVerificationSource =
  'quiz' | 'entered-phrase' | 'pasted' | 'qr' | 'private-key' | 'restore';

/**
 * TASK-556: the single import-time decision for `backupVerified`. The import
 * flows that can set the flag true (quiz creation and phrase entry) derive it
 * with this helper; flows that never verify (restore, QR, private key, plain
 * creation) write false or omit it. A generated phrase counts only once the
 * quiz is passed (literal `true`); a phrase typed in on this device counts
 * because the user holds it; everything else, a pasted phrase included, stays
 * false. The switch is exhaustive: a new source fails to compile, and an
 * unknown value at runtime returns false. The service still refuses
 * verification when no mnemonic was supplied.
 */
export function backupVerifiedAtImport(
  source: ImportVerificationSource,
  quizPassed?: boolean
): boolean {
  switch (source) {
    case 'quiz':
      return quizPassed === true;
    case 'entered-phrase':
      return true;
    case 'pasted':
    case 'qr':
    case 'private-key':
    case 'restore':
      return false;
    default: {
      const unhandled: never = source;
      void unhandled;
      return false;
    }
  }
}

/** Home policy: unresolved custody reminds; only confirmed delegation suppresses. */
export function needsBackupVerification(
  account: BackupAccount | null | undefined,
  keyHolding = classifyKeyHolding(account),
  delegatedEverywhere = false
): boolean {
  return (
    keyHolding !== 'absent' &&
    !isBackupVerified(account) &&
    !delegatedEverywhere
  );
}

// Union type for all account metadata types
export type AccountMetadata =
  | StandardAccountMetadata
  | WatchAccountMetadata
  | RekeyedAccountMetadata
  | LedgerAccountMetadata
  | RemoteSignerAccountMetadata
  | FalconAccountMetadata;

// Wallet Container
export interface Wallet {
  id: string; // Wallet instance identifier
  version: string; // Architecture version
  createdAt: string; // Wallet creation timestamp
  accounts: AccountMetadata[]; // All managed accounts
  activeAccountId: string; // Currently selected account
  settings: WalletSettings; // Wallet-level settings
}

// Wallet Settings
export interface WalletSettings {
  theme: 'light' | 'dark' | 'system';
  currency: string; // Display currency (USD, EUR, etc.)
  /**
   * Optional locale override for number formatting.
   * When null/undefined, system locale is used.
   */
  numberLocale?: string | null;
  hideSmallBalances: boolean; // Hide accounts with small balances
  requireBiometric: boolean; // Require biometric for transactions
  autoLock: number; // Auto-lock timeout in minutes
  notifications: NotificationSettings;
}

export interface NotificationSettings {
  transactionAlerts: boolean;
  priceAlerts: boolean;
  securityAlerts: boolean;
  pushNotifications: boolean;
}

// Legacy interfaces for backward compatibility
export interface WalletAccount {
  address: string;
  publicKey: Uint8Array;
  // privateKey removed - now handled by SecureKeyManager
  // Optional type for detecting account type (e.g., REMOTE_SIGNER, LEDGER)
  // Present when account is passed from AccountMetadata
  type?: AccountType;
}

export interface WalletInfo {
  account: WalletAccount;
  mnemonic: string;
}

export interface AccountBalance {
  address: string;
  amount: number | bigint;
  minBalance: number | bigint;
  assets: AssetBalance[];
  nativePrice?: number; // USD price per native token
  /**
   * Held assets missing from `assets` because their details are not known yet.
   * Set only above 0.
   */
  unresolvedAssets?: number;
  /**
   * The assets `unresolvedAssets` counts, with their base-unit amounts.
   * Balances saved by earlier versions have only the count.
   */
  unresolvedHoldings?: { assetId: number; amount: number | bigint }[];
  /**
   * The token service could not be read, so ARC-200 tokens the account may hold
   * are missing from `assets`. Set only when true.
   */
  tokensUnavailable?: boolean;
  rekeyInfo?: {
    isRekeyed: boolean;
    authAddress?: string;
    rekeyedAt?: number;
    /** The rekey lookup failed; isRekeyed:false is only a display fallback. */
    unavailable?: boolean;
  };
}

export type AssetVerificationTier =
  'trusted' | 'verified' | 'unverified' | 'suspicious';

export interface AssetBalance {
  assetId: number;
  amount: number | bigint;
  decimals: number;
  name?: string;
  unitName?: string;
  symbol?: string;
  imageUrl?: string;
  usdValue?: string;
  verified?: number;
  /** Pera's tier on networks with the assetMetadata capability. */
  verificationTier?: AssetVerificationTier;
  assetType?: 'arc200' | 'asa';
  contractId?: number;
}

/**
 * Immutable on-chain parameters for an ASA, used to resolve display decimals
 * for assets that aren't in the active account's holdings (e.g. in tx history).
 */
export interface AssetParams {
  decimals: number;
  name?: string;
  unitName?: string;
}

export interface TransactionInfo {
  id: string;
  innerPath?: string; // Position within the parent (e.g., "0.2"), whose id this row uses.
  from: string;
  to: string;
  amount: number | bigint;
  fee: number | bigint;
  timestamp: number;
  type:
    | 'payment'
    | 'asset-transfer'
    | 'asset-config'
    | 'application-call'
    | 'arc200-transfer';
  assetId?: number;
  applicationId?: number; // For application-call transactions
  note?: string;
  accountId?: string; // Which account this transaction belongs to
  confirmedRound?: number | bigint; // Block round when transaction was confirmed
  contractId?: number; // For ARC-200 transfers
  isArc200?: boolean; // Flag to identify ARC-200 transactions
}

// Account Creation and Management Types
export interface CreateAccountRequest {
  type: AccountType.STANDARD;
  label?: string;
  color?: string;
}

export interface CreateFalconAccountRequest {
  label?: string;
  color?: string;
}

/** Import a post-quantum account from the 25-word phrase that encodes it. */
export interface ImportFalconAccountRequest {
  mnemonic: string;
  label?: string;
  color?: string;
  /** As ImportAccountRequest.backupVerified: only a literal true counts. */
  backupVerified?: boolean;
}

export interface ImportAccountRequest {
  type: AccountType.STANDARD;
  mnemonic?: string;
  privateKey?: string;
  label?: string;
  color?: string;
  /**
   * TASK-45 / DR-11 — carrier for the add-account flow, which imports directly
   * instead of routing through SecuritySetup. True on quiz success for THIS
   * phrase or (TASK-556) when the user typed THIS phrase in on this device. A
   * pasted or autofilled phrase, a QR scan, a private key, a restore, and
   * creation without the quiz all stay false. Flows that set it derive it with
   * `backupVerifiedAtImport()`; flows that never verify write false or omit
   * it. Absent or false persists the account as un-backed-up (the safe
   * default).
   */
  backupVerified?: boolean;
}

export interface ImportLedgerAccountRequest {
  type: AccountType.LEDGER;
  deviceId: string;
  derivationIndex: number;
  derivationPath?: string;
  deviceName?: string;
  label?: string;
  color?: string;
}

export interface DetectLedgerAccountsRequest {
  deviceId?: string;
  startIndex?: number;
  count?: number;
  displayFirst?: boolean;
}

export interface LedgerAccountDiscoveryResult {
  derivationIndex: number;
  derivationPath: string;
  address: string;
  publicKey: string;
  existsInWallet: boolean;
  accountId?: string;
  accountLabel?: string;
}

export type LedgerTransportMedium = 'ble' | 'usb';

export interface LedgerSigningInfo {
  accountId: string;
  address: string;
  deviceId: string;
  deviceName?: string;
  derivationIndex: number;
  derivationPath: string;
  isDeviceConnected: boolean;
  isDeviceAvailable: boolean;
  requiresConnection: boolean;
  transportType?: LedgerTransportMedium;
  lastDeviceConnection?: string;
  /**
   * Address whose signature is attached to the on-device signing request. Equals
   * the Ledger account's own address; only affects the post-device `sgnr`
   * attachment used for rekeyed accounts. Optional because not every
   * `getLedgerSigningInfo` producer populates it (behavior-preserving default).
   */
  signerAddress?: string;
}

export interface AddWatchAccountRequest {
  type: AccountType.WATCH;
  address: string;
  label?: string;
  notes?: string;
}

export interface DetectRekeyedAccountRequest {
  type: AccountType.REKEYED;
  originalAddress: string;
  authAddress: string;
  label?: string;
  canSign?: boolean;
  rekeyedFrom?: string;
}

// Remote Signer Account Import Request
export interface ImportRemoteSignerAccountRequest {
  type: AccountType.REMOTE_SIGNER;
  address: string; // Account address from signer device
  publicKey: string; // Public key in hex format
  signerDeviceId: string; // Unique identifier of the signer device
  signerDeviceName?: string; // User-friendly device name
  label?: string; // User-defined label for the account
  color?: string; // UI color identifier
  /**
   * Pairing authentication level (from verifyPairing). Optional: when omitted
   * the account is persisted as the conservative 'v1-unsigned'. The import
   * screen wires this in a later task (TASK-144).
   */
  authLevel?: RemoteSignerAuthLevel;
}

// Account Error Types
export class AccountError extends Error {
  constructor(
    message: string,
    public code: string
  ) {
    super(message);
    this.name = 'AccountError';
  }
}

export class AccountNotFoundError extends AccountError {
  constructor(message: string = 'Account not found') {
    super(message, 'ACCOUNT_NOT_FOUND');
  }
}

export class AccountExistsError extends AccountError {
  constructor(message: string = 'Account already exists') {
    super(message, 'ACCOUNT_EXISTS');
  }
}

export class InvalidAddressError extends AccountError {
  constructor(message: string = 'Invalid address') {
    super(message, 'INVALID_ADDRESS');
  }
}

export class InvalidMnemonicError extends AccountError {
  constructor(message: string = 'Invalid mnemonic phrase') {
    super(message, 'INVALID_MNEMONIC');
  }
}

export class RekeyVerificationError extends AccountError {
  constructor(message: string = 'Cannot verify rekey relationship') {
    super(message, 'REKEY_VERIFICATION_FAILED');
  }
}

export class AccountStorageError extends AccountError {
  constructor(message: string = 'Account storage error') {
    super(message, 'ACCOUNT_STORAGE_ERROR');
  }
}

/**
 * An account's stored key could not be read, so a PIN change, a first PIN setup
 * or a PIN removal was refused before any write. `accountId` is for the caller
 * to name the account; the message carries no id and no stored text.
 */
export class AccountKeyUnreadableError extends AccountStorageError {
  constructor(readonly accountId: string) {
    super(
      "The key for one of your accounts couldn't be read, so nothing was changed. Restart the app and try again."
    );
    this.name = 'AccountKeyUnreadableError';
  }
}

/**
 * TASK-574: a PIN change whose credential write threw and whose read-back
 * could not say whether it landed (the read threw or timed out). The new secret
 * may be the live one. Distinct from a plain AccountStorageError so the caller
 * can lock the wallet and say so, rather than report a definite failure.
 * `cause` is the write error, kept for the caller only; the message carries no
 * secret material.
 */
export class PinChangeOutcomeUnknownError extends AccountStorageError {
  constructor(readonly cause: unknown) {
    super('PIN change outcome unknown');
    this.name = 'PinChangeOutcomeUnknownError';
  }
}

/**
 * TASK-478: a found-key restore whose wallet write committed, after which a
 * later step failed. The account is in the wallet; whether the found copy was
 * removed is not known. `cause` is the failure, kept for the caller only.
 */
export class FoundRestoreUnconfirmedError extends AccountStorageError {
  constructor(readonly cause: unknown) {
    super('The account was added, but the restore did not finish');
    this.name = 'FoundRestoreUnconfirmedError';
  }
}

export class WipeIncompleteError extends AccountStorageError {
  /** Storage key NAMES (and opaque account ids inside them) that are unresolved. Never values. */
  readonly keys: string[];

  constructor(keys: string[], message?: string) {
    const uniqueKeys = [...new Set(keys)].sort();
    super(
      message ??
        `Wipe incomplete: ${uniqueKeys.length} item(s) unresolved. Restart and try again.`
    );
    this.name = 'WipeIncompleteError';
    this.keys = uniqueKeys;
  }
}

/** TASK-597: every key and storage step was confirmed and the request was cleared; only the named library caches are left. */
export class WipeCachesIncompleteError extends WipeIncompleteError {
  constructor(keys: string[], message?: string) {
    super(keys, message);
    this.name = 'WipeCachesIncompleteError';
  }
}

/**
 * TASK-424: a deletion's caller-stated expectation (identity, type, or no own
 * key) no longer holds for the stored account, so nothing was deleted.
 */
export class AccountDeletionPreconditionError extends AccountError {
  constructor(
    message: string = 'This account changed before it could be deleted. Please start again.'
  ) {
    super(message, 'ACCOUNT_DELETION_PRECONDITION');
    this.name = 'AccountDeletionPreconditionError';
  }
}

/** TASK-424: what a caller checked before asking to delete an account. */
export interface AccountDeletionExpectation {
  address: string;
  type: AccountType;
  /** True when the caller confirmed the deletion as an account with no key. */
  keyless: boolean;
  /**
   * The id of the other entry with this address that the person was told
   * stays, with its key. When set, the delete runs only if that entry still
   * holds the key, and never falls back to the plain delete.
   */
  keptCopyId?: string;
}

/**
 * Another entry with this address may still hold its key, so an action that
 * must leave no key on this phone was refused before anything was deleted.
 */
export class AccountCopyExistsError extends AccountError {
  constructor(
    message: string = "This account is in your wallet twice. Remove one copy in Settings first, so its key doesn't stay on this phone."
  ) {
    super(message, 'ACCOUNT_COPY_EXISTS');
    this.name = 'AccountCopyExistsError';
  }
}

export class AccountRetrievalError extends AccountError {
  constructor(message: string = 'Account retrieval error') {
    super(message, 'ACCOUNT_RETRIEVAL_ERROR');
  }
}

export class AccountCreationError extends AccountError {
  constructor(message: string = 'Account creation error') {
    super(message, 'ACCOUNT_CREATION_ERROR');
  }
}

/**
 * TASK-220: a full reset/wipe raced an in-flight account creation/import/restore.
 * The reset wins (DR-2): the creation is aborted and any just-written secret is
 * rolled back so neither the secure key store nor the wallet metadata is left
 * holding a half-created account. Surfaced to the UI as "wallet was reset —
 * creation cancelled, try again."
 */
export class ResetRacedError extends AccountError {
  constructor(
    message: string = 'A wallet reset occurred while creating this account'
  ) {
    super(message, 'RESET_RACED');
    this.name = 'ResetRacedError';
  }
}

/**
 * TASK-220: a second creation/restore attempt targeted an accountId that already
 * has an uncommitted pending-creation entry (ownership collision — e.g. two
 * concurrent restores of the same backup). Rejected at the secret-write boundary
 * so an earlier attempt's rollback can never delete a later attempt's secret.
 */
export class DuplicatePendingCreateError extends AccountError {
  constructor(
    message: string = 'Another creation for this account is already in progress'
  ) {
    super(message, 'DUPLICATE_PENDING_CREATE');
    this.name = 'DuplicatePendingCreateError';
  }
}

export class AccountImportError extends AccountError {
  constructor(message: string = 'Account import error') {
    super(message, 'ACCOUNT_IMPORT_ERROR');
  }
}

export class TransactionSigningError extends AccountError {
  constructor(message: string = 'Transaction signing error') {
    super(message, 'TRANSACTION_SIGNING_ERROR');
  }
}

export class AuthenticationRequiredError extends AccountError {
  constructor(message: string = 'Authentication required') {
    super(message, 'AUTHENTICATION_REQUIRED');
  }
}

export class LedgerAccountError extends AccountError {
  constructor(
    message: string = 'Ledger account error',
    code: string = 'LEDGER_ACCOUNT_ERROR'
  ) {
    super(message, code);
    this.name = 'LedgerAccountError';
  }
}

export class LedgerDeviceNotConnectedError extends LedgerAccountError {
  constructor(message: string = 'Ledger device is not connected') {
    super(message, 'LEDGER_DEVICE_NOT_CONNECTED');
  }
}

export class LedgerAppNotOpenError extends LedgerAccountError {
  constructor(message: string = 'Required Ledger app is not open') {
    super(message, 'LEDGER_APP_NOT_OPEN');
  }
}

export class LedgerUserRejectedError extends LedgerAccountError {
  constructor(message: string = 'Ledger device rejected the request') {
    super(message, 'LEDGER_USER_REJECTED');
  }
}

export interface RemoteSignerRequiredErrorOptions {
  /** Address of the account that must be signed remotely. */
  accountAddress?: string;
  /** Device id of the paired offline signer, when known. */
  signerDeviceId?: string;
  /** Override the generated message. */
  message?: string;
}

/**
 * Thrown when an airgap signer holds signing authority for the account.
 *
 * TASK-41: this class used to be declared TWICE — in
 * `services/remoteSigner/signingRouter.ts` and `services/transactions/
 * unifiedSigner.ts` — with incompatible constructors. Two distinct classes
 * share one `name`, so an `instanceof` check against one of them silently
 * returned `false` for an error thrown by the other, and callers fell through
 * to a generic failure path. It now lives here (the one module both signers
 * already import) and both call sites re-export it for compatibility.
 *
 * The constructor takes an OPTIONS OBJECT rather than preserving the two
 * legacy positional signatures, and that is deliberate: they were mutually
 * contradictory. `signingRouter` used `(accountAddress, signerDeviceId)` while
 * `unifiedSigner` used `(message)`, so a single leading string means "an
 * address" under one and "a user-facing message" under the other. No overload
 * can disambiguate them, and guessing would either drop the address or print a
 * bare address where a sentence belongs. Every construction site in the repo
 * is updated and `tsc` covers all of them, so the change cannot fail silently.
 */
export class RemoteSignerRequiredError extends AccountError {
  readonly accountAddress?: string;
  readonly signerDeviceId?: string;

  constructor(options: RemoteSignerRequiredErrorOptions = {}) {
    super(
      options.message ??
        (options.accountAddress
          ? `Account ${options.accountAddress} is a remote signer account. Use QR-based signing instead.`
          : 'This account uses remote signing via QR codes. Please use the remote signer flow instead of direct signing.'),
      'REMOTE_SIGNER_REQUIRED'
    );
    this.name = 'RemoteSignerRequiredError';
    this.accountAddress = options.accountAddress;
    this.signerDeviceId = options.signerDeviceId;
  }
}

// Transaction Signing Context
export interface TransactionSigningContext {
  transaction: any; // algosdk.Transaction type
  accountId: string;
  purpose: 'send' | 'approve' | 'opt_in' | 'application_call';
  requiresConfirmation: boolean;
}

// Account Backup Types
export interface AccountBackupData {
  accountId: string;
  address: string;
  label?: string;
  mnemonic: string;
  verificationWords: string[];
  createdAt: string;
}

export interface WalletBackupMetadata {
  walletId: string;
  createdAt: string;
  version: string;
  accountCount: number;
  totalAccounts: number;
}

// Secure Storage Types
export interface SecureAccountStorage {
  accountId: string;
  address: string;
  type: AccountType;
  encryptedPrivateKey?: string; // Only for Standard accounts
  publicData: {
    publicKey: string;
    label: string;
    color: string;
    createdAt: string;
    importedAt?: string;
    avatarUrl?: string;
    avatarUpdatedAt?: string;
  };
  authMethod: 'biometric' | 'pin';
  lastAccessed: string;
}

// Auth Account Discovery Types
export interface AuthAccountDiscoveryRequest {
  ledgerAddresses: string[]; // Addresses of imported Ledger accounts to search for
  networks?: NetworkId[]; // Which networks to search (defaults to all supported)
  includeExisting?: boolean; // Whether to include accounts already in wallet
  /**
   * Report an indexer failure in `errors` instead of reading it as "no
   * accounts". Off by default (existing callers keep the old behaviour).
   */
  strict?: boolean;
}

export interface NetworkAuthAccount {
  address: string; // The rekeyed account address
  authAddress: string; // The Ledger address that has signing authority
  networkId: NetworkId; // Which network this account exists on
  networkName: string; // Display name of the network
  balance?: number | bigint; // Account balance if available
  minBalance?: number | bigint; // Minimum balance requirement
  assetCount?: number; // Number of assets held
  firstSeen?: number; // Timestamp when account was first seen (creation date)
  lastActivity?: number; // Timestamp of last transaction
  existsInWallet: boolean; // Whether this account is already imported
  accountId?: string; // ID if already in wallet
}

export interface AuthAccountDiscoveryResult {
  authAccounts: NetworkAuthAccount[]; // All discovered auth accounts
  ledgerAddresses: string[]; // Ledger addresses that were searched
  searchedNetworks: NetworkId[]; // Networks that were searched
  totalFound: number; // Total number of auth accounts found
  byNetwork: Record<NetworkId, NetworkAuthAccount[]>;
  errors?: AuthAccountDiscoveryError[]; // Any errors encountered during discovery
}

export interface AuthAccountDiscoveryError {
  networkId: NetworkId;
  ledgerAddress: string;
  error: string;
  code?: string;
}

export interface ImportAuthAccountRequest {
  authAccount: NetworkAuthAccount;
  label?: string;
  color?: string;
  notes?: string;
}
