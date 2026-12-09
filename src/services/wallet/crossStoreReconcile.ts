// TASK-222 — boot reconcile: repair cross-store secret/metadata half-state.
//
// Component 3 of the cross-store reset-hardening design (DOC-221; follows the
// TASK-220 primitives — durable pending-creation journal, in-memory reset
// generation, wipe tombstone — and the TASK-213 strict-read family). A crash
// mid-`storeAccount` (secret written, wallet-metadata not yet) or a reset that
// tears down one store but dies before the other can leave a durable half-state
// the live guards cannot catch on their own: an orphaned secret (present in the
// secure store, no matching wallet-blob account) or a phantom account (a blob
// STANDARD account whose secret is gone). This runs ONCE at boot and repairs it.
//
// FAIL-CLOSED is the whole safety story. The repair is DESTRUCTIVE (it deletes
// secrets and prunes accounts), and it infers "delete" from ABSENCE — so a
// swallowed read failure reported as "absent" would mass-delete live accounts.
// Every read/probe here is STRICT (propagates on failure/timeout). The pass is
// two-phase: gather EVERY read + probe first; if ANY of them throws, ABORT the
// whole thing having deleted NOTHING. Only when the entire picture is known
// without error does the destructive phase run.
//
// Invariant repaired (DOC-221): for every STANDARD account, `wallet-blob entry
// ⟺ secure secret exists`. A secret is OWNED by any blob account with its id,
// whatever the type (TASK-419): rekeying converts STANDARD → REKEYED in the blob
// only and deliberately retains the original key, so treating only STANDARD ids
// as owners deleted that key on every launch. WATCH / LEDGER / REMOTE_SIGNER
// accounts hold no secret; only STANDARD accounts are pruned as phantoms.
//
// Quarantine release (TASK-690): after the repairs, a destructive pass starts
// a release of the quarantine-registry ids a wallet account now owns
// (AccountSecureStorage.releaseWalletOwnedQuarantinedIds): an empty slot, or a
// slot that reads back the account's own key. It decides from its own reads
// inside the key mutex, never from this pass's Phase-1 values. The pass does
// not await it: the AuthContext caller times the whole pass out, and a timeout
// routes boot on a stale verdict, so the release must add nothing to the
// pass's timing or result. With a PIN set the vault is locked here, so only
// empty slots release at boot; the post-unlock step releases the rest. Best
// effort, counts-only logging.
//
// Bounded + never blocks boot: each probe is time-bounded, and the AuthContext
// caller additionally wraps the whole call in a timeout + best-effort catch, so
// a reconcile failure degrades to "no repair this boot", never a stuck splash.
//
// Logging is ids/status ONLY — never a key, mnemonic, or secret payload.

import { AccountSecureStorage } from '@/services/secure';

import { MultiAccountWalletService } from './index';
import { redactError } from '@/utils/logRedaction';
import {
  UnknownJournalCorruptError,
  hasDowngradedMarkers,
} from '@/services/secure/boundedWrites';

export interface ReconcileResult {
  /** false when Phase 1 hit a read/probe failure and the pass was aborted. */
  ran: boolean;
  /** true when a downgraded write marker made this pass report-only (nothing repaired). */
  reportOnly?: boolean;
  /** ids skipped because an UNKNOWN write for them is unresolved (nothing was verified for them). */
  skippedUnresolved?: number;
  orphanSecretsDeleted: string[];
  orphanSecretsQuarantined: string[];
  phantomAccountsPruned: string[];
  phantomAccountsSkippedLive: string[];
  staleJournalDropped: string[];
}

const EMPTY_RESULT: ReconcileResult = {
  ran: false,
  orphanSecretsDeleted: [],
  orphanSecretsQuarantined: [],
  phantomAccountsPruned: [],
  phantomAccountsSkippedLive: [],
  staleJournalDropped: [],
};

