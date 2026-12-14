import algosdk from 'algosdk';
import nacl from 'tweetnacl';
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
  checkedChatKeyState,
  readAuthAddress,
  readChatKeyRecords,
} from '../chatKeyRecords';
import { getHeldRing } from '../keyDerivation';
import { messagingNetworkId } from '../messagingNetwork';
import { awaitedRegistration } from '../registration';
import { withMessagingDeadline } from '../requestDeadline';
import { GROUP_NOTE_PREFIX } from './codec';
import { readGroupFile } from './groupFile';
import { compareKeys, type MemberState } from './members';
import { findKeyUpdates } from './notes';
import { groupSession, memberCache, type OpenGroup } from './session';
import { readAccountGroups, saveGroup, trimUpdates } from './storage';
import { newestKey, reopenKeyNote } from './trust';
import {
  GroupKeyPendingError,
  GroupMemberUncheckedError,
  SEALED_OVERHEAD,
  type Member,
} from './types';
import { addKeyUpdates, restoreUpdates } from './updates';

export const pendingKeyUpdates = new Map<
  string,
  { txId: string; lastValid: bigint }
>();
registerWipeReset('pending-group-keys', () => pendingKeyUpdates.clear());

const network = () => NetworkService.getInstance(messagingNetworkId());
const freshAuth = (address: string) =>
  withMessagingDeadline(
    readAuthAddress(address, { fresh: true }),
    'group signer'
  );

export async function lookupPayment(txId: string) {
  const { transaction } = await withMessagingDeadline(
    network().getIndexerClient().lookupTransactionByID(txId).do(),
    'group payment'
  );
  return transaction?.id === txId ? transaction : undefined;
}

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
    saved.create.sender !== local.creator ||
    saved.create.round !== local.createRound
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
    if (create.kind === 'rejected') throw Error('Cannot open group');
    live = session.install(create);
  }
  const check = () => {
    session.check(live);
    assertActiveNetwork(messagingNetworkId());
  };
  if (live.create.note.txId !== saved.create.txId) throw Error('Group changed');
  if (!joining) {
    await restoreUpdates(session, live, saved.keyUpdates);
    check();
  }
  const auth = await authAddresses(live.create.list.members, check);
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
  return { account, group, session, live, check, auth, cache };
}
export type SendContext = Awaited<ReturnType<typeof openForSend>>;

async function memberState(
  address: string,
  { auth, cache, check }: SendContext
): Promise<MemberState> {
  const signer = auth.get(address)!;
  const cached = cache.get(address);
  if (
    (cached?.kind === 'current' || cached?.kind === 'unchecked') &&
    cached.authAddress === signer
  )
    return cached;
  cache.delete(address);
  const epoch = wipeEpoch();
  const records = await readChatKeyRecords(address);
  check();
  if (!records.v3.length) return { kind: 'failed' };
  const state = await checkedChatKeyState(address, records, signer, epoch);
  check();
  // An out-of-date member can register again without another signer change.
  const result =
    state.kind === 'unchecked'
      ? { ...state, records, authAddress: signer }
      : state;
  if (result.kind === 'current' || result.kind === 'unchecked')
    cache.set(address, result);
  return result;
}

export async function saveUpdates(live: OpenGroup) {
  const saved = await saveGroup(
    live.create.note,
    live.keys.slice(1).map((k) => k.note),
    [],
    { id: null, round: null }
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
    live.create.list.members,
    newestKey(live.keys).note.round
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
  if (
    pending &&
    pendingKeyUpdates.get(group) === pending &&
    (past || live.keys.some((k) => k.note.txId === pending.txId))
  )
    pendingKeyUpdates.delete(group);
  if (pendingKeyUpdates.has(group)) throw new GroupKeyPendingError();
}

export async function fees(
  { account, group, check }: SendContext,
  updateCount: number,
  textBytes: number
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
  const update = updateCount
    ? cost(3 + 32 + 32 + 1 + SEALED_OVERHEAD + 16 + updateCount * (48 + 32))
    : 0n;
  return { message, total: message + update };
}

export async function checkSend(
  account: string,
  group: string,
  textBytes: number,
  pin?: string
) {
  const ctx = await openForSend(account, group, false, pin);
  const { live, check, auth } = ctx;
  const members = live.create.list.members;
  const [states] = await Promise.all([
    Promise.all(members.map((m) => memberState(m.account, ctx))),
    refreshKeys(ctx),
  ]);
  check();
  const latest = newestKey(live.keys);
  const decision = compareKeys(states, latest, auth);
  if (decision.kind === 'blocked') {
    if (decision.reason === 'unchecked')
      throw new GroupMemberUncheckedError(members[decision.index].account);
    throw Error("Couldn't check everyone's chat keys. Nothing was sent.");
  }
  const needsUpdate = decision.kind === 'update';
  const changed =
    decision.kind === 'update' && latest.kind === 'opened'
      ? members
          .filter((_, i) => !nacl.verify(latest.keys[i], decision.keys[i]))
          .map((m) => m.account)
      : [];
  const { message, total } = await fees(
    ctx,
    needsUpdate ? members.length : 0,
    textBytes
  );
  check();
  return {
    ctx,
    decision,
    latest,
    states,
    textBytes,
    message,
    quote: { total, needsUpdate, changed },
  };
}

export async function prepareSend(
  account: string,
  group: string,
  pin?: string
) {
  return (await checkSend(account, group, 0, pin)).quote;
}
