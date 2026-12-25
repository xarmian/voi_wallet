import type { QueueDapp } from '@/services/walletconnect/requestQueue';
import type { SignedSummary } from '@/services/walletconnect/signedSummary';
import type { V1PairingState } from '@/services/walletconnect/v1/types';
import { dappHost } from '@/services/walletconnect/waitingSummary';
import { findNetworkConfig, hasExplorer } from '@/services/network/config';
import { getTransactionUrl } from '@/utils/blockExplorer';
import { safeDappText } from '@/utils/signingSummary';

export const HOST_DONE_LABEL = 'Done';
export const HOST_NEXT_LABEL = 'Next request';

/** The card's one action: Done, or Next request while others wait. */
export function resultActionLabel(waiting: number): string {
  return waiting > 0 ? HOST_NEXT_LABEL : HOST_DONE_LABEL;
}

export const PAIRING_CANCEL_LABEL = 'Cancel';
export const PAIRING_RETRY_LABEL = 'Try again';
export const PAIRING_CLOSE_LABEL = 'Close';

/** The card of a followed link that has no request to review yet. */
export function pairingCopy(state: NonNullable<V1PairingState>): {
  title: string;
  message: string;
} {
  if (state.phase === 'connecting') {
    return {
      title: 'Connecting to the website',
      message: 'This can take a few seconds.',
    };
  }
  return state.reason === 'unreachable'
    ? {
        title: "Couldn't connect",
        message: 'Check your internet connection, then try again.',
      }
    : {
        title: 'No answer from the website',
        message:
          'Try again, or go back to the website and open the link again.',
      };
}

const RETURN_NAME_MAX = 24;

/** The dApp's name for the return copy: its name, else its host, cut short. */
function returnName(dapp: QueueDapp | undefined): string {
  const host = dappHost(dapp);
  const name =
    safeDappText(dapp?.name ?? '') ||
    (host === 'Unknown website' ? '' : safeDappText(host)) ||
    'the dApp';
  const chars = Array.from(name);
  return chars.length > RETURN_NAME_MAX
    ? `${chars.slice(0, RETURN_NAME_MAX).join('')}…`
    : name;
}

/** The button that returns the person to the dApp. */
export function returnLabel(dapp: QueueDapp | undefined): string {
  return `Back to ${returnName(dapp)}`;
}

/** Shown when the wallet cannot return to the dApp itself. */
export function returnHint(dapp: QueueDapp | undefined): string {
  return `Return to ${returnName(dapp)} to continue.`;
}

/** Shown when opening the dApp failed. */
export function returnFailedLine(dapp: QueueDapp | undefined): string {
  return `Couldn't open ${returnName(dapp)}. Return to it yourself.`;
}

export function waitingLine(waiting: number): string | null {
  if (waiting <= 0) return null;
  return `${waiting} more request${waiting === 1 ? '' : 's'} waiting.`;
}

export interface SignedRow {
  label: string;
  /** The full id, for copying and the explorer link; null when unreadable. */
  txId: string | null;
  idLine: string;
  /** Built from the registry template and the local id only. */
  explorerUrl: string | null;
}

export interface SignedCardCopy {
  sentLine: string;
  partialLine: string | null;
  rows: SignedRow[];
  note: string | null;
}

const shortId = (id: string): string =>
  id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-8)}` : id;

/** The body of the card for a signed answer that reached the dApp. */
export function signedCardCopy(
  signed: SignedSummary,
  dapp: QueueDapp | undefined
): SignedCardCopy {
  const name =
    safeDappText(dapp?.name ?? '') ||
    safeDappText(dappHost(dapp)) ||
    'the dApp';
  const network = findNetworkConfig(signed.networkId)?.name;
  const n = signed.entries.length;
  const explorer = hasExplorer(signed.networkId);
  return {
    sentLine: network ? `Sent to ${name} on ${network}.` : `Sent to ${name}.`,
    partialLine:
      n < signed.total
        ? `This wallet signed ${n} of the ${signed.total} transactions in this request.`
        : null,
    rows: signed.entries.map((entry) => ({
      label: entry.amount
        ? `${entry.typeLabel} · ${entry.amount}`
        : entry.typeLabel,
      txId: entry.txId,
      idLine: entry.txId ? `ID ${shortId(entry.txId)}` : 'ID unavailable',
      explorerUrl:
        explorer && entry.txId
          ? getTransactionUrl(entry.txId, signed.networkId)
          : null,
    })),
    note:
      n === 0
        ? null
        : n === 1
          ? `${name} submits it to the network. The explorer shows it once it's submitted.`
          : `${name} submits them to the network. The explorer shows them once they're submitted.`,
  };
}
