/**
 * The background re-run of an incomplete salt scan: once per app run, after
 * the first unlock, off a signer device, with Falcon ready. It re-runs each
 * post-quantum record whose last scan did not complete (or never ran), using
 * the record's stored Falcon public key only once that key checks out against
 * the record, and stops re-running a record after 3 incomplete re-runs. The
 * attempt is recorded before the scan's lookups start, so a run cut short by
 * the app closing still counts. One scan at a time, each after the last one's
 * lookups settle; a cancel or a wipe stops the queue.
 *
 * SECURITY NOTE: public test vectors only (falconFixtures.ts); never fund them.
 */
type Row = Record<string, unknown> & { id: string };

let mockAccounts: Row[] = [];
const mockLog: string[] = [];
// Runs inside a wallet write, before it lands (a cancel or an edit "during"
// the write).
let mockDuringWrite: (() => void) | null = null;
const mockUpdate = jest.fn(async (update: Row) => {
  mockLog.push(`update:${update.id}`);
  mockDuringWrite?.();
  const index = mockAccounts.findIndex((a) => a.id === update.id);
  if (index === -1) throw new Error(`Account not found: ${update.id}`);
  mockAccounts[index] = { ...mockAccounts[index], ...update };
});
type MockSummary = {
  status: string;
  hitCount: number;
  durationMs: number;
  rescans?: number;
};
// What MultiAccountWalletService.beginSaltRescan does, on the record as it is
// at the write (not a snapshot).
const mockBegin = jest.fn(async (id: string, limit: number) => {
  mockLog.push(`update:${id}`);
  mockDuringWrite?.();
  const index = mockAccounts.findIndex((a) => a.id === id);
  if (index === -1) return null;
  const current = mockAccounts[index];
  const previous = current.saltScan as MockSummary | undefined;
  const previousRescans = previous?.rescans ?? 0;
  if (
    current.type !== 'falcon' ||
    previous?.status === 'complete' ||
    previousRescans >= limit
  ) {
    return null;
  }
  const begun = {
    rescans: previousRescans + 1,
    previousHitCount: previous?.hitCount ?? 0,
  };
  mockAccounts[index] = {
    ...current,
    saltScan: {
      status: 'incomplete',
      hitCount: begun.previousHitCount,
      durationMs: previous?.durationMs ?? 0,
      rescans: begun.rescans,
    },
  };
  return begun;
});
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    updateAccountMetadata: (update: Row) => mockUpdate(update),
    beginSaltRescan: (id: string, limit: number) => mockBegin(id, limit),
    readWalletStrict: async () => ({ accounts: mockAccounts }),
  },
}));

let mockAppMode = 'wallet';
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: {
    getState: () => ({ appMode: mockAppMode }),
  },
}));

import { AccountType } from '@/types/wallet';
import type { SaltScanResult } from '@/services/secure/falcon/saltScan';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { useRestoreNoticeStore } from '@/store/restoreNoticeStore';
import { hex, kat } from '@/services/secure/falcon/__tests__/falconFixtures';
import * as postQuantumScan from '../postQuantumScan';
import { importResolvedPhrase } from '../postQuantumRestore';
import {
  __resetSaltRescanForTests,
  startSaltRescanAfterUnlock,
  type RescanDeps,
} from '../postQuantumRescan';

const [v1, v2, v3, v4] = kat.vectors;

function falcon(
  id: string,
  v: (typeof kat.vectors)[number],
  extra: Record<string, unknown> = {}
): Row {
  return {
    id,
    type: AccountType.FALCON,
    address: v.falconAddress,
    publicKey: 'address-bytes-hex',
    scheme: 'f1',
    salt: v.salt,
    label: id,
    falconPublicKey: v.falconPublicKey,
    ...extra,
  };
}

const record = (id: string) => mockAccounts.find((a) => a.id === id)!;

