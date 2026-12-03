/**
 * TASK-593: Delete Everything's own general-storage reads are bounded.
 *
 * clearAll reads the pending-create journal, the quarantine registry and the
 * account list before it deletes anything, then reads the account list again
 * for every id it deletes. A read that never settles used to hold the wipe (and
 * the key mutex) for good. Now each read throws once KEYCHAIN_READ_TIMEOUT_MS
 * has passed, and only on the wipe path: every other caller stays unbounded.
 *
 * A timeout must throw, never resolve to an empty list: an empty account list
 * would make the wipe skip ids and a later list rewrite would drop them.
 *
 * SECURITY NOTE: no secret material; stored values are fixed placeholders.
 */

const mockSecureValues = new Map<string, string>();
const mockPlainValues = new Map<string, string>();
const mockGetCalls = new Map<string, number>();
// Which getItem call (1-based, per key) never settles.
let mockHangGet: { key: string; nth: number } | undefined;
// getItem / setItem order on the account-list key, for rewrite assertions.
const mockListEvents: string[] = [];
// Settles the reads the mock left hanging, so no test leaves one behind.
const mockReleaseHungReads: (() => void)[] = [];

jest.mock('@/platform', () => ({
  crypto: {
    getRandomBytes: async (n: number) =>
      Uint8Array.from({ length: n }, (_, i) => i % 256),
    sha256: async () => 'test',
    randomUUID: () => 'test-id',
  },
  secureStorage: {
    getItem: jest.fn(async (key: string) => mockSecureValues.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockSecureValues.set(key, value);
    }),
    deleteItem: jest.fn(async (key: string) => {
      mockSecureValues.delete(key);
    }),
  },
  storage: {
    getItem: jest.fn((key: string) => {
      const nth = (mockGetCalls.get(key) ?? 0) + 1;
      mockGetCalls.set(key, nth);
      const hang = mockHangGet?.key === key && mockHangGet.nth === nth;
      if (key === 'voi_account_list')
        mockListEvents.push(hang ? 'get-hang' : 'get');
      if (hang)
        return new Promise<string | null>((resolve) => {
          mockReleaseHungReads.push(() =>
            resolve(mockPlainValues.get(key) ?? null)
          );
        });
      return Promise.resolve(mockPlainValues.get(key) ?? null);
    }),
    setItem: jest.fn(async (key: string, value: string) => {
      if (key === 'voi_account_list') mockListEvents.push('set');
      mockPlainValues.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockPlainValues.delete(key);
    }),
    multiRemove: jest.fn(async (keys: string[]) => {
      keys.forEach((key) => mockPlainValues.delete(key));
    }),
  },
  biometrics: {},
  deviceId: {},
}));

import { secureStorage, storage } from '@/platform';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { WipeIncompleteError } from '../../../types/wallet';

const service = AccountSecureStorage as unknown as {
  METADATA_LIST_KEY: string;
  PENDING_CREATES_KEY: string;
  QUARANTINED_IDS_KEY: string;
  SECURE_WIPE_TOMBSTONE_KEY: string;
  KEYCHAIN_READ_TIMEOUT_MS: number;
  secretKey(id: string): string;
  readPendingCreateJournal(): Promise<Record<string, string>>;
  deleteAccountLocked(id: string): Promise<void>;
  removeFromAccountList(id: string): Promise<void>;
};

const BOUND = 5000;
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

type Outcome = { ok: true } | { ok: false; error: unknown };

/** Start a wipe and report how it settled, without awaiting it. */
const startWipe = () => {
  let outcome: Outcome | undefined;
  AccountSecureStorage.clearAll().then(
    () => {
      outcome = { ok: true };
    },
    (error: unknown) => {
      outcome = { ok: false, error };
    }
  );
  return () => outcome;
};

const deleteCalls = () =>
  (secureStorage.deleteItem as jest.Mock).mock.calls.map(([key]) => key);
const removeCalls = () =>
  (storage.removeItem as jest.Mock).mock.calls.map(([key]) => key);

beforeAll(() => {
  expect(service.KEYCHAIN_READ_TIMEOUT_MS).toBe(BOUND);
});

