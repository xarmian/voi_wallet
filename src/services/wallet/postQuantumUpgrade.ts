/**
 * Upgrading an account to a post-quantum key by rekey, and restoring that key
 * when its record is missing.
 *
 * The upgrade rekeys an ed25519 account A to F, the post-quantum key derived
 * from A's own phrase, so A's existing backup still restores both. The wallet
 * never rekeys to a key this device doesn't hold:
 *   1. A is checked fresh: not rekeyed on the network, no upgrade of it still
 *      live there;
 *   2. the Falcon self-test must have passed;
 *   3. F's record is created (or reused) from A's key;
 *   4. F's slot is read back and must re-derive F; the rekey targets the
 *      read-back record's address, never the one held from creation;
 *   5. A's own key signs the rekey at the normal fee; before it is submitted a
 *      marker is written on F (so F can't be deleted while it may land). F's
 *      per-key lock is held from step 4 until that marker is written, so a
 *      delete of F can't slip in between (see `falconKeyLock`);
 *   6. a landed rekey clears the marker, and so does one that provably never
 *      entered the pool or can no longer land. A pending or unknown outcome
 *      keeps it; the launch reconcile settles it from chain state.
 */
import {
  AccountMetadata,
  AccountType,
  FalconAccountMetadata,
  PendingUpgrade,
} from '@/types/wallet';
import {
  NetworkId,
  TransactionExpiredError,
  TransactionRejectedError,
} from '@/types/network';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  TransactionService,
  type SignProgressCallbacks,
} from '@/services/transactions';
import { NetworkService } from '@/services/network';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import {
  POST_QUANTUM_REKEY_COPY,
  POST_QUANTUM_REPAIR_BUSY_COPY,
  POST_QUANTUM_REPAIR_NOT_ADDED_COPY,
  POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY,
  POST_QUANTUM_REPAIR_TWO_RECORDS_COPY,
  POST_QUANTUM_REPAIR_UNCONFIRMED_COPY,
  POST_QUANTUM_REPAIR_WATCH_KEPT_COPY,
  POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
  PostQuantumRefusedError,
  PostQuantumRepairUnconfirmedError,
  postQuantumRepairTakenCopy,
} from '@/services/secure/falcon/postQuantum';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { WriteOutcomeUnknownError } from '@/services/secure/boundedWrites';
import { redactError } from '@/utils/logRedaction';
import {
  falconSlotIsEmpty,
  holdsUsableFalconKey,
  knownPostQuantumDerivation,
  holdsUsableOwnKey,
  isOwnKeyType,
  ownKeyDerivesPostQuantumAddress,
} from './ownKeyCustody';
import {
  FALCON_SIGNER_BEING_CHANGED_COPY,
  tryLockFalconKey,
} from './falconKeyLock';

export const POST_QUANTUM_UPGRADE_PENDING_COPY =
  'An upgrade for this account is still pending. Try again after it settles.';
export const POST_QUANTUM_UPGRADE_ALREADY_REKEYED_COPY =
  'This account is already rekeyed on this network. Remove the rekey first.';
export const POST_QUANTUM_UPGRADE_STATUS_COPY =
  "Couldn't check this account's rekey status on this network. Try again.";
export const POST_QUANTUM_UPGRADE_NO_KEY_COPY =
  "This account's own key isn't usable on this device, so it can't be upgraded.";
export const POST_QUANTUM_READ_BACK_COPY =
  "The post-quantum key couldn't be read back. Nothing was sent.";

const REKEY_NOTE = 'Upgrade to a post-quantum key';

export interface PostQuantumUpgradeResult {
  txId: string;
  confirmed: boolean;
  falconAccountId: string;
}

/**
 * Re-read a post-quantum record from storage and its key from its slot: the
 * record and its address, only when the slot re-derives that address.
 */
export async function readBackFalconSigner(
  falconAccountId: string
): Promise<FalconAccountMetadata> {
  const wallet = await MultiAccountWalletService.readWalletStrict();
  const record = wallet?.accounts.find((a) => a.id === falconAccountId);
  if (
    !record ||
    record.type !== AccountType.FALCON ||
    !(await holdsUsableFalconKey(record))
  ) {
    throw new Error(POST_QUANTUM_READ_BACK_COPY);
  }
  return record;
}

/** The rekey's error, or the error it carries as `cause`. */
function causeOf(error: unknown): unknown {
  return error instanceof Error && error.cause !== undefined
    ? error.cause
    : error;
}

