import { refreshHistory, keyNotes, listProofs } from './history';
import { isEarlier } from '../chatKeys';
import { decodeNote, GROUP_NOTE_PREFIX } from './codec';
import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  applyFalconPerByteFee,
  noteSurcharge,
  senderFeeParams,
} from '@/services/transactions/pqFees';
import { registerWipeReset, wipeEpoch } from '@/services/wipe/gate';
import messaging from '../index';
import {
  readAuthAddress,
  readChatKeyRecords,
  selectRegistration,
} from '../chatKeyRecords';
import { getHeldRing } from '../keyDerivation';
import { messagingNetworkId } from '../messagingNetwork';
import { awaitedRegistration } from '../registration';
import { withMessagingDeadline } from '../requestDeadline';
import { readGroupFile, sameCreate } from './groupFile';
import { compareKeys, type MemberState } from './members';
import { lookupPayment } from './joinReads';
import { findKeyUpdates, findNotes } from './notes';
import { groupSession, memberCache, type OpenGroup } from './session';
import { readAccountGroups, saveGroup, trimUpdates } from './storage';
import {
  newestKey,
  reopenKeyNote,
  closedOrigin,
  payment,
  acceptNote,
} from './trust';
import {
  GroupKeyPendingError,
  GroupMemberUncheckedError,
  SEALED_OVERHEAD,
  type Member,
} from './types';
import { addKeyUpdates, restoreUpdates } from './updates';

export const pendingKeyUpdates = new Map<
  string,
  { txId: string; lastValid: bigint; invite?: boolean }
>();
registerWipeReset('pending-group-keys', () => pendingKeyUpdates.clear());

const network = () => NetworkService.getInstance(messagingNetworkId());
const freshAuth = (address: string) =>
  withMessagingDeadline(
    readAuthAddress(address, { fresh: true }),
    'group signer'
  );

/** What `read` finds once the indexer shows a payment the node has confirmed. */
export async function untilSeen<T>(
  read: () => Promise<T | undefined>,
  check: () => void
): Promise<T | undefined> {
  for (let attempt = 1; ; attempt++) {
    const found = await read().catch(() => undefined);
    check();
    if (found || attempt === 10) return found;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    check();
  }
}

export async function authAddresses(members: Member[], check: () => void) {
  const auth = new Map<string, string>();
  for (let i = 0; i < members.length; i += 8) {
    await Promise.all(
      members.slice(i, i + 8).map(async ({ account }) => {
        auth.set(account, await freshAuth(account));
      })
    );
    check();
  }
  return auth;
}

export async function openForSend(
  account: string,
  group: string,
  joining: boolean,
  pin?: string
) {
  assertActiveNetwork(messagingNetworkId());
  if (!AppLockSignal.isUnlocked()) throw Error('Group session unavailable');
  const cache = memberCache(account);
  function checkSession() {
    if (!AppLockSignal.isUnlocked() || cache !== memberCache(account))
      throw Error('Group session unavailable');
  }
  const local = (await readAccountGroups(account)).groups[group];
  if (!local || (joining ? local.state === 'joined' : local.state !== 'joined'))
    throw Error('Group unavailable');
  const saved = await readGroupFile(group);
  if (
    !saved ||
    (joining && local.createIntra === undefined) ||
    !sameCreate(local, saved.create)
  )
    throw Error('Group unavailable');

  checkSession();
  const cached = cache.get(account);
  const held = getHeldRing(account);
  if (
    !joining &&
    (cached?.kind !== 'current' ||
      !held ||
      cached.publicKey !== held.current.publicKey ||
      awaitedRegistration(account) ||
      cached.authAddress !== (await freshAuth(account)))
  ) {
    const status = await messaging.getOwnChatKeyStatus(account, pin);
    if (status.kind !== 'current' || !status.isReadable)
      throw Error('Update your chat key before sending.');
  }
  checkSession();
  const source = await messaging.getKeyRing(account, { pin });
  checkSession();
  const session = groupSession(source);
  let live = session.get(group);
  if (!live) {
    const create = reopenKeyNote(saved.create, session.ring);
    if (create.kind === 'rejected' && !saved.changes.length)
      throw Error('Cannot open group');
    live = session.install(
      create.kind === 'opened' ? create : closedOrigin(saved.create)
    );
  }
  const check = () => {
    session.check(live);
    assertActiveNetwork(messagingNetworkId());
  };
  if (live.create.note.txId !== saved.create.txId) throw Error('Group changed');
  await refreshHistory(session, live, saved, freshAuth);
  check();
  const binding = live.lists.current;
  if (live.historyStatus !== 'ok' || live.membership !== 'member' || !binding)
    throw Error('Group unavailable');
  const revision = live.lists.changes.at(-1)?.txId;
  if (!joining || revision) {
    await restoreUpdates(session, live, saved.keyUpdates);
    check();
  }
  if (revision && revision !== saved.changes.at(-1)?.txId) {
    await saveUpdates(live);
    check();
  }
  const auth = await authAddresses(binding.list.members, check);
  check();
  if (!joining) {
    if (
      source.authAddress !== auth.get(account) ||
      !source.registered.has(source.current.pk)
    )
      throw Error('Update your chat key before sending.');
    cache.set(account, {
      kind: 'current',
      authAddress: source.authAddress,
      publicKey: source.current.publicKey,
      signerKind: source.scheme,
    });
  }
  return {
    account,
    group,
    session,
    live,
    auth,
    cache,
    binding,
    check: () => {
      check();
      if (
        live.historyStatus !== 'ok' ||
        live.lists.changes.at(-1)?.txId !== revision
      )
        throw Error('Group changed');
    },
  };
}
export type SendContext = Awaited<ReturnType<typeof openForSend>>;

