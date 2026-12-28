import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useScreenActive } from '@/hooks/useScreenActive';
import {
  currentEntries,
  networkRekeyStatus,
  summarizeEntries,
} from '@/services/wallet/networkRekeyStatus';
import { useNetworkStore } from './networkStore';

// This watches the configured list, independent of the selected network.
networkRekeyStatus.setNetworks(useNetworkStore.getState().availableNetworks);
useNetworkStore.subscribe((state) => {
  networkRekeyStatus.setNetworks(state.availableNetworks);
});

/**
 * Only the requested address is fetched, after its initial frame and only
 * while its screen is in view: what expired meanwhile is read on return. An
 * answer that expires stays until its re-read settles, so what it shows does
 * not go away and come back. An invalidation or another address drops it at
 * once.
 */
export function useNetworkRekeyStatus(address: string) {
  const active = useScreenActive();
  const networks = useStore(
    networkRekeyStatus.store,
    (state) => state.networks
  );
  const entries = useStore(
    networkRekeyStatus.store,
    useShallow((state) =>
      networks.map((network) => state.entries[`${address}:${network}`])
    )
  );
  const compute = (shown?: ReturnType<typeof currentEntries>) => {
    const next = currentEntries(entries, shown);
    const result = summarizeEntries(networks, next);
    return { address, networks, entries, shown: next, result };
  };
  const [state, setState] = useState(() => compute());
  let current = state;
  const reset = state.address !== address || state.networks !== networks;
  if (reset || state.entries !== entries) {
    current = compute(reset ? undefined : state.shown);
    setState(current);
  }
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        void networkRekeyStatus.ensure(address);
      }, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [active, address, networks, entries]);
  return current.result;
}