beforeEach(() => {
  jest.clearAllMocks();
  mockSecureValues.clear();
  mockPlainValues.clear();
  mockGetCalls.clear();
  mockListEvents.length = 0;
  mockHangGet = undefined;
  (
    AccountSecureStorage as unknown as Record<string, unknown>
  ).unknownJournalDesired = undefined;
  (
    global as typeof globalThis & { __voiProcessSessionId?: string }
  ).__voiProcessSessionId = 'test-process-id';
  jest.useFakeTimers();
});

// Release every read a test left hanging (and the key mutex it holds), so test
// order cannot matter.
const releaseHungReads = async () => {
  mockReleaseHungReads.splice(0).forEach((release) => release());
  await jest.advanceTimersByTimeAsync(0);
  await flush();
};

afterEach(async () => {
  await releaseHungReads();
  jest.useRealTimers();
});

describe('a head read that never settles', () => {
  test.each([
    ['PENDING_CREATES_KEY', 'voi_pending_account_creates'],
    ['QUARANTINED_IDS_KEY', 'voi_reconcile_quarantined_ids'],
    ['METADATA_LIST_KEY', 'voi_account_list'],
  ])(
    'head read never settles: %s',
    async (field: string, key: string): Promise<void> => {
      expect(service[field as keyof typeof service]).toBe(key);
      mockPlainValues.set(service.METADATA_LIST_KEY, JSON.stringify(['one']));
      mockSecureValues.set(service.secretKey('one'), 'placeholder');
      mockHangGet = { key, nth: 1 };

      const outcome = startWipe();

      await jest.advanceTimersByTimeAsync(BOUND - 1);
      await flush();
      expect(outcome()).toBeUndefined();

      await jest.advanceTimersByTimeAsync(2);
      await flush();
      const settled = outcome();
      expect(settled?.ok).toBe(false);
      const error = (settled as { error: unknown }).error;
      expect(error).toBeInstanceOf(WipeIncompleteError);
      expect((error as WipeIncompleteError).keys).toEqual([key]);

      // The head reads run before the loop, so nothing was deleted.
      expect(deleteCalls()).toEqual([]);
      expect(removeCalls()).toEqual([]);
      expect(mockSecureValues.get(service.secretKey('one'))).toBe(
        'placeholder'
      );
      // The tombstone stays set, so the boot finishes the wipe.
      expect(mockPlainValues.get(service.SECURE_WIPE_TOMBSTONE_KEY)).toBe('1');
    }
  );

  test('the key mutex is free after the timeout', async () => {
    mockHangGet = { key: service.PENDING_CREATES_KEY, nth: 1 };
    const outcome = startWipe();
    await jest.advanceTimersByTimeAsync(BOUND + 1);
    await flush();
    expect(outcome()?.ok).toBe(false);
    const run = (
      AccountSecureStorage as unknown as {
        runKeyMutationExclusive<T>(task: () => Promise<T>): Promise<T>;
      }
    ).runKeyMutationExclusive(async () => 1);
    await expect(run).resolves.toBe(1);
  });
});

test('corrupt quarantine registry, salvage read never settles', async () => {
  mockPlainValues.set(service.METADATA_LIST_KEY, JSON.stringify(['one']));
  mockSecureValues.set(service.secretKey('one'), 'placeholder');
  // The strict read gets corrupt JSON, so the salvage re-reads the registry.
  mockPlainValues.set(service.QUARANTINED_IDS_KEY, '["hidden');
  mockHangGet = { key: service.QUARANTINED_IDS_KEY, nth: 2 };

  const outcome = startWipe();
  await jest.advanceTimersByTimeAsync(BOUND - 1);
  await flush();
  expect(outcome()).toBeUndefined();

  await jest.advanceTimersByTimeAsync(2);
  await flush();
  const settled = outcome();
  expect(settled?.ok).toBe(false);
  const error = (settled as { error: unknown }).error;
  expect(error).toBeInstanceOf(WipeIncompleteError);
  expect((error as WipeIncompleteError).keys).toEqual([
    service.QUARANTINED_IDS_KEY,
  ]);
  expect(deleteCalls()).toEqual([]);
  expect(removeCalls()).toEqual([]);
  expect(mockPlainValues.get(service.SECURE_WIPE_TOMBSTONE_KEY)).toBe('1');
});

