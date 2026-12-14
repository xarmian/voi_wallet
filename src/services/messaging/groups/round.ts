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
  // A read already in flight may predate this note.
  const attempts = pending ? 2 : 1;
  for (let i = 0; i < attempts; i++) {
    const read = (pending ??= withMessagingDeadline(
      NetworkService.getInstance(messagingNetworkId()).getLastRound(),
      'group node round'
    ));
    try {
      const tip = await read;
      if (wipedSince(epoch)) throw Error('Group data was wiped');
      if (tip > highest) highest = tip;
      if (round <= highest) return;
    } finally {
      if (pending === read) pending = undefined;
    }
  }
  throw Error('Group note ahead of node');
}
