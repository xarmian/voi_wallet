import { useMemo } from 'react';
import { create } from 'zustand';
import messaging from '@/services/messaging';
import { isEarlier } from '@/services/messaging/chatKeys';
import { GroupService } from '@/services/messaging/groups';
import {
  clearGroupSession,
  joinId,
  onGroupSessionCleared,
  onProposalChange,
  pendingCreations,
  pendingJoins,
  type OpenGroup,
} from '@/services/messaging/groups/session';
import {
  readAccountGroups,
  readBlocked,
  saveBlocked,
  updateAccountGroups,
  type AccountGroups,
  type LocalGroup,
} from '@/services/messaging/groups/storage';
import { GroupJoinPendingError } from '@/services/messaging/groups/types';
import { shouldSkipForOffline } from '@/services/network/offline';
import { AppLockSignal } from '@/services/secure/appLockState';
import { isWipeWindowOpen } from '@/services/wipe/gate';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';
import { useFriendsStore } from './friendsStore';
import { useWalletStore } from './walletStore';
import {
  details,
  localRow,
  openedRow,
  proposalDisplay,
  type GroupRow,
  type GroupInvite,
  type OutgoingMessage,
} from './groupsDisplay';

export type { GroupInvite, GroupRow, OutgoingMessage } from './groupsDisplay';

type Send = typeof GroupService.sendGroupMessage;
type GroupAction = (group: string) => Promise<void>;
interface GroupsState {
  account: string | null;
  groups: Record<string, GroupRow>;
  invites: Record<string, GroupInvite>;
  moreInvites: Record<GroupInvite['section'], boolean>;
  blocked: string[];
  isLoading: boolean;
  loadingGroup: string | null;
  lastError: string | null;
  startInbox(account: string): Promise<void>;
  stopInbox(): void;
  openGroup(group: string, monitorAlerts?: boolean): Promise<void>;
  closeGroup(group: string): void;
  refresh(options?: { recheck?: boolean }): Promise<void>;
  openUnknownInvites(): Promise<void>;
  openInvite(group: string): ReturnType<typeof GroupService.openInvite>;
  quote(group: string): ReturnType<typeof GroupService.prepareSend>;
  join(
    group: string,
    maxFee: bigint,
    pin?: string
  ): Promise<{ confirmed: boolean; txId?: string }>;
  send(
    group: string,
    text: string,
    maxFee: bigint,
    pin?: string
  ): ReturnType<Send>;
  retry(
    group: string,
    id: string,
    maxFee: bigint,
    pin?: string
  ): ReturnType<Send>;
  ignore: GroupAction;
  unignore: GroupAction;
  block(sender: string): Promise<void>;
  unblock(sender: string): Promise<void>;
  hide: GroupAction;
  unhide: GroupAction;
  setMuted(group: string, muted: boolean): Promise<void>;
  markRead: GroupAction;
}

const empty = () => ({
  account: null,
  groups: {},
  invites: {},
  moreInvites: { known: false, unknown: false, ignored: false },
  blocked: [],
  isLoading: false,
  loadingGroup: null,
  lastError: null,
});
const activeAddress = ({
  wallet,
}: ReturnType<typeof useWalletStore.getState>) =>
  wallet?.accounts.find((a) => a.id === wallet.activeAccountId)?.address;
const active = () => activeAddress(useWalletStore.getState());
const known = () =>
  new Set([
    ...(useWalletStore.getState().wallet?.accounts ?? []).map((a) => a.address),
    ...useFriendsStore.getState().friends.map((f) => f.address),
  ]);

type Request = 'poll' | 'refresh' | 'recheck' | 'unknown' | 'thread';
type Timer = ReturnType<typeof setInterval>;
interface Owner {
  account: string;
  inbox?: Timer;
  thread?: Timer;
  interval?: number;
  setupUntil?: number;
  focus?: string;
  alertTimer?: Timer;
  forceAlerts?: boolean;
  running?: { request: Request; group?: string; done: Promise<void> };
  retryAt: number;
  delay: number;
  sends: Map<string, Promise<unknown>>;
  expires: Set<ReturnType<typeof setTimeout>>;
}
let owner: Owner | undefined;
const current = (o: Owner) =>
  owner === o &&
  o.account === active() &&
  AppLockSignal.isUnlocked() &&
  !isWipeWindowOpen();