/**
 * Repair cross-store secret/metadata half-state, fail-closed. Safe to call once
 * at boot after the strict lock-determining reads succeed. Presence-based — needs
 * no unlock.
 *
 * Two phases with different failure semantics:
 *  - Phase 1 (reads/probes) is STRICT and all-or-nothing: any failure THROWS
 *    (rejects) before any mutation, so the pass deletes nothing on a bad read.
 *  - Phase 2 (mutations) is BEST-EFFORT: it never throws; the resolved summary
 *    reports the repairs that ACTUALLY completed, so a later-step failure cannot
 *    discard a verdict-affecting prune the caller must react to. Remaining repairs
 *    are retried next boot.
 *
 * `dropCompletedCreates` also drops the journal entry of a consistent id (secret
 * present and owned by a blob account): its creation completed, so no attempt
 * will commit it. Only a caller that knows no creation is in flight may set it.
 */
export async function reconcileCrossStoreHalfState(
  options: { dropCompletedCreates?: boolean } = {}
): Promise<ReconcileResult> {
  // ── Phase 1: STRICT reads. Any throw here aborts the whole pass (delete
  // nothing). getStandardAccountIdsStrict / readAccountListStrict / the journal
  // read all propagate a storage failure; a corrupt wallet blob propagates too.
  // readAccountListStrict (not getAllAccountIds) is READ-ONLY — getAllAccountIds
  // migrates a legacy list (write + delete), which would mutate the store during
  // this abort-safe read phase (Codex P2).
  const {
    standardIds: blobStandardIds,
    allIds: blobAllIds,
    standardAccounts,
  } = await MultiAccountWalletService.getBlobAccountIdsStrict();
  const accountListIds = await AccountSecureStorage.readAccountListStrict();
  const journal = await AccountSecureStorage.readPendingCreatesStrict();
  const quarantinedIds =
    await AccountSecureStorage.readQuarantinedIdsSalvaged();
  const journalIds = Object.keys(journal);
  let unknownWrites: Awaited<
    ReturnType<typeof AccountSecureStorage.readUnknownWritesStrict>
  >;
  try {
    unknownWrites = await AccountSecureStorage.readUnknownWritesStrict();
  } catch (error) {
    if (!(error instanceof UnknownJournalCorruptError)) throw error;
    // Marker first: if the reset then fails, the next pass is still report-only,
    // and a failure to set the marker cannot mask the reset's own error.
    await AccountSecureStorage.setReconcileRecoveryMarker();
    await AccountSecureStorage.resetUnknownWrites();
    return RECONCILE_ABORTED;
  }
  const recoveryMarked =
    await AccountSecureStorage.readReconcileRecoveryMarker();
  const unresolvedIds = new Set<string>();
  // Resolved entries are dropped only after the whole pass (below), so an
  // unresolved entry found later cannot leave a half-applied journal.
  const resolvedUnknownKeys: string[] = [];
  const deleteEntryIds: string[] = [];
  for (const key of Object.keys(unknownWrites)) {
    const id = key.startsWith('voi_account_secret_')
      ? key.slice('voi_account_secret_'.length)
      : key.startsWith('voi_account_metadata_')
        ? key.slice('voi_account_metadata_'.length)
        : null;
    // A SECRET-key delete that never landed (or whose re-delete failed) leaves the
    // secret behind with no owner (a metadata delete must never widen the orphan
    // set): only this explicit secret-delete journal entry authorizes deletion.
    if (
      id &&
      key.startsWith('voi_account_secret_') &&
      unknownWrites[key]?.op === 'delete'
    )
      deleteEntryIds.push(id);
    const resolved = await AccountSecureStorage.resolveUnknownWrite(key);
    if (resolved) resolvedUnknownKeys.push(key);
    if (!resolved && id) unresolvedIds.add(id);
    if (!resolved && !id)
      throw new Error('Unknown write prevents safe reconcile');
  }

  const blobStandardSet = new Set(blobStandardIds);
  const blobAnySet = new Set(blobAllIds);

  // Candidate universe: every id that could be half-committed in EITHER store.
  // The journal closes the unindexed-secret gap — a secret written just before a
  // crash is journaled even before it reaches the account list.
  const candidates = new Set<string>([
    ...blobStandardIds,
    ...accountListIds,
    ...journalIds,
    ...deleteEntryIds,
    ...quarantinedIds,
  ]);

  // Probe EVERY candidate's secret presence before touching anything. Run the
  // probes CONCURRENTLY (Promise.all) so Phase 1 wall-clock is one probe deep, not
  // the sum over N candidates — otherwise a multi-account device can be starved by
  // the caller's boot timeout and never actually repair. Fail-closed is preserved:
  // Promise.all rejects on the FIRST probe throw/timeout, so the whole pass aborts
  // before any mutation — we never delete on a partially-read picture.
  const candidateList = [...candidates].filter((id) => !unresolvedIds.has(id));
  const presence = await Promise.all(
    candidateList.map((id) =>
      AccountSecureStorage.probeSecretPresenceStrict(id)
    )
  );
  const secretPresent = new Map<string, boolean>(
    candidateList.map((id, i) => [id, presence[i]])
  );

  // ── Phase 2: classify + act. Reached ONLY when every read/probe above
  // succeeded, so an "absent" below is a true absence, never a swallowed error.
  const orphanSecretIds: string[] = [];
  const quarantinedOrphanIds: string[] = [];
  const phantomIds: string[] = [];
  const staleJournalIds: string[] = [];
  const completedCreateIds: string[] = [];

  for (const id of candidates) {
    if (unresolvedIds.has(id)) continue;
    const hasSecret = secretPresent.get(id) === true;
    const inBlob = blobStandardSet.has(id);
    const ownedByBlob = blobAnySet.has(id);
    const inJournal = journal[id] !== undefined;

    if (hasSecret && !ownedByBlob) {
      // Orphan secret: a live secret with NO wallet-blob account of any type.
      // Delete the secret (+ its secure metadata/list entry) and drop any
      // journal entry. A REKEYED account's retained key is owned, never this.
      if (deleteEntryIds.includes(id)) orphanSecretIds.push(id);
      else quarantinedOrphanIds.push(id);
    } else if (!hasSecret && inBlob) {
      // Phantom account: a blob STANDARD account whose secret is gone. Prune it
      // from the blob (the account is unusable — no key to sign with).
      phantomIds.push(id);
    } else if (!hasSecret && !inBlob && inJournal) {
      // Stale journal entry: a never-completed / already-cleaned creation left a
      // journal id with no secret and no account. Drop the bookkeeping.
      staleJournalIds.push(id);
    } else if (hasSecret && ownedByBlob && inJournal) {
      // Consistent id still journaled: its creation completed.
      completedCreateIds.push(id);
    }
    // hasSecret && inBlob → consistent; !hasSecret && !inBlob && !inJournal →
    // (an account-list-only ghost) not a repair target of this design; left as-is.
  }

  // Phase 2 is BEST-EFFORT and reports what it ACTUALLY completed. Fail-closed is
  // a Phase-1 property (never delete on a bad read); once Phase 1 passed cleanly,
  // a Phase-2 mutation FAILURE is a storage error, not a safety issue. Crucially,
  // a later-step failure must NOT discard the outcome: if a phantom prune already
  // emptied the wallet and then an orphan delete throws, the caller still needs to
  // see phantomAccountsPruned so it can refresh the (now stale) lock verdict (Codex
  // P2). So track completed work and return it even if a step throws.
  const phantomsPruned: string[] = [];
  const phantomsSkippedLive: string[] = [];
  const orphansDeleted: string[] = [];
  const journalDropped: string[] = [];
  // Ruling B: while any downgraded bookkeeping marker exists in this process a late
  // STALE account-list/metadata write could make a live secret look orphaned, so
  // the pass is REPORT ONLY (no phantom prune, no orphan delete) until a cold
  // start. Resolved-entry and stale-journal bookkeeping drops may still happen.
  const nonDestructive = hasDowngradedMarkers() || recoveryMarked;
  if (nonDestructive && (phantomIds.length > 0 || orphanSecretIds.length > 0))
    console.log(
      `[bootReconcile] non-destructive (downgraded write marker): would prune ` +
        `${phantomIds.length} phantom(s) and delete ${orphanSecretIds.length} orphan secret(s)`
    );
  if (quarantinedOrphanIds.length > 0)
    console.log(
      `[bootReconcile] quarantined ${quarantinedOrphanIds.length} orphan secret(s)`
    );
  try {
    if (quarantinedOrphanIds.length > 0) {
      await AccountSecureStorage.addQuarantinedIds(quarantinedOrphanIds);
    }
    // Prune phantoms FIRST — the only mutation that can change the boot lock
    // verdict (emptying the wallet ⇒ canonical clearAllWallets) — so the
    // verdict-affecting change is committed as early as possible.
    if (!nonDestructive && !hasDowngradedMarkers() && phantomIds.length > 0) {
      const { liveIds, acted } =
        await AccountSecureStorage.runWithConfirmedAbsentSecrets(
          phantomIds,
          async (confirmedAbsent, signal) => {
            if (signal.aborted) {
              console.log(
                `[bootReconcile] skipped aborted phantom prune for ids ${confirmedAbsent.join(',')}`
              );
              return false;
            }
            const removalRecords = standardAccounts
              .filter(
                (account) =>
                  confirmedAbsent.includes(account.id) &&
                  !deleteEntryIds.includes(account.id)
              )
              .map(({ id, address, label }) => ({ id, address, label }));
            const writtenIds = removalRecords.map(({ id }) => id);
            let pruneSucceeded = false;
            try {
              try {
                if (removalRecords.length > 0)
                  await AccountSecureStorage.recordUnexplainedRemovalsLocked(
                    removalRecords
                  );
              } catch {
                console.warn(
                  `[bootReconcile] skipped phantom prune(s) for ids ${confirmedAbsent.join(',')}: removal record write failed`
                );
                return false;
              }
              if (signal.aborted) {
                console.log(
                  `[bootReconcile] skipped aborted phantom prune for ids ${confirmedAbsent.join(',')}`
                );
                return false;
              }
              if (hasDowngradedMarkers()) return false;
              pruneSucceeded =
                await MultiAccountWalletService.pruneStandardAccounts(
                  confirmedAbsent,
                  {
                    shouldAbort: () => signal.aborted,
                    onCommit: () => {
                      signal.committed = true;
                    },
                  }
                );
              return pruneSucceeded;
            } finally {
              if (!pruneSucceeded && !signal.committed) {
                for (const id of writtenIds) {
                  try {
                    await AccountSecureStorage.clearUnexplainedRemoval(id);
                  } catch {
                    console.warn(
                      `[bootReconcile] failed to clear removal record for id ${id}`
                    );
                  }
                }
              }
            }
          }
        );
      phantomsSkippedLive.push(...liveIds);
      if (liveIds.length > 0)
        console.log(
          `[bootReconcile] skipped ${liveIds.length} live phantom candidate(s)`
        );
      if (acted) {
        const confirmedAbsent = phantomIds.filter(
          (id) => !liveIds.includes(id)
        );
        phantomsPruned.push(...confirmedAbsent);
        await AccountSecureStorage.dropPendingCreateEntries(confirmedAbsent);
        journalDropped.push(
          ...confirmedAbsent.filter((id) => journal[id] !== undefined)
        );
      }
    }
    // Deletes: each acquires the key-mutation mutex, serialized against any secret
    // write. deleteAccount removes secret + secure metadata + account-list entry.
    for (const id of nonDestructive ? [] : orphanSecretIds) {
      // A downgrade that happened during this pass stops further destruction.
      if (hasDowngradedMarkers()) break;
      await AccountSecureStorage.deleteAccount(id);
      orphansDeleted.push(id);
    }
    // Drop journal entries for the orphans we just deleted, the stale entries
    // and, when asked, completed creations.
    const journalIdsToDrop = [
      ...orphansDeleted,
      ...staleJournalIds,
      ...(options.dropCompletedCreates && !nonDestructive
        ? completedCreateIds
        : []),
    ];
    if (journalIdsToDrop.length > 0) {
      await AccountSecureStorage.dropPendingCreateEntries(journalIdsToDrop);
      journalDropped.push(...journalIdsToDrop);
    }
    for (const key of resolvedUnknownKeys) {
      await AccountSecureStorage.dropUnknownWrite(key, unknownWrites[key]);
    }
    if (recoveryMarked && !hasDowngradedMarkers())
      await AccountSecureStorage.clearReconcileRecoveryMarker();
  } catch (error) {
    // A Phase-2 repair failed after Phase 1 passed cleanly. Keep the partial
    // outcome (below) so the caller can still refresh the verdict; the remaining
    // repairs are retried on the next boot. ids/status only — no secret material.
    console.warn(
      '[bootReconcile] Phase 2 repair partially failed:',
      redactError(error)
    );
  }

  // TASK-690: release the quarantine-registry ids a wallet account now owns (a
  // restore can store a live account under a quarantined id). Destructive passes
  // only, and only when the registry named something; the release re-reads the
  // registry, the wallet and the account list inside the key mutex and decides
  // from those reads alone. Started, not awaited: the caller's boot timeout
  // covers this whole pass, so the release (a mutex wait, a Falcon readiness
  // wait, several reads) must not delay it, and this pass's result never
  // depends on it. Best effort: a failure keeps every id quarantined.
  if (!nonDestructive && !hasDowngradedMarkers() && quarantinedIds.length > 0) {
    // An async wrapper, so even a synchronous throw lands in the catch.
    void (async () => {
      try {
        const { released, mismatched } =
          await AccountSecureStorage.releaseWalletOwnedQuarantinedIds(
            async () =>
              (await MultiAccountWalletService.readWalletStrict())?.accounts ??
              []
          );
        if (released.length > 0)
          console.log(
            `[bootReconcile] released ${released.length} quarantine entr(ies) the wallet owns`
          );
        if (mismatched.length > 0)
          console.log(
            `[bootReconcile] kept ${mismatched.length} wallet-owned quarantine entr(ies) holding another key`
          );
      } catch (error) {
        console.warn(
          '[bootReconcile] quarantine release failed:',
          redactError(error)
        );
      }
    })();
  }

  if (
    orphansDeleted.length > 0 ||
    phantomsPruned.length > 0 ||
    journalDropped.length > 0
  ) {
    // ids/status only — no key/mnemonic/secret material.
    console.log(
      `[bootReconcile] repaired cross-store half-state: ` +
        `${orphansDeleted.length} orphan secret(s), ` +
        `${phantomsPruned.length} phantom account(s), ` +
        `${journalDropped.length} journal entr(ies) dropped`
    );
  }

  return {
    ran: true,
    reportOnly: nonDestructive || undefined,
    skippedUnresolved: unresolvedIds.size || undefined,
    orphanSecretsDeleted: orphansDeleted,
    orphanSecretsQuarantined: quarantinedOrphanIds,
    phantomAccountsPruned: phantomsPruned,
    phantomAccountsSkippedLive: phantomsSkippedLive,
    staleJournalDropped: staleJournalIds.filter((id) =>
      journalDropped.includes(id)
    ),
  };
}

/** The aborted-pass result, exported for the caller's logging/telemetry. */
export const RECONCILE_ABORTED = EMPTY_RESULT;
