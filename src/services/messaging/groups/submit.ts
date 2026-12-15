import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { registerWipeReset } from '@/services/wipe/gate';
import {
  TransactionExpiredError,
  TransactionRejectedError,
  TransactionMaybeSubmittedError,
} from '@/types/network';
import { messagingNetworkId } from '../messagingNetwork';
import { withMessagingDeadline } from '../requestDeadline';
import type { GroupList } from './types';
import type { ProposalState, Submission } from './proposals';

const results = new Map<string, Submission>();
const retryAt = new Map<string, number>();
const running = new Map<string, Promise<Submission>>();
registerWipeReset('group-submissions', () => {
  results.clear();
  retryAt.clear();
  running.clear();
});

function assemble(state: ProposalState, { members, threshold }: GroupList) {
  const metadata = {
    version: 1,
    threshold,
    addrs: members.map((m) => m.signer),
  };
  const group = algosdk.multisigAddress(metadata);
  const approved = members
    .filter((m) => state.approvals.has(m.account))
    .slice(0, threshold);
  return state.view.txns.map((txn, i) => {
    let blob = algosdk.createMultisigTransaction(txn, metadata);
    for (const { account, signer } of approved) {
      const signature = state.approvals.get(account)!.signatures[i];
      blob = algosdk.appendSignRawMultisigSignature(
        blob,
        metadata,
        signer,
        signature
      ).blob;
    }
    const { msig } = algosdk.decodeSignedTransaction(blob);
    if (
      !msig ||
      txn.sender.toString() !== group.toString() ||
      !algosdk.verifyMultisig(txn.bytesToSign(), msig, group.publicKey)
    )
      throw Error('Invalid group approval');
    return blob;
  });
}

async function send(blobs: Uint8Array[], id: string): Promise<Submission> {
  try {
    const result =
      await NetworkService.getInstance(messagingNetworkId()).submitTransaction(
        blobs
      );
    return {
      status: result.confirmed && result.txId === id ? 'confirmed' : 'sending',
    };
  } catch (error) {
    if (error instanceof TransactionRejectedError)
      return { status: 'rejected', reason: error.reason };
    if (error instanceof TransactionExpiredError) return { status: 'expired' };
    if (error instanceof TransactionMaybeSubmittedError)
      return { status: 'uncertain' };
    // A transport failure cannot prove the signed bytes did not land.
    return { status: 'sending' };
  }
}

export async function submitProposal(
  state: ProposalState,
  list: GroupList,
  now: number
) {
  const {
    view: { id, firstValid, lastValid },
  } = state;
  const active = running.get(id);
  if (active) return active;
  const previous = results.get(id);
  if (
    state.withdrawn ||
    state.status === 'sent' ||
    state.approvals.size < list.threshold ||
    now < firstValid ||
    now > lastValid ||
    (previous && previous.status !== 'rejected') ||
    Date.now() < (retryAt.get(id) ?? 0)
  )
    return previous;
  const blobs = assemble(state, list);
  const job = send(blobs, id);
  running.set(id, job);
  try {
    const result = await job;
    if (running.get(id) === job) {
      results.set(id, result);
      if (result.status === 'rejected') retryAt.set(id, Date.now() + 30000);
      else retryAt.delete(id);
    }
    return result;
  } finally {
    if (running.get(id) === job) running.delete(id);
  }
}

export async function submissionStatus(state: ProposalState, now: number) {
  const { id, lastValid } = state.view;
  const previous = results.get(id);
  if (running.has(id)) return { status: 'sending' } as const;
  if (previous?.status === 'confirmed') return previous;
  const network = NetworkService.getInstance(messagingNetworkId());
  let confirmed = false;
  if (previous?.status === 'sending' || previous?.status === 'uncertain') {
    try {
      const info = await withMessagingDeadline(
        network.getAlgodClient().pendingTransactionInformation(id).do(),
        'group confirmation'
      );
      confirmed = !!info.confirmedRound && info.confirmedRound > 0n;
    } catch {
      // A different node might have accepted the payment.
    }
  }
  if (!confirmed && now > lastValid) {
    const indexer = network.getIndexerClient();
    try {
      const { transaction } = await withMessagingDeadline(
        indexer.lookupTransactionByID(id).do(),
        'group transaction'
      );
      confirmed =
        transaction?.id === id &&
        !!transaction.confirmedRound &&
        transaction.confirmedRound <= lastValid;
      if (!confirmed && previous?.status === 'uncertain') return previous;
    } catch (error) {
      if (
        (error as { response?: { status?: number } })?.response?.status !== 404
      )
        return previous;
    }
    if (!confirmed && previous?.status === 'uncertain') {
      const health = await withMessagingDeadline(
        indexer.makeHealthCheck().do(),
        'group indexer round'
      ).catch(() => undefined);
      if (!health || health.round <= lastValid) return previous;
    }
  }
  if (confirmed || now > lastValid) {
    const result: Submission = { status: confirmed ? 'confirmed' : 'expired' };
    if (results.get(id) === previous) results.set(id, result);
    return result;
  }
  return previous;
}
