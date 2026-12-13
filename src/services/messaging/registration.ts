/**
 * Publishing a chat key: one atomic group of two zero payments from the
 * account to itself. The first carries the v1 note, which every app version
 * reads. The second carries the v3 note, which says which auth key the chat
 * key came from and can carry the chat secret before it, sealed.
 */
import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { getNetworkConfig } from '@/services/network/config';
import {
  GROUP_REVIEW_TTL_MS,
  isOneGroup,
  sameBytes,
  settleGroup,
  windowed,
} from '@/services/transactions/groupAssembly';
import {
  applyFalconPerByteFee,
  senderFeeParams,
  type SenderFeeParams,
} from '@/services/transactions/pqFees';
import { registerWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { registerWipeReset } from '@/services/wipe/gate';
import type { NetworkId } from '@/types/network';
import {
  isRegisteredKey,
  KEY_REGISTRATION_PREFIX_V3,
  readChatKeyRecordsAt,
  type ChatKeyRecordsAt,
} from './chatKeyRecords';
import {
  assertUsableSecret,
  sealPrevious,
  type ChatKeyScheme,
  type RingKey,
} from './chatKeys';
import {
  createKeyRegistrationNote,
  recordConfirmedRegistration,
} from './keyRegistry';
import { messagingNetworkId } from './messagingNetwork';
import { RegistrationPendingError } from './types';

/** What an ed25519 signature adds to a transaction. */
const SIGNATURE_BYTES = 75;
/** The `sgnr` field of a transaction signed by another key than its sender's. */
const SIGNER_FIELD_BYTES = 39;

/** A group that publishes a chat key, checked and registered for review. */
export interface BuiltRegistration {
  networkId: NetworkId;
  account: string;
  /** The unsigned transactions, base64, in group order. */
  transactions: string[];
  /** The chat key it publishes, base64. */
  pk: string;
  /** The address whose key must sign it. */
  auth: string;
  /** Both fees, in microVOI. */
  fees: bigint;
  /** The last round it can land in. */
  lastValid: bigint;
}

/** What an account has to do to publish its current chat key. */
export type PreparedRegistration =
  /** Nothing: it is published. */
  | { kind: 'registered' }
  | {
      kind: 'built';
      built: BuiltRegistration;
      /** The key others encrypt to now is not on this device. */
      losesPrevious: boolean;
      /** The group carries an earlier key, which the new one then opens. */
      carriesPrevious: boolean;
    };

/** Raise `txn`'s fee to what its signed size costs, if that is more. */
function raiseToSize(
  txn: algosdk.Transaction,
  fee: SenderFeeParams,
  isRekeyed: boolean
): void {
  if (fee.scheme === 'falcon') return applyFalconPerByteFee(txn, fee);
  const size =
    txn.toByte().length +
    SIGNATURE_BYTES +
    (isRekeyed ? SIGNER_FIELD_BYTES : 0);
  const wanted = fee.quote.perByte * BigInt(size);
  if (txn.fee < wanted) txn.fee = wanted;
}

/** Throws unless `txns` are exactly the two payments that were asked for. */
function assertRegistrationGroup(
  txns: readonly algosdk.Transaction[],
  account: string,
  notes: readonly string[],
  networkId: NetworkId
): void {
  const genesisHash = Buffer.from(
    getNetworkConfig(networkId).genesisHash,
    'base64'
  );
  const isAsked =
    txns.length === notes.length &&
    txns.every(
      (txn, i) =>
        txn.sender.toString() === account &&
        txn.payment?.receiver.toString() === account &&
        txn.payment.amount === 0n &&
        txn.payment.closeRemainderTo === undefined &&
        txn.rekeyTo === undefined &&
        txn.lease === undefined &&
        sameBytes(txn.note, Buffer.from(notes[i])) &&
        sameBytes(txn.genesisHash, genesisHash)
    ) &&
    isOneGroup(txns);
  if (!isAsked)
    throw new Error(
      'The chat key transactions failed a check. Nothing was signed.'
    );
}

/**
 * Build, check and register the group that publishes `next` for `account`.
 *
 * @param request.auth - The address whose key `next` came from, which must
 *   also sign the group
 * @param request.prev - The chat key to carry, sealed so that only `next`
 *   opens it
 */
export async function buildRegistrationGroup({
  account,
  auth,
  next,
  scheme,
  prev,
}: {
  account: string;
  auth: string;
  next: RingKey;
  scheme: ChatKeyScheme;
  prev?: RingKey;
}): Promise<BuiltRegistration> {
  const networkId = messagingNetworkId();
  assertActiveNetwork(networkId);
  const fee = await senderFeeParams(
    NetworkService.getInstance(networkId),
    account,
    networkId
  );
  const sealed = prev && (await sealPrevious(prev.secretKey, next.secretKey));
  // The network may have changed, or a lock zeroed the key, during the waits.
  assertActiveNetwork(networkId);
  assertUsableSecret(next.secretKey);

  const content = { m: scheme, pk: next.pk, auth, prev: sealed };
  const notes = [
    createKeyRegistrationNote(next.publicKey),
    KEY_REGISTRATION_PREFIX_V3 +
      Buffer.from(JSON.stringify(content)).toString('base64'),
  ];
  const txns = notes.map((note) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: account,
      receiver: account,
      amount: 0n,
      note: new TextEncoder().encode(note),
      suggestedParams: windowed(fee.params),
    })
  );
  if (!settleGroup(txns, (txn) => raiseToSize(txn, fee, auth !== account)))
    throw new Error("The fee couldn't be settled. Nothing was signed.");
  assertRegistrationGroup(txns, account, notes, networkId);

  const transactions = txns.map((txn) =>
    algosdk.bytesToBase64(algosdk.encodeUnsignedTransaction(txn))
  );
  registerWalletBuiltGroup(
    transactions,
    networkId,
    Date.now(),
    GROUP_REVIEW_TTL_MS
  );
  return {
    networkId,
    account,
    transactions,
    pk: next.pk,
    auth,
    fees: txns.reduce((sum, txn) => sum + txn.fee, 0n),
    lastValid: txns[0].lastValid,
  };
}

