import { crypto as platformCrypto } from '@/platform';
import { NetworkService } from '@/services/network';
import { messagingNetworkId } from '../messagingNetwork';
import { withMessagingDeadline } from '../requestDeadline';
import { chooseAddress } from './address';
import { findNotes } from './notes';
import type { Member } from './types';

export async function findUnusedAddress(
  members: readonly Member[],
  threshold: number
) {
  const network = NetworkService.getInstance(messagingNetworkId());
  const chosen = await chooseAddress(threshold, members, {
    randomBytes: platformCrypto.getRandomBytes,
    async hasAuthAddress(group) {
      const info = await withMessagingDeadline(
        network.getAccountRekeyInfo(group, true, true),
        'group address'
      );
      if (info.unavailable) throw Error('Group address unavailable');
      return info.isRekeyed;
    },
    async createSenders(address) {
      const notes = await findNotes({ address, role: 'receiver', type: 1 });
      return notes.map(({ sender, authAddr }) => ({
        account: sender,
        signer: authAddr?.toString() ?? sender,
      }));
    },
  });
  if (!chosen)
    throw Error(
      'You already have a group with these people and this approval setting.'
    );
  return chosen;
}
