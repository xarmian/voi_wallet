import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { getNetworkConfig } from '@/services/network/config';
import { messagingNetworkId } from '../messagingNetwork';
import { classifyChange, listSigner, validList } from './changeShape';
import { listBytes, commit, keyId, open, unwrap } from './groupKeys';
import type { AcceptedChange, GroupHistory } from './history';
import { classifyProposal } from './proposalShape';
import { verifiesApproval, type ProposalEvent } from './proposals';
import { plainQuotes, safeDappText } from '@/utils/dappText';
import { isSmallOrderPublicKey } from '@/utils/ed25519';
import { wipeEpoch } from '@/services/wipe/gate';
import { selectRegistration, type ChatKeyRecords } from '../chatKeyRecords';
import { isEarlier, isWeakChatKey } from '../chatKeys';
import { checkPaymentSignature } from '../txnProof';
import { joinReads } from './joinReads';
import { wasRestored } from './groupFile';
import { groupAddress } from './address';
import { decodeNote } from './codec';
import {
  MAX_NAME_CHARACTERS,
  type GroupList,
  type GroupNote,
  type GroupRing,
  type KeyEnvelope,
} from './types';

type Transaction = algosdk.indexerModels.Transaction;
type ReadAuth = (address: string) => Promise<string>;

declare const verified: unique symbol;
export type AcceptedKeyNote = Readonly<GroupNote> & {
  readonly signer: string;
  readonly [verified]: true;
};

// A spread of a branded object keeps its type even if the note was replaced.
const verifiedNotes = new WeakSet<AcceptedKeyNote>();
function verifiedNote(row: GroupNote, signer: string) {
  const note = Object.freeze({ ...row, signer }) as AcceptedKeyNote;
  verifiedNotes.add(note);
  return note;
}
export function isAcceptedKeyNote(note: AcceptedKeyNote) {
  return verifiedNotes.has(note) || wasRestored(note);
}

class Opened {
  readonly kind = 'opened';
  readonly #secret: Uint8Array;
  constructor(
    readonly note: AcceptedKeyNote,
    readonly commit: Uint8Array,
    readonly listHash: Uint8Array,
    readonly keys: Uint8Array[],
    secret: Uint8Array
  ) {
    this.#secret = secret;
  }
  get keyId() {
    return keyId(this.commit);
  }
  get groupKey() {
    return this.#secret;
  }
}
export type OpenedKey = Opened;
export function isOpenedKey(value: unknown): value is OpenedKey {
  return value instanceof Opened;
}
export interface Binding {
  note: GroupNote;
  list: GroupList;
  listHash: Uint8Array;
  raw?: Uint8Array;
}
export type AcceptedCreate = OpenedKey &
  Binding & { history?: GroupHistory; closedOrigin?: true };
export type AcceptedKey =
  | OpenedKey
  | { kind: 'closed'; note: AcceptedKeyNote; keyId: Uint8Array; count: number };

type Reason =
  | 'shape'
  | 'invite'
  | 'already-created'
  | 'ring'
  | 'wrap'
  | 'commit'
  | 'context'
  | 'message-context'
  | 'threshold'
  | 'duplicate-account'
  | 'duplicate-signer'
  | 'weak-signer'
  | 'weak-chat-key'
  | 'address'
  | 'creator'
  | 'not-listed'
  | 'signature'
  | 'unsupported'
  | 'count'
  | 'list-id'
  | 'non-member'
  | 'key-note'
  | 'unknown-key'
  | 'duplicate'
  | 'creator-changed'
  | 'own-changed'
  | 'unproven'
  | 'auth-unavailable';
type Rejection = { kind: 'rejected'; reason: Reason; account?: string };
function reject(reason: Reason, account?: string): Rejection {
  return { kind: 'rejected', reason, account };
}

export function payment(tx: Transaction): GroupNote | null {
  const pay = tx.paymentTransaction;
  const round = Number(tx.confirmedRound),
    intra = Number(tx.intraRoundOffset);
  if (
    tx.txType !== 'pay' ||
    !pay ||
    pay.amount !== 0n ||
    pay.closeRemainderTo !== undefined ||
    tx.rekeyTo !== undefined ||
    tx.lease !== undefined ||
    !tx.note ||
    !tx.id ||
    !Number.isSafeInteger(round) ||
    round < 0 ||
    !Number.isSafeInteger(intra) ||
    intra < 0
  )
    return null;
  return {
    txId: tx.id,
    sender: tx.sender,
    receiver: pay.receiver,
    round,
    intra,
    time: Number(tx.roundTime ?? 0) * 1000,
    note: new TextDecoder('utf-8', { ignoreBOM: true }).decode(tx.note),
  };
}

