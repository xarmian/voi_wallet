// TASK-222 — boot reconcile (Component 3 of the cross-store reset-hardening
// design, DOC-221). These prove the FAIL-CLOSED orchestration: the pass gathers
// every strict read + secret probe first and, on ANY read/probe failure, aborts
// having mutated NOTHING. Only on a fully-known picture does it repair the three
// half-state classes — orphan secret, phantom account, stale journal entry.
//
// The coordinator's own logic is the safety surface, so we mock the two services
// it drives and assert exactly which mutations run (and, crucially, which do NOT).
//
// SECURITY NOTE: no key material anywhere — ids are opaque strings.

jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    readAccountListStrict: jest.fn(),
    readPendingCreatesStrict: jest.fn(),
    readUnknownWritesStrict: jest.fn(async () => ({})),
    resolveUnknownWrite: jest.fn(async () => true),
    dropUnknownWrite: jest.fn(async () => {}),
    probeSecretPresenceStrict: jest.fn(),
    deleteAccount: jest.fn(async () => {}),
    dropPendingCreateEntries: jest.fn(async () => {}),
    readQuarantinedIdsSalvaged: jest.fn(async () => []),
    addQuarantinedIds: jest.fn(async () => {}),
    removeQuarantinedIds: jest.fn(async () => {}),
    releaseWalletOwnedQuarantinedIds: jest.fn(async () => ({
      released: [],
      mismatched: [],
    })),
    readReconcileRecoveryMarker: jest.fn(async () => false),
    setReconcileRecoveryMarker: jest.fn(async () => {}),
    clearReconcileRecoveryMarker: jest.fn(async () => {}),
    recordUnexplainedRemovals: jest.fn(async () => {}),
    recordUnexplainedRemovalsLocked: jest.fn(async () => {}),
    clearUnexplainedRemoval: jest.fn(async () => {}),
    runWithConfirmedAbsentSecrets: jest.fn(
      async (
        ids: string[],
        action: (
          ids: string[],
          signal: { aborted: boolean; committed: boolean }
        ) => Promise<boolean>
      ) => ({
        confirmedAbsent: ids,
        liveIds: [],
        acted: ids.length
          ? await action(ids, { aborted: false, committed: false })
          : false,
      })
    ),
  },
}));

jest.mock('../index', () => ({
  MultiAccountWalletService: {
    getStandardAccountIdsStrict: jest.fn(),
    getBlobAccountIdsStrict: jest.fn(),
    pruneStandardAccounts: jest.fn(async () => true),
    readWalletStrict: jest.fn(async () => null),
  },
}));

jest.mock('@/services/secure/boundedWrites', () => ({
  ...jest.requireActual('@/services/secure/boundedWrites'),
  hasDowngradedMarkers: jest.fn(() => false),
}));

import { AccountSecureStorage } from '@/services/secure';
import { hasDowngradedMarkers } from '@/services/secure/boundedWrites';
import { MultiAccountWalletService } from '../index';
import { reconcileCrossStoreHalfState } from '../crossStoreReconcile';

const downgraded = hasDowngradedMarkers as unknown as jest.Mock;

const secure = AccountSecureStorage as unknown as {
  readAccountListStrict: jest.Mock;
  readPendingCreatesStrict: jest.Mock;
  readUnknownWritesStrict: jest.Mock;
  probeSecretPresenceStrict: jest.Mock;
  deleteAccount: jest.Mock;
  dropPendingCreateEntries: jest.Mock;
  readQuarantinedIdsSalvaged: jest.Mock;
  addQuarantinedIds: jest.Mock;
  releaseWalletOwnedQuarantinedIds: jest.Mock;
  readReconcileRecoveryMarker: jest.Mock;
  recordUnexplainedRemovals: jest.Mock;
  recordUnexplainedRemovalsLocked: jest.Mock;
  runWithConfirmedAbsentSecrets: jest.Mock;
};
const wallet = MultiAccountWalletService as unknown as {
  getStandardAccountIdsStrict: jest.Mock;
  getBlobAccountIdsStrict: jest.Mock;
  pruneStandardAccounts: jest.Mock;
  readWalletStrict: jest.Mock;
};