function lockSignal(initial: boolean) {
  let unlocked = initial;
  const listeners = new Set<() => void>();
  return {
    unlocked: () => unlocked,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(value: boolean) {
      unlocked = value;
      for (const listener of [...listeners]) listener();
    },
  };
}

const INCOMPLETE: SaltScanResult = {
  status: 'incomplete',
  hits: [],
  durationMs: 60000,
  candidateCount: 118,
  settled: Promise.resolve(),
};

type Target = Parameters<RescanDeps['runScan']>[0];

function fakeScan(result: SaltScanResult = INCOMPLETE) {
  return jest.fn(async (target: Target) => {
    mockLog.push(`scan:${target.accountId}`);
    return result;
  });
}

/** The real background scan, with its lookups replaced by `result`. */
function realScan(result: SaltScanResult = INCOMPLETE) {
  return jest.fn((target: Target) => {
    mockLog.push(`scan:${target.accountId}`);
    return postQuantumScan.startBackgroundSaltScan(target, {
      enabled: () => true,
      available: () => true,
      run: async () => result,
      now: () => 4242,
    });
  });
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = async () => {
  for (let i = 0; i < 30; i++) await tick();
};

/** The deps a test reads back: each a jest mock. */
interface WiredDeps {
  ready: jest.Mock;
  readAccounts: jest.Mock;
  runScan: jest.Mock<Promise<unknown>, [Target]>;
}

/** Deps a test swaps in (a test double need not match the real types). */
type Overrides = Partial<Record<keyof RescanDeps, unknown>>;

function wire(
  signal: ReturnType<typeof lockSignal>,
  extra: Overrides = {}
): { deps: WiredDeps; unsubscribe: () => void } {
  const deps = {
    unlocked: signal.unlocked,
    subscribe: signal.subscribe,
    enabled: () => true,
    ready: jest.fn(async () => true),
    readAccounts: jest.fn(async () => mockAccounts.map((a) => ({ ...a }))),
    runScan: fakeScan(),
    ...extra,
  };
  const unsubscribe = startSaltRescanAfterUnlock(
    deps as unknown as Partial<RescanDeps>
  );
  return { deps: deps as unknown as WiredDeps, unsubscribe };
}

/** One app run, already unlocked, settled. */
async function appRun(extra: Overrides = {}) {
  __resetSaltRescanForTests();
  const wired = wire(lockSignal(true), extra);
  await flush();
  return wired.deps;
}

const scannedIds = (runScan: { mock: { calls: Target[][] } }) =>
  runScan.mock.calls.map(([t]) => t.accountId);

beforeEach(() => {
  __resetSaltRescanForTests();
  mockAccounts = [];
  mockLog.length = 0;
  mockDuringWrite = null;
  mockAppMode = 'wallet';
  useRestoreNoticeStore.getState().dismiss();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  closeWipeWindow();
  jest.restoreAllMocks();
});

describe('which records are re-run', () => {
  it('a record never scanned, incomplete or cancelled; not a complete one, one re-run 3 times, or another type', async () => {
    mockAccounts = [
      { id: 'std', type: AccountType.STANDARD, address: 'STD' },
      falcon('never', v1),
      falcon('incomplete', v2, {
        saltScan: {
          status: 'incomplete',
          hitCount: 1,
          durationMs: 60000,
          rescans: 1,
        },
      }),
      falcon('cancelled', v3, {
        saltScan: { status: 'cancelled', hitCount: 0, durationMs: 10 },
      }),
      falcon('complete', v4, {
        saltScan: {
          status: 'complete',
          completedAt: 1,
          hitCount: 0,
          durationMs: 10,
        },
      }),
      falcon('spent', v2, {
        saltScan: {
          status: 'incomplete',
          hitCount: 0,
          durationMs: 60000,
          rescans: 3,
        },
      }),
    ];
    const deps = await appRun();
    expect(scannedIds(deps.runScan)).toEqual([
      'never',
      'incomplete',
      'cancelled',
    ]);
    const target = deps.runScan.mock.calls[1][0];
    expect(target).toMatchObject({
      accountId: 'incomplete',
      address: v2.falconAddress,
      salt: v2.salt,
      source: 'rescan',
      rescans: 2,
      previousHitCount: 1,
    });
    expect(hex(target.publicKey)).toBe(v2.falconPublicKey);
    expect(deps.runScan.mock.calls[0][0]).toMatchObject({
      accountId: 'never',
      rescans: 1,
      previousHitCount: 0,
    });
  });

  it('a record without a stored key is skipped', async () => {
    const bare = falcon('bare', v1);
    delete bare.falconPublicKey;
    mockAccounts = [bare, falcon('keyed', v2)];
    const deps = await appRun();
    expect(scannedIds(deps.runScan)).toEqual(['keyed']);
    expect(record('bare')).toEqual(bare);
    expect(mockBegin).not.toHaveBeenCalledWith('bare', expect.anything());
    expect(mockUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: 'bare' })
    );
  });

  it.each([
    ['another account', { falconPublicKey: v2.falconPublicKey }],
    ['another salt', { salt: v1.salt + 1 }],
    ['malformed', { falconPublicKey: 'zz' }],
  ])(
    'a record whose stored key does not check out (%s) is skipped, unchanged, logged by id only',
    async (_label, extra) => {
      const bad = falcon('bad', v1, extra);
      mockAccounts = [bad, falcon('good', v3)];
      const before = JSON.parse(JSON.stringify(bad));
      const deps = await appRun();
      expect(scannedIds(deps.runScan)).toEqual(['good']);
      expect(record('bad')).toEqual(before);
      expect(mockBegin).not.toHaveBeenCalledWith('bad', expect.anything());
      expect(mockUpdate).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: 'bad' })
      );
      const warn = console.warn as jest.Mock;
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain('bad');
      expect(logged).not.toContain(String(bad.falconPublicKey).slice(0, 16));
      expect(logged).not.toContain(v1.falconAddress);
    }
  );
});