function check(o: Owner) {
  if (!current(o)) throw Error('Group session unavailable');
}
function online(o: Owner) {
  check(o);
  if (shouldSkipForOffline('groups-poll')) throw Error('You are offline.');
}
function session() {
  if (!owner) throw Error('Group session unavailable');
  check(owner);
  return owner;
}
function adopt(account = active()) {
  if (
    !account ||
    account !== active() ||
    !AppLockSignal.isUnlocked() ||
    isWipeWindowOpen()
  )
    return;
  if (!owner) {
    owner = {
      account,
      retryAt: 0,
      delay: 0,
      sends: new Map(),
      expires: new Set(),
    };
    useGroupsStore.setState({ account });
  }
  return owner;
}

async function keyRing(o: Owner) {
  online(o);
  if (!(await messaging.isKeyRegistered(o.account)))
    throw Error('Messaging is not registered.');
  online(o);
  const ring = await messaging.getKeyRing(o.account);
  online(o);
  if (ring.revoked || !ring.complete || ring.accountAddress !== o.account)
    throw Error('Chat keys unavailable');
  return ring;
}

// Counts local changes, so a sync can tell that what it read is out of date.
let edits = 0;
const get = (): GroupsState => useGroupsStore.getState();
function setGroup(group: string, row: GroupRow) {
  useGroupsStore.setState({ groups: { ...get().groups, [group]: row } });
}
function setInvite(group: string, change: Partial<GroupInvite>) {
  const { invites } = get();
  if (invites[group])
    useGroupsStore.setState({
      invites: { ...invites, [group]: { ...invites[group], ...change } },
    });
}

function display(
  o: Owner,
  data: AccountGroups,
  failed?: string[],
  opened: Record<string, ReturnType<typeof details>> = {},
  invitesOnly = false
) {
  check(o);
  const state = get();
  const contacts = known();
  const groups: GroupsState['groups'] = {};
  const invites: GroupsState['invites'] = {};
  const counts = { known: 0, unknown: 0, ignored: 0 };
  for (const [group, local] of Object.entries(data.groups).sort(
    (a, b) => b[1].createRound - a[1].createRound
  )) {
    const { creator, createRound } = local;
    if (local.state === 'joined') {
      if (invitesOnly) continue;
      const row = localRow(group, local, state.groups[group]);
      if (failed?.includes(group)) {
        row.failed = true;
        row.loading = false;
      }
      groups[group] = row;
      continue;
    }
    if (state.blocked.includes(creator)) continue;
    const section =
      local.state === 'ignored'
        ? 'ignored'
        : contacts.has(creator)
          ? 'known'
          : 'unknown';
    if (counts[section]++ >= 20) continue;
    const previous = state.invites[group];
    invites[group] = {
      joining: false,
      ...(local.cannotOpen ? undefined : previous),
      ...opened[group],
      group,
      creator,
      createRound,
      section,
      cannotOpen: !!local.cannotOpen,
      failed:
        !!failed?.includes(group) ||
        (!!previous?.failed && !opened[group] && !local.cannotOpen),
      waiting: pendingJoins.has(joinId(o.account, group)),
    };
  }
  const moreInvites = {
    known: counts.known > 20,
    unknown: counts.unknown > 20,
    ignored: counts.ignored > 20,
  };
  useGroupsStore.setState(
    invitesOnly ? { invites, moreInvites } : { groups, invites, moreInvites }
  );
}

async function edit(group: string, change: (local: LocalGroup) => void) {
  const o = session();
  const shown = get().groups[group];
  const data = await updateAccountGroups(o.account, (data) => {
    check(o);
    // A newly discovered row can be visible before the inbox finishes saving.
    if (!data.groups[group] && shown)
      data.groups[group] = {
        state: 'joined',
        creator: shown.creator,
        createRound: shown.createRound,
        readTo: shown.readTo,
      };
    const local = data.groups[group];
    if (local) change(local);
  });
  edits++;
  if (!current(o)) return;
  const local = data.groups[group];
  if (local?.state === 'joined')
    setGroup(group, localRow(group, local, get().groups[group]));
  else display(o, data, undefined, {}, true);
}

