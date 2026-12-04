/**
 * Starts the read-only salt scan in the background after a phrase or file
 * restore lands a post-quantum account, on any device but a signer (airgap)
 * device, once Falcon is ready. It never blocks or fails the restore. The
 * summary is persisted on the record (completedAt only for a complete scan)
 * and the result is shown in the restore-result notice.
 */
import { MultiAccountWalletService } from '@/services/wallet';
import { isFalconAvailable } from '@/services/secure/falcon/falconKeys';
import {
  runSaltScan,
  saltScanSummary,
  type SaltScanOptions,
  type SaltScanResult,
} from '@/services/secure/falcon/saltScan';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { useRemoteSignerStore } from '@/store/remoteSignerStore';
import {
  useRestoreNoticeStore,
  type RestoreNotice,
  type RestoreNoticeScan,
} from '@/store/restoreNoticeStore';
import { redactError } from '@/utils/logRedaction';

export interface SaltScanTarget {
  accountId: string;
  address: string;
  /** The account's canonical salt (not scanned). */
  salt: number;
  /** The Falcon public key; public, never stored. */
  publicKey: Uint8Array;
  source: 'phrase' | 'file';
  /**
   * The wipe epoch when a queue (a file restore's) queued this scan: it does
   * not start if a wipe has run since.
   */
  queuedEpoch?: number;
}

export interface BackgroundScanDeps {
  enabled: () => boolean;
  available: () => boolean;
  run: (options: SaltScanOptions) => Promise<SaltScanResult>;
  now: () => number;
}

const defaultDeps: BackgroundScanDeps = {
  enabled: () => useRemoteSignerStore.getState().appMode !== 'signer',
  available: isFalconAvailable,
  run: runSaltScan,
  now: () => Date.now(),
};

const running = new Set<AbortController>();
let generation = 0;

/**
 * Moves on each cancel, including a wipe's. A queue of scans (a file
 * restore's) captures it when built and starts no further scan once it has
 * moved.
 */
export function saltScanGeneration(): number {
  return generation;
}

/**
 * Cancels every running scan (each then reads "cancelled"), and stops the
 * queued ones from starting.
 */
export function cancelBackgroundSaltScans(): void {
  generation += 1;
  for (const controller of running) controller.abort();
}

registerWipeReset('salt-scans', cancelBackgroundSaltScans);

function emptyNotice(source: RestoreNotice['source']): RestoreNotice {
  return {
    source,
    added: [],
    alreadyPresent: [],
    postQuantumUnavailable: false,
    rekeyedOffers: [],
    legacy: null,
    scans: [],
  };
}

function setScan(
  accountId: string,
  change: (scan: RestoreNoticeScan) => RestoreNoticeScan
): void {
  useRestoreNoticeStore.getState().update((notice) => ({
    ...notice,
    scans: notice.scans.map((s) => (s.accountId === accountId ? change(s) : s)),
  }));
}

/**
 * Runs the scan for `target` and resolves its result, or null when it did not
 * run (a signer device, Falcon not ready, a wipe). Never rejects. The result's
 * `settled` resolves once the scan's lookups have all settled.
 */
export async function startBackgroundSaltScan(
  target: SaltScanTarget,
  overrides: Partial<BackgroundScanDeps> = {}
): Promise<SaltScanResult | null> {
  const deps: BackgroundScanDeps = { ...defaultDeps, ...overrides };
  if (!deps.enabled() || !deps.available()) return null;

  const epoch = wipeEpoch();
  // A wipe is running (a capture during one reads -1, which wipedSince
  // counts as wiped), or one ran since the scan was queued: its account is
  // gone. Nothing to scan or show.
  if (
    wipedSince(epoch) ||
    (target.queuedEpoch !== undefined && wipedSince(target.queuedEpoch))
  ) {
    return null;
  }
  const store = useRestoreNoticeStore.getState();
  if (!store.notice) store.publish(emptyNotice(target.source));
  store.update((notice) => ({
    ...notice,
    scans: [
      ...notice.scans.filter((s) => s.accountId !== target.accountId),
      {
        accountId: target.accountId,
        address: target.address,
        state: 'running',
        hits: [],
        addedHits: [],
      },
    ],
  }));

  const controller = new AbortController();
  running.add(controller);
  let result: SaltScanResult;
  try {
    result = await deps.run({
      publicKey: target.publicKey,
      canonicalSalt: target.salt,
      signal: controller.signal,
    });
  } catch (error) {
    console.warn('Post-quantum salt scan failed:', redactError(error));
    result = {
      status: 'incomplete',
      hits: [],
      durationMs: 0,
      candidateCount: 0,
    };
  } finally {
    running.delete(controller);
  }

  // A wipe removed the account and the notice: nothing to record.
  if (wipedSince(epoch)) return result;

  setScan(target.accountId, (scan) => ({
    ...scan,
    state: result.status,
    hits: result.hits,
    durationMs: result.durationMs,
  }));
  try {
    await MultiAccountWalletService.updateAccountMetadata({
      id: target.accountId,
      saltScan: saltScanSummary(result, deps.now()),
    });
  } catch (error) {
    // The account may be gone (deleted meanwhile); the notice still shows.
    console.warn('Could not record the salt scan:', redactError(error));
  }
  return result;
}
