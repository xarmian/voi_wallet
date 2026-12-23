/**
 * Backup Data Restorers
 *
 * Functions to restore wallet data from backup.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import * as Crypto from 'expo-crypto';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  AccountSecureStorage,
  VaultChangedDuringReadError,
} from '@/services/secure/AccountSecureStorage';
import type {
  MetadataOnlyUndo,
  RepairResult,
  RestoreWriteGuard,
} from '@/services/secure/AccountSecureStorage';
import { NOTHING_TO_ADD_TEXT, NO_KEYS_TEXT } from './forgottenPinTexts';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { markPinSetupPending } from '@/services/secure/pinSetupPending';
import {
  AccountMetadata,
  AccountType,
  FalconAccountMetadata,
  StandardAccountMetadata,
  WatchAccountMetadata,
  RekeyedAccountMetadata,
  LedgerAccountMetadata,
  RemoteSignerAccountMetadata,
  ResetRacedError,
  Wallet,
  withDefaultAuthLevel,
} from '@/types/wallet';
import { Friend } from '@/types/social';
import {
  BackupAccountData,
  BackupSettings,
  BackupExperimentalFlags,
  BackupRemoteSignerSettings,
  BackupError,
  RestoreResult,
  RestoreOptions,
  RestoreRecordOutcome,
  RestoreRecordResult,
} from './types';
import { redactAddress, redactError } from '@/utils/logRedaction';
import { keyKindOf } from '@/utils/keyIdentity';
import { withTimeout } from '@/utils/withTimeout';
import { restoreNFTThemePick } from '@/services/theme/themeStorage';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { useExperimentalStore } from '@/store/experimentalStore';
import {
  deriveFalcon,
  falconPublicKeyHex,
  FalconUnavailableError,
  isFalconAvailable,
} from '@/services/secure/falcon/falconKeys';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import {
  cancelBackgroundSaltScans,
  saltScanGeneration,
  startBackgroundSaltScan,
  type SaltScanTarget,
} from '@/services/wallet/postQuantumScan';
import {
  POST_QUANTUM_RECORD_MISMATCH,
  postQuantumUnavailableMessage,
} from './postQuantumCopy';

// Storage keys for various settings
const STORAGE_KEYS = {
  // Theme
  THEME_MODE: '@voi_wallet_theme_mode',
  NFT_THEME_ENABLED: '@voi_wallet_nft_theme_enabled',
  NFT_THEME_PALETTE_INDEX: '@voi_wallet_nft_theme_palette_index',
  NFT_THEME_BACKGROUND_ENABLED: '@voi_wallet_nft_theme_background_enabled',
  NFT_THEME_OVERLAY_INTENSITY: '@voi_wallet_nft_theme_overlay_intensity',
  // Network
  NETWORK: 'voi_selected_network',
  // Security
  PIN_TIMEOUT: 'voi_pin_timeout_minutes',
  // Asset filters
  ASSET_SORT_BY: '@wallet-asset-sort-by',
  ASSET_SORT_ORDER: '@wallet-asset-sort-order',
  ASSET_BALANCE_THRESHOLD: '@wallet-asset-filter-balance-threshold',
  ASSET_VALUE_THRESHOLD: '@wallet-asset-filter-value-threshold',
  ASSET_NATIVE_FIRST: '@wallet-asset-native-tokens-first',
  // Friends
  FRIENDS_LIST: '@friends/list',
  // Experimental
  EXPERIMENTAL: 'experimental-features',
};

// Remote signer storage keys
const REMOTE_SIGNER_STORAGE_KEYS = {
  APP_MODE: '@voi_remote_signer_mode',
  SIGNER_CONFIG: '@voi_signer_config',
  PAIRED_SIGNERS: '@voi_paired_signers',
};

/**
 * Generate a unique device ID for signer devices
 * Uses cryptographically secure random bytes for security
 * Used when restoring to ensure each physical device has a unique ID
 */
function generateDeviceId(): string {
  const timestamp = Date.now().toString(36);
  // Use cryptographically secure random bytes instead of Math.random()
  const randomBytes = Crypto.getRandomBytes(8);
  const randomPart = Buffer.from(randomBytes).toString('hex').substring(0, 10);
  return `voi-signer-${timestamp}-${randomPart}`;
}

/**
 * TASK-635: whether a backup record's account id can be restored. An id becomes
 * the suffix of secure-store key names (`voi_account_secret_<id>`), and
 * expo-secure-store accepts only keys matching ^[\w.-]+$, so any other id makes
 * the write throw partway through a restore. The pending-create journal and
 * other id-keyed maps are plain objects, so an id naming an Object.prototype
 * member (`__proto__`, `constructor`, ...) is silently not journaled or reads
 * as already present. The app only generates ids in this alphabet; no prefix
 * format is required, so older ids still restore.
 */
export function isRestorableAccountId(id: unknown): id is string {
  return (
    typeof id === 'string' && /^[\w.-]+$/.test(id) && !(id in Object.prototype)
  );
}

/** Validate required standard phrases and retained keys before any write. */
export function validateRetainedKeys(accounts: BackupAccountData[]): void {
  // A record's id must be usable as a storage key before anything is written
  // (TASK-635). The message does not repeat the id: the file is untrusted.
  for (const account of accounts) {
    if (!isRestorableAccountId(account.id)) {
      throw new BackupError(
        'Backup contains an invalid account id',
        'INVALID_FILE_FORMAT'
      );
    }
  }
  // A later record reusing an id would overwrite (or, metadata-only, delete)
  // the key an earlier record stored, so ids must be unique.
  const ids = new Set<string>();
  for (const account of accounts) {
    if (ids.has(account.id)) {
      throw new BackupError(
        'Backup contains duplicate account ids',
        'INVALID_FILE_FORMAT'
      );
    }
    ids.add(account.id);
  }
  for (const account of accounts) {
    if (account.withoutKey !== undefined) {
      // A record the file carries WITHOUT its key (TASK-504): it needs no phrase,
      // and it must not carry one. Only a standard, rekeyed or post-quantum
      // record can be one.
      if (
        account.withoutKey !== true ||
        account.mnemonic !== undefined ||
        (account.type !== AccountType.STANDARD &&
          account.type !== AccountType.REKEYED &&
          account.type !== AccountType.FALCON)
      ) {
        throw new BackupError(
          'A record in the backup is marked as having no key but is not valid',
          'INVALID_FILE_FORMAT'
        );
      }
      continue;
    }
    // Post-quantum records are checked together, below.
    if (account.type === AccountType.FALCON) continue;
    const standard = account.type === AccountType.STANDARD;
    if (
      !standard &&
      (account.type !== AccountType.REKEYED || account.mnemonic === undefined)
    )
      continue;
    let derived: algosdk.Account;
    try {
      if (typeof account.mnemonic !== 'string') throw new Error('not a string');
      derived = algosdk.mnemonicToSecretKey(account.mnemonic);
    } catch {
      throw new BackupError(
        standard
          ? 'Standard account in the backup is missing a valid recovery phrase'
          : 'Retained key in the backup is not a valid recovery phrase',
        'INVALID_FILE_FORMAT'
      );
    }
    try {
      if (
        !standard &&
        (derived.addr.toString() !== account.address ||
          (account.publicKey &&
            Buffer.from(derived.sk.subarray(32)).toString('hex') !==
              account.publicKey))
      ) {
        throw new BackupError(
          'Retained key does not match the rekeyed account',
          'INVALID_FILE_FORMAT'
        );
      }
    } finally {
      derived.sk.fill(0);
    }
  }
  assertFalconRecordsMatch(accounts);
}

/** A post-quantum record that carries its key (its phrase). */
function isKeyedFalconRecord(account: BackupAccountData): boolean {
  return account.type === AccountType.FALCON && account.withoutKey !== true;
}

/** The refusal for a device that can't use the file's post-quantum accounts. */
function postQuantumUnavailableError(
  accounts: BackupAccountData[]
): BackupError {
  return new BackupError(
    postQuantumUnavailableMessage(accounts.filter(isKeyedFalconRecord)),
    'POST_QUANTUM_UNAVAILABLE'
  );
}

/**
 * Every post-quantum record carrying a key must derive, from its phrase, the
 * address and the salt the file gives it; one that doesn't refuses the WHOLE
 * file, before anything is written. Needs Falcon: on a device that can't use
 * it (self-test failed, module missing) the file is refused with the
 * post-quantum copy instead. The derived entropy is zeroed.
 */