async function markRead(group: string) {
  const row = get().groups[group];
  const to = row?.newest;
  if (!to || (row.readTo && !isEarlier(row.readTo, to))) return;
  await edit(group, (local) => {
    if (!local.readTo || isEarlier(local.readTo, to)) local.readTo = to;
  });
}

let blocks = Promise.resolve();
function changeBlock(sender: string, block: boolean) {
  const o = session();
  const result = blocks.then(async () => {
    check(o);
    const senders = new Set(await readBlocked());
    check(o);
    if (block) senders.add(sender);
    else senders.delete(sender);
    const blocked = [...senders];
    await saveBlocked(blocked);
    edits++;
    if (!current(o)) return;
    useGroupsStore.setState({
      blocked,
      invites: Object.fromEntries(
        Object.entries(get().invites).filter(([, i]) => !senders.has(i.creator))
      ),
    });
    if (!block) {
      const data = await readAccountGroups(o.account);
      if (current(o)) display(o, data, undefined, {}, true);
    }
  });
  blocks = result.catch(() => undefined);
  return result;
}

function pollThread(o: Owner) {
  const row = o.focus ? get().groups[o.focus] : undefined;
  const settingUp = !row?.members && Date.now() < (o.setupUntil ?? 0);
  const hasActiveProposal =
    row?.localProposals.some((p) => p.status !== 'failed') ||
    row?.proposals.some((p) =>
      ['waiting', 'scheduled', 'checking', 'sending', 'notSent'].includes(
        p.status
      )
    );
  const interval = settingUp ? 2000 : hasActiveProposal ? 4000 : 10000;
  if (o.thread && o.interval === interval) return;
  clearInterval(o.thread);
  o.interval = interval;
  o.thread = setInterval(() => {
    if (settingUp) pollThread(o);
    void requestSync(o, 'thread');
  }, interval);
}

function show(o: Owner, live: OpenGroup, local: LocalGroup) {
  check(o);
  const group = live.create.note.receiver;
  const previous = get().groups[group];
  const row = openedRow(o.account, live, previous ?? localRow(group, local));
  setGroup(
    group,
    localRow(
      group,
      previous
        ? {
            ...local,
            readTo:
              previous.readTo &&
              (!local.readTo || isEarlier(local.readTo, previous.readTo))
                ? previous.readTo
                : local.readTo,
            hidden: previous.hidden || undefined,
            muted: previous.muted || undefined,
          }
        : local,
      row
    )
  );
  if (o.focus === group) pollThread(o);
}

