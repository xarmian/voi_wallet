import { readJoinedGroups } from '@/services/messaging/groups/storage';
import { MultiAccountWalletService } from '@/services/wallet';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { notificationService } from './index';
import { takeAccountSubscribeToken } from './subscribePass';

async function refresh(token = takeAccountSubscribeToken()) {
  if (!notificationService.getDeviceId()) return;
  const epoch = wipeEpoch();
  let wanted: string[] = [];
  await notificationService.removeStaleSubscriptions(async () => {
    const wallet = await MultiAccountWalletService.getCurrentWalletConfirmed();
    if (!wallet) return null;
    const addresses = wallet.accounts.map((account) => account.address);
    const joined = await readJoinedGroups(addresses, true);
    if (!joined) return null;
    const groups = new Set<string>();
    for (const [account, memberships] of joined) {
      const unmuted = memberships.filter((group) => !group.muted);
      if (!unmuted.length) continue;
      const row = await notificationService.getSubscription(account);
      if (row.state === 'error') return null;
      if (row.state === 'present' && row.preferences.messages) {
        for (const group of unmuted) groups.add(group.address);
      }
    }
    // Publish only a complete read. Cleanup can skip the reader or catch its failure.
    wanted = [...groups];
    return [...addresses, ...wanted];
  }, token);
  if (wanted.length && !wipedSince(epoch)) {
    await notificationService.subscribeGroups(wanted, token);
  }
}

let tail = Promise.resolve();
export function refreshGroupSubscriptions(token?: number): Promise<void> {
  tail = tail
    .then(() => refresh(token))
    .catch(() => {
      console.warn('Failed to refresh group subscriptions');
    });
  return tail;
}
