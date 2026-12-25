/**
 * The value of an address on each mainnet with pricing, for Home's optional
 * "All networks" line. The last number of each network is kept between
 * launches, so the line has a total to show while the balances are read again.
 */
import { NetworkService } from '@/services/network';
import { NETWORK_REGISTRY } from '@/services/network/config';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import type { NetworkConfiguration } from '@/types/network';
import type { AccountBalance } from '@/types/wallet';
import { fiatValueOfBalance } from '@/utils/fiatValue';
import { isAssetListIncomplete } from '@/utils/unresolvedAssets';
import { redactError } from '@/utils/logRedaction';
import { persistMap } from '@/utils/persistedMap';
import { withTimeout } from '@/utils/withTimeout';

/** How long one network's value for an address is kept before a re-read. */
export const CROSS_NETWORK_TOTAL_TTL = 60_000;
/** How soon to retry a balance that arrived without a native price. */
export const CROSS_NETWORK_UNPRICED_RETRY_MS = 10_000;
export const CROSS_NETWORK_TOTALS_KEY = '@voi_wallet_cross_network_totals';

export interface CrossNetworkTotal {
  /** The sum of available values, or null while off or pending. */
  total: number | null;
  /** A covered network has no number yet. */
  pending: boolean;
  /** The names of the networks whose balance could not be read. */
  unavailable: string[];
  /** A number in the sum lacks assets that are still loading. */
  incomplete?: true;
}

/** The active balance, as Home shows it. */
export interface ActiveBalance {
  networkId: string | undefined;
  balance: AccountBalance | undefined;
  /** The balance's own load has not finished. */
  partial?: boolean;
}

interface KeptNumber {
  value: number;
  incomplete?: true;
}
interface Entry {
  at: number;
  /** null: the last read failed. undefined: no number is known yet. */
  value: number | null | undefined;
  incomplete?: true;
  /** The latest balance had no native price: read it again soon. */
  unpriced?: true;
  /** From a balance still loading: any finished number replaces it. */
  partial?: true;
}

/** The networks the total covers: mainnets with pricing, test networks never. */
const totalNetworks = (): NetworkConfiguration[] =>
  NETWORK_REGISTRY.filter(
    (cfg) => cfg.kind === 'mainnet' && !!cfg.capabilities.pricing
  );
const keyOf = (networkId: string, address: string) => `${networkId}|${address}`;

const cache = new Map<string, Entry>();
/** The last finished number per network and address: what is stored. */
const numbers = new Map<string, KeptNumber>();
const inFlight = new Set<string>();
/** Finished active balances per key: each outranks a read begun before it. */
const feeds = new Map<string, number>();
/** Removals per address: what was read before one is not kept after it. */
const removals = new Map<string, number>();
let version = 0;
const listeners = new Set<() => void>();
// One snapshot per address and cache version, so a re-render with nothing new
// gets the same object.
const snapshots = new Map<
  string,
  { version: number; value: CrossNetworkTotal }
>();

