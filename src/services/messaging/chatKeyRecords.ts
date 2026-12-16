/**
 * The chat keys an account has published, and which of them to encrypt to.
 *
 * A registration is a self-payment with a note:
 *   voi-msg-key:v1:<base64 public key>
 *   voi-msg-key:v3:<base64 JSON: m, pk, auth, prev?>
 *
 * Both versions come from one indexer search, so they can't disagree about
 * what has reached the chain. An answer is complete or it is an error.
 */

import algosdk from 'algosdk';
import { sha512_256 } from '@noble/hashes/sha512';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import { NetworkService } from '@/services/network';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { isEarlier, isWeakChatKey, type ChatKeyScheme } from './chatKeys';
import { MessagingKeyUnavailableError } from './keyRegistry';
import { messagingNetworkId } from './messagingNetwork';
import { withMessagingDeadline } from './requestDeadline';
import { checkPaymentSignature, unsupportedReason } from './txnProof';
import { CHAT_KEY_NOTE_PREFIX, KEY_REGISTRATION_PREFIX } from './types';

/** Version 3 registration note prefix */
export const KEY_REGISTRATION_PREFIX_V3 = 'voi-msg-key:v3:';

const PAGE_SIZE = 200;
/** Far more than any account registers. Past it, the read fails. */
const MAX_PAGES = 50;

const NONCE_BYTES = 24;
/** A 32-byte secret and the 16-byte tag. */
const SEALED_SECRET_BYTES = 48;

/** Where a record sits on chain. */
export interface ChatKeyPosition {
  round: number;
  /** Position in the block. */
  intra: number;
}

/** A published chat key. `pk` is the base64 X25519 public key. */
export interface V1Record extends ChatKeyPosition {
  pk: string;
  txId: string;
}

/** A valid v3 record: what a v1 record says, and the key it came from. */
export interface V3Record extends V1Record {
  /** A `ChatKeyScheme`, or one a later version added. */
  m: string;
  /** The address whose key signed the record and derived `pk`. */
  auth: string;
  /** The chat secret before this one, sealed under this one. */
  prev?: { n: string; c: string };
}

/** An account's chat key records, newest first. */
export interface ChatKeyRecords {
  v1: V1Record[];
  v3: V3Record[];
}

/** An account's records, and the round they are complete to. */
export interface ChatKeyRecordsAt {
  records: ChatKeyRecords;
  round: bigint;
}

type CurrentKey = {
  kind: 'current';
  publicKey: Uint8Array;
  authAddress: string;
};

type OtherKeyState =
  | { kind: 'none' }
  /** The account has never had a valid v3 record. */
  | { kind: 'v1-only'; publicKey: Uint8Array }
  /** Do not encrypt to this account until it registers again. */
  | { kind: 'out-of-date' };

/** Which key to encrypt to, if any. */
export type ChatKeyState =
  | OtherKeyState
  | (CurrentKey & { signerKind: ChatKeyScheme })
  | { kind: 'unchecked'; reason: ReturnType<typeof unsupportedReason> };

type Transaction = algosdk.indexerModels.Transaction;

const transactions = new WeakMap<V1Record | V3Record, Transaction>();
const MAX_PROOFS = 500;
const passedProofs = new Map<string, string>();
registerWipeReset('chat-key-proofs', () => passedProofs.clear());

/** `value` in standard base64 if it holds `length` bytes, otherwise null. */
function base64Of(value: unknown, length: number): string | null {
  if (typeof value !== 'string') return null;
  try {
    const decoded = decodeBase64(value);
    return decoded.length === length ? encodeBase64(decoded) : null;
  } catch {
    return null;
  }
}

/**
 * The fields of a well-formed v3 note, or null. An unknown scheme, or a
 * previous secret that can't be one, doesn't make the record invalid: what it
 * says about the auth key still holds, and dropping it would skip that check.
 */