describe('the re-run count', () => {
  it('is recorded (n+1) before the scan starts, keeping the last summary', async () => {
    mockAccounts = [
      falcon('pq', v1, {
        saltScan: {
          status: 'incomplete',
          hitCount: 2,
          durationMs: 50,
          rescans: 1,
        },
      }),
    ];
    const deps = await appRun();
    expect(mockLog).toEqual(['update:pq', 'scan:pq']);
    expect(mockBegin).toHaveBeenCalledWith('pq', 3);
    expect(record('pq').saltScan).toEqual({
      status: 'incomplete',
      hitCount: 2,
      durationMs: 50,
      rescans: 2,
    });
    expect(deps.runScan.mock.calls[0][0].rescans).toBe(2);
  });

  it('a run that never ends (the app closed) still counts', async () => {
    mockAccounts = [falcon('pq', v1)];
    await appRun({ runScan: jest.fn(() => new Promise<never>(() => {})) });
    expect(record('pq').saltScan).toEqual({
      status: 'incomplete',
      hitCount: 0,
      durationMs: 0,
      rescans: 1,
    });
  });

  it("after the run the record's summary carries the count", async () => {
    mockAccounts = [falcon('pq', v1)];
    await appRun({ runScan: realScan() });
    expect(record('pq').saltScan).toEqual({
      status: 'incomplete',
      hitCount: 0,
      durationMs: 60000,
      rescans: 1,
    });
  });

  it('after three incomplete re-runs, in three app runs, the fourth app run starts none', async () => {
    mockAccounts = [falcon('pq', v1)];
    const runs: number[] = [];
    for (let run = 0; run < 4; run++) {
      const deps = await appRun({ runScan: realScan() });
      runs.push(deps.runScan.mock.calls.length);
    }
    expect(runs).toEqual([1, 1, 1, 0]);
    expect(record('pq').saltScan).toMatchObject({
      status: 'incomplete',
      rescans: 3,
    });
  });

  it('a complete re-run is never re-run', async () => {
    mockAccounts = [falcon('pq', v1)];
    await appRun({
      runScan: realScan({ ...INCOMPLETE, status: 'complete' }),
    });
    expect(record('pq').saltScan).toMatchObject({
      status: 'complete',
      rescans: 1,
    });
    const deps = await appRun({ runScan: realScan() });
    expect(deps.runScan).not.toHaveBeenCalled();
  });

  it('a record whose attempt cannot be recorded (a failed write) is skipped; the next still runs', async () => {
    mockAccounts = [falcon('broken', v1), falcon('next', v2)];
    mockBegin.mockImplementationOnce(async () => {
      throw new Error('wallet read failed');
    });
    const deps = await appRun();
    expect(scannedIds(deps.runScan)).toEqual(['next']);
  });

  it('a record gone by its turn is skipped; the next still runs', async () => {
    // The snapshot still holds it; the wallet no longer does.
    mockAccounts = [falcon('next', v2)];
    const deps = await appRun({
      readAccounts: jest.fn(async () => [
        falcon('gone', v1),
        falcon('next', v2),
      ]),
    });
    expect(mockBegin).toHaveBeenCalledWith('gone', 3);
    expect(scannedIds(deps.runScan)).toEqual(['next']);
  });
});

