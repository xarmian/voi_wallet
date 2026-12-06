import { useExperimentalStore } from '@/store/experimentalStore';
import { getActiveNetworkId } from './activeNetwork';
import { DEFAULT_NETWORK_ID, getNetworkConfig } from './config';
import { switchNetworkByPerson } from './switchByPerson';

/**
 * Turn "Show test networks" on or off. Turning it off while a test network is
 * active first switches to the default network, as a switch the person chose
 * (navigation goes back to the tab roots), so the wallet is never left on a
 * network it no longer offers. If that switch fails it throws, and the setting
 * stays on.
 */
export async function setTestNetworksShown(shown: boolean): Promise<void> {
  // A custom network isn't a test network: hiding test networks leaves it.
  const onTestNetwork = () =>
    getNetworkConfig(getActiveNetworkId()).kind === 'testnet';
  if (!shown && onTestNetwork()) {
    await switchNetworkByPerson(DEFAULT_NETWORK_ID);
    // A later switch to another test network won the queue.
    if (onTestNetwork())
      throw new Error('Switch to a mainnet before hiding test networks.');
  }
  useExperimentalStore.getState().setShowTestNetworks(shown);
}
