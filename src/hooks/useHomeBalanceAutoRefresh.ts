import { useEffect, useLayoutEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { shouldSkipForOffline } from '@/services/network/offline';
import { useWalletStore } from '@/store/walletStore';

export const HOME_BALANCE_POLL_MS = 30_000;

export function useHomeBalanceAutoRefresh(
  accountId: string | undefined,
  enabled: boolean
): void {
  const focused = useIsFocused();
  const [appState, setAppState] = useState(AppState.currentState);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', setAppState);
    return () => subscription.remove();
  }, []);

  useLayoutEffect(() => {
    // Only a known background or inactive state pauses polling: the launch
    // state can read as unknown until the first change event arrives.
    const paused = appState === 'background' || appState === 'inactive';
    if (!enabled || !accountId || !focused || paused) return;

    if (!shouldSkipForOffline('home-refresh')) {
      void useWalletStore.getState().loadAccountBalance(accountId);
    }

    const interval = setInterval(() => {
      if (shouldSkipForOffline('home-refresh')) return;
      void useWalletStore.getState().loadAccountBalance(accountId, true);
    }, HOME_BALANCE_POLL_MS);

    return () => clearInterval(interval);
  }, [accountId, enabled, focused, appState]);
}