describe('the count write reads the record as it is at its turn', () => {
  it('a record made complete after the snapshot is not re-run, and its summary is left as it is', async () => {
    mockAccounts = [falcon('a', v1), falcon('b', v2)];
    const completed = {
      status: 'complete',
      completedAt: 99,
      hitCount: 4,
      durationMs: 70,
    };
    const runScan = jest.fn(async (target: Target) => {
      mockLog.push(`scan:${target.accountId}`);
      // A file restore lands b in place and its scan completes meanwhile.
      if (target.accountId === 'a') record('b').saltScan = { ...completed };
      return INCOMPLETE;
    });
    await appRun({ runScan });
    expect(scannedIds(runScan)).toEqual(['a']);
    expect(record('b').saltScan).toEqual(completed);
    expect(mockUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: 'b' })
    );
  });

  it('a record re-run to the limit after the snapshot is not re-run again', async () => {
    mockAccounts = [falcon('a', v1), falcon('b', v2)];
    const runScan = jest.fn(async (target: Target) => {
      mockLog.push(`scan:${target.accountId}`);
      if (target.accountId === 'a') {
        record('b').saltScan = {
          status: 'incomplete',
          hitCount: 0,
          durationMs: 1,
          rescans: 3,
        };
      }
      return INCOMPLETE;
    });
    await appRun({ runScan });
    expect(scannedIds(runScan)).toEqual(['a']);
    expect((record('b').saltScan as MockSummary).rescans).toBe(3);
  });

  it("the scan takes its count and previous hit count from the record at its turn, not the snapshot's", async () => {
    mockAccounts = [
      falcon('pq', v1, {
        saltScan: {
          status: 'incomplete',
          hitCount: 1,
          durationMs: 5,
          rescans: 1,
        },
      }),
    ];
    // The snapshot the queue was built from is older than the record.
    const snapshot = mockAccounts.map((a) => JSON.parse(JSON.stringify(a)));
    record('pq').saltScan = {
      status: 'incomplete',
      hitCount: 3,
      durationMs: 6,
      rescans: 2,
    };
    const deps = await appRun({ readAccounts: jest.fn(async () => snapshot) });
    expect(deps.runScan.mock.calls[0][0]).toMatchObject({
      accountId: 'pq',
      rescans: 3,
      previousHitCount: 3,
    });
    expect(record('pq').saltScan).toEqual({
      status: 'incomplete',
      hitCount: 3,
      durationMs: 6,
      rescans: 3,
    });
  });
});