function assertFalconRecordsMatch(accounts: BackupAccountData[]): void {
  const keyed = accounts.filter(isKeyedFalconRecord);
  if (keyed.length === 0) return;
  if (!isFalconAvailable()) throw postQuantumUnavailableError(accounts);
  for (const account of keyed) {
    if (
      account.scheme !== 'f1' ||
      typeof account.salt !== 'number' ||
      !Number.isInteger(account.salt) ||
      account.salt < 0 ||
      account.salt > 255
    ) {
      throw new BackupError(
        POST_QUANTUM_RECORD_MISMATCH,
        'INVALID_FILE_FORMAT'
      );
    }
    let entropy: Uint8Array;
    try {
      if (typeof account.mnemonic !== 'string') throw new Error('not a string');
      entropy = algosdk.seedFromMnemonic(account.mnemonic);
    } catch {
      throw new BackupError(
        'Post-quantum account in the backup is missing a valid recovery phrase',
        'INVALID_FILE_FORMAT'
      );
    }
    try {
      const derived = deriveFalcon(entropy);
      if (
        derived.address !== account.address ||
        derived.salt !== account.salt
      ) {
        throw new BackupError(
          POST_QUANTUM_RECORD_MISMATCH,
          'INVALID_FILE_FORMAT'
        );
      }
    } catch (error) {
      if (error instanceof FalconUnavailableError) {
        throw postQuantumUnavailableError(accounts);
      }
      throw error;
    } finally {
      entropy.fill(0);
    }
  }
}

/**
 * Whether this device can restore the file's post-quantum accounts, decided
 * before the old PIN is removed and before anything is written. A file with no
 * post-quantum record carrying a key passes at once (one without its key is
 * added as Watch Only and needs no Falcon). Otherwise it waits for the shared
 * Falcon self-test: a device that can't use Falcon refuses the file with the
 * post-quantum copy (the file is intact; nothing was changed), and every record
 * must derive its address and salt.
 */
export async function assertFalconRecordsRestorable(
  accounts: BackupAccountData[]
): Promise<void> {
  if (!accounts.some(isKeyedFalconRecord)) return;
  if (!(await whenFalconReady())) throw postQuantumUnavailableError(accounts);
  assertFalconRecordsMatch(accounts);
}

/** Hex of an address's 32 bytes, the stored public key of a post-quantum record. */
function addressBytesHex(address: string): string {
  return Buffer.from(algosdk.decodeAddress(address).publicKey).toString('hex');
}

/**
 * TASK-423: the address a record will be restored under. A STANDARD record is
 * restored under the address its mnemonic derives, not the payload's; null
 * for a record restore skips (no mnemonic) or that will fail on its own.
 */
function restoredAddress(account: BackupAccountData): string | null {
  if (account.type !== AccountType.STANDARD) return account.address;
  // A record the file carries WITHOUT its key has no phrase to derive from; it is
  // restored under the address the payload gives it, so it competes with the
  // other records at that address like any key-less record (TASK-504). Returning
  // null would keep it out of the per-address dedupe entirely.
  if (account.withoutKey === true) return account.address;
  if (!account.mnemonic) return null;
  try {
    const derived = algosdk.mnemonicToSecretKey(account.mnemonic);
    derived.sk.fill(0);
    return derived.addr.toString();
  } catch {
    return null;
  }
}

/** TASK-423: lower wins when two records share an address. */
function dedupeRank(account: BackupAccountData): number {
  // A flagged record offers no key whatever else it carries (TASK-504), as in
  // fileHoldsKey and restoredAddress.
  if (fileHoldsKey(account)) return 0;
  if (
    account.type === AccountType.LEDGER ||
    account.type === AccountType.REMOTE_SIGNER
  )
    return 1;
  return 2;
}

/**
 * TASK-423: keep one record per restored address, before anything is written.
 * Records sharing an address never carry different keys (a STANDARD address is
 * derived from its mnemonic; a retained REKEYED key is validated against its
 * address), so dropping duplicates loses only their labels. The kept record is
 * the key-bearing one, then Ledger/remote signer over watch, then backup order.
 */
export function dedupeAccountsByAddress(accounts: BackupAccountData[]): {
  accounts: BackupAccountData[];
  dropped: number;
} {
  const addresses = accounts.map(restoredAddress);
  const winners = new Map<string, BackupAccountData>();
  accounts.forEach((account, i) => {
    const address = addresses[i];
    if (address === null) return;
    const current = winners.get(address);
    if (!current || dedupeRank(account) < dedupeRank(current)) {
      winners.set(address, account);
    }
  });
  const kept = accounts.filter((account, i) => {
    const address = addresses[i];
    return address === null || winners.get(address) === account;
  });
  return { accounts: kept, dropped: accounts.length - kept.length };
}

/** Where each record of the file stands against the accounts already on the
 *  device, decided before anything is written for it (TASK-504). */
function conflictWithDevice(
  id: string,
  address: string,
  deviceAccounts: { id: string; address: string }[]
): RestoreRecordOutcome | null {
  const sameId = deviceAccounts.find((account) => account.id === id);
  if (sameId) {
    return sameId.address === address
      ? 'already-present'
      : 'rejected-id-conflict';
  }
  if (deviceAccounts.some((account) => account.address === address)) {
    return 'kept-device-record';
  }
  return null;
}

type KeylessDeviceType = NonNullable<RestoreRecordResult['deviceType']>;

/**
 * TASK-504: what a record the device already has should SAY, when the file holds
 * the record's phrase. A report input only: it reads, it never writes, and
 * nothing it returns is a write decision. The conflict outcome the caller already
 * reached (`already-present`, `kept-device-record`) stands unless every device
 * record at the address can be shown not to hold a readable key.
 *
 * Every device record at the address is read, not one (TASK-423 duplicates):
 *  - any entry with a readable key at that address: the conflict outcome stands
 *    ("Already on this device", the only case where that line is true);
 *  - all entries key-less (Watch Only, Ledger, Airgap): `device-keyless`, from
 *    the record types alone, with no slot read;
 *  - otherwise a keyed entry's slot proven empty: `device-key-unreadable`;
 *  - otherwise (another account's key, something unreadable, a failed read):
 *    `device-key-problem`.
 * A slot read happens in its own key-mutation task at this record's turn, and a
 * result counts only under a trusted vault state (see
 * AccountSecureStorage.inspectSlotForRestoreReport). A result that does not
 * count stops the restore at this record with nothing reported from it.
 */
async function reportOutcomeForDeviceRecord(
  conflict: RestoreRecordOutcome,
  address: string,
  deviceAccounts: { id: string; address: string; type: AccountType }[]
): Promise<{ outcome: RestoreRecordOutcome; deviceType?: KeylessDeviceType }> {
  const entries = deviceAccounts.filter((a) => a.address === address);
  const keyless = entries.filter(
    (a) =>
      a.type === AccountType.WATCH ||
      a.type === AccountType.LEDGER ||
      a.type === AccountType.REMOTE_SIGNER
  );
  const keyed = entries.filter((a) => !keyless.includes(a));
  if (keyed.length === 0 && keyless.length > 0) {
    return {
      outcome: 'device-keyless',
      deviceType: keyless[0].type as KeylessDeviceType,
    };
  }

  let allEmpty = true;
  let uncounted = false;
  for (const entry of keyed) {
    let state: 'empty' | 'key-matches' | 'other';
    try {
      const slot = await AccountSecureStorage.inspectSlotForRestoreReport(
        entry.id,
        address,
        keyKindOf(entry.type)
      );
      if (!slot.counts) {
        uncounted = true;
        continue;
      }
      state =
        slot.state === 'empty' || slot.state === 'key-matches'
          ? slot.state
          : 'other';
    } catch {
      // This read decides no write: a failure takes the "problem" row. It is
      // caught here only; inspectSecretSlot itself still throws.
      state = 'other';
    }
    if (state === 'key-matches') return { outcome: conflict };
    if (state !== 'empty') allEmpty = false;
  }
  if (uncounted) {
    throw new BackupError(
      'Unlock the wallet to restore accounts',
      'AUTHENTICATION_REQUIRED'
    );
  }
  return { outcome: allEmpty ? 'device-key-unreadable' : 'device-key-problem' };
}

