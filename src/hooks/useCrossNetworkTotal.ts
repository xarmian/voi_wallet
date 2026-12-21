import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { NetworkService } from '@/services/network';
import { NETWORK_REGISTRY } from '@/services/network/config';
import { registerWipeReset } from '@/services/wipe/gate';
import { useCrossNetworkTotalStore } from '@/store/crossNetworkTotalStore';
import type { NetworkConfiguration } from '@/types/network';
import type { AccountBalance } from '@/types/wallet';
import { fiatValueOfBalance } from '@/utils/fiatValue';
import { redactError } from '@/utils/logRedaction';

/** How long one network's value for an address is kept before a re-read. */
export const CROSS_NETWORK_TOTAL_TTL = 60_000;
/** How soon to retry a balance that arrived without a native price. */
export const CROSS_NETWORK_UNPRICED_RETRY_MS = 10_000;

export interface CrossNetworkTotal {
  /** The sum of available values, or null while off or pending. */
  total: number | null;
  /** A covered network has not answered yet or still needs a native price. */
  pending: boolean;
  /** The names of the networks whose balance could not be read. */
  unavailable: string[];
}

const NO_TOTAL: CrossNetworkTotal = Object.freeze({
  total: null,
  pending: false,
  unavailable: [],
}) as CrossNetworkTotal;

/** The networks the total covers: mainnets with pricing, test networks never. */
const totalNetworks = (): NetworkConfiguration[] =>
  NETWORK_REGISTRY.filter(
    (cfg) => cfg.kind === 'mainnet' && !!cfg.capabilities.pricing
  );

// A failed read (null) can be left out of the sum. A missing price cannot.
type Entry = { at: number; value: number | null | 'unpriced' };
const cache = new Map<string, Entry>();
const inFlight = new Set<string>();
// A wipe moves the generation: a read begun before it keeps nothing.
let generation = 0;
let version = 0;
const listeners = new Set<() => void>();
const keyOf = (networkId: string, address: string) => `${networkId}|${address}`;

function publish(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
// One snapshot per address and cache version, so a re-render with nothing new
// gets the same object.
const snapshots = new Map<
  string,
  { version: number; value: CrossNetworkTotal }
>();

registerWipeReset('crossNetworkTotal', () => {
  generation += 1;
  cache.clear();
  inFlight.clear();
  snapshots.clear();
  publish();
});

/**
 * Read each covered network's balance for `address` unless one is kept, or,
 * with `force`, whatever is kept. A read already in flight is not repeated.
 * Resolves once the reads it started have landed.
 */
function ensureTotals(address: string, force = false): Promise<void> {
  const now = Date.now();
  const reads: Promise<void>[] = [];
  for (const cfg of totalNetworks()) {
    const key = keyOf(cfg.id, address);
    const kept = cache.get(key);
    const ttl =
      kept?.value === 'unpriced'
        ? CROSS_NETWORK_UNPRICED_RETRY_MS
        : CROSS_NETWORK_TOTAL_TTL;
    if (inFlight.has(key) || (!force && kept && now - kept.at < ttl)) continue;
    inFlight.add(key);
    const started = generation;
    const read = Promise.resolve()
      .then(() => NetworkService.getInstance(cfg.id).getAccountBalance(address))
      .then(
        (balance) => fiatValueOfBalance(balance, cfg) ?? ('unpriced' as const),
        (error) => {
          console.warn(
            `[CrossNetworkTotal] ${cfg.name} balance unavailable:`,
            redactError(error)
          );
          return null;
        }
      )
      .then((value) => {
        if (started !== generation) return;
        inFlight.delete(key);
        // A newer active balance takes precedence over this earlier read.
        if (cache.get(key) !== kept) return;
        cache.set(key, { at: Date.now(), value });
        publish();
      });
    reads.push(read);
  }
  return Promise.all(reads).then(() => undefined);
}

/**
 * Home's pull-to-refresh: read every covered network again for `address`,
 * kept results and failed ones included. Nothing is read while "Show total
 * across networks" is off.
 */
export function refreshCrossNetworkTotal(address: string): Promise<void> {
  if (!useCrossNetworkTotalStore.getState().enabled) return Promise.resolve();
  return ensureTotals(address, true);
}

function snapshotFor(address: string): CrossNetworkTotal {
  const kept = snapshots.get(address);
  if (kept?.version === version) return kept.value;
  const value = totalFor(address);
  snapshots.set(address, { version, value });
  return value;
}

function totalFor(address: string): CrossNetworkTotal {
  let total = 0;
  let pending = false;
  const unavailable: string[] = [];
  for (const cfg of totalNetworks()) {
    const entry = cache.get(keyOf(cfg.id, address));
    if (!entry || entry.value === 'unpriced') pending = true;
    else if (entry.value === null) unavailable.push(cfg.name);
    else total += entry.value;
  }
  return { total: pending ? null : total, pending, unavailable };
}

/**
 * The account's value across the mainnets with pricing, for Home's optional
 * "All networks" line. Nothing is read while "Show total across networks" is
 * off. A network that fails is named in `unavailable` and left out of the sum.
 * On focus, reread values and failures older than CROSS_NETWORK_TOTAL_TTL.
 * While focused, retry unpriced balances every CROSS_NETWORK_UNPRICED_RETRY_MS.
 * The active balance updates the sum without waiting for another read; an
 * unpriced one makes its network pending.
 */
export function useCrossNetworkTotal(
  address?: string,
  active?: {
    networkId: string | undefined;
    balance: AccountBalance | undefined;
  }
): CrossNetworkTotal {
  const enabled = useCrossNetworkTotalStore((state) => state.enabled);
  const snapshot = useCallback(
    () => (enabled && address ? snapshotFor(address) : NO_TOTAL),
    [enabled, address]
  );
  const result = useSyncExternalStore(subscribe, snapshot, snapshot);

  // Capture the generation with the balance. A wipe between render and the
  // effect, or a rerender of the same balance after a wipe, must not restore it.
  const balance = active?.balance;
  const networkId = active?.networkId;
  const feed = useMemo(() => {
    if (!address || balance?.address !== address) return;
    const cfg = totalNetworks().find((network) => network.id === networkId);
    if (!cfg) return;
    // An unpriced balance makes this network pending, as Home shows it, so a
    // value kept from an earlier read is not presented beside "Loading".
    const value = fiatValueOfBalance(balance, cfg) ?? ('unpriced' as const);
    return { generation, key: keyOf(cfg.id, address), value };
  }, [address, balance, networkId]);

  useEffect(() => {
    if (!enabled || !feed || feed.generation !== generation) return;
    cache.set(feed.key, { at: Date.now(), value: feed.value });
    publish();
  }, [enabled, feed]);

  useFocusEffect(
    useCallback(() => {
      if (enabled && address) void ensureTotals(address);
    }, [enabled, address])
  );

  const retry =
    result.pending &&
    address &&
    totalNetworks().some(
      (cfg) => cache.get(keyOf(cfg.id, address))?.value === 'unpriced'
    );
  useFocusEffect(
    useCallback(() => {
      if (!retry || !address) return;
      const timer = setInterval(() => {
        void ensureTotals(address);
      }, CROSS_NETWORK_UNPRICED_RETRY_MS);
      return () => clearInterval(timer);
    }, [retry, address])
  );
  return result;
}
