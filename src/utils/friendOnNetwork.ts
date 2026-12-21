import { getNetworkConfig } from '@/services/network/config';
import type { NetworkId } from '@/types/network';
import type { Friend } from '@/types/social';
import { safeNetworkName } from './friendLabel';

type NameService = 'Envoi' | 'NFD' | null;
type NetworkFriend = Friend & { nameService: NameService };

export function nameServiceOf(id: NetworkId): NameService {
  const { envoi, names } = getNetworkConfig(id).capabilities;
  if (envoi) return 'Envoi';
  return names?.provider === 'nfd' ? 'NFD' : null;
}

const projections = new WeakMap<Friend, Map<NetworkId, NetworkFriend>>();

/**
 * The display record keeps the field name envoiName so friendLabel,
 * matchingFriends and AddressName can use it for any network's verified name.
 * Only the original record belongs in storage.
 */
export function friendOnNetwork(friend: Friend, id: NetworkId): NetworkFriend {
  let networks = projections.get(friend);
  if (!networks) {
    networks = new Map();
    projections.set(friend, networks);
  }
  const cached = networks.get(id);
  if (cached) return cached;

  const nameService = nameServiceOf(id);
  const entry = nameService === 'NFD' ? friend.networkNames?.[id] : undefined;
  const result = Object.freeze(
    nameService === 'Envoi'
      ? { ...friend, nameService }
      : {
          ...friend,
          nameService,
          envoiName: safeNetworkName(entry?.name),
          avatar: entry?.avatar,
          nameAddress: undefined,
          dismissedNameAddress: undefined,
          bio: undefined,
          socialLinks: undefined,
        }
  );
  networks.set(id, result);
  return result;
}

export function friendsOnNetwork(list: readonly Friend[], id: NetworkId) {
  return list.map((friend) => friendOnNetwork(friend, id));
}