/** The limit of the PIN presence read before a key repair. */
const REPAIR_PIN_READ_TIMEOUT_MS = 5000;

/**
 * TASK-505: put the file's key back into the empty slot of the one device
 * record at this address, under that record's own id. The caller has already
 * reached `device-key-unreadable` for the record; this returns what the record
 * reports instead. The derived key is zeroed whatever happens.
 *
 * With a PIN set, a rekeyed record that owns its key also gets its secure
 * metadata and account-list entry written again when they are absent. No other
 * record does: it stays `device-key-unreadable`. The PIN decides because the
 * storage repair answers `skipped` to that option when no PIN is set, even for
 * a record that lacks only its key, which a restore without a PIN does repair.
 * A PIN read that fails or times out is never taken as "no PIN": the record is
 * `device-key-repair-skipped` and nothing is written.
 */
async function repairDeviceRecordKey(
  backupAccount: BackupAccountData,
  entry: AccountMetadata,
  conflict: RestoreRecordOutcome,
  creationGen: number
): Promise<RestoreRecordOutcome> {
  // The key is the kind the device record's TYPE stores: 32 bytes of entropy
  // for a post-quantum record, a 64-byte ed25519 key otherwise. A file record
  // of the other kind has no key for it.
  const kind = keyKindOf(entry.type);
  if (kind !== keyKindOf(backupAccount.type)) return 'device-key-unreadable';
  let hasPin: boolean;
  try {
    hasPin = await withTimeout(
      AccountSecureStorage.hasPinStrict(),
      REPAIR_PIN_READ_TIMEOUT_MS,
      () => new Error('PIN presence read timed out')
    );
  } catch (error) {
    console.warn(
      `Key repair skipped at PIN read for ${redactAddress(entry.address)}:`,
      redactError(error)
    );
    return 'device-key-repair-skipped';
  }
  const key =
    kind === 'falcon'
      ? algosdk.seedFromMnemonic(backupAccount.mnemonic!)
      : algosdk.mnemonicToSecretKey(backupAccount.mnemonic!).sk;
  let result: RepairResult;
  try {
    result = await AccountSecureStorage.repairMissingKeyForRestore(
      entry,
      key,
      creationGen,
      async () => {
        // The device record must still be the one entry at this address, of the
        // same type, and a rekeyed one must still own its key. A transfer to an
        // airgap device deletes the key, the metadata and the list entry, and
        // keeps the id: that key must not come back.
        const wallet = await MultiAccountWalletService.readWalletStrict();
        const atAddress = (wallet?.accounts ?? []).filter(
          (a) => a.address === entry.address
        );
        const now = atAddress[0];
        return (
          atAddress.length === 1 &&
          now.id === entry.id &&
          now.type === entry.type &&
          (now.type !== AccountType.REKEYED || now.originalOwner === true)
        );
      },
      { recreateMissingRecord: hasPin }
    );
  } finally {
    key.fill(0);
  }
  switch (result.kind) {
    case 'repaired':
      return 'key-repaired';
    case 'not-eligible':
      return 'device-key-unreadable';
    case 'not-empty':
      return result.state === 'key-matches' ? conflict : 'device-key-problem';
    case 'skipped':
      return 'device-key-repair-skipped';
    case 'unconfirmed':
      return 'device-key-repair-unconfirmed';
  }
}

/**
 * TASK-504 (DOC-507 5.2): a read-only classification of the file for the
 * forgotten-PIN consent screen. Nothing is read from or written to the device.
 * `total` (T) is the accounts in the file after records that share an address are
 * merged (they are one account), `addable` (N) the ones a restore would add, and
 * `addableWithKey` how many of those carry a key. A record the restore would
 * reject is listed in `notAdded` with its label and address. On the forgotten-PIN
 * path the device has no accounts, so no record is skipped for being on it.
 */
export interface RestorePlan {
  total: number;
  addable: number;
  addableWithKey: number;
  notAdded: { label?: string; address: string }[];
}

export function planRestore(backupAccounts: BackupAccountData[]): RestorePlan {
  const { accounts } = dedupeAccountsByAddress(backupAccounts);
  const notAdded: RestorePlan['notAdded'] = [];
  let addable = 0;
  let addableWithKey = 0;
  for (const account of accounts) {
    const invalid =
      (account.type === AccountType.REMOTE_SIGNER &&
        (!account.signerDeviceId || !account.pairedAt)) ||
      !Object.values(AccountType).includes(account.type as AccountType);
    if (invalid) {
      notAdded.push({ label: account.label, address: account.address });
      continue;
    }
    addable++;
    if (fileHoldsKey(account)) addableWithKey++;
  }
  return { total: accounts.length, addable, addableWithKey, notAdded };
}

/**
 * TASK-504 (DOC-507 5.4, step B): remove the old PIN credential for a restore on
 * a device whose PIN is forgotten. The caller has shown the consent screen and the
 * user has confirmed; this is the first write of the step. It refuses, with
 * nothing changed, unless the restore can give the user back something to sign
 * with (5.2 item 5: the file adds at least one record and at least one of them
 * carries a key) and the device really has no accounts. Order is the caller's to
 * keep: B, then performFullRestore (which decides "fresh", then sets the
 * breadcrumb, then writes keys). The session vault is emptied first: the step
 * must not carry a verified old PIN past B.
 *
 * The removal runs with the found-key flag: inside the key mutex it re-reads
 * the wallet blob on every call (a corrupt blob fails), and with a non-empty
 * account list takes a listed quarantined key (or a listed id with no secret)
 * off the list and refuses a list that names anything else; with an empty list
 * the registry is not read. A file record that carries a found key's id is not
 * a reason to refuse: the restore that follows runs with `removeOldPin`, so its
 * writers never write over a quarantined id (each such record is stored under
 * a fresh id), and the found key's slot, metadata and registry entry are kept.
 */
export async function removeOldPinForRestore(
  backupAccounts: BackupAccountData[]
): Promise<void> {
  const plan = planRestore(backupAccounts);
  if (plan.addable === 0) {
    throw new BackupError(NOTHING_TO_ADD_TEXT, 'RESTORE_FAILED');
  }
  if (plan.addableWithKey === 0) {
    throw new BackupError(NO_KEYS_TEXT, 'RESTORE_FAILED');
  }
  let deviceAccounts: number;
  try {
    deviceAccounts =
      (await MultiAccountWalletService.readWalletStrict())?.accounts.length ??
      0;
  } catch {
    throw new BackupError(
      "We couldn't read this wallet. Nothing was changed. Try again.",
      'RESTORE_FAILED'
    );
  }
  if (deviceAccounts > 0) {
    throw new BackupError(
      'This phone already has accounts, so its PIN is not removed. Nothing was changed.',
      'RESTORE_FAILED'
    );
  }
  SessionKeyVault.clear();
  try {
    await AccountSecureStorage.removeCredentialForForgottenPin({
      allowQuarantinedListed: true,
      readWalletAccounts: async () =>
        (await MultiAccountWalletService.readWalletStrict())?.accounts ?? [],
    });
  } catch (error) {
    throw new BackupError(
      `Failed to remove the old PIN: ${error instanceof Error ? error.message : 'Unknown error'}`,
      'RESTORE_FAILED'
    );
  }
}

/** A file record whose phrase is in the file, so the file can supply its key. */
function fileHoldsKey(account: BackupAccountData): boolean {
  // A flagged record offers no key whatever else it carries (TASK-504).
  if (account.withoutKey === true) return false;
  return (
    ((account.type === AccountType.STANDARD ||
      account.type === AccountType.FALCON) &&
      !!account.mnemonic) ||
    (account.type === AccountType.REKEYED && account.mnemonic !== undefined)
  );
}

/**
 * Add-only restore of the file's accounts (TASK-504). Nothing already on the
 * device is deleted or overwritten; a key is written for an account already
 * here only into its own slot, and only when that slot reads empty (TASK-505).
 * Each record is decided against the device and gets exactly one result. Key
 * slots are read and written inside one key-mutation task, a record whose id
 * names an occupied slot is stored under a fresh id, and the wallet blob is
 * merged once, at the end, into the latest blob re-read inside the write queue. Rollback touches only what this attempt
 * wrote: journaled key slots, and metadata it added for key-less records.
 */
