import {
  buildChange,
  classifyChange,
  listSigner,
  type ChangeView,
} from './changeShape';
import { listBytes, parseList, proposalBytes } from './groupKeys';
import { displayList } from './trust';
import { GroupMemberError, readMember } from './create';
import { sameBytes } from '@/services/transactions/groupAssembly';
import { getNetworkConfig } from '@/services/network/config';
import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  consumeFreshAuth,
  type FreshAuthCapability,
  type GroupApprovalReason,
} from '@/services/secure/freshAuth';
import { SecureKeyManager } from '@/services/secure/keyManager';
import messaging from '../index';
import { readAuthAddress } from '../chatKeyRecords';
import { messagingNetworkId } from '../messagingNetwork';
import { withMessagingDeadline } from '../requestDeadline';
import { GroupService } from './index';
import { readGroupFile, sameCreate } from './groupFile';
import { readAccountGroups } from './storage';
import { sendProposalNote } from './send';
import type { ProposalNote, GroupList } from './types';
import { classifyProposal } from './proposalShape';
import {
  openGroupSession,
  publishProposals,
  type LocalProposal,
  type OpenGroup,
  type NoteSubmit,
} from './session';
import { checkSend } from './sendReads';
import { MessageFeeChangedError } from '../types';
import {
  TransactionExpiredError,
  TransactionRejectedError,
} from '@/types/network';

interface Action {
  account: string;
  group: string;
  maxFee: bigint;
  pin?: string;
  signal?: AbortSignal;
}
type Reply = Action & { id: string };
type Draft = Action & {
  txns: readonly algosdk.Transaction[];
  description: string;
  window: 1 | 2;
};

async function prepare(
  { account, group, pin, signal, maxFee }: Action,
  reason?: GroupApprovalReason
) {
  const local = (await readAccountGroups(account)).groups[group];
  if (local?.state !== 'joined') throw Error('Group not joined');
  const file = await readGroupFile(group);
  if (
    !file ||
    local.createIntra === undefined ||
    !sameCreate(local, file.create)
  )
    throw Error('Group changed');
  const networkId = messagingNetworkId();
  const ring = await messaging.getKeyRing(account, { pin });
  const live = await GroupService.syncGroup(ring, group);
  if (live.proposalReadFailed) throw Error('Proposal no longer available');
  if (live.create.note.txId !== file.create.txId) throw Error('Group changed');
  const active = live.lists.current;
  if (!active || live.historyStatus !== 'ok' || live.membership !== 'member')
    throw Error('Group signing key or history unavailable');
  const { list } = active;
  const groupSigner = await withMessagingDeadline(
    readAuthAddress(group, { fresh: true }),
    'group signer'
  );
  if (listSigner(list) !== groupSigner)
    throw Error('Group signing key changed');
  const revision = live.lists.changes.at(-1)?.txId;
  const member = list.members.find((m) => m.account === account);
  if (!member) throw Error('Group member unavailable');
  const { signer } = member;
  if (
    reason &&
    (await withMessagingDeadline(
      readAuthAddress(account, { fresh: true }),
      'group signer'
    )) !== signer
  )
    throw Error('Your signing key has changed.');
  function check() {
    if (!AppLockSignal.isUnlocked() || live.revoked || ring.revoked)
      throw Error('Wallet locked');
    if (
      live.historyStatus !== 'ok' ||
      live.lists.changes.at(-1)?.txId !== revision
    )
      throw Error('Group changed');
    if (signal?.aborted) throw Error('Payment canceled');
    assertActiveNetwork(networkId);
  }
  check();
  function sign(
    txns: readonly algosdk.Transaction[],
    cap: FreshAuthCapability,
    change?: Uint8Array
  ) {
    check();
    if (!reason) throw Error('Signing needs an authentication reason');
    return SecureKeyManager.signGroupApproval(
      {
        txns,
        group,
        groupSigner,
        ...(change ? { change, current: active!.raw ?? listBytes(list) } : {}),
        threshold: list.threshold,
        signers: list.members.map((m) => m.signer),
        signer,
        networkId,
        reason,
        signal,
      },
      cap,
      pin
    );
  }
  function post(body: ProposalNote) {
    check();
    return signal
      ? sendProposalNote(account, group, body, maxFee, pin, signal)
      : sendProposalNote(account, group, body, maxFee, pin);
  }
  return { live, sign, post, check, active, groupSigner };
}