function validInvite(
  invite: Transaction | undefined,
  create: GroupNote,
  account: string
) {
  if (create.sender === account) return true;
  const row = invite && payment(invite);
  if (
    !row ||
    row.receiver !== account ||
    row.sender !== create.sender ||
    row.round !== create.round
  )
    return false;
  const note = decodeNote(row.note);
  return (
    note &&
    note !== 'unknown' &&
    note.type === 3 &&
    note.group === create.receiver
  );
}

function recover(fields: KeyEnvelope, group: string, ring: GroupRing) {
  if (!ring.complete || ring.revoked) return reject('ring');
  for (const { secretKey } of [ring.current, ...ring.previous]) {
    const key = unwrap(secretKey, fields.epk, fields.commit, fields.wraps);
    if (!key) continue;
    if (key.some(Boolean) && nacl.verify(commit(group, key), fields.commit))
      return { kind: 'key' as const, key };
    key.fill(0);
    return reject('commit');
  }
  return { kind: 'closed' as const };
}

function checkList(list: GroupList, row: GroupNote, account: string) {
  const { members, threshold } = list;
  if (threshold < 1 || threshold > members.length) return reject('threshold');
  if (new Set(members.map((m) => m.account)).size !== members.length)
    return reject('duplicate-account');
  const signers = members.map((m) => m.signer);
  if (new Set(signers).size !== members.length)
    return reject('duplicate-signer');
  if (
    signers.some((signer) => {
      const { publicKey } = algosdk.decodeAddress(signer);
      return (
        isSmallOrderPublicKey(publicKey) ||
        !algosdk.couldBeCurvePoint(publicKey)
      );
    })
  )
    return reject('weak-signer');
  if (groupAddress(threshold, signers) !== row.receiver)
    return reject('address');
  const creator = members.find((m) => m.account === row.sender);
  if (!creator) return reject('creator');
  if (!members.some((m) => m.account === account)) return reject('not-listed');
  return { kind: 'listed' as const, signer: creator.signer };
}

interface CreateInput {
  candidates: readonly Transaction[];
  ring: GroupRing;
  invite?: Transaction;
  existing?: AcceptedKeyNote;
}

async function checkCreate(
  tx: Transaction,
  { ring, invite, existing }: CreateInput
): Promise<AcceptedCreate | Rejection> {
  const row = payment(tx);
  if (!row) return reject('shape');
  if (existing?.receiver === row.receiver) return reject('already-created');
  if (!validInvite(invite, row, ring.accountAddress)) return reject('invite');
  const result = openCreate(row, ring);
  if (result.kind === 'rejected') return result;
  const { signer, key } = result;
  const proof = await checkPaymentSignature(tx, signer);
  if (proof !== 'valid' || ring.revoked) {
    key.fill(0);
    return reject(
      ring.revoked
        ? 'ring'
        : proof === 'unsupported'
          ? 'unsupported'
          : 'signature'
    );
  }
  // Slow, so only here: a saved note passed it when it was first accepted.
  if (result.list.members.some((m) => isWeakChatKey(m.chatKey))) {
    key.fill(0);
    return reject('weak-chat-key');
  }
  return openedCreate(verifiedNote(row, signer), result);
}

export function cleanGroupName(name: string) {
  return Array.from(plainQuotes(safeDappText(name)))
    .slice(0, MAX_NAME_CHARACTERS)
    .join('');
}

export function displayList(list: GroupList) {
  return { ...list, name: cleanGroupName(list.name) || 'Unnamed group' };
}

function openCreate(row: GroupNote, ring: GroupRing) {
  const fields = decodeNote(row.note);
  if (!fields || fields === 'unknown' || fields.type !== 1)
    return reject('shape');
  const recovered = recover(fields, row.receiver, ring);
  if (recovered.kind === 'rejected') return recovered;
  if (recovered.kind === 'closed') return reject('wrap');
  const { key } = recovered;
  let accepted = false;
  try {
    const body = open(fields, row.receiver, row.sender, key, null);
    if (body?.type !== 1) return reject('context');
    const { list } = body;
    const checked = checkList(list, row, ring.accountAddress);
    if (checked.kind === 'rejected') return checked;
    accepted = true;
    return {
      kind: 'create' as const,
      signer: checked.signer,
      raw: body.raw,
      listHash: body.listHash,
      list: displayList(list),
      key,
      commit: fields.commit,
    };
  } finally {
    if (!accepted) key.fill(0);
  }
}