async function restoreAccountsNow(
  backupAccounts: BackupAccountData[],
  options: RestoreOptions = {}
): Promise<{
  total: number;
  standard: number;
  watch: number;
  rekeyed: number;
  ledger: number;
  remoteSigner: number;
  postQuantum: number;
  duplicatesDropped: number;
  records: RestoreRecordResult[];
  /** The wallet blob re-read inside the commit task already held accounts. */
  deviceHadAccountsAtCommit: boolean;
  /** Post-quantum accounts this restore added, for the salt scan. */
  falconLanded: Omit<SaltScanTarget, 'source'>[];
}> {
  // Defensive: the full-restore entry points validate first, but a direct call
  // must not bypass the duplicate-id and key-identity checks.
  validateRetainedKeys(backupAccounts);
  const { accounts, dropped } = dedupeAccountsByAddress(backupAccounts);
  const counts = {
    duplicatesDropped: dropped,
    total: 0,
    standard: 0,
    watch: 0,
    rekeyed: 0,
    ledger: 0,
    remoteSigner: 0,
    postQuantum: 0,
    records: [] as RestoreRecordResult[],
    deviceHadAccountsAtCommit: false,
    falconLanded: [] as Omit<SaltScanTarget, 'source'>[],
  };

  if (accounts.length === 0) {
    return counts;
  }

  // TASK-220: the secure reset generation the whole restore is checked against,
  // the per-account secret writes and the final wallet-metadata commit: if a
  // full reset races it, it aborts (ResetRacedError) and the secrets written so
  // far are rolled back (ownership-checked), so the racing reset wins (DR-2).
  // The caller's capture is used when given (RestoreOptions.resetGeneration),
  // so a reset that runs before this step starts is caught too.
  const creationGen =
    options.resetGeneration ?? AccountSecureStorage.getResetGeneration();
  // The forgotten-PIN restore runs with the PIN gone and the vault empty, where
  // a found key's slot can still read as this record's key (a device-key
  // envelope). Every writer below then stores a record that carries a found
  // key's id under a fresh id, so the found key's slot, metadata and registry
  // entry are never written.
  const guard: RestoreWriteGuard = {
    noInPlaceForQuarantined: options.removeOldPin === true,
  };
  // Slots this attempt wrote (journaled, with the ownership token).
  const pendingCreates: { id: string; token: string }[] = [];
  // Metadata this attempt wrote without writing a slot, by stored id, with
  // what the id had before (its list entry and raw metadata), so the undo puts
  // that back. The first write of an id holds the state before the attempt.
  const metadataOnly = new Map<string, MetadataOnlyUndo>();
  const noteMetadataOnly = (undo: MetadataOnlyUndo) => {
    if (!metadataOnly.has(undo.id)) metadataOnly.set(undo.id, undo);
  };
  // Once the wallet blob MAY reference the restored accounts, their secrets
  // must never be rolled back: deleting them would leave persisted accounts
  // keyless. storeWallet writes the blob and THEN clears the wipe tombstone, so
  // a rejection from the persist call can arrive after the blob is written.
  let persistAttempted = false;

  try {
    // The device is read first and strictly: a failed read stops here with
    // nothing written, and is never taken as an empty device.
    const deviceWallet = await MultiAccountWalletService.readWalletStrict();
    const deviceAccounts = deviceWallet?.accounts ?? [];
    // A restored key must end up under the same protection as the device's
    // other keys, and a locked vault cannot give that: stop, device unchanged.
    if (
      deviceAccounts.length > 0 &&
      (await AccountSecureStorage.hasPinStrict()) &&
      !SessionKeyVault.isUnlocked()
    ) {
      throw new BackupError(
        'Unlock the wallet to restore accounts',
        'AUTHENTICATION_REQUIRED'
      );
    }

    const restoredAccounts: AccountMetadata[] = [];
    // The Falcon public key of each post-quantum record written, by stored id
    // (public; the salt scan needs it). The record keeps it too, as
    // `falconPublicKey`, from this derivation only: a key in the file is
    // never read.
    const falconKeyByStoredId = new Map<string, Uint8Array>();
    const resultByStoredId = new Map<string, RestoreRecordResult>();
    const tokenByStoredId = new Map<string, string>();

    for (const backupAccount of accounts) {
      // On the old-PIN screen the session's vault must still be the one the PIN
      // verify filled. If it moved (background, timeout, another unlock), stop
      // at this record boundary: nothing is decided on a different vault state,
      // and the existing rollback removes this attempt's own writes.
      if (
        options.oldPinSession !== undefined &&
        SessionKeyVault.currentEpoch() !== options.oldPinSession.epoch
      ) {
        throw new VaultChangedDuringReadError();
      }
      const address = restoredAddress(backupAccount) ?? backupAccount.address;
      const record: RestoreRecordResult = {
        id: backupAccount.id,
        address,
        label: backupAccount.label,
        outcome: 'added',
      };
      const conflict = conflictWithDevice(
        backupAccount.id,
        address,
        deviceAccounts
      );
      if (conflict) {
        record.outcome = conflict;
        if (
          (conflict === 'already-present' ||
            conflict === 'kept-device-record') &&
          fileHoldsKey(backupAccount)
        ) {
          const report = await reportOutcomeForDeviceRecord(
            conflict,
            address,
            deviceWallet?.accounts ?? []
          );
          record.outcome = report.outcome;
          if (report.deviceType) record.deviceType = report.deviceType;
          if (
            report.outcome === 'device-keyless' ||
            report.outcome === 'device-key-unreadable'
          ) {
            record.deviceEntries = deviceAccounts.filter(
              (a) => a.address === address
            ).length;
          }
          // One device record whose slot read empty: put the file's key back
          // into it. Not with duplicates (which record gets the key is not
          // clear) and not on the old-PIN screen.
          if (
            record.outcome === 'device-key-unreadable' &&
            record.deviceEntries === 1 &&
            options.oldPinSession === undefined
          ) {
            const entry = deviceAccounts.find((a) => a.address === address)!;
            record.outcome = await repairDeviceRecordKey(
              backupAccount,
              entry,
              conflict,
              creationGen
            );
            if (record.outcome !== 'device-key-unreadable') {
              delete record.deviceEntries;
            }
          }
        }
        counts.records.push(record);
        continue;
      }

      // Records the file cannot supply: reported, never silently dropped.
      if (
        backupAccount.type === AccountType.REMOTE_SIGNER &&
        (!backupAccount.signerDeviceId || !backupAccount.pairedAt)
      ) {
        console.warn(
          `Skipping remote signer account ${redactAddress(backupAccount.address)} - missing signer fields`
        );
        record.outcome = 'rejected-invalid';
        counts.records.push(record);
        continue;
      }

      let stored: { id: string; reassigned: boolean; inPlace?: boolean };
      let account: AccountMetadata;

      switch (backupAccount.type) {
        case AccountType.STANDARD: {
          if (backupAccount.withoutKey === true) {
            // The file does not hold this account's key (TASK-504). It is added
            // as Watch Only; on the old-PIN screen, with every item-9 condition
            // holding at this write, it instead takes the surviving key under
            // its own id and comes back as the working standard account it was.
            const base = {
              id: backupAccount.id,
              address: backupAccount.address,
              publicKey: backupAccount.publicKey,
              label: backupAccount.label,
              color: backupAccount.color,
              isHidden: backupAccount.isHidden,
              createdAt: backupAccount.createdAt,
              lastUsed: new Date().toISOString(),
              avatarUrl: backupAccount.avatarUrl,
            };
            const asStandard: StandardAccountMetadata = {
              ...base,
              type: AccountType.STANDARD,
              importedAt: backupAccount.importedAt,
              mnemonic: '',
              derivationPath: backupAccount.derivationPath,
              hasBackup: backupAccount.hasBackup ?? false,
              backupVerified: false,
            };
            const asWatch: WatchAccountMetadata = {
              ...base,
              type: AccountType.WATCH,
            };
            const keyless =
              await AccountSecureStorage.storeKeylessAccountForRestore(
                asStandard,
                creationGen,
                'restore',
                options.oldPinSession,
                asWatch,
                guard
              );
            stored = { ...keyless, inPlace: keyless.bound === true };
            noteMetadataOnly(keyless.undo);
            account = keyless.bound === true ? asStandard : asWatch;
            if (keyless.bound !== true) record.withoutKey = 'watch-only';
            break;
          }
          // Derive account from mnemonic
          const algoAccount = algosdk.mnemonicToSecretKey(
            backupAccount.mnemonic!
          );

          const standardAccount: StandardAccountMetadata = {
            id: backupAccount.id,
            address: algoAccount.addr.toString(),
            publicKey:
              backupAccount.publicKey ||
              Buffer.from(algoAccount.sk.slice(32)).toString('hex'),
            type: AccountType.STANDARD,
            label: backupAccount.label,
            color: backupAccount.color,
            isHidden: backupAccount.isHidden,
            createdAt: backupAccount.createdAt,
            importedAt: backupAccount.importedAt,
            lastUsed: new Date().toISOString(),
            avatarUrl: backupAccount.avatarUrl,
            // TASK-111: Never persist the 25-word mnemonic to general storage.
            // The secret key is passed separately to the store below
            // (expo-secure-store); the secure key manager re-derives the phrase from the
            // sk on demand, so Show-Recovery-Phrase still works.
            mnemonic: '',
            derivationPath: backupAccount.derivationPath,
            // TASK-45: was `backupAccount.hasBackup || true`, which is
            // unconditionally truthy — every restored account was marked backed
            // up regardless of what the payload said. Honour the payload, and
            // fail closed when the field is absent (older payloads predate it).
            hasBackup: backupAccount.hasBackup ?? false,
            // TASK-45/DR-11: `backupVerified` is deliberately NOT part of the
            // backup format. Verification is a property of THIS device's user,
            // not of the encrypted payload, so a restore always starts at false
            // and the Home banner asks the user to confirm on this device.
            backupVerified: false,
          };

          try {
            const written = await AccountSecureStorage.storeAccountForRestore(
              standardAccount,
              algoAccount.sk,
              creationGen,
              'restore',
              guard
            );
            if (written.kind === 'occupied-other') {
              // A different key is stored under this id: not ours to re-id,
              // reported, nothing written.
              record.outcome = 'rejected-slot-occupied';
              counts.records.push(record);
              continue;
            }
            stored = {
              id: written.id,
              reassigned: written.kind === 'written' && written.reassigned,
              inPlace: written.kind === 'in-place',
            };
            if (written.kind === 'written') {
              pendingCreates.push({ id: written.id, token: written.token });
              tokenByStoredId.set(written.id, written.token);
            } else {
              noteMetadataOnly(written.undo);
            }
          } finally {
            // Clear secret key from memory regardless of outcome.
            algoAccount.sk.fill(0);
          }
          account = standardAccount;
          break;
        }

        case AccountType.WATCH: {
          const watchAccount: WatchAccountMetadata = {
            id: backupAccount.id,
            address: backupAccount.address,
            publicKey: backupAccount.publicKey,
            type: AccountType.WATCH,
            label: backupAccount.label,
            color: backupAccount.color,
            isHidden: backupAccount.isHidden,
            createdAt: backupAccount.createdAt,
            lastUsed: new Date().toISOString(),
            avatarUrl: backupAccount.avatarUrl,
            source: backupAccount.source,
            notes: backupAccount.notes,
          };

          const keyless =
            await AccountSecureStorage.storeKeylessAccountForRestore(
              watchAccount,
              creationGen,
              'restore',
              undefined,
              undefined,
              guard
            );
          stored = keyless;
          noteMetadataOnly(keyless.undo);
          account = watchAccount;
          break;
        }

        case AccountType.REKEYED: {
          const rekeyedAccount: RekeyedAccountMetadata = {
            id: backupAccount.id,
            address: backupAccount.address,
            publicKey: backupAccount.publicKey,
            type: AccountType.REKEYED,
            label: backupAccount.label,
            color: backupAccount.color,
            isHidden: backupAccount.isHidden,
            createdAt: backupAccount.createdAt,
            lastUsed: new Date().toISOString(),
            avatarUrl: backupAccount.avatarUrl,
            authAddress: backupAccount.authAddress || '',
            rekeyedAt: backupAccount.rekeyedAt,
            // A record claims a retained key only when the file holds the phrase
            // (TASK-425 U4).
            originalOwner: !!backupAccount.mnemonic,
            hasBackup: backupAccount.hasBackup ?? false,
            backupVerified: false,
            canSign: backupAccount.canSign || false,
            rekeyedFrom: backupAccount.rekeyedFrom,
          };

          if (backupAccount.mnemonic !== undefined) {
            validateRetainedKeys([backupAccount]);
            const derived = algosdk.mnemonicToSecretKey(backupAccount.mnemonic);
            try {
              const written = await AccountSecureStorage.storeAccountForRestore(
                rekeyedAccount,
                derived.sk,
                creationGen,
                'restore',
                guard
              );
              if (written.kind === 'occupied-other') {
                record.outcome = 'rejected-slot-occupied';
                counts.records.push(record);
                continue;
              }
              stored = {
                id: written.id,
                reassigned: written.kind === 'written' && written.reassigned,
                inPlace: written.kind === 'in-place',
              };
              if (written.kind === 'written') {
                pendingCreates.push({ id: written.id, token: written.token });
                tokenByStoredId.set(written.id, written.token);
              } else {
                noteMetadataOnly(written.undo);
              }
            } finally {
              derived.sk.fill(0);
            }
          } else {
            const keyless =
              await AccountSecureStorage.storeKeylessAccountForRestore(
                rekeyedAccount,
                creationGen,
                'restore',
                options.oldPinSession,
                undefined,
                guard
              );
            // A bound record is listed under its own id over a key already on
            // the device: reported like any key already in place.
            stored = { ...keyless, inPlace: keyless.bound === true };
            noteMetadataOnly(keyless.undo);
            if (backupAccount.withoutKey === true && keyless.bound !== true) {
              record.withoutKey = 'rekeyed';
            }
          }
          account = rekeyedAccount;
          break;
        }

        case AccountType.LEDGER: {
          // Ledger accounts only have metadata - no secrets
          const ledgerAccount: LedgerAccountMetadata = {
            id: backupAccount.id,
            address: backupAccount.address,
            publicKey: backupAccount.publicKey,
            type: AccountType.LEDGER,
            label: backupAccount.label,
            color: backupAccount.color,
            isHidden: backupAccount.isHidden,
            createdAt: backupAccount.createdAt,
            lastUsed: new Date().toISOString(),
            avatarUrl: backupAccount.avatarUrl,
            deviceId: backupAccount.deviceId || '',
            derivationIndex: backupAccount.derivationIndex || 0,
            derivationPath:
              backupAccount.ledgerDerivationPath || "44'/283'/0'/0/0",
            deviceName: backupAccount.deviceName,
          };

          const keyless =
            await AccountSecureStorage.storeKeylessAccountForRestore(
              ledgerAccount,
              creationGen,
              'restore',
              undefined,
              undefined,
              guard
            );
          stored = keyless;
          noteMetadataOnly(keyless.undo);
          account = ledgerAccount;
          break;
        }

        case AccountType.REMOTE_SIGNER: {
          // Remote signer accounts only have metadata - keys are on signer device
          const remoteSignerAccount: RemoteSignerAccountMetadata = {
            id: backupAccount.id,
            address: backupAccount.address,
            publicKey: backupAccount.publicKey,
            type: AccountType.REMOTE_SIGNER,
            label: backupAccount.label,
            color: backupAccount.color,
            isHidden: backupAccount.isHidden,
            createdAt: backupAccount.createdAt,
            importedAt: backupAccount.importedAt,
            lastUsed: new Date().toISOString(),
            avatarUrl: backupAccount.avatarUrl,
            signerDeviceId: backupAccount.signerDeviceId!,
            signerDeviceName: backupAccount.signerDeviceName,
            pairedAt: backupAccount.pairedAt!,
            lastSigningActivity: backupAccount.lastSigningActivity,
            // Conservative default for backups written before this field existed.
            authLevel: withDefaultAuthLevel(backupAccount.authLevel),
          };

          const keyless =
            await AccountSecureStorage.storeKeylessAccountForRestore(
              remoteSignerAccount,
              creationGen,
              'restore',
              undefined,
              undefined,
              guard
            );
          stored = keyless;
          noteMetadataOnly(keyless.undo);
          account = remoteSignerAccount;
          break;
        }

        case AccountType.FALCON: {
          const base = {
            id: backupAccount.id,
            address: backupAccount.address,
            label: backupAccount.label,
            color: backupAccount.color,
            isHidden: backupAccount.isHidden,
            createdAt: backupAccount.createdAt,
            lastUsed: new Date().toISOString(),
            avatarUrl: backupAccount.avatarUrl,
          };
          if (backupAccount.withoutKey === true) {
            // The file does not hold this account's key: added as Watch Only.
            const asWatch: WatchAccountMetadata = {
              ...base,
              publicKey: backupAccount.publicKey,
              type: AccountType.WATCH,
            };
            const keyless =
              await AccountSecureStorage.storeKeylessAccountForRestore(
                asWatch,
                creationGen,
                'restore',
                undefined,
                undefined,
                guard
              );
            stored = keyless;
            noteMetadataOnly(keyless.undo);
            account = asWatch;
            record.withoutKey = 'watch-only';
            break;
          }
          // The slot holds the 32 bytes of entropy the phrase encodes. The
          // account is derived again here: the file was checked before any
          // write, and the record is stored only under what its key derives.
          const entropy = algosdk.seedFromMnemonic(backupAccount.mnemonic!);
          let falconAccount: FalconAccountMetadata;
          try {
            const derived = deriveFalcon(entropy);
            if (
              derived.address !== backupAccount.address ||
              derived.salt !== backupAccount.salt
            ) {
              throw new BackupError(
                POST_QUANTUM_RECORD_MISMATCH,
                'INVALID_FILE_FORMAT'
              );
            }
            const derivedFrom = backupAccount.derivedFrom;
            falconAccount = {
              ...base,
              address: derived.address,
              publicKey: addressBytesHex(derived.address),
              type: AccountType.FALCON,
              scheme: 'f1',
              salt: derived.salt,
              // From the derivation checked just above, never the file.
              falconPublicKey: falconPublicKeyHex(derived.publicKey),
              importedAt: backupAccount.importedAt,
              ...(typeof derivedFrom?.accountId === 'string' &&
              typeof derivedFrom.address === 'string'
                ? {
                    derivedFrom: {
                      accountId: derivedFrom.accountId,
                      address: derivedFrom.address,
                    },
                  }
                : {}),
              hasBackup: backupAccount.hasBackup ?? false,
              // Verification belongs to this device's user, never to a file.
              backupVerified: false,
            };
            const written = await AccountSecureStorage.storeAccountForRestore(
              falconAccount,
              entropy,
              creationGen,
              'restore',
              guard
            );
            if (written.kind === 'occupied-other') {
              record.outcome = 'rejected-slot-occupied';
              counts.records.push(record);
              continue;
            }
            stored = {
              id: written.id,
              reassigned: written.kind === 'written' && written.reassigned,
              inPlace: written.kind === 'in-place',
            };
            falconKeyByStoredId.set(written.id, derived.publicKey);
            if (written.kind === 'written') {
              pendingCreates.push({ id: written.id, token: written.token });
              tokenByStoredId.set(written.id, written.token);
            } else {
              noteMetadataOnly(written.undo);
            }
          } finally {
            entropy.fill(0);
          }
          account = falconAccount;
          break;
        }

        default:
          console.warn(`Unknown account type: ${backupAccount.type}`);
          record.outcome = 'rejected-invalid';
          counts.records.push(record);
          continue;
      }

      account.id = stored.id;
      record.outcome = stored.reassigned
        ? 'added-new-id'
        : stored.inPlace
          ? 'added-in-place'
          : 'added';
      if (stored.id !== backupAccount.id) record.storedId = stored.id;
      resultByStoredId.set(stored.id, record);
      counts.records.push(record);
      restoredAccounts.push(account);
    }

    if (restoredAccounts.length > 0) {
      const shell: Omit<Wallet, 'accounts' | 'activeAccountId'> = {
        id: `wallet_${Date.now()}`,
        version: '2.0',
        createdAt: new Date().toISOString(),
        settings: {
          theme: 'system',
          currency: 'USD',
          hideSmallBalances: false,
          requireBiometric: false,
          autoLock: 5,
          notifications: {
            transactionAlerts: true,
            priceAlerts: false,
            securityAlerts: true,
            pushNotifications: true,
          },
        },
      };

      // Merge into the latest wallet blob inside the write queue (TASK-111:
      // sanitized like every other write; TASK-220: generation-guarded so a
      // reset racing the restore aborts this commit instead of resurrecting the
      // wallet).
      persistAttempted = true;
      const merged = await MultiAccountWalletService.mergeRestoredAccounts(
        restoredAccounts,
        creationGen,
        shell
      );
      counts.deviceHadAccountsAtCommit = merged.hadAccounts;

      // A record the blob took in the meantime (another writer added the same
      // id or address after the device read): it is not added, so what this
      // attempt wrote for it is undone, and the report says so.
      for (const skip of merged.skipped) {
        const record = resultByStoredId.get(skip.id);
        if (record) {
          record.outcome =
            skip.reason === 'id' ? 'already-present' : 'kept-device-record';
          // It was not added after all, so it was not added without a key either.
          delete record.withoutKey;
        }
        const token = tokenByStoredId.get(skip.id);
        try {
          if (token !== undefined) {
            await AccountSecureStorage.deleteAccountIfAttemptMatches(
              skip.id,
              token
            );
            tokenByStoredId.delete(skip.id);
          } else {
            const undo = metadataOnly.get(skip.id);
            if (undo !== undefined) {
              await AccountSecureStorage.removeAccountMetadataOnly(undo);
            }
          }
        } catch (undoError) {
          console.warn('Restore undo failed:', redactError(undoError));
        }
        const index = pendingCreates.findIndex((p) => p.id === skip.id);
        if (index >= 0) pendingCreates.splice(index, 1);
      }
    }

    // TASK-220: metadata committed — finalize each secret this attempt wrote
    // (drop its pending-creation journal entry). The secure wipe tombstone stays
    // sticky. A metadata-only record never had a journal entry.
    // TASK-529: the v2 upgrade of the committed keys runs once, after the loop,
    // so no commit waits behind a scrypt run. A key whose commit landed is
    // final even if a later commit throws, so it is scheduled either way.
    const committed: string[] = [];
    try {
      for (const p of pendingCreates) {
        if (
          await AccountSecureStorage.commitPendingCreate(p.id, p.token, {
            upgrade: false,
          })
        ) {
          committed.push(p.id);
        }
      }
    } finally {
      if (committed.length > 0) {
        AccountSecureStorage.scheduleV2UpgradeAfterStore(committed);
      }
    }

    const typeOfRecord = new Map(accounts.map((a) => [a.id, a.type] as const));
    for (const record of counts.records) {
      if (
        record.outcome !== 'added' &&
        record.outcome !== 'added-new-id' &&
        record.outcome !== 'added-in-place'
      ) {
        continue;
      }
      counts.total++;
      // A flagged standard record that was stored as Watch Only is a Watch Only
      // account; one that took its surviving key is a standard account.
      switch (
        record.withoutKey === 'watch-only'
          ? AccountType.WATCH
          : typeOfRecord.get(record.id)
      ) {
        case AccountType.STANDARD:
          counts.standard++;
          break;
        case AccountType.WATCH:
          counts.watch++;
          break;
        case AccountType.REKEYED:
          counts.rekeyed++;
          break;
        case AccountType.LEDGER:
          counts.ledger++;
          break;
        case AccountType.REMOTE_SIGNER:
          counts.remoteSigner++;
          break;
        case AccountType.FALCON: {
          counts.postQuantum++;
          const storedId = record.storedId ?? record.id;
          const publicKey = falconKeyByStoredId.get(storedId);
          const landed = restoredAccounts.find((a) => a.id === storedId);
          if (publicKey && landed?.type === AccountType.FALCON) {
            counts.falconLanded.push({
              accountId: storedId,
              address: landed.address,
              salt: landed.salt,
              publicKey,
            });
          }
          break;
        }
      }
    }
    return counts;
  } catch (error) {
    // Roll back this attempt's own writes only when no blob can have been
    // written: before the persist call, or a reset race, which storeWallet
    // throws before its write (TASK-220 DR-2). Any other persist-time or later
    // failure keeps them; an orphan journaled secret is reconciled at boot,
    // a keyless persisted account is not (TASK-421 U3).
    const rollback = !persistAttempted || error instanceof ResetRacedError;
    for (const p of rollback ? pendingCreates : []) {
      try {
        await AccountSecureStorage.deleteAccountIfAttemptMatches(p.id, p.token);
      } catch (rollbackError) {
        // TASK-415: retry this indexed, journaled id during reconciliation.
        console.warn('Restore rollback failed:', redactError(rollbackError));
      }
    }
    // Metadata written without a slot is put back to what its id had before
    // (an id this attempt added is removed); the slot is never touched.
    for (const undo of rollback ? metadataOnly.values() : []) {
      try {
        await AccountSecureStorage.removeAccountMetadataOnly(undo);
      } catch (rollbackError) {
        console.warn('Restore rollback failed:', redactError(rollbackError));
      }
    }
    if (error instanceof ResetRacedError || error instanceof BackupError)
      throw error;
    // A vault that changed while a slot was being checked is a session state:
    // the same stop as a locked vault at the start, nothing written.
    if (error instanceof VaultChangedDuringReadError) {
      throw new BackupError(
        'Unlock the wallet to restore accounts',
        'AUTHENTICATION_REQUIRED'
      );
    }
    throw new BackupError(
      `Failed to restore accounts: ${error instanceof Error ? error.message : 'Unknown error'}`,
      'RESTORE_FAILED'
    );
  }
}