async function memberState(
  { account: address, signer: listedSigner }: Member,
  { auth, cache, check }: SendContext
): Promise<MemberState> {
  const signer = auth.get(address)!;
  const cached = cache.get(address);
  if (cached?.kind === 'current' && cached.authAddress === signer)
    return cached;
  cache.delete(address);
  const epoch = wipeEpoch();
  const records = await readChatKeyRecords(address);
  check();
  if (!records.v3.length) return { kind: 'failed' };
  const state = await selectRegistration(records, signer, epoch);
  check();
  if (state.kind === 'invalid')
    return signer === listedSigner
      ? { kind: 'failed' }
      : { kind: 'out-of-date' };
  if (state.kind === 'current') cache.set(address, state);
  if (
    state.kind === 'out-of-date' &&
    !state.registered &&
    signer === listedSigner
  )
    return { kind: 'failed' };
  return state.kind === 'unchecked'
    ? { ...state, listedSigner, authAddress: signer }
    : state;
}

export async function saveUpdates(live: OpenGroup) {
  const saved = await saveGroup(
    live.create.note,
    keyNotes(live, 2),
    [],
    { id: null, round: null },
    false,
    undefined,
    listProofs(live)
  );
  trimUpdates(live, saved.notes);
}

export function pastLastValid(lastValid: bigint) {
  return withMessagingDeadline(
    network().getIndexerClient().makeHealthCheck().do(),
    'group indexer round'
  ).then(
    ({ round }) => round > lastValid,
    () => false
  );
}

async function refreshKeys(ctx: SendContext) {
  const { group, session, live, auth, check } = ctx;
  const pending = pendingKeyUpdates.get(group);
  // Only a search started after expiration can rule out a late confirmation.
  const past = pending && (await pastLastValid(pending.lastValid));
  check();
  const txs = await findKeyUpdates(
    group,
    ctx.binding.list.members,
    currentKey(live)?.note.round ?? ctx.binding.note.round
  ).catch((error) => {
    if (pending) throw new GroupKeyPendingError();
    throw error;
  });
  check();
  const count = live.keys.length;
  await addKeyUpdates(session, live, txs, async (address) =>
    auth.get(address)!
  );
  check();
  if (live.keys.length !== count) {
    await saveUpdates(live);
    check();
  }
  const invited =
    pending?.invite &&
    !past &&
    (await lookupPayment(pending.txId).catch(() => undefined))?.confirmedRound;
  check();
  if (
    pending &&
    pendingKeyUpdates.get(group) === pending &&
    (past || invited || live.keys.some((k) => k.note.txId === pending.txId))
  )
    pendingKeyUpdates.delete(group);
  if (pendingKeyUpdates.has(group)) throw new GroupKeyPendingError();
}