function parseV3Content(
  content: string
): Pick<V3Record, 'm' | 'pk' | 'auth' | 'prev'> | null {
  try {
    const { m, pk, auth, prev } = JSON.parse(
      new TextDecoder().decode(decodeBase64(content))
    );
    const publicKey = base64Of(pk, 32);
    if (typeof m !== 'string' || !publicKey || typeof auth !== 'string')
      return null;
    const n = base64Of(prev?.n, NONCE_BYTES);
    const c = base64Of(prev?.c, SEALED_SECRET_BYTES);
    const record = { m, pk: publicKey, auth };
    return n && c ? { ...record, prev: { n, c } } : record;
  } catch {
    return null;
  }
}

/** Throws if the transaction has no place on chain: it can't be ordered. */
function positionOf(txn: Transaction): ChatKeyPosition & { txId: string } {
  // The client gives rounds as bigint.
  const round = Number(txn.confirmedRound);
  const intra = Number(txn.intraRoundOffset);
  if (!txn.id || !Number.isSafeInteger(round) || !Number.isSafeInteger(intra))
    throw new Error('A key registration has no position on chain');
  return { round, intra, txId: txn.id };
}

/** Add what `txn` registers for `address`, if anything valid. */
function addRecord(
  records: ChatKeyRecords,
  txn: Transaction,
  address: string
): void {
  if (txn.sender !== address || !txn.note) return;
  if (txn.paymentTransaction?.receiver !== address) return;
  const note = new TextDecoder().decode(txn.note);

  if (note.startsWith(KEY_REGISTRATION_PREFIX)) {
    const pk = base64Of(note.slice(KEY_REGISTRATION_PREFIX.length), 32);
    if (pk) {
      const record = { pk, ...positionOf(txn) };
      records.v1.push(record);
      transactions.set(record, txn);
    }
  } else if (note.startsWith(KEY_REGISTRATION_PREFIX_V3)) {
    const content = parseV3Content(
      note.slice(KEY_REGISTRATION_PREFIX_V3.length)
    );
    // The transaction names the auth address only when it isn't the sender.
    const signer = txn.authAddr?.toString() ?? txn.sender;
    if (content?.auth === signer) {
      const record = { ...content, ...positionOf(txn) };
      records.v3.push(record);
      transactions.set(record, txn);
    }
  }
}

/**
 * Read every chat key record of an account from the network.
 *
 * The search covers only what the account sent: nothing else can be its
 * registration.
 *
 * @throws MessagingKeyUnavailableError unless the whole search was read
 */
export async function readChatKeyRecords(
  address: string
): Promise<ChatKeyRecords> {
  return (await readChatKeyRecordsAt(address)).records;
}

/**
 * `readChatKeyRecords`, with the round they are complete to: the lowest that
 * the indexer gave with a page.
 */
export async function readChatKeyRecordsAt(
  address: string
): Promise<ChatKeyRecordsAt> {
  try {
    const indexer =
      NetworkService.getInstance(messagingNetworkId()).getIndexerClient();
    const records: ChatKeyRecords = { v1: [], v3: [] };
    const seen = new Set<string>();
    let round: bigint | undefined;
    let next: string | undefined;
    for (let pages = 0; ; pages++) {
      if (pages >= MAX_PAGES) throw new Error('Too many pages');
      const search = indexer
        .searchForTransactions()
        .address(address)
        .addressRole('sender')
        .notePrefix(new TextEncoder().encode(CHAT_KEY_NOTE_PREFIX))
        .limit(PAGE_SIZE);
      if (next) search.nextToken(next);
      const page = await withMessagingDeadline(
        search.do(),
        'chat key records (indexer)'
      );
      for (const txn of page.transactions) addRecord(records, txn, address);
      if (round === undefined || page.currentRound < round)
        round = page.currentRound;
      next = page.nextToken;
      if (!next) break;
      if (seen.has(next)) throw new Error('The search did not advance');
      seen.add(next);
    }

    const newestFirst = (a: ChatKeyPosition, b: ChatKeyPosition) =>
      isEarlier(a, b) ? 1 : -1;
    records.v1.sort(newestFirst);
    records.v3.sort(newestFirst);
    return { records, round };
  } catch (error) {
    throw new MessagingKeyUnavailableError(error);
  }
}

