import algosdk from 'algosdk';
import { verifyEd25519 } from '@/utils/ed25519';
import { isEarlier } from '../chatKeys';
import type { ProposalView } from './proposalShape';
import type { GroupList, GroupNote, Proposal, ProposalBody } from './types';

export type ProposalEvent = { kind: 'proposal'; note: GroupNote } & (
  | { type: 6; proposal: Proposal; view: ProposalView }
  | Exclude<ProposalBody, { type: 6 }>
);
export type Submission =
  | { status: 'sending' | 'confirmed' | 'uncertain' | 'expired' }
  | { status: 'rejected'; reason: string };
export interface ProposalFacts {
  confirmed?: ReadonlySet<string>;
  submitted?: ReadonlyMap<string, Submission>;
  auth?: ReadonlyMap<string, string>;
}
export interface ProposalState {
  note: GroupNote;
  proposal: Proposal;
  proposer: string;
  view: ProposalView;
  approvals: Map<
    string,
    { signatures: readonly Uint8Array[]; oldKey: boolean }
  >;
  rejects: Map<string, string>;
  withdrawn: boolean;
  unconfirmedWithdraw?: boolean;
  submittedId?: string;
  reason?: string;
  status:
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
  view: ProposalView,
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
  state: ProposalState,
  list: GroupList,
  now: number,
  facts: ProposalFacts
): ProposalState['status'] {
  const { id, firstValid, lastValid } = state.view;
  const result = facts.submitted?.get(id);
  if (facts.confirmed?.has(id) || result?.status === 'confirmed') return 'sent';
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

export function proposalStates(
  notes: readonly ProposalEvent[],
  list: GroupList,
  now: number,
  facts: ProposalFacts = {}
): ProposalState[] {
  const ordered = notes
    .slice()
    .sort((a, b) => a.note.round - b.note.round || a.note.intra - b.note.intra);
  const states = new Map<string, ProposalState>();
  const members = new Map(list.members.map((m) => [m.account, m]));
  function credit(
    state: ProposalState,
    account: string,
    signatures: readonly Uint8Array[]
  ) {
    const current = facts.auth?.get(account);
    state.approvals.set(account, {
      signatures,
      oldKey: current !== undefined && current !== members.get(account)?.signer,
    });
  }
  // Index the first accepted proposal at each ID before resolving earlier replies.
  for (const event of ordered) {
    if (event.type !== 6) continue;
    const { note, view, proposal } = event;
    const raw = algosdk.bytesToBase64(view.txns[0].rawTxID());
    if (states.has(raw)) continue;
    const state: ProposalState = {
      note,
      proposal,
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
    if (event.type === 6) continue;
    const state = states.get(algosdk.bytesToBase64(event.proposalId));
    if (!state) continue;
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
  return [...states.values()].map((state) =>
    withProposalFacts(state, list, now, facts)
  );
}

export function withWithdrawalCheck(
  state: ProposalState,
  unconfirmedWithdraw: boolean | undefined,
  now: number
): ProposalState {
  let { status } = state;
  const inFlight = status === 'sending' && state.submittedId !== undefined;
  if (
    !inFlight &&
    (status === 'sending' || status === 'scheduled' || status === 'checking')
  )
    status = readyStatus(state.view.firstValid, now, unconfirmedWithdraw);
  return { ...state, unconfirmedWithdraw, status };
}

export function withProposalFacts(
  state: ProposalState,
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
