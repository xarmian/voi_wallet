import type { AcceptedChange, HistoryStatus } from './history';
import type { Binding, AcceptedCreate, AcceptedKey } from './trust';
import type { ChatKeyPosition as Position } from '../chatKeyRecords';
import type { MemberAlert, MemberState } from './members';
import type { ChangeView } from './changeShape';
import { AppLockSignal } from '@/services/secure/appLockState';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import type {
  ProposalEvent,
  ProposalState,
  GroupProposalState,
  AnyState,
} from './proposals';
import type { GroupNote, GroupRing, Proposal } from './types';
import type { ProposalView } from './proposalShape';

interface SignedNote {
  key: string;
  resubmit: () => Promise<{ txId: string; confirmed: boolean }>;
}
export type NoteSubmit = (
  txId: string,
  lastValid: bigint,
  signed?: SignedNote
) => void;

interface LocalApproval {
  txId: string;
  lastValid?: bigint;
  signatures: readonly Uint8Array[];
}

// A local card is display only. It never feeds proposalStates or the submitter.
export interface LocalProposal {
  view: ProposalView | ChangeView;
  change?: Uint8Array;
  revision?: string;
  proposal: Proposal;
  status: 'posting' | 'waiting' | 'failed';
  confirmedAt?: number;
  submittedAt?: number;
  txId?: string;
  lastValid?: bigint;
  maxFee: bigint;
  signed?: SignedNote & { txId: string; lastValid: bigint };
}

export interface OpenGroup {
  create: AcceptedCreate;
  lists: GroupHistory;
  historyStatus: HistoryStatus;
  membership: 'member' | 'removed' | 'unknown';
  inviter?: string;
  alertTime?: number;
  alerts: MemberAlert[];
  allProposals: AnyState[];
  changeProposals: GroupProposalState<ChangeView>[];
  keys: AcceptedKey[];
  messages: { note: GroupNote; text: string }[];
  proposals: ProposalState[];
  proposalReadFailed?: boolean;
  proposalRound?: number;
  proposalTime?: number;
  verifiedResponses: Map<string, Extract<ProposalEvent, { type: 8 | 9 }>>;
  earlyApprovals: Map<string, Extract<ProposalEvent, { type: 7 }>>;
  localProposals: Map<string, LocalProposal>;
  localApprovals: Map<string, LocalApproval>;
  pendingApprovals: Map<string, readonly Uint8Array[]>;
  accepts: GroupNote[];
  unreadable: GroupNote[];
  unknown: boolean;
  newest?: GroupNote;
  olderDropped?: boolean;
  revoked: boolean;
  checkedUpdates: boolean;
  searchedHistory: boolean;
  refusedUpdates: Map<string, { listed: string; auth: string } | null>;
  ringKeys: string;
}

function clearChange(view: ProposalView | ChangeView) {
  if (view.kind !== 'change') return;
  view.list.name = '';
  view.list.members.length = 0;
  view.added.length = view.removed.length = view.updated.length = 0;
}

function revoke(group: OpenGroup) {
  group.revoked = true;
  for (const key of group.keys) if (key.kind === 'opened') key.groupKey.fill(0);
  group.lists.clear();
  group.alerts.length = 0;
  group.create.list.name = '';
  for (const message of group.messages) message.text = '';
  group.messages.length = 0;
  for (const state of [...group.allProposals, ...group.proposals]) {
    clearChange(state.view);
    state.change?.fill(0);
    state.proposal.description = '';
    state.rejects.clear();
    state.approvals.clear();
    state.reason = undefined;
  }
  group.proposals.length = 0;
  group.changeProposals.length = 0;
  group.allProposals.length = 0;
  for (const event of group.verifiedResponses.values())
    if (event.type === 8) event.reason = '';
  group.verifiedResponses.clear();
  group.earlyApprovals.clear();
  for (const local of group.localProposals.values()) {
    clearChange(local.view);
    local.change?.fill(0);
    local.proposal.description = '';
    local.signed = undefined;
  }
  group.localProposals.clear();
  group.localApprovals.clear();
  group.pendingApprovals.clear();
  group.keys.length = 0;
  group.refusedUpdates.clear();
  group.accepts.length = 0;
  group.unreadable.length = 0;
  group.unknown = false;
  group.newest = undefined;
}

export const joinId = (account: string, group: string) => account + '/' + group;

// The accounts of the list in force, once history says whether this account
// is in it. A join sets the saved push mark and the in-memory set from them.
export function inForceAccounts(live: OpenGroup) {
  const current = live.lists.current;
  if (live.membership === 'unknown' || !current) return undefined;
  return current.list.members.map((m) => m.account);
}
export const pendingJoins = new Map<
  string,
  { txId: string; lastValid: bigint }
>();
registerWipeReset('pending-group-joins', () => pendingJoins.clear());

export interface PendingCreation {
  group: string;
  lastValid: bigint;
  txId?: string;
}
export const pendingCreations = new Map<string, PendingCreation>();
registerWipeReset('pending-group-creations', () => pendingCreations.clear());

const memberCaches = new Map<string, Map<string, MemberState>>();