/**
 * The address whose key signs for `address` on the messaging network: its own,
 * unless it is rekeyed.
 *
 * @param opts.fresh - Read it now, not from the short-lived cache
 * @throws MessagingKeyUnavailableError if it could not be read
 */
export async function readAuthAddress(
  address: string,
  { fresh = false }: { fresh?: boolean } = {}
): Promise<string> {
  try {
    const info = await NetworkService.getInstance(
      messagingNetworkId()
    ).getAccountRekeyInfo(address, true, fresh);
    // A failed read says "not rekeyed" and sets `unavailable`.
    if (info.unavailable) throw new Error('Rekey state unavailable');
    if (!info.isRekeyed) return address;
    if (!info.authAddress) throw new Error('Rekeyed to an unknown address');
    return info.authAddress;
  } catch (error) {
    throw new MessagingKeyUnavailableError(error);
  }
}

/**
 * The newest v1 and the newest v3 naming this signer must agree on the key.
 */
export function isRegisteredKey(
  { v1, v3 }: ChatKeyRecords,
  pk: string,
  auth: string
): boolean {
  return (
    v1.at(0)?.pk === pk && v3.find((record) => record.auth === auth)?.pk === pk
  );
}

/**
 * Whether the account's newest chat key came from another key than that of
 * `auth`. One that no v3 record names came from the account's own key: that
 * is how older app versions make theirs.
 */
export function isNewestFromAnotherKey(
  { v1, v3 }: ChatKeyRecords,
  address: string,
  auth: string
): boolean {
  const newest = v1.at(0) ?? v3.at(0);
  const named = v3.filter(({ pk }) => pk === newest?.pk);
  return named.length > 0
    ? !named.some((record) => record.auth === auth)
    : auth !== address;
}

/**
 * What an account's records say about its chat key.
 *
 * @param authAddress - The address whose key signs for the account now. Not
 *   needed for an account without a v3 record.
 */
export function chatKeyStateOf(
  records: ChatKeyRecords,
  authAddress?: string
): CurrentKey | OtherKeyState {
  const newest = records.v1.at(0);
  if (records.v3.length === 0)
    return newest
      ? { kind: 'v1-only', publicKey: decodeBase64(newest.pk) }
      : { kind: 'none' };

  // One valid v3 record rules out v1-only for good: a newer v1 key that no v3
  // record vouches for may come from a key the account has moved away from.
  return newest &&
    authAddress &&
    isRegisteredKey(records, newest.pk, authAddress)
    ? { kind: 'current', publicKey: decodeBase64(newest.pk), authAddress }
    : { kind: 'out-of-date' };
}

async function checkRegistration(
  txn: Transaction,
  signer: string,
  epoch: number
) {
  const key = `${txn.id}:${signer}`;
  // The ID itself comes from the indexer. Reuse a proof only for identical data.
  let digest: string;
  try {
    digest = encodeBase64(sha512_256(algosdk.encodeMsgpack(txn)));
  } catch (error) {
    throw new MessagingKeyUnavailableError(error);
  }
  if (passedProofs.get(key) === digest) return 'valid';

  const result = await checkPaymentSignature(txn, signer);
  if (result === 'valid' && !wipedSince(epoch)) {
    passedProofs.set(key, digest);
    if (passedProofs.size > MAX_PROOFS)
      passedProofs.delete(passedProofs.keys().next().value!);
  }
  return result;
}

/** A claimed signer only counts when its transaction proves it. */
export async function newestValidRegistration(
  { v3 }: ChatKeyRecords,
  signer: string,
  method: string,
  epoch: number
): Promise<V3Record | undefined> {
  for (const record of v3) {
    if (record.auth !== signer || record.m !== method) continue;
    const txn = transactions.get(record);
    if (txn && (await checkRegistration(txn, signer, epoch)) === 'valid')
      return record;
  }
}