function available({ live }: Awaited<ReturnType<typeof prepare>>, id: string) {
  const state = live.allProposals.find((p) => p.view.id === id);
  if (
    !state ||
    state.withdrawn ||
    (state.status !== 'waiting' && state.status !== 'scheduled')
  )
    throw Error('Proposal no longer available');
  return state;
}

export async function proposeToGroup(input: Draft, cap: FreshAuthCapability) {
  const { window, description } = input;
  const txns = input.txns.map((tx) =>
    algosdk.decodeUnsignedTransaction(tx.toByte())
  );
  const id = txns[0]?.txID();
  if (
    !id ||
    (window !== 1 && window !== 2) ||
    new TextEncoder().encode(description).length > 140
  )
    throw Error('Invalid proposal');
  const action = await prepare(input, 'propose_group_payment');
  const { live } = action;
  if (
    live.localProposals.has(id) ||
    live.allProposals.some((p) => p.view.id === id)
  )
    throw Error('Proposal already exists');
  const networkId = messagingNetworkId();
  const network = NetworkService.getInstance(networkId);
  const config = getNetworkConfig(networkId);
  const [now, params] = await Promise.all([
    withMessagingDeadline(network.getLastRound(), 'group round'),
    withMessagingDeadline(network.getSuggestedParams(), 'group minimum fee'),
  ]);
  const view = classifyProposal(txns, {
    group: input.group,
    genesisID: config.genesisId,
    genesisHash: algosdk.base64ToBytes(config.genesisHash),
    minFee: BigInt(params.minFee),
  });
  if (
    view.kind === 'unsupported' ||
    (window === 1
      ? now < view.firstValid || now > view.lastValid
      : now >= view.lastValid)
  )
    throw Error('Proposal no longer available');
  const signatures = await action.sign(txns, cap);
  action.check();
  const local: LocalProposal = {
    view,
    revision: live.lists.changes.at(-1)?.txId,
    proposal: {
      window,
      description,
      txns: txns.map((t) => t.toByte()),
      signatures,
    },
    status: 'posting',
    maxFee: input.maxFee,
  };
  live.localProposals.set(id, local);
  return postLocal(input, live, local);
}

export const PROPOSAL_DELAY_MS = 60_000;

type NoteResult = { txId: string; confirmed: boolean };

// The node refused these exact bytes, so they can never land. A resubmit
// throws the network error itself; a first send wraps it as the cause.
function refused(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  return [error, cause].some(
    (e) =>
      e instanceof TransactionRejectedError ||
      e instanceof TransactionExpiredError
  );
}

// Release the screen and its authentication capability at network handoff.
// Confirmation can finish after the screen's focus signal has been canceled.
function atHandoff(
  send: (submitted: NoteSubmit) => Promise<NoteResult>,
  onSubmit: NoteSubmit
) {
  let release!: (result: NoteResult) => void;
  const handedOff = new Promise<NoteResult>((resolve) => {
    release = resolve;
  });
  const settled = send((txId, lastValid, signed) => {
    onSubmit(txId, lastValid, signed);
    release({ txId, confirmed: false });
  });
  return Promise.race([handedOff, settled]);
}

