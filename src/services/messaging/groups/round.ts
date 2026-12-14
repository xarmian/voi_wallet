import { NetworkService } from '@/services/network';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { messagingNetworkId } from '../messagingNetwork';
import { withMessagingDeadline } from '../requestDeadline';

let highest = 0n;
let pending: Promise<bigint> | undefined;
registerWipeReset('group-round', () => {
  highest = 0n;
  pending = undefined;
});

export async function checkGroupRound(round: number | bigint) {
  if (round <= highest) return;
  const epoch = wipeEpoch();
  const read = (pending ??= withMessagingDeadline(
    NetworkService.getInstance(messagingNetworkId()).getLastRound(),
    'group node round'
  ));
  try {
    const tip = await read;
    if (wipedSince(epoch)) throw Error('Group data was wiped');
    if (tip > highest) highest = tip;
    if (round > highest) throw Error('Group note ahead of node');
  } finally {
    if (pending === read) pending = undefined;
  }
}
