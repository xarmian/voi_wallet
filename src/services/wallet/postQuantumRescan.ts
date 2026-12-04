/**
 * Re-runs the read-only salt scan in the background for post-quantum records
 * whose last scan did not complete, or never ran (a restore's scan queue
 * cancelled by dismissing its notice). Once per app run, after the first
 * unlock, off a signer (airgap) device, with Falcon ready.
 *
 * It scans with the record's stored Falcon public key, and only once
 * storedFalconPublicKey has checked that key against the record's address and
 * salt: a record without one is skipped, and one whose key does not check out
 * is skipped and logged by id, its key left as it is. It reads the accounts
 * before it waits for Falcon, and a wallet with nothing to re-run never starts
 * the Falcon self-test. Each re-run is counted on the record's summary before
 * its lookups start (MultiAccountWalletService.beginSaltRescan, on the record
 * as it is then), so a run cut short by the app closing still counts, and a
 * record is not re-run once it has 3.
 *
 * Like a file restore's queue: one scan at a time, each after the last one's
 * lookups have settled (so the per-network request limit holds), within the
 * scan's own time box. A cancel or a wipe from the moment it fires starts no
 * further scan. The result is shown only when it found more hits than before
 * (postQuantumScan.ts).
 */
import { MultiAccountWalletService } from '@/services/wallet';
import { AppLockSignal } from '@/services/secure/appLockState';
import { storedFalconPublicKey } from '@/services/secure/falcon/falconKeys';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { useRemoteSignerStore } from '@/store/remoteSignerStore';
import {
  AccountType,
  type AccountMetadata,
  type FalconAccountMetadata,
} from '@/types/wallet';
import { redactError } from '@/utils/logRedaction';
import { saltScanGeneration, startBackgroundSaltScan } from './postQuantumScan';

/** Incomplete re-runs after which a record is not re-run again. */
export const SALT_RESCAN_LIMIT = 3;

export interface RescanDeps {
  unlocked: () => boolean;
  subscribe: (listener: () => void) => () => void;
  /** Off a signer device. */
  enabled: () => boolean;
  /** Falcon usable on this device (waits for the shared self-test). */
  ready: () => Promise<boolean>;
  /** The wallet's accounts, read strictly. */
  readAccounts: () => Promise<AccountMetadata[]>;
  runScan: typeof startBackgroundSaltScan;
}

const defaultDeps: RescanDeps = {
  unlocked: () => AppLockSignal.isUnlocked(),
  subscribe: (listener) => AppLockSignal.subscribe(listener),
  enabled: () => useRemoteSignerStore.getState().appMode !== 'signer',
  ready: whenFalconReady,
  readAccounts: async () =>
    (await MultiAccountWalletService.readWalletStrict())?.accounts ?? [],
  runScan: startBackgroundSaltScan,
};

// Set on the first unlock: the re-run runs at most once per app run.
let fired = false;

/** Lets a test simulate a new app run. */
export function __resetSaltRescanForTests(): void {
  fired = false;
}

/**
 * Runs the re-run on the first unlock of this app run: at once when the app
 * is already unlocked, else on the first transition to unlocked. Later
 * unlocks, and later calls, do nothing. Returns an unsubscriber for a wiring
 * that has not fired yet. Never throws or rejects; failures are logged.
 */
export function startSaltRescanAfterUnlock(
  overrides: Partial<RescanDeps> = {}
): () => void {
  const deps: RescanDeps = { ...defaultDeps, ...overrides };
  let unsubscribe: (() => void) | undefined;
  const fire = () => {
    if (fired || !deps.unlocked()) return;
    fired = true;
    unsubscribe?.();
    unsubscribe = undefined;
    // The gates as the re-run fires, before anything it awaits: a cancel or a
    // wipe from here on stops it.
    const generation = saltScanGeneration();
    const epoch = wipeEpoch();
    void rescan(deps, generation, epoch).catch((error) => {
      console.warn('Post-quantum salt re-run failed:', redactError(error));
    });
  };
  if (fired) return () => {};
  if (deps.unlocked()) {
    fire();
    return () => {};
  }
  unsubscribe = deps.subscribe(fire);
  return () => {
    unsubscribe?.();
    unsubscribe = undefined;
  };
}

async function rescan(
  deps: RescanDeps,
  generation: number,
  epoch: number
): Promise<void> {
  const stopped = () =>
    saltScanGeneration() !== generation || wipedSince(epoch);
  if (!deps.enabled() || stopped()) return;
  const accounts = await deps.readAccounts();
  if (stopped()) return;

  const candidates: {
    account: FalconAccountMetadata;
    publicKey: Uint8Array;
  }[] = [];
  for (const account of accounts) {
    if (account.type !== AccountType.FALCON) continue;
    const previous = account.saltScan;
    if (previous?.status === 'complete') continue;
    if ((previous?.rescans ?? 0) >= SALT_RESCAN_LIMIT) continue;

    const publicKey = storedFalconPublicKey(account);
    if (!publicKey) {
      // No key (a record from before it was stored) is simply skipped. One
      // that does not check out is logged by id only, and left as it is.
      if (account.falconPublicKey !== undefined) {
        console.warn(
          `Post-quantum salt re-run skipped account ${account.id}: its stored key does not match the record`
        );
      }
      continue;
    }
    candidates.push({ account, publicKey });
  }
  // Nothing to re-run: the Falcon self-test is not started for nothing.
  if (candidates.length === 0) return;

  if (!(await deps.ready())) return;
  if (stopped()) return;

  for (const { account, publicKey } of candidates) {
    if (stopped()) return;
    // Checked and counted on the record as it is now, not the snapshot above:
    // it may have been completed, re-run or removed meanwhile.
    let begun: Awaited<
      ReturnType<typeof MultiAccountWalletService.beginSaltRescan>
    >;
    try {
      begun = await MultiAccountWalletService.beginSaltRescan(
        account.id,
        SALT_RESCAN_LIMIT
      );
    } catch (error) {
      console.warn(
        'Could not record the salt re-run; skipped:',
        redactError(error)
      );
      continue;
    }
    if (stopped()) return;
    if (!begun) continue;

    try {
      const result = await deps.runScan({
        accountId: account.id,
        address: account.address,
        salt: account.salt,
        publicKey,
        source: 'rescan',
        rescans: begun.rescans,
        previousHitCount: begun.previousHitCount,
        queuedEpoch: epoch,
      });
      await result?.settled;
    } catch (error) {
      console.warn('Post-quantum salt scan failed:', redactError(error));
    }
  }
}
