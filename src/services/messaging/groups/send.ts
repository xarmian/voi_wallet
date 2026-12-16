import type algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { crypto as platformCrypto } from '@/platform';
import { AppLockSignal } from '@/services/secure/appLockState';
import { TransactionService } from '@/services/transactions';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  TransactionExpiredError,
  TransactionPendingError,
  TransactionRejectedError,
} from '@/types/network';
import type { WalletAccount } from '@/types/wallet';
import { generateNonce } from '../crypto';
import { messagingNetworkId } from '../messagingNetwork';
import { assertMessagePayment } from '../notePayment';
import { MessageFeeChangedError } from '../types';
import { encodeNote } from './codec';
import { sameCreate } from './groupFile';
import { commit, seal, wrap, proposalBytes } from './groupKeys';
import { joinReads, lookupPayment } from './joinReads';
import { compareKeys } from './members';
import { findKeyUpdates, findNotes } from './notes';
import { sealMessage, sealProposal } from './sendKey';
import {
  checkSend,
  authAddresses,
  fees,
  openForSend,
  pendingKeyUpdates,
  pastLastValid,
  saveUpdates,
  untilSeen,
  type SendContext,
} from './sendReads';
import { joinId, pendingJoins, type NoteSubmit } from './session';
import { updateAccountGroups } from './storage';
import {
  acceptNote,
  checkListForJoin,
  newestKey,
  type AcceptedKey,
} from './trust';
import {
  GroupJoinPendingError,
  GroupKeyPendingError,
  MAX_GROUP_TEXT_BYTES,
  type ProposalBody,
} from './types';
import { addKeyUpdates } from './updates';

type Plan = Awaited<ReturnType<typeof checkSend>>;
const posting = new Set<string>();
const joining = new Set<string>();

/** Provably not on chain. After any other error the payment may still land. */
function cannotLand(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    cause instanceof TransactionRejectedError ||
    cause instanceof TransactionExpiredError
  );
}

async function sendGroupNote(
  ctx: SendContext,
  latest: AcceptedKey,
  note: string,
  maxFee: bigint,
  pin?: string,
  kind:
    | 'message'
    | 'join'
    | 'update'
    | 'propose'
    | 'sign'
    | 'reject'
    | 'withdraw' = 'message',
  onSubmit?: NoteSubmit,
  signal?: AbortSignal
) {
  const { account: from, group, check } = ctx;
  const wallet = await MultiAccountWalletService.getCurrentWallet();
  check();
  const account = wallet?.accounts.find((a) => a.address === from);
  if (!account) throw Error('Sender account not found');
  const params = {
    from,
    to: group,
    amount: 0,
    note,
    assetType: 'voi' as const,
    networkId: messagingNetworkId(),
    ...(kind === 'update' || kind === 'propose'
      ? { payForNoteSize: true as const }
      : {}),
  };
  const tracked = kind === 'join' || kind === 'update';
  const pending = kind === 'join' ? pendingJoins : pendingKeyUpdates;
  const id = kind === 'join' ? joinId(from, group) : group;
  let fee = 0n;
  let payment!: { txId: string; lastValid: bigint };
  let submitted = false;
  const result = await TransactionService.sendTransaction(
    params,
    account as unknown as WalletAccount,
    pin,
    {
      onNetworkSubmit: () => {
        submitted = true;
        if (tracked) pending.set(id, payment);
        else if (kind !== 'propose')
          onSubmit?.(payment.txId, payment.lastValid);
      },
    },
    {
      signal,
      onSignedSubmit:
        kind === 'propose'
          ? (resubmit) => {
              onSubmit?.(payment.txId, payment.lastValid, {
                resubmit,
                key: latest.note.txId,
              });
            }
          : undefined,
      allowPostQuantum: true,
      beforeSign: (txns) => {
        if (!AppLockSignal.isUnlocked())
          throw new Error(
            'Your wallet locked before this was signed. Nothing was sent.'
          );
        fee = assertMessagePayment(txns, params, maxFee).fee;
        check();
        if (signal?.aborted) throw Error('Send canceled');
        if (newestKey(ctx.live.keys) !== latest)
          throw Error('Group key changed. Try again.');
        if (
          kind !== 'update' &&
          (posting.has(group) || pendingKeyUpdates.has(group))
        )
          throw new GroupKeyPendingError();
        payment = { txId: txns[0].txID(), lastValid: txns[0].lastValid };
      },
    }
  ).catch((error) => {
    if (cannotLand(error) && pending.get(id) === payment) pending.delete(id);
    // Whatever went wrong, a submitted message may be on chain.
    if (!tracked && submitted && !cannotLand(error))
      throw new TransactionPendingError(payment.txId);
    throw error;
  });
  // It is sent: from here, a lock must not report it as failed.
  if (result.txId !== payment.txId)
    throw new TransactionPendingError(payment.txId);
  return { ...result, fee };
}

