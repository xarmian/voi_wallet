import { storage } from '@/platform';
import { AccountType } from '@/types/wallet';
import {
  AccountSecureStorage,
  FoundKeyNeedsPinError,
} from '../AccountSecureStorage';
import { MultiAccountWalletService } from '@/services/wallet';
import { reconcileCrossStoreHalfState } from '@/services/wallet/crossStoreReconcile';
import { clearSessionSecurity } from '../sessionTeardown';
import { PinRemovedSignal } from '../pinRemoved';
import {
  clearOrphanPin,
  foundAccountsNeedExistingPin,
  onboardingNeedsSecuritySetup,
  ORPHAN_PIN_UNVERIFIABLE_MESSAGE,
  STRICT_READ_TIMEOUT_MS,
  withStrictReadTimeout,
} from '../orphanPin';

jest.mock('../AccountSecureStorage', () => ({
  FoundKeyNeedsPinError: class FoundKeyNeedsPinError extends Error {},
  PinRemovalRefusedError: class PinRemovalRefusedError extends Error {},
  AccountSecureStorage: {
    deletePin: jest.fn(),
    hasPinStrict: jest.fn(),
    hasPinWrappedQuarantinedKeyStrict: jest.fn(),
    deleteAccount: jest.fn(),
    dropPendingCreateEntries: jest.fn(),
    readAccountListStrict: jest.fn(),
    readPendingCreatesStrict: jest.fn(),
    readQuarantinedIdsSalvaged: jest.fn(async () => []),
    addQuarantinedIds: jest.fn(async () => {}),
    readReconcileRecoveryMarker: jest.fn(async () => false),
    setReconcileRecoveryMarker: jest.fn(async () => {}),
    clearReconcileRecoveryMarker: jest.fn(async () => {}),
    readUnknownWritesStrict: jest.fn(async () => ({})),
    resolveUnknownWrite: jest.fn(async () => true),
    probeSecretPresenceStrict: jest.fn(),
    recordUnexplainedRemovalsLocked: jest.fn(async () => {}),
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
    clearBiometricSecret: jest.fn(),
    setBiometricEnabled: jest.fn(),
  },
}));
jest.mock('@/services/secure', () =>
  jest.requireMock('../AccountSecureStorage')
);
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/platform', () => ({
  storage: { getItem: jest.fn() },
  secureStorage: { getItem: jest.fn() },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    hasWalletWithAccountsStrict: jest.fn(),
    hasKeyBearingAccountStrict: jest.fn(),
    getStandardAccountIdsStrict: jest.fn(),
    getBlobAccountIdsStrict: jest.fn(),
  },
}));

jest.mock('@/services/wallet/crossStoreReconcile', () => ({
  reconcileCrossStoreHalfState: jest.fn(),
}));

jest.mock('../sessionTeardown', () => ({
  clearSessionSecurity: jest.fn(),
}));

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(reconcileCrossStoreHalfState).mockResolvedValue({
    ran: true,
    orphanSecretsDeleted: [],
    orphanSecretsQuarantined: [],
    phantomAccountsPruned: [],
    phantomAccountsSkippedLive: [],
    staleJournalDropped: [],
  });
  jest
    .mocked(AccountSecureStorage.readAccountListStrict)
    .mockResolvedValue(['listed']);
  jest
    .mocked(AccountSecureStorage.readPendingCreatesStrict)
    .mockResolvedValue({ journaled: 'attempt', listed: 'attempt' });
  jest
    .mocked(AccountSecureStorage.readQuarantinedIdsSalvaged)
    .mockResolvedValue([]);
  jest
    .mocked(AccountSecureStorage.addQuarantinedIds)
    .mockResolvedValue(undefined);
  jest
    .mocked(AccountSecureStorage.readReconcileRecoveryMarker)
    .mockResolvedValue(false);
  jest
    .mocked(AccountSecureStorage.setReconcileRecoveryMarker)
    .mockResolvedValue(undefined);
  jest
    .mocked(AccountSecureStorage.clearReconcileRecoveryMarker)
    .mockResolvedValue(undefined);
  jest
    .mocked(AccountSecureStorage.readUnknownWritesStrict)
    .mockResolvedValue({});
  jest.mocked(AccountSecureStorage.resolveUnknownWrite).mockResolvedValue(true);
  jest
    .mocked(AccountSecureStorage.probeSecretPresenceStrict)
    .mockResolvedValue(false);
  jest
    .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
    .mockResolvedValue(false);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
    .mockResolvedValue(false);
});
afterEach(() => jest.restoreAllMocks());

