/**
 * The background salt scan after a restore lands a post-quantum account: it
 * runs only off a signer device and with Falcon ready, never blocks the
 * restore, persists a summary on the record (completedAt only for a complete
 * scan), and reports into the restore-result notice.
 */
const mockUpdate = jest.fn(async (_update: unknown) => {});
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    updateAccountMetadata: (update: unknown) => mockUpdate(update),
  },
}));

let mockAppMode = 'wallet';
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: {
    getState: () => ({ appMode: mockAppMode }),
  },
}));

import { NetworkId } from '@/types/network';
import type {
  SaltScanOptions,
  SaltScanResult,
  NonCanonicalPQAddress,
} from '@/services/secure/falcon/saltScan';
import {
  runWipeResets,
  closeWipeWindow,
  openWipeWindow,
  wipeEpoch,
} from '@/services/wipe/gate';
import { useRestoreNoticeStore } from '@/store/restoreNoticeStore';
import {
  cancelBackgroundSaltScans,
  saltScanGeneration,
  startBackgroundSaltScan,
  type BackgroundScanDeps,
} from '../postQuantumScan';

const TARGET = {
  accountId: 'pq-1',
  address: 'F_ADDRESS',
  salt: 5,
  publicKey: new Uint8Array([1, 2, 3]),
  source: 'phrase' as const,
};
const HIT = {
  address: 'HIT_ADDRESS' as NonCanonicalPQAddress,
  salt: 9,
  networkId: NetworkId.VOI_MAINNET,
};

function deps(
  result: SaltScanResult,
  extra: Partial<BackgroundScanDeps> = {}
): Partial<BackgroundScanDeps> {
  return {
    available: () => true,
    now: () => 4242,
    run: jest.fn(async (_opts: SaltScanOptions) => result),
    ...extra,
  };
}

beforeEach(() => {
  mockAppMode = 'wallet';
  useRestoreNoticeStore.getState().dismiss();
});
afterEach(() => {
  closeWipeWindow();
});

