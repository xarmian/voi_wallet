import {
  chain,
  deferred,
  disk,
  health,
  lastRound,
  lookupTransaction,
  message,
  newest,
  page,
  readSigner,
  row,
  rows,
  search,
  text,
} from '@/services/messaging/groups/__tests__/reads';
import {
  a,
  b,
  c,
  outsider,
  auth,
  authMap,
  bytes,
  creation,
  key,
  list,
  nonce,
  payment,
  update,
} from '@/services/messaging/groups/__tests__/fixtures';
import algosdk from 'algosdk';
import { randomBytes } from 'crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook } from '@testing-library/react-native';
import { connectivity, getCrypto } from '@/platform';
import { NetworkService } from '@/services/network';
import { getNetworkConfig } from '@/services/network/config';
import {
  getOfflineCounters,
  resetOfflineGate,
} from '@/services/network/offline';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { AppLockSignal } from '@/services/secure/appLockState';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  registerFreshAuthPrompter,
  withFreshAuth,
} from '@/services/secure/freshAuth';
import {
  approveProposal,
  proposeToGroup,
  retryProposal,
} from '@/services/messaging/groups/approve';
import { TransactionTracker } from '@/services/security/transactionTracker';
import { runWipeResets } from '@/services/wipe/gate';
import { AccountType, type Wallet } from '@/types/wallet';
import {
  TransactionExpiredError,
  TransactionMaybeSubmittedError,
  TransactionPendingError,
  TransactionRejectedError,
} from '@/types/network';
import messaging from '@/services/messaging';
import * as sendReads from '@/services/messaging/groups/sendReads';
import {
  decodePayment,
  indexedPayment,
} from '@/services/messaging/__tests__/signedPayment';
import { KEY_REGISTRATION_PREFIX_V3 } from '@/services/messaging/chatKeyRecords';
import { deriveChatKey } from '@/services/messaging/chatKeys';
import {
  recordConfirmedRegistration,
  createKeyRegistrationNote,
} from '@/services/messaging/keyRegistry';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { MessageFeeChangedError } from '@/services/messaging/types';
import { encodeNote } from '@/services/messaging/groups/codec';
import { seal } from '@/services/messaging/groups/groupKeys';
import {
  keyToSendUnder,
  sealMessage,
} from '@/services/messaging/groups/sendKey';
import {
  clearGroupSession,
  groupSession,
} from '@/services/messaging/groups/session';
import {
  readAccountGroups,
  readBlocked,
  saveBlocked,
  updateAccountGroups,
} from '@/services/messaging/groups/storage';
import {
  acceptCreate,
  acceptKeyUpdate,
} from '@/services/messaging/groups/trust';
import {
  GroupKeyPendingError,
  GroupMemberUncheckedError,
} from '@/services/messaging/groups/types';
import { useWalletStore } from '../walletStore';
import { useFriendsStore } from '../friendsStore';
import {
  useGroupsStore,
  useGroupRows,
  useGroupThread,
  useGroupInfo,
  useGroupInvites,
  useUnknownInviteCount,
  useGroupUnreadCount,
} from '../groupsStore';
import {
  bodies,
  carried,
  pay,
  signatures,
} from '@/services/messaging/groups/__tests__/proposalFixtures';

const useGroupBadgeCount = () =>
  useGroupUnreadCount() + useGroupInvites('known').length;

jest.setTimeout(30000);
const state = useGroupsStore.getState;
const derive = (owner: typeof a) =>
  deriveChatKey(owner.sk.slice(0, 32), 'ed25519', owner.addr);
const roster = {
  ...list,
  members: [a, b, c].map((owner) => ({
    account: owner.addr,
    signer: owner.addr,
    chatKey: derive(owner).publicKey,
  })),
};
const ring = {
  accountAddress: b.addr,
  current: derive(b),
  previous: [],
  complete: true,
  revoked: false,
};
const { group } = creation(roster);
const thread = () => state().groups[group];
const start = () => state().startInbox(b.addr);
const send = (fee = 1000n) => state().send(group, text, fee);
const network = getNetworkConfig(messagingNetworkId());
const params = {
  flatFee: false,
  fee: 0n,
  minFee: 1000n,
  firstValid: 30n,
  lastValid: 130n,
  genesisID: network.genesisId,
  genesisHash: algosdk.base64ToBytes(network.genesisHash),
};
const suggested = jest.fn();
const submit = jest.fn();
function publish(blob: Uint8Array) {
  const tx = decodePayment(indexedPayment(blob, 31 + rows.length, 7));
  chain.push(tx);
  rows.push(row(tx, rows.length + 1));
  return { txId: tx.id!, confirmed: true };
}
function wallet(active = b, owners = [a, b]) {
  const accounts = owners.map(({ addr }) => ({
    id: addr,
    address: addr,
    type: AccountType.STANDARD,
    backupVerified: true,
  }));
  const wallet = { accounts, activeAccountId: active.addr } as Wallet;
  disk.set('voi_wallet_metadata', JSON.stringify(wallet));
  useWalletStore.setState({ wallet });
}
function register(owner: typeof a) {
  const { addr } = owner;
  const chat = derive(owner);
  const v3 =
    KEY_REGISTRATION_PREFIX_V3 +
    Buffer.from(
      JSON.stringify({ pk: chat.pk, auth: addr, m: 'ed25519' })
    ).toString('base64');
  chain.push(
    payment(createKeyRegistrationNote(chat.publicKey), addr, addr, owner, 10),
    payment(v3, addr, addr, owner, 10, 3)
  );
  recordConfirmedRegistration(addr, chat.pk);
  AccountSecureStorage['privateKeyCache'].set(addr + '-biometric', {
    key: owner.sk.slice(),
    timestamp: Date.now(),
  });
}
function invite(sender = a, threshold = 2, members = roster.members) {
  const item = creation(
    { ...roster, threshold, members },
    undefined,
    sender.addr
  );
  chain.push(item.invite, item.candidate(sender));
  return item;
}
async function joined(signer = b) {
  const item = invite();
  const create = await acceptCreate({
    candidates: [item.candidate()],
    invite: item.invite,
    ring,
  });
  if (create.kind !== 'opened') throw Error('Bad fixture');
  const accept = payment(
    encodeNote({
      type: 4,
      keyId: create.keyId,
      sealed: seal(
        { type: 4, listHash: create.listHash },
        group,
        b.addr,
        key,
        nonce
      ),
    }),
    group,
    b.addr,
    signer,
    22
  );
  chain.push(accept);
  rows.push(row(accept, 1));
  return create;
}
function pause() {
  const entered = deferred(),
    resume = deferred();
  return {
    entered: entered.promise,
    resume: resume.resolve,
    async wait() {
      entered.resolve();
      await resume.promise;
    },
  };
}
function pauseGroup() {
  const hold = pause();
  const read = page.getMockImplementation()!;
  page.mockImplementation(async (...args) => {
    if (args[0] === group) await hold.wait();
    return read(...args);
  });
  return hold;
}
const searches = () =>
  search.mock.calls.filter(([q]) => q.prefix === 'voi-grp:v1:AwAA').length;