async function sync(o: Owner, request: Request, group?: string) {
  if (!current(o) || shouldSkipForOffline('groups-poll')) return;
  useGroupsStore.setState({
    isLoading: true,
    loadingGroup: group ?? null,
    lastError: null,
  });
  try {
    let saved, blocked, seen;
    do {
      seen = edits;
      [saved, blocked] = await Promise.all([
        readAccountGroups(o.account),
        readBlocked(),
      ]);
      check(o);
    } while (seen !== edits);
    useGroupsStore.setState({ blocked });
    display(o, saved);
    const ring = await keyRing(o);
    online(o);
    // Consume the request only when the reader actually reaches this group.
    const alertRead = (address: string) => {
      if (!current(o) || o.focus !== address) return 'skip' as const;
      if (o.forceAlerts) {
        o.forceAlerts = false;
        return 'force' as const;
      }
      return o.alertTimer ? ('auto' as const) : ('skip' as const);
    };
    // Only account discovery can find a newly confirmed creation.
    if (group && saved.groups[group]?.state === 'joined') {
      const live = await GroupService.syncGroup(ring, group, alertRead);
      check(o);
      if (!live.revoked) show(o, live, saved.groups[group]);
    } else {
      const deferDiscovery = request === 'poll' && Date.now() < o.retryAt;
      const opened: Record<string, ReturnType<typeof details>> = {};
      const result = await GroupService.syncAccount(ring, {
        known: known(),
        refresh: request === 'recheck',
        forceDiscovery: request === 'refresh' || !!group,
        includeUnknown: request === 'unknown',
        deferDiscovery,
        alertRead,
        focusedGroup: () => o.focus,
        onGroup: (live, local) => show(o, live, local),
        onInvite: (live) => {
          if (current(o)) opened[live.create.note.receiver] = details(live);
        },
      });
      check(o);
      if (result.discoveryFailed) {
        o.delay = Math.min(30 * 60000, o.delay * 2 || 60000);
        o.retryAt = Date.now() + o.delay;
        useGroupsStore.setState({
          lastError: 'Could not check group invites.',
        });
      } else if (!deferDiscovery) {
        o.delay = o.retryAt = 0;
      }
      display(o, result.account, result.failed, opened);
    }
    if (current(o) && o.focus && (!group || group === o.focus))
      await markRead(o.focus);
  } catch (error) {
    if (!current(o)) return;
    const groups = { ...get().groups };
    for (const [address, row] of Object.entries(groups)) {
      if (group === address || (!group && row.loading))
        groups[address] = { ...row, failed: true, loading: false };
    }
    useGroupsStore.setState({
      groups,
      lastError:
        error instanceof Error ? error.message : 'Could not read groups.',
    });
  } finally {
    if (current(o))
      useGroupsStore.setState({ isLoading: false, loadingGroup: null });
  }
}

async function requestSync(o: Owner, request: Request): Promise<void> {
  const group = request === 'thread' ? o.focus : undefined;
  if (o.running) {
    const previous = o.running;
    if (
      (!previous.group && (request === 'poll' || request === 'thread')) ||
      (request === previous.request && group === previous.group)
    )
      return previous.done;
    await previous.done;
    if (current(o) && group === (request === 'thread' ? o.focus : undefined))
      return requestSync(o, request);
    return;
  }
  const done = Promise.resolve()
    .then(() => sync(o, request, group))
    .finally(() => {
      if (o.running?.done === done) o.running = undefined;
    });
  o.running = { request, group, done };
  return done;
}

async function openInvite(group: string) {
  const o = session();
  const invite = get().invites[group];
  if (!invite) throw Error('Invite unavailable');
  if (!invite.name && !invite.cannotOpen && invite.section !== 'ignored') {
    await requestSync(o, invite.section === 'unknown' ? 'unknown' : 'refresh');
    check(o);
  }
  const ring = await keyRing(o);
  online(o);
  try {
    const result = await GroupService.openInvite(ring, group, (live) => {
      if (current(o)) setInvite(group, details(live));
    });
    check(o);
    setInvite(group, { failed: result.kind === 'retry' });
    return result;
  } catch (error) {
    if (current(o)) setInvite(group, { failed: true });
    throw error;
  }
}

async function join(group: string, maxFee: bigint, pin?: string) {
  const o = session();
  online(o);
  setInvite(group, { joining: true });
  let result;
  try {
    result = await GroupService.joinGroup(o.account, group, maxFee, pin);
  } catch (error) {
    if (
      !(error instanceof GroupJoinPendingError) &&
      !toUnsettledTransactionAlert(error)
    ) {
      if (current(o)) setInvite(group, { joining: false });
      throw error;
    }
    result = { confirmed: false, txId: unsettledId(error) };
  }
  if (current(o)) {
    setInvite(group, { joining: false, waiting: !result.confirmed });
    if (result.confirmed) {
      const invite = get().invites[group];
      const invites = { ...get().invites };
      delete invites[group];
      const groups = { ...get().groups };
      if (invite && !groups[group]) {
        const { name, threshold, members, createdAt } = invite;
        groups[group] = {
          ...localRow(group, {
            creator: invite.creator,
            createRound: invite.createRound,
            state: 'joined',
          }),
          name,
          threshold,
          members,
          createdAt,
        };
      }
      useGroupsStore.setState({ groups, invites });
    }
  }
  return result;
}