describe('a wallet with nothing to re-run never starts the Falcon self-test', () => {
  it('no post-quantum record', async () => {
    mockAccounts = [{ id: 'std', type: AccountType.STANDARD, address: 'STD' }];
    const deps = await appRun();
    expect(deps.readAccounts).toHaveBeenCalled();
    expect(deps.ready).not.toHaveBeenCalled();
    expect(deps.runScan).not.toHaveBeenCalled();
  });

  it('an empty wallet', async () => {
    const deps = await appRun();
    expect(deps.ready).not.toHaveBeenCalled();
  });

  it('post-quantum records all complete, at the limit, keyless or with a key that does not check out', async () => {
    const keyless = falcon('keyless', v3);
    delete keyless.falconPublicKey;
    mockAccounts = [
      falcon('complete', v1, {
        saltScan: {
          status: 'complete',
          completedAt: 1,
          hitCount: 0,
          durationMs: 1,
        },
      }),
      falcon('spent', v2, {
        saltScan: {
          status: 'incomplete',
          hitCount: 0,
          durationMs: 1,
          rescans: 3,
        },
      }),
      keyless,
      falcon('mismatch', v4, { falconPublicKey: v1.falconPublicKey }),
    ];
    const deps = await appRun();
    expect(deps.ready).not.toHaveBeenCalled();
    expect(deps.runScan).not.toHaveBeenCalled();
    expect(mockBegin).not.toHaveBeenCalled();
  });

  it('one record to re-run: the self-test is awaited, after the accounts are read', async () => {
    mockAccounts = [falcon('pq', v1)];
    const order: string[] = [];
    const deps = await appRun({
      readAccounts: jest.fn(async () => {
        order.push('read');
        return mockAccounts;
      }),
      ready: jest.fn(async () => {
        order.push('ready');
        return true;
      }),
    });
    expect(order).toEqual(['read', 'ready']);
    expect(scannedIds(deps.runScan)).toEqual(['pq']);
  });
});