beforeAll(() => {
  getCrypto().getRandomBytes = async (n) => new Uint8Array(randomBytes(n));
});
beforeEach(() => {
  runWipeResets();
  AppLockSignal.setUnlocked(true);
  wallet();
  [a, b, c].forEach(register);
  const indexer = NetworkService.getInstance().getIndexerClient();
  suggested.mockReset().mockResolvedValue(params);
  submit.mockReset().mockImplementation(publish);
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    getLastRound: lastRound,
    getSuggestedParams: suggested,
    submitTransaction: submit,
    getAccountRekeyInfo: readSigner,
    getCurrentNetworkId: messagingNetworkId,
    getIndexerClient: () => ({
      ...indexer,
      makeHealthCheck: () => ({ do: async () => ({ round: 40n }) }),
    }),
  } as unknown as NetworkService);
});
afterEach(() => {
  clearGroupSession();
  messaging.clearKeyCache();
  resetOfflineGate();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('checks group cursors only on a pull to refresh', async () => {
  await joined();
  await start();
  await state().refresh();
  expect(newest).not.toHaveBeenCalled();
  await state().refresh({ recheck: true });
  expect(newest.mock.calls).toEqual([[group]]);
  expect(searches()).toBe(3);
});

it('clears all readable state and zeroes keys during a sync, then reopens saved messages', async () => {
  const create = await joined();
  rows.push(row(message(create), 2));
  await start();
  const live = groupSession(await messaging.getKeyRing(b.addr)).get(group)!;
  const secret = live.create.groupKey;
  expect(secret.some(Boolean)).toBe(true);
  expect(thread().messages[0].text).toBe(text);
  expect(thread().name).toBe(list.name);
  const hold = pauseGroup();
  const work = state().refresh();
  await hold.entered;
  AppLockSignal.setUnlocked(false);
  clearGroupSession();
  expect(secret.every((x) => !x)).toBe(true);
  expect(JSON.stringify(state())).not.toContain(text);
  expect(JSON.stringify(state())).not.toContain(list.name);
  AppLockSignal.setUnlocked(true);
  hold.resume();
  await work;
  expect(state().account).toBeNull();
  expect(state().groups).toEqual({});
  await start();
  expect(thread().messages[0].text).toBe(text);
  expect([...disk.values()].join('')).not.toContain(text);
});

it('uses the active sender and a separate read position for each wallet account', async () => {
  const create = await joined();
  await start();
  wallet(a);
  await state().startInbox(a.addr);
  const own = sealMessage(
    keyToSendUnder(create, authMap)!,
    b.addr,
    'from B',
    nonce
  );
  rows.push(
    row(payment(own, group, b.addr, b, 24, 3), 2),
    row(message(create), 3)
  );
  await state().refresh();
  expect(thread().messages.map((m) => m.direction)).toEqual([
    'sent',
    'received',
  ]);
  expect(thread().unreadCount).toBe(1);
  await state().markRead(group);
  wallet();
  await start();
  expect(thread().unreadCount).toBe(1);
  expect(thread().messages.map((m) => m.direction)).toEqual([
    'received',
    'sent',
  ]);
  await state().hide(group);
  await state().setMuted(group, true);
  const view = await renderHook(() => useGroupBadgeCount());
  expect(view.result.current).toBe(1);
  await view.unmount();
  wallet(a);
  await state().startInbox(a.addr);
  expect(thread()).toMatchObject({
    unreadCount: 0,
    hidden: false,
    muted: false,
  });
  rows.push(
    row(
      payment(
        sealMessage(
          keyToSendUnder(create, authMap)!,
          b.addr,
          'later',
          bytes(9, 24)
        ),
        group,
        b.addr,
        b,
        24,
        4
      ),
      4
    )
  );
  await state().refresh();
  expect(thread().unreadCount).toBe(1);
});

it('rebuilds a new phone from a verified accept without counting its history', async () => {
  const create = await joined();
  rows.push(row(message(create), 2));
  await start();
  expect(thread()).toMatchObject({
    unreadCount: 0,
    createdAt: create.note.time,
    latestActivity: 123000,
    threshold: 2,
  });
  expect(thread().joins.map((j) => j.sender)).toEqual([b.addr]);
  expect(thread().members?.[0]).toEqual({ account: a.addr, signer: a.addr });
  expect((await readAccountGroups(b.addr)).groups[group].readTo).toEqual({
    round: 24,
    intra: 2,
  });
});
it('leaves a forged accept as an invite', async () => {
  await joined(outsider);
  await start();
  expect(thread()).toBeUndefined();
  expect(state().invites[group].name).toBe(list.name);
});
it('drops a sync across a switch and keeps the new account loading until its own read finishes', async () => {
  await joined();
  const old = pauseGroup();
  const work = start();
  await old.entered;
  wallet(a);
  const next = pause();
  readSigner.mockImplementationOnce(async () => {
    await next.wait();
    return { isRekeyed: false };
  });
  const current = state().startInbox(a.addr);
  await next.entered;
  old.resume();
  await work;
  expect(state()).toMatchObject({
    account: a.addr,
    isLoading: true,
    groups: {},
    lastError: null,
  });
  next.resume();
  await current;
  expect(thread().name).toBe(list.name);
});
it('never hands a late ring to discovery even on a switch away and back', async () => {
  await joined();
  const hold = pause();
  const read = search.getMockImplementation()!;
  search.mockImplementationOnce(async (q) => {
    await hold.wait();
    return read(q);
  });
  const work = start();
  await hold.entered;
  wallet(a);
  wallet();
  hold.resume();
  await work;
  expect(searches()).toBe(0);
  expect(
    groupSession(await messaging.getKeyRing(b.addr)).get(group)
  ).toBeUndefined();
  wallet(a);
  await start();
  expect(searches()).toBe(0);
});

it('opens an ignored invite after the unknown invite sync failed', async () => {
  const { group: unknownGroup } = invite(c, 1);
  await start();
  expect(state().invites[unknownGroup].section).toBe('unknown');
  expect(state().invites[unknownGroup].name).toBeUndefined();

  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.address === unknownGroup) throw Error('offline');
    return read(q);
  });
  await expect(state().openInvite(unknownGroup)).resolves.toMatchObject({
    kind: 'retry',
  });
  expect(search.mock.calls.some(([q]) => q.address === unknownGroup)).toBe(
    true
  );
  await state().ignore(unknownGroup);
  search.mockImplementation(read);

  await expect(state().openInvite(unknownGroup)).resolves.toMatchObject({
    kind: 'allowed',
  });
  expect(state().invites[unknownGroup]).toMatchObject({
    section: 'ignored',
    name: list.name,
  });
});