/**
 * Configure the mocked stores.
 * @param blob   STANDARD account ids in the wallet blob.
 * @param others non-STANDARD (e.g. REKEYED/WATCH) account ids in the blob.
 * @param list   ids in the secure account list (voi_account_list).
 * @param journal pending-creation journal { id: token }.
 * @param secrets set of ids whose secret is PRESENT.
 */
function setup(opts: {
  blob?: string[];
  others?: string[];
  list?: string[];
  journal?: Record<string, string>;
  secrets?: string[];
}) {
  const secrets = new Set(opts.secrets ?? []);
  secure.readAccountListStrict.mockResolvedValue(opts.list ?? []);
  secure.readPendingCreatesStrict.mockResolvedValue(opts.journal ?? {});
  secure.readUnknownWritesStrict.mockResolvedValue({});
  secure.readQuarantinedIdsSalvaged.mockResolvedValue([]);
  wallet.getStandardAccountIdsStrict.mockResolvedValue(opts.blob ?? []);
  wallet.getBlobAccountIdsStrict.mockResolvedValue({
    standardIds: opts.blob ?? [],
    allIds: [...(opts.blob ?? []), ...(opts.others ?? [])],
    standardAccounts: (opts.blob ?? []).map((id) => ({
      id,
      address: `addr-${id}`,
      label: `label-${id}`,
    })),
  });
  secure.probeSecretPresenceStrict.mockImplementation(async (id: string) =>
    secrets.has(id)
  );
}

