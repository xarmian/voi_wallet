import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import algosdk from 'algosdk';
import { canonicalAddress } from '@/utils/canonicalAddress';
import { Buffer } from 'buffer';
import { storage, secureStorage } from '../../platform';
import {
  WalletAccount,
  WalletInfo,
  AccountType,
  AccountMetadata,
  StandardAccountMetadata,
  WatchAccountMetadata,
  RekeyedAccountMetadata,
  LedgerAccountMetadata,
  RemoteSignerAccountMetadata,
  FalconAccountMetadata,
  PendingUpgrade,
  CreateAccountRequest,
  ImportFalconAccountRequest,
  ImportAccountRequest,
  ImportAuthAccountRequest,
  ImportLedgerAccountRequest,
  DetectLedgerAccountsRequest,
  LedgerAccountDiscoveryResult,
  AddWatchAccountRequest,
  DetectRekeyedAccountRequest,
  ImportRemoteSignerAccountRequest,
  AccountNotFoundError,
  AccountDeletionPreconditionError,
  AccountDeletionExpectation,
  AccountExistsError,
  FoundRestoreUnconfirmedError,
  InvalidAddressError,
  InvalidMnemonicError,
  LedgerAccountError,
  LedgerDeviceNotConnectedError,
  RekeyVerificationError,
  ResetRacedError,
  Wallet,
  WalletSettings,
  withDefaultAuthLevel,
  classifyKeyHolding,
  isBackupVerified,
} from '@/types/wallet';
import {
  AccountSecureStorage,
  type RepairResult,
  VaultChangedDuringReadError,
} from '../secure/AccountSecureStorage';
import { canTransferOwnKey, isOwnKeyType } from './ownKeyCustody';
import {
  REKEYED_KEY_REPAIR_LOCKED_COPY,
  REKEYED_KEY_REPAIR_NOT_ELIGIBLE_COPY,
  REKEYED_KEY_REPAIR_SKIPPED_COPY,
  REKEYED_KEY_REPAIR_SLOT_OCCUPIED_COPY,
  REKEYED_KEY_REPAIR_UNCONFIRMED_COPY,
  RekeyedKeyRepairError,
} from './rekeyedKeyRepairError';
import {
  FALCON_SIGNER_BUSY_COPY,
  FALCON_SIGNER_UPGRADE_PENDING_COPY,
  tryLockFalconKey,
} from './falconKeyLock';
import { invalidateAccountSubscribePasses } from '@/services/notifications/subscribePass';
import { ledgerTransportService } from '@/services/ledger/transport';
import type { LedgerDeviceInfo } from '@/services/ledger/transport';
import { ledgerAlgorandService } from '@/services/ledger/algorand';
import { NetworkService } from '@/services/network';
import type { LedgerAccountDerivation } from '@/services/ledger/algorand';
import { redactAddress, redactError } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';
import { keyBelongsToAddress, seedDerivedAddress } from '@/utils/keyIdentity';
import {
  deriveFalcon,
  falconPublicKeyHex,
} from '@/services/secure/falcon/falconKeys';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import {
  POST_QUANTUM_NEEDS_PIN_COPY,
  POST_QUANTUM_REPAIR_CHANGED_COPY,
  POST_QUANTUM_REPAIR_LOCKED_COPY,
  POST_QUANTUM_REPAIR_RECORD_INCOMPLETE_COPY,
  POST_QUANTUM_REPAIR_SKIPPED_COPY,
  POST_QUANTUM_REPAIR_SLOT_OCCUPIED_COPY,
  POST_QUANTUM_REPAIR_UNCONFIRMED_COPY,
  POST_QUANTUM_REPAIR_WATCH_CHANGED_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
  PostQuantumRefusedError,
  PostQuantumRepairUnconfirmedError,
  postQuantumAddressTakenCopy,
  postQuantumRepairTakenCopy,
} from '@/services/secure/falcon/postQuantum';
import { WriteOutcomeUnknownError } from '@/services/secure/boundedWrites';

/**
 * F-22 (TASK-179) — getCurrentWallet() memoization.
 *
 * getCurrentWallet() sits on the cold-boot path AND every signing/key-retrieval
 * and WalletConnect flow (43 call sites). Each call re-parsed the whole wallet
 * blob, scanned every account for a legacy mnemonic, ran algosdk.isValidAddress
 * (base32 decode + SHA-512/256 checksum) on every account, and merged settings —
 * identical work on an unchanged blob (~40-50 checksum hashes per cold boot).
 *
 * This memo caches ONLY the parsed/healed/validated Wallet, keyed on the exact
 * raw stored string. Because this feeds signing (a stale wallet after a
 * restore/reset/rekey must NEVER be signed), it holds to these invariants:
 *   1. The current stored raw string is read on EVERY call (never cached), so
 *      external wipes/rewrites that bypass this service (a reset that removes
 *      voi_wallet_metadata directly, and migrateLegacyValue rewriting it) are
 *      always observed. A null read busts
 *      the memo and returns null (no stale wallet survives a reset).
 *   2. Cache HIT only when the raw string is byte-identical to the cached key;
 *      any change (including removal) re-parses.
 *   3. Every return is a DEEP CLONE — callers mutate the returned wallet in place
 *      before persisting, so a shared reference would corrupt the cache.
 *   4. The legacy/unsanitized read (a blob still carrying a per-account mnemonic)
 *      is NEVER memoized: its raw string would become the cache key and retain a
 *      secret. Only the sanitized path is cached (persisted blobs are
 *      mnemonic-stripped at write time), so the memo holds no key material.
 *   5. Concurrent cold-boot loads of the same raw string collapse into one parse
 *      via in-flight promise dedup (mirrors walletStore's balanceLoadsInFlight).
 */
let cachedWalletRawString: string | null = null;
let cachedWallet: Wallet | null = null;
const getCurrentWalletParsesInFlight = new Map<
  string,
  Promise<Wallet | null>
>();

/**
 * Account fields that carry key material and must NEVER be retained in the module
 * memo or become a cache/in-flight key. `mnemonic` is the persisted schema's only
 * secret (StandardAccountMetadata); `privateKey` is checked as defense-in-depth
 * against a corrupt/legacy/tampered blob that carries key material on a mistyped
 * or malformed account object — a type-gated check would miss it, so detection is
 * type-AGNOSTIC and fails closed on ANY account.
 */
const SECRET_ACCOUNT_FIELDS = ['mnemonic', 'privateKey'] as const;

/**
 * TASK-212 — write-vs-wipe serialization for the wallet-metadata blob.
 *
 * getCurrentWallet() performs read-repair WRITES (legacy-mnemonic strip,
 * heal-on-read address repair) while processing a just-read blob. A concurrent
 * reset/restore can wipe voi_wallet_metadata BETWEEN that read and the pending
 * write; the in-flight write would then re-persist (resurrect) the stale
 * metadata after the wipe. Two coordinated mechanisms close the race:
 *
 *   1. A reset EPOCH bumped synchronously by every wipe funneled through the
 *      service (clearAllWallets — restore now routes through it too). A
 *      read-repair write captures the epoch at read time and is SKIPPED if a
 *      wipe bumped it in the meantime. It never applies to intentional writes
 *      (createWallet / addAccount / persistRestoredWallet), which must persist.
 *   2. A single write CHAIN that serializes every WALLET_KEY mutation (writes
 *      AND wipes) so a write and a wipe can never interleave at the storage
 *      layer — regardless of the storage adapter's ordering guarantees. If a
 *      read-repair write did slip past the epoch check, the wipe enqueued after
 *      it still runs last and wins.
 */
/** Bound on the legacy keychain read a mutation makes on the write chain. */
const LEGACY_READ_ON_CHAIN_MS = 5000;
/**
 * Same bound on the off-chain legacy reads: getCurrentWallet's migration read
 * (TASK-443) and the strict boot probes' read (TASK-450).
 */
const LEGACY_READ_OFF_CHAIN_MS = 5000;
let walletResetEpoch = 0;
let walletWriteChain: Promise<unknown> = Promise.resolve();

/** beginSaltRescan's updater found nothing to count: it writes nothing. */
class NoSaltRescan extends Error {}

export class MultiAccountWalletService {
  private static readonly STORAGE_PREFIX = 'voi_account_';
  private static readonly WALLET_KEY = 'voi_wallet_metadata';
  // TASK-212: durable "wallet was intentionally wiped" tombstone. Persisted in
  // general storage (survives app restart, unlike the in-memory reset epoch) and
  // set by clearAllWallets in the same chain task that removes the primary blob.
  // migrateLegacyValue refuses to resurrect a wallet from a surviving legacy
  // secure-store copy while this is set (it BAILS when set, so it never itself
  // clears it); a storeWallet primary write (createWallet / restore / any
  // intentional write) clears it, marking the wiped state over. Closes the
  // wipe→migration resurrection gap (incl. across a restart) without keeping the
  // legacy delete on the write chain.
  private static readonly WIPE_TOMBSTONE_KEY = 'voi_wallet_wiped';