function updateNote(ctx: SendContext, keys: Uint8Array[], random: Uint8Array) {
  const { account, group, live } = ctx;
  const { listHash } = live.create;
  const secret = random.subarray(0, 32);
  const ephemeral = random.subarray(32, 64);
  const nonce = random.slice(64, 88);
  const hash = commit(group, secret);
  return encodeNote({
    type: 2,
    commit: hash,
    epk: nacl.scalarMult.base(ephemeral),
    wraps: keys.map((key, i) =>
      key.some(Boolean)
        ? wrap(ephemeral, key, hash, secret)
        : random.slice(88 + 48 * i, 136 + 48 * i)
    ),
    sealed: seal(
      { type: 2, listHash, listId: listHash.subarray(0, 16), keys },
      group,
      account,
      secret,
      nonce
    ),
  });
}

async function postGroupKey(
  plan: Plan,
  keys: Uint8Array[],
  maxFee: bigint,
  pin?: string,
  signal?: AbortSignal
) {
  const { ctx, latest: previous, message, states } = plan;
  const { group, check, auth, live, session } = ctx;
  if (posting.has(group) || pendingKeyUpdates.has(group))
    throw new GroupKeyPendingError();
  posting.add(group);
  try {
    const random = await platformCrypto.getRandomBytes(88 + keys.length * 48);
    let note: string;
    try {
      check();
      note = updateNote(ctx, keys, random);
    } finally {
      random.fill(0);
    }
    const result = await sendGroupNote(
      ctx,
      previous,
      note,
      maxFee - message,
      pin,
      'update',
      undefined,
      signal
    ).catch(async (error) => {
      if (error instanceof MessageFeeChangedError) {
        const current = await fees(ctx, keys.length, plan.textBytes);
        throw new MessageFeeChangedError(error.fee + current.message);
      }
      throw error;
    });
    check();
    if (!result.confirmed) throw new GroupKeyPendingError();
    // A search, not a lookup: another member's update may have landed first.
    const found = await untilSeen(async () => {
      const txs = await findKeyUpdates(
        group,
        live.create.list.members,
        previous.note.round
      );
      return txs.some((tx) => tx.id === result.txId) ? txs : undefined;
    }, check);
    if (!found) throw new GroupKeyPendingError();
    const current = await authAddresses(live.create.list.members, check);
    check();
    await addKeyUpdates(session, live, found, async (address) =>
      current.get(address)!
    );
    check();
    const accepted = live.keys.find((k) => k.note.txId === result.txId);
    if (!accepted) throw new GroupKeyPendingError();
    await saveUpdates(live);
    check();
    pendingKeyUpdates.delete(group);
    const latest = newestKey(live.keys);
    if (
      live.create.list.members.some(
        ({ account }) => auth.get(account) !== current.get(account)
      )
    )
      throw Error('A member changed keys. Try again.');
    const resultKey = compareKeys(states, latest, current);
    if (latest !== accepted || resultKey.kind !== 'send')
      throw Error('Group key changed. Try again.');
    return { key: resultKey.key, latest, fee: result.fee };
  } finally {
    posting.delete(group);
  }
}

export async function sendGroupMessage(
  account: string,
  group: string,
  text: string,
  maxFee: bigint,
  pin?: string,
  onSubmit?: (txId: string) => void
) {
  if (posting.has(group)) throw new GroupKeyPendingError();
  const length = new TextEncoder().encode(text).length;
  if (length > MAX_GROUP_TEXT_BYTES) throw Error('Group message is too long');
  return sendContent(account, group, text, length, maxFee, pin, onSubmit);
}

export async function sendProposalNote(
  account: string,
  group: string,
  body: ProposalBody,
  maxFee: bigint,
  pin?: string,
  signal?: AbortSignal,
  onSubmit?: NoteSubmit
) {
  if (body.type !== 6 && body.type !== 7 && body.type !== 8 && body.type !== 9)
    throw Error('Invalid proposal note');
  // The message fee estimator includes a one-byte reply flag.
  const length = proposalBytes(body).length - 1;
  if (signal?.aborted) throw Error('Send canceled');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const unsubscribe = AppLockSignal.subscribe(() => {
    if (!AppLockSignal.isUnlocked()) cancel();
  });
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await sendContent(
      account,
      group,
      body,
      length,
      maxFee,
      pin,
      onSubmit,
      controller.signal
    );
  } finally {
    unsubscribe();
    signal?.removeEventListener('abort', cancel);
  }
}

