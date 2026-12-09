import type { ExitReason } from './requestCoordinator';
import type { SignedSummary } from './signedSummary';

/** How the result card reads: signed or connected, declined, or ended. */
export type ResultTone = 'success' | 'declined' | 'ended';

export interface ResultDescription {
  title: string;
  message?: string;
  tone?: ResultTone;
}

export type ResultKind = 'request' | 'proposal';

const ENDED: ResultDescription = { title: 'Request ended', tone: 'ended' };

// A request is always a signing request (algo_signTxn is the only method with
// a handler); a proposal has no decline string, so it stays neutral.
export function describeClose(
  reason: ExitReason,
  kind: ResultKind
): ResultDescription {
  if (kind === 'request' && reason === 'declined') {
    return {
      title: 'Transaction Request Rejected',
      message: 'Nothing was sent to the dApp.',
      tone: 'declined',
    };
  }
  if (kind === 'proposal' && reason === 'unsupported-chain') {
    return {
      title: 'Network not supported',
      message:
        "This dApp asked to connect on a network Voi Wallet doesn't support. Nothing was shared with it.",
      tone: 'ended',
    };
  }
  return ENDED;
}

/** The title for a signed answer that reached the dApp, by entries listed. */
export function signedTitle(signed?: SignedSummary): string {
  const listed = signed ? signed.entries.length : 1;
  if (listed === 0) return 'Request answered';
  return listed === 1 ? 'Transaction signed' : `${listed} transactions signed`;
}

export function describeApproved(
  kind: ResultKind,
  signed?: SignedSummary
): ResultDescription {
  return kind === 'request'
    ? { title: signedTitle(signed), tone: 'success' }
    : {
        title: 'Success',
        message: 'Successfully connected to dApp',
        tone: 'success',
      };
}