describe('withStrictReadTimeout', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the value of a read that takes 3000 ms', async () => {
    const read = withStrictReadTimeout(
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000))
    );
    jest.advanceTimersByTime(3000);
    await expect(read).resolves.toBe(false);
  });

  it('rejects a stalled read exactly at the timeout', async () => {
    const read = withStrictReadTimeout(new Promise<never>(() => {}));
    const onReject = jest.fn();
    void read.catch(onReject);

    await jest.advanceTimersByTimeAsync(STRICT_READ_TIMEOUT_MS - 1);
    expect(onReject).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await expect(read).rejects.toThrow('orphan PIN strict read timed out');
  });
});

it('HEADLINE: a strict secret probe failure must never fail open and delete the PIN', async () => {
  jest
    .mocked(AccountSecureStorage.probeSecretPresenceStrict)
    .mockRejectedValue(new Error('keychain timeout'));
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
  expect(AccountSecureStorage.clearBiometricSecret).not.toHaveBeenCalled();
  expect(AccountSecureStorage.setBiometricEnabled).not.toHaveBeenCalled();
});

it('aborts when reconcile did not run', async () => {
  jest.mocked(reconcileCrossStoreHalfState).mockResolvedValue({
    ran: false,
    orphanSecretsDeleted: [],
    orphanSecretsQuarantined: [],
    phantomAccountsPruned: [],
    phantomAccountsSkippedLive: [],
    staleJournalDropped: [],
  });
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.readAccountListStrict).toHaveBeenCalledTimes(1);
  expect(AccountSecureStorage.probeSecretPresenceStrict).not.toHaveBeenCalled();
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
});

it('aborts when reconcile throws', async () => {
  jest
    .mocked(reconcileCrossStoreHalfState)
    .mockRejectedValue(new Error('timeout'));
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.readAccountListStrict).toHaveBeenCalledTimes(1);
  expect(AccountSecureStorage.probeSecretPresenceStrict).not.toHaveBeenCalled();
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
});

it.each(['listed', 'journaled'])(
  'aborts for residual secret in %s',
  async (presentId) => {
    jest
      .mocked(AccountSecureStorage.probeSecretPresenceStrict)
      .mockImplementation(async (id) => id === presentId);
    await expect(clearOrphanPin()).rejects.toThrow(
      ORPHAN_PIN_UNVERIFIABLE_MESSAGE
    );
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    expect(AccountSecureStorage.clearBiometricSecret).not.toHaveBeenCalled();
  }
);

it.each(['readAccountListStrict', 'readPendingCreatesStrict'] as const)(
  'aborts when %s throws',
  async (method) => {
    jest
      .mocked(AccountSecureStorage[method])
      .mockRejectedValue(new Error('timeout'));
    await expect(clearOrphanPin()).rejects.toThrow(
      ORPHAN_PIN_UNVERIFIABLE_MESSAGE
    );
    expect(
      AccountSecureStorage.probeSecretPresenceStrict
    ).not.toHaveBeenCalled();
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
  }
);

it.each([undefined, null, 'absent', 0])(
  'rejects unexpected probe verdict %s',
  async (verdict) => {
    jest
      .mocked(AccountSecureStorage.probeSecretPresenceStrict)
      .mockResolvedValue(verdict as never);
    await expect(clearOrphanPin()).rejects.toThrow(
      ORPHAN_PIN_UNVERIFIABLE_MESSAGE
    );
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
  }
);

