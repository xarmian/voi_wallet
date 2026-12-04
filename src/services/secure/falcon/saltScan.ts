/**
 * Read-only scan for funds at the non-canonical salts of one Falcon public
 * key. A post-quantum address is SHA512_256("PQA" || scheme || salt || pk);
 * the wallet uses only the canonical salt (the lowest whose hash is off the
 * ed25519 curve), but another wallet could have used a different one. This
 * module computes the other off-curve addresses and looks each up on Voi and
 * Algorand. It is the only module that computes that hash itself
 * (falconImportBoundary.test.ts pins it).
 *
 * A hit is watch-only: it carries the NonCanonicalPQAddress brand, which only
 * this module and falconKeys.ts mint and only the watch helper
 * (services/wallet/nonCanonicalWatch.ts) turns into an account. A branded
 * address never becomes a post-quantum record, a rekey target or a signer.
 *
 * Any failure, the time box or a partial run is "incomplete", never "nothing
 * found".
 */
import algosdk from 'algosdk';
import { sha512_256 } from '@noble/hashes/sha512';
import {
  CHAIN_NETWORKS,
  hasAccountState,
  readAccountState,
  type AccountStateFacts,
  type ChainNetwork,
} from '@/services/wallet/accountState';
import type { FalconSaltScanSummary } from '@/types/wallet';

/**
 * A post-quantum address that is not the canonical address of a key this
 * wallet holds: a salt-scan hit, or the Pera Wallet 7.1.0 address of a
 * phrase. Watch-only.
 */
export type NonCanonicalPQAddress = string & {
  readonly __brand: 'NonCanonicalPQAddress';
};

/** Domain prefix of a post-quantum address hash: "PQA". */
const ADDRESS_DOMAIN = new Uint8Array([0x50, 0x51, 0x41]);
const SCHEME = algosdk.FALCON_1024_SCHEME;
const SALT_COUNT = 256;

/** Salts hashed between two yields to the event loop. */
export const SALT_SCAN_CHUNK = 8;
/** Lookups in flight at once, per network. */
export const SALT_SCAN_CONCURRENCY = 4;
/** The whole scan's time box. */
export const SALT_SCAN_TIMEOUT_MS = 60_000;

/** "PQA" || "f1" || salt || publicKey. */
export function saltedAddressPreimage(
  publicKey: Uint8Array,
  salt: number
): Uint8Array {
  const out = new Uint8Array(
    ADDRESS_DOMAIN.length + SCHEME.length + 1 + publicKey.length
  );
  out.set(ADDRESS_DOMAIN, 0);
  out.set(SCHEME, ADDRESS_DOMAIN.length);
  out[ADDRESS_DOMAIN.length + SCHEME.length] = salt;
  out.set(publicKey, ADDRESS_DOMAIN.length + SCHEME.length + 1);
  return out;
}

/**
 * The address `publicKey` has at `salt`, and whether it is off the ed25519
 * curve (algosdk's own predicate), which a valid post-quantum address must be.
 */
export function saltedAddress(
  publicKey: Uint8Array,
  salt: number
): { address: string; offCurve: boolean } {
  const hash = sha512_256(saltedAddressPreimage(publicKey, salt));
  return {
    address: new algosdk.Address(hash).toString(),
    offCurve: !algosdk.couldBeCurvePoint(hash),
  };
}

export interface SaltScanCandidate {
  salt: number;
  address: NonCanonicalPQAddress;
}

const yieldToEventLoop = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Every off-curve address of `publicKey` other than the canonical one,
 * hashed in chunks of SALT_SCAN_CHUNK with a yield between chunks. Stops
 * early (returning what it has) when `shouldStop` turns true.
 */
export async function saltScanCandidates(
  publicKey: Uint8Array,
  canonicalSalt: number,
  shouldStop: () => boolean = () => false
): Promise<SaltScanCandidate[]> {
  const candidates: SaltScanCandidate[] = [];
  for (let start = 0; start < SALT_COUNT; start += SALT_SCAN_CHUNK) {
    if (start > 0) await yieldToEventLoop();
    if (shouldStop()) break;
    const end = Math.min(start + SALT_SCAN_CHUNK, SALT_COUNT);
    for (let salt = start; salt < end; salt++) {
      if (salt === canonicalSalt) continue;
      const { address, offCurve } = saltedAddress(publicKey, salt);
      if (offCurve) {
        candidates.push({ salt, address: address as NonCanonicalPQAddress });
      }
    }
  }
  return candidates;
}