function openedCreate(
  note: AcceptedKeyNote,
  {
    list,
    raw,
    key,
    commit,
    listHash,
  }: Exclude<ReturnType<typeof openCreate>, Rejection>
): AcceptedCreate {
  const opened = new Opened(
    note,
    commit,
    listHash,
    list.members.map((m) => m.chatKey),
    key
  );
  return Object.assign(opened, { list, raw });
}

export function oldestFirst(a: Transaction, b: Transaction) {
  return (
    Number(a.confirmedRound) - Number(b.confirmedRound) ||
    Number(a.intraRoundOffset) - Number(b.intraRoundOffset)
  );
}

export async function acceptCreate(
  input: CreateInput
): Promise<AcceptedCreate | Rejection> {
  const candidates = input.candidates.slice().sort(oldestFirst);
  let failure: Rejection | undefined;
  for (const tx of candidates) {
    const result = await checkCreate(tx, input);
    if (result.kind === 'opened') return result;
    failure ??= result;
  }
  return failure ?? reject('shape');
}

async function verifyMember(
  tx: Transaction,
  listed: string,
  readAuth: ReadAuth
) {
  const result = await checkPaymentSignature(tx, listed);
  if (result === 'valid') return { kind: 'verified' as const, signer: listed };
  if (result === 'unsupported') return reject('unsupported');
  let current: string;
  try {
    current = await readAuth(tx.sender);
  } catch {
    return reject('auth-unavailable');
  }
  if (current === listed) return reject('signature');
  const proof = await checkPaymentSignature(tx, current);
  if (proof !== 'valid')
    return reject(proof === 'unsupported' ? 'unsupported' : 'signature');
  return { kind: 'verified' as const, signer: current };
}

export async function acceptKeyUpdate(
  tx: Transaction,
  create: Binding,
  ring: GroupRing,
  readAuth: ReadAuth
): Promise<AcceptedKey | Rejection> {
  const row = payment(tx);
  if (!row) return reject('shape');
  const checked = checkUpdate(row, create);
  if (checked.kind === 'rejected') return checked;
  const { member, fields } = checked;
  const verifiedBy = await verifyMember(tx, member.signer, readAuth);
  if (verifiedBy.kind === 'rejected') return verifiedBy;
  const note = verifiedNote(row, verifiedBy.signer);
  return openUpdate(note, fields, create, ring);
}

function checkUpdate(row: GroupNote, create: Binding) {
  if (row.receiver !== create.note.receiver) return reject('shape');
  const member = create.list.members.find((m) => m.account === row.sender);
  if (!member) return reject('non-member');
  const fields = decodeNote(row.note);
  if (!fields || fields === 'unknown' || fields.type !== 2)
    return reject('shape');
  if (fields.wraps.length !== create.list.members.length)
    return reject('count');
  return { kind: 'update' as const, member, fields };
}

function openUpdate(
  note: AcceptedKeyNote,
  fields: KeyEnvelope,
  create: Binding,
  ring: GroupRing
): AcceptedKey | Rejection {
  const row = note;
  const recovered = recover(fields, row.receiver, ring);
  if (recovered.kind === 'rejected' && recovered.reason !== 'commit')
    return recovered;
  // Sealed wrongly to this account only: others read under it, so it counts,
  // and the next message from here replaces it.
  if (recovered.kind !== 'key')
    return {
      kind: 'closed',
      note,
      keyId: keyId(fields.commit),
      count: fields.wraps.length,
    };
  const { key } = recovered;
  const body = open(fields, row.receiver, row.sender, key, create.listHash);
  if (
    body?.type !== 2 ||
    !nacl.verify(body.listId, create.listHash.subarray(0, 16))
  ) {
    key.fill(0);
    return reject(body?.type === 2 ? 'list-id' : 'context');
  }
  return new Opened(note, fields.commit, create.listHash, body.keys, key);
}

