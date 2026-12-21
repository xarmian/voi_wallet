import { resetNavigationToTabRoots } from '@/navigation/networkSwitchNavigation';
import { useNetworkStore } from '@/store/networkStore';
import { useWalletStore } from '@/store/walletStore';
import type { NetworkId } from '@/types/network';
import { redactError } from '@/utils/logRedaction';
import { getActiveNetworkId } from './activeNetwork';

/**
 * A switch the person chose (the network pill's sheet, Settings > Network):
 * once it has committed, every tab goes back to its root on the new network
 * and balances refresh in the background. Throws the switch's own error, with
 * navigation untouched. Switches made inside a flow use ensureActiveNetwork,
 * which never resets navigation.
 */
export async function switchNetworkByPerson(id: NetworkId): Promise<void> {
  if (getActiveNetworkId() === id) return;
  await useNetworkStore.getState().switchNetworkTurn(id);
  // A later switch won the queue; the screens now belong to it.
  if (getActiveNetworkId() !== id) return;
  resetNavigationToTabRoots();
  void useWalletStore
    .getState()
    .refreshAllBalances({ force: true })
    .catch((error) => {
      console.warn(
        'Balance refresh after a network switch failed:',
        redactError(error)
      );
    });
}