it('reconciles before the strict gate, then deletes the PIN and clears biometrics', async () => {
  await clearOrphanPin();
  const order = (fn: unknown, n = 0) =>
    jest.mocked(fn as jest.Mock).mock.invocationCallOrder[n];
  const calls = [
    order(MultiAccountWalletService.hasKeyBearingAccountStrict),
    order(AccountSecureStorage.readAccountListStrict, 0),
    order(AccountSecureStorage.readPendingCreatesStrict, 0),
    order(reconcileCrossStoreHalfState),
    order(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict),
    order(AccountSecureStorage.readAccountListStrict, 1),
    order(AccountSecureStorage.readPendingCreatesStrict, 1),
    order(AccountSecureStorage.probeSecretPresenceStrict),
    order(AccountSecureStorage.deletePin),
    order(AccountSecureStorage.clearBiometricSecret),
    order(AccountSecureStorage.setBiometricEnabled),
  ];
  expect(calls.every((c) => typeof c === 'number')).toBe(true);
  expect(calls).toEqual([...calls].sort((a, b) => a - b));

  expect(AccountSecureStorage.probeSecretPresenceStrict).toHaveBeenCalledTimes(
    2
  );
  expect(
    AccountSecureStorage.probeSecretPresenceStrict
  ).toHaveBeenNthCalledWith(1, 'listed');
  expect(
    AccountSecureStorage.probeSecretPresenceStrict
  ).toHaveBeenNthCalledWith(2, 'journaled');
  expect(AccountSecureStorage.setBiometricEnabled).toHaveBeenCalledWith(false);
});

it('refuses a key-bearing account without deleting or clearing anything', async () => {
  jest
    .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
    .mockResolvedValue(true);
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(reconcileCrossStoreHalfState).not.toHaveBeenCalled();
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
  expect(AccountSecureStorage.clearBiometricSecret).not.toHaveBeenCalled();
  expect(AccountSecureStorage.setBiometricEnabled).not.toHaveBeenCalled();
});

it('aborts on a strict account read failure without deleting the PIN', async () => {
  jest
    .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
    .mockRejectedValue(new Error('private details'));
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
});

it('aborts on deletePin refusal without touching biometrics', async () => {
  jest
    .mocked(AccountSecureStorage.deletePin)
    .mockRejectedValue(new Error('private details'));
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.clearBiometricSecret).not.toHaveBeenCalled();
  expect(AccountSecureStorage.setBiometricEnabled).not.toHaveBeenCalled();
});

it.each(['clear', 'disable', 'both'])(
  'continues after best-effort biometric failure: %s',
  async (failure) => {
    if (failure !== 'disable')
      jest
        .mocked(AccountSecureStorage.clearBiometricSecret)
        .mockRejectedValue(new Error('private details'));
    if (failure !== 'clear')
      jest
        .mocked(AccountSecureStorage.setBiometricEnabled)
        .mockRejectedValue(new Error('private details'));
    await expect(clearOrphanPin()).resolves.toBeUndefined();
    expect(AccountSecureStorage.setBiometricEnabled).toHaveBeenCalledWith(
      false
    );
    expect(console.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('private details')
    );
  }
);