/**
 * Whether an account can be encrypted to, and with which key.
 *
 * @param opts.fresh - Also read the auth address now, not from its short-lived
 *   cache. Records are always read from the network.
 * @throws MessagingKeyUnavailableError if what decides it could not be read
 */
export async function readChatKeyState(
  address: string,
  { fresh }: { fresh: boolean }
): Promise<ChatKeyState> {
  const epoch = wipeEpoch();
  const records = await readChatKeyRecords(address);
  const auth =
    records.v3.length > 0
      ? await readAuthAddress(address, { fresh })
      : undefined;
  const state = await checkedChatKeyState(address, records, auth, epoch, fresh);
  return state.kind === 'out-of-date' ? { kind: 'out-of-date' } : state;
}

type CheckedState =
  | Exclude<ChatKeyState, { kind: 'out-of-date' }>
  /** `registered`: the signer did register a key, which no longer counts. */
  | { kind: 'out-of-date'; registered: boolean };

/**
 * What an account's records say once their signatures are checked. The newest
 * v3 record that `signer` provably made counts. Records that can't be checked,
 * or that another key signed, are passed over whatever key they claim: anyone
 * can add some to their own account, and an indexer can invent them. Only a
 * newer v1 record that `signer` also signed replaces it.
 */
export async function selectRegistration(
  { v1, v3 }: ChatKeyRecords,
  signer: string,
  epoch: number
): Promise<CheckedState | { kind: 'invalid' }> {
  let invalid = false;
  let reason: ReturnType<typeof unsupportedReason> | undefined;
  for (const record of v3) {
    if (record.auth !== signer) continue;
    const txn = transactions.get(record);
    const proof = txn && (await checkRegistration(txn, signer, epoch));
    if (!txn || proof === 'invalid') {
      invalid = true;
      continue;
    }
    if (proof === 'unsupported') {
      if (reason !== 'falcon') reason = unsupportedReason(txn);
      continue;
    }

    const publicKey = decodeBase64(record.pk);
    if (isWeakChatKey(publicKey))
      return { kind: 'out-of-date', registered: true };
    for (const newer of v1) {
      if (!isEarlier(record, newer)) break;
      const payment = transactions.get(newer);
      if (
        !payment ||
        (payment.authAddr?.toString() ?? payment.sender) !== signer
      )
        continue;
      if ((await checkRegistration(payment, signer, epoch)) !== 'valid')
        continue;
      if (newer.pk !== record.pk)
        return { kind: 'out-of-date', registered: true };
      break;
    }
    return {
      kind: 'current',
      publicKey,
      authAddress: signer,
      signerKind: txn.signature?.sig ? 'ed25519' : 'falcon1024',
    };
  }
  if (reason) return { kind: 'unchecked', reason };
  if (invalid) return { kind: 'invalid' };
  return { kind: 'out-of-date', registered: false };
}

export async function checkedChatKeyState(
  address: string,
  records: ChatKeyRecords,
  auth: string | undefined,
  epoch: number,
  fresh = true
): Promise<CheckedState> {
  if (records.v3.length) {
    if (!auth) throw new MessagingKeyUnavailableError();
    const state = await selectRegistration(records, auth, epoch);
    if (state.kind === 'invalid') throw new MessagingKeyUnavailableError();
    return state;
  }

  const state = chatKeyStateOf(records);
  if (state.kind !== 'v1-only') return { kind: 'none' };
  const txn = transactions.get(records.v1[0]);
  if (!txn) throw new MessagingKeyUnavailableError();

  let signer = address;
  const namedSigner = txn.authAddr?.toString() ?? address;
  if (namedSigner !== address) {
    signer = auth ?? (await readAuthAddress(address, { fresh }));
    if (signer !== namedSigner)
      return { kind: 'out-of-date', registered: false };
  }
  const proof = await checkRegistration(txn, signer, epoch);
  if (proof === 'invalid') throw new MessagingKeyUnavailableError();
  if (proof === 'unsupported')
    return { kind: 'unchecked', reason: unsupportedReason(txn) };
  return isWeakChatKey(state.publicKey)
    ? { kind: 'out-of-date', registered: false }
    : state;
}
