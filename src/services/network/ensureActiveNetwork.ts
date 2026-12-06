import { useNetworkStore } from '@/store/networkStore';
import type { NetworkId } from '@/types/network';
import { assertActiveNetwork, getActiveNetworkId } from './activeNetwork';
import { getNetworkConfig, isNetworkAvailable } from './config';

/**
 * Something is for a network that isn't active. Where it is shown, one row
 * names both networks with a switch and a way out, before anything else.
 */
export interface NetworkGate {
  networkId: NetworkId;
  activeNetworkId: NetworkId;
  /** False for a network the person can't use now: the way out only. */
  canSwitch: boolean;
  /** Why the last switch failed, shown with the row. */
  error?: string;
}

/** The network exists in the registry but the person can't use it now. */
export class NetworkUnavailableError extends Error {
  constructor(networkId: NetworkId) {
    super(`Enable test networks to use ${getNetworkConfig(networkId).name}.`);
    this.name = 'NetworkUnavailableError';
  }
}

/**
 * Make `id` the active network. Returns once the switch has committed
 * (preference saved, network published, caches cleared); the health probe
 * after it runs in the background. Throws NetworkUnavailableError for a
 * network the person can't use, the switch's own error if it fails, and
 * NetworkChangedError when a later switch won the queue.
 */
export async function ensureActiveNetwork(id: NetworkId): Promise<void> {
  if (!isNetworkAvailable(id)) throw new NetworkUnavailableError(id);
  if (getActiveNetworkId() === id) return;
  await useNetworkStore.getState().switchNetworkTurn(id);
  assertActiveNetwork(id);
}