export async function fees(
  { account, group, check }: Pick<SendContext, 'account' | 'group' | 'check'>,
  updateCount: number,
  textBytes: number,
  firstListSize?: number,
  invites = 0
) {
  const fee = await withMessagingDeadline(
    senderFeeParams(network(), account, messagingNetworkId()),
    'group fee'
  );
  check();
  function cost(bytes: number) {
    const length = GROUP_NOTE_PREFIX.length + 4 * Math.ceil(bytes / 3);
    const tx = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: account,
      receiver: group,
      amount: 0,
      note: new Uint8Array(length),
      suggestedParams: fee.params,
    });
    applyFalconPerByteFee(tx, fee);
    return tx.fee + noteSurcharge(length, fee.quote.minFee);
  }
  const message = cost(3 + 16 + SEALED_OVERHEAD + 1 + textBytes);
  const update = firstListSize
    ? cost(68 + 48 * updateCount + SEALED_OVERHEAD + firstListSize)
    : updateCount
      ? cost(3 + 32 + 32 + 1 + SEALED_OVERHEAD + 16 + updateCount * (48 + 32))
      : 0n;
  return { message, total: message + update + BigInt(invites) * cost(35) };
}

export async function checkSend(
  account: string,
  group: string,
  textBytes: number,
  pin?: string
) {
  const ctx = await openForSend(account, group, false, pin);
  const { live, check, auth } = ctx;
  const members = ctx.binding.list.members;
  const [states] = await Promise.all([
    Promise.all(members.map((m) => memberState(m, ctx))),
    refreshKeys(ctx),
  ]);
  check();
  const latest = currentKey(live);
  const first =
    !!live.lists.changes.length &&
    !live.lists.keysFor(live.keys).some((k) => {
      const fields = decodeNote(k.note.note);
      return fields && fields !== 'unknown' && fields.type === 11;
    });
  const decision = compareKeys(states, first ? undefined : latest, auth);
  if (decision.kind === 'blocked') {
    if (decision.reason === 'unchecked')
      throw new GroupMemberUncheckedError(members[decision.index].account);
    throw Error(
      "Couldn't check everyone's chat keys. Check your connection and try again. Nothing was sent."
    );
  }
  const needsUpdate = decision.kind === 'update';
  const leftOut = members
    .filter((_, i) => !decision.keys[i].some(Boolean))
    .map((m) => m.account);
  const invites = await missingInvites(ctx);
  const { message, total } = await fees(
    ctx,
    needsUpdate ? members.length : 0,
    textBytes,
    first ? ctx.binding.raw?.length : undefined,
    invites.length
  );
  check();
  return {
    ctx,
    decision,
    first,
    invites,
    latest,
    states,
    textBytes,
    message,
    quote: { total, needsUpdate, leftOut },
  };
}

export async function prepareSend(
  account: string,
  group: string,
  pin?: string
) {
  return (await checkSend(account, group, 0, pin)).quote;
}

export function currentKey(live: OpenGroup) {
  const keys = live.lists.keysFor(live.keys);
  return keys.length ? newestKey(keys) : undefined;
}

async function missingInvites(ctx: SendContext) {
  const { live, binding, group, check } = ctx;
  const last = live.lists.changes.at(-1);
  const before = live.lists.lists.at(-2);
  if (!last || !before) return [];
  const added = binding.list.members.filter(
    (m) => !before.list.members.some((p) => p.account === m.account)
  );
  if (!added.length) return [];
  const pending: string[] = [];
  for (const { account } of added) {
    const invites = await findNotes({
      address: account,
      role: 'receiver',
      inviteGroup: group,
      minRound: last.round,
    });
    check();
    if (
      invites.some((tx) => {
        const row = payment(tx);
        return (
          row &&
          isEarlier(last, row) &&
          binding.list.members.some((m) => m.account === row.sender)
        );
      })
    )
      continue;
    const accepts = await findNotes({
      address: account,
      role: 'sender',
      type: 4,
      minRound: last.round,
    });
    check();
    let joined = false;
    for (const tx of accepts) {
      const row = payment(tx);
      if (
        row &&
        row.receiver === group &&
        isEarlier(last, row) &&
        (
          await acceptNote(
            tx,
            binding,
            live.lists.keysFor(live.keys),
            ctx.account,
            freshAuth
          )
        ).kind === 'accept'
      ) {
        joined = true;
        break;
      }
    }
    if (!joined) pending.push(account);
  }
  return pending;
}
