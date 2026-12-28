import { useLayoutEffect } from 'react';
import { shouldSkipForOffline } from '@/services/network/offline';
import { useWalletStore } from '@/store/walletStore';
import { useScreenActive } from './useScreenActive';

export const BALANCE_POLL_MS = 30_000;

export function useBalanceAutoRefresh(
  accountId: string | undefined,
  enabled: boolean
): void {
  const active = useScreenActive();

  useLayoutEffect(() => {
    if (!enabled || !accountId || !active) return;

    if (!shouldSkipForOffline('home-refresh')) {
      void useWalletStore.getState().loadAccountBalance(accountId);
    }

    const interval = setInterval(() => {
      if (shouldSkipForOffline('home-refresh')) return;
      void useWalletStore.getState().loadAccountBalance(accountId, true);
    }, BALANCE_POLL_MS);

    return () => clearInterval(interval);
  }, [accountId, enabled, active]);
}
