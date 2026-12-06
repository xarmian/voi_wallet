import { networkWithCapability } from '@/services/network/config';
import type { NetworkId } from '@/types/network';

/**
 * The network that declares messaging. Messages and key registrations are
 * signed and read there; signing also requires it to be the active network.
 */
export function messagingNetworkId(): NetworkId {
  const id = networkWithCapability('messaging');
  if (!id) throw new Error('No network offers messaging.');
  return id;
}