/**
 * Restores never overlap. Two runs on the same file (a double tap on Confirm)
 * would each read a slot the other is about to write, and the one that loses the
 * wallet-blob merge would undo what the winner committed (its slot or its
 * account-list entry). The second run starts when the first has ended, so it
 * reads the device as the first left it and reports those records as already
 * present.
 */
let restoreChain: Promise<unknown> = Promise.resolve();

export function restoreAccounts(
  backupAccounts: BackupAccountData[],
  options: RestoreOptions = {}
): ReturnType<typeof restoreAccountsNow> {
  const run = restoreChain.then(() =>
    restoreAccountsNow(backupAccounts, options)
  );
  // The chain keeps only the order, never a result.
  restoreChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * Restore settings from backup
 */
export async function restoreSettings(
  settings: BackupSettings,
  epoch: number = wipeEpoch()
): Promise<void> {
  try {
    const keyValuePairs: [string, string][] = [];

    // Theme settings
    if (settings.theme) {
      keyValuePairs.push([STORAGE_KEYS.THEME_MODE, settings.theme.mode]);

      keyValuePairs.push([
        STORAGE_KEYS.NFT_THEME_ENABLED,
        String(settings.theme.nftThemeEnabled),
      ]);

      keyValuePairs.push([
        STORAGE_KEYS.NFT_THEME_PALETTE_INDEX,
        String(settings.theme.selectedPaletteIndex),
      ]);

      keyValuePairs.push([
        STORAGE_KEYS.NFT_THEME_BACKGROUND_ENABLED,
        String(settings.theme.backgroundImageEnabled),
      ]);

      keyValuePairs.push([
        STORAGE_KEYS.NFT_THEME_OVERLAY_INTENSITY,
        String(settings.theme.overlayIntensity),
      ]);
    }

    // Network setting
    if (settings.network) {
      keyValuePairs.push([STORAGE_KEYS.NETWORK, settings.network]);
    }

    // Security settings are never taken from a file: neither the PIN timeout
    // nor the biometric switch (TASK-504). A file does not get to loosen how
    // this device locks.

    // Asset filter settings
    if (settings.assetFilters) {
      keyValuePairs.push([
        STORAGE_KEYS.ASSET_SORT_BY,
        settings.assetFilters.sortBy,
      ]);
      keyValuePairs.push([
        STORAGE_KEYS.ASSET_SORT_ORDER,
        settings.assetFilters.sortOrder,
      ]);
      keyValuePairs.push([
        STORAGE_KEYS.ASSET_BALANCE_THRESHOLD,
        String(settings.assetFilters.balanceThreshold),
      ]);
      keyValuePairs.push([
        STORAGE_KEYS.ASSET_VALUE_THRESHOLD,
        String(settings.assetFilters.valueThreshold),
      ]);
      keyValuePairs.push([
        STORAGE_KEYS.ASSET_NATIVE_FIRST,
        String(settings.assetFilters.nativeTokensFirst),
      ]);
    }

    // Batch the other settings before queuing the wallpaper pick.
    if (keyValuePairs.length > 0) {
      await AsyncStorage.multiSet(keyValuePairs);
    }
    if (settings.theme?.nftTheme) {
      await restoreNFTThemePick(JSON.stringify(settings.theme.nftTheme), epoch);
    }
  } catch (error) {
    throw new BackupError(
      `Failed to restore settings: ${error instanceof Error ? error.message : 'Unknown error'}`,
      'RESTORE_FAILED'
    );
  }
}

/**
 * Restore friends list from backup
 */
export async function restoreFriends(friends: Friend[]): Promise<number> {
  try {
    if (!friends || friends.length === 0) {
      return 0;
    }

    await AsyncStorage.setItem(
      STORAGE_KEYS.FRIENDS_LIST,
      JSON.stringify(friends)
    );
    return friends.length;
  } catch (error) {
    console.warn('Failed to restore friends list:', error);
    return 0;
  }
}

/**
 * The Experimental flags a backup does not carry (unsupported networks, test
 * networks), as this device has them saved. Read from the saved record rather
 * than the store, which may not have finished loading it at launch; the
 * store's values are the fallback when the record can't be read.
 */
async function deviceOnlyExperimentalFlags(): Promise<{
  allowUnsupportedNetworks: boolean;
  showTestNetworks: boolean;
}> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.EXPERIMENTAL);
    const saved: unknown = raw ? JSON.parse(raw)?.state : null;
    if (saved && typeof saved === 'object') {
      const state = saved as Record<string, unknown>;
      return {
        allowUnsupportedNetworks: state.allowUnsupportedNetworks === true,
        showTestNetworks: state.showTestNetworks === true,
      };
    }
  } catch {
    // Fall back to the store below.
  }
  const live = useExperimentalStore.getState();
  return {
    allowUnsupportedNetworks: live.allowUnsupportedNetworks,
    showTestNetworks: live.showTestNetworks,
  };
}