function assertNoMutation() {
  expect(secure.deleteAccount).not.toHaveBeenCalled();
  expect(secure.dropPendingCreateEntries).not.toHaveBeenCalled();
  expect(wallet.pruneStandardAccounts).not.toHaveBeenCalled();
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('reconcileCrossStoreHalfState — fail-closed abort (delete nothing)', () => {
  it('aborts and mutates nothing when the wallet-blob strict read throws', async () => {
    setup({ list: ['a'], secrets: ['a'] });
    wallet.getStandardAccountIdsStrict.mockRejectedValue(
      new Error('blob read failed')
    );
    wallet.getBlobAccountIdsStrict.mockRejectedValue(
      new Error('blob read failed')
    );

    await expect(reconcileCrossStoreHalfState()).rejects.toThrow(
      'blob read failed'
    );
    assertNoMutation();
  });

  it('aborts and mutates nothing when the account-list read throws', async () => {
    setup({ blob: ['a'], secrets: ['a'] });
    secure.readAccountListStrict.mockRejectedValue(
      new Error('list read failed')
    );

    await expect(reconcileCrossStoreHalfState()).rejects.toThrow(
      'list read failed'
    );
    assertNoMutation();
  });

  it('aborts and mutates nothing when the journal read throws', async () => {
    setup({ blob: ['a'], secrets: ['a'] });
    secure.readPendingCreatesStrict.mockRejectedValue(
      new Error('journal read failed')
    );

    await expect(reconcileCrossStoreHalfState()).rejects.toThrow(
      'journal read failed'
    );
    assertNoMutation();
  });

  // THE regression: a single probe failure must NOT be read as "secret absent"
  // and mass-delete/prune. It must abort the entire destructive pass.
  it('aborts and mass-deletes NOTHING when any secret probe throws', async () => {
    // Three blob STANDARD accounts; probing the second one fails. If the pass
    // treated the failure (or the other absences) as truth it would prune all.
    setup({ blob: ['a', 'b', 'c'], list: ['a', 'b', 'c'] });
    secure.probeSecretPresenceStrict.mockImplementation(async (id: string) => {
      if (id === 'b') throw new Error('keychain wedged');
      return false; // a, c would look phantom — must NOT be pruned
    });

    await expect(reconcileCrossStoreHalfState()).rejects.toThrow(
      'keychain wedged'
    );
    assertNoMutation();
  });

  it('aborts when a probe times out (bounded, treated as read failure)', async () => {
    setup({ blob: ['a'], list: ['a'] });
    secure.probeSecretPresenceStrict.mockRejectedValue(
      new Error('secret presence probe timed out after 1500ms')
    );

    await expect(reconcileCrossStoreHalfState()).rejects.toThrow('timed out');
    assertNoMutation();
  });
});

describe('reconcileCrossStoreHalfState — repairs (clean read picture)', () => {
  it('quarantines an orphan with only a pending-create entry', async () => {
    setup({
      blob: [],
      list: ['orphan'],
      journal: { orphan: 't1' },
      secrets: ['orphan'],
    });

    const result = await reconcileCrossStoreHalfState();

    expect(secure.deleteAccount).not.toHaveBeenCalled();
    expect(secure.addQuarantinedIds).toHaveBeenCalledWith(['orphan']);
    expect(secure.dropPendingCreateEntries).not.toHaveBeenCalled();
    expect(wallet.pruneStandardAccounts).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ran: true,
      reportOnly: undefined,
      skippedUnresolved: undefined,
      orphanSecretsDeleted: [],
      orphanSecretsQuarantined: ['orphan'],
      phantomAccountsPruned: [],
      staleJournalDropped: [],
    });
  });

  it('prunes a phantom account (blob STANDARD, secret strictly absent)', async () => {
    setup({ blob: ['phantom'], list: ['phantom'], secrets: [] });

    const result = await reconcileCrossStoreHalfState();

    expect(wallet.pruneStandardAccounts).toHaveBeenCalledTimes(1);
    expect(wallet.pruneStandardAccounts).toHaveBeenCalledWith(
      ['phantom'],
      expect.objectContaining({ shouldAbort: expect.any(Function) })
    );
    expect(secure.deleteAccount).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ran: true,
      phantomAccountsPruned: ['phantom'],
      orphanSecretsDeleted: [],
    });
  });

  it('records only address and label before pruning a phantom', async () => {
    setup({ blob: ['phantom'], list: ['phantom'], secrets: [] });
    const calls: string[] = [];
    secure.recordUnexplainedRemovalsLocked.mockImplementation(async () => {
      calls.push('record');
    });
    wallet.pruneStandardAccounts.mockImplementation(async () => {
      calls.push('prune');
      return true;
    });
    await reconcileCrossStoreHalfState();
    expect(secure.recordUnexplainedRemovalsLocked).toHaveBeenCalledWith([
      { id: 'phantom', address: 'addr-phantom', label: 'label-phantom' },
    ]);
    expect(calls).toEqual(['record', 'prune']);
    expect(
      JSON.stringify(secure.recordUnexplainedRemovalsLocked.mock.calls[0][0])
    ).not.toMatch(/secret|mnemonic|key/i);
  });

  it('does not write a removal record when the bounded action is already aborted', async () => {
    setup({ blob: ['phantom'], list: ['phantom'], secrets: [] });
    secure.runWithConfirmedAbsentSecrets.mockImplementationOnce(
      async (
        ids: string[],
        action: (
          ids: string[],
          signal: { aborted: boolean; committed: boolean }
        ) => Promise<boolean>
      ) => ({
        confirmedAbsent: ids,
        liveIds: [],
        acted: await action(ids, { aborted: true, committed: false }),
      })
    );
    await reconcileCrossStoreHalfState();
    expect(secure.recordUnexplainedRemovalsLocked).not.toHaveBeenCalled();
    expect(wallet.pruneStandardAccounts).not.toHaveBeenCalled();
  });

  it('skips phantom prune when recording the removal fails', async () => {
    setup({ blob: ['phantom'], list: ['phantom'], secrets: [] });
    secure.recordUnexplainedRemovalsLocked.mockRejectedValueOnce(
      new Error('write failed')
    );
    await expect(reconcileCrossStoreHalfState()).resolves.toMatchObject({
      ran: true,
      phantomAccountsPruned: [],
      phantomAccountsSkippedLive: [],
    });
    expect(wallet.pruneStandardAccounts).not.toHaveBeenCalled();
  });

  it('keeps a phantom journal entry when prune reports no write', async () => {
    setup({
      blob: ['phantom'],
      list: ['phantom'],
      journal: { phantom: 'token' },
    });
    wallet.pruneStandardAccounts.mockResolvedValueOnce(false);
    const result = await reconcileCrossStoreHalfState();
    expect(result.phantomAccountsPruned).toEqual([]);
    expect(secure.dropPendingCreateEntries).not.toHaveBeenCalledWith([
      'phantom',
    ]);
  });

  it('reports and drops the journal only when prune reports a write', async () => {
    setup({
      blob: ['phantom'],
      list: ['phantom'],
      journal: { phantom: 'token' },
    });
    wallet.pruneStandardAccounts.mockResolvedValueOnce(true);
    const result = await reconcileCrossStoreHalfState();
    expect(result.phantomAccountsPruned).toEqual(['phantom']);
    expect(secure.dropPendingCreateEntries).toHaveBeenCalledWith(['phantom']);
  });

  it('drops a stale journal entry (no secret, no blob account)', async () => {
    setup({ blob: [], list: [], journal: { stale: 't9' }, secrets: [] });

    const result = await reconcileCrossStoreHalfState();

    expect(secure.dropPendingCreateEntries).toHaveBeenCalledWith(['stale']);
    expect(secure.deleteAccount).not.toHaveBeenCalled();
    expect(wallet.pruneStandardAccounts).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ran: true, staleJournalDropped: ['stale'] });
  });

  it('is a no-op on a fully-consistent picture (blob ⟺ secret)', async () => {
    setup({ blob: ['a', 'b'], list: ['a', 'b'], secrets: ['a', 'b'] });

    const result = await reconcileCrossStoreHalfState();

    assertNoMutation();
    expect(result).toEqual({
      ran: true,
      reportOnly: undefined,
      skippedUnresolved: undefined,
      orphanSecretsDeleted: [],
      orphanSecretsQuarantined: [],
      phantomAccountsPruned: [],
      phantomAccountsSkippedLive: [],
      staleJournalDropped: [],
    });
  });

  it('does NOT touch an account-list-only ghost (no secret, no blob, no journal)', async () => {
    // An id in the account list with neither secret nor blob account nor journal
    // entry is out of this design's three repair classes — left as-is.
    setup({ blob: [], list: ['ghost'], secrets: [] });

    const result = await reconcileCrossStoreHalfState();

    assertNoMutation();
    expect(result.ran).toBe(true);
  });

  it('handles a mixed picture: orphan + phantom + stale together', async () => {
    setup({
      blob: ['phantom', 'ok'],
      list: ['orphan', 'ok'],
      journal: { orphan: 't1', stale: 't2' },
      secrets: ['orphan', 'ok'],
    });

    const result = await reconcileCrossStoreHalfState();

    // Pending-create provenance is not permission to erase a live secret.
    expect(secure.deleteAccount).not.toHaveBeenCalled();
    // phantom: blob STANDARD, secret absent → prune
    expect(wallet.pruneStandardAccounts).toHaveBeenCalledWith(
      ['phantom'],
      expect.objectContaining({ shouldAbort: expect.any(Function) })
    );
    // Only the stale journal entry is dropped; the orphan entry is retained.
    const dropped = secure.dropPendingCreateEntries.mock.calls.flatMap(
      (call) => call[0] as string[]
    );
    expect(dropped.sort()).toEqual(['phantom', 'stale']);
    expect(secure.addQuarantinedIds).toHaveBeenCalledWith(['orphan']);
    expect(result).toMatchObject({
      ran: true,
      orphanSecretsDeleted: [],
      orphanSecretsQuarantined: ['orphan'],
      phantomAccountsPruned: ['phantom'],
      staleJournalDropped: ['stale'],
    });
  });
});