it('quarantines a journal-only failed import and keeps the PIN while the secret remains', async () => {
  const secretIds = new Set(['orphan']);
  let journal: Record<string, string> = { orphan: 'attempt' };
  jest
    .mocked(MultiAccountWalletService.getStandardAccountIdsStrict)
    .mockResolvedValue([]);
  jest
    .mocked(MultiAccountWalletService.getBlobAccountIdsStrict)
    .mockResolvedValue({ standardIds: [], allIds: [], standardAccounts: [] });
  jest.mocked(AccountSecureStorage.readAccountListStrict).mockResolvedValue([]);
  jest
    .mocked(AccountSecureStorage.readPendingCreatesStrict)
    .mockImplementation(async () => ({ ...journal }));
  jest
    .mocked(AccountSecureStorage.probeSecretPresenceStrict)
    .mockImplementation(async (id) => secretIds.has(id));
  jest
    .mocked(AccountSecureStorage.deleteAccount)
    .mockImplementation(async (id) => {
      secretIds.delete(id);
    });
  jest
    .mocked(AccountSecureStorage.dropPendingCreateEntries)
    .mockImplementation(async () => {
      journal = {};
    });
  jest
    .mocked(reconcileCrossStoreHalfState)
    .mockImplementation(
      jest.requireActual('@/services/wallet/crossStoreReconcile')
        .reconcileCrossStoreHalfState
    );
  jest.mocked(AccountSecureStorage.deletePin).mockImplementation(async () => {
    expect(secretIds.size).toBe(0);
    expect(journal).toEqual({});
  });
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.deleteAccount).not.toHaveBeenCalled();
  expect(AccountSecureStorage.dropPendingCreateEntries).not.toHaveBeenCalled();
  expect(AccountSecureStorage.addQuarantinedIds).toHaveBeenCalledWith([
    'orphan',
  ]);
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
});

it('probes ids indexed only BEFORE reconcile (pre ∪ post second layer)', async () => {
  // Keyed on reconcile having run, not on call count, so dropping the pre
  // snapshot leaves only a post read that returns [] and the test goes red.
  let reconciled = false;
  jest.mocked(reconcileCrossStoreHalfState).mockImplementation(async () => {
    reconciled = true;
    return {
      ran: true,
      orphanSecretsDeleted: [],
      orphanSecretsQuarantined: [],
      phantomAccountsPruned: [],
      phantomAccountsSkippedLive: [],
      staleJournalDropped: [],
    };
  });
  jest
    .mocked(AccountSecureStorage.readAccountListStrict)
    .mockImplementation(async () => (reconciled ? [] : ['unindexed']));
  jest
    .mocked(AccountSecureStorage.readPendingCreatesStrict)
    .mockResolvedValue({});
  jest
    .mocked(AccountSecureStorage.probeSecretPresenceStrict)
    .mockImplementation(async (id) => id === 'unindexed');
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.probeSecretPresenceStrict).toHaveBeenCalledWith(
    'unindexed'
  );
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
});

// Mocks deleteAccount to TASK-415's contract; the real verified delete is
// covered by verifiedSecretDelete.test.ts.
it("given TASK-415's contract, a failed orphan delete stays indexed: the gate refuses and a retry succeeds", async () => {
  const secretIds = new Set(['orphan']);
  let journal: Record<string, string> = { orphan: 'attempt' };
  let failDelete = true;
  jest
    .mocked(MultiAccountWalletService.getStandardAccountIdsStrict)
    .mockResolvedValue([]);
  jest
    .mocked(MultiAccountWalletService.getBlobAccountIdsStrict)
    .mockResolvedValue({ standardIds: [], allIds: [], standardAccounts: [] });
  jest.mocked(AccountSecureStorage.readAccountListStrict).mockResolvedValue([]);
  jest
    .mocked(AccountSecureStorage.readPendingCreatesStrict)
    .mockImplementation(async () => ({ ...journal }));
  jest.mocked(AccountSecureStorage.readUnknownWritesStrict).mockResolvedValue({
    voi_account_secret_orphan: {
      key: 'voi_account_secret_orphan',
      op: 'delete',
      verifier: 'presence',
      attempt: '',
      sessionId: 'old',
      at: 1,
    },
  });
  jest
    .mocked(AccountSecureStorage.probeSecretPresenceStrict)
    .mockImplementation(async (id) => secretIds.has(id));
  // TASK-415 contract: a failed secret delete throws before it unindexes.
  jest
    .mocked(AccountSecureStorage.deleteAccount)
    .mockImplementation(async (id) => {
      if (failDelete) throw new Error('keychain delete failed');
      secretIds.delete(id);
    });
  jest
    .mocked(AccountSecureStorage.dropPendingCreateEntries)
    .mockImplementation(async () => {
      journal = {};
    });
  jest
    .mocked(reconcileCrossStoreHalfState)
    .mockImplementation(
      jest.requireActual('@/services/wallet/crossStoreReconcile')
        .reconcileCrossStoreHalfState
    );
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
  expect(journal).toEqual({ orphan: 'attempt' });

  failDelete = false;
  await expect(clearOrphanPin()).resolves.toBeUndefined();
  expect(secretIds.size).toBe(0);
  expect(AccountSecureStorage.deletePin).toHaveBeenCalledTimes(1);
});