/**
 * Restore experimental feature flags from backup. Never rejects: true when they
 * were written, false when that failed.
 */
export async function restoreExperimental(
  flags: BackupExperimentalFlags
): Promise<boolean> {
  try {
    // Zustand persist format. A backup carries only the feature flags; the
    // developer flags keep this device's values rather than being reset to
    // off.
    const experimentalState = {
      state: {
        swapEnabled: flags.swapEnabled || false,
        messagingEnabled: flags.messagingEnabled || false,
        stakingEnabled: flags.stakingEnabled || false,
        ...(await deviceOnlyExperimentalFlags()),
      },
      version: 0,
    };

    await AsyncStorage.setItem(
      STORAGE_KEYS.EXPERIMENTAL,
      JSON.stringify(experimentalState)
    );
    // The store hydrated at launch and does not read storage again: load the
    // restored record now, so the flags take effect without a restart and a
    // later toggle does not write the old values back over them.
    await useExperimentalStore.persist.rehydrate();
    return true;
  } catch (error) {
    console.warn('Failed to restore experimental flags:', error);
    return false;
  }
}

/**
 * Restore remote signer settings from backup
 *
 * SECURITY NOTE: When restoring in signer mode, a new deviceId is generated
 * to ensure each physical device has a unique identity. This prevents issues
 * where multiple devices might share the same deviceId after a backup is
 * restored to a different device.
 */
