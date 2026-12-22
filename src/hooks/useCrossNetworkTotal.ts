import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import {
  CROSS_NETWORK_UNPRICED_RETRY_MS,
  commitTotalFeed,
  hasUnpricedTotal,
  isTotalUnpriced,
  loadKeptTotals,
  readTotals,
  subscribeToTotals,
  totalFeedOf,
  totalSnapshot,
  type ActiveBalance,
  type CrossNetworkTotal,
} from '@/services/crossNetworkTotal';
import { useCrossNetworkTotalStore } from '@/store/crossNetworkTotalStore';

export {
  CROSS_NETWORK_TOTAL_TTL,
  CROSS_NETWORK_UNPRICED_RETRY_MS,
} from '@/services/crossNetworkTotal';
export type { CrossNetworkTotal } from '@/services/crossNetworkTotal';

const NO_TOTAL: CrossNetworkTotal = Object.freeze({
  total: null,
  pending: false,
  unavailable: [],
}) as CrossNetworkTotal;

/**
 * Home's pull-to-refresh: read every covered network again for `address`,
 * kept results and failed ones included. Nothing is read while "Show total
 * across networks" is off.
 */
export function refreshCrossNetworkTotal(address: string): Promise<void> {
  if (!useCrossNetworkTotalStore.getState().enabled) return Promise.resolve();
  return readTotals(address, true);
}

/**
 * The account's value across the mainnets with pricing, for Home's optional
 * "All networks" line. Nothing is read while "Show total across networks" is
 * off. The numbers of the last launch show while the first reads run. A network
 * that fails is named in `unavailable` and left out of the sum. On focus,
 * reread values and failures older than CROSS_NETWORK_TOTAL_TTL. While focused,
 * retry unpriced balances every CROSS_NETWORK_UNPRICED_RETRY_MS; until one has
 * a price, its network's last number stays in the sum. The active balance
 * updates the sum without waiting for another read; an unpriced one makes the
 * total pending, as Home then shows "Loading" for its own value.
 */
export function useCrossNetworkTotal(
  address?: string,
  active?: ActiveBalance
): CrossNetworkTotal {
  const enabled = useCrossNetworkTotalStore((state) => state.enabled);
  const snapshot = useCallback(
    () => (enabled && address ? totalSnapshot(address) : NO_TOTAL),
    [enabled, address]
  );
  const result = useSyncExternalStore(subscribeToTotals, snapshot, snapshot);

  const balance = active?.balance;
  const networkId = active?.networkId;
  const partial = active?.partial;
  const feed = useMemo(
    () =>
      address
        ? totalFeedOf(address, { networkId, balance, partial })
        : undefined,
    [address, balance, networkId, partial]
  );

  useEffect(() => {
    if (!enabled) return;
    void loadKeptTotals();
  }, [enabled]);

  useEffect(() => {
    if (enabled && feed) commitTotalFeed(feed);
  }, [enabled, feed]);

  useFocusEffect(
    useCallback(() => {
      if (enabled && address) void readTotals(address);
    }, [enabled, address])
  );

  const needsPrice = () => enabled && !!address && hasUnpricedTotal(address);
  const retry = useSyncExternalStore(subscribeToTotals, needsPrice, needsPrice);
  useFocusEffect(
    useCallback(() => {
      if (!retry || !address) return;
      const timer = setInterval(() => {
        void readTotals(address);
      }, CROSS_NETWORK_UNPRICED_RETRY_MS);
      return () => clearInterval(timer);
    }, [retry, address])
  );

  // The last number is not presented beside Home's "Loading". A retry that
  // finds a price ends this.
  const isWithheld = () =>
    enabled && feed?.value === null && isTotalUnpriced(feed.key);
  const withheld = useSyncExternalStore(
    subscribeToTotals,
    isWithheld,
    isWithheld
  );
  if (withheld)
    return { total: null, pending: true, unavailable: result.unavailable };
  return result;
}