function postLocal(
  { account, group, signal, pin }: Omit<Action, 'maxFee'>,
  live: OpenGroup,
  local: LocalProposal
) {
  const { id } = local.view;
  const current = () => live.localProposals.get(id) === local;
  const body: ProposalNote = local.change
    ? {
        type: 10,
        proposal: local.proposal,
        change: local.change,
      }
    : { type: 6, proposal: local.proposal };
  async function send(submitted: NoteSubmit) {
    let signed = local.signed;
    if (signed) {
      const now = await withMessagingDeadline(
        NetworkService.getInstance(messagingNetworkId()).getLastRound(),
        'group round'
      );
      // The node checks the next round, so a note whose last valid round has
      // been reached can never land, and a retry signs a new one.
      if (now >= signed.lastValid) {
        local.signed = undefined;
        signed = undefined;
      }
    }
    if (!signed)
      return sendProposalNote(
        account,
        group,
        body,
        local.maxFee,
        pin,
        signal,
        submitted
      );
    const plan = await checkSend(
      account,
      group,
      proposalBytes(body).length - 1
    );
    plan.ctx.check();
    if (!current() || signal?.aborted || plan.ctx.live !== live)
      throw Error('Group changed');
    if (
      plan.decision.kind !== 'send' ||
      plan.latest?.note.txId !== signed.key
    ) {
      // The held note no longer matches the group key, so a retry signs a new one.
      local.signed = undefined;
      throw Error('Group changed');
    }
    submitted(signed.txId, signed.lastValid, signed);
    return signed.resubmit();
  }
  return atHandoff(
    async (submitted) => {
      try {
        const result = await send(submitted);
        if (current() && local.status === 'posting') {
          local.txId ??= result.txId;
          if (result.confirmed) {
            local.status = 'waiting';
            local.confirmedAt = Date.now();
            local.signed = undefined;
          }
          publishProposals(account, live);
        }
        return result;
      } catch (error) {
        const lost = refused(error);
        if (
          current() &&
          local.status === 'posting' &&
          (local.submittedAt === undefined || lost)
        ) {
          local.status = 'failed';
          if (lost) local.signed = undefined;
          if (error instanceof MessageFeeChangedError) local.maxFee = error.fee;
          publishProposals(account, live);
        }
        return { confirmed: false, txId: local.txId ?? '' };
      }
    },
    (txId, lastValid, signed) => {
      if (!current()) return;
      local.txId = txId;
      local.lastValid = lastValid;
      local.submittedAt = Date.now();
      local.signed = signed && { txId, lastValid, ...signed };
      publishProposals(account, live);
    }
  );
}

type LocalAction = Pick<Reply, 'account' | 'group' | 'id' | 'signal'>;
export async function retryProposal(input: LocalAction) {
  const { account, group, id } = input;
  const live = openGroupSession(account, group);
  const local = live?.localProposals.get(id);
  if (!live || local?.status !== 'failed' || !AppLockSignal.isUnlocked())
    return;
  // A late response from the previous attempt cannot change this one.
  if (local.revision !== live.lists.changes.at(-1)?.txId) return;
  if (local.view.kind === 'change') {
    if (!local.change) return;
    const action = await prepare(
      { ...input, maxFee: local.maxFee },
      'propose_group_change'
    );
    const view = await checkChange(
      action,
      local.view.txn,
      local.change,
      local.proposal.window
    );
    if (
      action.live !== live ||
      view.id !== id ||
      live.localProposals.get(id) !== local ||
      local.revision !== live.lists.changes.at(-1)?.txId
    )
      return;
  }
  const retry: LocalProposal = {
    revision: local.revision,
    view: local.view,
    change: local.change,
    proposal: local.proposal,
    maxFee: local.maxFee,
    signed: local.signed,
    status: 'posting',
  };
  live.localProposals.set(id, retry);
  publishProposals(account, live);
  return postLocal(input, live, retry);
}

export function discardProposal({ account, group, id }: LocalAction) {
  const live = openGroupSession(account, group);
  const local = live?.localProposals.get(id);
  if (!live || !local) return;
  const delayed =
    local.status === 'posting' &&
    local.submittedAt !== undefined &&
    Date.now() - local.submittedAt >= PROPOSAL_DELAY_MS;
  if (local.status !== 'failed' && !delayed) return;
  live.localProposals.delete(id);
  publishProposals(account, live);
}