it('separates friends, own accounts and unopened invites and never fetches a blocked group', async () => {
  const friend = invite(c, 1);
  const unknown = invite(outsider, 2, [
    ...roster.members,
    {
      account: outsider.addr,
      signer: outsider.addr,
      chatKey: derive(outsider).publicKey,
    },
  ]);
  invite();
  useFriendsStore.setState({
    friends: [
      {
        address: c.addr,
        id: '1',
        envoiName: 'friend',
        addedAt: 0,
        isFavorite: false,
        profileLastUpdated: 0,
      },
    ],
  });
  await start();
  const queried = (address: string) =>
    search.mock.calls.some(([q]) => q.address === address);
  expect(queried(unknown.group)).toBe(false);
  expect(state().invites[unknown.group].name).toBeUndefined();
  expect(state().invites[friend.group].name).toBe(list.name);
  const view = await renderHook(() => ({
    known: useGroupInvites('known'),
    count: useUnknownInviteCount(),
    badge: useGroupBadgeCount(),
  }));
  expect(view.result.current.known).toHaveLength(2);
  expect(view.result.current).toMatchObject({ count: 1, badge: 2 });
  await view.unmount();
  await state().openUnknownInvites();
  expect(state().invites[unknown.group].name).toBe(list.name);
  await state().ignore(group);
  clearGroupSession();
  await saveBlocked([c.addr]);
  search.mockClear();
  await start();
  expect(queried(friend.group)).toBe(false);
  expect(state().invites[friend.group]).toBeUndefined();
  expect(state().invites[group].section).toBe('ignored');
  expect((await state().openInvite(group))?.kind).toBe('allowed');
  await state().unignore(group);
  await state().unblock(c.addr);
  await state().refresh();
  expect(state().invites[group].section).toBe('known');
  expect(state().invites[friend.group].name).toBe(list.name);
});
it('limits each section to its newest twenty invites', async () => {
  await updateAccountGroups(b.addr, (data) => {
    data.discovered = true;
    for (let i = 1; i <= 63; i++) {
      data.groups[algosdk.encodeAddress(bytes(i))] = {
        state: i > 42 ? 'ignored' : 'invited',
        creator: i <= 21 ? a.addr : c.addr,
        createRound: i,
      };
    }
  });
  await start();
  const view = await renderHook(() => [
    useGroupInvites('known'),
    useGroupInvites('unknown'),
    useGroupInvites('ignored'),
  ]);
  for (const section of view.result.current) expect(section).toHaveLength(20);
  expect(state().moreInvites).toEqual({
    known: true,
    unknown: true,
    ignored: true,
  });
  expect(view.result.current[0][0].group).toBe(
    algosdk.encodeAddress(bytes(21))
  );
  await view.unmount();
});
it('distinguishes a missing key from a failed read, without inventing rows for failed searches', async () => {
  const closed = invite(a, 1, list.members);
  invite();
  const missing = invite(a, 3);
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.address === group || q.address === missing.group)
      throw Error('offline');
    return read(q);
  });
  await updateAccountGroups(b.addr, (data) => {
    data.groups[group] = { state: 'invited', creator: a.addr, createRound: 20 };
  });
  await start();
  expect(state().invites[closed.group]).toMatchObject({
    cannotOpen: true,
    failed: false,
  });
  expect(state().invites[group]).toMatchObject({ failed: true });
  expect(state().invites[missing.group]).toBeUndefined();
});
it('shows a completed group while a peer loads and retains a failed joined row', async () => {
  await joined();
  const other = invite(b, 1);
  const bad = outsider.addr;
  await updateAccountGroups(b.addr, (data) => {
    data.groups[bad] = { creator: a.addr, createRound: 20, state: 'joined' };
  });
  const hold = pauseGroup();
  const ready = deferred();
  const stop = useGroupsStore.subscribe((s) => {
    if (s.groups[other.group]?.name) ready.resolve();
  });
  const work = start();
  await hold.entered;
  await ready.promise;
  stop();
  expect(state().isLoading).toBe(true);
  hold.resume();
  await work;
  expect(state().groups[bad].failed).toBe(true);
  expect(thread().name).toBe(list.name);
});

it('skips locked and offline polls before asking for keys', async () => {
  AppLockSignal.setUnlocked(false);
  await start();
  expect(readSigner).not.toHaveBeenCalled();
  AppLockSignal.setUnlocked(true);
  jest.spyOn(connectivity, 'getState').mockResolvedValue({
    type: 'none',
    isConnected: false,
    isInternetReachable: false,
  });
  resetOfflineGate();
  await connectivity.getState();
  const { getReachability } = await import('@/services/network/offline');
  getReachability();
  await Promise.resolve();
  await start();
  expect(
    getOfflineCounters().offlineSkipsByScope['groups-poll']
  ).toBeGreaterThan(0);
  expect(readSigner).not.toHaveBeenCalled();
  expect(page).not.toHaveBeenCalled();
});
it('polls only the focused thread every ten seconds and the inbox every thirty, once each', async () => {
  jest.useFakeTimers();
  const create = await joined();
  await Promise.all([start(), start()]);
  expect(searches()).toBe(1);
  state().stopInbox();
  state().stopInbox();
  rows.push(row(message(create), 2));
  await Promise.all([state().openGroup(group), state().openGroup(group)]);
  expect(thread().unreadCount).toBe(0);
  expect((await readAccountGroups(b.addr)).groups[group].readTo?.round).toBe(
    24
  );
  page.mockClear();
  await jest.advanceTimersByTimeAsync(20000);
  expect(page.mock.calls.map(([r]) => r)).toEqual([group, group]);
  state().closeGroup(group);
  state().closeGroup(group);
  await start();
  page.mockClear();
  await jest.advanceTimersByTimeAsync(29999);
  expect(page).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(page.mock.calls.map(([r]) => r)).toContain(group);
});
it.each(['wipe', 'lock', 'switch'])(
  'stops timers and drops all state on %s',
  async (action) => {
    jest.useFakeTimers();
    await joined();
    await start();
    await state().openGroup(group);
    expect(thread().name).toBe(list.name);
    if (action === 'wipe') runWipeResets();
    else if (action === 'lock') clearGroupSession();
    else wallet(a);
    expect(state().account).toBeNull();
    expect(JSON.stringify(state())).not.toContain(list.name);
    page.mockClear();
    await jest.advanceTimersByTimeAsync(60000);
    expect(page).not.toHaveBeenCalled();
  }
);