/**
 * Throws unless `signed` is the group that was built, signed by the key its
 * v3 note names. Call it before the group is submitted: after a rekey the
 * wallet signs with the new key, and the note would still name the old one.
 */
export function assertSignedRegistration(
  built: BuiltRegistration,
  signed: readonly Uint8Array[]
): void {
  const isBuilt =
    signed.length === built.transactions.length &&
    signed.every((blob, i) => {
      const { txn, sig, pqsig, sgnr } = algosdk.decodeSignedTransaction(blob);
      const unsigned = algosdk.encodeUnsignedTransaction(txn);
      return (
        algosdk.bytesToBase64(unsigned) === built.transactions[i] &&
        // The signer is named only when it isn't the sender.
        (sgnr ?? txn.sender).toString() === built.auth &&
        !!(sig ?? pqsig)
      );
    });
  if (!isBuilt)
    throw new Error(
      'The signed chat key transactions are not the ones that were reviewed. Nothing was sent.'
    );
}

/** A registration that was sent, or is about to be, and may still land. */
export type PendingRegistration = Pick<
  BuiltRegistration,
  'account' | 'pk' | 'auth' | 'lastValid'
>;

/**
 * At most one per account. In memory only: after a restart, the records say
 * whether it landed.
 */
const pendingRegistrations = new Map<string, PendingRegistration>();

/** The ones that were confirmed here, until the records show them. */
const unseenRegistrations = new Map<string, PendingRegistration>();

registerWipeReset('pending-chat-key-registrations', () => {
  pendingRegistrations.clear();
  unseenRegistrations.clear();
});

/**
 * Hold `built` as sent. Call it right before the group is submitted, then
 * `confirmPendingRegistration` once it is confirmed, or
 * `dropPendingRegistration` once it is certain not to land.
 *
 * @throws RegistrationPendingError if one is held for the account already
 */
export function holdPendingRegistration({
  account,
  pk,
  auth,
  lastValid,
}: BuiltRegistration): PendingRegistration {
  if (pendingRegistrations.has(account)) throw new RegistrationPendingError();
  const pending = { account, pk, auth, lastValid };
  pendingRegistrations.set(account, pending);
  return pending;
}

/** Drop `pending`, unless another one is held by now. */
export function dropPendingRegistration(pending: PendingRegistration): void {
  if (pendingRegistrations.get(pending.account) === pending)
    pendingRegistrations.delete(pending.account);
}

/** Record that `pending` is confirmed. The records may show it only later. */
export function confirmPendingRegistration(
  pending: PendingRegistration,
  txId: string
): void {
  recordConfirmedRegistration(pending.account, pending.pk, txId);
  dropPendingRegistration(pending);
  unseenRegistrations.set(pending.account, pending);
}

/** The registration from here that the records may not show yet, if any. */
export const awaitedRegistration = (
  address: string
): PendingRegistration | undefined =>
  pendingRegistrations.get(address) ?? unseenRegistrations.get(address);

/**
 * What `read` says became of `awaited`, which is dropped unless it is still
 * waiting. One that landed is recorded as confirmed.
 */
export function settleRegistration(
  awaited: PendingRegistration,
  { records, round }: ChatKeyRecordsAt
): 'none' | 'waiting' | 'registered' {
  const { account, pk, auth, lastValid } = awaited;
  const hasLanded = isRegisteredKey(records, pk, auth);
  if (!hasLanded && round <= lastValid) return 'waiting';
  dropPendingRegistration(awaited);
  if (unseenRegistrations.get(account) === awaited)
    unseenRegistrations.delete(account);
  if (!hasLanded) return 'none';
  recordConfirmedRegistration(account, pk, records.v1[0].txId);
  return 'registered';
}

/**
 * What became of the registration last sent for `address`, if its end isn't
 * known. One that landed is recorded as confirmed.
 *
 * It is taken as never landed only when the records were read in full, and
 * are complete to a round past its last valid one. Never rejects: a failed
 * read leaves it waiting.
 */
export async function checkPendingRegistration(
  address: string
): Promise<'none' | 'waiting' | 'registered'> {
  const pending = pendingRegistrations.get(address);
  if (!pending) return 'none';
  const read = await readChatKeyRecordsAt(address).catch(() => undefined);
  // It was settled, or replaced, during the read.
  if (pendingRegistrations.get(address) !== pending)
    return checkPendingRegistration(address);
  return read ? settleRegistration(pending, read) : 'waiting';
}