export async function restoreRemoteSignerSettings(
  settings: BackupRemoteSignerSettings | undefined
): Promise<boolean> {
  // If no settings in backup, skip (backward compatibility)
  if (!settings) {
    return false;
  }

  try {
    const keyValuePairs: [string, string][] = [];

    // Restore app mode
    keyValuePairs.push([REMOTE_SIGNER_STORAGE_KEYS.APP_MODE, settings.appMode]);

    // Restore signer config (if present)
    if (settings.signerConfig) {
      // SECURITY: Always generate a new deviceId when restoring signer config
      // This ensures each physical device has a unique identity, even if:
      // - The same backup is restored to multiple devices
      // - The user switches from wallet mode to signer mode after restore
      const newDeviceId = generateDeviceId();
      const restoredConfig = {
        ...settings.signerConfig,
        deviceId: newDeviceId,
      };
      keyValuePairs.push([
        REMOTE_SIGNER_STORAGE_KEYS.SIGNER_CONFIG,
        JSON.stringify(restoredConfig),
      ]);
      console.log(
        `[Restore] Generated new device ID for restored signer config: ${newDeviceId}`
      );
    }

    // Paired signers are NOT restored (TASK-504): a pairing is trust, and a
    // file does not get to grant it. The user pairs again on this device.

    // Write all settings at once
    if (keyValuePairs.length > 0) {
      await AsyncStorage.multiSet(keyValuePairs);
    }

    return true;
  } catch (error) {
    console.warn('Failed to restore remote signer settings:', error);
    return false;
  }
}