export async function approveProposal(input: Reply, cap: FreshAuthCapability) {
  const { id, account } = input;
  const action = await prepare(input, 'approve_group_payment');
  const { live } = action;
  const state = available(action, id);
  if (state.view.kind === 'change') throw Error('Invalid payment proposal');
  if (state.unconfirmedWithdraw) throw Error('Proposal no longer available');
  if (state.approvals.has(account) || live.localApprovals.has(id))
    throw Error('Already approved');
  return postApproval(input, action, state.view.txns, cap);
}

async function postApproval(
  input: Reply,
  action: Awaited<ReturnType<typeof prepare>>,
  txns: readonly algosdk.Transaction[],
  cap: FreshAuthCapability,
  change?: Uint8Array
) {
  const { id, account, group, maxFee, pin, signal } = input;
  const { live } = action;
  const pending = live.pendingApprovals;
  const held = pending.get(id);
  if (held)
    consumeFreshAuth(
      cap,
      change ? 'approve_group_change' : 'approve_group_payment'
    );
  const signatures = held ?? (await action.sign(txns, cap, change));
  action.check();
  pending.set(id, signatures);
  let handedOff = false;
  // This attempt's own entry: a late result from an earlier attempt that
  // reused the same held signatures must not clear it.
  let attempt:
    | {
        txId: string;
        lastValid?: bigint;
        signatures: typeof signatures;
      }
    | undefined;
  function markApproved(txId: string, lastValid?: bigint) {
    handedOff = true;
    if (pending.get(id) !== signatures) return;
    pending.delete(id);
    attempt = { txId, lastValid, signatures };
    live.localApprovals.set(id, attempt);
    publishProposals(account, live);
  }
  return atHandoff(async (submitted) => {
    try {
      const result = await sendProposalNote(
        account,
        group,
        {
          type: 7,
          proposalId: txns[0].rawTxID(),
          signatures,
        },
        maxFee,
        pin,
        signal,
        submitted
      );
      if (!handedOff) markApproved(result.txId);
      return result;
    } catch (error) {
      if (!handedOff) publishProposals(account, live);
      else if (
        refused(error) &&
        attempt &&
        live.localApprovals.get(id) === attempt
      ) {
        live.localApprovals.delete(id);
        pending.set(id, signatures);
        publishProposals(account, live);
      }
      throw error;
    }
  }, markApproved);
}

export async function rejectProposal(input: Reply & { reason: string }) {
  const action = await prepare(input);
  const state = available(action, input.id);
  return action.post({
    type: 8,
    proposalId: state.view.txns[0].rawTxID(),
    reason: input.reason,
  });
}

export async function withdrawProposal(input: Reply) {
  const action = await prepare(input);
  const state = action.live.allProposals.find((p) => p.view.id === input.id);
  if (
    !state ||
    state.fromEarlierList ||
    state.withdrawn ||
    state.status === 'sent' ||
    state.status === 'changed' ||
    state.status === 'membersChanged' ||
    state.status === 'expired'
  )
    throw Error('Proposal no longer available');
  if (state.proposer !== input.account)
    throw Error('Only the proposer can withdraw');
  return action.post({ type: 9, proposalId: state.view.txns[0].rawTxID() });
}

type ChangeDraft = Action & {
  newList: GroupList;
  current?: Uint8Array;
  reviewedId?: string;
  params: algosdk.SuggestedParams;
  window: { window: 1 | 2; firstValid: bigint; lastValid: bigint };
  description: string;
};
export class MemberKeyChangedError extends Error {
  constructor(readonly account: string) {
    super("A member's key changed since this was proposed. Propose again.");
  }
}