it('backs off only discovery, keeps the invite cursor still and finds arrivals after the wait', async () => {
  jest.useFakeTimers();
  const create = await joined();
  await start();
  state().stopInbox();
  const read = search.getMockImplementation()!;
  search.mockClear().mockImplementation(async (q) => {
    if (q.prefix === 'voi-grp:v1:AwAA') throw Error('offline');
    return read(q);
  });
  await state().refresh();
  const later = invite(a, 1);
  rows.push(row(later.invite, 2), row(message(create), 3));
  const poll = async () => {
    await start();
    state().stopInbox();
  };
  await poll();
  await poll();
  expect(searches()).toBe(1);
  expect(thread()).toMatchObject({ failed: false, unreadCount: 1 });
  expect(await readAccountGroups(b.addr)).toMatchObject({
    discovered: false,
    invites: { id: null },
  });
  jest.advanceTimersByTime(60000);
  await poll();
  expect(searches()).toBe(2);
  jest.advanceTimersByTime(60000);
  await poll();
  expect(searches()).toBe(2);
  await state().refresh();
  expect(searches()).toBe(3);
  search.mockImplementation(read);
  await state().openUnknownInvites();
  expect(searches()).toBe(4);
  expect(state().invites[later.group].name).toBe(list.name);
});
it('does not delay an incremental invite read after a cut search', async () => {
  const item = invite();
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) =>
    q.prefix === 'voi-grp:v1:AwAA'
      ? {
          transactions: Array(200).fill(item.invite),
          nextToken: String(Number(q.next ?? 0) + 1),
        }
      : read(q)
  );
  await start();
  expect(searches()).toBe(50);
  expect(state().invites[group].name).toBe(list.name);
  state().stopInbox();
  const later = invite(a, 1);
  rows.push(row(later.invite, 1));
  search.mockImplementation(read);
  await start();
  expect(state().invites[later.group].name).toBe(list.name);
});
it('keeps local edits across an overlapping sync and serializes blocked list replacements', async () => {
  const create = await joined();
  const other = invite(a, 1);
  await start();
  rows.push(row(message(create), 2));
  await state().refresh();
  expect(thread().unreadCount).toBe(1);
  const hold = pauseGroup();
  const work = state().refresh();
  await hold.entered;
  await Promise.all([
    state().markRead(group),
    state().hide(group),
    state().setMuted(group, true),
    state().ignore(other.group),
    state().block(c.addr),
    state().block(outsider.addr),
  ]);
  hold.resume();
  await work;
  expect(thread()).toMatchObject({ unreadCount: 0, hidden: true, muted: true });
  expect(state().invites[other.group].section).toBe('ignored');
  expect(state().blocked).toEqual([c.addr, outsider.addr]);
  expect(await readBlocked()).toEqual(state().blocked);
  expect((await readAccountGroups(b.addr)).groups[group]).toMatchObject({
    readTo: { round: 24, intra: 2 },
    hidden: true,
    muted: true,
  });
  await state().block(a.addr);
  expect(thread().name).toBe(list.name);
  expect(state().invites[other.group]).toBeUndefined();
  await state().unhide(group);
  await state().setMuted(group, false);
  expect(thread()).toMatchObject({ hidden: false, muted: false });
});
it('replaces unreadable notes with text once the missing update arrives, then drops evicted history', async () => {
  const create = await joined();
  const change = update(create).txn();
  const opened = await acceptKeyUpdate(change, create, ring, auth);
  if (opened.kind !== 'opened') throw Error('Bad fixture');
  rows.push(row(message(opened), 2), row(payment('voi-grp:v2:AAAA', group), 3));
  await start();
  expect(thread().unreadable).toHaveLength(1);
  expect(thread().messages).toHaveLength(0);
  chain.push(change);
  rows.push(row(change, 4));
  await state().refresh();
  expect(thread().unknown).toBe(true);
  expect(thread().unreadable).toHaveLength(0);
  expect(thread().messages.map((m) => m.text)).toEqual([text]);
  expect(thread().keyChanges).toMatchObject([
    { sender: a.addr, txId: change.id },
  ]);
  const future = row(payment('voi-grp:v2:AAAA', group, a.addr, a, 30), 5);
  for (let i = 0; i < 1000; i++)
    rows.push({ ...future, txid: 'future' + i, id: i + 5 });
  await state().refresh();
  expect(thread().olderDropped).toBe(true);
  expect(thread().messages).toHaveLength(0);
  expect(thread().joins).toHaveLength(0);
});

it('keeps hook references stable and hides every value after a switch', async () => {
  await joined();
  invite(a, 1);
  await start();
  const view = await renderHook(() => ({
    rows: useGroupRows(),
    hidden: useGroupRows(true),
    invites: useGroupInvites('known'),
    info: useGroupInfo(group),
    thread: useGroupThread(group),
    badge: useGroupBadgeCount(),
  }));
  const first = view.result.current;
  expect(first.badge).toBe(1);
  expect(first.rows).toHaveLength(1);
  expect(first.info?.name).toBe(list.name);
  await view.rerender({});
  for (const k of Object.keys(first) as (keyof typeof first)[])
    expect(view.result.current[k]).toBe(first[k]);
  await act(async () => wallet(a));
  expect(view.result.current).toEqual({
    rows: [],
    hidden: [],
    invites: [],
    info: null,
    thread: null,
    badge: 0,
  });
  await view.unmount();
});

