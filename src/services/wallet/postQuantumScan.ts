/**
 * Starts the read-only salt scan in the background after a phrase or file
 * restore lands a post-quantum account, while the experimental flag is on
 * and Falcon is ready. It never blocks or fails the restore. The summary is
 * persisted on the record (completedAt only for a complete scan) and the
 * result is shown in the restore-result notice.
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
import { useExperimentalStore } from '@/store/experimentalStore';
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
}

export interface BackgroundScanDeps {
  enabled: () => boolean;
  available: () => boolean;
  run: (options: SaltScanOptions) => Promise<SaltScanResult>;
  now: () => number;
}

const defaultDeps: BackgroundScanDeps = {
  enabled: () => useExperimentalStore.getState().postQuantumEnabled,
  available: isFalconAvailable,
  run: runSaltScan,
  now: () => Date.now(),
};

const running = new Set<AbortController>();

/** Cancels every running scan (each then reads "cancelled"). */
export function cancelBackgroundSaltScans(): void {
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
 * run (flag off, Falcon not ready). Never rejects.
 */
export async function startBackgroundSaltScan(
  target: SaltScanTarget,
  overrides: Partial<BackgroundScanDeps> = {}
): Promise<SaltScanResult | null> {
  const deps: BackgroundScanDeps = { ...defaultDeps, ...overrides };
  if (!deps.enabled() || !deps.available()) return null;

  const epoch = wipeEpoch();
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