export async function checkEntries(view: ChangeView) {
  const entries = [...view.added, ...view.updated.map((u) => u.after)];
  for (const entry of entries) {
    const fresh = await readMember(entry.account).catch((error) => {
      // Not read or not verified, so nothing is known to have changed.
      if (
        error instanceof GroupMemberError &&
        (error.reason === 'failed' || error.reason === 'unchecked')
      )
        throw error;
      return undefined;
    });
    if (
      !fresh ||
      fresh.signer !== entry.signer ||
      !sameBytes(fresh.chatKey, entry.chatKey)
    )
      throw new MemberKeyChangedError(entry.account);
  }
}

async function checkChange(
  action: Awaited<ReturnType<typeof prepare>>,
  tx: algosdk.Transaction,
  change: Uint8Array,
  window: 1 | 2
) {
  const { active, groupSigner } = action;
  const network = NetworkService.getInstance(messagingNetworkId());
  const config = getNetworkConfig(messagingNetworkId());
  const params = await withMessagingDeadline(
    network.getSuggestedParams(),
    'group minimum fee'
  );
  const view = classifyChange(tx.toByte(), change, {
    group: active.note.receiver,
    current: active.raw ?? listBytes(active.list),
    groupSigner,
    genesisID: config.genesisId,
    genesisHash: algosdk.base64ToBytes(config.genesisHash),
    minFee: BigInt(params.minFee),
  });
  if (view.kind !== 'change') throw Error('Unsupported group change');
  view.list = displayList(view.list);
  await checkEntries(view);
  const now = await withMessagingDeadline(
    network.getLastRound(),
    'group round'
  );
  if (
    window === 1
      ? now < view.firstValid || now > view.lastValid
      : window !== 2 || now >= view.lastValid
  )
    throw Error('Proposal no longer available');
  action.check();
  return view;
}
export async function proposeChange(
  input: ChangeDraft,
  cap: FreshAuthCapability
) {
  const { description, group } = input;
  const window = { ...input.window };
  const params = {
    ...input.params,
    genesisHash: input.params.genesisHash?.slice(),
  };
  const { threshold } = input.newList;
  const members = input.newList.members.map((m) => ({
    ...m,
    chatKey: m.chatKey.slice(),
  }));
  if (new TextEncoder().encode(description).length > 140)
    throw Error('Invalid proposal');
  const action = await prepare(input, 'propose_group_change');
  const raw = action.active.raw ?? listBytes(action.active.list);
  const current = parseList(raw);
  if (!current) throw Error('Invalid group list');
  const change = listBytes({ name: current.name, threshold, members });
  const next = parseList(change);
  if (!next) throw Error('Invalid proposal');
  const txn = buildChange(group, current, next, params, window);
  const view = await checkChange(action, txn, change, window.window);
  if (
    (input.reviewedId && input.reviewedId !== view.id) ||
    (input.current && !sameBytes(input.current, raw))
  )
    throw Error('Group changed');
  const { live } = action;
  if (
    live.localProposals.has(view.id) ||
    live.allProposals.some((p) => p.view.id === view.id)
  )
    throw Error('Proposal already exists');
  const signatures = await action.sign(view.txns, cap, change);
  action.check();
  const local: LocalProposal = {
    view,
    change,
    revision: live.lists.changes.at(-1)?.txId,
    status: 'posting',
    maxFee: input.maxFee,
    proposal: {
      window: window.window,
      description,
      txns: [view.txn.toByte()],
      signatures,
    },
  };
  live.localProposals.set(view.id, local);
  return postLocal(input, live, local);
}
export async function approveChange(input: Reply, cap: FreshAuthCapability) {
  const { id, account } = input;
  const action = await prepare(input, 'approve_group_change');
  const state = available(action, id);
  if (
    state.view.kind !== 'change' ||
    !state.change ||
    state.unconfirmedWithdraw
  )
    throw Error('Proposal no longer available');
  if (state.approvals.has(account) || action.live.localApprovals.has(id))
    throw Error('Already approved');
  const change = state.change;
  const view = await checkChange(
    action,
    state.view.txn,
    change,
    state.proposal.window
  );
  if (view.id !== id) throw Error('Group changed');
  return postApproval(input, action, view.txns, cap, change);
}