describe('startBackgroundSaltScan', () => {
  it('does not run on a signer device', async () => {
    mockAppMode = 'signer';
    const d = deps({
      status: 'complete',
      hits: [],
      durationMs: 1,
      candidateCount: 1,
    });
    await expect(startBackgroundSaltScan(TARGET, d)).resolves.toBeNull();
    expect(d.run).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });

  it('runs on any other device with nothing set, once Falcon is available', async () => {
    const d = deps({
      status: 'complete',
      hits: [],
      durationMs: 1,
      candidateCount: 1,
    });
    const result = await startBackgroundSaltScan(TARGET, d);
    expect(result?.status).toBe('complete');
    expect(d.run).toHaveBeenCalledTimes(1);
  });

  it('does not run when Falcon is not ready', async () => {
    const d = deps(
      { status: 'complete', hits: [], durationMs: 1, candidateCount: 1 },
      { available: () => false }
    );
    await expect(startBackgroundSaltScan(TARGET, d)).resolves.toBeNull();
    expect(d.run).not.toHaveBeenCalled();
  });

  it('runs the scan for the key and canonical salt, and persists a complete summary', async () => {
    const d = deps({
      status: 'complete',
      hits: [HIT],
      durationMs: 1234,
      candidateCount: 118,
    });
    const result = await startBackgroundSaltScan(TARGET, d);
    expect(result?.status).toBe('complete');
    const opts = (d.run as jest.Mock).mock.calls[0][0] as SaltScanOptions;
    expect(opts.publicKey).toBe(TARGET.publicKey);
    expect(opts.canonicalSalt).toBe(5);
    expect(opts.signal).toBeDefined();
    expect(mockUpdate).toHaveBeenCalledWith({
      id: 'pq-1',
      saltScan: {
        completedAt: 4242,
        status: 'complete',
        hitCount: 1,
        durationMs: 1234,
      },
    });
    const scan = useRestoreNoticeStore.getState().notice!.scans[0];
    expect(scan).toMatchObject({
      accountId: 'pq-1',
      state: 'complete',
      hits: [HIT],
      durationMs: 1234,
    });
  });

  it("passes the real scan's settled through, so a queue waits for its lookups", async () => {
    // The real runSaltScan with lookups that hang until released: a cancel
    // ends the scan first, and settled follows only once they settle.
    const { runSaltScan } = jest.requireActual(
      '@/services/secure/falcon/saltScan'
    ) as typeof import('@/services/secure/falcon/saltScan');
    const releases: (() => void)[] = [];
    let firstLookup!: () => void;
    const started = new Promise<void>((resolve) => {
      firstLookup = resolve;
    });
    const lookup = () =>
      new Promise<never>((_resolve, reject) => {
        releases.push(() => reject(new Error('released')));
        firstLookup();
      });
    const pending = startBackgroundSaltScan(TARGET, {
      available: () => true,
      now: () => 4242,
      run: (opts) => runSaltScan({ ...opts, lookup }),
    });
    await started;
    cancelBackgroundSaltScans();
    const result = await pending;
    expect(result?.status).toBe('cancelled');
    expect(result?.settled).toBeInstanceOf(Promise);
    expect(releases.length).toBeGreaterThan(0);
    let settled = false;
    void result!.settled!.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    releases.forEach((release) => release());
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(true);
  });

  it('an incomplete scan persists no completedAt', async () => {
    await startBackgroundSaltScan(
      TARGET,
      deps({
        status: 'incomplete',
        hits: [],
        durationMs: 60000,
        candidateCount: 118,
      })
    );
    expect(mockUpdate).toHaveBeenCalledWith({
      id: 'pq-1',
      saltScan: { status: 'incomplete', hitCount: 0, durationMs: 60000 },
    });
    expect(useRestoreNoticeStore.getState().notice!.scans[0].state).toBe(
      'incomplete'
    );
  });

  it('shows the scan as running while it runs', async () => {
    let finish!: (r: SaltScanResult) => void;
    const d = deps(
      { status: 'complete', hits: [], durationMs: 0, candidateCount: 0 },
      {
        run: () =>
          new Promise<SaltScanResult>((resolve) => {
            finish = resolve;
          }),
      }
    );
    const running = startBackgroundSaltScan(TARGET, d);
    await Promise.resolve();
    expect(useRestoreNoticeStore.getState().notice!.scans[0].state).toBe(
      'running'
    );
    finish({ status: 'complete', hits: [], durationMs: 5, candidateCount: 1 });
    await running;
    expect(useRestoreNoticeStore.getState().notice!.scans[0].state).toBe(
      'complete'
    );
  });

  it('a failed persist (the record is gone) never throws', async () => {
    mockUpdate.mockRejectedValueOnce(new Error('Account not found'));
    await expect(
      startBackgroundSaltScan(
        TARGET,
        deps({ status: 'complete', hits: [], durationMs: 1, candidateCount: 1 })
      )
    ).resolves.toMatchObject({ status: 'complete' });
  });

  it('a scan that throws reads incomplete', async () => {
    const result = await startBackgroundSaltScan(TARGET, {
      ...deps({
        status: 'complete',
        hits: [],
        durationMs: 0,
        candidateCount: 0,
      }),
      run: async () => {
        throw new Error('boom');
      },
    });
    expect(result?.status).toBe('incomplete');
    expect(useRestoreNoticeStore.getState().notice!.scans[0].state).toBe(
      'incomplete'
    );
  });

  it('cancel aborts a running scan', async () => {
    let signal: AbortSignal | undefined;
    const d = deps(
      { status: 'complete', hits: [], durationMs: 0, candidateCount: 0 },
      {
        run: (opts) =>
          new Promise<SaltScanResult>((resolve) => {
            signal = opts.signal;
            opts.signal!.addEventListener('abort', () =>
              resolve({
                status: 'cancelled',
                hits: [],
                durationMs: 1,
                candidateCount: 0,
              })
            );
          }),
      }
    );
    const running = startBackgroundSaltScan(TARGET, d);
    await Promise.resolve();
    cancelBackgroundSaltScans();
    expect(signal?.aborted).toBe(true);
    await expect(running).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('Delete Everything cancels the scan and clears the notice', async () => {
    let signal: AbortSignal | undefined;
    const running = startBackgroundSaltScan(
      TARGET,
      deps(
        { status: 'complete', hits: [], durationMs: 0, candidateCount: 0 },
        {
          run: (opts) =>
            new Promise<SaltScanResult>((resolve) => {
              signal = opts.signal;
              opts.signal!.addEventListener('abort', () =>
                resolve({
                  status: 'cancelled',
                  hits: [],
                  durationMs: 1,
                  candidateCount: 0,
                })
              );
            }),
        }
      )
    );
    await Promise.resolve();
    openWipeWindow();
    runWipeResets();
    expect(signal?.aborted).toBe(true);
    await running;
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    // A cancelled scan after a wipe persists nothing.
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not start while a wipe is running, and shows nothing', async () => {
    openWipeWindow();
    runWipeResets();
    const d = deps({
      status: 'complete',
      hits: [],
      durationMs: 1,
      candidateCount: 1,
    });
    await expect(startBackgroundSaltScan(TARGET, d)).resolves.toBeNull();
    expect(d.run).not.toHaveBeenCalled();
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not start when a wipe ran after it was queued, and shows nothing', async () => {
    const queuedEpoch = wipeEpoch();
    openWipeWindow();
    runWipeResets();
    closeWipeWindow();
    const d = deps({
      status: 'complete',
      hits: [],
      durationMs: 1,
      candidateCount: 1,
    });
    await expect(
      startBackgroundSaltScan({ ...TARGET, queuedEpoch }, d)
    ).resolves.toBeNull();
    expect(d.run).not.toHaveBeenCalled();
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });

  it('a cancel and a wipe each move the scan generation', () => {
    const before = saltScanGeneration();
    cancelBackgroundSaltScans();
    const afterCancel = saltScanGeneration();
    expect(afterCancel).not.toBe(before);
    openWipeWindow();
    runWipeResets();
    expect(saltScanGeneration()).not.toBe(afterCancel);
  });
});

describe('the scan restore-time runs leave unchanged', () => {
  it.each(['phrase', 'file'] as const)(
    'a %s scan persists no re-run count and shows its row while it runs',
    async (source) => {
      let finish!: (r: SaltScanResult) => void;
      const running = startBackgroundSaltScan(
        { ...TARGET, source },
        deps(
          { status: 'complete', hits: [], durationMs: 0, candidateCount: 0 },
          {
            run: () =>
              new Promise<SaltScanResult>((resolve) => {
                finish = resolve;
              }),
          }
        )
      );
      await Promise.resolve();
      const notice = useRestoreNoticeStore.getState().notice!;
      expect(notice.source).toBe(source);
      expect(notice.scans[0].state).toBe('running');
      finish({
        status: 'incomplete',
        hits: [],
        durationMs: 7,
        candidateCount: 1,
      });
      await running;
      const update = mockUpdate.mock.calls[0][0] as {
        saltScan: Record<string, unknown>;
      };
      expect(update.saltScan).not.toHaveProperty('rescans');
      expect(useRestoreNoticeStore.getState().notice!.scans[0].state).toBe(
        'incomplete'
      );
    }
  );
});

describe('a background re-run (source rescan)', () => {
  const RESCAN = {
    ...TARGET,
    source: 'rescan' as const,
    rescans: 2,
  };
  const HIT2 = { ...HIT, address: 'HIT_2' as NonCanonicalPQAddress };

  function phraseNotice() {
    useRestoreNoticeStore.getState().publish({
      source: 'phrase',
      added: [{ kind: 'post-quantum', address: 'OTHER' }],
      alreadyPresent: [],
      postQuantumUnavailable: false,
      rekeyedOffers: [],
      legacy: null,
      scans: [
        {
          accountId: 'other',
          address: 'OTHER',
          state: 'complete',
          hits: [],
          addedHits: [],
        },
      ],
    });
  }

  it('records the summary with its re-run count', async () => {
    await startBackgroundSaltScan(
      RESCAN,
      deps({
        status: 'incomplete',
        hits: [],
        durationMs: 60000,
        candidateCount: 118,
      })
    );
    expect(mockUpdate).toHaveBeenCalledWith({
      id: 'pq-1',
      saltScan: {
        status: 'incomplete',
        hitCount: 0,
        durationMs: 60000,
        rescans: 2,
      },
    });
  });

  it('a complete re-run records completedAt and its count', async () => {
    await startBackgroundSaltScan(
      RESCAN,
      deps({ status: 'complete', hits: [], durationMs: 9, candidateCount: 1 })
    );
    expect(mockUpdate).toHaveBeenCalledWith({
      id: 'pq-1',
      saltScan: {
        completedAt: 4242,
        status: 'complete',
        hitCount: 0,
        durationMs: 9,
        rescans: 2,
      },
    });
  });

  it('shows nothing while it runs, even with a notice up', async () => {
    let finish!: (r: SaltScanResult) => void;
    const d = deps(
      { status: 'complete', hits: [], durationMs: 0, candidateCount: 0 },
      {
        run: () =>
          new Promise<SaltScanResult>((resolve) => {
            finish = resolve;
          }),
      }
    );
    const running = startBackgroundSaltScan(RESCAN, d);
    await Promise.resolve();
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    finish({ status: 'complete', hits: [], durationMs: 5, candidateCount: 1 });
    await running;

    phraseNotice();
    const before = useRestoreNoticeStore.getState().notice;
    const again = startBackgroundSaltScan(RESCAN, d);
    await Promise.resolve();
    expect(useRestoreNoticeStore.getState().notice).toBe(before);
    finish({ status: 'complete', hits: [], durationMs: 5, candidateCount: 1 });
    await again;
    expect(useRestoreNoticeStore.getState().notice).toBe(before);
    expect(
      useRestoreNoticeStore
        .getState()
        .notice!.scans.some((s) => s.state === 'running')
    ).toBe(false);
  });

  it('with no hits it publishes nothing', async () => {
    await startBackgroundSaltScan(
      { ...RESCAN, previousHitCount: 2 },
      deps({ status: 'complete', hits: [], durationMs: 1, candidateCount: 1 })
    );
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });

  it('with no more hits than before (the same count) it publishes nothing', async () => {
    await startBackgroundSaltScan(
      { ...RESCAN, previousHitCount: 1 },
      deps({
        status: 'incomplete',
        hits: [HIT],
        durationMs: 1,
        candidateCount: 1,
      })
    );
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });

  it('a cancelled re-run with new hits shows nothing, and keeps the higher count', async () => {
    await startBackgroundSaltScan(
      { ...RESCAN, previousHitCount: 0 },
      deps({
        status: 'cancelled',
        hits: [HIT, HIT2],
        durationMs: 4,
        candidateCount: 118,
      })
    );
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    expect(mockUpdate).toHaveBeenCalledWith({
      id: 'pq-1',
      saltScan: {
        status: 'cancelled',
        hitCount: 2,
        durationMs: 4,
        rescans: 2,
      },
    });
  });

  it('a cancelled re-run adds nothing to a notice already up', async () => {
    phraseNotice();
    const before = useRestoreNoticeStore.getState().notice;
    await startBackgroundSaltScan(
      { ...RESCAN, previousHitCount: 0 },
      deps({
        status: 'cancelled',
        hits: [HIT],
        durationMs: 4,
        candidateCount: 118,
      })
    );
    expect(useRestoreNoticeStore.getState().notice).toBe(before);
  });

  it('an incomplete re-run with fewer hits shows nothing and keeps the higher stored count', async () => {
    await startBackgroundSaltScan(
      { ...RESCAN, previousHitCount: 3 },
      deps({
        status: 'incomplete',
        hits: [HIT],
        durationMs: 60000,
        candidateCount: 118,
      })
    );
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    expect(mockUpdate).toHaveBeenCalledWith({
      id: 'pq-1',
      saltScan: {
        status: 'incomplete',
        hitCount: 3,
        durationMs: 60000,
        rescans: 2,
      },
    });
  });

  it('an incomplete re-run with more hits stores its own count', async () => {
    await startBackgroundSaltScan(
      { ...RESCAN, previousHitCount: 1 },
      deps({
        status: 'incomplete',
        hits: [HIT, HIT2],
        durationMs: 60000,
        candidateCount: 118,
      })
    );
    expect(mockUpdate).toHaveBeenCalledWith({
      id: 'pq-1',
      saltScan: {
        status: 'incomplete',
        hitCount: 2,
        durationMs: 60000,
        rescans: 2,
      },
    });
  });

  it('a complete re-run with fewer hits shows nothing and stores the lower count', async () => {
    await startBackgroundSaltScan(
      { ...RESCAN, previousHitCount: 2 },
      deps({
        status: 'complete',
        hits: [HIT],
        durationMs: 9,
        candidateCount: 118,
      })
    );
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    expect(mockUpdate).toHaveBeenCalledWith({
      id: 'pq-1',
      saltScan: {
        completedAt: 4242,
        status: 'complete',
        hitCount: 1,
        durationMs: 9,
        rescans: 2,
      },
    });
  });

  it('with more hits than before it publishes a rescan notice with its one row', async () => {
    await startBackgroundSaltScan(
      { ...RESCAN, previousHitCount: 1 },
      deps({
        status: 'complete',
        hits: [HIT, HIT2],
        durationMs: 321,
        candidateCount: 118,
      })
    );
    expect(useRestoreNoticeStore.getState().notice).toEqual({
      source: 'rescan',
      added: [],
      alreadyPresent: [],
      postQuantumUnavailable: false,
      rekeyedOffers: [],
      legacy: null,
      scans: [
        {
          accountId: 'pq-1',
          address: 'F_ADDRESS',
          state: 'complete',
          hits: [HIT, HIT2],
          durationMs: 321,
          addedHits: [],
        },
      ],
    });
  });

  it('hits with no previous summary count as more than before', async () => {
    await startBackgroundSaltScan(
      RESCAN,
      deps({
        status: 'incomplete',
        hits: [HIT],
        durationMs: 3,
        candidateCount: 118,
      })
    );
    const notice = useRestoreNoticeStore.getState().notice!;
    expect(notice.source).toBe('rescan');
    expect(notice.scans).toEqual([
      expect.objectContaining({ state: 'incomplete', hits: [HIT] }),
    ]);
  });

  it('appends its row to a notice already up, keeping that notice', async () => {
    phraseNotice();
    await startBackgroundSaltScan(
      RESCAN,
      deps({
        status: 'complete',
        hits: [HIT],
        durationMs: 3,
        candidateCount: 118,
      })
    );
    const notice = useRestoreNoticeStore.getState().notice!;
    expect(notice.source).toBe('phrase');
    expect(notice.added).toEqual([{ kind: 'post-quantum', address: 'OTHER' }]);
    expect(notice.scans.map((s) => [s.accountId, s.state])).toEqual([
      ['other', 'complete'],
      ['pq-1', 'complete'],
    ]);
  });

  it('replaces a row for the same account in a notice already up', async () => {
    phraseNotice();
    useRestoreNoticeStore.getState().update((n) => ({
      ...n,
      scans: [
        ...n.scans,
        {
          accountId: 'pq-1',
          address: 'F_ADDRESS',
          state: 'incomplete',
          hits: [],
          addedHits: [],
        },
      ],
    }));
    await startBackgroundSaltScan(
      RESCAN,
      deps({
        status: 'complete',
        hits: [HIT],
        durationMs: 3,
        candidateCount: 118,
      })
    );
    const scans = useRestoreNoticeStore.getState().notice!.scans;
    expect(scans.filter((s) => s.accountId === 'pq-1')).toEqual([
      expect.objectContaining({ state: 'complete', hits: [HIT] }),
    ]);
  });

  it('a wipe during the run records and shows nothing', async () => {
    let finish!: (r: SaltScanResult) => void;
    const running = startBackgroundSaltScan(
      RESCAN,
      deps(
        { status: 'complete', hits: [], durationMs: 0, candidateCount: 0 },
        {
          run: () =>
            new Promise<SaltScanResult>((resolve) => {
              finish = resolve;
            }),
        }
      )
    );
    await Promise.resolve();
    openWipeWindow();
    runWipeResets();
    finish({
      status: 'complete',
      hits: [HIT],
      durationMs: 5,
      candidateCount: 1,
    });
    await running;
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });
});