export function reopenKeyNote(
  note: AcceptedKeyNote,
  ring: GroupRing
): AcceptedCreate | Rejection;
export function reopenKeyNote(
  note: AcceptedKeyNote,
  ring: GroupRing,
  create: Binding
): AcceptedKey | Rejection;
export function reopenKeyNote(
  note: AcceptedKeyNote,
  ring: GroupRing,
  create?: Binding
): AcceptedCreate | AcceptedKey | Rejection {
  if (!isAcceptedKeyNote(note)) return reject('signature');
  if (create) {
    const checked = checkUpdate(note, create);
    if (checked.kind === 'rejected') return checked;
    return openUpdate(note, checked.fields, create, ring);
  }
  const result = openCreate(note, ring);
  if (result.kind === 'rejected') return result;
  if (result.signer !== note.signer) {
    result.key.fill(0);
    return reject('signature');
  }
  return openedCreate(note, result);
}

export function newestKey<T extends AcceptedKey>(keys: readonly T[]): T {
  return keys.reduce((latest, key) =>
    isEarlier(latest.note, key.note) ? key : latest
  );
}

interface ProposalReads {
  minFee: bigint;
  readPayment: (id: string) => Promise<Transaction | undefined>;
}

type NoteResult =
  | { kind: 'unconfirmedWithdraw'; note: GroupNote; proposalId: Uint8Array }
  | ProposalEvent
  | Rejection
  | { kind: 'unknown' | 'accept'; note: GroupNote }
  | { kind: 'message'; note: GroupNote; text: string };

export async function acceptNote(
  input: GroupNote | Transaction,
  create: Binding,
  keys: readonly AcceptedKey[],
  account: string,
  readAuth: ReadAuth,
  seen?: ReadonlySet<string>,
  reads?: ProposalReads,
  current: Binding | undefined = create
): Promise<NoteResult> {
  const row = 'txId' in input ? input : payment(input);
  if (!row || row.receiver !== create.note.receiver) return reject('shape');
  const member = create.list.members.find((m) => m.account === row.sender);
  if (!member) return reject('non-member');
  if (seen?.has(row.txId)) return reject('duplicate');
  const fields = decodeNote(row.note);
  if (!fields) return reject('shape');
  if (fields === 'unknown') return { kind: 'unknown', note: row };
  if ('wraps' in fields) return reject('key-note');
  if (fields.type === 3) return reject('shape');
  let reason: Reason = 'unknown-key';
  for (const key of keys) {
    if (
      key.kind === 'closed' ||
      key.note.receiver !== row.receiver ||
      !nacl.verify(key.listHash, create.listHash) ||
      !nacl.verify(key.keyId, fields.keyId)
    )
      continue;
    const body = open(fields, row.receiver, row.sender, key, create.listHash);
    if (body?.type === 5)
      return { kind: 'message', note: row, text: body.text };
    if (body?.type === 6 || body?.type === 10) {
      if (!reads) return reject('unsupported');
      const config = getNetworkConfig(messagingNetworkId());
      const { proposal } = body;
      const ctx = {
        group: row.receiver,
        genesisID: config.genesisId,
        genesisHash: algosdk.base64ToBytes(config.genesisHash),
        minFee: reads.minFee,
      };
      const view =
        body.type === 10
          ? classifyChange(proposal.txns[0], body.change, {
              ...ctx,
              groupSigner: listSigner(create.list),
              current: create.raw ?? listBytes(create.list),
            })
          : classifyProposal(proposal.txns, ctx);
      if (view.kind === 'unsupported') return { kind: 'unknown', note: row };
      if (
        proposal.window === 1
          ? row.round < view.firstValid || row.round > view.lastValid
          : row.round >= view.lastValid
      )
        return reject('shape');
      if (!verifiesApproval(view, proposal.signatures, member.signer))
        return reject('signature');
      if (body.type === 10 && view.kind === 'change') {
        view.list = displayList(view.list);
        return { kind: 'proposal', note: row, ...body, view };
      }
      if (body.type === 6 && view.kind !== 'change')
        return { kind: 'proposal', note: row, ...body, view };
      return reject('shape');
    }
    if (body?.type === 7) return { kind: 'proposal', note: row, ...body };
    if (body?.type === 8 || body?.type === 9) {
      if (!reads) return reject('signature');
      const unconfirmed = {
        kind: 'unconfirmedWithdraw' as const,
        note: row,
        proposalId: body.proposalId,
      };
      let tx;
      try {
        tx = await reads.readPayment(row.txId);
      } catch {
        return body.type === 9 ? unconfirmed : reject('signature');
      }
      const indexed = tx && payment(tx);
      if (
        !tx ||
        !indexed ||
        indexed.txId !== row.txId ||
        indexed.note !== row.note ||
        indexed.sender !== row.sender ||
        indexed.receiver !== row.receiver
      )
        return reject('signature');
      const proof = await verifyMember(tx, member.signer, readAuth);
      if (proof.kind === 'rejected') {
        if (
          body.type === 9 &&
          (proof.reason === 'auth-unavailable' ||
            proof.reason === 'unsupported')
        )
          return unconfirmed;
        return proof;
      }
      return { kind: 'proposal', note: indexed, ...body };
    }
    if (body?.type !== 4) {
      reason = body?.type === 'message-context' ? body.type : 'context';
      continue;
    }
    if (row.sender === account) {
      if ('txId' in input) return reject('signature');
      const proof = await verifyOwnMembership(
        input,
        create,
        account,
        readAuth,
        current
      );
      if (proof.kind === 'rejected') return proof;
    }
    return { kind: 'accept', note: row };
  }
  return reject(reason);
}