describe('joining', () => {
  beforeEach(async () => {
    invite();
    await start();
  });
  it('passes a refusal through and moves a confirmed join into the inbox', async () => {
    await expect(state().join(group, 1n)).rejects.toBeInstanceOf(
      MessageFeeChangedError
    );
    expect(thread()).toBeUndefined();
    await expect(state().join(group, 1000n)).resolves.toMatchObject({
      confirmed: true,
    });
    expect(state().invites[group]).toBeUndefined();
    expect(thread().name).toBe(list.name);
  });
  it('waits on either pending result and settles on a later poll', async () => {
    submit.mockImplementationOnce((blob: Uint8Array) => ({
      txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
      confirmed: false,
    }));
    await expect(state().join(group, 1000n)).resolves.toMatchObject({
      confirmed: false,
    });
    expect(state().invites[group].waiting).toBe(true);
    await expect(state().join(group, 1000n)).resolves.toMatchObject({
      confirmed: false,
    });
    expect(state().invites[group].waiting).toBe(true);
    state().stopInbox();
    await start();
    publish(submit.mock.calls[0][0]);
    state().stopInbox();
    await start();
    expect(thread().name).toBe(list.name);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe('sending', () => {
  beforeEach(async () => {
    await joined();
    await start();
  });
  it.each([true, false])(
    'keeps a payment (confirmed %s) by ID until the chain copy appears',
    async (confirmed) => {
      submit.mockImplementationOnce((blob: Uint8Array) => ({
        ...publish(blob),
        confirmed,
      }));
      const result = send();
      expect(thread().outgoing).toMatchObject([{ text, status: 'pending' }]);
      const { txId } = await result;
      expect(thread().outgoing).toMatchObject([
        { txId, status: confirmed ? 'confirmed' : 'pending' },
      ]);
      await state().refresh();
      expect(thread().outgoing).toEqual([]);
      expect(thread().messages.map((m) => m.txId)).toEqual([txId]);
    }
  );
  it('shows one copy even when the chain beats the return from submit', async () => {
    const hold = pause();
    submit.mockImplementationOnce(async (blob: Uint8Array) => {
      const result = publish(blob);
      await hold.wait();
      return result;
    });
    const work = send();
    await hold.entered;
    await state().refresh();
    expect(thread().messages.map((m) => m.text)).toEqual([text]);
    expect(thread().outgoing).toEqual([]);
    hold.resume();
    await work;
    expect(thread().outgoing).toEqual([]);
  });
  it('keeps a failed draft and retries only once at the new price', async () => {
    await expect(send(1n)).rejects.toBeInstanceOf(MessageFeeChangedError);
    const [draft] = thread().outgoing;
    expect(draft).toMatchObject({ text, status: 'failed' });
    const quote = await state().quote(group);
    expect(quote.total).toBe(1000n);
    const work = state().retry(group, draft.id, quote.total);
    await expect(state().retry(group, draft.id, quote.total)).rejects.toThrow();
    await work;
    expect(submit).toHaveBeenCalledTimes(1);
    expect(thread().outgoing).toMatchObject([{ status: 'confirmed' }]);
  });
  it('serializes sends in one group', async () => {
    const hold = pause();
    submit.mockImplementationOnce(async (blob: Uint8Array) => {
      await hold.wait();
      return publish(blob);
    });
    const first = send(),
      second = state().send(group, 'second', 1000n);
    await hold.entered;
    expect(thread().outgoing).toHaveLength(2);
    expect(submit).toHaveBeenCalledTimes(1);
    hold.resume();
    await Promise.all([first, second]);
    await state().refresh();
    expect(thread().messages.map((m) => m.text)).toEqual([text, 'second']);
  });
  it('passes on the fee error that says the key update was paid and shows who was left out', async () => {
    readSigner.mockImplementation(async (address: string) =>
      address === c.addr
        ? { isRekeyed: true, authAddress: outsider.addr }
        : { isRekeyed: false }
    );
    submit.mockImplementationOnce((blob: Uint8Array) => {
      suggested.mockResolvedValue({ ...params, minFee: 1200n });
      return publish(blob);
    });
    const work = send(2000n);
    await expect(work).rejects.toBeInstanceOf(MessageFeeChangedError);
    await expect(work).rejects.toThrow(/group key was updated/);
    await state().refresh();
    expect((await state().quote(group)).leftOut).toEqual([c.addr]);
    expect(thread().keyChanges).toMatchObject([{ sender: b.addr }]);
    expect(thread().outgoing[0].status).toBe('failed');
  });
  it('passes through a pending key update without sending a message', async () => {
    readSigner.mockImplementation(async (address: string) =>
      address === c.addr
        ? { isRekeyed: true, authAddress: outsider.addr }
        : { isRekeyed: false }
    );
    submit.mockImplementationOnce((blob: Uint8Array) => ({
      txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
      confirmed: false,
    }));
    await expect(send(2000n)).rejects.toBeInstanceOf(GroupKeyPendingError);
    expect(thread().outgoing[0].status).toBe('failed');
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it('passes through a member check that cannot be verified here', async () => {
    const tx = chain.find(
      (t) =>
        t.sender === c.addr &&
        new TextDecoder().decode(t.note).startsWith(KEY_REGISTRATION_PREFIX_V3)
    )!;
    tx.signature!.sig = undefined;
    await expect(send()).rejects.toBeInstanceOf(GroupMemberUncheckedError);
    expect(submit).not.toHaveBeenCalled();
  });
  it('ages a possibly submitted message after ten minutes, with no retry', async () => {
    jest.useFakeTimers();
    submit.mockRejectedValueOnce(new TransactionMaybeSubmittedError());
    await expect(send()).rejects.toThrow();
    const [draft] = thread().outgoing;
    expect(draft).toMatchObject({
      status: 'unsettled',
      txId: expect.any(String),
    });
    await expect(state().retry(group, draft.id, 1000n)).rejects.toThrow();
    state().stopInbox();
    jest.advanceTimersByTime(599999);
    expect(thread().outgoing).toHaveLength(1);
    jest.advanceTimersByTime(2);
    expect(thread().outgoing).toEqual([]);
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it('keeps a wrapped pending transaction ID for reconciliation', async () => {
    submit.mockImplementationOnce((blob: Uint8Array) => {
      throw new TransactionPendingError(publish(blob).txId);
    });
    await expect(send()).rejects.toThrow();
    expect(thread().outgoing).toMatchObject([
      { status: 'unsettled', txId: chain.at(-1)!.id },
    ]);
    await state().refresh();
    expect(thread().outgoing).toEqual([]);
    expect(thread().messages).toHaveLength(1);
  });
  it('offers no retry when the app fails after a message was submitted', async () => {
    jest
      .spyOn(TransactionTracker, 'recordTransaction')
      .mockRejectedValueOnce(Error('disk full'));
    await expect(send()).rejects.toThrow();
    const [draft] = thread().outgoing;
    expect(draft).toMatchObject({
      status: 'unsettled',
      txId: chain.at(-1)!.id,
    });
    await expect(state().retry(group, draft.id, 1000n)).rejects.toThrow();
    await state().refresh();
    expect(thread().outgoing).toEqual([]);
    expect(thread().messages.map((m) => m.text)).toEqual([text]);
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it('offers a retry when the node refuses a message', async () => {
    submit.mockRejectedValueOnce(new TransactionRejectedError('', 'refused'));
    await expect(send()).rejects.toThrow();
    expect(thread().outgoing).toMatchObject([{ text, status: 'failed' }]);
  });
  it('forgets pending and queued drafts on lock and recovers only what landed', async () => {
    const hold = pause();
    submit.mockImplementationOnce(async (blob: Uint8Array) => {
      const result = publish(blob);
      await hold.wait();
      return result;
    });
    const work = send();
    await hold.entered;
    const queued = state()
      .send(group, 'queued draft', 1000n)
      .catch(() => undefined);
    AppLockSignal.setUnlocked(false);
    clearGroupSession();
    expect(JSON.stringify(state())).not.toMatch(
      /queued draft|Private test|Trip fund/
    );
    hold.resume();
    await expect(work).resolves.toMatchObject({ confirmed: true });
    await queued;
    expect(state().groups).toEqual({});
    AppLockSignal.setUnlocked(true);
    await start();
    expect(thread().messages.map((m) => m.text)).toEqual([text]);
    expect(thread().outgoing).toEqual([]);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

it.each(['create', 'accept'])(
  'refuses a planted signer as evidence of our own %s',
  async (kind) => {
    const members = roster.members.map((m) =>
      m.account === b.addr ? { ...m, signer: outsider.addr } : m
    );
    const own = kind === 'create';
    const item = creation(
      { ...roster, members },
      undefined,
      own ? b.addr : a.addr
    );
    const tx = item.candidate(own ? outsider : a);
    chain.push(tx);
    if (!own) {
      chain.push(item.invite);
      const create = await acceptCreate({
        candidates: [tx],
        invite: item.invite,
        ring,
      });
      if (create.kind !== 'opened') throw Error('Bad fixture');
      chain.push(
        payment(
          encodeNote({
            type: 4,
            keyId: create.keyId,
            sealed: seal(
              { type: 4, listHash: create.listHash },
              item.group,
              b.addr,
              key,
              nonce
            ),
          }),
          item.group,
          b.addr,
          outsider,
          22
        )
      );
    }
    await start();
    expect(state().groups[item.group]).toBeUndefined();
    expect(state().invites[item.group].name).toBe(list.name);
  }
);
it('recognizes a verified accept made before a later rekey', async () => {
  await joined();
  chain.push(payment('rekey', b.addr, b.addr, b, 28, 1, a.addr));
  readSigner.mockImplementation(async (address: string) =>
    address === b.addr
      ? { isRekeyed: true, authAddress: a.addr }
      : { isRekeyed: false }
  );
  await start();
  expect(thread().name).toBe(list.name);
});

it('opens a saved ignored invite without fetching other unknown invitations', async () => {
  invite();
  const unknown = invite(c, 1);
  await start();
  await state().ignore(group);
  clearGroupSession();
  await start();
  search.mockClear();
  expect(await state().openInvite(group)).toMatchObject({
    kind: 'allowed',
    fee: 1000n,
  });
  expect(search.mock.calls.some(([q]) => q.address === unknown.group)).toBe(
    false
  );
  expect(state().invites[unknown.group].name).toBeUndefined();
});

it('shows saved joined groups as failed if the key ring cannot be read', async () => {
  await joined();
  await start();
  clearGroupSession();
  messaging.clearKeyCache();
  readSigner.mockRejectedValueOnce(Error('offline'));
  await start();
  expect(thread()).toMatchObject({ loading: false, failed: true });
  expect(state().lastError).toBeTruthy();
});

it('settles a pending join from the ignored list on a later sync', async () => {
  invite();
  await start();
  await state().ignore(group);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    ...publish(blob),
    confirmed: false,
  }));
  await state().join(group, 1000n);
  expect(state().invites[group].waiting).toBe(true);
  await state().refresh();
  expect(thread()?.name).toBe(list.name);
  expect(state().invites[group]).toBeUndefined();
});

it('stops waiting for an expired join that never landed', async () => {
  const indexer = NetworkService.getInstance().getIndexerClient();
  Object.assign(NetworkService.getInstance(), {
    getIndexerClient: () => ({
      ...indexer,
      makeHealthCheck: () => ({ do: health }),
    }),
  });
  invite();
  await start();
  await state().ignore(group);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
    confirmed: false,
  }));
  await state().join(group, 1000n);
  expect(state().invites[group].waiting).toBe(true);
  const { lastValid } = algosdk.decodeSignedTransaction(
    submit.mock.calls[0][0]
  ).txn;
  const missing = { response: { status: 404 } };

  health.mockResolvedValue({ round: lastValid + 1n });
  lookupTransaction.mockRejectedValue(Error('offline'));
  await state().refresh();
  expect(state().invites[group].waiting).toBe(true);

  health.mockResolvedValue({ round: lastValid });
  lookupTransaction.mockRejectedValue(missing);
  await state().refresh();
  expect(state().invites[group].waiting).toBe(true);

  health.mockResolvedValue({ round: lastValid + 1n });
  await state().refresh();
  expect(state().invites[group].waiting).toBe(false);
});

it('keeps a thread tick from starving the inbox when their timers coincide', async () => {
  jest.useFakeTimers();
  await joined();
  await start();
  state().stopInbox();
  const hold = pauseGroup();
  const polling = state().openGroup(group);
  await hold.entered;
  const inbox = start();
  page.mockClear();
  hold.resume();
  await Promise.all([polling, inbox]);
  expect(page.mock.calls.some(([receiver]) => receiver === b.addr)).toBe(true);
});

it('does not wait for a slow inbox peer before marking a focused group read', async () => {
  const create = await joined();
  const other = invite(b, 1);
  await start();
  await state().openGroup(group);
  rows.push(row(message(create), 2));
  const hold = pause();
  const read = page.getMockImplementation()!;
  page.mockImplementation(async (...args) => {
    if (args[0] === other.group) await hold.wait();
    return read(...args);
  });
  const shown = deferred();
  const unsubscribe = useGroupsStore.subscribe((s) => {
    if (s.groups[group]?.messages.length) shown.resolve();
  });
  const refresh = state().refresh();
  await Promise.all([hold.entered, shown.promise]);
  unsubscribe();
  const unread = thread().unreadCount;
  hold.resume();
  await refresh;
  expect(unread).toBe(0);
});

it('waits when a join submission has an unsettled outcome', async () => {
  invite();
  await start();
  submit.mockImplementationOnce((blob: Uint8Array) => {
    throw new TransactionPendingError(publish(blob).txId);
  });
  await expect(state().join(group, 1000n)).resolves.toMatchObject({
    confirmed: false,
  });
  expect(state().invites[group].waiting).toBe(true);
  await state().refresh();
  expect(thread().name).toBe(list.name);
  expect(submit).toHaveBeenCalledTimes(1);
});

it('does not clear a failed invite while discovery is deferred', async () => {
  invite();
  await start();
  clearGroupSession();
  disk.delete('@messages/groups/group/' + group);
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.address === group) throw Error('offline');
    return read(q);
  });
  await state().refresh();
  expect(state().invites[group].failed).toBe(true);
  await start();
  expect(state().invites[group].failed).toBe(true);
});

it('keeps a hide and a block made while a sync reads the saved state', async () => {
  await joined();
  const other = invite(a, 1);
  await start();
  expect(state().moreInvites.known).toBe(false);
  const hold = pause();
  const read = AsyncStorage.getItem;
  jest.spyOn(AsyncStorage, 'getItem').mockImplementationOnce(async (path) => {
    const value = await read(path);
    await hold.wait();
    return value;
  });
  const slow = pauseGroup();
  const work = state().refresh();
  await hold.entered;
  await state().hide(group);
  await state().block(a.addr);
  hold.resume();
  await slow.entered;
  expect(thread().hidden).toBe(true);
  expect(state().blocked).toEqual([a.addr]);
  expect(state().invites[other.group]).toBeUndefined();
  slow.resume();
  await work;
  expect(thread().hidden).toBe(true);
});

it('restores a blocked invite on unblock without another network poll', async () => {
  invite();
  await start();
  await state().block(a.addr);
  expect(state().invites[group]).toBeUndefined();
  await state().unblock(a.addr);
  expect(state().invites[group]?.section).toBe('known');
});

it('counts only incoming proposals and polls faster until the last open window ends', async () => {
  jest.useFakeTimers();
  const create = await joined();
  await start();
  state().stopInbox();
  const [proposal, , , withdraw] = bodies();
  const other = bodies([pay({ amount: 4 })], b)[0];
  const tx = carried(create, withdraw);
  chain.push(tx);
  rows.push(
    row(carried(create, proposal), 2),
    row(carried(create, other, b), 3),
    row(tx, 4)
  );
  await state().refresh();
  expect(thread().unreadCount).toBe(1);
  expect(thread().proposals).toHaveLength(2);
  await state().openGroup(group);
  expect(thread().unreadCount).toBe(0);
  page.mockClear();
  lastRound.mockResolvedValue(1021n);
  await jest.advanceTimersByTimeAsync(4000);
  expect(page).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(9999);
  expect(page).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(page).toHaveBeenCalledTimes(2);
});

it.each(['unconfirmed'])(
  'resubmits identical signed bytes after a pool error when the proposal note was %s',
  async () => {
    jest.useFakeTimers();
    lastRound.mockResolvedValue(40n);
    const lookup = jest.fn(() => ({
      do: async () => ({ poolError: 'rejected' }),
    }));
    Object.assign(NetworkService.getInstance(), {
      getAlgodClient: () => ({ pendingTransactionInformation: lookup }),
    });
    await joined();
    await start();
    const txns = [pay()];
    const input = {
      account: b.addr,
      group,
      maxFee: 10000n,
      id: txns[0].txID(),
    };
    const sign = jest
      .spyOn(SecureKeyManager, 'signGroupApproval')
      .mockResolvedValue(signatures(txns, b));
    const carrier = jest.spyOn(SecureKeyManager, 'signTransaction');
    const unregister = registerFreshAuthPrompter(async () => true);
    submit.mockImplementationOnce((blob: Uint8Array) => ({
      txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
      confirmed: false,
    }));
    try {
      await withFreshAuth('propose_group_payment', (cap) =>
        proposeToGroup(
          {
            ...input,
            txns,
            window: 1,
            description: 'Trip fare',
          },
          cap
        )
      );
      await jest.advanceTimersByTimeAsync(0);
      expect(submit).toHaveBeenCalledTimes(1);
      expect(thread().localProposals[0]?.status).toBe('posting');
      await state().refresh();
      expect(thread().localProposals[0]?.status).toBe('failed');
      expect(lookup).toHaveBeenCalledWith(
        algosdk.decodeSignedTransaction(submit.mock.calls[0][0]).txn.txID()
      );
      await retryProposal(input);
      expect(submit).toHaveBeenCalledTimes(2);
      expect(submit.mock.calls[1][0]).toEqual(submit.mock.calls[0][0]);
      expect(sign).toHaveBeenCalledTimes(1);
      expect(carrier).toHaveBeenCalledTimes(1);
      await state().refresh();
      expect(thread().proposals[0].view.id).toBe(input.id);
    } finally {
      unregister();
    }
  }
);

it('signs a new proposal note on retry after the unconfirmed note expires', async () => {
  jest.useFakeTimers();
  lastRound.mockResolvedValue(40n);
  const lookup = jest.fn(() => ({
    do: async () => {
      throw { response: { status: 404 } };
    },
  }));
  Object.assign(NetworkService.getInstance(), {
    getAlgodClient: () => ({ pendingTransactionInformation: lookup }),
  });
  await joined();
  await start();
  const txns = [pay()];
  const input = {
    account: b.addr,
    group,
    maxFee: 10000n,
    id: txns[0].txID(),
  };
  const sign = jest
    .spyOn(SecureKeyManager, 'signGroupApproval')
    .mockResolvedValue(signatures(txns, b));
  const carrier = jest.spyOn(SecureKeyManager, 'signTransaction');
  const unregister = registerFreshAuthPrompter(async () => true);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
    confirmed: false,
  }));
  try {
    await withFreshAuth('propose_group_payment', (cap) =>
      proposeToGroup(
        { ...input, txns, window: 1, description: 'Trip fare' },
        cap
      )
    );
    await jest.advanceTimersByTimeAsync(0);
    const note = algosdk.decodeSignedTransaction(submit.mock.calls[0][0]).txn;
    expect(note.lastValid).toBeLessThan(txns[0].lastValid);
    lastRound.mockResolvedValue(note.lastValid + 1n);
    await state().refresh();
    expect(thread().localProposals[0]?.status).toBe('failed');
    await retryProposal(input);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][0]).not.toEqual(submit.mock.calls[0][0]);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(carrier).toHaveBeenCalledTimes(2);
  } finally {
    unregister();
  }
});

