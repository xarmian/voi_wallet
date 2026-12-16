import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { registerWipeReset } from '@/services/wipe/gate';
import {
  TransactionExpiredError,
  TransactionRejectedError,
  TransactionMaybeSubmittedError,
} from '@/types/network';
import { readAuthAddress } from '../chatKeyRecords';
import { listSigner } from './changeShape';
import { messagingNetworkId } from '../messagingNetwork';
import { withMessagingDeadline } from '../requestDeadline';
import type { GroupList } from './types';
import {
  canonicalSignature,
  type AnyState,
  type Submission,
} from './proposals';

const RETRY_DELAY_MS = 30_000;
const results = new Map<string, Submission>();
const lookupAt = new Map<string, number>();
const retryAt = new Map<string, number>();
const running = new Map<string, Promise<Submission>>();
registerWipeReset('group-submissions', () => {
  results.clear();
  lookupAt.clear();
  retryAt.clear();
  running.clear();
});

function assemble(state: AnyState, { members, threshold }: GroupList) {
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
      if (!canonicalSignature(signature)) throw Error('Invalid group approval');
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
      txn.sender.toString() !== state.note.receiver ||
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

// Assembly runs synchronously so the reader can isolate a bad approval.
// Only the network request outlives the sync that started it.
export function startSubmission(state: AnyState, list: GroupList, now: number) {
  const {
    view: { id, firstValid, lastValid },
  } = state;
  const active = running.get(id);
  if (active) return active;
  const previous = results.get(id);
  if (
    state.fromEarlierList ||
    state.status === 'changed' ||
    state.status === 'membersChanged' ||
    state.withdrawn ||
    state.unconfirmedWithdraw ||
    state.status === 'sent' ||
    state.approvals.size < list.threshold ||
    now < firstValid ||
    now > lastValid ||
    (previous && previous.status !== 'rejected') ||
    Date.now() < (retryAt.get(id) ?? 0)
  )
    return Promise.resolve(previous);
  const blobs = assemble(state, list);
  // Start the cooldown when the retry actually leaves, even if another
  // proposal's lookup delayed submission after a 404.
  if (retryAt.has(id)) retryAt.set(id, Date.now() + RETRY_DELAY_MS);
  async function checkedSend(): Promise<Submission> {
    const expected = listSigner(list);
    const address = state.note.receiver;
    const current = await withMessagingDeadline(
      readAuthAddress(address, { fresh: true }),
      'group signer'
    ).catch(() => undefined);
    if (!current) return { status: 'unchecked' };
    if (current !== expected) {
      state.status = 'membersChanged';
      return { status: 'membersChanged' };
    }
    return send(blobs, id);
  }
  const job = checkedSend().then((result) => {
    if (running.get(id) === job) {
      running.delete(id);
      const settled = results.get(id);
      if (settled?.status === 'confirmed' || settled?.status === 'expired')
        return settled;
      if (result.status === 'unchecked' || result.status === 'membersChanged')
        return result;
      results.set(id, result);
      if (result.status === 'rejected')
        retryAt.set(id, Date.now() + RETRY_DELAY_MS);
      else if (result.status === 'confirmed' || result.status === 'expired')
        retryAt.delete(id);
    }
    return result;
  });
  running.set(id, job);
  return job;
}

export async function submitProposal(
  ...args: Parameters<typeof startSubmission>
) {
  return startSubmission(...args);
}

export async function submissionStatus(
  state: AnyState,
  now: number,
  threshold: number
) {
  const { id, lastValid } = state.view;
  const previous = results.get(id);
  if (previous?.status === 'confirmed' || previous?.status === 'expired')
    return previous;
  function settle(status: 'expired' | 'confirmed'): Submission {
    const result = { status };
    if (results.get(id) === previous) {
      results.set(id, result);
      lookupAt.delete(id);
      retryAt.delete(id);
    }
    return results.get(id) ?? result;
  }
  const sending = { status: 'sending' } as const;
  // Earlier payments may have landed on another device. Check the indexer
  // even during the window, without scheduling a retry on a missing ID.
  if (!state.fromEarlierList && now <= lastValid) {
    if (running.has(id)) return sending;
    if (previous?.status !== 'sending' && previous?.status !== 'uncertain')
      return previous;
    try {
      const network = NetworkService.getInstance(messagingNetworkId());
      const info = await withMessagingDeadline(
        network.getAlgodClient().pendingTransactionInformation(id).do(),
        'group confirmation'
      );
      return info.confirmedRound &&
        info.confirmedRound > 0n &&
        info.confirmedRound <= lastValid
        ? settle('confirmed')
        : previous;
    } catch (error) {
      if (results.get(id) !== previous) return results.get(id);
      if (
        (error as { response?: { status?: number } })?.response?.status ===
          404 &&
        Date.now() >= (retryAt.get(id) ?? 0)
      ) {
        results.delete(id);
        retryAt.set(id, Date.now());
        return undefined;
      }
      return previous;
    }
  }
  // More signatures may arrive later, even for a window that has closed.
  // An earlier payment may have been sent from a device that saw approvals
  // this one didn't, so only the lookup can settle it.
  if (!state.fromEarlierList && state.approvals.size < threshold)
    return { status: 'expired' } as const;
  const pending = previous ?? sending;
  if (Date.now() < (lookupAt.get(id) ?? 0)) return pending;
  lookupAt.set(id, Date.now() + 30000);
  const indexer =
    NetworkService.getInstance(messagingNetworkId()).getIndexerClient();
  try {
    const { transaction } = await withMessagingDeadline(
      indexer.lookupTransactionByID(id).do(),
      'group transaction'
    );
    if (
      transaction?.id === id &&
      transaction.confirmedRound &&
      transaction.confirmedRound > 0n &&
      transaction.confirmedRound <= lastValid
    )
      return settle('confirmed');
    return pending;
  } catch (error) {
    if ((error as { response?: { status?: number } })?.response?.status !== 404)
      throw error;
  }
  const health = await withMessagingDeadline(
    indexer.makeHealthCheck().do(),
    'group indexer round'
  );
  return health.round > lastValid ? settle('expired') : pending;
}