interface JoinReads {
  readAuth: ReadAuth;
  readRecords: (address: string, through: number) => Promise<ChatKeyRecords>;
  readRekeys: (address: string, through: number) => Promise<Transaction[]>;
}

type JoinResult =
  | Rejection
  | { kind: 'retry'; account: string }
  | { kind: 'allowed'; changed: string[] };

async function priorRegistration(
  account: string,
  signer: string,
  create: GroupNote,
  reads: JoinReads
) {
  const epoch = wipeEpoch();
  const records = await reads.readRecords(account, create.round);
  const prior = {
    v1: records.v1.filter((r) => isEarlier(r, create)),
    v3: records.v3.filter((r) => isEarlier(r, create)),
  };
  const state = await selectRegistration(prior, signer, epoch);
  if (state.kind === 'unchecked' || state.kind === 'invalid') return 'retry';
  return state.kind === 'current' ? 'valid' : 'invalid';
}

function lastRekey(tx: Transaction, account: string): string | undefined {
  let target = tx.sender === account ? tx.rekeyTo?.toString() : undefined;
  for (const inner of tx.innerTxns ?? [])
    target = lastRekey(inner, account) ?? target;
  return target;
}

async function priorSigner(
  account: string,
  signer: string,
  current: string,
  create: GroupNote,
  reads: JoinReads
) {
  const [registration, transactions] = await Promise.all([
    priorRegistration(account, signer, create, reads),
    reads.readRekeys(account, create.round),
  ]);
  if (registration === 'retry') return 'retry';

  // Inner transactions execute within their parent's position in the block.
  const changes = [];
  for (const tx of transactions) {
    const target = lastRekey(tx, account);
    if (!target) continue;
    const round = Number(tx.confirmedRound);
    const intra = Number(tx.intraRoundOffset);
    if (
      !Number.isSafeInteger(round) ||
      round < 0 ||
      !Number.isSafeInteger(intra) ||
      intra < 0 ||
      !algosdk.isValidAddress(target)
    )
      return 'retry';
    changes.push({ round, intra, target });
  }
  changes.sort((a, b) => a.round - b.round || a.intra - b.intra);
  let before = account;
  let latest = account;
  for (const [index, change] of changes.entries()) {
    if (
      index &&
      !isEarlier(changes[index - 1], change) &&
      latest !== change.target
    )
      return 'retry';
    latest = change.target;
    if (isEarlier(change, create)) before = latest;
    else if (!isEarlier(create, change)) return 'retry';
  }
  if (latest !== current) return 'retry';
  return before === signer ? registration : 'invalid';
}

export async function verifyOwnMembership(
  tx: Transaction,
  create: Binding,
  account: string,
  readAuth: ReadAuth,
  now: Binding = create
) {
  const member = create.list.members.find((m) => m.account === account);
  if (!member || tx.sender !== account) return reject('not-listed');
  const { signer } = member;
  const listed = now.list.members.find((m) => m.account === account)?.signer;
  if (listed) {
    try {
      const current = await readAuth(account);
      if (current !== listed) {
        if (listed !== account) return reject('unproven');
        const prior = await priorSigner(
          account,
          listed,
          current,
          now.note,
          joinReads(readAuth)
        );
        if (prior === 'retry') return reject('auth-unavailable');
        if (prior !== 'valid') return reject('unproven');
      }
    } catch {
      return reject('auth-unavailable');
    }
  }
  const proof = await checkPaymentSignature(tx, signer);
  if (proof !== 'valid')
    return reject(proof === 'unsupported' ? 'unsupported' : 'signature');
  return { kind: 'verified' as const };
}