describe('reconcileCrossStoreHalfState — Phase 2 is best-effort (partial failure)', () => {
  // Codex P2: prune runs first; if a later journaled orphan delete throws, the outcome must
  // still report the completed prune so the caller can refresh the (now stale)
  // lock verdict — the reconcile must NOT throw away the result.
  it('preserves a completed phantom prune when a later orphan delete throws', async () => {
    setup({
      blob: ['phantom'],
      list: ['orphan'],
      journal: {},
      secrets: ['orphan'],
    });
    secure.readUnknownWritesStrict.mockResolvedValue({
      voi_account_secret_orphan: { op: 'delete' },
    });
    secure.deleteAccount.mockRejectedValueOnce(
      new Error('keychain delete failed')
    );

    // Does NOT reject — Phase 2 is best-effort.
    const result = await reconcileCrossStoreHalfState();

    expect(wallet.pruneStandardAccounts).toHaveBeenCalledWith(
      ['phantom'],
      expect.objectContaining({ shouldAbort: expect.any(Function) })
    );
    expect(result.ran).toBe(true);
    // The prune completed and is reported so the caller refreshes the verdict...
    expect(result.phantomAccountsPruned).toEqual(['phantom']);
    // ...but the failed orphan delete is NOT reported as done.
    expect(result.orphanSecretsDeleted).toEqual([]);
    // Journal drop for the failed orphan did not run (retried next boot).
    expect(secure.dropPendingCreateEntries).toHaveBeenCalledWith(['phantom']);
  });

  it('reports no completed work when the phantom prune itself throws', async () => {
    setup({ blob: ['phantom'], list: [], journal: {}, secrets: [] });
    wallet.pruneStandardAccounts.mockRejectedValueOnce(
      new Error('storeWallet failed')
    );

    const result = await reconcileCrossStoreHalfState();

    expect(result.ran).toBe(true);
    // Prune threw → not recorded → caller does NOT refresh (wallet likely intact).
    expect(result.phantomAccountsPruned).toEqual([]);
  });
});

