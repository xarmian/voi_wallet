import { getActiveNetworkId } from '@/services/network/activeNetwork';
import { networkRekeyStatus } from '@/services/wallet/networkRekeyStatus';
import { subscribeRekeyInvalidation } from '@/services/wallet/rekeyStatusInvalidation';
import { errorKind } from '@/utils/logRedaction';
import { useWalletStore } from './walletStore';

/**
 * A rekey invalidation clears the display status (rekeyDisplayStatus) for
 * every account. Without a refill, the account list would show blank labels
 * until something else read the chain. After the clear (in a later turn, so
 * every invalidation listener has run), read each account's status on the
 * active network again, and reload the active account's balance, whose
 * commit carries its chain state. The status service runs two reads at a
 * time. Invalidations in one turn refill once.
 *
 * Returns the stop function.
 */
export function startRekeyRefill(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = subscribeRekeyInvalidation(() => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      refill();
    }, 0);
  });
  return () => {
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}

function refill(): void {
  const { wallet, loadAccountBalance } = useWalletStore.getState();
  if (!wallet) return;
  const active = getActiveNetworkId();
  for (const account of wallet.accounts) {
    networkRekeyStatus.ensure(account.address, [active]).catch((error) => {
      console.warn('[rekeyRefill] status read failed', errorKind(error));
    });
  }
  if (wallet.activeAccountId) {
    loadAccountBalance(wallet.activeAccountId, true).catch((error) => {
      console.warn('[rekeyRefill] balance reload failed', errorKind(error));
    });
  }
}