it('signs a new proposal note on retry once the next round is past the note after a pool error', async () => {
  jest.useFakeTimers();
  lastRound.mockResolvedValue(40n);
  const lookup = jest.fn(() => ({
    do: async () => ({ poolError: 'rejected' }),
  }));
  Object.assign(NetworkService.getInstance(), {
    getAlgodClient: () => ({ pendingTransactionInformation: lookup }),
  });
  await joined();
  await start();
  const txns = [pay()];
  const input = {
    account: b.addr,
    group,
    maxFee: 10000n,
    id: txns[0].txID(),
  };
  jest
    .spyOn(SecureKeyManager, 'signGroupApproval')
    .mockResolvedValue(signatures(txns, b));
  const carrier = jest.spyOn(SecureKeyManager, 'signTransaction');
  const unregister = registerFreshAuthPrompter(async () => true);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
    confirmed: false,
  }));
  try {
    await withFreshAuth('propose_group_payment', (cap) =>
      proposeToGroup(
        { ...input, txns, window: 1, description: 'Trip fare' },
        cap
      )
    );
    await jest.advanceTimersByTimeAsync(0);
    await state().refresh();
    expect(thread().localProposals[0]?.status).toBe('failed');
    const note = algosdk.decodeSignedTransaction(submit.mock.calls[0][0]).txn;
    // The node checks the next round, so the note is dead at its last valid round.
    lastRound.mockResolvedValue(note.lastValid);
    await retryProposal(input);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][0]).not.toEqual(submit.mock.calls[0][0]);
    expect(carrier).toHaveBeenCalledTimes(2);
  } finally {
    unregister();
  }
});