describe('reconcileCrossStoreHalfState — non-STANDARD owners (TASK-419)', () => {
  it('keeps the retained key of a STANDARD-origin REKEYED account', async () => {
    // rekeyManager converts STANDARD → REKEYED in the blob only; the id, its
    // secret and its secure list entry are deliberately retained.
    setup({ others: ['rekeyed'], list: ['rekeyed'], secrets: ['rekeyed'] });

    const result = await reconcileCrossStoreHalfState();

    expect(result.ran).toBe(true);
    expect(result.orphanSecretsDeleted).toEqual([]);
    assertNoMutation();
  });

  it('quarantines a secret that no blob account of any type owns without provenance', async () => {
    setup({
      others: ['rekeyed'],
      list: ['rekeyed', 'orphan'],
      secrets: ['rekeyed', 'orphan'],
    });

    const result = await reconcileCrossStoreHalfState();

    expect(secure.deleteAccount).not.toHaveBeenCalled();
    expect(result.orphanSecretsDeleted).toEqual([]);
    expect(result.orphanSecretsQuarantined).toEqual(['orphan']);
  });

  it('never prunes a non-STANDARD blob account as a phantom', async () => {
    setup({ others: ['watch'], list: ['watch'], secrets: [] });

    await reconcileCrossStoreHalfState();

    expect(wallet.pruneStandardAccounts).not.toHaveBeenCalled();
  });

  it('keeps a journaled REKEYED secret and leaves its journal entry', async () => {
    setup({
      others: ['rekeyed'],
      journal: { rekeyed: 'attempt' },
      secrets: ['rekeyed'],
    });

    await reconcileCrossStoreHalfState();

    expect(secure.deleteAccount).not.toHaveBeenCalled();
    expect(secure.dropPendingCreateEntries).not.toHaveBeenCalled();
  });
});

/** Settles the microtasks and one macrotask after a started release. */
async function flushStartedRelease() {
  await new Promise((resolve) => setImmediate(resolve));
}

