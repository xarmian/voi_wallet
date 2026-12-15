import { NetworkService } from '@/services/network';
import { messagingNetworkId } from '../messagingNetwork';
import { withMessagingDeadline } from '../requestDeadline';
import { onGroupSessionCleared } from './session';

let estimate: Promise<number> | undefined;
onGroupSessionCleared(() => {
  estimate = undefined;
});

async function measure() {
  const network = NetworkService.getInstance(messagingNetworkId());
  const tip = await withMessagingDeadline(network.getLastRound(), 'group tip');
  const timestamp = async (round: bigint) => {
    const response = await withMessagingDeadline(
      network.getAlgodClient().block(round).headerOnly(true).do(),
      'block header'
    );
    return response.block.header.timestamp;
  };
  const [end, start] = await Promise.all([
    timestamp(tip),
    timestamp(tip - 10000n),
  ]);
  const seconds = Number(end - start) / 10000;
  if (!Number.isFinite(seconds) || seconds <= 0)
    throw Error('Invalid block interval');
  return seconds;
}

export function blockTime() {
  return (estimate ??= measure().catch(() => 2.74));
}

/** Block time is in seconds. Both wall clock times are in milliseconds. */
export function proposalWindow(
  tip: number | bigint,
  seconds: number,
  now: number,
  until?: number
) {
  const first = BigInt(tip);
  if (until === undefined)
    return { window: 1 as const, firstValid: first, lastValid: first + 1000n };
  const delay = until - now;
  if (
    !Number.isFinite(delay) ||
    delay < 3600000 ||
    delay > 7 * 86400000 ||
    !Number.isFinite(seconds) ||
    seconds <= 0
  )
    throw Error('Choose a time between one hour and seven days from now.');
  const lastValid = first + BigInt(Math.round(delay / (seconds * 1000)));
  return { window: 2 as const, firstValid: lastValid - 1000n, lastValid };
}
