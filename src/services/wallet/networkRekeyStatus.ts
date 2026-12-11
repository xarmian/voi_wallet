import { createStore } from 'zustand/vanilla';
import { NetworkService } from '@/services/network';
import { getAvailableNetworks } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import type { RekeyInfo } from '@/services/network';
import { recordRekeyObservation } from '@/store/rekeyDisplayStatus';
import { subscribeRekeyInvalidation } from './rekeyStatusInvalidation';
import {
  classifyNetworkRekey,
  NetworkRekeyStatus,
  UNKNOWN,
} from './rekeyClassify';

export { classifyNetworkRekey };
export type { NetworkRekeyStatus };

// External rekeys (including dApp-submitted WalletConnect rekeys) rely on expiry.
// Refreshes bypass the network cache so the two TTLs cannot stack.
export const REKEY_STATUS_TTL = 10_000;
type Entry = { value: NetworkRekeyStatus; expires: number };
type Entries = readonly (Entry | undefined)[];
// Only an invalidation replaces `networks`, and each one does, so its identity
// tells a reader an invalidation from an expiry.
type Snapshot = { networks: NetworkId[]; entries: Record<string, Entry> };
const keyFor = (address: string, network: NetworkId) => `${address}:${network}`;

export function aggregateNetworkRekey(values: NetworkRekeyStatus[]): boolean {
  return (
    values.length > 0 && values.every((value) => value.status === 'delegated')
  );
}

/**
 * `entries` (one per network) without the expired ones, except where `shown`
 * already has an answer for that network: there the last answer stays until the
 * next one lands.
 */
export function currentEntries(entries: Entries, shown: Entries = []): Entries {
  return entries.map((entry, index) => {
    if (!entry) return shown[index];
    const usable = shown[index] !== undefined || entry.expires > Date.now();
    return usable ? entry : undefined;
  });
}

export function summarizeEntries(networks: NetworkId[], entries: Entries) {
  const perNetwork = Object.fromEntries(
    networks.map((network, index) => [
      network,
      entries[index]?.value ?? UNKNOWN,
    ])
  ) as Record<NetworkId, NetworkRekeyStatus>;
  return {
    perNetwork,
    delegatedEverywhere: aggregateNetworkRekey(Object.values(perNetwork)),
  };
}

export class NetworkRekeyStatusService {
  readonly store = createStore<Snapshot>(() => ({
    // The networks the person can use; useNetworkRekeyStatus keeps it in
    // step with the store's available list.
    networks: getAvailableNetworks(),
    entries: {},
  }));
  private pending = new Map<string, Promise<void>>();
  private queue: (() => void)[] = [];
  private active = 0;
  private generation = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  constructor(
    private lookup = (address: string, network: NetworkId) =>
      NetworkService.getInstance(network).getAccountRekeyInfo(
        address,
        true,
        true
      )
  ) {}

  setNetworks(networks: NetworkId[]): void {
    const previous = this.store.getState().networks;
    if (
      networks.length === previous.length &&
      networks.every((n, i) => n === previous[i])
    )
      return;
    this.invalidate(networks);
  }
  invalidate(networks = this.store.getState().networks): void {
    this.generation++;
    this.pending.clear();
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    this.store.setState({ networks: [...networks], entries: {} });
  }
  get(address: string) {
    const { networks, entries } = this.store.getState();
    return summarizeEntries(
      networks,
      currentEntries(networks.map((n) => entries[keyFor(address, n)]))
    );
  }
  /**
   * Fetch the status on `networks` (by default every watched network). Each
   * read is also recorded into the display status (rekeyDisplayStatus), so it
   * is the feed that shows an external rekey on a network that is not active.
   */
  async ensure(
    address: string,
    networks: NetworkId[] = this.store.getState().networks
  ): Promise<void> {
    if (!address) return;
    await Promise.all(networks.map((network) => this.load(address, network)));
  }
  private load(address: string, network: NetworkId): Promise<void> {
    const key = keyFor(address, network);
    const entry = this.store.getState().entries[key];
    if (entry && entry.expires > Date.now()) return Promise.resolve();
    const existing = this.pending.get(key);
    if (existing) return existing;
    const generation = this.generation;
    const promise = new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.active++;
        void (async () => {
          try {
            if (generation !== this.generation) return;
            const expires = Date.now() + REKEY_STATUS_TTL;
            let value = UNKNOWN;
            let info: RekeyInfo | null = null;
            try {
              info = await this.lookup(address, network);
              value = classifyNetworkRekey(address, info);
            } catch {
              // Also yield for synchronous failures, before pending is registered.
              await Promise.resolve();
            }
            // A load begun before an invalidation (a wipe, a rekey, a network
            // list change) records nothing, even if its read was issued after.
            if (generation !== this.generation) return;
            // Display only (TASK-458): null records unknown where nothing is known.
            recordRekeyObservation(address, network, info);
            const result = { value, expires };
            this.store.setState((state) => ({
              entries: { ...state.entries, [key]: result },
            }));
            const timer = setTimeout(
              () => {
                this.timers.delete(timer);
                if (this.store.getState().entries[key] !== result) return;
                this.store.setState((state) => {
                  const entries = { ...state.entries };
                  delete entries[key];
                  return { entries };
                });
              },
              Math.max(0, expires - Date.now())
            );
            this.timers.add(timer);
          } finally {
            if (generation === this.generation) this.pending.delete(key);
            this.active--;
            resolve();
            this.drain();
          }
        })();
      });
    });
    this.pending.set(key, promise);
    this.drain();
    return promise;
  }
  private drain(): void {
    while (this.active < 2 && this.queue.length) this.queue.shift()!();
  }
}
export const networkRekeyStatus = new NetworkRekeyStatusService();
subscribeRekeyInvalidation(() => networkRekeyStatus.invalidate());
