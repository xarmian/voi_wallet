import { networkByChainId } from '@/services/network/config';
import { safeDappText } from '@/utils/dappText';
import type { QueueDapp, QueueSnapshot } from './requestQueue';
import { describeAge } from './requestTiming';
import type { V1PairingState } from './v1/types';

export function dappHost(dapp?: QueueDapp): string {
  try {
    return new URL(dapp?.url ?? '').hostname || 'Unknown website';
  } catch {
    return 'Unknown website';
  }
}

const SHORT_NAME_MAX = 24;

/** The dApp's name in a sentence: its name, else its host, cut short. */
export function shortDappName(dapp?: QueueDapp): string | null {
  const host = dappHost(dapp);
  const name =
    safeDappText(dapp?.name ?? '') ||
    (host === 'Unknown website' ? '' : safeDappText(host));
  const chars = Array.from(name);
  return chars.length > SHORT_NAME_MAX
    ? `${chars.slice(0, SHORT_NAME_MAX).join('')}…`
    : name || null;
}

export interface WaitingSummary {
  count: number;
  title: string;
  dappLine: string;
  detailLine: string;
  ageLine: string;
  moreLine: string | null;
}

export function buildWaitingSummary(
  snapshot: QueueSnapshot,
  nowMs: number
): WaitingSummary | null {
  const first = snapshot.head ?? snapshot.waiting[0];
  if (!first) return null;
  const count = (snapshot.head ? 1 : 0) + snapshot.waiting.length;
  const name = safeDappText(first.dapp?.name ?? '') || 'Unknown dApp';
  const host = safeDappText(dappHost(first.dapp)) || 'Unknown website';
  const rawNetwork = first.network ?? '';
  const network = safeDappText(
    networkByChainId(rawNetwork)?.name ?? rawNetwork
  );
  const action = first.kind === 'proposal' ? 'Connect' : 'Sign transactions';

  return {
    count,
    title:
      count === 1
        ? 'WalletConnect request waiting'
        : `${count} WalletConnect requests waiting`,
    dappLine: `${name} · ${host}`,
    detailLine: network ? `${network} · ${action}` : action,
    ageLine: describeAge({
      firstSeenMs: first.firstSeenMs,
      sentAtMs: first.sentAtMs,
      nowMs,
    }),
    moreLine: count === 1 ? null : `${count - 1} more`,
  };
}

/** What the lock screen says of a followed link that has no request yet. */
export function pairingLine(state: V1PairingState): string | null {
  if (!state) return null;
  if (state.phase === 'connecting') return 'Connecting to the website...';
  return state.reason === 'unreachable'
    ? "Couldn't connect to the website. Unlock to try again."
    : 'No answer from the website. Unlock to try again.';
}