/**
 * Full restore operation (TASK-504): add-only. It never clears anything. The
 * file's accounts are added to what the device already holds; on a device that
 * is still fresh (no PIN and no accounts) the file's display settings, friends
 * and experimental flags are taken as well, and on any other device they are
 * not touched. Those are written after the accounts are committed, so one that
 * can't be saved does not fail the restore: the rest are still written, and the
 * result says what was not saved.
 */
export async function performFullRestore(
  accounts: BackupAccountData[],
  settings: BackupSettings,
  friends: Friend[],
  experimental: BackupExperimentalFlags,
  options: RestoreOptions = {}
): Promise<RestoreResult> {
  // Stage a private copy so callers cannot change validated phrases while
  // the storage operations below are awaiting completion.
  const stagedAccounts = accounts.map((account) => ({ ...account }));
  // A device that can't use the file's post-quantum accounts, or a record
  // that doesn't derive its address, refuses the file before any write.
  await assertFalconRecordsRestorable(stagedAccounts);
  validateRetainedKeys(stagedAccounts);
  // TASK-492: a restore that straddles a wipe writes none of the file's
  // settings, friends or flags after it, and reports no success. The check
  // runs before the breadcrumb, right after the accounts step returns (fresh
  // or not), before each settings write, and once more after the last write;
  // the first that finds a wipe stops the restore with RESTORE_FAILED, so no
  // count is reported for a wiped device.
  // The caller's capture is used when given (RestoreOptions.wipeEpoch), so a
  // wipe that runs before this function starts is caught too.
  const epoch = options.wipeEpoch ?? wipeEpoch();
  // Captured beside the epoch, before the first await (or taken from the
  // caller), and passed to the accounts step, which checks its writes against
  // it: a reset that runs before that step starts refuses them, and a capture
  // taken while a wipe is running (NaN) refuses them for good.
  const resetGeneration =
    options.resetGeneration ?? AccountSecureStorage.getResetGeneration();
  const stopIfWiped = () => {
    if (wipedSince(epoch)) {
      throw new BackupError(
        'Failed to restore accounts: the wallet was deleted during the restore',
        'RESTORE_FAILED'
      );
    }
  };

  // Decide "fresh" BEFORE any account is added, from strict reads: a read
  // error stops the restore here, with nothing written. The decision runs
  // inside a wallet-queue task on the re-read blob (no PIN, no accounts, empty
  // account list, journal and quarantine set, no breadcrumb; DOC-507 section 1
  // rule 2). It is checked again at the commit below.
  let hasPin: boolean;
  let fresh: boolean;
  try {
    hasPin = await AccountSecureStorage.hasPinStrict();
    fresh = await MultiAccountWalletService.isDeviceFreshStrict();
  } catch (error) {
    throw new BackupError(
      `Failed to restore accounts: ${error instanceof Error ? error.message : 'Unknown error'}`,
      'RESTORE_FAILED'
    );
  }

  // TASK-213 (restore-before-PIN false-lockout fix): with no PIN, set the
  // durable plaintext breadcrumb BEFORE any key-bearing (STANDARD) account is
  // persisted below. Restore writes key material with NO PIN yet (the user sets
  // it afterward on SecuritySetup). A cold-kill in that window would otherwise
  // boot into the fail-closed recovery screen (whose Reset WIPES this
  // just-restored wallet); the breadcrumb lets checkInitialAuthState route to
  // SecuritySetup (resume PIN setup) instead. setupPin clears it on success.
  stopIfWiped();
  if (!hasPin) {
    await markPinSetupPending();
  }

  const accountCounts = await restoreAccounts(stagedAccounts, {
    ...options,
    resetGeneration,
  });
  // A wipe during the accounts step deleted what it added.
  stopIfWiped();

  // The device was fresh when this restore began; if another writer put an
  // account on the wallet before our commit, it is not fresh now, and the file
  // changes accounts only. A stale "fresh" can only affect display settings: a
  // fresh restore never sets a PIN or protection state from the file.
  fresh = fresh && !accountCounts.deviceHadAccountsAtCommit;

  let remoteSignerSettingsRestored = false;
  let friendsCount = 0;
  let settingsRestored = false;
  let friendsNotRestored = 0;
  if (fresh) {
    // None of these writes goes through a store with its own wipe check: each
    // writes AsyncStorage directly.
    stopIfWiped();
    let displaySettingsRestored = true;
    try {
      await restoreSettings(settings, epoch);
    } catch (error) {
      displaySettingsRestored = false;
      console.warn('Failed to restore settings:', redactError(error));
    }
    // Outside the catch: a write that failed because of a wipe stops here.
    stopIfWiped();
    remoteSignerSettingsRestored = await restoreRemoteSignerSettings(
      settings.remoteSigner
    );
    stopIfWiped();
    friendsCount = await restoreFriends(friends);
    friendsNotRestored = (friends?.length ?? 0) - friendsCount;
    stopIfWiped();
    const experimentalRestored = await restoreExperimental(experimental);
    settingsRestored =
      displaySettingsRestored &&
      // False also when the file has no signer settings, which is no failure.
      (remoteSignerSettingsRestored || !settings.remoteSigner) &&
      experimentalRestored;
  }
  // After the last write: a wipe that started during it reports no success.
  stopIfWiped();

  // In the background, never part of the restore's outcome: look for funds
  // at the other salts of each post-quantum key the restore added (it runs
  // only off a signer device, with Falcon ready). One scan at a time,
  // each after the last one's lookups have settled (not just its result,
  // which a cancel or the time box resolves early), so the per-network
  // request limit holds across them. A cancel (dismissing the notice, a new
  // notice) or a wipe stops the queue: no further scan starts. A scan already
  // running (a background re-run shows nothing while it runs) is cancelled
  // first, so it never runs alongside this queue; before the queue captures
  // the generation, so that cancel does not stop the queue itself.
  if (accountCounts.falconLanded.length > 0) cancelBackgroundSaltScans();
  const scanGeneration = saltScanGeneration();
  const scansStopped = () =>
    saltScanGeneration() !== scanGeneration || wipedSince(epoch);
  let scans = Promise.resolve();
  for (const landed of accountCounts.falconLanded) {
    scans = scans.then(async () => {
      if (scansStopped()) return;
      try {
        const result = await startBackgroundSaltScan({
          ...landed,
          source: 'file',
          queuedEpoch: epoch,
        });
        await result?.settled;
      } catch (error) {
        console.warn('Post-quantum salt scan failed:', redactError(error));
      }
    });
  }
  void scans;

  return {
    records: accountCounts.records,
    accountCount: accountCounts.total,
    ledgerAccountCount: accountCounts.ledger,
    standardAccountCount: accountCounts.standard,
    watchAccountCount: accountCounts.watch,
    rekeyedAccountCount: accountCounts.rekeyed,
    remoteSignerAccountCount: accountCounts.remoteSigner,
    postQuantumAccountCount: accountCounts.postQuantum,
    duplicateAccountsDropped: accountCounts.duplicatesDropped,
    freshDevice: fresh,
    settingsRestored,
    friendsCount,
    friendsNotRestored,
    remoteSignerSettingsRestored,
    // Pairings are never taken from a file (a pairing is trust). The count lets
    // a FRESH restore's report say so when the file held any. On a restore that
    // is not fresh nothing of the file's signer settings is taken or claimed, so
    // the count is 0 and the line would be false.
    pairedSignersNotRestored: fresh
      ? (settings.remoteSigner?.pairedSigners?.length ?? 0)
      : 0,
  };
}