  // Account Management Methods
  static async createStandardAccount(
    request: CreateAccountRequest
  ): Promise<StandardAccountMetadata> {
    // Captured before the first await, so a creation that starts while a wipe
    // is running is refused even if the wipe ends before it writes.
    const creationGen = AccountSecureStorage.getResetGeneration();
    try {
      const account = algosdk.generateAccount();
      const mnemonic = algosdk.secretKeyToMnemonic(account.sk);

      const accountMetadata: StandardAccountMetadata = {
        id: this.generateAccountId(),
        // algosdk 3 returns an `Address` object; persist the 58-char base32
        // string so the stored value stays Pera/Algorand-wallet compatible.
        address: account.addr.toString(),
        publicKey: Buffer.from(account.sk.slice(32)).toString('hex'),
        type: AccountType.STANDARD,
        label: request.label || `Account ${(await this.getAccountCount()) + 1}`,
        color: request.color || this.generateAccountColor(),
        isHidden: false,
        createdAt: new Date().toISOString(),
        lastUsed: new Date().toISOString(),
        mnemonic,
        hasBackup: false,
        // TASK-45/DR-11: a freshly generated account has never been confirmed by
        // the user. Only the verification quiz may flip this to true.
        backupVerified: false,
      };

      await this.storeNewKeyedAccount(accountMetadata, account.sk, creationGen);
      return accountMetadata;
    } catch (error) {
      // Preserve ResetRacedError so the UI can show "wallet was reset — creation
      // cancelled" instead of a generic failure.
      if (error instanceof ResetRacedError) {
        throw error;
      }
      throw new Error(
        `Failed to create account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /** Prepare a recovery phrase without deriving a Falcon key or writing an account. */
  static async prepareFalconAccount(): Promise<{ mnemonic: string }> {
    if (!(await AccountSecureStorage.hasPinStrict())) {
      throw new Error(POST_QUANTUM_NEEDS_PIN_COPY);
    }
    if (!(await whenFalconReady())) {
      throw new Error(POST_QUANTUM_UNAVAILABLE_COPY);
    }
    let entropy: Uint8Array | undefined;
    try {
      const generated = algosdk.generateAccount();
      try {
        entropy = generated.sk.slice(0, 32);
      } finally {
        generated.sk.fill(0);
      }
      return { mnemonic: algosdk.mnemonicFromSeed(entropy) };
    } finally {
      entropy?.fill(0);
    }
  }

  /**
   * Import a post-quantum account from the 25-word phrase that encodes its 32
   * bytes of entropy. Requires a PIN, a device that passed the self-test,
   * two derivations that agree, the journaled create and a strict duplicate check on the
   * derived address. The entropy decoded from the phrase is zeroed on every
   * path.
   *
   * Returns the record and the Falcon public key (public; the restore's salt
   * scan needs it, and the record keeps it as `falconPublicKey`).
   *
   * A post-quantum record already at the derived address that this phrase
   * owns (see falconRecordForPhraseRepair) gets the key put back into its
   * slot when the slot is empty: the record is returned with `repaired: true`.
   * When requested, backup verification is recorded through markBackupVerified
   * and its committed record is returned. If verification fails, the repair
   * still succeeds with the original record and a redacted warning. Otherwise
   * nothing beyond the key is written. A slot that already holds the key keeps the
   * duplicate error; any other slot, a locked vault or an unconfirmed write
   * (a write whose outcome is unknown included) throws the repair's
   * PostQuantumRefusedError or PostQuantumRepairUnconfirmedError. Any other
   * record at that address keeps the duplicate error.
   */
  static async importFalconAccountFromMnemonic(
    request: ImportFalconAccountRequest
  ): Promise<{
    account: FalconAccountMetadata;
    publicKey: Uint8Array;
    repaired?: true;
  }> {
    // Captured before the first await (see createStandardAccount).
    const creationGen = AccountSecureStorage.getResetGeneration();
    try {
      // Decoding checks the words and the checksum; no 64-byte key is made.
      let entropy: Uint8Array;
      try {
        entropy = algosdk.seedFromMnemonic(
          this.cleanMnemonic(request.mnemonic)
        );
      } catch {
        throw new InvalidMnemonicError('Invalid mnemonic phrase');
      }
      try {
        if (!(await AccountSecureStorage.hasPinStrict())) {
          throw new Error(POST_QUANTUM_NEEDS_PIN_COPY);
        }
        if (!(await whenFalconReady())) {
          throw new Error(POST_QUANTUM_UNAVAILABLE_COPY);
        }
        const derived = deriveFalcon(entropy);
        const { address } = derived;
        // Strict and bounded, as importStandardAccount's check.
        let currentWallet: Wallet | null;
        try {
          currentWallet = await this.readWalletWithoutAddressStrict(address);
        } catch (error) {
          if (!(error instanceof AccountExistsError)) throw error;
          return await this.repairFalconSlotOnImport(
            entropy,
            derived,
            error,
            creationGen,
            request.backupVerified === true
          );
        }
        return await this.persistFalconFromEntropy(
          entropy,
          {
            label:
              request.label ||
              `Post-quantum Account ${(currentWallet?.accounts.length ?? 0) + 1}`,
            color: request.color,
            importedAt: new Date().toISOString(),
            backupVerified: request.backupVerified === true,
          },
          creationGen
        );
      } finally {
        entropy.fill(0);
      }
    } catch (error) {
      if (
        error instanceof InvalidMnemonicError ||
        error instanceof AccountExistsError ||
        error instanceof ResetRacedError ||
        error instanceof PostQuantumRefusedError ||
        error instanceof PostQuantumRepairUnconfirmedError
      ) {
        throw error;
      }
      throw new Error(
        `Failed to import account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * The phrase import found a record at the address its key derives
   * (`duplicate`). The wallet is read again strictly; when it holds a record
   * the phrase owns (falconRecordForPhraseRepair), the phrase's entropy goes
   * into that record's slot through repairFalconRecordSlot. A slot that
   * already holds the key, a record the phrase doesn't own, or a failed read
   * rethrows `duplicate` unchanged, with nothing written. A write whose
   * outcome is unknown throws PostQuantumRepairUnconfirmedError, as the
   * rekey screen's repair reports it. After a confirmed repair, verified intent
   * marks an unverified backup through markBackupVerified and returns its
   * committed record. If marking fails, a redacted warning is logged and the
   * repair still returns the original record. Without verified intent, or for
   * an already verified record, only the key is written. `entropy` is the
   * caller's to zero.
   */
  private static async repairFalconSlotOnImport(
    entropy: Uint8Array,
    derived: { address: string; salt: number; publicKey: Uint8Array },
    duplicate: AccountExistsError,
    creationGen: number,
    backupVerified: boolean
  ): Promise<{
    account: FalconAccountMetadata;
    publicKey: Uint8Array;
    repaired: true;
  }> {
    let current: Wallet | null;
    try {
      current = await this.readWalletStrict();
    } catch {
      throw duplicate;
    }
    const standardAddress = this.standardAddressOfEntropy(entropy);
    const record = this.falconRecordForPhraseRepair(
      (current?.accounts ?? []).filter(
        (acc) => acc.address === derived.address
      ),
      derived.address,
      standardAddress
    );
    if (!record) throw duplicate;
    // The key is derived again and must agree, as the journaled create's is.
    const again = deriveFalcon(entropy);
    if (
      again.address !== derived.address ||
      again.salt !== derived.salt ||
      again.publicKey.length !== derived.publicKey.length ||
      again.publicKey.some((byte, i) => byte !== derived.publicKey[i])
    ) {
      throw new Error('The post-quantum key did not derive consistently');
    }
    let outcome: 'repaired' | 'key-matches';
    try {
      outcome = await this.repairFalconRecordSlot(
        record,
        standardAddress,
        entropy,
        derived.address,
        creationGen
      );
    } catch (error) {
      // The key may be in the slot: unconfirmed, as the rekey screen says.
      if (error instanceof WriteOutcomeUnknownError) {
        throw new PostQuantumRepairUnconfirmedError(
          POST_QUANTUM_REPAIR_UNCONFIRMED_COPY
        );
      }
      throw error;
    }
    // Already holds this key: truthfully already present.
    if (outcome === 'key-matches') throw duplicate;
    let account = record;
    if (backupVerified && record.backupVerified !== true) {
      try {
        const committed = await this.markBackupVerified(
          record.id,
          derived.address
        );
        if (committed.type === AccountType.FALCON) account = committed;
      } catch (error) {
        console.warn(
          'Could not record the backup as verified after putting the post-quantum key back:',
          redactError(error)
        );
      }
    }
    return { account, publicKey: derived.publicKey, repaired: true };
  }

  /**
   * The record a phrase import may put its key back into, from the records
   * at the address the phrase's key derives (`derivedAddress`): there must be
   * exactly one, a post-quantum record at exactly that address, naming no
   * source or the phrase's own standard address. Else null.
   */
  private static falconRecordForPhraseRepair(
    atAddress: AccountMetadata[],
    derivedAddress: string,
    standardAddress: string
  ): FalconAccountMetadata | null {
    if (atAddress.length !== 1) return null;
    const record = atAddress[0];
    if (record.type !== AccountType.FALCON) return null;
    if (record.address !== derivedAddress) return null;
    if (record.derivedFrom && record.derivedFrom.address !== standardAddress) {
      return null;
    }
    return record;
  }

  /**
   * A phrase import found the phrase's standard address taken. When the one
   * record there is a rekeyed account that holds its original key, the
   * phrase's key goes back into that record's empty key slot, and its secure
   * metadata and account-list entry are written again when they are absent
   * (repairMissingKeyForRestore). Returns the record, marked as backed up when
   * `backupVerified`; a failure to mark it is a redacted warning. Returns
   * null, with nothing written, when any other record is there, the slot
   * already holds the key or the wallet can't be read: the account is a
   * duplicate. A key that wasn't added, or whose write isn't confirmed, throws
   * RekeyedKeyRepairError. ResetRacedError passes through. The derived key is
   * zeroed on every path.
   */
  static async repairRekeyedKeyFromPhrase(request: {
    mnemonic: string;
    backupVerified: boolean;
  }): Promise<RekeyedAccountMetadata | null> {
    // Captured before the first await (see createStandardAccount).
    const creationGen = AccountSecureStorage.getResetGeneration();
    const { addr, sk } = this.accountFromMnemonic(request.mnemonic);
    try {
      const address = addr.toString();
      let record: RekeyedAccountMetadata | null;
      try {
        record = this.rekeyedOwnerAt(await this.readWalletStrict(), address);
      } catch {
        return null;
      }
      if (!record) return null;
      const { id } = record;
      const refused = (copy: string) =>
        new RekeyedKeyRepairError(copy, 'refused');
      const unconfirmed = () =>
        new RekeyedKeyRepairError(
          REKEYED_KEY_REPAIR_UNCONFIRMED_COPY,
          'unconfirmed'
        );
      let result: RepairResult;
      try {
        result = await AccountSecureStorage.repairMissingKeyForRestore(
          record,
          sk,
          creationGen,
          async () =>
            this.rekeyedOwnerAt(await this.readWalletStrict(), address)?.id ===
            id,
          { recreateMissingRecord: true }
        );
      } catch (error) {
        // The repair throws this only before the key is written.
        if (error instanceof VaultChangedDuringReadError) {
          throw refused(REKEYED_KEY_REPAIR_LOCKED_COPY);
        }
        if (error instanceof WriteOutcomeUnknownError) throw unconfirmed();
        throw error;
      }
      switch (result.kind) {
        case 'repaired':
          break;
        case 'not-empty':
          if (result.state === 'key-matches') return null;
          throw refused(REKEYED_KEY_REPAIR_SLOT_OCCUPIED_COPY);
        case 'not-eligible':
          throw refused(REKEYED_KEY_REPAIR_NOT_ELIGIBLE_COPY);
        case 'skipped':
          throw refused(REKEYED_KEY_REPAIR_SKIPPED_COPY);
        case 'unconfirmed':
          throw unconfirmed();
      }
      if (request.backupVerified) {
        try {
          const committed = await this.markBackupVerified(id, address);
          if (committed.type === AccountType.REKEYED) return committed;
        } catch (error) {
          console.warn(
            "Could not record the backup as verified after putting a rekeyed account's key back:",
            redactError(error)
          );
        }
      }
      return record;
    } finally {
      sk.fill(0);
    }
  }

  /**
   * The rekeyed record at `address` that holds its original key, when it is
   * the only record there. Else null.
   */
  private static rekeyedOwnerAt(
    wallet: Wallet | null,
    address: string
  ): RekeyedAccountMetadata | null {
    const there = (wallet?.accounts ?? []).filter(
      (acc) => acc.address === address
    );
    const record = there[0];
    return there.length === 1 &&
      record.type === AccountType.REKEYED &&
      record.originalOwner === true
      ? record
      : null;
  }

  /** The standard (ed25519) address of 32 bytes of phrase entropy. */
  private static standardAddressOfEntropy(entropy: Uint8Array): string {
    const account = algosdk.mnemonicToSecretKey(
      algosdk.mnemonicFromSeed(entropy)
    );
    try {
      return account.addr.toString();
    } finally {
      account.sk.fill(0);
    }
  }

  /**
   * The journaled create of a post-quantum record for 32 bytes of entropy,
   * shared by create and phrase import. The key is derived twice, and the two
   * derivations must agree on address, salt and public key, or nothing is
   * stored. The record keeps the agreed Falcon public key (`falconPublicKey`).
   * `entropy` is zeroed on every path (persistNewKeyedAccount).
   */
  private static async persistFalconFromEntropy(
    entropy: Uint8Array,
    fields: {
      label: string;
      color?: string;
      isHidden?: boolean;
      importedAt?: string;
      backupVerified: boolean;
      derivedFrom?: { accountId: string; address: string };
    },
    creationGen: number
  ): Promise<{ account: FalconAccountMetadata; publicKey: Uint8Array }> {
    try {
      const first = deriveFalcon(entropy);
      const second = deriveFalcon(entropy);
      if (
        first.address !== second.address ||
        first.salt !== second.salt ||
        first.publicKey.length !== second.publicKey.length ||
        first.publicKey.some((byte, i) => byte !== second.publicKey[i])
      ) {
        throw new Error('The post-quantum key did not derive consistently');
      }
      const now = new Date().toISOString();
      const account: FalconAccountMetadata = {
        id: this.generateAccountId(),
        address: first.address,
        publicKey: Buffer.from(
          algosdk.decodeAddress(first.address).publicKey
        ).toString('hex'),
        type: AccountType.FALCON,
        scheme: 'f1',
        salt: first.salt,
        falconPublicKey: falconPublicKeyHex(first.publicKey),
        label: fields.label,
        color: fields.color || this.generateAccountColor(),
        isHidden: fields.isHidden === true,
        createdAt: now,
        ...(fields.importedAt ? { importedAt: fields.importedAt } : {}),
        lastUsed: now,
        hasBackup: false,
        backupVerified: fields.backupVerified,
        ...(fields.derivedFrom ? { derivedFrom: fields.derivedFrom } : {}),
      };
      await this.storeNewKeyedAccount(account, entropy, creationGen);
      return { account, publicKey: first.publicKey };
    } finally {
      entropy.fill(0);
    }
  }

  /**
   * The post-quantum signer an account upgrades to: the FALCON record for the
   * key derived from the first 32 bytes of the account's own ed25519 key, the
   * entropy its 25-word phrase encodes, so the account's existing backup
   * restores both. The key is read behind authentication (`pin`, or the
   * unlocked vault) and must belong to the account before anything else
   * happens. The record names its source (`derivedFrom`), is labelled after
   * it, and copies its backup verification.
   *
   * A FALCON record already at the derived address (a retried upgrade, or the
   * same phrase imported) is reused unchanged when it names this account or no
   * source; one that names another account, or another kind of account at
   * that address, is refused. With `expectedAddress` (a repair), a derived
   * address other than it is refused before any write. The key read and every
   * entropy copy are zeroed.
   *
   * With `repair` (which needs `expectedAddress`), the record `recordId` must
   * be the one record at that address when it is read again after the key
   * check; see repairFalconSignerRecord for what is done to it.
   *
   * The checks made before any write throw PostQuantumRefusedError (same
   * copy as before for the upgrade): a restore passes those on as they are and
   * words every other failure from the wallet it reads afterwards.
   */
  static async createFalconSignerFor(
    accountId: string,
    pin?: string,
    options: { expectedAddress?: string; repair?: { recordId: string } } = {}
  ): Promise<{ account: FalconAccountMetadata; created: boolean }> {
    // Captured before the first await (see createStandardAccount).
    const creationGen = AccountSecureStorage.getResetGeneration();
    if (options.repair && options.expectedAddress === undefined) {
      throw new PostQuantumRefusedError(
        'A post-quantum key repair needs the address it repairs'
      );
    }
    if (!(await AccountSecureStorage.hasPinStrict())) {
      throw new PostQuantumRefusedError(POST_QUANTUM_NEEDS_PIN_COPY);
    }
    if (!(await whenFalconReady())) {
      throw new PostQuantumRefusedError(POST_QUANTUM_UNAVAILABLE_COPY);
    }
    const before = await this.readWalletStrict();
    const source = before?.accounts.find((acc) => acc.id === accountId);
    if (!source || !isOwnKeyType(source)) {
      throw new PostQuantumRefusedError(
        "This account can't be upgraded: it has no key of its own here"
      );
    }

    let secretKey: Uint8Array | null = null;
    let entropy: Uint8Array | null = null;
    try {
      secretKey = await AccountSecureStorage.getPrivateKey(source.id, pin);
      if (!keyBelongsToAddress(secretKey, source.address)) {
        throw new PostQuantumRefusedError(
          "This account's stored key doesn't match its address. Nothing was changed."
        );
      }
      entropy = secretKey.slice(0, 32);
      const { address } = deriveFalcon(entropy);
      if (
        options.expectedAddress !== undefined &&
        address !== options.expectedAddress
      ) {
        throw new PostQuantumRefusedError(
          "This account's key doesn't derive that post-quantum address. Nothing was changed."
        );
      }

      // Read again: the key read can wait on a prompt.
      const current = await this.readWalletStrict();
      if (options.repair) {
        return await this.repairFalconSignerRecord(
          source,
          entropy,
          address,
          options.repair.recordId,
          current,
          creationGen
        );
      }
      const existing = current?.accounts.find((acc) => acc.address === address);
      if (existing) {
        if (existing.type !== AccountType.FALCON) {
          throw new AccountExistsError(
            postQuantumAddressTakenCopy(existing.type)
          );
        }
        if (
          existing.derivedFrom &&
          existing.derivedFrom.address !== source.address
        ) {
          throw new AccountExistsError(
            'This post-quantum key is already in the wallet for another account.'
          );
        }
        return { account: existing, created: false };
      }

      const name = source.label?.trim() || this.shortAddress(source.address);
      const { account } = await this.persistFalconFromEntropy(
        entropy,
        {
          label: `${name} · post-quantum key`,
          backupVerified: isBackupVerified(source),
          derivedFrom: { accountId: source.id, address: source.address },
        },
        creationGen
      );
      return { account, created: true };
    } finally {
      secretKey?.fill(0);
      entropy?.fill(0);
    }
  }

  /**
   * The repair half of createFalconSignerFor, after the key read, the
   * ownership check and the derive-equals-expected check. `recordId` must be
   * the one record at `address` in `current` (read after the key), and:
   *  - a FALCON record (naming this account or no source) gets `entropy` put
   *    back into its slot through AccountSecureStorage's restore repair, which
   *    writes only into an empty slot and reads the key back. A slot that
   *    already re-derives the address is left alone; any other occupied slot is
   *    refused, never overwritten;
   *  - a WATCH record is deleted (keyless: the delete rechecks under the
   *    storage mutex that it holds no secret), then the FALCON record is
   *    created through the journaled create, keeping the watch account's
   *    label, colour and hidden setting, and made active if the watch account
   *    was. A crash or a failed create between the two leaves no record at
   *    the address, which the repair handles, and loses those: the record it
   *    then makes is named after the account.
   * Any other record is refused. A refusal made before anything is written
   * throws PostQuantumRefusedError. A key put back that then reads back as
   * another key, or can't be read back, throws PostQuantumRepairUnconfirmedError.
   * A journal finishing failure after the new record committed is logged;
   * other failures are passed on as they are, for the restore to word from
   * the wallet it reads afterwards. `entropy` is the caller's to zero.
   */
  private static async repairFalconSignerRecord(
    source: AccountMetadata,
    entropy: Uint8Array,
    address: string,
    recordId: string,
    current: Wallet | null,
    creationGen: number
  ): Promise<{ account: FalconAccountMetadata; created: boolean }> {
    const atAddress = (current?.accounts ?? []).filter(
      (acc) => acc.address === address
    );
    const record = atAddress[0];
    if (atAddress.length !== 1 || record.id !== recordId) {
      throw new PostQuantumRefusedError(POST_QUANTUM_REPAIR_CHANGED_COPY);
    }

    if (record.type === AccountType.FALCON) {
      await this.repairFalconRecordSlot(
        record,
        source.address,
        entropy,
        address,
        creationGen
      );
      return { account: record, created: false };
    }

    if (record.type !== AccountType.WATCH) {
      throw new PostQuantumRefusedError(
        postQuantumRepairTakenCopy(record.type)
      );
    }
    const wasActive = current?.activeAccountId === record.id;
    try {
      await this.deleteAccount(record.id, {
        address,
        type: AccountType.WATCH,
        keyless: true,
      });
    } catch (error) {
      // Both checks that throw this run before anything is deleted.
      if (error instanceof AccountDeletionPreconditionError) {
        throw new PostQuantumRefusedError(
          POST_QUANTUM_REPAIR_WATCH_CHANGED_COPY
        );
      }
      throw error;
    }
    const name = source.label?.trim() || this.shortAddress(source.address);
    const { account } = await this.persistFalconFromEntropy(
      entropy,
      {
        label: record.label?.trim()
          ? record.label
          : `${name} · post-quantum key`,
        ...(record.color ? { color: record.color } : {}),
        isHidden: record.isHidden === true,
        backupVerified: isBackupVerified(source),
        derivedFrom: { accountId: source.id, address: source.address },
      },
      creationGen
    );
    if (wasActive) {
      try {
        await this.setActiveAccount(account.id);
      } catch (error) {
        // The record is created; only the active choice is left behind.
        console.warn(
          'Could not make the restored post-quantum key active:',
          redactError(error)
        );
      }
    }
    return { account, created: true };
  }

  /**
   * Puts `entropy` back into the slot of the post-quantum record `record` at
   * `address`, for the account at `sourceAddress` (a record naming another
   * source is refused). Through AccountSecureStorage's restore repair, which
   * writes only into an empty slot and reads the key back, while `record`
   * stays the one post-quantum record at `address`. 'repaired': the key was
   * put back; 'key-matches': the slot already held it, nothing was written.
   * A refusal made before any write throws PostQuantumRefusedError; a key put
   * back that reads back as another key, or can't be read back, throws
   * PostQuantumRepairUnconfirmedError. Any other failure is passed on as it
   * is. `entropy` is the caller's to zero.
   */
  private static async repairFalconRecordSlot(
    record: FalconAccountMetadata,
    sourceAddress: string,
    entropy: Uint8Array,
    address: string,
    creationGen: number
  ): Promise<'repaired' | 'key-matches'> {
    if (record.derivedFrom && record.derivedFrom.address !== sourceAddress) {
      throw new PostQuantumRefusedError(
        'This post-quantum key is already in the wallet for another account.'
      );
    }
    // Whether the recheck below found the record changed: then a
    // 'not-eligible' answer means that, not an incomplete record.
    let changed = false;
    let result: RepairResult;
    try {
      result = await AccountSecureStorage.repairMissingKeyForRestore(
        record,
        entropy,
        creationGen,
        async () => {
          // Still the one record at this address, and still post-quantum.
          const fresh = await this.readWalletStrict();
          const now = (fresh?.accounts ?? []).filter(
            (acc) => acc.address === address
          );
          const same =
            now.length === 1 &&
            now[0].id === record.id &&
            now[0].type === AccountType.FALCON;
          changed = !same;
          return same;
        }
      );
    } catch (error) {
      // The repair throws this only before its write.
      if (error instanceof VaultChangedDuringReadError) {
        throw new PostQuantumRefusedError(POST_QUANTUM_REPAIR_LOCKED_COPY);
      }
      throw error;
    }
    switch (result.kind) {
      case 'repaired':
        return 'repaired';
      case 'not-empty':
        if (result.state === 'key-matches') {
          return 'key-matches';
        }
        throw new PostQuantumRefusedError(
          POST_QUANTUM_REPAIR_SLOT_OCCUPIED_COPY
        );
      case 'not-eligible':
        throw new PostQuantumRefusedError(
          changed
            ? POST_QUANTUM_REPAIR_CHANGED_COPY
            : POST_QUANTUM_REPAIR_RECORD_INCOMPLETE_COPY
        );
      case 'skipped':
        // Nothing reached the slot: refused before the write, or a write
        // that failed and read back empty.
        throw new PostQuantumRefusedError(POST_QUANTUM_REPAIR_SKIPPED_COPY);
      case 'unconfirmed':
        // Written, then read back as another key or not at all: the slot is
        // filled, but not known to hold this key.
        throw new PostQuantumRepairUnconfirmedError(
          POST_QUANTUM_REPAIR_UNCONFIRMED_COPY
        );
    }
  }

  /** The 6...4 form of an address used in labels. */
  private static shortAddress(address: string): string {
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
  }

  /**
   * Record an upgrade rekey to a post-quantum record before it is submitted.
   * The read-modify-write runs on the wallet write chain. Refused for a record
   * that isn't post-quantum or is gone, so a caller never submits without it.
   */
  static async addPendingUpgrade(
    falconAccountId: string,
    marker: PendingUpgrade
  ): Promise<void> {
    const readEpoch = walletResetEpoch;
    await this.storeWallet((current) => {
      if (!current) throw new Error('No wallet found');
      const index = current.accounts.findIndex(
        (acc) => acc.id === falconAccountId
      );
      const record = current.accounts[index];
      if (!record || record.type !== AccountType.FALCON) {
        throw new AccountNotFoundError(
          `Post-quantum account not found: ${falconAccountId}`
        );
      }
      const markers = (record.pendingUpgrades ?? []).filter(
        (m) => m.txId !== marker.txId || m.networkId !== marker.networkId
      );
      current.accounts[index] = {
        ...record,
        pendingUpgrades: [...markers, { ...marker }],
      };
      return current;
    }, readEpoch);
  }

  /**
   * Remove an upgrade marker once its rekey has landed or can no longer land.
   * A record or marker that is already gone is not an error.
   */
  static async clearPendingUpgrade(
    falconAccountId: string,
    marker: Pick<PendingUpgrade, 'sourceAddress' | 'networkId' | 'txId'>
  ): Promise<void> {
    const readEpoch = walletResetEpoch;
    await this.storeWallet((current) => {
      if (!current) throw new Error('No wallet found');
      const index = current.accounts.findIndex(
        (acc) => acc.id === falconAccountId
      );
      const record = current.accounts[index];
      if (!record || record.type !== AccountType.FALCON) return current;
      const kept = (record.pendingUpgrades ?? []).filter(
        (m) =>
          m.txId !== marker.txId ||
          m.networkId !== marker.networkId ||
          m.sourceAddress !== marker.sourceAddress
      );
      const next: FalconAccountMetadata = { ...record };
      if (kept.length > 0) next.pendingUpgrades = kept;
      else delete next.pendingUpgrades;
      current.accounts[index] = next;
      return current;
    }, readEpoch);
  }

  static async importStandardAccount(
    request: ImportAccountRequest
  ): Promise<StandardAccountMetadata> {
    // Captured before the first await (see createStandardAccount).
    const creationGen = AccountSecureStorage.getResetGeneration();
    try {
      // The mnemonic path yields an algosdk 3 `Account` (addr is an `Address`
      // object); the private-key path builds an object whose addr is already a
      // base32 string. Allow both so `account.addr.toString()` normalizes them.
      let account: {
        sk: Uint8Array;
        addr: algosdk.Address | string;
        publicKey?: Uint8Array;
      };

      if (request.mnemonic) {
        account = this.accountFromMnemonic(request.mnemonic);
        // Derive public key from secret key (last 32 bytes)
        (account as any).publicKey = account.sk.slice(32);
      } else if (request.privateKey) {
        // Handle private key import
        const privateKeyBytes = this.parsePrivateKey(request.privateKey);
        const publicKey = privateKeyBytes.slice(32);
        const address = algosdk.encodeAddress(publicKey);
        account = { sk: privateKeyBytes, addr: address, publicKey };
      } else {
        throw new Error('Either mnemonic or private key must be provided');
      }

      // Check if account already exists. Strict and bounded (audit 10-29,
      // Luna P2): findAccountByAddress -> getCurrentWallet can wait on the
      // legacy keychain without limit and turns a read failure into "no
      // wallet". A read error, a corrupt blob, a slow keychain or an
      // unmigrated legacy copy fails the import before any secret is stored.
      // (addAccountToWallet re-checks for duplicates inside the write chain.)
      const currentWallet = await this.readWalletWithoutAddressStrict(
        account.addr.toString()
      );

      const mnemonic = request.mnemonic
        ? this.cleanMnemonic(request.mnemonic)
        : algosdk.secretKeyToMnemonic(account.sk);

      const accountMetadata: StandardAccountMetadata = {
        id: this.generateAccountId(),
        // Persist the 58-char base32 string, never the algosdk `Address` object.
        address: account.addr.toString(),
        publicKey: Buffer.from(
          (account as any).publicKey ?? account.sk.slice(32)
        ).toString('hex'),
        type: AccountType.STANDARD,
        // From the strict read above, not getAccountCount (getCurrentWallet
        // can wait on the legacy keychain without limit).
        label:
          request.label ||
          `Imported Account ${(currentWallet?.accounts.length ?? 0) + 1}`,
        color: request.color || this.generateAccountColor(),
        isHidden: false,
        createdAt: new Date().toISOString(),
        importedAt: new Date().toISOString(),
        lastUsed: new Date().toISOString(),
        mnemonic,
        // LEGACY semantics, deliberately unchanged (DR-10): this only records
        // that a mnemonic was supplied. It is NOT a verification signal.
        hasBackup: !!request.mnemonic,
        // TASK-45/DR-11: the ONE place a caller may assert verification, and only
        // via an explicit literal `true`: on quiz success or (TASK-556) for a
        // phrase typed in on this device. A pasted or autofilled phrase, a QR
        // scan, a private key, a restore, and creation without the quiz all
        // stay false. Flows that set it derive it with
        // `backupVerifiedAtImport()`; flows that never verify write false or
        // omit it.
        //
        // Additionally gated on a mnemonic actually having been supplied: a raw
        // private-key import never shows the user a phrase, so there is nothing
        // they could have confirmed. Without this, a caller passing
        // `{ privateKey, backupVerified: true }` would suppress the recovery
        // warning for an account whose phrase the user has never seen.
        backupVerified: !!request.mnemonic && request.backupVerified === true,
      };

      await this.storeNewKeyedAccount(accountMetadata, account.sk, creationGen);
      return accountMetadata;
    } catch (error) {
      if (
        error instanceof InvalidMnemonicError ||
        error instanceof AccountExistsError ||
        error instanceof ResetRacedError
      ) {
        throw error;
      }
      throw new Error(
        `Failed to import account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * TASK-522: importStandardAccount's own duplicate check for a phrase, run by
   * itself: a wallet with no PIN runs it before setting one, so a phrase
   * already in the wallet (often as a watch account) sets no PIN for nothing.
   * The same derivation and the same strict read as the import, so it throws
   * what the import would: InvalidMnemonicError, AccountExistsError, or the
   * read's error (fails closed). The derived key is wiped; nothing is stored.
   */
  static async assertMnemonicNotInWalletStrict(
    mnemonic: string
  ): Promise<void> {
    const account = this.accountFromMnemonic(mnemonic);
    let address: string;
    try {
      address = account.addr.toString();
    } finally {
      account.sk.fill(0);
    }
    await this.readWalletWithoutAddressStrict(address);
  }

  /**
   * The duplicate check for an import that adds several accounts from one
   * phrase (a standard and a post-quantum account): the addresses not yet in
   * the wallet. Refused with AccountExistsError only when every address is
   * already there. The same strict read as the import (fails closed).
   */
  static async importableAddressesStrict(
    addresses: string[]
  ): Promise<string[]> {
    const wallet = await this.readWalletStrict();
    const present = new Set((wallet?.accounts ?? []).map((a) => a.address));
    const missing = addresses.filter((a) => !present.has(a));
    if (addresses.length > 0 && missing.length === 0) {
      throw new AccountExistsError('Account already exists in wallet');
    }
    return missing;
  }

  /** The import's derivation of an account from a recovery phrase. */
  private static accountFromMnemonic(mnemonic: string): algosdk.Account {
    const cleanMnemonic = this.cleanMnemonic(mnemonic);
    if (!this.validateMnemonic(cleanMnemonic)) {
      throw new InvalidMnemonicError('Invalid mnemonic phrase');
    }
    return algosdk.mnemonicToSecretKey(cleanMnemonic);
  }

  /**
   * The import's duplicate check: the strict wallet read (null = no wallet),
   * refused with AccountExistsError when it already holds `address`.
   */
  private static async readWalletWithoutAddressStrict(
    address: string
  ): Promise<Wallet | null> {
    const currentWallet = await this.readWalletStrict();
    if (currentWallet?.accounts.some((acc) => acc.address === address)) {
      throw new AccountExistsError('Account already exists in wallet');
    }
    return currentWallet;
  }

  /**
   * Once the account is in the wallet, only the journal's finishing step can
   * fail. Report it as stored: boot reconcile drops the entry as a completed
   * create. The v2 upgrade that commitPendingCreate would have scheduled is
   * not scheduled by this attempt when that step fails.
   */
  private static async storeNewKeyedAccount(
    accountMetadata: StandardAccountMetadata | FalconAccountMetadata,
    secretKey: Uint8Array,
    creationGen: number
  ): Promise<void> {
    let committed = false;
    try {
      await this.persistNewKeyedAccount(
        accountMetadata,
        secretKey,
        creationGen,
        () => {
          committed = true;
        }
      );
    } catch (error) {
      if (!committed) throw error;
      console.warn(
        'Account stored but its create journal could not be finished:',
        redactError(error)
      );
    }
  }

  /**
   * The journaled create shared by create, import and a found-key restore
   * (TASK-220): the secret is written under a journal entry, the account is
   * added to the wallet, then the entry is committed. Any failure before the
   * wallet write committed rolls back the secret this attempt wrote (DR-2: a
   * raced reset wins; audit 10-29: a strict-read failure, a corrupt blob or a
   * duplicate too), ownership-checked, so neither store keeps a half-created
   * account. After that commit a failure keeps the secret: deleting it would
   * leave a keyless record. The caller decides how to report that failure.
   * `secretKey` is zeroed on every path.
   */
  private static async persistNewKeyedAccount(
    accountMetadata: StandardAccountMetadata | FalconAccountMetadata,
    secretKey: Uint8Array,
    // AccountSecureStorage.getResetGeneration(), captured by the public entry
    // point before its first await (for a found-key restore, before the key
    // was read).
    creationGen: number,
    // Called once the wallet metadata write has committed, so a caller can
    // tell a later failure from one that left nothing behind.
    onMetadataCommitted?: () => void,
    // Passed to commitPendingCreate: `upgrade: false` leaves the v2 upgrade
    // to the caller (a found-key restore, whose release must go first).
    commitOptions: { upgrade?: boolean } = {}
  ): Promise<boolean> {
    let token: string | undefined;
    let metadataCommitted = false;
    try {
      token = await AccountSecureStorage.storeAccountForCreation(
        accountMetadata,
        secretKey,
        creationGen
      );
      await this.addAccountToWallet(accountMetadata, creationGen);
      metadataCommitted = true;
      onMetadataCommitted?.();
      // True when this attempt's own journal entry was removed.
      return await AccountSecureStorage.commitPendingCreate(
        accountMetadata.id,
        token,
        commitOptions
      );
    } catch (error) {
      if (token !== undefined && !metadataCommitted) {
        try {
          await AccountSecureStorage.deleteAccountIfAttemptMatches(
            accountMetadata.id,
            token
          );
        } catch (rollbackError) {
          // TASK-415: retain the indexed, journaled id for reconciliation.
          console.warn('Account rollback failed:', redactError(rollbackError));
        }
      }
      throw error;
    } finally {
      secretKey.fill(0);
    }
  }

  /**
   * TASK-478: add a standard account for a key found on this device, under a
   * fresh id, through the journaled create. The key is used as bytes only: no
   * recovery-phrase string is built (`mnemonic: ''`). The caller zeroes
   * `secretKey` too. Returns the new id and address, never the metadata.
   * The v2 upgrade of the new id is the caller's (`upgradeDue`): it runs only
   * after the found copy's release, so the release does not wait behind it.
   */
  static async restoreFoundStandardAccount(
    secretKey: Uint8Array,
    hintLabel: string | undefined,
    creationGen: number
  ): Promise<{ id: string; address: string; upgradeDue: boolean }> {
    const address = seedDerivedAddress(secretKey);
    if (address === null || !keyBelongsToAddress(secretKey, address)) {
      throw new Error('The found key is not a complete account key');
    }
    const currentWallet = await this.readWalletStrict();
    if (currentWallet?.accounts.some((acc) => acc.address === address)) {
      throw new AccountExistsError('Account already exists in wallet');
    }
    const now = new Date().toISOString();
    const accountMetadata: StandardAccountMetadata = {
      id: this.generateAccountId(),
      address,
      publicKey: Buffer.from(secretKey.slice(32)).toString('hex'),
      type: AccountType.STANDARD,
      label:
        hintLabel ||
        `Recovered Account ${(currentWallet?.accounts.length ?? 0) + 1}`,
      color: this.generateAccountColor(),
      isHidden: false,
      createdAt: now,
      importedAt: now,
      lastUsed: now,
      mnemonic: '',
      hasBackup: false,
      backupVerified: false,
    };
    let committed = false;
    let upgradeDue: boolean;
    try {
      upgradeDue = await this.persistNewKeyedAccount(
        accountMetadata,
        secretKey,
        creationGen,
        () => {
          committed = true;
        },
        { upgrade: false }
      );
    } catch (error) {
      // After the wallet write the account exists: say so, not "failed".
      if (committed) throw new FoundRestoreUnconfirmedError(error);
      throw error;
    }
    return { id: accountMetadata.id, address, upgradeDue };
  }

  static async importLedgerAccount(
    request: ImportLedgerAccountRequest,
    derivedAccount?: LedgerAccountDerivation
  ): Promise<LedgerAccountMetadata> {
    if (!request.deviceId || request.deviceId.trim().length === 0) {
      throw new LedgerAccountError(
        'Ledger device identifier is required',
        'LEDGER_DEVICE_ID_REQUIRED'
      );
    }

    if (
      !Number.isInteger(request.derivationIndex) ||
      request.derivationIndex < 0
    ) {
      throw new LedgerAccountError(
        'Derivation index must be a non-negative integer',
        'LEDGER_INVALID_DERIVATION_INDEX'
      );
    }

    const connectedDevice = ledgerTransportService.getConnectedDevice();
    if (!connectedDevice || connectedDevice.id !== request.deviceId) {
      throw new LedgerDeviceNotConnectedError(
        'Specified Ledger device is not currently connected'
      );
    }

    // TASK-220: guard the no-wallet CREATION write (below) against a concurrent
    // full reset. Ledger accounts hold no secret, so there is nothing to roll
    // back — the guard just stops a reset being defeated by a resurrected wallet.
    const creationGen = AccountSecureStorage.getResetGeneration();
    const wallet = await this.getCurrentWallet();

    try {
      const derived =
        derivedAccount ??
        (await ledgerAlgorandService.deriveAccount(request.derivationIndex, {
          displayOnDevice: false,
        }));

      if (
        request.derivationPath &&
        request.derivationPath !== derived.derivationPath
      ) {
        throw new LedgerAccountError(
          'Provided derivation path does not match Ledger device output',
          'LEDGER_DERIVATION_MISMATCH'
        );
      }

      // Check for duplicate accounts
      const existingAccount = await this.findAccountByAddress(derived.address);
      if (existingAccount) {
        throw new AccountExistsError('Account already exists in wallet');
      }

      const now = new Date().toISOString();
      const ledgerAccountCount = wallet
        ? wallet.accounts.filter((acc) => acc.type === AccountType.LEDGER)
            .length
        : 0;

      const accountMetadata: LedgerAccountMetadata = {
        id: this.generateAccountId(),
        address: derived.address,
        publicKey: derived.publicKey,
        type: AccountType.LEDGER,
        label:
          request.label ||
          request.deviceName ||
          `Ledger Account ${ledgerAccountCount + 1}`,
        color: request.color || this.generateAccountColor(),
        isHidden: false,
        createdAt: now,
        importedAt: now,
        lastUsed: now,
        deviceId: request.deviceId,
        deviceName: request.deviceName ?? connectedDevice.name,
        derivationIndex: request.derivationIndex,
        derivationPath: derived.derivationPath,
        lastDeviceConnection: now,
      };

      await this.addAccountToWallet(accountMetadata, creationGen);

      return accountMetadata;
    } catch (error) {
      if (
        error instanceof AccountExistsError ||
        error instanceof LedgerAccountError ||
        error instanceof LedgerDeviceNotConnectedError ||
        error instanceof ResetRacedError
      ) {
        throw error;
      }

      throw new LedgerAccountError(
        `Failed to import Ledger account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async importLedgerAccountFromDevice(
    deviceInfo: LedgerDeviceInfo,
    derivationIndex: number,
    options: { label?: string; color?: string; displayOnDevice?: boolean } = {}
  ): Promise<LedgerAccountMetadata> {
    if (!deviceInfo || !deviceInfo.id) {
      throw new LedgerAccountError(
        'Ledger device information is required',
        'LEDGER_DEVICE_REQUIRED'
      );
    }

    if (!Number.isInteger(derivationIndex) || derivationIndex < 0) {
      throw new LedgerAccountError(
        'Derivation index must be a non-negative integer',
        'LEDGER_INVALID_DERIVATION_INDEX'
      );
    }

    const connectedDevice = ledgerTransportService.getConnectedDevice();
    if (!connectedDevice || connectedDevice.id !== deviceInfo.id) {
      await ledgerTransportService.connect(deviceInfo.id, {
        transportType: deviceInfo.type,
      });
    }

    const derived = await ledgerAlgorandService.deriveAccount(derivationIndex, {
      displayOnDevice: options.displayOnDevice ?? false,
    });

    const request: ImportLedgerAccountRequest = {
      type: AccountType.LEDGER,
      deviceId: deviceInfo.id,
      deviceName: deviceInfo.name,
      derivationIndex,
      derivationPath: derived.derivationPath,
      label: options.label,
      color: options.color,
    };

    return this.importLedgerAccount(request, derived);
  }

  static async detectLedgerAccounts(
    deviceInfo: LedgerDeviceInfo,
    options: DetectLedgerAccountsRequest = {}
  ): Promise<LedgerAccountDiscoveryResult[]> {
    if (!deviceInfo || !deviceInfo.id) {
      throw new LedgerAccountError(
        'Ledger device information is required',
        'LEDGER_DEVICE_REQUIRED'
      );
    }

    const startIndex = options.startIndex ?? 0;
    const count = options.count ?? 5;
    const displayFirst = options.displayFirst ?? false;

    if (options.deviceId && options.deviceId !== deviceInfo.id) {
      throw new LedgerAccountError(
        'Provided device identifiers do not match',
        'LEDGER_DEVICE_MISMATCH'
      );
    }

    if (!Number.isInteger(startIndex) || startIndex < 0) {
      throw new LedgerAccountError(
        'startIndex must be a non-negative integer',
        'LEDGER_INVALID_DERIVATION_INDEX'
      );
    }

    if (!Number.isInteger(count) || count <= 0) {
      throw new LedgerAccountError(
        'count must be a positive integer',
        'LEDGER_INVALID_DERIVATION_COUNT'
      );
    }

    const connectedDevice = ledgerTransportService.getConnectedDevice();
    if (!connectedDevice || connectedDevice.id !== deviceInfo.id) {
      await ledgerTransportService.connect(deviceInfo.id, {
        transportType: deviceInfo.type,
      });
    }

    // TASK-212: guard the ledger-association write against a reset racing this read.
    const readEpoch = walletResetEpoch;
    const wallet = await this.getCurrentWallet();
    const derivedAccounts = await ledgerAlgorandService.deriveAccounts(
      startIndex,
      count,
      {
        displayFirst,
      }
    );

    const results: LedgerAccountDiscoveryResult[] = [];

    for (const derived of derivedAccounts) {
      const existingAccount =
        wallet?.accounts.find(
          (account) => account.address === derived.address
        ) ?? null;

      if (
        existingAccount &&
        wallet &&
        existingAccount.type === AccountType.LEDGER
      ) {
        await this.ensureLedgerAssociation(
          wallet,
          existingAccount as LedgerAccountMetadata,
          deviceInfo,
          readEpoch
        );
      }

      results.push({
        derivationIndex: derived.derivationIndex,
        derivationPath: derived.derivationPath,
        address: derived.address,
        publicKey: derived.publicKey,
        existsInWallet: !!existingAccount,
        accountId: existingAccount?.id,
        accountLabel: existingAccount?.label,
      });
    }

    return results;
  }

  static async updateLedgerAccountDevice(
    accountId: string,
    deviceInfo: LedgerDeviceInfo
  ): Promise<LedgerAccountMetadata> {
    if (!deviceInfo || !deviceInfo.id) {
      throw new LedgerAccountError(
        'Ledger device information is required',
        'LEDGER_DEVICE_REQUIRED'
      );
    }

    // TASK-212: guard the ledger-association write against a reset racing this read.
    const readEpoch = walletResetEpoch;
    const wallet = await this.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    const account = wallet.accounts.find((acc) => acc.id === accountId);
    if (!account) {
      throw new AccountNotFoundError(`Account not found: ${accountId}`);
    }

    if (account.type !== AccountType.LEDGER) {
      throw new LedgerAccountError(
        'Account is not a Ledger-controlled account',
        'LEDGER_ACCOUNT_TYPE_MISMATCH'
      );
    }

    return this.ensureLedgerAssociation(
      wallet,
      account as LedgerAccountMetadata,
      deviceInfo,
      readEpoch
    );
  }

  static async addWatchAccount(
    request: AddWatchAccountRequest
  ): Promise<WatchAccountMetadata> {
    // Guards the (possibly wallet-creating) metadata write against a full
    // reset. Watch accounts hold no secret, so there is nothing to roll back;
    // the guard stops a reset being defeated by a recreated wallet. Captured
    // before the first await, so a creation that starts while a wipe is
    // running is refused even if the wipe ends before it writes.
    const creationGen = AccountSecureStorage.getResetGeneration();
    try {
      const address = canonicalAddress(request.address);
      if (!address) {
        throw new InvalidAddressError('Invalid Algorand address');
      }

      // Check if account already exists
      const existingAccount = await this.findAccountByAddress(address);
      if (existingAccount) {
        throw new AccountExistsError('Account already exists in wallet');
      }

      const publicKey = algosdk.decodeAddress(address).publicKey;

      const accountMetadata: WatchAccountMetadata = {
        id: this.generateAccountId(),
        address,
        publicKey: Buffer.from(publicKey).toString('hex'),
        type: AccountType.WATCH,
        label:
          request.label ||
          `Watch Account ${(await this.getWatchAccountCount()) + 1}`,
        color: this.generateAccountColor(),
        isHidden: false,
        createdAt: new Date().toISOString(),
        importedAt: new Date().toISOString(),
        lastUsed: new Date().toISOString(),
        source: 'manual_import',
        notes: request.notes,
      };

      await this.addAccountToWallet(accountMetadata, creationGen);
      return accountMetadata;
    } catch (error) {
      if (
        error instanceof InvalidAddressError ||
        error instanceof AccountExistsError ||
        error instanceof ResetRacedError
      ) {
        throw error;
      }
      throw new Error(
        `Failed to add watch account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async detectRekeyedAccount(
    request: DetectRekeyedAccountRequest
  ): Promise<RekeyedAccountMetadata> {
    // Guards the metadata write against a full reset; captured before the
    // first await (see addWatchAccount).
    const creationGen = AccountSecureStorage.getResetGeneration();
    try {
      const originalAddress = canonicalAddress(request.originalAddress);
      const authAddress = canonicalAddress(request.authAddress);
      if (!originalAddress || !authAddress) {
        throw new InvalidAddressError('Invalid Algorand address');
      }

      const rekeyedFrom = request.rekeyedFrom
        ? (canonicalAddress(request.rekeyedFrom) ?? request.rekeyedFrom)
        : request.rekeyedFrom;

      // Verify rekey relationship (this would need a network service)
      const isRekeyed = await this.verifyRekeyRelationship(
        originalAddress,
        authAddress
      );
      if (!isRekeyed) {
        throw new RekeyVerificationError('Cannot verify rekey relationship');
      }

      // Check if we control the auth address. Confirmed read (TASK-443): an
      // unreadable wallet must fail the import, not persist a canSign: false
      // derived from a read that timed out.
      const confirmedWallet = await this.getCurrentWalletConfirmed();
      const authAccount =
        confirmedWallet?.accounts.find((acc) => acc.address === authAddress) ??
        null;
      const canSign =
        request.canSign ??
        (!!authAccount && authAccount.type === AccountType.STANDARD);

      const publicKey = algosdk.decodeAddress(originalAddress).publicKey;

      const accountMetadata: RekeyedAccountMetadata = {
        id: this.generateAccountId(),
        address: originalAddress,
        publicKey: Buffer.from(publicKey).toString('hex'),
        type: AccountType.REKEYED,
        label:
          request.label ||
          `Rekeyed Account ${(await this.getRekeyedAccountCount()) + 1}`,
        color: this.generateAccountColor(),
        isHidden: false,
        createdAt: new Date().toISOString(),
        importedAt: new Date().toISOString(),
        lastUsed: new Date().toISOString(),
        authAddress,
        // A detected account's own key is never stored here, so it is not a
        // converted STANDARD account (TASK-425 U4).
        originalOwner: false,
        canSign,
        rekeyedFrom,
      };

      await this.addAccountToWallet(accountMetadata, creationGen);
      return accountMetadata;
    } catch (error) {
      if (
        error instanceof InvalidAddressError ||
        error instanceof RekeyVerificationError ||
        error instanceof ResetRacedError
      ) {
        throw error;
      }
      throw new Error(
        `Failed to detect rekeyed account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async addRemoteSignerAccount(
    request: ImportRemoteSignerAccountRequest
  ): Promise<RemoteSignerAccountMetadata> {
    // Guards the metadata write against a full reset; captured before the
    // first await (see addWatchAccount).
    const creationGen = AccountSecureStorage.getResetGeneration();
    try {
      const address = canonicalAddress(request.address);
      if (!address) {
        throw new InvalidAddressError('Invalid Algorand address');
      }

      // Check if account already exists
      const existingAccount = await this.findAccountByAddress(address);
      if (existingAccount) {
        throw new AccountExistsError('Account already exists in wallet');
      }

      const accountMetadata: RemoteSignerAccountMetadata = {
        id: this.generateAccountId(),
        address,
        publicKey: request.publicKey,
        type: AccountType.REMOTE_SIGNER,
        label:
          request.label ||
          `Remote Signer ${(await this.getRemoteSignerAccountCount()) + 1}`,
        color: request.color || this.generateAccountColor(),
        isHidden: false,
        createdAt: new Date().toISOString(),
        importedAt: new Date().toISOString(),
        lastUsed: new Date().toISOString(),
        signerDeviceId: request.signerDeviceId,
        signerDeviceName: request.signerDeviceName,
        pairedAt: new Date().toISOString(),
        // Persist the pairing authentication level. Defaults conservatively to
        // 'v1-unsigned' until the import screen supplies a verified level
        // (TASK-144).
        authLevel: withDefaultAuthLevel(request.authLevel),
      };

      await this.addAccountToWallet(accountMetadata, creationGen);
      return accountMetadata;
    } catch (error) {
      if (
        error instanceof InvalidAddressError ||
        error instanceof AccountExistsError ||
        error instanceof ResetRacedError
      ) {
        throw error;
      }
      throw new Error(
        `Failed to add remote signer account: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async getRemoteSignerAccountCount(): Promise<number> {
    const wallet = await this.getCurrentWallet();
    if (!wallet) return 0;
    return wallet.accounts.filter((a) => a.type === AccountType.REMOTE_SIGNER)
      .length;
  }

  /**
   * Convert a STANDARD account to a REMOTE_SIGNER account.
   * This removes the private key and converts the account type.
   * Used when transferring an account to an airgap device.
   *
   * @param accountId - The ID of the account to convert: one whose own key
   *   this device holds and which that key controls (canTransferOwnKey)
   * @param signerDeviceId - The device ID of the airgap signer
   * @param signerDeviceName - Optional friendly name for the signer device
   * @returns The new RemoteSignerAccountMetadata
   */
  static async convertStandardToRemoteSigner(
    accountId: string,
    signerDeviceId: string,
    signerDeviceName?: string
  ): Promise<RemoteSignerAccountMetadata> {
    // TASK-212: guard the write against a reset racing this read.
    const readEpoch = walletResetEpoch;
    const wallet = await this.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    // Find the account
    const accountIndex = wallet.accounts.findIndex(
      (acc) => acc.id === accountId
    );
    if (accountIndex === -1) {
      throw new AccountNotFoundError('Account not found');
    }

    const existingAccount = wallet.accounts[accountIndex];

    // TASK-425 U2: an account whose own key this device holds and controls
    // it on chain (a REKEYED account whose rekey was undone included).
    if (!(await canTransferOwnKey(existingAccount, { fresh: true }))) {
      throw new Error(
        `Cannot convert account type ${existingAccount.type} to remote signer. Only an account whose key is on this device can be converted.`
      );
    }

    // Delete the private key from secure storage. Refused while another entry
    // with this address may hold a key, which would stay on this device.
    await AccountSecureStorage.deleteAccount(accountId, {
      walletAccount: true,
      noOtherCopy: {
        address: existingAccount.address,
        readWalletAccounts: () => this.readAccountsForKeyDelete(),
      },
    });

    // Create the new RemoteSignerAccountMetadata
    const remoteSignerAccount: RemoteSignerAccountMetadata = {
      id: accountId, // Keep the same ID for continuity
      address: existingAccount.address,
      publicKey: existingAccount.publicKey,
      type: AccountType.REMOTE_SIGNER,
      label: existingAccount.label,
      color: existingAccount.color,
      isHidden: existingAccount.isHidden,
      createdAt: existingAccount.createdAt,
      lastUsed: new Date().toISOString(),
      signerDeviceId,
      signerDeviceName,
      pairedAt: new Date().toISOString(),
      // Local conversion is not an authenticated (v2) pairing, so record the
      // conservative default. Keeps the field present on all new records.
      authLevel: 'v1-unsigned',
    };

    await this.storeWallet((current) => {
      if (!current) throw new Error('No wallet found');
      const index = current.accounts.findIndex(
        (account) => account.id === accountId
      );
      if (index === -1) throw new AccountNotFoundError('Account not found');
      current.accounts[index] = remoteSignerAccount;
      return current;
    }, readEpoch);

    return remoteSignerAccount;
  }

  /**
   * TASK-212: true if a wipe/reset advanced the reset epoch since `readEpoch` was
   * captured. getCurrentWallet() returns null (fail-closed) rather than hand back
   * a stale pre-wipe wallet — it feeds signing / key retrieval, so a read that a
   * concurrent reset/restore raced must not be served (the caller re-reads to see
   * the current state).
   */
  private static resetRacedRead(readEpoch: number): boolean {
    return readEpoch !== walletResetEpoch;
  }

  // Wallet Management
  static async getCurrentWallet(): Promise<Wallet | null> {
    try {
      // TASK-212: capture the reset epoch BEFORE the read. Any read-repair write
      // this call performs (legacy strip / heal-on-read) is guarded on it and
      // skipped if a wipe/reset bumps the epoch before the write lands, so a
      // concurrent restore/reset can't be undone by an in-flight repair.
      const readEpoch = walletResetEpoch;

      // (1) ALWAYS read the current stored raw string. This read is intentionally
      // NOT memoized: external wipes/rewrites that bypass this service (a reset
      // removing voi_wallet_metadata directly, migrateLegacyValue rewriting it)
      // must be observed on every call so signing never sees a stale wallet.
      const walletData = await this.getStoredValue(this.WALLET_KEY);

      if (!walletData) {
        // Removed key busts the memo and returns null — no stale wallet survives
        // a restore/reset.
        cachedWalletRawString = null;
        cachedWallet = null;
        return null;
      }

      // (2) Cache hit: byte-identical raw string. Skip the JSON.parse +
      // legacy-mnemonic scan + per-account algosdk.isValidAddress checksum
      // hashing + settings merge; hand back a deep clone so the caller can mutate
      // its copy freely.
      if (walletData === cachedWalletRawString && cachedWallet) {
        if (this.resetRacedRead(readEpoch)) return null;
        return this.deepCloneWallet(cachedWallet);
      }

      // Parse once to classify the blob. JSON.parse is synchronous (it never
      // yields), so a concurrent caller cannot interleave between here and the
      // memo write below: the first caller to finish a sanitized load populates
      // the memo, and overlapping callers then take the fast path (2) or join the
      // in-flight load (4). Secret detection is type-AGNOSTIC (see
      // SECRET_ACCOUNT_FIELDS): a mnemonic/privateKey on ANY account object —
      // even one with a wrong or malformed `type` — is caught so its raw string
      // can never become a cache/in-flight key.
      const parsed = JSON.parse(walletData) as Wallet;
      const hasSecretMaterial = parsed.accounts.some((acc) =>
        this.accountHasSecretMaterial(acc)
      );

      // (3) Legacy/unsanitized path: the raw string still carries plaintext key
      // material. It is handled ENTIRELY inline and is NEVER placed in the module
      // cache OR the in-flight map — its raw string is a secret and must never
      // become a module-level key (invariant #4). This is a one-time legacy
      // migration; concurrent double-execution is idempotent (both strip to the
      // same sanitized blob), so it needs no dedup.
      if (hasSecretMaterial) {
        parsed.accounts = parsed.accounts.map((acc) =>
          this.stripAccountSecrets(acc)
        );

        // Read-repair write: skipped if a wipe/reset raced this read (TASK-212).
        await this.storeWallet(parsed, readEpoch, undefined, walletData);

        const sanitized = await this.mergeSettingsAndHeal(
          parsed,
          readEpoch,
          JSON.stringify(this.sanitizeWalletForPersistence(parsed))
        );
        if (this.resetRacedRead(readEpoch)) return null;
        return this.deepCloneWallet(sanitized);
      }

      // (4) Sanitized path: the raw string carries no secret, so it is safe to
      // use as both the in-flight dedup key and the cache key. Collapse
      // concurrent cold-boot loads of the same raw string into one heal/validate
      // pass; every caller still receives its own deep clone.
      const inFlight = getCurrentWalletParsesInFlight.get(walletData);
      if (inFlight) {
        const shared = await inFlight;
        if (this.resetRacedRead(readEpoch)) return null;
        return shared ? this.deepCloneWallet(shared) : null;
      }

      const loadPromise = (async () => {
        const wallet = await this.mergeSettingsAndHeal(
          parsed,
          readEpoch,
          walletData
        );
        // Fail-closed: only memoize a wallet whose accounts hold NO secret
        // material, keyed on a secret-free raw string. hasSecretMaterial already
        // guaranteed this above; re-checking the healed result keeps the
        // invariant local to the write so a future refactor cannot silently cache
        // key material. (If heal-on-read re-stored a repaired address the stored
        // string also changed, so this entry is simply superseded on the next
        // read — never served stale, since every read compares the live string.)
        //
        // TASK-212: also require the reset epoch to be unchanged. A wipe/reset
        // that raced this in-flight load synchronously busts the memo; without
        // this guard, resuming here would re-populate cachedWallet with the
        // now-wiped blob (transient stale state until the next read).
        if (
          readEpoch === walletResetEpoch &&
          !wallet.accounts.some((acc) => this.accountHasSecretMaterial(acc))
        ) {
          cachedWalletRawString = walletData;
          cachedWallet = wallet;
        }
        return wallet;
      })();
      getCurrentWalletParsesInFlight.set(walletData, loadPromise);
      try {
        const wallet = await loadPromise;
        if (this.resetRacedRead(readEpoch)) return null;
        return this.deepCloneWallet(wallet);
      } finally {
        getCurrentWalletParsesInFlight.delete(walletData);
      }
    } catch (error) {
      console.error('Failed to get current wallet:', redactError(error));
      return null;
    }
  }

  /**
   * Applies the default-settings merge and heal-on-read address repair to an
   * already-parsed, mnemonic-free wallet, persisting only when a repair actually
   * ran. Shared by both getCurrentWallet() load paths and free of any caching
   * side effect — the caller decides whether the result is memoized, so a
   * mnemonic-bearing blob (handled inline in getCurrentWallet before it is
   * stripped) can never be routed through the memo.
   */
  private static async mergeSettingsAndHeal(
    wallet: Wallet,
    readEpoch: number,
    sourceRaw: string
  ): Promise<Wallet> {
    const defaultSettings = this.getDefaultWalletSettings();
    const persistedSettings = wallet.settings ?? {};
    wallet.settings = {
      ...defaultSettings,
      ...persistedSettings,
      numberLocale:
        persistedSettings.numberLocale !== undefined
          ? persistedSettings.numberLocale
          : defaultSettings.numberLocale,
    };

    // Heal-on-read: repair invalid, missing, or non-base32 (e.g. a persisted
    // algosdk `Address` object serialized to `{"publicKey":{...}}`) addresses
    // by re-deriving them from the stored hex public key. This only ever
    // rewrites to a freshly derived, checksum-valid base32 address obtained
    // from an exactly-32-byte public key; it never weakens validation.
    let modified = false;

    // TASK-45 / TASK-421 U4a — normalize STANDARD and REKEYED verification.
    // Post-quantum (FALCON) records carry the field and are normalized too.
    // Preserve literal booleans; missing/invalid values become false, never
    // inferred from hasBackup or an auth account. No other flags are invented.
    // Idempotent and persisted through the existing epoch-guarded read-repair
    // write, so a concurrent wipe/reset still wins. No network/probe dependency.
    wallet.accounts = wallet.accounts.map((acc) => {
      if (
        acc.type !== AccountType.STANDARD &&
        acc.type !== AccountType.REKEYED &&
        acc.type !== AccountType.FALCON
      ) {
        return acc;
      }
      if (typeof acc.backupVerified === 'boolean') {
        return acc;
      }
      modified = true;
      return { ...acc, backupVerified: false } as AccountMetadata;
    });

    wallet.accounts = wallet.accounts.map((acc) => {
      const rawAddress = acc.address as unknown;
      const currentAddress = typeof rawAddress === 'string' ? rawAddress : '';
      if (!currentAddress || !algosdk.isValidAddress(currentAddress)) {
        try {
          const rawPublicKey = acc.publicKey as unknown;
          const hexPublicKey =
            typeof rawPublicKey === 'string' ? rawPublicKey : '';
          if (hexPublicKey && /^[0-9a-fA-F]+$/.test(hexPublicKey)) {
            const pubBytes = new Uint8Array(
              hexPublicKey.match(/.{1,2}/g)!.map((b) => parseInt(b, 16))
            );
            if (pubBytes.length === 32) {
              const derived = algosdk.encodeAddress(pubBytes);
              if (algosdk.isValidAddress(derived)) {
                modified = true;
                return { ...acc, address: derived } as AccountMetadata;
              }
            }
          }
        } catch {}
      }
      return acc;
    });

    if (modified) {
      // Read-repair write: skipped if a wipe/reset raced this read (TASK-212).
      await this.storeWallet(wallet, readEpoch, undefined, sourceRaw);
    }

    return wallet;
  }

  /**
   * Deep clone via JSON round-trip. The Wallet is fully JSON-serializable (it is
   * parsed from and persisted as JSON), so this produces a fully independent copy
   * with no shared nested references. Required because getCurrentWallet()'s
   * consumers mutate the returned object in place (e.g. wallet.accounts[i] = ...
   * then storeWallet); handing out the cached reference would corrupt the memo.
   */
  private static deepCloneWallet(wallet: Wallet): Wallet {
    return JSON.parse(JSON.stringify(wallet)) as Wallet;
  }

  /**
   * Type-agnostic secret detector. Returns true if an account object carries key
   * material in any SECRET_ACCOUNT_FIELDS entry, regardless of its declared
   * `type`. Empty strings and absent fields are NOT secrets; any non-empty string
   * (a mnemonic phrase / private key hex) or any unexpected non-string presence
   * in a secret field fails closed as a secret. Used to keep the module memo free
   * of key material even for corrupt/mistyped legacy blobs.
   */
  private static accountHasSecretMaterial(acc: unknown): boolean {
    if (!acc || typeof acc !== 'object') {
      return false;
    }
    const record = acc as Record<string, unknown>;
    return SECRET_ACCOUNT_FIELDS.some((field) => {
      const value = record[field];
      if (value == null) {
        return false;
      }
      return typeof value === 'string' ? value.length > 0 : true;
    });
  }

  /**
   * Removes every SECRET_ACCOUNT_FIELDS entry from an account object (any type),
   * then restores the persisted-schema shape: a STANDARD account always carries
   * an explicit empty `mnemonic` (matching sanitizeWalletForPersistence). Used on
   * the inline legacy path so a mnemonic-bearing blob is fully scrubbed before it
   * is re-stored or returned — and never memoized.
   */
  private static stripAccountSecrets(acc: AccountMetadata): AccountMetadata {
    const record: Record<string, unknown> = {
      ...(acc as unknown as Record<string, unknown>),
    };
    for (const field of SECRET_ACCOUNT_FIELDS) {
      delete record[field];
    }
    if (record.type === AccountType.STANDARD) {
      record.mnemonic = '';
    }
    return record as unknown as AccountMetadata;
  }

  static async createWallet(
    firstAccountMetadata: StandardAccountMetadata,
    // TASK-220: secure reset generation captured before the first account's key
    // write, so a concurrent full reset aborts this creation (ResetRacedError)
    // instead of resurrecting a wallet whose secret the reset just deleted.
    creationGen?: number
  ): Promise<Wallet> {
    const wallet: Wallet = {
      id: this.generateWalletId(),
      version: '1.0',
      createdAt: new Date().toISOString(),
      accounts: [firstAccountMetadata],
      activeAccountId: firstAccountMetadata.id,
      settings: this.getDefaultWalletSettings(),
    };

    await this.storeWallet(wallet, undefined, creationGen);
    return wallet;
  }

  static async getAccount(accountId: string): Promise<AccountMetadata> {
    // TASK-212: guard the ledger-association write against a reset racing this read.
    const readEpoch = walletResetEpoch;
    const wallet = await this.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    const account = wallet.accounts.find((acc) => acc.id === accountId);
    if (!account) {
      throw new AccountNotFoundError(`Account not found: ${accountId}`);
    }

    if (account.type === AccountType.LEDGER) {
      const connectedDevice = ledgerTransportService.getConnectedDevice();
      if (
        connectedDevice &&
        connectedDevice.id === (account as LedgerAccountMetadata).deviceId
      ) {
        return await this.ensureLedgerAssociation(
          wallet,
          account as LedgerAccountMetadata,
          connectedDevice,
          readEpoch
        );
      }
    }

    return account;
  }

  static async getAllAccounts(): Promise<AccountMetadata[]> {
    const wallet = await this.getCurrentWallet();
    if (!wallet) {
      return [];
    }
    return wallet.accounts;
  }

  static async updateAccountMetadata(
    updatedAccount: Partial<AccountMetadata> & Pick<AccountMetadata, 'id'>,
    readEpoch = walletResetEpoch
  ): Promise<void> {
    // The stored Falcon public key is written only from a fresh derivation
    // (persistFalconFromEntropy, the file restore), never through this
    // general-purpose update: a partial that names it leaves it as it is.
    const { falconPublicKey: _ignored, ...update } =
      updatedAccount as typeof updatedAccount & { falconPublicKey?: unknown };
    await this.storeWallet((wallet) => {
      if (!wallet) throw new Error('No wallet found');
      const index = wallet.accounts.findIndex((acc) => acc.id === update.id);
      if (index === -1) {
        throw new AccountNotFoundError(`Account not found: ${update.id}`);
      }
      wallet.accounts[index] = {
        ...wallet.accounts[index],
        ...update,
      } as AccountMetadata;
      return wallet;
    }, readEpoch);
  }

  /**
   * Counts a background re-run of a post-quantum record's salt scan before
   * its lookups start, so a run cut short by the app closing still counts.
   * The check and the count are one write on the record as it is now (not a
   * snapshot the caller read earlier): null, with nothing written, when the
   * record is gone or not post-quantum, its last scan completed, or it has
   * been re-run `limit` times. Else the summary reads incomplete, keeps its
   * hit count and duration, and carries the new count; returns that count
   * and the hit count of the summary it replaced.
   */
  static async beginSaltRescan(
    accountId: string,
    limit: number
  ): Promise<{ rescans: number; previousHitCount: number } | null> {
    const readEpoch = walletResetEpoch;
    let begun = null as { rescans: number; previousHitCount: number } | null;
    try {
      await this.storeWallet((wallet) => {
        begun = null;
        const index = wallet
          ? wallet.accounts.findIndex((acc) => acc.id === accountId)
          : -1;
        const account = index === -1 ? undefined : wallet!.accounts[index];
        if (!account || account.type !== AccountType.FALCON) {
          throw new NoSaltRescan();
        }
        const previous = account.saltScan;
        const previousRescans = previous?.rescans ?? 0;
        if (previous?.status === 'complete' || previousRescans >= limit) {
          throw new NoSaltRescan();
        }
        begun = {
          rescans: previousRescans + 1,
          previousHitCount: previous?.hitCount ?? 0,
        };
        wallet!.accounts[index] = {
          ...account,
          saltScan: {
            status: 'incomplete',
            hitCount: begun.previousHitCount,
            durationMs: previous?.durationMs ?? 0,
            rescans: begun.rescans,
          },
        };
        return wallet!;
      }, readEpoch);
    } catch (error) {
      if (error instanceof NoSaltRescan) return null;
      throw error;
    }
    // A reset since the read skips the write (storeWallet): nothing counted.
    if (readEpoch !== walletResetEpoch) return null;
    return begun;
  }

  static async updateAccountLabel(
    accountId: string,
    label: string
  ): Promise<AccountMetadata> {
    // TASK-212: guard the write against a reset racing this read.
    const readEpoch = walletResetEpoch;
    const wallet = await this.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    const nextLabel = label.trim();
    const accountIndex = wallet.accounts.findIndex(
      (acc) => acc.id === accountId
    );

    if (accountIndex === -1) {
      throw new AccountNotFoundError(`Account not found: ${accountId}`);
    }

    const updatedAccount: AccountMetadata = {
      ...wallet.accounts[accountIndex],
      label: nextLabel.length > 0 ? nextLabel : undefined,
    };

    await this.updateAccountMetadata(
      { id: accountId, label: updatedAccount.label },
      readEpoch
    );

    return updatedAccount;
  }

  /**
   * Verification requires positive custody evidence; probe errors fail closed.
   * A REKEYED record's originalOwner can outlive its key, so only the probe
   * counts (TASK-425 U4).
   */
  private static async eligibleBackupVerificationTarget(
    account: AccountMetadata,
    expectedAddress: string
  ): Promise<
    | StandardAccountMetadata
    | RekeyedAccountMetadata
    | FalconAccountMetadata
    | null
  > {
    if (account.address !== expectedAddress) return null;
    // A standard or post-quantum record IS its key, like STANDARD always was.
    if (
      account.type === AccountType.STANDARD ||
      account.type === AccountType.FALCON
    )
      return account;
    if (account.type !== AccountType.REKEYED) return null;
    try {
      return (await AccountSecureStorage.probeSecretPresenceStrict(
        account.id
      )) === true
        ? account
        : null;
    } catch {
      return null;
    }
  }

  /**
   * TASK-45 — record that the user has confirmed this account's recovery phrase
   * by completing the verification quiz.
   *
   * Deliberately narrow: it takes no phrase, no key, and only ever sets the flag
   * to `true` (there is no "un-verify" — a user who has proven they hold the
   * phrase cannot un-prove it). Local-key accounts only; anything else is a
   * programming error and throws rather than silently no-op'ing.
   *
   * Idempotent: re-verifying an already-verified account performs no write.
   */
  static async markBackupVerified(
    accountId: string,
    expectedAddress: string
  ): Promise<
    StandardAccountMetadata | RekeyedAccountMetadata | FalconAccountMetadata
  > {
    // TASK-212: guard the write against a reset racing this read.
    const readEpoch = walletResetEpoch;
    const wallet = await this.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    const accountIndex = wallet.accounts.findIndex(
      (acc) => acc.id === accountId
    );
    if (accountIndex === -1) {
      throw new AccountNotFoundError(`Account not found: ${accountId}`);
    }

    const account = await this.eligibleBackupVerificationTarget(
      wallet.accounts[accountIndex],
      expectedAddress
    );
    if (!account || readEpoch !== walletResetEpoch) {
      throw new Error(
        'Account has no recovery phrase to verify or has changed'
      );
    }

    if (account.backupVerified === true) {
      return account;
    }

    const backupCreatedAt = account.backupCreatedAt ?? new Date().toISOString();

    // Apply the flag as a SERIALIZED read-modify-write against a fresh read of
    // the stored blob, rather than persisting the snapshot we read above.
    // storeWallet() serializes only the write, so a whole-blob write built from
    // a stale snapshot can silently discard a concurrent mutation (a label edit,
    // an active-account change) that landed in between — or be discarded by one,
    // losing a verification the user just earned. Re-reading inside the chain
    // makes this mutation touch exactly one field of the CURRENT blob.
    // Resolves to the record as committed inside the chain (null = not
    // applied), so callers never see the initial snapshot after a concurrent
    // conversion (TASK-421 U4d review).
    const committed = await this.enqueueWalletWrite(
      async (): Promise<
        | StandardAccountMetadata
        | RekeyedAccountMetadata
        | FalconAccountMetadata
        | null
      > => {
        // TASK-212: a wipe/reset raced this read — do not resurrect the wallet.
        if (readEpoch !== walletResetEpoch) return null;
        const raw = await storage.getItem(this.WALLET_KEY);
        // Primary absent = wiped (or never written). Deliberately stricter than
        // storeWallet: this mutation never (re)creates a wallet blob, and it never
        // clears the wipe tombstone.
        if (raw == null) return null;

        const current = JSON.parse(raw) as Wallet;
        const index = current.accounts.findIndex((acc) => acc.id === accountId);
        if (index === -1) return null;

        const target = await this.eligibleBackupVerificationTarget(
          current.accounts[index],
          expectedAddress
        );
        if (!target || readEpoch !== walletResetEpoch) return null;
        // Someone else already recorded it — nothing to do, and no write.
        if (target.backupVerified === true) return target;

        const updated = {
          ...target,
          backupVerified: true,
          backupCreatedAt: target.backupCreatedAt ?? backupCreatedAt,
        };
        current.accounts[index] = updated;

        await storage.setItem(
          this.WALLET_KEY,
          JSON.stringify(this.sanitizeWalletForPersistence(current))
        );
        return updated;
      }
    );

    if (!committed) {
      throw new Error(
        'Could not record backup verification: the wallet changed or was reset'
      );
    }

    return committed;
  }

  static async setActiveAccount(accountId: string): Promise<void> {
    // TASK-212: guard the write against a reset racing this read.
    const readEpoch = walletResetEpoch;
    await this.storeWallet((wallet) => {
      if (!wallet) throw new Error('No wallet found');
      if (!wallet.accounts.some((account) => account.id === accountId)) {
        throw new AccountNotFoundError(`Account not found: ${accountId}`);
      }
      wallet.activeAccountId = accountId;
      return wallet;
    }, readEpoch);
  }

  /** Saves the given settings over the saved ones; returns all of them. */
  static async updateWalletSettings(
    update: Partial<WalletSettings>
  ): Promise<WalletSettings> {
    const readEpoch = walletResetEpoch;
    let saved = null as WalletSettings | null;
    await this.storeWallet((wallet) => {
      if (!wallet) throw new Error('No wallet found');
      saved = { ...wallet.settings, ...update };
      wallet.settings = saved;
      return wallet;
    }, readEpoch);
    // A reset since the read skips the write (storeWallet): nothing was saved.
    if (!saved || readEpoch !== walletResetEpoch) {
      throw new Error('Could not save the setting: the wallet was reset');
    }
    return { ...this.getDefaultWalletSettings(), ...saved };
  }

  /**
   * TASK-424: `expected` is what the caller checked before confirming. It is
   * re-validated here, against this read, and (for a keyless deletion) inside
   * the key-mutation mutex before the secret delete, so a check made in the UI
   * can't go stale between the confirmation and the delete.
   */
  static async deleteAccount(
    accountId: string,
    expected: AccountDeletionExpectation
  ): Promise<void> {
    // TASK-192: cancel any in-flight deferred notification subscribe pass. That
    // pass holds a wallet snapshot from app start and finishes with one batched
    // write, so a deletion inside its window would otherwise let it write a
    // subscription derived from an account record that no longer exists.
    // Invalidating HERE (not only in walletStore.deleteAccount) covers the
    // callers that reach this service directly — e.g. the watch→standard
    // upgrade in AccountImportPreviewScreen, which deletes the watch record
    // without going through the store. Inert when no pass is in flight.
    invalidateAccountSubscribePasses();

    // A post-quantum record (the precondition below holds its stored type to
    // `expected.type`) is deleted under its per-key lock, taken before
    // anything else, so an upgrade rekeying to it can't interleave. An
    // upgrade holds the same lock from reading back the key until its pending
    // marker is written:
    //   - a delete that takes the lock first removes the slot and the record
    //     before the upgrade's read-back, so the read-back refuses;
    //   - an upgrade that takes it first writes its marker before the delete
    //     can recheck it below, so the delete refuses.
    const release =
      expected.type === AccountType.FALCON
        ? tryLockFalconKey(accountId)
        : undefined;
    if (release === null) {
      throw new Error(FALCON_SIGNER_BUSY_COPY);
    }
    try {
      // TASK-212: guard the write against a reset racing this read.
      const readEpoch = walletResetEpoch;
      const wallet = await this.getCurrentWallet();
      if (!wallet) {
        throw new Error('No wallet found');
      }

      const stored = wallet.accounts.find((acc) => acc.id === accountId);
      if (
        !stored ||
        stored.address !== expected.address ||
        stored.type !== expected.type
      ) {
        throw new AccountDeletionPreconditionError();
      }
      const { keptCopyId } = expected;
      if (
        keptCopyId !== undefined &&
        (expected.keyless || !isOwnKeyType(stored))
      ) {
        throw new AccountDeletionPreconditionError();
      }

      if (stored.type === AccountType.FALCON) {
        // Re-read under the lock: a marker written by an upgrade that
        // released the lock before this delete took it is seen here.
        const fresh = await this.readWalletStrict();
        const record = fresh?.accounts.find((acc) => acc.id === accountId);
        if (
          !record ||
          record.address !== expected.address ||
          record.type !== AccountType.FALCON
        ) {
          throw new AccountDeletionPreconditionError();
        }
        if ((record.pendingUpgrades ?? []).length > 0) {
          throw new Error(FALCON_SIGNER_UPGRADE_PENDING_COPY);
        }
        // Every caller gets the chain check under the lock, after the
        // marker recheck. While this holds the lock no upgrade
        // can read back the key or write a marker; one still submitting has
        // its marker seen above; one that confirmed (and cleared its marker)
        // before the lock was taken has landed, which a fresh read sees.
        // Lazy because the guard imports this service.
        const { falconDeletionRefusal } = await import('./falconDeletionGuard');
        const refusal = await falconDeletionRefusal({
          id: accountId,
          address: expected.address,
          type: AccountType.FALCON,
        });
        if (refusal) throw new Error(refusal.message);
      }

      // Remove from secure storage
      await AccountSecureStorage.deleteAccount(accountId, {
        requireNoSecret: expected.keyless,
        walletAccount: true,
        ...(keptCopyId !== undefined && {
          keepCopy: {
            id: keptCopyId,
            address: stored.address,
            readWalletAccounts: () => this.readAccountsForKeyDelete(),
          },
        }),
      });

      await this.storeWallet((current) => {
        if (!current) throw new Error('No wallet found');
        current.accounts = current.accounts.filter(
          (acc) => acc.id !== accountId
        );
        if (
          current.activeAccountId === accountId &&
          current.accounts.length > 0
        ) {
          const kept = current.accounts.find((acc) => acc.id === keptCopyId);
          current.activeAccountId = (kept ?? current.accounts[0]).id;
        }
        return current;
      }, readEpoch);
    } finally {
      release?.();
    }
  }

  static async clearAllWallets(): Promise<void> {
    invalidateRekeyStatus();
    // TASK-192: cancel any in-flight deferred notification subscribe pass, for
    // the same reason deleteAccount does — that pass holds a wallet snapshot
    // from app start and finishes with one batched write, so a wipe inside its
    // window would otherwise let it write subscriptions for accounts that no
    // longer exist. A full wipe is the widest version of that race: EVERY
    // account in the snapshot is stale, not just one. Must be synchronous and
    // before any await, alongside the epoch bump below. Inert when no pass is
    // in flight.
    invalidateAccountSubscribePasses();

    // TASK-212: this is the canonical wallet-metadata wipe; the wipe (runWipe,
    // reached through wipeAllLocalData) funnels through it. Bump the reset epoch
    // and bust the memo SYNCHRONOUSLY, before any await, so an in-flight
    // read-repair write that captured an older epoch is skipped and no cached
    // clone survives the reset.
    walletResetEpoch++;
    const bumpedEpoch = walletResetEpoch;
    cachedWalletRawString = null;
    cachedWallet = null;
    try {
      // Clears wallet METADATA only (the account list / active-account record).
      // Private keys in secure storage are NOT touched here; callers that need a
      // full reset must also call AccountSecureStorage.clearAll() — as runWipe
      // does immediately before invoking this method.
      //
      // Serialize ONLY the primary removeItem + tombstone-set on the chain, so a
      // hanging legacy secure-store deletion can never block it (or a subsequent
      // write/wipe). The durable tombstone (survives restart) is what guarantees a
      // surviving legacy copy can't be re-migrated to resurrect this wallet — so
      // the legacy delete itself is best-effort below.
      //
      // Set the tombstone FIRST, then remove the primary: if the app dies or the
      // removeItem fails in between, we are left tombstone-set (migration blocked)
      // + primary-present (still readable) — never primary-gone-without-tombstone,
      // which would let a surviving legacy copy resurrect on next launch. A stale
      // tombstone with the primary present is harmless (migration only fires when
      // the primary is absent) and the next primary write clears it.
      await this.enqueueWalletWrite(async () => {
        await storage.setItem(this.WIPE_TOMBSTONE_KEY, '1');
        await storage.removeItem(this.WALLET_KEY);
      });
      // Best-effort legacy secure-store cleanup, OUTSIDE the chain and
      // fire-and-forget (the tombstone, not this delete, prevents resurrection),
      // so a stalled/failing keychain op can neither block the chain nor fail the
      // reset. For migrated installs the legacy key is already absent (no-op).
      void this.clearLegacyValue(this.WALLET_KEY);

      console.log('All wallet metadata cleared');
    } catch (error) {
      // The primary removal failed — the wallet was NOT wiped. Revert the
      // optimistic epoch bump (unless another wipe has since advanced it) so
      // future intentional writes aren't wrongly skipped as if a reset landed.
      // (Best-effort: the revert can't un-skip a guarded task that already ran in
      // the failure window, and if setItem(tombstone) succeeded before removeItem
      // threw, the tombstone lingers beside the still-present primary — both are
      // self-healing: readers prefer a present primary, and the next successful
      // primary write clears the stale tombstone. Not a resurrection.)
      if (walletResetEpoch === bumpedEpoch) {
        walletResetEpoch = bumpedEpoch - 1;
      }
      console.error('Failed to clear wallet data:', redactError(error));
      throw new Error(
        `Failed to clear wallet data: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  // Legacy methods for backward compatibility
  static generateWallet(): WalletInfo {
    const account = algosdk.generateAccount();
    try {
      return {
        account: {
          address: account.addr.toString(),
          publicKey: account.sk.slice(32),
        },
        mnemonic: algosdk.secretKeyToMnemonic(account.sk),
      };
    } finally {
      account.sk.fill(0);
    }
  }

  static importFromMnemonic(mnemonic: string): WalletAccount {
    if (!mnemonic || typeof mnemonic !== 'string') {
      throw new Error('Mnemonic must be a non-empty string');
    }

    const cleanMnemonic = mnemonic.trim().toLowerCase();
    const words = cleanMnemonic.split(/\s+/);

    if (words.length !== 25) {
      throw new Error('Invalid mnemonic: must contain exactly 25 words');
    }

    try {
      const secretKey = algosdk.mnemonicToSecretKey(cleanMnemonic);
      const publicKey = secretKey.sk.slice(32);

      return {
        address: secretKey.addr.toString(),
        publicKey,
        // privateKey removed - will be handled by SecureKeyManager
      };
    } catch (error) {
      throw new Error(
        'Invalid mnemonic phrase: ' +
          (error instanceof Error ? error.message : 'Unknown error')
      );
    }
  }

  // Internal method for SecureKeyManager - includes private key
  static importFromMnemonicWithPrivateKey(mnemonic: string): {
    address: string;
    privateKey: Uint8Array;
    publicKey: Uint8Array;
  } {
    if (!mnemonic || typeof mnemonic !== 'string') {
      throw new Error('Mnemonic must be a non-empty string');
    }

    const cleanMnemonic = mnemonic.trim().toLowerCase();
    const words = cleanMnemonic.split(/\s+/);

    if (words.length !== 25) {
      throw new Error('Invalid mnemonic: must contain exactly 25 words');
    }

    try {
      const secretKey = algosdk.mnemonicToSecretKey(cleanMnemonic);
      const publicKey = secretKey.sk.slice(32);

      return {
        address: secretKey.addr.toString(),
        privateKey: secretKey.sk,
        publicKey,
      };
    } catch (error) {
      throw new Error(
        'Invalid mnemonic phrase: ' +
          (error instanceof Error ? error.message : 'Unknown error')
      );
    }
  }

  static importFromPrivateKey(privateKeyHex: string): WalletAccount {
    // TASK-124: Share the same validate-and-parse helper as the real import
    // path (parsePrivateKey) so the QR preview address and the account that is
    // actually imported stay in sync, and a pubkey-mismatched key is rejected
    // identically in both places.
    const privateKey = this.validateAndParseSecretKey(privateKeyHex);
    const publicKey = privateKey.slice(32);
    const address = algosdk.encodeAddress(publicKey);

    return {
      address,
      publicKey,
      // privateKey removed - will be handled by SecureKeyManager
    };
  }

  static validateAddress(address: string): boolean {
    try {
      return algosdk.isValidAddress(address);
    } catch {
      return false;
    }
  }

  static validateMnemonic(mnemonic: string): boolean {
    try {
      algosdk.mnemonicToSecretKey(mnemonic);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Import an auth account discovered through the auth account discovery process
   */
  static async importAuthAccount(
    request: ImportAuthAccountRequest
  ): Promise<RekeyedAccountMetadata> {
    // Guards the metadata write against a full reset; captured before the
    // first await (see addWatchAccount).
    const creationGen = AccountSecureStorage.getResetGeneration();
    try {
      const { authAccount, label, color, notes } = request;

      // Validate addresses
      if (!algosdk.isValidAddress(authAccount.address)) {
        throw new InvalidAddressError(
          `Invalid account address: ${authAccount.address}`
        );
      }
      if (!algosdk.isValidAddress(authAccount.authAddress)) {
        throw new InvalidAddressError(
          `Invalid auth address: ${authAccount.authAddress}`
        );
      }

      // Check if account already exists
      const existing = await this.findAccountByAddress(authAccount.address);
      if (existing) {
        throw new AccountExistsError(
          `Account ${authAccount.address} already exists in wallet`
        );
      }

      // Check if we control the auth address (Ledger account). Confirmed read
      // (TASK-443): an unreadable wallet must fail the import, not persist a
      // canSign: false derived from a read that timed out.
      const confirmedWallet = await this.getCurrentWalletConfirmed();
      const authAccountInWallet =
        confirmedWallet?.accounts.find(
          (acc) => acc.address === authAccount.authAddress
        ) ?? null;
      const canSign = Boolean(authAccountInWallet);

      if (!canSign) {
        console.warn(
          `Auth account ${redactAddress(authAccount.authAddress)} not found in wallet. Import as watch-only.`
        );
      }

      const publicKey = algosdk.decodeAddress(authAccount.address).publicKey;

      const accountMetadata: RekeyedAccountMetadata = {
        id: this.generateAccountId(),
        address: authAccount.address,
        publicKey: Buffer.from(publicKey).toString('hex'),
        type: AccountType.REKEYED,
        label: label || `Auth Account (${authAccount.networkName})`,
        color: color || this.generateAccountColor(),
        notes,
        isHidden: false,
        createdAt: new Date().toISOString(),
        importedAt: new Date().toISOString(),
        lastUsed: new Date().toISOString(),
        authAddress: authAccount.authAddress,
        originalOwner: false, // We didn't create this rekey relationship
        canSign,
        rekeyedAt: authAccount.firstSeen
          ? new Date(authAccount.firstSeen).toISOString()
          : undefined,
      };

      await this.addAccountToWallet(accountMetadata, creationGen);

      return accountMetadata;
    } catch (error) {
      console.error('Failed to import auth account:', redactError(error));
      throw error instanceof Error
        ? error
        : new Error('Failed to import auth account');
    }
  }

  // Private utility methods for MultiAccountWalletService
  private static generateAccountId(): string {
    return `account_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  private static generateWalletId(): string {
    return `wallet_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  private static generateAccountColor(): string {
    const colors = [
      '#FF6B6B',
      '#4ECDC4',
      '#45B7D1',
      '#96CEB4',
      '#FFEAA7',
      '#DDA0DD',
      '#98D8C8',
      '#F7DC6F',
    ];
    return colors[Math.floor(Math.random() * colors.length)];
  }

  private static cleanMnemonic(mnemonic: string): string {
    return mnemonic
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .split(' ')
      .filter((word) => word.length > 0)
      .join(' ');
  }

  /**
   * TASK-124: Parse a hex-encoded 64-byte Algorand secret key and verify that
   * its appended public key actually matches the seed.
   *
   * An Algorand `sk` is `seed(32) || publicKey(32)`. A corrupted or hand-edited
   * key whose trailing 32 bytes no longer correspond to the seed would be
   * imported at one address (derived from the appended pubkey) yet sign for a
   * different address (derived from the seed), silently producing an
   * unrecoverable account. We reject on mismatch instead.
   *
   * The check uses the algosdk round-trip `sk -> mnemonic -> sk`, which rebuilds
   * the sk from the seed alone, then compares the seed-derived address to the
   * address encoded from the appended pubkey. Public keys are not secret, so a
   * plain string comparison is fine (no constant-time compare needed). Every
   * legitimately generated key (algosdk / Pera / mnemonic export) round-trips
   * unchanged; only mismatched keys are rejected.
   */
  private static validateAndParseSecretKey(privateKeyHex: string): Uint8Array {
    if (!privateKeyHex || typeof privateKeyHex !== 'string') {
      throw new Error('Private key must be a non-empty string');
    }

    const cleanHex = privateKeyHex.trim().replace(/^0x/i, '');

    if (!/^[0-9a-fA-F]+$/.test(cleanHex)) {
      throw new Error('Invalid private key: must be hexadecimal format');
    }

    if (cleanHex.length !== 128) {
      throw new Error(
        'Invalid private key: must be 64 bytes (128 hex characters)'
      );
    }

    const sk = new Uint8Array(
      cleanHex.match(/.{1,2}/g)!.map((byte) => parseInt(byte, 16))
    );

    // Reject keys whose appended public key does not match the seed.
    const seedAddr = algosdk
      .mnemonicToSecretKey(algosdk.secretKeyToMnemonic(sk))
      .addr.toString();
    const appendedAddr = algosdk.encodeAddress(sk.slice(32));
    if (seedAddr !== appendedAddr) {
      throw new Error(
        'Invalid private key: public key does not match the seed'
      );
    }

    return sk;
  }

  private static parsePrivateKey(privateKeyHex: string): Uint8Array {
    return this.validateAndParseSecretKey(privateKeyHex);
  }

  /**
   * getCurrentWallet for a decision that must not fail open (TASK-443, Codex
   * bug-hunter): getCurrentWallet still runs first so a legacy copy migrates,
   * but its null is ambiguous (absent, a swallowed read error, or the bounded
   * legacy read timing out). A null is confirmed with the strict read, which
   * throws on any of those, so only a genuinely absent wallet reads as null.
   */
  static async getCurrentWalletConfirmed(): Promise<Wallet | null> {
    const wallet = await this.getCurrentWallet();
    if (wallet) {
      return wallet;
    }
    if (await this.readWalletStrict()) {
      throw new Error('Wallet could not be read; try again');
    }
    return null;
  }

  // Public so auth-account-discovery can reuse the same lookup/dedup logic.
  static async findAccountByAddress(
    address: string
  ): Promise<AccountMetadata | null> {
    const wallet = await this.getCurrentWallet();
    if (!wallet) {
      return null;
    }
    return wallet.accounts.find((acc) => acc.address === address) || null;
  }

  /**
   * The parsed wallet for a decision that must not fail open (import's
   * duplicate check and default label): the strict, bounded read
   * (readWalletForMutation), which throws instead of reading as "no wallet".
   * It never enqueues on the write chain. null = no wallet.
   */
  static async readWalletStrict(): Promise<Wallet | null> {
    const raw = await this.readWalletForMutation();
    if (raw == null) {
      return null;
    }
    const wallet = JSON.parse(raw) as Wallet;
    if (!Array.isArray(wallet?.accounts)) {
      throw new Error('Corrupt wallet blob: accounts is not an array');
    }
    return wallet;
  }

  /**
   * The wallet reader AccountSecureStorage.deleteAccount calls inside the key
   * mutex. No wallet throws: an empty list would read as "no other copy".
   */
  private static async readAccountsForKeyDelete(): Promise<AccountMetadata[]> {
    const wallet = await this.readWalletStrict();
    if (!wallet) throw new Error('No wallet found');
    return wallet.accounts;
  }

  private static async getAccountCount(): Promise<number> {
    const wallet = await this.getCurrentWallet();
    return wallet ? wallet.accounts.length : 0;
  }

  private static async getWatchAccountCount(): Promise<number> {
    const wallet = await this.getCurrentWallet();
    if (!wallet) return 0;
    return wallet.accounts.filter((acc) => acc.type === AccountType.WATCH)
      .length;
  }

  private static async getRekeyedAccountCount(): Promise<number> {
    const wallet = await this.getCurrentWallet();
    if (!wallet) return 0;
    return wallet.accounts.filter((acc) => acc.type === AccountType.REKEYED)
      .length;
  }

  private static async verifyRekeyRelationship(
    originalAddress: string,
    authAddress: string
  ): Promise<boolean> {
    try {
      const normalizedOriginal = originalAddress.trim();
      const normalizedAuth = authAddress.trim();

      if (
        !algosdk.isValidAddress(normalizedOriginal) ||
        !algosdk.isValidAddress(normalizedAuth)
      ) {
        return false;
      }

      const networkService = NetworkService.getInstance();
      const accountInfo =
        await networkService.getAccountInfo(normalizedOriginal);

      if (!accountInfo) {
        return false;
      }

      // algosdk v3 exposes the auth address as `authAddr` (an Address object
      // with publicKey bytes), not the legacy kebab-case 'auth-addr' (which is
      // always undefined in v3 — reading it made rekey verification always fail).
      const authAddr = (accountInfo as any).authAddr;
      const reportedAuthAddress =
        typeof authAddr === 'string'
          ? authAddr
          : authAddr?.publicKey
            ? algosdk.encodeAddress(new Uint8Array(authAddr.publicKey))
            : undefined;
      if (!reportedAuthAddress) {
        return false;
      }

      return reportedAuthAddress.toUpperCase() === normalizedAuth.toUpperCase();
    } catch (error) {
      console.error('Failed to verify rekey relationship', redactError(error));
      return false;
    }
  }

  private static async ensureLedgerAssociation(
    wallet: Wallet,
    account: LedgerAccountMetadata,
    deviceInfo: LedgerDeviceInfo,
    // TASK-212: epoch captured by the caller before it read `wallet`, so this
    // metadata-timestamp write is skipped if a reset raced that read.
    readEpoch: number
  ): Promise<LedgerAccountMetadata> {
    const accountIndex = wallet.accounts.findIndex(
      (acc) => acc.id === account.id
    );
    if (accountIndex === -1) {
      return account;
    }

    const lastConnection = account.lastDeviceConnection
      ? Date.parse(account.lastDeviceConnection)
      : NaN;
    const shouldUpdateTimestamp =
      Number.isNaN(lastConnection) || Date.now() - lastConnection > 60_000;

    const nextAccount: LedgerAccountMetadata = {
      ...account,
      deviceId: deviceInfo.id,
      deviceName: deviceInfo.name ?? account.deviceName,
      lastDeviceConnection: shouldUpdateTimestamp
        ? new Date().toISOString()
        : account.lastDeviceConnection,
    };

    if (
      account.deviceId === nextAccount.deviceId &&
      account.deviceName === nextAccount.deviceName &&
      account.lastDeviceConnection === nextAccount.lastDeviceConnection
    ) {
      return account;
    }

    await this.updateAccountMetadata(
      {
        id: account.id,
        deviceId: nextAccount.deviceId,
        deviceName: nextAccount.deviceName,
        lastDeviceConnection: nextAccount.lastDeviceConnection,
      },
      readEpoch
    );

    return nextAccount;
  }

  private static async addAccountToWallet(
    accountMetadata: AccountMetadata,
    // TASK-220: the secure reset generation captured by the caller BEFORE it
    // wrote any secret. Threaded into every metadata creation/add write so a
    // full reset racing this account-add aborts the write (ResetRacedError)
    // rather than resurrecting a wiped wallet or orphaning the new key.
    creationGen: number
  ): Promise<void> {
    const readEpoch = walletResetEpoch;
    await this.storeWallet(
      (wallet) => {
        if (!wallet) {
          return {
            id: this.generateWalletId(),
            version: '1.0',
            createdAt: new Date().toISOString(),
            accounts: [accountMetadata],
            activeAccountId: accountMetadata.id,
            settings: this.getDefaultWalletSettings(),
          };
        }
        if (
          wallet.accounts.some(
            (account) =>
              account.id === accountMetadata.id ||
              account.address === accountMetadata.address
          )
        ) {
          throw new AccountExistsError('Account already exists in wallet');
        }
        // With no listed account selected (deleting the last account leaves
        // the wallet with a stale active id), the new account becomes active.
        const hasActive = wallet.accounts.some(
          (account) => account.id === wallet.activeAccountId
        );
        wallet.accounts.push(accountMetadata);
        if (!hasActive) {
          wallet.activeAccountId = accountMetadata.id;
        }
        return wallet;
      },
      readEpoch,
      creationGen
    );
  }

  /**
   * TASK-212 — serialize a WALLET_KEY mutation on the shared write chain so
   * writes and wipes never interleave at the storage layer. Each task runs after
   * the previous settles (success OR failure); a task's rejection is isolated so
   * it can't poison later writes, but is still surfaced to THIS caller.
   */
  private static enqueueWalletWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = walletWriteChain.then(task, task);
    walletWriteChain = run.catch(() => {});
    return run;
  }

  /**
   * Persist the wallet metadata, serialized on the write chain.
   *
   * TASK-212 — pass `readEpoch` for any write DERIVED FROM A PRIOR getCurrentWallet
   * READ (the read-repair writes AND every intentional read-modify-write mutation:
   * addAccount, deleteAccount, setActiveAccount, label/metadata updates, ledger
   * association, standard→remote-signer conversion, …). The write is then SKIPPED
   * if a wipe/reset advanced the reset epoch since that read, so a concurrent
   * restore/reset can't be undone by re-persisting the pre-reset blob (which would
   * recreate account records whose secure keys were already wiped). The epoch is
   * re-checked INSIDE the serialized task (after any earlier-enqueued wipe), and
   * the write chain still guarantees a wipe enqueued afterward wins even if the
   * check narrowly passes. New account additions use a callback to read and
   * mutate the latest wallet inside the queue. Explicit wallet replacement
   * (createWallet / persistRestoredWallet) passes no epoch.
   */
  private static async storeWallet(
    wallet: Wallet | ((current: Wallet | null) => Wallet),
    readEpoch?: number,
    // TASK-220: pass for a CREATION/ADD write that follows a fresh key/account
    // creation (createWallet, ledger/restore creation,
    // and the STANDARD existing-wallet add). Captured before the secret write;
    // if the SECURE reset generation advanced since, a full reset raced this
    // creation, so the write is ABORTED with ResetRacedError (not silently
    // skipped) — the caller then rolls back the just-written secret and the
    // reset wins (DR-2). This is the guard that fires in the clearAll()→
    // clearAllWallets() window, where walletResetEpoch has not yet bumped.
    // A creation that starts while the wipe window is open captured NaN
    // (getResetGeneration), which the `!==` checks below always refuse.
    creationGen?: number,
    sourceRaw?: string
  ): Promise<void> {
    // Sanitize + serialize a SNAPSHOT now (synchronously), before enqueuing, so a
    // later in-place mutation of `wallet` by the caller can't alter what is
    // persisted once this task reaches the front of the chain.
    const snapshot =
      typeof wallet === 'function'
        ? null
        : JSON.stringify(this.sanitizeWalletForPersistence(wallet));
    const wrote = await this.enqueueWalletWrite(async () => {
      // TASK-220 creation/add guard: abort if a reset advanced the SECURE
      // generation since this creation captured it. Throwing (not skipping) lets
      // the caller roll back the secret it already wrote so neither store keeps a
      // half-created account.
      if (
        creationGen !== undefined &&
        AccountSecureStorage.getResetGeneration() !== creationGen
      ) {
        throw new ResetRacedError();
      }
      if (readEpoch !== undefined) {
        // Guarded write (read-repair OR intentional read-modify-write): skip if a
        // wipe advanced the epoch since the read this write derives from...
        if (readEpoch !== walletResetEpoch) {
          // A creation/add write must ABORT (so its secret is rolled back), not
          // silently skip like a pure read-modify-write mutation.
          if (creationGen !== undefined) throw new ResetRacedError();
          return false;
        }
        // ...OR if a wipe has COMPLETED (tombstone set AND primary now absent)
        // since. A reset started in the epoch-bump→removeItem gap leaves the epoch
        // matching but the wipe task's tombstone set before this write runs, so
        // the tombstone is the backstop against a stale mutation resurrecting the
        // just-wiped wallet. Require the primary to actually be ABSENT: a stuck
        // tombstone left beside a still-present primary (a failed removeItem/
        // tombstone-clear, or a crash mid-write) must NOT silently disable
        // mutations — such a write is not a resurrection and proceeds below,
        // clearing the stale marker. (Creation writes pass no epoch.)
        const wiped = await storage.getItem(this.WIPE_TOMBSTONE_KEY);
        // A fresh add after a completed wipe may create a wallet. Its secure
        // generation and epoch still reject a reset racing this operation.
        if (
          wiped != null &&
          !(typeof wallet === 'function' && creationGen !== undefined)
        ) {
          const current = await storage.getItem(this.WALLET_KEY);
          if (current == null) {
            if (creationGen !== undefined) throw new ResetRacedError();
            return false;
          }
        }
      }
      // Read repair must never overwrite a mutation committed since its read.
      if (
        sourceRaw !== undefined &&
        (await storage.getItem(this.WALLET_KEY)) !== sourceRaw
      ) {
        return false;
      }
      // Mutations read strictly INSIDE the queue. A read error or corrupt blob
      // must never become an empty wallet, and another mutation cannot commit
      // between this read and the write. Do not call getCurrentWallet here: its
      // read/repair work also queues writes and would deadlock this task.
      let serialized = snapshot!;
      if (typeof wallet === 'function') {
        const raw = await this.readWalletForMutation();
        const current = raw == null ? null : (JSON.parse(raw) as Wallet);
        if (raw != null && (!current || !Array.isArray(current.accounts))) {
          throw new Error('Corrupt wallet blob: accounts is not an array');
        }
        serialized = JSON.stringify(
          this.sanitizeWalletForPersistence(wallet(current))
        );
        // A reset can advance either generation while the strict read awaits.
        if (
          creationGen !== undefined &&
          AccountSecureStorage.getResetGeneration() !== creationGen
        ) {
          throw new ResetRacedError();
        }
        if (readEpoch !== undefined && readEpoch !== walletResetEpoch) {
          if (creationGen !== undefined) throw new ResetRacedError();
          return false;
        }
      }
      // Legacy cleanup remains outside the chain. A mutation's strict legacy
      // read, when needed, must finish before it can safely create a wallet.
      await storage.setItem(this.WALLET_KEY, serialized);
      // A primary blob now exists — the wiped state (if any) is over. Clear the
      // durable tombstone with the write so migrateLegacyValue is re-enabled
      // and no stale "wiped" marker lingers past a create/restore.
      // Best-effort (audit 10-29, Luna P2): the blob has landed, so this write
      // has committed and must not report failure. A caller that rolls back
      // on failure (account create/import) would otherwise delete the secret
      // of an account whose metadata is persisted. A tombstone left beside a
      // present primary is harmless: the primary read wins and mutations
      // proceed (see the guard above).
      try {
        await storage.removeItem(this.WIPE_TOMBSTONE_KEY);
      } catch (error) {
        console.warn(
          'Wipe tombstone not cleared after a committed wallet write:',
          redactError(error)
        );
      }
      return true;
    });
    // Best-effort legacy secure-store cleanup, OUTSIDE the chain and
    // fire-and-forget so a stalled keychain op can't hold up this write (or the
    // chain). Harmless if it lingers: the primary copy is authoritative and
    // getStoredValue prefers it (migrateLegacyValue only runs when primary is
    // absent).
    if (wrote) {
      void this.clearLegacyValue(this.WALLET_KEY);
    }
  }

  /**
   * TASK-111: Public wrapper used by the backup/restore flow to persist a
   * restored wallet through the same sanitizing path as every other write.
   * Delegates to the private storeWallet(), which strips per-account mnemonics
   * via sanitizeWalletForPersistence() and clears any legacy secure-store copy.
   * Restore code MUST use this instead of a raw storage.setItem so a restored
   * wallet can never leak a mnemonic into general storage.
   *
   * TASK-220: pass the secure reset generation captured at the start of the
   * restore so this commit is ABORTED (ResetRacedError) if a full reset raced
   * the restore — the restore then rolls back the secrets it wrote (DR-2).
   */
  static async persistRestoredWallet(
    wallet: Wallet,
    creationGen?: number
  ): Promise<void> {
    await this.storeWallet(wallet, undefined, creationGen);
  }

  /**
   * TASK-504: "this device is fresh", decided INSIDE a wallet-queue task on the
   * wallet blob re-read there, so no other wallet write can commit between the
   * blob read and this answer (DOC-507 section 1 rule 2). Fresh means the blob
   * holds zero accounts (absent counts) AND the key side reads empty
   * (AccountSecureStorage.isKeyStateEmptyStrict). The key-side reads take no
   * lock, so nothing here nests the key mutex inside the queue. Any read error,
   * a corrupt blob, or an un-migrated legacy blob THROWS; it is never "fresh".
   */
  static async isDeviceFreshStrict(): Promise<boolean> {
    return this.enqueueWalletWrite(async () => {
      const raw = await this.readWalletForMutation();
      if (raw != null) {
        const current = JSON.parse(raw) as Wallet | null;
        if (!current || !Array.isArray(current.accounts)) {
          throw new Error('Corrupt wallet blob: accounts is not an array');
        }
        if (current.accounts.length > 0) return false;
      }
      return AccountSecureStorage.isKeyStateEmptyStrict();
    });
  }

  /**
   * Add-only restore commit (TASK-504). Runs on the serialized write chain and
   * merges `accounts` into the LATEST wallet blob, re-read inside the task, so
   * nothing is written back from a snapshot taken earlier. An account whose id
   * or address is on the wallet by then is not added and is returned in
   * `skipped`; nothing already on the wallet is changed, and the active account
   * and wallet id stay. With no wallet (or no accounts) the wallet is created
   * from `shell` with the first added account active. `creationGen` aborts the
   * commit (ResetRacedError) if a reset raced the restore.
   */
  static async mergeRestoredAccounts(
    accounts: AccountMetadata[],
    creationGen: number,
    shell: Omit<Wallet, 'accounts' | 'activeAccountId'>
  ): Promise<{
    added: string[];
    skipped: { id: string; reason: 'id' | 'address' }[];
    /** The blob re-read inside the task already held accounts (not a fresh
     *  device at the moment of the commit). */
    hadAccounts: boolean;
  }> {
    if (accounts.length === 0) {
      return { added: [], skipped: [], hadAccounts: false };
    }
    const readEpoch = walletResetEpoch;
    let added: string[] = [];
    let skipped: { id: string; reason: 'id' | 'address' }[] = [];
    let hadAccounts = false;
    await this.storeWallet(
      (current) => {
        added = [];
        skipped = [];
        const base: Wallet = current ?? {
          ...shell,
          accounts: [],
          activeAccountId: '',
        };
        const taken = base.accounts.slice();
        for (const account of accounts) {
          if (taken.some((existing) => existing.id === account.id)) {
            skipped.push({ id: account.id, reason: 'id' });
          } else if (
            taken.some((existing) => existing.address === account.address)
          ) {
            skipped.push({ id: account.id, reason: 'address' });
          } else {
            taken.push(account);
            added.push(account.id);
          }
        }
        hadAccounts = base.accounts.length > 0;
        const activeStillListed = base.accounts.some(
          (existing) => existing.id === base.activeAccountId
        );
        return {
          ...base,
          accounts: taken,
          activeAccountId:
            hadAccounts && activeStillListed
              ? base.activeAccountId
              : (added[0] ?? base.activeAccountId),
        };
      },
      readEpoch,
      creationGen
    );
    return { added, skipped, hadAccounts };
  }

  private static getDefaultWalletSettings(): WalletSettings {
    return {
      theme: 'system',
      currency: 'USD',
      numberLocale: null,
      hideSmallBalances: false,
      requireBiometric: true,
      autoLock: 15,
      notifications: {
        transactionAlerts: true,
        priceAlerts: true,
        securityAlerts: true,
        pushNotifications: true,
      },
    };
  }

  // Storage methods using platform adapters
  private static async getStoredValue(key: string): Promise<string | null> {
    try {
      // TASK-220 (DR-3): serialize ONLY the primary read on the write chain so it
      // observes a wipe's removeItem that was enqueued before it. Closes the
      // stale-read window where getCurrentWallet, having captured walletResetEpoch
      // AFTER a reset already bumped it, still reads the pre-wipe blob because the
      // wipe's removeItem is queued (so resetRacedRead sees a matching epoch and
      // returns the stale wallet). Idle chain → ~one microtask; an active wipe →
      // the read waits for it (the correct read-after-wipe). No reentrancy: the
      // enqueued task does ONLY getItem; migrateLegacyValue enqueues its OWN task
      // AFTER this read resolves — sequential, never nested. Parse/heal stay off
      // the chain (this returns just the raw string).
      const value = await this.enqueueWalletWrite(() => storage.getItem(key));
      if (value) {
        return value;
      }

      return await this.migrateLegacyValue(key);
    } catch (error) {
      console.error(
        `Failed to get stored value for key ${key}:`,
        redactError(error)
      );
      return null;
    }
  }

  /**
   * STRICT, boot-only wallet-presence probe (TASK-213). Unlike getCurrentWallet()
   * — which swallows storage read errors and resolves `null`, making a genuine
   * read FAILURE indistinguishable from "no wallet" (the auth-init fail-OPEN) —
   * this variant THROWS on a genuine storage read failure (or a present-but-
   * corrupt/unparseable blob) and resolves `false` ONLY for genuine ABSENCE (no
   * wallet stored, or a stored wallet with zero accounts).
   *
   * It does NOT decrypt or return key material, does NOT heal-on-read, and does
   * NOT touch the module wallet cache — it only answers "does a usable wallet
   * exist?" so the auth-init path can distinguish absence from failure.
   *
   * Used EXCLUSIVELY by AuthContext.checkInitialAuthState so lock computation can
   * fail CLOSED (the "secure storage unavailable" recovery state) on a storage
   * read failure. Every OTHER caller must keep using getCurrentWallet(), whose
   * error-swallowing contract (resolve null on failure) is relied on across its
   * many call sites, including signing.
   */
  static async hasWalletWithAccountsStrict(): Promise<boolean> {
    // Strict raw read: a throw (keychain / AsyncStorage unavailable) propagates
    // to the caller instead of collapsing to null.
    const walletData = await this.getStoredValueStrict(this.WALLET_KEY);
    if (!walletData) {
      // Genuine ABSENCE — no wallet blob in either the primary or legacy location.
      return false;
    }
    // A present-but-corrupt blob is a read FAILURE, not absence: let JSON.parse
    // throw so the caller fails CLOSED rather than treating corruption as "no
    // wallet" (which would drop into the unlocked setup state).
    const parsed = JSON.parse(walletData) as Wallet;
    if (!Array.isArray(parsed.accounts)) {
      // Valid JSON but a structurally-corrupt wallet (missing / non-array
      // `accounts`, e.g. {"accounts":{}}). That is corruption, NOT absence —
      // fail CLOSED by throwing so the auth-init path enters recovery rather
      // than the unlocked setup state. Only a genuine EMPTY array below is the
      // intended absence-like "no accounts yet" ⇒ setup case.
      throw new Error(
        'Corrupt wallet blob: `accounts` is present but not an array'
      );
    }
    return parsed.accounts.length > 0;
  }

  /**
   * STRICT probe, run at boot and, while the restore-before-PIN breadcrumb is
   * set, on each WalletConnect arrival (the entry guard): does a persisted wallet hold ≥1 locally-KEY-BEARING
   * (STANDARD) account? (TASK-213 Codex round-4). A STANDARD account stores its
   * private key encrypted under the user secret, and setupPin ALWAYS precedes the
   * key import (SecuritySetupScreen), so a STANDARD account can NEVER exist
   * without a PIN having been configured. WATCH / LEDGER / REMOTE_SIGNER accounts
   * hold no local PIN-wrapped key, so a PIN-less wallet of only those is legit.
   *
   * The auth-init path uses this as a corroborating durable signal (wallet
   * metadata lives in plaintext AsyncStorage, UNAFFECTED by an Android keystore
   * desync) to close the residual Android fail-OPEN the per-key presence sentinel
   * cannot cover: a PRE-sentinel install whose keystore breaks on its very first
   * boot after upgrade has no sentinel yet, so a swallowed-to-null PIN read looks
   * like genuine absence — but if a STANDARD account exists, that "absence" is
   * impossible and must be a read FAILURE ⇒ fail CLOSED.
   *
   * PROPAGATES a storage READ failure (fail closed, same as the sibling strict
   * reads); resolves `false` for genuine absence or a structurally-unusable blob
   * (whose corruption is already surfaced by hasWalletWithAccountsStrict). It only
   * ever answers a POSITIVE "a key-bearing account exists", never weakens a verdict.
   */
  static async hasKeyBearingAccountStrict(): Promise<boolean> {
    const walletData = await this.getStoredValueStrict(this.WALLET_KEY);
    if (!walletData) {
      return false;
    }
    let rekeyedIds: string[] = [];
    try {
      const parsed = JSON.parse(walletData) as Wallet;
      if (!Array.isArray(parsed.accounts)) {
        return false;
      }
      // STANDARD, or REKEYED with `originalOwner: true` (TASK-419): the durable,
      // keystore-independent signal that rekeyManager converted a STANDARD
      // account and kept its key. It must not depend on a secure read: a
      // pre-sentinel Android keystore failure reads the secret as null exactly
      // like the PIN.
      if (
        parsed.accounts.some((acc) => classifyKeyHolding(acc) === 'present')
      ) {
        return true;
      }
      rekeyedIds = parsed.accounts
        .filter(
          (acc) =>
            classifyKeyHolding(acc) === 'unresolved' &&
            typeof acc.id === 'string' &&
            acc.id !== ''
        )
        .map((acc) => acc.id);
    } catch {
      // A corrupt blob is handled (thrown) by hasWalletWithAccountsStrict; here we
      // must not emit a false POSITIVE, so treat an unparseable blob as "unknown".
      return false;
    }
    // Any other REKEYED account is key-bearing only if a secret is present
    // (discovered/imported REKEYED accounts hold none). A probe failure
    // PROPAGATES (fail closed, like the sibling strict reads). Concurrent, so
    // the AuthContext read stays one probe deep under its outer timeout.
    const present = await Promise.all(
      rekeyedIds.map((id) => AccountSecureStorage.probeSecretPresenceStrict(id))
    );
    return present.some(Boolean);
  }

  /**
   * STRICT, boot-only read of the STANDARD (key-bearing) account ids from the
   * persisted wallet blob (TASK-222). Sibling of hasKeyBearingAccountStrict, but
   * returns the ids so the cross-store reconcile can match blob accounts against
   * secure-store secrets. FAILS CLOSED: a storage read failure or a corrupt blob
   * (unparseable, or `accounts` present-but-not-an-array) PROPAGATES so the
   * reconcile aborts its destructive pass rather than treating corruption as
   * "no STANDARD accounts" (which would orphan-delete every real secret). A
   * genuine ABSENCE (no blob, or an empty/tombstoned blob) resolves `[]`. No
   * decrypt, no heal-on-read, no cache side effect.
   */
  static async getStandardAccountIdsStrict(): Promise<string[]> {
    // A present-but-EMPTY primary blob ('') is CORRUPTION, not absence (a
    // genuinely absent wallet is null). Detect the raw empty string up front
    // and fail CLOSED rather than making every present secret look orphaned.
    const rawPrimary = await storage.getItem(this.WALLET_KEY);
    if (rawPrimary === '') {
      throw new Error('Corrupt wallet blob: present but empty');
    }
    const walletData = await this.getStoredValueStrict(this.WALLET_KEY);
    // `== null` (not truthiness): a '' surfaced from the legacy location is also
    // corruption and must reach JSON.parse (which throws) rather than collapse.
    if (walletData == null) {
      // Genuine absence — mirrors hasWalletWithAccountsStrict's absence case.
      return [];
    }
    // Let JSON.parse throw on a corrupt blob so the caller fails CLOSED.
    const parsed = JSON.parse(walletData) as Wallet;
    if (!Array.isArray(parsed.accounts)) {
      throw new Error(
        'Corrupt wallet blob: `accounts` is present but not an array'
      );
    }
    // This is a RAW strict read (no heal/validate pass like getCurrentWallet), so
    // validate EVERY account entry fully rather than silently filtering. A
    // malformed entry — a non-string/empty id, or an UNRECOGNIZED `type` — is
    // CORRUPTION, not data: a STANDARD account whose `type` field is corrupted to
    // a non-standard value would silently drop out of the blob-standard set here,
    // and if that id is then supplied by the account list or journal with a
    // present secret, the reconcile would misclassify it as an orphan and DELETE
    // its secret. Throw so the reconcile fails closed on any malformed entry
    // (Codex). A genuinely non-STANDARD account (watch/ledger/rekeyed/remote) has
    // a recognized type and is simply not a STANDARD id — that is valid data.
    const validTypes = new Set<string>(Object.values(AccountType));
    for (const acc of parsed.accounts) {
      if (
        acc == null ||
        typeof acc.id !== 'string' ||
        acc.id === '' ||
        !validTypes.has(acc.type)
      ) {
        throw new Error('Corrupt wallet blob: malformed account entry');
      }
      if (
        acc.type === AccountType.STANDARD &&
        (typeof acc.address !== 'string' ||
          (acc.label !== undefined && typeof acc.label !== 'string'))
      ) {
        throw new Error(
          'Corrupt wallet blob: malformed standard account details'
        );
      }
    }
    return parsed.accounts
      .filter((acc) => acc.type === AccountType.STANDARD)
      .map((acc) => acc.id);
  }

  /**
   * STRICT read of the blob's account ids for the boot reconcile (TASK-419):
   * `standardIds` (phantom candidates, as before) and `allIds`, every account of
   * ANY type. A secret is owned by any blob account with its id, not only a
   * STANDARD one: rekeying converts STANDARD → REKEYED in the blob only and the
   * original key is deliberately retained (rekeyManager converts back when it
   * still finds it). Same fail-closed validation as getStandardAccountIdsStrict.
   */
  static async getBlobAccountIdsStrict(): Promise<{
    standardIds: string[];
    allIds: string[];
    standardAccounts: { id: string; address: string; label: string }[];
  }> {
    const rawPrimary = await storage.getItem(this.WALLET_KEY);
    if (rawPrimary === '') {
      throw new Error('Corrupt wallet blob: present but empty');
    }
    const walletData = await this.getStoredValueStrict(this.WALLET_KEY);
    if (walletData == null) {
      return { standardIds: [], allIds: [], standardAccounts: [] };
    }
    const parsed = JSON.parse(walletData) as Wallet;
    if (!Array.isArray(parsed.accounts)) {
      throw new Error(
        'Corrupt wallet blob: `accounts` is present but not an array'
      );
    }
    const validTypes = new Set<string>(Object.values(AccountType));
    for (const acc of parsed.accounts) {
      if (
        acc == null ||
        typeof acc.id !== 'string' ||
        acc.id === '' ||
        !validTypes.has(acc.type)
      ) {
        throw new Error('Corrupt wallet blob: malformed account entry');
      }
      // The reconcile persists a STANDARD phantom's address + label before it
      // prunes, so those must be well-formed (same check as the sibling reader).
      if (
        acc.type === AccountType.STANDARD &&
        (typeof acc.address !== 'string' ||
          (acc.label !== undefined && typeof acc.label !== 'string'))
      ) {
        throw new Error(
          'Corrupt wallet blob: malformed standard account details'
        );
      }
    }
    // A duplicated id is CORRUPTION: pruneStandardAccounts filters by id, so a
    // STANDARD phantom sharing an id with another entry would remove both.
    if (
      new Set(parsed.accounts.map((acc) => acc.id)).size !==
      parsed.accounts.length
    ) {
      throw new Error('Corrupt wallet blob: duplicate account id');
    }
    return {
      standardIds: parsed.accounts
        .filter((acc) => acc.type === AccountType.STANDARD)
        .map((acc) => acc.id),
      allIds: parsed.accounts.map((acc) => acc.id),
      standardAccounts: parsed.accounts
        .filter((acc) => acc.type === AccountType.STANDARD)
        .map((acc) => ({
          id: acc.id,
          address: acc.address,
          label: acc.label ?? '',
        })),
    };
  }

  /**
   * Remove the given STANDARD account ids from the wallet blob only (TASK-222
   * reconcile: phantom-metadata repair — a blob STANDARD account whose secret is
   * strictly absent). Touches ONLY the wallet metadata blob; the secure store is
   * the caller's separate concern (a phantom has no secret to delete). If the
   * prune empties the wallet, performs the metadata wipe (tombstone + memo bust
   * + epoch bump) inside the same queue task instead of persisting an
   * empty accounts array. Epoch-guarded like every other blob mutation so a reset
   * racing boot is not undone. A no-op when nothing matches.
   */
  static async pruneStandardAccounts(
    ids: string[],
    options?: { shouldAbort?: () => boolean; onCommit?: () => void }
  ): Promise<boolean> {
    if (ids.length === 0) return false;
    // An already-aborted run must not even cancel the subscribe passes below.
    if (options?.shouldAbort?.()) return false;
    // TASK-192: this removes a SUBSET of accounts without going through
    // deleteAccount or clearAllWallets, so neither of those guards covers it.
    // A boot-time subscribe pass holding the pre-prune snapshot would otherwise
    // batch-write a subscription for an account this call just removed.
    invalidateAccountSubscribePasses();
    const readEpoch = walletResetEpoch;
    const wrote = await this.enqueueWalletWrite(async () => {
      const raw = await this.readWalletForMutation();
      if (raw == null || readEpoch !== walletResetEpoch) return false;
      const wallet = JSON.parse(raw) as Wallet;
      const toPrune = new Set(ids);
      const remaining = wallet.accounts.filter((acc) => !toPrune.has(acc.id));
      if (remaining.length === wallet.accounts.length) return false;
      if (options?.shouldAbort?.()) return false;
      // Commit point: after this synchronous callback, the bounded caller waits for the write.
      options?.onCommit?.();
      if (remaining.length === 0) {
        // Make the empty-wallet decision and removal in the same queue task;
        // calling clearAllWallets after releasing the queue could erase an add.
        invalidateRekeyStatus();
        walletResetEpoch++;
        const bumpedEpoch = walletResetEpoch;
        cachedWalletRawString = null;
        cachedWallet = null;
        try {
          await storage.setItem(this.WIPE_TOMBSTONE_KEY, '1');
          await storage.removeItem(this.WALLET_KEY);
        } catch (error) {
          if (walletResetEpoch === bumpedEpoch) walletResetEpoch = readEpoch;
          throw error;
        }
      } else {
        wallet.accounts = remaining;
        if (toPrune.has(wallet.activeAccountId)) {
          wallet.activeAccountId = remaining[0].id;
        }
        await storage.setItem(
          this.WALLET_KEY,
          JSON.stringify(this.sanitizeWalletForPersistence(wallet))
        );
        await storage.removeItem(this.WIPE_TOMBSTONE_KEY);
      }
      return true;
    });
    if (wrote) void this.clearLegacyValue(this.WALLET_KEY);
    return wrote;
  }

  /**
   * The wallet blob for a mutation running INSIDE the write chain (audit
   * #5/#6). A primary read error propagates and absence is null, as in
   * getStoredValueStrict, with two differences on the legacy fallback:
   * - The legacy secure-store read is bounded (LEGACY_READ_ON_CHAIN_MS) and a
   *   timeout fails the mutation closed. TASK-212: a hanging keychain op must
   *   never block every later write or wipe.
   * - A legacy copy is never mutated here. It can still carry unmigrated
   *   secrets that sanitizeWalletForPersistence would strip, so the mutation
   *   aborts and getCurrentWallet migrates the copy off the chain first.
   */
  private static async readWalletForMutation(): Promise<string | null> {
    const value = await storage.getItem(this.WALLET_KEY);
    if (value != null) {
      return value;
    }
    const wiped = await storage.getItem(this.WIPE_TOMBSTONE_KEY);
    if (wiped != null) {
      return null;
    }
    const legacy = await withTimeout(
      secureStorage.getItem(this.WALLET_KEY),
      LEGACY_READ_ON_CHAIN_MS,
      () => new Error('Wallet storage did not respond; try again')
    );
    if (legacy != null) {
      throw new Error(
        'Wallet data has not been migrated yet; reopen the wallet and try again'
      );
    }
    return null;
  }

  /**
   * Strict sibling of getStoredValue (TASK-213): reads the primary then the
   * legacy secure-store location but PROPAGATES storage read errors instead of
   * collapsing them to null. Resolves `null` ONLY for genuine absence (both
   * locations empty). No JSON parse, no migration WRITE, no cache side effect.
   */
  private static async getStoredValueStrict(
    key: string
  ): Promise<string | null> {
    // A throw here is a genuine read failure and propagates; `null` = absent.
    const value = await storage.getItem(key);
    if (value != null) {
      return value;
    }
    // TASK-212: for the wallet blob, honor the durable wipe tombstone BEFORE the
    // legacy fallback — a wiped wallet whose best-effort legacy delete failed must
    // read as ABSENT here too, so the strict boot probes never treat a surviving
    // legacy secure-store copy as a present wallet.
    if (key === this.WALLET_KEY) {
      const wiped = await storage.getItem(this.WIPE_TOMBSTONE_KEY);
      if (wiped != null) {
        return null;
      }
    }
    // TASK-450: bounded. Every strict boot probe reaches this read when the
    // primary blob is absent, and clearOrphanPin runs the reconcile (which reads
    // through here) with no outer timeout. A timeout THROWS like any other read
    // error, so each caller fails closed; it never reads as "no wallet".
    const legacy = await withTimeout(
      secureStorage.getItem(key),
      LEGACY_READ_OFF_CHAIN_MS,
      () => new Error('Legacy wallet storage did not respond')
    );
    return legacy ?? null;
  }

  /**
   * Strip key material from every account before persistence. TASK-212: this is
   * now type-AGNOSTIC — it removes ALL SECRET_ACCOUNT_FIELDS (mnemonic +
   * privateKey) from every account regardless of `type`, matching the
   * type-agnostic read-path detector/scrubber (accountHasSecretMaterial /
   * stripAccountSecrets, F-22/TASK-179). A corrupt/mistyped account carrying key
   * material on a non-STANDARD type is now scrubbed on the write path too, not
   * just the read path. STANDARD accounts keep the persisted-schema shape (an
   * explicit empty `mnemonic`).
   */
  private static sanitizeWalletForPersistence(wallet: Wallet): Wallet {
    return {
      ...wallet,
      accounts: wallet.accounts.map((account) => {
        const record: Record<string, unknown> = {
          ...(account as unknown as Record<string, unknown>),
        };
        for (const field of SECRET_ACCOUNT_FIELDS) {
          delete record[field];
        }
        if (record.type === AccountType.STANDARD) {
          record.mnemonic = '';
        }
        return record as unknown as AccountMetadata;
      }),
    };
  }

  private static async migrateLegacyValue(key: string): Promise<string | null> {
    try {
      // TASK-212: capture the reset epoch for the WALLET_KEY migration BEFORE
      // reading the legacy blob, so a concurrent wipe isn't undone by
      // re-persisting the migrated blob (this is a third read-path write to
      // WALLET_KEY, alongside heal-on-read and legacy-strip).
      const migrationEpoch = walletResetEpoch;

      // Try to get from secure storage (legacy location). TASK-443: bounded,
      // because getCurrentWallet reaches this read whenever the primary blob is
      // absent, and its callers (default labels, the watch/remote-signer/rekeyed
      // duplicate checks) must not hang on a stuck keychain. A timeout fails
      // closed: no migration write, and getCurrentWallet reads as null exactly
      // as on any other read error. The writes that follow those checks
      // re-read inside the write chain (readWalletForMutation), which is
      // bounded and refuses an unmigrated legacy copy.
      const legacyValue = await withTimeout(
        secureStorage.getItem(key),
        LEGACY_READ_OFF_CHAIN_MS,
        () => new Error('Legacy wallet storage did not respond')
      );
      if (!legacyValue) {
        return null;
      }

      if (key === this.WALLET_KEY) {
        // Fail CLOSED: sanitize the legacy wallet blob BEFORE it can reach general
        // storage. A corrupt/unparseable blob may still carry plaintext key
        // material, so on any parse/sanitize failure we must NOT copy the raw
        // payload into AsyncStorage — leave the legacy copy and report absence.
        let sanitized: string;
        try {
          const legacyWallet = JSON.parse(legacyValue) as Wallet;
          sanitized = JSON.stringify(
            this.sanitizeWalletForPersistence(legacyWallet)
          );
        } catch (error) {
          console.warn(
            'Failed to sanitize legacy wallet payload; not migrating',
            redactError(error)
          );
          return null;
        }

        // Serialize + epoch-guard the WALLET_KEY migration on the write chain.
        const migrated = await this.enqueueWalletWrite(async () => {
          if (migrationEpoch !== walletResetEpoch) {
            // A wipe/reset raced this migration — do NOT resurrect the blob.
            return false;
          }
          // TASK-212: re-check primary ABSENCE inside the serialized task. A
          // concurrent createWallet/restore may have written a fresh primary blob
          // while we awaited the legacy value; migrating the stale legacy blob
          // would clobber it (a reset epoch doesn't change in this race). Because
          // that write is also serialized on this chain, this read is atomic wrt
          // it.
          const current = await storage.getItem(key);
          if (current != null) {
            return false;
          }
          // TASK-212: honor the durable wipe tombstone. If the wallet was
          // intentionally wiped and not since re-created, a surviving legacy copy
          // must NOT resurrect it — this holds even across an app restart (when
          // the in-memory reset epoch has reset to 0). Any create/restore clears
          // the tombstone, at which point a primary exists and migration no
          // longer fires.
          const wiped = await storage.getItem(this.WIPE_TOMBSTONE_KEY);
          if (wiped != null) {
            return false;
          }
          await storage.setItem(key, sanitized);
          return true;
        });
        // Drop the legacy copy either way; the wipe path also clears it.
        await secureStorage.deleteItem(key).catch(() => {});
        return migrated ? sanitized : null;
      }

      await storage.setItem(key, legacyValue);
      await secureStorage.deleteItem(key).catch(() => {});
      return legacyValue;
    } catch (error) {
      console.error(
        `Failed to migrate legacy value for key ${key}:`,
        redactError(error)
      );
      return null;
    }
  }

  private static async clearLegacyValue(key: string): Promise<void> {
    try {
      await secureStorage.deleteItem(key).catch(() => {});
    } catch {
      // Ignore errors when clearing legacy storage
    }
  }
}

// Export legacy service for backward compatibility
export class WalletService extends MultiAccountWalletService {}