describe('reconcileCrossStoreHalfState — releases wallet-owned quarantine entries', () => {
  afterEach(() => {
    downgraded.mockReturnValue(false);
    secure.readReconcileRecoveryMarker.mockResolvedValue(false);
  });

  it('calls the release once on a destructive pass when the registry names an id', async () => {
    setup({ blob: ['owned'], list: ['owned'], secrets: ['owned'] });
    secure.readQuarantinedIdsSalvaged.mockResolvedValue(['owned']);

    const result = await reconcileCrossStoreHalfState();

    expect(result.ran).toBe(true);
    expect(secure.releaseWalletOwnedQuarantinedIds).toHaveBeenCalledTimes(1);
  });

  it('hands the release a reader that reads the wallet strictly when called', async () => {
    setup({ blob: ['owned'], list: ['owned'], secrets: ['owned'] });
    secure.readQuarantinedIdsSalvaged.mockResolvedValue(['owned']);
    const accounts = [{ id: 'owned', type: 'standard', address: 'addr' }];
    wallet.readWalletStrict.mockResolvedValue({ accounts });

    await reconcileCrossStoreHalfState();

    const reader = secure.releaseWalletOwnedQuarantinedIds.mock.calls[0][0];
    expect(wallet.readWalletStrict).not.toHaveBeenCalled();
    await expect(reader()).resolves.toEqual(accounts);
    wallet.readWalletStrict.mockResolvedValue(null);
    await expect(reader()).resolves.toEqual([]);
  });

  it('does not call the release when the registry is empty', async () => {
    setup({ blob: ['owned'], list: ['owned'], secrets: ['owned'] });

    await reconcileCrossStoreHalfState();

    expect(secure.releaseWalletOwnedQuarantinedIds).not.toHaveBeenCalled();
  });

  it('does not call the release when the recovery marker is set', async () => {
    setup({ blob: ['owned'], list: ['owned'], secrets: ['owned'] });
    secure.readQuarantinedIdsSalvaged.mockResolvedValue(['owned']);
    secure.readReconcileRecoveryMarker.mockResolvedValue(true);

    const result = await reconcileCrossStoreHalfState();

    expect(result.reportOnly).toBe(true);
    expect(secure.releaseWalletOwnedQuarantinedIds).not.toHaveBeenCalled();
  });

  it('does not call the release while a downgraded write marker exists', async () => {
    setup({ blob: ['owned'], list: ['owned'], secrets: ['owned'] });
    secure.readQuarantinedIdsSalvaged.mockResolvedValue(['owned']);
    downgraded.mockReturnValue(true);

    const result = await reconcileCrossStoreHalfState();

    expect(result.reportOnly).toBe(true);
    expect(secure.releaseWalletOwnedQuarantinedIds).not.toHaveBeenCalled();
  });

  it('a rejecting release still resolves the pass with an unchanged result', async () => {
    setup({
      blob: ['owned'],
      list: ['owned', 'orphan'],
      secrets: ['owned', 'orphan'],
    });
    secure.readQuarantinedIdsSalvaged.mockResolvedValue(['owned']);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    secure.releaseWalletOwnedQuarantinedIds.mockRejectedValueOnce(
      new Error('registry write failed')
    );

    const result = await reconcileCrossStoreHalfState();
    // The release is started, not awaited: let its rejection settle.
    await flushStartedRelease();

    expect(result).toEqual({
      ran: true,
      reportOnly: undefined,
      skippedUnresolved: undefined,
      orphanSecretsDeleted: [],
      orphanSecretsQuarantined: ['orphan'],
      phantomAccountsPruned: [],
      phantomAccountsSkippedLive: [],
      staleJournalDropped: [],
    });
    expect(warn).toHaveBeenCalledWith(
      '[bootReconcile] quarantine release failed:',
      expect.anything()
    );
    warn.mockRestore();
    log.mockRestore();
  });

  it('a release that never settles does not hold the pass: it resolves with the unchanged result', async () => {
    setup({
      blob: ['owned'],
      list: ['owned', 'orphan'],
      secrets: ['owned', 'orphan'],
    });
    secure.readQuarantinedIdsSalvaged.mockResolvedValue(['owned']);
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    secure.releaseWalletOwnedQuarantinedIds.mockReturnValueOnce(
      new Promise(() => {})
    );
    const held = Symbol('held');
    let timer: ReturnType<typeof setTimeout> | undefined;

    const result = await Promise.race([
      reconcileCrossStoreHalfState(),
      new Promise<typeof held>((resolve) => {
        timer = setTimeout(() => resolve(held), 1000);
      }),
    ]);
    clearTimeout(timer);

    expect(secure.releaseWalletOwnedQuarantinedIds).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      ran: true,
      reportOnly: undefined,
      skippedUnresolved: undefined,
      orphanSecretsDeleted: [],
      orphanSecretsQuarantined: ['orphan'],
      phantomAccountsPruned: [],
      phantomAccountsSkippedLive: [],
      staleJournalDropped: [],
    });
    log.mockRestore();
  });
});