export interface SaltScanHit {
  address: NonCanonicalPQAddress;
  salt: number;
  networkId: ChainNetwork;
}

export type SaltScanStatus = 'complete' | 'incomplete' | 'cancelled';

export interface SaltScanResult {
  status: SaltScanStatus;
  hits: SaltScanHit[];
  durationMs: number;
  candidateCount: number;
  /**
   * Resolves once every lookup the scan started has settled; never rejects.
   * A cancel or the time box resolves the result first, while up to
   * SALT_SCAN_CONCURRENCY lookups per network may still be in flight; a
   * caller that queues another scan waits for this so the limit holds across
   * them. Absent when nothing was started.
   */
  settled?: Promise<void>;
}

export interface SaltScanOptions {
  publicKey: Uint8Array;
  canonicalSalt: number;
  signal?: AbortSignal;
  /** Reads one address on one network; throws when it can't. */
  lookup?: (
    address: string,
    networkId: ChainNetwork
  ) => Promise<AccountStateFacts>;
  networks?: readonly ChainNetwork[];
  timeoutMs?: number;
  now?: () => number;
}

const defaultNow = (): number => globalThis.performance?.now?.() ?? Date.now();

/**
 * Looks every candidate up on each network (algod, `exclude=all`), at most
 * SALT_SCAN_CONCURRENCY requests in flight per network, within the time box.
 * A cancel stops new requests and reads "cancelled"; the time box, any failed
 * request or an unfinished run reads "incomplete". Neither waits for the
 * lookups in flight: `settled` does. Each default lookup is bounded by the
 * network service's own request timeout (NetworkService.REQUEST_TIMEOUT_MS,
 * 15 s, on getAccountStateSummary), so `settled` follows within it.
 */
export async function runSaltScan(
  options: SaltScanOptions
): Promise<SaltScanResult> {
  const now = options.now ?? defaultNow;
  const started = now();
  const lookup = options.lookup ?? readAccountState;
  const networks = options.networks ?? CHAIN_NETWORKS;
  const { signal } = options;

  const hits: SaltScanHit[] = [];
  let candidateCount = 0;
  let failed = false;
  let finished = false;
  let timedOut = false;
  const stopped = () => timedOut || signal?.aborted === true;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve();
    }, options.timeoutMs ?? SALT_SCAN_TIMEOUT_MS);
  });
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<void>((resolve) => {
    if (!signal) return;
    if (signal.aborted) {
      resolve();
      return;
    }
    onAbort = () => resolve();
    signal.addEventListener('abort', onAbort);
  });

  const scanNetwork = async (
    candidates: SaltScanCandidate[],
    networkId: ChainNetwork
  ) => {
    let next = 0;
    let networkFailed = false;
    const worker = async () => {
      while (!stopped() && !networkFailed && next < candidates.length) {
        const candidate = candidates[next++];
        try {
          const facts = await lookup(candidate.address, networkId);
          if (stopped()) return;
          if (hasAccountState(facts)) {
            hits.push({
              address: candidate.address,
              salt: candidate.salt,
              networkId,
            });
          }
        } catch {
          // This network stops; the scan reads incomplete.
          networkFailed = true;
          failed = true;
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(SALT_SCAN_CONCURRENCY, candidates.length) },
        worker
      )
    );
    if (networkFailed) failed = true;
  };

  const work = (async () => {
    if (stopped()) return;
    const candidates = await saltScanCandidates(
      options.publicKey,
      options.canonicalSalt,
      stopped
    );
    candidateCount = candidates.length;
    if (stopped()) return;
    await Promise.all(networks.map((n) => scanNetwork(candidates, n)));
    if (!stopped()) finished = true;
  })().catch(() => {
    failed = true;
  });

  try {
    await Promise.race([work, deadline, aborted]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }

  const status: SaltScanStatus =
    signal?.aborted === true
      ? 'cancelled'
      : finished && !failed && !timedOut
        ? 'complete'
        : 'incomplete';
  return {
    status,
    hits: [...hits],
    durationMs: Math.max(0, Math.round(now() - started)),
    candidateCount,
    settled: work,
  };
}

/**
 * The summary persisted on the post-quantum record. `completedAt` is set only
 * for a complete scan.
 */
export function saltScanSummary(
  result: SaltScanResult,
  completedAt: number
): FalconSaltScanSummary {
  return {
    ...(result.status === 'complete' ? { completedAt } : {}),
    status: result.status,
    hitCount: result.hits.length,
    durationMs: result.durationMs,
  };
}