let nextId = 0;
function changeDraft(
  o: Owner,
  group: string,
  id: string,
  patch?: Partial<OutgoingMessage>
) {
  if (!current(o)) return;
  const row = get().groups[group];
  if (!row?.outgoing.some((d) => d.id === id)) return;
  const outgoing = row.outgoing.flatMap((d) =>
    d.id !== id ? [d] : patch ? [{ ...d, ...patch }] : []
  );
  setGroup(group, { ...row, outgoing });
}
function unsettledId(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  for (const value of [error, cause]) {
    if (
      value &&
      typeof value === 'object' &&
      'txId' in value &&
      typeof value.txId === 'string' &&
      value.txId
    )
      return value.txId;
  }
}
async function send(
  group: string,
  text: string,
  maxFee: bigint,
  pin?: string,
  retryId?: string
) {
  const o = session();
  online(o);
  const row = get().groups[group];
  if (!row) throw Error('Group unavailable');
  const id = retryId ?? String(++nextId);
  const outgoing = row.outgoing.filter((d) => d.id !== id);
  outgoing.push({ id, text, status: 'pending', attemptedAt: Date.now() });
  setGroup(group, { ...row, outgoing });
  const work = async () => {
    const attemptedAt = Date.now();
    try {
      online(o);
      const draft = get().groups[group]?.outgoing.find((d) => d.id === id);
      if (!draft) throw Error('Message unavailable');
      const result = await GroupService.sendGroupMessage(
        o.account,
        group,
        draft.text,
        maxFee,
        pin,
        (txId) => changeDraft(o, group, id, { txId, attemptedAt })
      );
      changeDraft(o, group, id, {
        txId: result.txId,
        attemptedAt,
        status: result.confirmed ? 'confirmed' : 'pending',
      });
      return result;
    } catch (error) {
      if (current(o)) {
        if (toUnsettledTransactionAlert(error)) {
          const txId = unsettledId(error);
          changeDraft(o, group, id, { status: 'unsettled', txId, attemptedAt });
          const timer = setTimeout(
            () => {
              o.expires.delete(timer);
              changeDraft(o, group, id);
            },
            Math.max(0, attemptedAt + 600000 - Date.now())
          );
          o.expires.add(timer);
        } else changeDraft(o, group, id, { status: 'failed', txId: undefined });
      }
      throw error;
    }
  };
  const job = (o.sends.get(group) ?? Promise.resolve()).then(work, work);
  o.sends.set(group, job);
  try {
    return await job;
  } finally {
    if (o.sends.get(group) === job) o.sends.delete(group);
  }
}

export const useGroupsStore = create<GroupsState>(() => ({
  ...empty(),
  async startInbox(account) {
    const o = adopt(account);
    if (!o) return;
    if (o.inbox) return o.running?.done;
    o.inbox = setInterval(() => void requestSync(o, 'poll'), 30000);
    return requestSync(o, pendingCreations.has(account) ? 'refresh' : 'poll');
  },
  stopInbox() {
    if (owner) {
      clearInterval(owner.inbox);
      owner.inbox = undefined;
    }
  },
  // A mounted screen calls its start action again after unlock.
  async openGroup(group, monitorAlerts = true) {
    const o = adopt();
    if (!o) return;
    if (o.focus === group && !!o.alertTimer === monitorAlerts)
      return o.running?.done;
    clearInterval(o.alertTimer);
    o.alertTimer = monitorAlerts
      ? setInterval(() => {
          if (!current(o) || o.focus !== group) return;
          o.forceAlerts = true;
          void requestSync(o, 'thread');
        }, 5 * 60000)
      : undefined;
    o.forceAlerts = true;
    o.focus = group;
    o.setupUntil = get().groups[group] ? undefined : Date.now() + 60000;
    pollThread(o);
    const running = o.running;
    await requestSync(o, 'thread');
    if (running && current(o) && o.focus === group && o.forceAlerts)
      await requestSync(o, 'thread');
  },
  closeGroup(group) {
    if (owner?.focus === group) {
      clearInterval(owner.thread);
      clearInterval(owner.alertTimer);
      owner.alertTimer = undefined;
      owner.thread = undefined;
      owner.focus = undefined;
    }
  },
  async refresh({ recheck = false } = {}) {
    const o = adopt();
    if (o) await requestSync(o, recheck ? 'recheck' : 'refresh');
  },
  async openUnknownInvites() {
    const o = adopt();
    if (o) await requestSync(o, 'unknown');
  },
  openInvite,
  join,
  async quote(group) {
    const o = session();
    online(o);
    const quote = await GroupService.prepareSend(o.account, group);
    check(o);
    return quote;
  },
  send,
  async retry(group, id, maxFee, pin) {
    const draft = get().groups[group]?.outgoing.find((d) => d.id === id);
    if (draft?.status !== 'failed') throw Error('Message cannot be retried');
    return send(group, draft.text, maxFee, pin, id);
  },
  ignore: (group) =>
    edit(group, (local) => {
      if (local.state === 'invited') local.state = 'ignored';
    }),
  unignore: (group) =>
    edit(group, (local) => {
      if (local.state === 'ignored') local.state = 'invited';
    }),
  hide: (group) =>
    edit(group, (local) => {
      local.hidden = true;
    }),
  unhide: (group) =>
    edit(group, (local) => {
      delete local.hidden;
    }),
  setMuted: (group, muted) =>
    edit(group, (local) => {
      local.muted = muted || undefined;
    }),
  block: (sender) => changeBlock(sender, true),
  unblock: (sender) => changeBlock(sender, false),
  markRead,
}));