export function memberCache(account: string) {
  let cache = memberCaches.get(account);
  if (!cache) {
    cache = new Map();
    memberCaches.set(account, cache);
  }
  return cache;
}

const sessions = new Map<string, Map<string, OpenGroup>>();
const listeners = new Set<(account?: string) => void>();

export function openGroupSession(account: string, group: string) {
  return sessions.get(account)?.get(group);
}

type ProposalListener = (account: string, live: OpenGroup) => void;
const proposalListeners = new Set<ProposalListener>();
export function onProposalChange(listener: ProposalListener) {
  proposalListeners.add(listener);
  return () => proposalListeners.delete(listener);
}

export function publishProposals(account: string, live: OpenGroup) {
  if (live.revoked) return;
  for (const listener of proposalListeners) listener(account, live);
}

export function onGroupSessionCleared(listener: (account?: string) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearGroupSession(account?: string) {
  if (account) memberCaches.delete(account);
  else memberCaches.clear();
  for (const [address, groups] of sessions) {
    if (account && account !== address) continue;
    sessions.delete(address);
    for (const group of groups.values()) {
      try {
        revoke(group);
      } catch {
        // Keep revoking the other groups even if one could not be cleared.
      }
    }
  }
  for (const listener of [...listeners]) {
    try {
      listener(account);
    } catch {
      // A failed subscriber must not interrupt teardown.
    }
  }
}
export function clearOtherGroupSessions(active?: string) {
  for (const account of new Set([...sessions.keys(), ...memberCaches.keys()]))
    if (account !== active) clearGroupSession(account);
}
registerWipeReset('groups', clearGroupSession);

export function groupSession(source: GroupRing) {
  const epoch = wipeEpoch();
  const account = source.accountAddress;
  const groups = sessions.get(account) ?? new Map<string, OpenGroup>();
  const ring: GroupRing = {
    accountAddress: account,
    current: source.current,
    previous: source.previous,
    complete: source.complete,
    get revoked() {
      return (
        source.revoked ||
        !AppLockSignal.isUnlocked() ||
        wipedSince(epoch) ||
        sessions.get(account) !== groups
      );
    },
  };
  function check(group?: OpenGroup) {
    if (!source.complete || ring.revoked || group?.revoked)
      throw Error('Group session unavailable');
  }
  sessions.set(account, groups);
  check();
  const ringKeys = [ring.current, ...ring.previous].map((k) => k.pk).join(',');
  function get(address: string) {
    check();
    const group = groups.get(address);
    if (group && group.ringKeys !== ringKeys) {
      revoke(group);
      groups.delete(address);
      return undefined;
    }
    return group;
  }
  function install(create: AcceptedCreate): OpenGroup {
    if (ring.revoked) {
      create.groupKey.fill(0);
      throw Error('Group session unavailable');
    }
    const address = create.note.receiver;
    const existing = get(address);
    if (existing) {
      create.groupKey.fill(0);
      return existing;
    }
    const group: OpenGroup = {
      create,
      lists: new GroupHistory(
        create.closedOrigin
          ? undefined
          : {
              list: create.list,
              raw: create.raw,
              note: create.note,
              listHash: create.listHash,
            }
      ),
      historyStatus: 'unchecked',
      membership: 'unknown',
      changeProposals: [],
      allProposals: [],
      alerts: [],
      keys: create.closedOrigin ? [] : [create],
      messages: [],
      proposals: [],
      verifiedResponses: new Map(),
      earlyApprovals: new Map(),
      localProposals: new Map(),
      localApprovals: new Map(),
      pendingApprovals: new Map(),
      accepts: [],
      unreadable: [],
      unknown: false,
      revoked: false,
      checkedUpdates: false,
      searchedHistory: false,
      refusedUpdates: new Map(),
      ringKeys,
    };
    groups.set(address, group);
    return group;
  }
  return { account, ring, check, get, install };
}

export class GroupHistory {
  readonly changes: AcceptedChange[] = [];
  readonly lists: (Binding | undefined)[];
  constructor(initial?: Binding) {
    this.lists = [initial];
  }
  get current() {
    return this.lists.at(-1);
  }
  index(pos: Position) {
    let i = this.changes.length;
    while (i) {
      const c = this.changes[i - 1];
      if (c.round < pos.round || (c.round === pos.round && c.intra < pos.intra))
        break;
      i--;
    }
    return i;
  }
  listAt(round: number, intra: number) {
    return this.lists[this.index({ round, intra })];
  }
  at(pos: Position) {
    return this.listAt(pos.round, pos.intra);
  }
  keysFor(keys: AcceptedKey[], binding = this.current) {
    if (!binding) return [];
    return keys.filter((k) => this.at(k.note) === binding);
  }
  clear() {
    for (const binding of this.lists)
      if (binding) {
        binding.raw?.fill(0);
        binding.list.name = '';
        binding.list.members.length = 0;
      }
    this.lists.length = 0;
    this.changes.length = 0;
  }
}

export function groupRevision(account: string, group: string) {
  return sessions.get(account)?.get(group)?.lists.changes.at(-1)?.txId;
}