test('per-id list read never settles', async () => {
  mockPlainValues.set(
    service.METADATA_LIST_KEY,
    JSON.stringify(['one', 'two'])
  );
  mockSecureValues.set(service.secretKey('one'), 'placeholder');
  mockSecureValues.set(service.secretKey('two'), 'placeholder');
  // Call 1 is the head read; call 2 is removeFromAccountList for the first id.
  mockHangGet = { key: service.METADATA_LIST_KEY, nth: 2 };

  const outcome = startWipe();
  await jest.advanceTimersByTimeAsync(BOUND - 1);
  await flush();
  expect(outcome()).toBeUndefined();

  await jest.advanceTimersByTimeAsync(2);
  await flush();
  const settled = outcome();
  expect(settled?.ok).toBe(false);
  const error = (settled as { error: unknown }).error;
  expect(error).toBeInstanceOf(WipeIncompleteError);
  expect((error as WipeIncompleteError).keys).toEqual([
    service.secretKey('one'),
  ]);

  // The hung read was followed by the next id's read, not by a rewrite.
  expect(mockListEvents.slice(0, 3)).toEqual(['get', 'get-hang', 'get']);
  expect(mockListEvents[3]).toBe('set');
  // The loop went on: the second id's secret delete was attempted.
  expect(deleteCalls()).toContain(service.secretKey('two'));
  expect(mockSecureValues.has(service.secretKey('two'))).toBe(false);
  // The first id is still listed (its list rewrite never happened), and the
  // tombstone is still set.
  expect(JSON.parse(mockPlainValues.get(service.METADATA_LIST_KEY)!)).toEqual([
    'one',
  ]);
  expect(mockPlainValues.get(service.SECURE_WIPE_TOMBSTONE_KEY)).toBe('1');
});

describe('other callers stay unbounded', () => {
  const stillPending = async (read: () => Promise<unknown>) => {
    let settled = false;
    void read().then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    await jest.advanceTimersByTimeAsync(BOUND * 3);
    await flush();
    expect(settled).toBe(false);
  };

  test('getAllAccountIds() without options', async () => {
    mockHangGet = { key: service.METADATA_LIST_KEY, nth: 1 };
    await stillPending(() => AccountSecureStorage.getAllAccountIds());
  });

  test('readPendingCreateJournal() without options', async () => {
    mockHangGet = { key: service.PENDING_CREATES_KEY, nth: 1 };
    await stillPending(() => service.readPendingCreateJournal());
  });

  test('readQuarantinedIdsSalvaged() without options', async () => {
    mockHangGet = { key: service.QUARANTINED_IDS_KEY, nth: 1 };
    await stillPending(() => AccountSecureStorage.readQuarantinedIdsSalvaged());
  });

  test('readQuarantinedIdsSalvaged() second read without options', async () => {
    mockPlainValues.set(service.QUARANTINED_IDS_KEY, '["hidden');
    mockHangGet = { key: service.QUARANTINED_IDS_KEY, nth: 2 };
    await stillPending(() => AccountSecureStorage.readQuarantinedIdsSalvaged());
  });

  test('removeFromAccountList() and deleteAccountLocked() without options', async () => {
    mockPlainValues.set(service.METADATA_LIST_KEY, JSON.stringify(['one']));
    mockHangGet = { key: service.METADATA_LIST_KEY, nth: 1 };
    await stillPending(() => service.removeFromAccountList('one'));
    expect(mockListEvents).toEqual(['get-hang']);

    mockGetCalls.clear();
    mockListEvents.length = 0;
    mockSecureValues.set(service.secretKey('one'), 'placeholder');
    mockHangGet = { key: service.METADATA_LIST_KEY, nth: 1 };
    await stillPending(() => service.deleteAccountLocked('one'));
    expect(mockListEvents).toEqual(['get-hang']);
  });

  test('deleteAccount() through the public path', async () => {
    mockPlainValues.set(service.METADATA_LIST_KEY, JSON.stringify(['one']));
    mockSecureValues.set(service.secretKey('one'), 'placeholder');
    mockHangGet = { key: service.METADATA_LIST_KEY, nth: 1 };
    let started: Promise<unknown> | undefined;
    await stillPending(
      () => (started = AccountSecureStorage.deleteAccount('one'))
    );
    expect(mockListEvents).toEqual(['get-hang']);

    // Settle the hung read: deleteAccount finishes and frees the static key
    // mutation mutex it was holding.
    await releaseHungReads();
    await expect(started).resolves.toBeUndefined();
  });
});