onProposalChange((account, live) => {
  if (!owner || owner.account !== account || !current(owner)) return;
  const group = live.create.note.receiver;
  const row = get().groups[group];
  if (!row) return;
  setGroup(group, { ...row, ...proposalDisplay(live) });
  if (owner.focus === group) pollThread(owner);
});

onGroupSessionCleared((account) => {
  if (!owner || (account && account !== owner.account)) return;
  const old = owner;
  owner = undefined;
  clearInterval(old.inbox);
  clearInterval(old.thread);
  clearInterval(old.alertTimer);
  old.expires.forEach((timer) => clearTimeout(timer));
  old.sends.clear();
  useGroupsStore.setState(empty());
});
// A switch can precede the very first groupSession call.
useWalletStore.subscribe(activeAddress, (address) => {
  if (owner && owner.account !== address) clearGroupSession(owner.account);
});
AppLockSignal.subscribe(() => {
  if (owner && !AppLockSignal.isUnlocked()) clearGroupSession();
});

function useVisible() {
  const account = useGroupsStore((s) => s.account);
  const address = useWalletStore(activeAddress);
  return !!account && account === address;
}
export function useGroupRows(hidden = false) {
  const visible = useVisible();
  const groups = useGroupsStore((s) => s.groups);
  return useMemo(
    () =>
      visible
        ? Object.values(groups)
            .filter((g) => g.hidden === hidden)
            .sort((a, b) => b.latestActivity - a.latestActivity)
        : [],
    [visible, groups, hidden]
  );
}
export function useGroupInvites(section: GroupInvite['section']) {
  const visible = useVisible();
  const invites = useGroupsStore((s) => s.invites);
  return useMemo(
    () =>
      visible
        ? Object.values(invites).filter((i) => i.section === section)
        : [],
    [visible, invites, section]
  );
}
export function useUnknownInviteCount() {
  return useGroupInvites('unknown').length;
}
export function useGroupThread(group: string) {
  const visible = useVisible();
  return useGroupsStore((s) => (visible ? (s.groups[group] ?? null) : null));
}
export const useGroupInfo = useGroupThread;
export function useGroupInvite(group: string) {
  const visible = useVisible();
  return useGroupsStore((s) => (visible ? (s.invites[group] ?? null) : null));
}
const noBlocked: string[] = [];
export function useBlockedGroupSenders() {
  const visible = useVisible();
  return useGroupsStore((s) => (visible ? s.blocked : noBlocked));
}
export function useGroupUnreadCount() {
  const visible = useVisible();
  const groups = useGroupsStore((s) => s.groups);
  return visible
    ? Object.values(groups).reduce((n, g) => n + g.unreadCount, 0)
    : 0;
}