async function sendContent(
  account: string,
  group: string,
  body: string | ProposalBody,
  length: number,
  maxFee: bigint,
  pin?: string,
  onSubmit?: NoteSubmit,
  signal?: AbortSignal
) {
  if (posting.has(group)) throw new GroupKeyPendingError();
  const plan = await checkSend(account, group, length, pin);
  const { ctx, decision, quote } = plan;
  ctx.check();
  if (quote.total > maxFee) throw new MessageFeeChangedError(quote.total);
  if (
    posting.has(group) ||
    pendingKeyUpdates.has(group) ||
    newestKey(ctx.live.keys) !== plan.latest
  )
    throw new GroupKeyPendingError();
  const { key, latest, fee } =
    decision.kind === 'send'
      ? { key: decision.key, latest: plan.latest, fee: 0n }
      : await postGroupKey(plan, decision.keys, maxFee, pin, signal);
  ctx.check();
  const nonce = await generateNonce();
  ctx.check();
  const note =
    typeof body === 'string'
      ? sealMessage(key, account, body, nonce)
      : sealProposal(key, account, body, nonce);
  const kinds = {
    6: 'propose',
    7: 'sign',
    8: 'reject',
    9: 'withdraw',
  } as const;
  const result = await sendGroupNote(
    ctx,
    latest,
    note,
    maxFee - fee,
    pin,
    typeof body === 'string' ? 'message' : kinds[body.type],
    onSubmit,
    signal
  ).catch((error) => {
    if (fee && error instanceof MessageFeeChangedError) {
      const changed = new MessageFeeChangedError(fee + error.fee);
      changed.message =
        'The group key was updated, but the message fee changed. Your message was not sent.';
      throw changed;
    }
    throw error;
  });
  return { ...result, fee: fee + result.fee };
}

export async function joinGroup(
  account: string,
  group: string,
  maxFee: bigint,
  pin?: string
) {
  const id = joinId(account, group);
  if (joining.has(id)) throw new GroupJoinPendingError();
  joining.add(id);
  try {
    const ctx = await openForSend(account, group, true, pin).catch((error) => {
      if (pendingJoins.has(id)) throw new GroupJoinPendingError();
      throw error;
    });
    return await submitJoin(ctx, id, maxFee, pin);
  } finally {
    joining.delete(id);
  }
}

async function submitJoin(
  ctx: SendContext,
  id: string,
  maxFee: bigint,
  pin?: string
) {
  const { account, group, check, live, auth } = ctx;
  const create = live.create;
  const readAuth = async (address: string) => auth.get(address)!;
  async function record(tx: algosdk.indexerModels.Transaction) {
    if (tx.sender !== account) return false;
    const verified = await acceptNote(tx, create, [create], account, readAuth);
    check();
    if (verified.kind !== 'accept') return false;
    const { round, intra } = verified.note;
    await updateAccountGroups(account, (data) => {
      check();
      const local = data.groups[group];
      if (!local || !sameCreate(local, create.note))
        throw Error('Group changed');
      local.state = 'joined';
      local.createIntra = create.note.intra;
      local.joinedAt = local.readTo = { round, intra };
    });
    pendingJoins.delete(id);
    return true;
  }

  const pending = pendingJoins.get(id);
  if (pending) {
    const past = await pastLastValid(pending.lastValid);
    check();
    const txs = await findNotes({
      address: account,
      role: 'sender',
      type: 4,
    }).catch(() => undefined);
    check();
    const seen = txs?.find((tx) => tx.id === pending.txId);
    if (seen && (await record(seen))) {
      return { txId: pending.txId, confirmed: true, fee: seen.fee };
    }
    if (!txs || !past) throw new GroupJoinPendingError();
    pendingJoins.delete(id);
  }
  const allowed = await checkListForJoin(create, account, joinReads(readAuth));
  check();
  if (allowed.kind !== 'allowed')
    throw Error("Couldn't check this invite. Nothing was sent.");
  const nonce = await generateNonce();
  check();
  const note = encodeNote({
    type: 4,
    keyId: create.keyId,
    sealed: seal(
      { type: 4, listHash: create.listHash },
      group,
      account,
      create.groupKey,
      nonce
    ),
  });
  const result = await sendGroupNote(
    ctx,
    newestKey(live.keys),
    note,
    maxFee,
    pin,
    'join'
  );
  async function confirmed() {
    check();
    if (!result.confirmed) return false;
    const tx = await untilSeen(() => lookupPayment(result.txId), check);
    return tx && record(tx);
  }
  // The payment is sent whatever happens here, so nothing below may throw.
  if (await confirmed().catch(() => false)) return result;
  // Have the next sync search for the accept.
  await updateAccountGroups(account, (data) => {
    if (data.groups[group]) data.discovered = false;
  }).catch(() => undefined);
  return { ...result, confirmed: false };
}
