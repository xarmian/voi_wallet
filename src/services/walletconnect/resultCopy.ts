import type { ExitReason } from './requestCoordinator';
import type { QueueDapp } from './requestQueue';
import type { SignedSummary } from './signedSummary';
import { shortDappName } from './waitingSummary';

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

/** What the card of a connected site says. */
export function goBackLine(dapp?: QueueDapp): string {
  return `Go back to ${shortDappName(dapp) ?? 'the site'} to continue.`;
}

export function describeApproved(
  kind: ResultKind,
  signed?: SignedSummary,
  dapp?: QueueDapp
): ResultDescription {
  return kind === 'request'
    ? { title: signedTitle(signed), tone: 'success' }
    : {
        title: 'Approved',
        message: goBackLine(dapp),
        tone: 'success',
      };
}
