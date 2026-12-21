import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { friendOnNetwork } from '@/utils/friendOnNetwork';
import { verifiedEnvoiName } from '@/utils/friendLabel';
import { findFriendByAddress, useFriendsStore } from './friendsStore';

// Thread metadata may use only a network name, never a private label.
export function friendNetworkName(address: string): string | undefined {
  const friend = findFriendByAddress(
    useFriendsStore.getState().friends,
    address
  );
  return (
    friend && verifiedEnvoiName(friendOnNetwork(friend, messagingNetworkId()))
  );
}