function publish(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}
export function subscribeToTotals(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const store = persistMap<KeptNumber>({
  name: 'crossNetworkTotals',
  key: CROSS_NETWORK_TOTALS_KEY,
  entries: numbers,
  parse: (record) => {
    if (!Array.isArray(record)) throw new Error('unexpected record');
    return record.flatMap((entry): [string, KeptNumber][] => {
      if (!Array.isArray(entry)) return [];
      const [key, value, incomplete] = entry;
      if (typeof key !== 'string' || !Number.isFinite(value)) return [];
      return [[key, { value, ...(incomplete === true && { incomplete }) }]];
    });
  },
  serialize: (all) =>
    [...all].map(([key, { value, incomplete }]) =>
      incomplete ? [key, value, true] : [key, value]
    ),
  onLoad: () => {
    for (const [key, number] of numbers) {
      const known = cache.get(key);
      if (!known) cache.set(key, { at: -Infinity, ...number });
      else if (known.value === undefined || known.partial)
        cache.set(key, { at: known.at, unpriced: known.unpriced, ...number });
    }
    publish();
  },
});

/** Read the numbers the last launch kept. They are always due for a refresh. */
export const loadKeptTotals = store.load;

function clearMemory(): void {
  cache.clear();
  inFlight.clear();
  feeds.clear();
  snapshots.clear();
  publish();
}
registerWipeReset('crossNetworkTotal', clearMemory);

export function __relaunchCrossNetworkTotalForTests(): void {
  clearMemory();
  store.__relaunchForTests();
}

/** What a value was read under; it is kept only while this is current. */
interface Stamp {
  epoch: number;
  removal: number;
}
const stampFor = (address: string): Stamp => ({
  epoch: wipeEpoch(),
  removal: removals.get(address) ?? 0,
});
const isCurrent = (address: string, { epoch, removal }: Stamp): boolean =>
  !wipedSince(epoch) && (removals.get(address) ?? 0) === removal;

/** Take in a finished balance's value; null when it has no native price. */
function keep(key: string, value: number | null, incomplete: boolean): void {
  const at = Date.now();
  if (value === null) {
    const known = cache.get(key);
    cache.set(
      key,
      typeof known?.value === 'number'
        ? { ...known, at, unpriced: true }
        : { at, value: undefined, unpriced: true }
    );
    return;
  }
  const number: KeptNumber = { value, ...(incomplete && { incomplete }) };
  cache.set(key, { at, ...number });
  const stored = numbers.get(key);
  if (stored?.value === value && stored.incomplete === number.incomplete)
    return;
  numbers.set(key, number);
  void store.save();
}

/**
 * Read each covered network's balance for `address` unless a recent one is
 * kept, or, with `force`, whatever is kept. A read already in flight is not
 * repeated. Resolves once the reads it started have landed.
 */
export function readTotals(address: string, force = false): Promise<void> {
  const stamp = stampFor(address);
  if (!isCurrent(address, stamp)) return Promise.resolve();
  const now = Date.now();
  const reads: Promise<void>[] = [];
  for (const cfg of totalNetworks()) {
    const key = keyOf(cfg.id, address);
    const known = cache.get(key);
    const ttl = known?.unpriced
      ? CROSS_NETWORK_UNPRICED_RETRY_MS
      : CROSS_NETWORK_TOTAL_TTL;
    if (inFlight.has(key) || (!force && known && now - known.at < ttl))
      continue;
    inFlight.add(key);
    const fed = feeds.get(key);
    const read = Promise.resolve()
      .then(() => NetworkService.getInstance(cfg.id).getAccountBalance(address))
      .catch((error) => {
        console.warn(
          `[CrossNetworkTotal] ${cfg.name} balance unavailable:`,
          redactError(error)
        );
        return null;
      })
      .then((balance) => {
        if (!isCurrent(address, stamp)) return;
        inFlight.delete(key);
        // A newer active balance takes precedence over this earlier read.
        if (feeds.get(key) !== fed) return;
        if (balance)
          keep(
            key,
            fiatValueOfBalance(balance, cfg),
            isAssetListIncomplete(balance)
          );
        else cache.set(key, { at: Date.now(), value: null });
        publish();
      });
    reads.push(read);
  }
  return Promise.all(reads).then(() => undefined);
}

export interface TotalFeed {
  address: string;
  key: string;
  /** null: the balance has no native price, so Home shows "Loading". */
  value: number | null;
  incomplete: boolean;
  partial: boolean;
  stamp: Stamp;
}

/**
 * The active balance's value, stamped as it is rendered: a wipe or removal
 * before it is committed must not bring it back.
 */
export function totalFeedOf(
  address: string,
  { networkId, balance, partial }: ActiveBalance
): TotalFeed | undefined {
  if (balance?.address !== address) return undefined;
  const cfg = totalNetworks().find((network) => network.id === networkId);
  if (!cfg) return undefined;
  return {
    address,
    key: keyOf(cfg.id, address),
    value: fiatValueOfBalance(balance, cfg),
    incomplete: isAssetListIncomplete(balance),
    partial: !!partial,
    stamp: stampFor(address),
  };
}

export function commitTotalFeed(feed: TotalFeed): void {
  const { address, key, value, incomplete, partial, stamp } = feed;
  if (!isCurrent(address, stamp)) return;
  if (partial && value !== null) {
    // A balance still loading would make the total drop and climb back, so a
    // known number stays until the load ends. The time moves on either way:
    // the wallet is reading this network now.
    const known = cache.get(key);
    const at = Date.now();
    cache.set(
      key,
      typeof known?.value === 'number' && !known.partial
        ? { ...known, at, unpriced: undefined }
        : { at, value, partial, ...(incomplete && { incomplete }) }
    );
  } else {
    if (!partial) feeds.set(key, (feeds.get(key) ?? 0) + 1);
    keep(key, value, incomplete);
  }
  publish();
}

/** The latest balance for `key` had no native price. */
export const isTotalUnpriced = (key: string): boolean =>
  !!cache.get(key)?.unpriced;

/** A network's latest balance for `address` had no native price. */
export const hasUnpricedTotal = (address: string): boolean =>
  totalNetworks().some((cfg) => isTotalUnpriced(keyOf(cfg.id, address)));

export function totalSnapshot(address: string): CrossNetworkTotal {
  const kept = snapshots.get(address);
  if (kept?.version === version) return kept.value;
  const value = totalFor(address);
  snapshots.set(address, { version, value });
  return value;
}

function totalFor(address: string): CrossNetworkTotal {
  let total = 0;
  let pending = false;
  let incomplete = false;
  const unavailable: string[] = [];
  for (const cfg of totalNetworks()) {
    const entry = cache.get(keyOf(cfg.id, address));
    if (entry?.value === undefined) pending = true;
    else if (entry.value === null) unavailable.push(cfg.name);
    else {
      total += entry.value;
      if (entry.incomplete) incomplete = true;
    }
  }
  if (pending) return { total: null, pending, unavailable };
  return { total, pending, unavailable, ...(incomplete && { incomplete }) };
}

/**
 * Forget an address no account has any more, in memory at once and then in
 * storage. A read of it still running keeps nothing. Rejects when storage does
 * not answer in time.
 */
export async function forgetCrossNetworkTotals(address: string): Promise<void> {
  removals.set(address, (removals.get(address) ?? 0) + 1);
  const drop = (): boolean => {
    let dropped = false;
    for (const cfg of totalNetworks()) {
      const key = keyOf(cfg.id, address);
      cache.delete(key);
      inFlight.delete(key);
      if (numbers.delete(key)) dropped = true;
    }
    snapshots.delete(address);
    publish();
    return dropped;
  };
  const known = drop();
  const forgetStored = async () => {
    const readable = await store.load();
    // The stored entries may have arrived only now.
    if (drop() || known || !readable) await store.save();
  };
  await withTimeout(
    forgetStored(),
    WRITE_TIMEOUT_MS,
    () => new Error('storage timed out')
  );
}