/** Provably not on chain: never entered the pool, or past its last round. */
function cannotLand(error: unknown): boolean {
  const original = causeOf(error);
  return (
    original instanceof TransactionRejectedError ||
    original instanceof TransactionExpiredError ||
    error instanceof TransactionRejectedError ||
    error instanceof TransactionExpiredError
  );
}

/**
 * Whether an earlier upgrade of `sourceAddress` on `networkId` may still
 * land: a marker for it whose last valid round hasn't passed. An unreadable
 * round counts as live.
 */
async function hasLiveUpgrade(
  accounts: readonly AccountMetadata[],
  sourceAddress: string,
  networkId: NetworkId
): Promise<boolean> {
  const markers = accounts.flatMap((a) =>
    a.type === AccountType.FALCON ? (a.pendingUpgrades ?? []) : []
  );
  const same = markers.filter(
    (m) => m.sourceAddress === sourceAddress && m.networkId === networkId
  );
  if (same.length === 0) return false;
  let round: bigint;
  try {
    round = await NetworkService.getInstance(networkId).getLastRound();
  } catch {
    return true;
  }
  return same.some((m) => {
    try {
      return round <= BigInt(m.lastValid);
    } catch {
      return true;
    }
  });
}

/**
 * Upgrade the account to its post-quantum key on one network (steps above).
 * `pin` is what the auth modal collected (undefined with biometrics: the
 * vault gates the key read). `expectedSourceAddress` is the address the
 * request named, which must be the account's.
 */
export async function upgradeToPostQuantum(params: {
  sourceAccountId: string;
  expectedSourceAddress: string;
  networkId: NetworkId;
  pin?: string;
  signal?: AbortSignal;
  callbacks?: SignProgressCallbacks;
}): Promise<PostQuantumUpgradeResult> {
  const { networkId } = params;
  const wallet = await MultiAccountWalletService.readWalletStrict();
  const source = wallet?.accounts.find((a) => a.id === params.sourceAccountId);
  if (!source || source.address !== params.expectedSourceAddress) {
    throw new Error('The account to upgrade is no longer in this wallet.');
  }
  // A post-quantum account is never rekeyed in this version.
  if (source.type === AccountType.FALCON) {
    throw new Error(POST_QUANTUM_REKEY_COPY);
  }
  // No check for a swap or WalletConnect request in flight: anything A signed
  // with its ed25519 key before the rekey lands fails on chain once F is the
  // authority, and from then on swaps, claims and WalletConnect refuse an
  // account signed by a post-quantum key at signing time.
  if (!isOwnKeyType(source) || !(await holdsUsableOwnKey(source))) {
    throw new Error(POST_QUANTUM_UPGRADE_NO_KEY_COPY);
  }

  let rekeyInfo;
  try {
    rekeyInfo = await NetworkService.getInstance(networkId).getAccountRekeyInfo(
      source.address,
      true,
      true
    );
  } catch {
    throw new Error(POST_QUANTUM_UPGRADE_STATUS_COPY);
  }
  if (rekeyInfo.unavailable) {
    throw new Error(POST_QUANTUM_UPGRADE_STATUS_COPY);
  }
  if (rekeyInfo.isRekeyed) {
    throw new Error(POST_QUANTUM_UPGRADE_ALREADY_REKEYED_COPY);
  }
  if (await hasLiveUpgrade(wallet?.accounts ?? [], source.address, networkId)) {
    throw new Error(POST_QUANTUM_UPGRADE_PENDING_COPY);
  }

  if (!(await whenFalconReady())) {
    throw new Error(POST_QUANTUM_UNAVAILABLE_COPY);
  }

  const { account: created } =
    await MultiAccountWalletService.createFalconSignerFor(
      source.id,
      params.pin
    );
  // F's lock, from before the read-back until the marker is written (never
  // across the submit and its confirmation). A delete of F takes the same
  // lock: one that took it first has removed the slot before this read-back,
  // which then refuses; while this holds it, the delete refuses, and once the
  // marker is written its recheck under the lock refuses.
  const release = tryLockFalconKey(created.id);
  if (!release) {
    throw new Error(FALCON_SIGNER_BEING_CHANGED_COPY);
  }

  let marker: PendingUpgrade | undefined;
  try {
    // The target is what storage holds now, never `created.address`.
    const signer = await readBackFalconSigner(created.id);
    const result = await TransactionService.sendRekeyTransaction(
      {
        fromAddress: source.address,
        rekeyToAddress: signer.address,
        note: REKEY_NOTE,
        networkId,
        postQuantumTarget: true,
      },
      { address: source.address },
      params.pin,
      params.callbacks,
      {
        signal: params.signal,
        beforeSubmit: async ({ txId, lastValid }) => {
          const next: PendingUpgrade = {
            sourceAddress: source.address,
            networkId,
            txId,
            lastValid: lastValid.toString(),
          };
          try {
            await MultiAccountWalletService.addPendingUpgrade(signer.id, next);
            marker = next;
          } finally {
            // Written, or nothing is submitted: either way the delete may run.
            release();
          }
        },
      }
    );
    if (result.confirmed && marker) {
      await clearMarker(signer.id, marker);
    }
    return {
      txId: result.txId,
      confirmed: result.confirmed,
      falconAccountId: signer.id,
    };
  } catch (error) {
    if (marker && cannotLand(error)) {
      await clearMarker(created.id, marker);
      // The rejection itself says what happened better than its wrapper.
      const original = causeOf(error);
      if (original instanceof Error) throw original;
    }
    throw error;
  } finally {
    release();
  }
}