it.each(['hasKeyBearingAccountStrict', 'readAccountListStrict'] as const)(
  'fails closed when %s never settles',
  async (method) => {
    jest.useFakeTimers();
    try {
      const never = new Promise<never>(() => {});
      if (method === 'hasKeyBearingAccountStrict') {
        jest
          .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
          .mockReturnValue(never);
      } else {
        jest
          .mocked(AccountSecureStorage.readAccountListStrict)
          .mockReturnValue(never);
      }
      const run = clearOrphanPin();
      const settled = expect(run).rejects.toThrow(
        ORPHAN_PIN_UNVERIFIABLE_MESSAGE
      );
      await jest.advanceTimersByTimeAsync(STRICT_READ_TIMEOUT_MS);
      await settled;
      expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  }
);

describe('onboardingNeedsSecuritySetup (TASK-417)', () => {
  beforeEach(() => {
    // Exercise the real strict wallet readers against persisted metadata.
    const realWallet =
      jest.requireActual('@/services/wallet').MultiAccountWalletService;
    jest
      .mocked(MultiAccountWalletService.hasWalletWithAccountsStrict)
      .mockImplementation(() => realWallet.hasWalletWithAccountsStrict());
    jest
      .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
      .mockImplementation(() => realWallet.hasKeyBearingAccountStrict());
    jest
      .mocked(storage.getItem)
      .mockResolvedValue(JSON.stringify({ accounts: [] }));
    jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
  });

  it('is true with no PIN, without reading accounts', async () => {
    jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(false);
    await expect(onboardingNeedsSecuritySetup()).resolves.toBe(true);
    expect(
      MultiAccountWalletService.hasWalletWithAccountsStrict
    ).not.toHaveBeenCalled();
    expect(
      MultiAccountWalletService.hasKeyBearingAccountStrict
    ).not.toHaveBeenCalled();
  });

  it('is true for a PIN with no accounts', async () => {
    await expect(onboardingNeedsSecuritySetup()).resolves.toBe(true);
  });

  it.each([AccountType.WATCH, AccountType.REKEYED])(
    'is false for a PIN with a %s account',
    async (type) => {
      jest.mocked(storage.getItem).mockResolvedValue(
        JSON.stringify({
          accounts: [{ id: 'existing', type }],
        })
      );
      await expect(onboardingNeedsSecuritySetup()).resolves.toBe(false);
      expect(
        MultiAccountWalletService.hasKeyBearingAccountStrict
      ).not.toHaveBeenCalled();
    }
  );

  it.each([undefined, null, 'yes'])(
    'is false for a non-boolean account-presence verdict %s',
    async (verdict) => {
      jest
        .mocked(MultiAccountWalletService.hasWalletWithAccountsStrict)
        .mockResolvedValue(verdict as never);
      await expect(onboardingNeedsSecuritySetup()).resolves.toBe(false);
    }
  );

  it.each(['hasPinStrict', 'hasWalletWithAccountsStrict'] as const)(
    'rejects when %s fails',
    async (method) => {
      if (method === 'hasPinStrict')
        jest
          .mocked(AccountSecureStorage.hasPinStrict)
          .mockRejectedValue(new Error('keychain'));
      else
        jest
          .mocked(storage.getItem)
          .mockRejectedValue(new Error('wallet read'));
      await expect(onboardingNeedsSecuritySetup()).rejects.toThrow();
    }
  );

  it.each(['hasPinStrict', 'hasWalletWithAccountsStrict'] as const)(
    'rejects when %s never settles',
    async (method) => {
      jest.useFakeTimers();
      try {
        const never = new Promise<never>(() => {});
        if (method === 'hasPinStrict')
          jest.mocked(AccountSecureStorage.hasPinStrict).mockReturnValue(never);
        else jest.mocked(storage.getItem).mockReturnValue(never);
        const settled = expect(onboardingNeedsSecuritySetup()).rejects.toThrow(
          'timed out'
        );
        await jest.advanceTimersByTimeAsync(STRICT_READ_TIMEOUT_MS);
        await settled;
      } finally {
        jest.useRealTimers();
      }
    }
  );
});

it('a reconcile pass that skipped unresolved UNKNOWN-write ids is unverifiable (their secrets were not checked)', async () => {
  jest.mocked(reconcileCrossStoreHalfState).mockResolvedValue({
    ran: true,
    skippedUnresolved: 1,
    orphanSecretsDeleted: [],
    orphanSecretsQuarantined: [],
    phantomAccountsPruned: [],
    phantomAccountsSkippedLive: [],
    staleJournalDropped: [],
  });
  await expect(clearOrphanPin()).rejects.toThrow(
    ORPHAN_PIN_UNVERIFIABLE_MESSAGE
  );
  expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
});

describe('session vault teardown (TASK-605)', () => {
  const reconcileResult = {
    ran: true,
    orphanSecretsDeleted: [],
    orphanSecretsQuarantined: [],
    phantomAccountsPruned: [],
    phantomAccountsSkippedLive: [],
    staleJournalDropped: [],
  };

  it('clears the session vault once, after deletePin and before the biometric cleanup', async () => {
    await expect(clearOrphanPin()).resolves.toBeUndefined();
    expect(clearSessionSecurity).toHaveBeenCalledTimes(1);
    const order = (fn: unknown) =>
      jest.mocked(fn as jest.Mock).mock.invocationCallOrder[0];
    const calls = [
      order(AccountSecureStorage.deletePin),
      order(clearSessionSecurity),
      order(AccountSecureStorage.clearBiometricSecret),
      order(AccountSecureStorage.setBiometricEnabled),
    ];
    expect(calls.every((c) => typeof c === 'number')).toBe(true);
    expect(calls).toEqual([...calls].sort((a, b) => a - b));
  });

  it.each<[string, () => void]>([
    [
      'a key-bearing account',
      () =>
        jest
          .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
          .mockResolvedValue(true),
    ],
    [
      'a strict account read throwing',
      () =>
        jest
          .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
          .mockRejectedValue(new Error('read failed')),
    ],
    [
      'reconcile not ran',
      () =>
        jest
          .mocked(reconcileCrossStoreHalfState)
          .mockResolvedValue({ ...reconcileResult, ran: false }),
    ],
    [
      'a report-only reconcile',
      () =>
        jest
          .mocked(reconcileCrossStoreHalfState)
          .mockResolvedValue({ ...reconcileResult, reportOnly: true }),
    ],
    [
      'reconcile skipping unresolved ids',
      () =>
        jest
          .mocked(reconcileCrossStoreHalfState)
          .mockResolvedValue({ ...reconcileResult, skippedUnresolved: 1 }),
    ],
    [
      'a secret still present',
      () =>
        jest
          .mocked(AccountSecureStorage.probeSecretPresenceStrict)
          .mockResolvedValue(true),
    ],
    [
      'a strict secret probe throwing',
      () =>
        jest
          .mocked(AccountSecureStorage.probeSecretPresenceStrict)
          .mockRejectedValue(new Error('keychain timeout')),
    ],
    [
      'a strict index read throwing',
      () =>
        jest
          .mocked(AccountSecureStorage.readAccountListStrict)
          .mockRejectedValue(new Error('timeout')),
    ],
    [
      'deletePin returning a non-undefined value',
      () =>
        jest
          .mocked(AccountSecureStorage.deletePin)
          .mockResolvedValue(false as never),
    ],
    [
      'deletePin throwing',
      () =>
        jest
          .mocked(AccountSecureStorage.deletePin)
          .mockRejectedValue(new Error('delete failed')),
    ],
  ])('leaves the session vault untouched on %s', async (_label, setup) => {
    setup();
    await expect(clearOrphanPin()).rejects.toThrow(
      ORPHAN_PIN_UNVERIFIABLE_MESSAGE
    );
    expect(clearSessionSecurity).not.toHaveBeenCalled();
  });

  it('still runs the biometric cleanup and resolves when the vault teardown throws', async () => {
    const pin = '482916';
    jest.mocked(clearSessionSecurity).mockImplementation(() => {
      throw new Error(`teardown failed for ${pin}`);
    });
    await expect(clearOrphanPin()).resolves.toBeUndefined();
    expect(clearSessionSecurity).toHaveBeenCalledTimes(1);
    expect(AccountSecureStorage.clearBiometricSecret).toHaveBeenCalledTimes(1);
    expect(AccountSecureStorage.setBiometricEnabled).toHaveBeenCalledWith(
      false
    );
    expect(console.warn).toHaveBeenCalledWith(
      'Failed to clear the session vault during orphan PIN cleanup'
    );
    for (const call of jest.mocked(console.warn).mock.calls) {
      expect(JSON.stringify(call)).not.toContain(pin);
    }
  });
});

describe('a PIN-wrapped quarantined key', () => {
  const expectNothingCleared = () => {
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
    expect(clearSessionSecurity).not.toHaveBeenCalled();
    expect(AccountSecureStorage.clearBiometricSecret).not.toHaveBeenCalled();
    expect(AccountSecureStorage.setBiometricEnabled).not.toHaveBeenCalled();
  };

  it('stops the cleanup with the typed error before the probe loop', async () => {
    jest
      .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
      .mockResolvedValue(true);
    await expect(clearOrphanPin()).rejects.toBeInstanceOf(
      FoundKeyNeedsPinError
    );
    expect(
      AccountSecureStorage.probeSecretPresenceStrict
    ).not.toHaveBeenCalled();
    expectNothingCleared();
  });

  it("passes deletePin's typed refusal through unchanged", async () => {
    jest
      .mocked(AccountSecureStorage.deletePin)
      .mockRejectedValue(new FoundKeyNeedsPinError());
    await expect(clearOrphanPin()).rejects.toBeInstanceOf(
      FoundKeyNeedsPinError
    );
    expect(clearSessionSecurity).not.toHaveBeenCalled();
    expect(AccountSecureStorage.setBiometricEnabled).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    [
      'throws',
      () =>
        jest
          .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
          .mockRejectedValue(new Error('keychain')),
    ],
    [
      'returns a non-boolean',
      () =>
        jest
          .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
          .mockResolvedValue(undefined as never),
    ],
  ])('is unverifiable when the check %s', async (_label, setup) => {
    setup();
    await expect(clearOrphanPin()).rejects.toThrow(
      ORPHAN_PIN_UNVERIFIABLE_MESSAGE
    );
    expectNothingCleared();
  });

  it("asks the reconcile to keep a consistent id's journal entry", async () => {
    jest
      .mocked(reconcileCrossStoreHalfState)
      .mockImplementation(
        jest.requireActual('@/services/wallet/crossStoreReconcile')
          .reconcileCrossStoreHalfState
      );
    jest
      .mocked(MultiAccountWalletService.getBlobAccountIdsStrict)
      .mockResolvedValue({
        standardIds: [],
        allIds: ['watched'],
        standardAccounts: [],
      });
    jest
      .mocked(AccountSecureStorage.readAccountListStrict)
      .mockResolvedValue([]);
    jest
      .mocked(AccountSecureStorage.readPendingCreatesStrict)
      .mockResolvedValue({ watched: 'attempt' });
    jest
      .mocked(AccountSecureStorage.probeSecretPresenceStrict)
      .mockImplementation(async (id) => id === 'watched');
    await expect(clearOrphanPin()).rejects.toThrow(
      ORPHAN_PIN_UNVERIFIABLE_MESSAGE
    );
    expect(reconcileCrossStoreHalfState).toHaveBeenCalledWith({
      dropCompletedCreates: false,
    });
    expect(
      AccountSecureStorage.dropPendingCreateEntries
    ).not.toHaveBeenCalled();
    expect(AccountSecureStorage.deletePin).not.toHaveBeenCalled();
  });
});

describe('clearOrphanPin reports that the PIN is gone', () => {
  const report = jest.fn();
  let unregister: () => void = () => {};
  beforeEach(() => {
    unregister = PinRemovedSignal.setListener(report);
  });
  afterEach(() => unregister());

  it('once, after the delete and before the cleanup', async () => {
    await clearOrphanPin();
    expect(report).toHaveBeenCalledTimes(1);
    const calls = [
      AccountSecureStorage.deletePin,
      report,
      clearSessionSecurity,
      AccountSecureStorage.clearBiometricSecret,
    ].map((fn) => jest.mocked(fn as jest.Mock).mock.invocationCallOrder[0]);
    expect(calls.every((c) => typeof c === 'number')).toBe(true);
    expect(calls).toEqual([...calls].sort((a, b) => a - b));
  });

  it('also when every cleanup step then throws', async () => {
    jest.mocked(clearSessionSecurity).mockImplementation(() => {
      throw new Error('teardown failed');
    });
    jest
      .mocked(AccountSecureStorage.clearBiometricSecret)
      .mockRejectedValue(new Error('keychain'));
    jest
      .mocked(AccountSecureStorage.setBiometricEnabled)
      .mockRejectedValue(new Error('storage'));
    await clearOrphanPin();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void]>([
    [
      'it refuses',
      () =>
        jest
          .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
          .mockResolvedValue(true),
    ],
    [
      'a found key keeps the PIN',
      () =>
        jest
          .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
          .mockResolvedValue(true),
    ],
    [
      'the delete fails',
      () =>
        jest
          .mocked(AccountSecureStorage.deletePin)
          .mockRejectedValue(new Error('delete failed')),
    ],
    [
      'the delete is not confirmed',
      () =>
        jest
          .mocked(AccountSecureStorage.deletePin)
          .mockResolvedValue(false as never),
    ],
  ])('not when %s', async (_label, setup) => {
    setup();
    await expect(clearOrphanPin()).rejects.toThrow();
    expect(report).not.toHaveBeenCalled();
  });
});

describe('foundAccountsNeedExistingPin', () => {
  beforeEach(() => {
    jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
    jest
      .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
      .mockResolvedValue(true);
  });

  it('is true with a PIN and a PIN-wrapped quarantined key', async () => {
    await expect(foundAccountsNeedExistingPin()).resolves.toBe(true);
  });

  it.each<[string, () => void]>([
    [
      'no PIN',
      () =>
        jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(false),
    ],
    [
      'no PIN-wrapped key',
      () =>
        jest
          .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
          .mockResolvedValue(false),
    ],
    [
      'a PIN read failure',
      () =>
        jest
          .mocked(AccountSecureStorage.hasPinStrict)
          .mockRejectedValue(new Error('keychain')),
    ],
    [
      'a check failure',
      () =>
        jest
          .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
          .mockRejectedValue(new Error('keychain')),
    ],
  ])('is false with %s', async (_label, setup) => {
    setup();
    await expect(foundAccountsNeedExistingPin()).resolves.toBe(false);
  });

  it('is false when the check never settles', async () => {
    jest.useFakeTimers();
    try {
      jest
        .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
        .mockReturnValue(new Promise<never>(() => {}));
      const settled = expect(foundAccountsNeedExistingPin()).resolves.toBe(
        false
      );
      await jest.advanceTimersByTimeAsync(STRICT_READ_TIMEOUT_MS);
      await settled;
    } finally {
      jest.useRealTimers();
    }
  });
});