function proposeSetup() {
  const txns = [pay()];
  const input = {
    account: b.addr,
    group,
    maxFee: 10000n,
    id: txns[0].txID(),
  };
  jest
    .spyOn(SecureKeyManager, 'signGroupApproval')
    .mockResolvedValue(signatures(txns, b));
  const carrier = jest.spyOn(SecureKeyManager, 'signTransaction');
  const propose = () =>
    withFreshAuth('propose_group_payment', (cap) =>
      proposeToGroup(
        { ...input, txns, window: 1, description: 'Trip fare' },
        cap
      )
    );
  return { input, carrier, propose };
}

it('offers retry at once when the network refuses a handed-off proposal note and signs a new one', async () => {
  jest.useFakeTimers();
  lastRound.mockResolvedValue(40n);
  await joined();
  await start();
  const { input, carrier, propose } = proposeSetup();
  const unregister = registerFreshAuthPrompter(async () => true);
  submit.mockRejectedValueOnce(new TransactionRejectedError('', 'refused'));
  try {
    await propose();
    await jest.advanceTimersByTimeAsync(0);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(thread().localProposals[0]?.status).toBe('failed');
    await retryProposal(input);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][0]).not.toEqual(submit.mock.calls[0][0]);
    expect(carrier).toHaveBeenCalledTimes(2);
    await state().refresh();
    expect(thread().proposals[0].view.id).toBe(input.id);
  } finally {
    unregister();
  }
});