export async function checkListForJoin(
  create: Binding,
  account: string,
  reads: JoinReads
): Promise<JoinResult> {
  const changed: string[] = [];
  if (!create.list.members.some((m) => m.account === account))
    return reject('not-listed', account);
  for (const member of create.list.members) {
    const { account: address, signer } = member;
    try {
      const current = await reads.readAuth(address);
      if (current === signer) continue;
      if (address === create.note.sender && decodeNoteType(create.note) === 1)
        return reject('creator-changed', address);
      if (address === account) return reject('own-changed', address);
      const proof = await priorSigner(
        address,
        signer,
        current,
        create.note,
        reads
      );
      if (proof === 'retry') return { kind: 'retry', account: address };
      if (proof === 'invalid') return reject('unproven', address);
      changed.push(address);
    } catch {
      return { kind: 'retry', account: address };
    }
  }
  return { kind: 'allowed', changed };
}

function decodeNoteType(note: GroupNote) {
  const fields = decodeNote(note.note);
  return fields && fields !== 'unknown' ? fields.type : undefined;
}

// A new member cannot decrypt the original roster. Its identity still needs
// a signed create from one of the first rekey's verified signing keys.
export async function originNote(tx: Transaction, signers: string[]) {
  const row = payment(tx);
  if (!row || decodeNoteType(row) !== 1) return;
  for (const signer of signers)
    if ((await checkPaymentSignature(tx, signer)) === 'valid')
      return verifiedNote(row, signer);
}

export function closedOrigin(note: AcceptedKeyNote): AcceptedCreate {
  if (!isAcceptedKeyNote(note) || decodeNoteType(note) !== 1)
    throw Error('Invalid group origin');
  // No key from this placeholder is installed in the session.
  return Object.assign(
    new Opened(
      note,
      new Uint8Array(32),
      new Uint8Array(32),
      [],
      new Uint8Array(32)
    ),
    {
      closedOrigin: true as const,
      list: { name: '', threshold: 0, members: [] as GroupList['members'] },
    }
  );
}

export async function acceptMembers(
  input: Transaction | AcceptedKeyNote,
  change: AcceptedChange,
  known: Binding | undefined,
  ring: GroupRing,
  readAuth: ReadAuth
) {
  const cached = 'txId' in input;
  const row = cached ? input : payment(input);
  if (
    !row ||
    row.round <= change.round ||
    (cached && !isAcceptedKeyNote(input))
  )
    return;
  const fields = decodeNote(row.note);
  if (!fields || fields === 'unknown' || fields.type !== 11) return;
  const result = recover(fields, row.receiver, ring);
  if (result.kind === 'rejected') return;
  let keep = false;
  try {
    let binding = known;
    if (result.kind === 'key') {
      const body = open(fields, row.receiver, row.sender, result.key, null);
      if (
        body?.type !== 11 ||
        algosdk.bytesToBase64(body.listHash) !== change.lease ||
        !validList(body.list) ||
        listSigner(body.list) !== change.rekeyTo
      )
        return;
      binding = {
        list: displayList(body.list),
        listHash: body.listHash,
        raw: body.raw,
        note: { ...row, round: change.round, intra: change.intra },
      };
    }
    if (!binding || binding.list.members.length !== fields.wraps.length) return;
    const member = binding.list.members.find((m) => m.account === row.sender);
    if (!member) return;
    let note: AcceptedKeyNote;
    if (cached) note = input;
    else {
      const proof = await verifyMember(input, member.signer, readAuth);
      if (proof.kind === 'rejected') {
        if (proof.reason === 'auth-unavailable')
          throw Error('Group signer unavailable');
        return;
      }
      note = verifiedNote(row, proof.signer);
    }
    if (ring.revoked) return;
    const key: AcceptedKey =
      result.kind === 'key'
        ? new Opened(
            note,
            fields.commit,
            binding.listHash,
            binding.list.members.map((m) => m.chatKey),
            result.key
          )
        : {
            kind: 'closed',
            note,
            keyId: keyId(fields.commit),
            count: fields.wraps.length,
          };
    keep = true;
    return { binding, key };
  } finally {
    if (!keep && result.kind === 'key') result.key.fill(0);
  }
}