/** Clear a marker; a failed write leaves it for the launch reconcile. */
async function clearMarker(
  falconAccountId: string,
  marker: PendingUpgrade
): Promise<void> {
  try {
    await MultiAccountWalletService.clearPendingUpgrade(
      falconAccountId,
      marker
    );
  } catch (error) {
    console.warn(
      'Could not clear a post-quantum upgrade marker:',
      redactError(error)
    );
  }
}

/**
 * Whether `account` can get back the post-quantum key for `authAddress`. At
 * most one record may hold that address: none; a FALCON record at exactly that
 * address, naming this account or no source, whose slot holds nothing (read
 * from the stored items' presence alone, nothing decrypted); or a WATCH
 * record. Any other record, or more than one, is not a candidate. Then the
 * account's own key must read and be its own, and the key derived from it must
 * be exactly `authAddress`. Runs one Falcon keygen, only after the cheaper
 * checks pass, and only the first time: the answer is remembered for the
 * session, and a remembered no reads no key at all. The key is zeroed; any
 * failure reads as false.
 */
export async function postQuantumRepairCandidate(
  account: AccountMetadata,
  authAddress: string
): Promise<boolean> {
  try {
    if (!isOwnKeyType(account)) return false;
    const wallet = await MultiAccountWalletService.readWalletStrict();
    if (!wallet) return false;
    const target = authAddress.toUpperCase();
    const atTarget = wallet.accounts.filter(
      (a) => a.address.toUpperCase() === target
    );
    if (atTarget.length > 1) return false;
    const record = atTarget[0];
    if (record && record.type === AccountType.FALCON) {
      if (
        record.address !== authAddress ||
        (record.derivedFrom &&
          record.derivedFrom.address !== account.address) ||
        !(await falconSlotIsEmpty(record))
      ) {
        return false;
      }
    } else if (record && record.type !== AccountType.WATCH) {
      return false;
    }
    if (knownPostQuantumDerivation(account.address, authAddress) === false) {
      return false;
    }
    if (!(await holdsUsableOwnKey(account))) return false;
    return await ownKeyDerivesPostQuantumAddress(account, authAddress);
  } catch {
    return false;
  }
}

/**
 * What a restore that failed after its checks left, worded from the wallet
 * read now rather than from the error: an error says where the restore
 * stopped, not what storage holds. `from` is what was at the address before.
 *  - a write whose outcome is unknown: unconfirmed, since no read settles it;
 *  - a key put back that read back as another key or not at all: unconfirmed,
 *    since the slot's presence would say only that it is filled;
 *  - one FALCON record there: its slot no longer empty and not checked when
 *    it holds anything (read from the items' presence alone; which key, and
 *    who wrote it, is not known), not added when empty;
 *  - one WATCH record there: kept, and the key not added;
 *  - nothing there: removed, after replacing a watch account; not added
 *    otherwise;
 *  - anything else, or a read that fails: unconfirmed.
 */
async function failureFromWalletState(
  error: unknown,
  authAddress: string,
  from: 'missing' | 'falcon' | 'watch'
): Promise<string> {
  console.warn('Post-quantum key restore failed:', redactError(error));
  if (
    error instanceof WriteOutcomeUnknownError ||
    error instanceof PostQuantumRepairUnconfirmedError
  ) {
    return POST_QUANTUM_REPAIR_UNCONFIRMED_COPY;
  }
  try {
    const wallet = await MultiAccountWalletService.readWalletStrict();
    if (!wallet) return POST_QUANTUM_REPAIR_UNCONFIRMED_COPY;
    const target = authAddress.toUpperCase();
    const atTarget = wallet.accounts.filter(
      (a) => a.address.toUpperCase() === target
    );
    if (atTarget.length === 0) {
      return from === 'watch'
        ? POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY
        : POST_QUANTUM_REPAIR_NOT_ADDED_COPY;
    }
    if (atTarget.length === 1 && atTarget[0].type === AccountType.WATCH) {
      return POST_QUANTUM_REPAIR_WATCH_KEPT_COPY;
    }
    if (atTarget.length === 1 && atTarget[0].type === AccountType.FALCON) {
      return (await AccountSecureStorage.secretSlotItemsAbsent(atTarget[0].id))
        ? POST_QUANTUM_REPAIR_NOT_ADDED_COPY
        : POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY;
    }
  } catch (readError) {
    console.warn(
      'Post-quantum key restore: the wallet could not be read after it:',
      redactError(readError)
    );
  }
  return POST_QUANTUM_REPAIR_UNCONFIRMED_COPY;
}

