import type { ChangeView } from './changeShape';
import type { GroupHistory } from './history';
import algosdk from 'algosdk';
import { verifyEd25519 } from '@/utils/ed25519';
import { isEarlier } from '../chatKeys';
import type { ProposalView } from './proposalShape';
import type { GroupList, GroupNote, Proposal, ProposalBody } from './types';

export type ProposalEvent = { kind: 'proposal'; note: GroupNote } & (
  | { type: 10; proposal: Proposal; change: Uint8Array; view: ChangeView }
  | { type: 6; proposal: Proposal; view: ProposalView }
  | Exclude<ProposalBody, { type: 6 }>
);
export type Submission =
  | {
      status:
        | 'membersChanged'
        | 'unchecked'
        | 'sending'
        | 'confirmed'
        | 'uncertain'
        | 'expired';
    }
  | { status: 'rejected'; reason: string };
export interface ProposalFacts {
  confirmed?: ReadonlySet<string>;
  submitted?: ReadonlyMap<string, Submission>;
}
export type AnyState = GroupProposalState<ProposalView | ChangeView>;
export type ProposalState = GroupProposalState<ProposalView> & {
  status: Exclude<AnyState['status'], 'changed' | 'membersChanged'>;
};
export interface GroupProposalState<
  V extends ProposalView | ChangeView = ProposalView,
> {
  note: GroupNote;
  proposal: Proposal;
  change?: Uint8Array;
  proposer: string;
  view: V;
  approvals: Map<
    string,
    { signatures: readonly Uint8Array[]; oldKey: boolean }
  >;
  rejects: Map<string, string>;
  withdrawn: boolean;
  fromEarlierList?: true;
  unconfirmedWithdraw?: boolean;
  submittedId?: string;
  reason?: string;
  status:
    | 'membersChanged'
    | 'changed'
    | 'waiting'
    | 'scheduled'
    | 'checking'
    | 'sending'
    | 'sent'
    | 'notSent'
    | 'expired'
    | 'declined'
    | 'withdrawn';
}

const groupOrder = (1n << 252n) + 27742317777372353535851937790883648493n;

// A second encoding of the same approval would invalidate the whole payment.
export function canonicalSignature(signature: Uint8Array) {
  if (signature.length !== 64) return false;
  let scalar = 0n;
  for (let i = 63; i >= 32; i--) scalar = (scalar << 8n) + BigInt(signature[i]);
  return scalar < groupOrder;
}

export function verifiesApproval(
  view: ProposalView | ChangeView,
  signatures: readonly Uint8Array[],
  signer: string
) {
  const { publicKey } = algosdk.decodeAddress(signer);
  return (
    view.txns.length === signatures.length &&
    view.txns.every(
      (t, i) =>
        canonicalSignature(signatures[i]) &&
        verifyEd25519(t.bytesToSign(), signatures[i], publicKey)
    )
  );
}

function readyStatus(firstValid: bigint, now: number, held?: boolean) {
  if (held) return 'checking';
  return now < firstValid ? 'scheduled' : 'sending';
}

function status(
  state: AnyState,
  list: GroupList,
  now: number,
  facts: ProposalFacts
): AnyState['status'] {
  const { id, firstValid, lastValid } = state.view;
  if (
    state.status === 'changed' ||
    (state.status === 'membersChanged' && state.view.kind === 'change')
  )
    return state.status;
  const result = facts.submitted?.get(id);
  if (facts.confirmed?.has(id) || result?.status === 'confirmed') return 'sent';
  if (state.fromEarlierList || state.status === 'membersChanged')
    return state.status;
  if (state.withdrawn) return 'withdrawn';
  if (result?.status === 'uncertain') return 'sent';
  if (result?.status === 'expired') return 'expired';
  if (now > lastValid && !result) return 'expired';
  if (state.approvals.size < list.threshold)
    return list.members.length - state.rejects.size < list.threshold
      ? 'declined'
      : 'waiting';
  if (now >= firstValid && result?.status === 'rejected') return 'notSent';
  // A submission already in flight can still land, so it is not shown as held.
  return readyStatus(
    firstValid,
    now,
    state.unconfirmedWithdraw && result?.status !== 'sending'
  );
}

type Lists = GroupList | GroupHistory;
const listAt = (lists: Lists, { round, intra }: GroupNote) =>
  'listAt' in lists ? lists.listAt(round, intra)?.list : lists;

