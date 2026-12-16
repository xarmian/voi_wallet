import { AppLockSignal } from '@/services/secure/appLockState';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import type { ProposalEvent, ProposalState } from './proposals';
import type { MemberState } from './members';
import type { AcceptedCreate, AcceptedKey } from './trust';
import type { ProposalView } from './proposalShape';
import type { GroupNote, GroupRing, Proposal } from './types';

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
  view: ProposalView;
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
  refusedUpdates: Set<string>;
  ringKeys: string;
}

function revoke(group: OpenGroup) {
  group.revoked = true;
  for (const key of group.keys) if (key.kind === 'opened') key.groupKey.fill(0);
  group.create.list.name = '';
  for (const message of group.messages) message.text = '';
  group.messages.length = 0;
  for (const state of group.proposals) {
    state.proposal.description = '';
    state.rejects.clear();
    state.approvals.clear();
    state.reason = undefined;
  }
  group.proposals.length = 0;
  for (const event of group.verifiedResponses.values())
    if (event.type === 8) event.reason = '';
  group.verifiedResponses.clear();
  group.earlyApprovals.clear();
  for (const local of group.localProposals.values()) {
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
      keys: [create],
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
      refusedUpdates: new Set(),
      ringKeys,
    };
    groups.set(address, group);
    return group;
  }
  return { account, ring, check, get, install };
}