/**
 * Restore the post-quantum key of an account rekeyed to the key its own
 * phrase derives. The auth address is read fresh and must be `authAddress`.
 * What is at that address decides the rest:
 *  - nothing: the record is created for that address;
 *  - a FALCON record: its key is put back into its empty slot, under its
 *    per-key lock, taken before the key read so a delete can't interleave;
 *  - a WATCH record: it is replaced by the FALCON record;
 *  - anything else, or more than one record: refused before any key read.
 * The key is read back under its lock before the record is returned.
 *
 * A refusal made before anything is written (PostQuantumRefusedError) is
 * thrown as it is. Any other failure is reported from the wallet read after
 * it (failureFromWalletState).
 */
export async function restorePostQuantumSigner(
  accountId: string,
  networkId: NetworkId,
  authAddress: string
): Promise<FalconAccountMetadata> {
  const wallet = await MultiAccountWalletService.readWalletStrict();
  const account = wallet?.accounts.find((a) => a.id === accountId);
  if (!account) {
    throw new PostQuantumRefusedError(
      'The account is no longer in this wallet.'
    );
  }
  const info = await NetworkService.getInstance(networkId).getAccountRekeyInfo(
    account.address,
    true,
    true
  );
  if (!info.isRekeyed || info.authAddress !== authAddress) {
    throw new PostQuantumRefusedError(
      "This account isn't rekeyed to that post-quantum key any more. Nothing was changed."
    );
  }

  // Read again after the network call. createFalconSignerFor checks the
  // record named here once more after the key read.
  const fresh = await MultiAccountWalletService.readWalletStrict();
  const target = authAddress.toUpperCase();
  const atTarget = (fresh?.accounts ?? []).filter(
    (a) => a.address.toUpperCase() === target
  );
  if (atTarget.length > 1) {
    throw new PostQuantumRefusedError(POST_QUANTUM_REPAIR_TWO_RECORDS_COPY);
  }
  const existing = atTarget[0];
  if (
    existing &&
    existing.type !== AccountType.FALCON &&
    existing.type !== AccountType.WATCH
  ) {
    throw new PostQuantumRefusedError(
      postQuantumRepairTakenCopy(existing.type)
    );
  }

  // A FALCON record's lock is held from before its key is put back until it
  // is read back. A created record (none here, or one replacing a watch
  // account) is locked from its read-back on, as the upgrade does.
  let lockedId: string | null = null;
  let release: (() => void) | null = null;
  if (existing?.type === AccountType.FALCON) {
    release = tryLockFalconKey(existing.id);
    if (!release) {
      throw new PostQuantumRefusedError(POST_QUANTUM_REPAIR_BUSY_COPY);
    }
    lockedId = existing.id;
  }
  try {
    const { account: created } =
      await MultiAccountWalletService.createFalconSignerFor(
        accountId,
        undefined,
        {
          expectedAddress: authAddress,
          ...(existing ? { repair: { recordId: existing.id } } : {}),
        }
      );
    // These failures come after the create or the repair may have written:
    // the catch words them from the wallet.
    if (lockedId === null) {
      release = tryLockFalconKey(created.id);
      if (!release) {
        throw new Error('The restored post-quantum key is locked elsewhere');
      }
    } else if (created.id !== lockedId) {
      throw new Error('The restore named another post-quantum record');
    }
    const signer = await readBackFalconSigner(created.id);
    if (signer.address !== authAddress) {
      throw new Error('The restored post-quantum key has another address');
    }
    return signer;
  } catch (error) {
    if (error instanceof PostQuantumRefusedError) throw error;
    throw new Error(
      await failureFromWalletState(
        error,
        authAddress,
        existing?.type === AccountType.FALCON
          ? 'falcon'
          : existing?.type === AccountType.WATCH
            ? 'watch'
            : 'missing'
      )
    );
  } finally {
    release?.();
  }
}