it('signs a new proposal note on retry after the group key changed', async () => {
  jest.useFakeTimers();
  lastRound.mockResolvedValue(40n);
  const lookup = jest.fn(() => ({
    do: async () => ({ poolError: 'rejected' }),
  }));
  Object.assign(NetworkService.getInstance(), {
    getAlgodClient: () => ({ pendingTransactionInformation: lookup }),
  });
  await joined();
  await start();
  const { input, carrier, propose } = proposeSetup();
  const unregister = registerFreshAuthPrompter(async () => true);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
    confirmed: false,
  }));
  try {
    await propose();
    await jest.advanceTimersByTimeAsync(0);
    await state().refresh();
    expect(thread().localProposals[0]?.status).toBe('failed');
    const real = sendReads.checkSend;
    jest
      .spyOn(sendReads, 'checkSend')
      .mockImplementationOnce(async (...args) => {
        const plan = await real(...args);
        return { ...plan, decision: { kind: 'update' } } as typeof plan;
      });
    await retryProposal(input);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(thread().localProposals[0]?.status).toBe('failed');
    await retryProposal(input);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][0]).not.toEqual(submit.mock.calls[0][0]);
    expect(carrier).toHaveBeenCalledTimes(2);
  } finally {
    unregister();
  }
});

it('offers Send approval again at once when the network refuses a handed-off approval', async () => {
  jest.useFakeTimers();
  lastRound.mockResolvedValue(40n);
  const create = await joined();
  rows.push(row(carried(create, bodies()[0]), 2));
  await start();
  const id = pay().txID();
  const sign = jest
    .spyOn(SecureKeyManager, 'signGroupApproval')
    .mockResolvedValue(signatures([pay()], b));
  const unregister = registerFreshAuthPrompter(async () => true);
  submit.mockRejectedValueOnce(new TransactionRejectedError('', 'refused'));
  try {
    await withFreshAuth('approve_group_payment', (cap) =>
      approveProposal({ account: b.addr, group, maxFee: 10000n, id }, cap)
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(thread().localApprovals).toEqual([]);
    expect(thread().pendingApprovals).toEqual([id]);
    expect(thread().proposals[0].approvals.size).toBe(1);
    expect(sign).toHaveBeenCalledTimes(1);
  } finally {
    unregister();
  }
});

it('keeps a resent approval when the earlier attempt is refused late', async () => {
  jest.useFakeTimers();
  lastRound.mockResolvedValue(40n);
  const create = await joined();
  rows.push(row(carried(create, bodies()[0]), 2));
  await start();
  const id = pay().txID();
  jest
    .spyOn(SecureKeyManager, 'signGroupApproval')
    .mockResolvedValue(signatures([pay()], b));
  const unregister = registerFreshAuthPrompter(async () => true);
  let refuseFirst!: (error: Error) => void;
  submit.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuseFirst = reject;
      })
  );
  const approve = () =>
    withFreshAuth('approve_group_payment', (cap) =>
      approveProposal({ account: b.addr, group, maxFee: 10000n, id }, cap)
    );
  try {
    await approve();
    await jest.advanceTimersByTimeAsync(0);
    const note = algosdk.decodeSignedTransaction(submit.mock.calls[0][0]).txn;
    lastRound.mockResolvedValue(note.lastValid + 1n);
    await state().refresh();
    expect(thread().pendingApprovals).toEqual([id]);
    submit.mockImplementationOnce((blob: Uint8Array) => ({
      txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
      confirmed: false,
    }));
    await approve();
    await jest.advanceTimersByTimeAsync(0);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(thread().localApprovals).toEqual([id]);
    refuseFirst(new TransactionExpiredError('', note.lastValid));
    await jest.advanceTimersByTimeAsync(0);
    expect(thread().localApprovals).toEqual([id]);
    expect(thread().pendingApprovals).toEqual([]);
  } finally {
    unregister();
  }
});

it('restores held approval signatures after the unconfirmed note expires before the payment', async () => {
  jest.useFakeTimers();
  lastRound.mockResolvedValue(40n);
  const create = await joined();
  rows.push(row(carried(create, bodies()[0]), 2));
  await start();
  const id = pay().txID();
  jest
    .spyOn(SecureKeyManager, 'signGroupApproval')
    .mockResolvedValue(signatures([pay()], b));
  const unregister = registerFreshAuthPrompter(async () => true);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
    confirmed: false,
  }));
  try {
    await withFreshAuth('approve_group_payment', (cap) =>
      approveProposal({ account: b.addr, group, maxFee: 10000n, id }, cap)
    );
    await jest.advanceTimersByTimeAsync(0);
    const note = algosdk.decodeSignedTransaction(submit.mock.calls[0][0]).txn;
    lastRound.mockResolvedValue(note.lastValid);
    await state().refresh();
    expect(thread().localApprovals).toEqual([id]);
    lastRound.mockResolvedValue(note.lastValid + 1n);
    await state().refresh();
    expect(thread().localApprovals).toEqual([]);
    expect(thread().pendingApprovals).toEqual([id]);
    expect(thread().proposals[0].approvals.size).toBe(1);
    expect(submit).toHaveBeenCalledTimes(1);
  } finally {
    unregister();
  }
});

it.each(['blur', 'lock', 'switch'])(
  'reads member alerts on focus and every five minutes until %s',
  async (stop) => {
    jest.useFakeTimers();
    await joined();
    await start();
    state().stopInbox();
    const activeRing = await messaging.getKeyRing(b.addr);
    jest.spyOn(messaging, 'getKeyRing').mockResolvedValue(activeRing);
    jest.spyOn(messaging, 'isKeyRegistered').mockResolvedValue(true);
    const reads = () =>
      readSigner.mock.calls.filter(([address]) => address === c.addr).length;
    readSigner.mockClear();
    await state().openGroup(group);
    expect(reads()).toBe(1);
    await jest.advanceTimersByTimeAsync(299999);
    expect(reads()).toBe(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(reads()).toBe(2);
    if (stop === 'blur') {
      state().closeGroup(group);
      await start();
    } else if (stop === 'lock') AppLockSignal.setUnlocked(false);
    else wallet(a);
    await jest.advanceTimersByTimeAsync(310000);
    expect(reads()).toBe(2);
  }
);
