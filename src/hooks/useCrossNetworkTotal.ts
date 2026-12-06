import { useCallback, useSyncExternalStore } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { NetworkService } from '@/services/network';
import { NETWORK_REGISTRY } from '@/services/network/config';
import { registerWipeReset } from '@/services/wipe/gate';
import { useCrossNetworkTotalStore } from '@/store/crossNetworkTotalStore';
import type { NetworkConfiguration } from '@/types/network';
import { fiatValueOfBalance } from '@/utils/fiatValue';
import { redactError } from '@/utils/logRedaction';

/** How long one network's value for an address is kept before a re-read. */
export const CROSS_NETWORK_TOTAL_TTL = 60_000;

export interface CrossNetworkTotal {
  /** The summed fiat value; null while off or until every network answered. */
  total: number | null;
  /** The names of the networks whose balance could not be read. */
  unavailable: string[];
}

const NO_TOTAL: CrossNetworkTotal = Object.freeze({
  total: null,
  unavailable: [],
}) as CrossNetworkTotal;

/** The networks the total covers: mainnets with pricing, test networks never. */
const totalNetworks = (): NetworkConfiguration[] =>
  NETWORK_REGISTRY.filter(
    (cfg) => cfg.kind === 'mainnet' && !!cfg.capabilities.pricing
  );

// One value per (network, address), in memory only; null when the read failed.
type Entry = { at: number; value: number | null };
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
    if (
      inFlight.has(key) ||
      (!force && kept && now - kept.at < CROSS_NETWORK_TOTAL_TTL)
    )
      continue;
    inFlight.add(key);
    const started = generation;
    const read = Promise.resolve()
      .then(() => NetworkService.getInstance(cfg.id).getAccountBalance(address))
      .then(
        (balance) => fiatValueOfBalance(balance, cfg),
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
  const unavailable: string[] = [];
  for (const cfg of totalNetworks()) {
    const entry = cache.get(keyOf(cfg.id, address));
    if (!entry) return NO_TOTAL;
    if (entry.value === null) unavailable.push(cfg.name);
    else total += entry.value;
  }
  return { total, unavailable };
}

/**
 * The account's value across the mainnets with pricing, for Home's optional
 * "All networks" line. Nothing is read while "Show total across networks" is
 * off. A network that fails is named in `unavailable` and left out of the sum.
 * Each focus of the screen reads again what is older than
 * CROSS_NETWORK_TOTAL_TTL, a failed read included.
 */
export function useCrossNetworkTotal(address?: string): CrossNetworkTotal {
  const enabled = useCrossNetworkTotalStore((state) => state.enabled);
  const snapshot = useCallback(
    () => (enabled && address ? snapshotFor(address) : NO_TOTAL),
    [enabled, address]
  );
  useFocusEffect(
    useCallback(() => {
      if (enabled && address) void ensureTotals(address);
    }, [enabled, address])
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