export function markOldKeys(
  states: readonly AnyState[],
  lists: Lists,
  signers: ReadonlyMap<string, string>
) {
  for (const state of states) {
    const members = listAt(lists, state.note)?.members;
    for (const [account, approval] of state.approvals) {
      const current = signers.get(account);
      approval.oldKey =
        current !== undefined &&
        current !== members?.find((m) => m.account === account)?.signer;
    }
  }
}

export function proposalStates(
  notes: readonly ProposalEvent[],
  lists: Lists,
  now: number,
  facts: ProposalFacts = {}
): AnyState[] {
  const ordered = notes
    .slice()
    .sort((a, b) => a.note.round - b.note.round || a.note.intra - b.note.intra);
  const states = new Map<string, AnyState>();
  const at = (n: GroupNote) => listAt(lists, n);
  function credit(
    state: AnyState,
    account: string,
    signatures: readonly Uint8Array[]
  ) {
    state.approvals.set(account, { signatures, oldKey: false });
  }
  // Index the first accepted proposal at each ID before resolving earlier replies.
  for (const event of ordered) {
    if ((event.type !== 6 && event.type !== 10) || !at(event.note)) continue;
    const { note, view, proposal } = event;
    const raw = algosdk.bytesToBase64(view.txns[0].rawTxID());
    if (states.has(raw)) continue;
    const state: AnyState = {
      note,
      proposal,
      ...(event.type === 10 ? { change: event.change } : {}),
      view,
      proposer: note.sender,
      approvals: new Map(),
      rejects: new Map(),
      withdrawn: false,
      status: 'waiting',
    };
    credit(state, note.sender, proposal.signatures);
    states.set(raw, state);
  }
  for (const event of ordered) {
    if (event.type === 6 || event.type === 10) continue;
    const state = states.get(algosdk.bytesToBase64(event.proposalId));
    if (!state) continue;
    const list = at(state.note);
    if (!list || list !== at(event.note)) continue;
    // Only an approval signs the transaction itself and can predate the proposal.
    if (event.type !== 7 && !isEarlier(state.note, event.note)) continue;
    const { sender } = event.note;
    if (event.type === 7) {
      for (const { account, signer } of list.members) {
        if (
          !state.approvals.has(account) &&
          verifiesApproval(state.view, event.signatures, signer)
        ) {
          credit(state, account, event.signatures);
          break;
        }
      }
    } else if (event.type === 8) {
      if (!state.rejects.has(sender)) state.rejects.set(sender, event.reason);
    } else if (sender === state.proposer) state.withdrawn = true;
  }
  return [...states.values()].map((state) => {
    const list = at(state.note)!;
    const folded = withProposalFacts(state, list, now, facts);
    if ('listAt' in lists) {
      if (
        state.view.kind === 'change' &&
        lists.changes.some((c) => c.txId === state.view.id)
      )
        folded.status = 'changed';
      else if (lists.current?.list !== list) {
        folded.fromEarlierList = true;
        if (
          state.view.kind === 'change' ||
          folded.status === 'waiting' ||
          folded.status === 'scheduled' ||
          folded.status === 'checking' ||
          folded.status === 'sending'
        )
          folded.status = 'membersChanged';
      }
    }
    return folded;
  });
}

export function withWithdrawalCheck<T extends AnyState>(
  state: T,
  unconfirmedWithdraw: boolean | undefined,
  now: number
): T {
  let { status } = state;
  const inFlight = status === 'sending' && state.submittedId !== undefined;
  if (
    !inFlight &&
    (status === 'sending' || status === 'scheduled' || status === 'checking')
  )
    status = readyStatus(state.view.firstValid, now, unconfirmedWithdraw);
  return { ...state, unconfirmedWithdraw, status };
}

export function withProposalFacts<T extends AnyState>(
  state: T,
  list: GroupList,
  now: number,
  facts: ProposalFacts
) {
  const result = facts.submitted?.get(state.view.id);
  const next = status(state, list, now, facts);
  return {
    ...state,
    status: next,
    submittedId:
      result || facts.confirmed?.has(state.view.id) ? state.view.id : undefined,
    reason:
      next === 'notSent' && result?.status === 'rejected'
        ? result.reason
        : undefined,
  };
}