describe('when it runs', () => {
  beforeEach(() => {
    mockAccounts = [falcon('pq', v1)];
  });

  it('never on a signer device', async () => {
    mockAppMode = 'signer';
    const signal = lockSignal(true);
    const ready = jest.fn(async () => true);
    const readAccounts = jest.fn(async () => mockAccounts);
    const runScan = fakeScan();
    // No `enabled` override: the default reads the app mode.
    startSaltRescanAfterUnlock({
      unlocked: signal.unlocked,
      subscribe: signal.subscribe,
      ready,
      readAccounts: readAccounts as unknown as RescanDeps['readAccounts'],
      runScan,
    });
    await flush();
    expect(ready).not.toHaveBeenCalled();
    expect(readAccounts).not.toHaveBeenCalled();
    expect(runScan).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('never when Falcon is unavailable', async () => {
    const deps = await appRun({ ready: jest.fn(async () => false) });
    expect(deps.ready).toHaveBeenCalled();
    expect(deps.runScan).not.toHaveBeenCalled();
    expect(mockBegin).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('not before unlock: it runs on the first unlock', async () => {
    const signal = lockSignal(false);
    const { deps } = wire(signal);
    await flush();
    expect(deps.ready).not.toHaveBeenCalled();
    expect(deps.readAccounts).not.toHaveBeenCalled();
    signal.set(true);
    await flush();
    expect(scannedIds(deps.runScan)).toEqual(['pq']);
  });

  it('once per app run: a later unlock, or wiring it again, does nothing', async () => {
    const signal = lockSignal(false);
    const { deps } = wire(signal);
    signal.set(true);
    await flush();
    signal.set(false);
    signal.set(true);
    await flush();
    const again = wire(signal);
    await flush();
    expect(deps.runScan).toHaveBeenCalledTimes(1);
    expect(again.deps.readAccounts).not.toHaveBeenCalled();
    expect(again.deps.runScan).not.toHaveBeenCalled();
  });

  it('the unsubscribe it returns stops a wiring that has not fired', async () => {
    const signal = lockSignal(false);
    const { deps, unsubscribe } = wire(signal);
    unsubscribe();
    signal.set(true);
    await flush();
    expect(deps.readAccounts).not.toHaveBeenCalled();
  });
});

describe('the queue', () => {
  beforeEach(() => {
    mockAccounts = [falcon('a', v1), falcon('b', v2), falcon('c', v3)];
  });

  it('runs one scan at a time, the next only once the last one settled', async () => {
    const settles: (() => void)[] = [];
    const runScan = jest.fn(async (target: Target) => {
      mockLog.push(`scan:${target.accountId}`);
      return {
        ...INCOMPLETE,
        settled: new Promise<void>((resolve) => settles.push(resolve)),
      };
    });
    await appRun({ runScan });
    expect(scannedIds(runScan)).toEqual(['a']);
    await flush();
    expect(scannedIds(runScan)).toEqual(['a']);
    settles[0]();
    await flush();
    expect(scannedIds(runScan)).toEqual(['a', 'b']);
    settles[1]();
    await flush();
    expect(scannedIds(runScan)).toEqual(['a', 'b', 'c']);
  });

  it('a scan that fails does not stop the next one', async () => {
    const runScan = jest.fn(async (target: Target) => {
      if (target.accountId === 'a') throw new Error('scan broke');
      return INCOMPLETE;
    });
    await appRun({ runScan });
    expect(scannedIds(runScan)).toEqual(['a', 'b', 'c']);
  });

  it('a cancel stops it: no further scan starts or is counted', async () => {
    const runScan = jest.fn(async (target: Target) => {
      mockLog.push(`scan:${target.accountId}`);
      postQuantumScan.cancelBackgroundSaltScans();
      return INCOMPLETE;
    });
    await appRun({ runScan });
    expect(scannedIds(runScan)).toEqual(['a']);
    expect(mockLog).toEqual(['update:a', 'scan:a']);
    expect(record('b').saltScan).toBeUndefined();
  });

  it('a wipe stops it: no further scan starts or is counted', async () => {
    // The wipe's own cancel moves the scan generation too; pin it, so only
    // the wipe check can stop the queue here.
    jest.spyOn(postQuantumScan, 'saltScanGeneration').mockReturnValue(7);
    const runScan = jest.fn(async (target: Target) => {
      mockLog.push(`scan:${target.accountId}`);
      openWipeWindow();
      runWipeResets();
      closeWipeWindow();
      return INCOMPLETE;
    });
    await appRun({ runScan });
    expect(scannedIds(runScan)).toEqual(['a']);
    expect(mockLog).toEqual(['update:a', 'scan:a']);
  });

  it('a cancel during the count write stops it: that scan never starts', async () => {
    mockDuringWrite = () => postQuantumScan.cancelBackgroundSaltScans();
    const deps = await appRun();
    expect(mockLog).toEqual(['update:a']);
    expect(deps.runScan).not.toHaveBeenCalled();
  });

  it('a wipe during the count write stops it: that scan never starts', async () => {
    jest.spyOn(postQuantumScan, 'saltScanGeneration').mockReturnValue(7);
    mockDuringWrite = () => {
      openWipeWindow();
      runWipeResets();
      closeWipeWindow();
    };
    const deps = await appRun();
    expect(mockLog).toEqual(['update:a']);
    expect(deps.runScan).not.toHaveBeenCalled();
  });

  it.each([
    ['the accounts read', 'readAccounts'],
    ['the wait for Falcon', 'ready'],
  ] as const)('a cancel during %s starts nothing', async (_label, step) => {
    const during = {
      readAccounts: jest.fn(async () => {
        if (step === 'readAccounts') {
          postQuantumScan.cancelBackgroundSaltScans();
        }
        return mockAccounts.map((a) => ({ ...a }));
      }),
      ready: jest.fn(async () => {
        if (step === 'ready') postQuantumScan.cancelBackgroundSaltScans();
        return true;
      }),
    };
    const deps = await appRun(during);
    expect(deps.runScan).not.toHaveBeenCalled();
    expect(mockBegin).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['the accounts read', 'readAccounts'],
    ['the wait for Falcon', 'ready'],
  ] as const)(
    'a wipe during %s (closed again by its end) starts nothing',
    async (_label, step) => {
      jest.spyOn(postQuantumScan, 'saltScanGeneration').mockReturnValue(7);
      const wipe = () => {
        openWipeWindow();
        runWipeResets();
        closeWipeWindow();
      };
      const deps = await appRun({
        readAccounts: jest.fn(async () => {
          if (step === 'readAccounts') wipe();
          return mockAccounts.map((a) => ({ ...a }));
        }),
        ready: jest.fn(async () => {
          if (step === 'ready') wipe();
          return true;
        }),
      });
      expect(deps.runScan).not.toHaveBeenCalled();
      expect(mockBegin).not.toHaveBeenCalled();
    }
  );

  it('a cancel between the unlock and the start of the run starts nothing', async () => {
    const signal = lockSignal(false);
    const { deps } = wire(signal, {
      // The cancel lands while the run is waiting on its first read.
      readAccounts: jest.fn(async () => {
        await tick();
        return mockAccounts.map((a) => ({ ...a }));
      }),
    });
    signal.set(true);
    postQuantumScan.cancelBackgroundSaltScans();
    await flush();
    expect(deps.runScan).not.toHaveBeenCalled();
  });

  it('a queue built while a wipe runs starts nothing', async () => {
    jest.spyOn(postQuantumScan, 'saltScanGeneration').mockReturnValue(7);
    openWipeWindow();
    const deps = await appRun();
    expect(deps.runScan).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('each scan carries the wipe epoch the queue was built at', async () => {
    const deps = await appRun();
    const epochs = deps.runScan.mock.calls.map(([t]) => t.queuedEpoch);
    expect(epochs).toHaveLength(3);
    expect(new Set(epochs).size).toBe(1);
    expect(typeof epochs[0]).toBe('number');
  });
});

describe('a phrase restore stops a running re-run', () => {
  it('with no notice up, the re-run is cancelled, and its partial result shows nowhere', async () => {
    mockAccounts = [falcon('pq', v1)];
    const HIT = {
      address: 'HIT_ADDRESS',
      salt: 9,
      networkId: 'voi-mainnet',
    } as unknown as SaltScanResult['hits'][number];
    let aborted = false;
    const runScan = jest.fn((target: Target) =>
      postQuantumScan.startBackgroundSaltScan(target, {
        enabled: () => true,
        available: () => true,
        now: () => 1,
        run: (options) =>
          new Promise<SaltScanResult>((resolve) => {
            options.signal!.addEventListener('abort', () => {
              aborted = true;
              resolve({
                status: 'cancelled',
                hits: [HIT],
                durationMs: 1,
                candidateCount: 118,
              });
            });
          }),
      })
    );
    await appRun({ runScan });
    expect(runScan).toHaveBeenCalledTimes(1);
    expect(useRestoreNoticeStore.getState().notice).toBeNull();

    await importResolvedPhrase({
      plan: 'post-quantum',
      mnemonic: 'phrase words',
      backupVerified: false,
      importers: {
        importStandard: jest.fn(),
        importPostQuantum: jest.fn(async () => ({
          account: { id: 'f-id', address: 'F_ADDRESS', salt: 5 } as never,
          publicKey: new Uint8Array([9]),
        })),
        repairRekeyed: jest.fn(async () => null),
      },
    });
    await flush();
    expect(aborted).toBe(true);
    const notice = useRestoreNoticeStore.getState().notice!;
    expect(notice.source).toBe('phrase');
    expect(notice.scans.some((s) => s.accountId === 'pq')).toBe(false);
  });
});
