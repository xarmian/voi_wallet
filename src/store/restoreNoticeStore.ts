/**
 * The restore-result notice shown on Home after a phrase or file restore that
 * involved post-quantum accounts: what was added, the accounts offered, and
 * the background salt scan (also a background re-run's result, when it found
 * more hits than before). In memory only (the scan's summary persists on the
 * account record); cleared by dismissing it and by Delete Everything.
 */
import { create } from 'zustand';
import { registerWipeReset } from '@/services/wipe/gate';
import type {
  NonCanonicalPQAddress,
  SaltScanHit,
} from '@/services/secure/falcon/saltScan';
import type { NetworkId } from '@/types/network';
import type { NetworkAuthAccount } from '@/types/wallet';

export interface RestoreNoticeAccount {
  kind: 'standard' | 'post-quantum';
  address: string;
}

/**
 * Where the phrase check found activity for one restored account. A network
 * that couldn't be fully checked for it is in neither list.
 */
export interface RestoredActivity {
  account: RestoreNoticeAccount;
  found: NetworkId[];
  none: NetworkId[];
}

export type OfferState = 'offered' | 'adding' | 'added' | 'failed';

export interface RekeyedOffer {
  account: NetworkAuthAccount;
  state: OfferState;
}

export interface LegacyOffer {
  /** Null when it could not be derived (then 'lookup-failed'). */
  address: NonCanonicalPQAddress | null;
  /** 'state': offered as a watch account; 'lookup-failed': couldn't check. */
  status: 'state' | 'lookup-failed';
  controlsCount: number;
  added: boolean;
}

export interface RestoreNoticeScan {
  accountId: string;
  address: string;
  state: 'running' | 'complete' | 'incomplete' | 'cancelled';
  hits: SaltScanHit[];
  durationMs?: number;
  /** Hit addresses the user added as watch accounts. */
  addedHits: string[];
}

export interface RestoreNotice {
  /** 'rescan': a background re-run that found more hits, with no restore. */
  source: 'phrase' | 'file' | 'rescan';
  added: RestoreNoticeAccount[];
  alreadyPresent: RestoreNoticeAccount[];
  /** Already in the wallet with an empty key slot; a phrase put the key back. */
  keyRestored?: RestoreNoticeAccount[];
  /**
   * Set when the standard account was added, or its key put back, but the
   * post-quantum account was not added.
   */
  postQuantumFailed?: string;
  /** Set when the standard account is here but its key wasn't put back. */
  standardKeyFailed?: string;
  /** This device couldn't check the phrase for a post-quantum account. */
  postQuantumUnavailable: boolean;
  /** Per restored account, only for a phrase that was looked up. */
  activity?: RestoredActivity[];
  rekeyedOffers: RekeyedOffer[];
  legacy: LegacyOffer | null;
  scans: RestoreNoticeScan[];
}

interface RestoreNoticeState {
  notice: RestoreNotice | null;
  publish: (notice: RestoreNotice) => void;
  /** Applies `change` to the current notice; no-op when there is none. */
  update: (change: (notice: RestoreNotice) => RestoreNotice) => void;
  dismiss: () => void;
}

export const useRestoreNoticeStore = create<RestoreNoticeState>()((set) => ({
  notice: null,
  publish: (notice) => set({ notice }),
  update: (change) =>
    set((state) => (state.notice ? { notice: change(state.notice) } : state)),
  dismiss: () => set({ notice: null }),
}));

registerWipeReset('restore-notice', () => {
  useRestoreNoticeStore.getState().dismiss();
});
