import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  consumeFreshAuth,
  type FreshAuthCapability,
  type GroupPaymentReason,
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
import { startSubmission } from './submit';
import { verifiesApproval, withProposalFacts } from './proposals';
import type { ProposalBody } from './types';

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
  reason?: GroupPaymentReason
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
  const { list } = live.create;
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
    if (signal?.aborted) throw Error('Payment canceled');
    assertActiveNetwork(networkId);
  }
  check();
  function sign(
    txns: readonly algosdk.Transaction[],
    cap: FreshAuthCapability
  ) {
    check();
    if (!reason) throw Error('Signing needs an authentication reason');
    return SecureKeyManager.signGroupApproval(
      {
        txns,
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
  function post(body: ProposalBody) {
    check();
    return signal
      ? sendProposalNote(account, group, body, maxFee, pin, signal)
      : sendProposalNote(account, group, body, maxFee, pin);
  }
  async function refresh(id: string, signatures: readonly Uint8Array[]) {
    check();
    const updated = await GroupService.syncGroup(ring, group);
    check();
    if (updated.proposalReadFailed) return;
    const state = updated.proposals.find((p) => p.view.id === id);
    if (
      !state ||
      state.withdrawn ||
      state.status === 'sent' ||
      state.approvals.has(account)
    )
      return;
    // The node can confirm the note before the message source lists it.
    if (!verifiesApproval(state.view, signatures, signer)) return;
    const now = await withMessagingDeadline(
      NetworkService.getInstance(networkId).getLastRound(),
      'group round'
    );
    check();
    state.approvals.set(account, { signatures, oldKey: false });
    void startSubmission(state, list, Number(now));
    Object.assign(state, withProposalFacts(state, list, Number(now), {}));
  }
  return { live, sign, post, check, refresh };
}

function available({ live }: Awaited<ReturnType<typeof prepare>>, id: string) {
  const state = live.proposals.find((p) => p.view.id === id);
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
  if (action.live.proposals.some((p) => p.view.id === id))
    throw Error('Proposal already exists');
  const now = await withMessagingDeadline(
    NetworkService.getInstance(messagingNetworkId()).getLastRound(),
    'group round'
  );
  if (
    txns.some((t) =>
      window === 1
        ? now < t.firstValid || now > t.lastValid
        : now >= t.lastValid
    )
  )
    throw Error('Proposal no longer available');
  const signatures = await action.sign(txns, cap);
  const result = await action.post({
    type: 6,
    proposal: {
      window,
      description,
      txns: txns.map((t) => t.toByte()),
      signatures,
    },
  });
  if (result.confirmed)
    await action.refresh(id, signatures).catch(() => undefined);
  return result;
}

export async function approveProposal(input: Reply, cap: FreshAuthCapability) {
  const { id, account } = input;
  const action = await prepare(input, 'approve_group_payment');
  const state = available(action, id);
  if (state.unconfirmedWithdraw) throw Error('Proposal no longer available');
  if (state.approvals.has(account)) throw Error('Already approved');
  const pending = action.live.pendingApprovals;
  const held = pending.get(id);
  if (held) consumeFreshAuth(cap, 'approve_group_payment');
  const signatures = held ?? (await action.sign(state.view.txns, cap));
  action.check();
  pending.set(id, signatures);
  const result = await action.post({
    type: 7,
    proposalId: state.view.txns[0].rawTxID(),
    signatures,
  });
  pending.delete(id);
  if (result.confirmed)
    await action.refresh(id, signatures).catch(() => undefined);
  return result;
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
  const state = action.live.proposals.find((p) => p.view.id === input.id);
  if (
    !state ||
    state.withdrawn ||
    state.status === 'sent' ||
    state.status === 'expired'
  )
    throw Error('Proposal no longer available');
  if (state.proposer !== input.account)
    throw Error('Only the proposer can withdraw');
  return action.post({ type: 9, proposalId: state.view.txns[0].rawTxID() });
}
