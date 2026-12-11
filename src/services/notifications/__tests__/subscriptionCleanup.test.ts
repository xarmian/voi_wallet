/**
 * The push server notifies a device for every `account_subscriptions` row it
 * holds, so rows must go when the accounts do: a wipe clears this device's
 * rows (now, or at a later launch when offline), nothing writes a row while
 * that clear is pending, and each launch deletes the rows of accounts the
 * wallet no longer holds.
 *
 * Supabase is faked with a row store and an ordered log of its requests, and
 * AsyncStorage with a map, so the specs assert on what is left and in which
 * order it happened.
 */

import algosdk from 'algosdk';

import { AccountMetadata, AccountType } from '@/types/wallet';

const DEVICE_ID = 'test-device-id';
const MARKER = 'voi_push_unsubscribe_pending';

type Row = Record<string, unknown>;
type Result = { data?: Row[] | null; error: { message: string } | null };
type Op = 'select' | 'delete' | 'upsert' | 'update';

const mockDb = {
  rows: [] as Row[],
  /** Requests in the order they were sent, with their filters. */
  requests: [] as {
    op: Op;
    eq: Record<string, unknown>;
    in: Record<string, unknown[]>;
  }[],
  /** Shared timeline of requests, landed deletes and wallet reads. */
  events: [] as string[],
  errors: {} as Partial<Record<Op, { message: string }>>,
  throws: {} as Partial<Record<Op, Error>>,
  /** When set, deletes wait for it. */
  holdDelete: null as Promise<void> | null,
  /** When set, upserts wait for it before they reach the rows. */
  holdUpsert: null as Promise<void> | null,
  /** Runs when a request is sent, before it is applied. */
  onRequest: null as ((op: Op) => void) | null,
};

const mockRequest = (op: Op, apply: (matched: Row[]) => void) => {
  const eq: Record<string, unknown> = {};
  const inList: Record<string, unknown[]> = {};
  const run = async (): Promise<Result> => {
    mockDb.requests.push({ op, eq, in: inList });
    mockDb.events.push(op);
    mockDb.onRequest?.(op);
    if (op === 'delete' && mockDb.holdDelete) await mockDb.holdDelete;
    if (op === 'upsert' && mockDb.holdUpsert) await mockDb.holdUpsert;
    if (mockDb.throws[op]) throw mockDb.throws[op];
    if (mockDb.errors[op]) return { data: null, error: mockDb.errors[op]! };
    const matched = mockDb.rows.filter(
      (row) =>
        Object.entries(eq).every(([column, value]) => row[column] === value) &&
        Object.entries(inList).every(([column, values]) =>
          values.includes(row[column])
        )
    );
    apply(matched);
    if (op === 'delete') mockDb.events.push('delete landed');
    return { data: matched, error: null };
  };
  const query = {
    eq(column: string, value: unknown) {
      eq[column] = value;
      return query;
    },
    in(column: string, values: unknown[]) {
      inList[column] = values;
      return query;
    },
    select: () => query,
    then: <T1, T2>(
      onfulfilled: (value: Result) => T1,
      onrejected: (reason: unknown) => T2
    ) => run().then(onfulfilled, onrejected),
  };
  return query;
};

const mockSupabaseClient = {
  schema: (schemaName: string) => ({
    from: (table: string) => {
      if (schemaName !== 'voiwallet' || table !== 'account_subscriptions')
        throw new Error(`Unexpected access to ${schemaName}.${table}`);
      return {
        select: () => mockRequest('select', () => {}),
        delete: () =>
          mockRequest('delete', (matched) => {
            mockDb.rows = mockDb.rows.filter((row) => !matched.includes(row));
          }),
        update: (updates: Row) =>
          mockRequest('update', (matched) => {
            matched.forEach((row) => Object.assign(row, updates));
          }),
        upsert: (rows: Row | Row[]) =>
          mockRequest('upsert', () => {
            mockDb.rows.push(...(Array.isArray(rows) ? rows : [rows]));
          }),
      };
    },
  }),
};

jest.mock('../../supabase', () => ({
  getSupabaseClient: () => mockSupabaseClient,
  isSupabaseConfigured: () => true,
  setDeviceId: jest.fn(),
}));

const mockClearLastResponse = jest.fn((): void => {});
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({
    remove: jest.fn(),
  })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  clearLastNotificationResponse: () => mockClearLastResponse(),
  dismissAllNotificationsAsync: jest.fn(async () => {}),
  setBadgeCountAsync: jest.fn(async () => true),
  AndroidImportance: { HIGH: 4, DEFAULT: 3 },
}));

jest.mock('expo-device', () => ({ isDevice: true }));

jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn(), hide: jest.fn() },
}));

const mockStorage = new Map<string, string>();
const mockStorageFailures = new Set<'getItem' | 'setItem' | 'removeItem'>();
jest.mock('@react-native-async-storage/async-storage', () => {
  const guard = (op: 'getItem' | 'setItem' | 'removeItem') => {
    if (mockStorageFailures.has(op)) throw new Error(`${op} failed`);
  };
  return {
    __esModule: true,
    default: {
      getItem: async (key: string) => {
        guard('getItem');
        return mockStorage.get(key) ?? null;
      },
      setItem: async (key: string, value: string) => {
        guard('setItem');
        mockStorage.set(key, value);
      },
      removeItem: async (key: string) => {
        guard('removeItem');
        mockStorage.delete(key);
      },
    },
  };
});

jest.mock('../../../platform', () => ({
  deviceId: { getDeviceId: jest.fn(async () => DEVICE_ID) },
}));

jest.mock('@/services/wallet/ownKeyCustody', () => ({
  probeOwnKey: jest.fn(async () => 'present'),
}));

import { Platform } from 'react-native';
import { CLEAR_WAIT_MS, notificationService } from '../index';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '../types';
import {
  invalidateAccountSubscribePasses,
  takeAccountSubscribeToken,
} from '../subscribePass';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';

const address = (seed: number): string =>
  algosdk.encodeAddress(new Uint8Array(32).fill(seed));

const A = address(1);
const B = address(2);
const C = address(3);

const service = notificationService as unknown as { deviceId: string | null };

const seedRows = (addresses: string[], deviceId = DEVICE_ID) => {
  mockDb.rows.push(
    ...addresses.map((account_address) => ({
      device_id: deviceId,
      account_address,
    }))
  );
};
const storedAddresses = (deviceId = DEVICE_ID) =>
  mockDb.rows
    .filter((row) => row.device_id === deviceId)
    .map((row) => row.account_address);
const sent = (op: Op) => mockDb.requests.filter((request) => request.op === op);

/** Let every promise already able to settle do so. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A promise and the function that settles it. */
const gate = () => {
  let open!: () => void;
  const done = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { done, open };
};

/** Run the wipe's resets and return the notifications one's pending work. */
const wipe = () => {
  openWipeWindow();
  const run = runWipeResets();
  closeWipeWindow();
  return {
    failed: run.failed,
    work: run.pending.find(({ name }) => name === 'notifications')?.done,
  };
};

const WRITERS: [string, () => Promise<unknown>, unknown][] = [
  ['subscribeAccount', () => notificationService.subscribeAccount(A), false],
  [
    'subscribeAllAccounts',
    () =>
      notificationService.subscribeAllAccounts([
        {
          id: 'id-1',
          address: A,
          publicKey: '00',
          type: AccountType.STANDARD,
        } as AccountMetadata,
      ]),
    undefined,
  ],
  [
    'disableAccount',
    () =>
      notificationService.disableAccount(A, DEFAULT_NOTIFICATION_PREFERENCES),
    false,
  ],
  [
    'updatePreferences',
    () => notificationService.updatePreferences(A, { messages: false }),
    false,
  ],
];
const writes = () => [...sent('upsert'), ...sent('update')];

let logged: jest.SpyInstance[];

beforeEach(() => {
  service.deviceId = DEVICE_ID;
  mockDb.rows = [];
  mockDb.requests = [];
  mockDb.events = [];
  mockDb.errors = {};
  mockDb.throws = {};
  mockDb.holdDelete = null;
  mockDb.holdUpsert = null;
  mockDb.onRequest = null;
  mockStorage.clear();
  mockStorageFailures.clear();
  mockClearLastResponse.mockReset();
  logged = (['log', 'warn', 'error'] as const).map((level) =>
    jest.spyOn(console, level).mockImplementation(() => {})
  );
});

afterEach(async () => {
  await flush();
  const output = JSON.stringify(logged.flatMap((spy) => spy.mock.calls));
  logged.forEach((spy) => spy.mockRestore());
  // No spec here may log a full address or the device id.
  expect(output).not.toMatch(/[A-Z2-7]{58}/);
  expect(output).not.toContain(DEVICE_ID);
});

describe('a wipe', () => {
  it('stores the marker, sends one delete for this device only, then drops the marker', async () => {
    seedRows([A, B]);
    seedRows([A], 'other-device');
    const held = gate();
    mockDb.holdDelete = held.done;

    await wipe().work;
    await flush();
    expect(mockStorage.get(MARKER)).toBe('1');

    held.open();
    await flush();
    expect(mockDb.requests).toEqual([
      { op: 'delete', eq: { device_id: DEVICE_ID }, in: {} },
    ]);
    expect(storedAddresses()).toEqual([]);
    expect(storedAddresses('other-device')).toEqual([A]);
    expect(mockStorage.has(MARKER)).toBe(false);
  });

  it.each([
    [
      'the request errors',
      () => (mockDb.errors.delete = { message: 'denied' }),
    ],
    [
      'the request throws',
      () => (mockDb.throws.delete = new TypeError('Network request failed')),
    ],
  ])('resolves and keeps the marker when %s', async (_name, fail) => {
    fail();

    const { failed, work } = wipe();
    expect(failed).toEqual([]);
    await expect(work).resolves.toBeDefined();
    await flush();

    expect(sent('delete')).toHaveLength(1);
    expect(mockStorage.get(MARKER)).toBe('1');
  });

  it('does not wait for the server', async () => {
    mockDb.holdDelete = new Promise<void>(() => {});
    // The held request stays in flight, so this one runs in its own registry.
    let isolated!: {
      service: { deviceId: string | null };
      gate: typeof import('@/services/wipe/gate');
    };
    jest.isolateModules(() => {
      isolated = {
        service: require('../index').notificationService,
        gate: require('@/services/wipe/gate'),
      };
    });
    isolated.service.deviceId = DEVICE_ID;

    const work = isolated.gate
      .runWipeResets()
      .pending.find(({ name }) => name === 'notifications')!.done;
    await expect(work).resolves.toBeDefined();
    await flush();

    expect(mockDb.events).toEqual(['delete']);
    expect(mockStorage.get(MARKER)).toBe('1');
  });

  it('leaves only the marker when the device id is not loaded', async () => {
    service.deviceId = null;

    await wipe().work;
    await flush();

    expect(mockStorage.get(MARKER)).toBe('1');
    expect(mockDb.requests).toEqual([]);
  });

  it('reports a marker that could not be stored, and sends nothing', async () => {
    mockStorageFailures.add('setItem');

    await expect(wipe().work).rejects.toThrow('setItem failed');
    await flush();

    expect(mockDb.requests).toEqual([]);
  });

  it('still stores the marker when the native response clear throws', async () => {
    service.deviceId = null;
    mockClearLastResponse.mockImplementation(() => {
      throw new Error('native clear failed');
    });

    expect(wipe().failed).toEqual(['notifications']);
    await flush();

    expect(mockStorage.get(MARKER)).toBe('1');
  });

  it('does nothing on web', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      expect(wipe()).toEqual({ failed: [], work: undefined });
      await flush();
    } finally {
      os.restore();
    }
    expect(mockStorage.has(MARKER)).toBe(false);
    expect(mockDb.requests).toEqual([]);
  });
});

describe('a launch', () => {
  afterEach(() => notificationService.cleanup());

  it('finishes a pending clear and drops the marker, without waiting for it', async () => {
    mockStorage.set(MARKER, '1');
    seedRows([A, B]);
    const held = gate();
    mockDb.holdDelete = held.done;

    await notificationService.initialize();
    expect(mockStorage.get(MARKER)).toBe('1');

    held.open();
    await flush();
    expect(sent('delete')).toEqual([
      { op: 'delete', eq: { device_id: DEVICE_ID }, in: {} },
    ]);
    expect(storedAddresses()).toEqual([]);
    expect(mockStorage.has(MARKER)).toBe(false);
  });

  it('sends no delete without a marker', async () => {
    seedRows([A]);

    await notificationService.initialize();
    await flush();

    expect(mockDb.requests).toEqual([]);
    expect(storedAddresses()).toEqual([A]);
  });
});

describe.each(WRITERS)('%s', (_name, write, failure) => {
  // A row to update; the others write whether or not it exists.
  const seedFor = () => {
    if (_name === 'updatePreferences') seedRows([A]);
  };

  it('writes when nothing is pending', async () => {
    seedFor();
    await write();
    expect(writes()).toHaveLength(1);
    expect(sent('delete')).toEqual([]);
  });

  it.each([
    [
      'the pending clear fails',
      () => {
        mockStorage.set(MARKER, '1');
        mockDb.errors.delete = { message: 'offline' };
      },
      1,
    ],
    [
      'the marker cannot be read',
      () => {
        mockStorageFailures.add('getItem');
      },
      0,
    ],
    [
      'the marker cannot be removed',
      () => {
        mockStorage.set(MARKER, '1');
        mockStorageFailures.add('removeItem');
      },
      1,
    ],
  ])('writes nothing when %s', async (_why, arrange, deletes) => {
    seedFor();
    arrange();
    await expect(write()).resolves.toBe(failure);
    expect(writes()).toEqual([]);
    expect(sent('delete')).toHaveLength(deletes);
  });

  it('finishes the pending clear before it writes', async () => {
    mockStorage.set(MARKER, '1');
    await write();
    expect(mockDb.events.filter((event) => event !== 'select')).toEqual([
      'delete',
      'delete landed',
      expect.stringMatching(/^(upsert|update)$/),
    ]);
    expect(mockStorage.has(MARKER)).toBe(false);
  });

  it('writes nothing when a wipe starts after it was called', async () => {
    seedFor();
    const writing = write();
    const { work } = wipe();
    await expect(writing).resolves.toBe(failure);
    await work;
    await flush();
    expect(writes()).toEqual([]);
    expect(storedAddresses()).toEqual([]);
  });
});

it('a subscribe called while a clear is in flight joins it and writes after it', async () => {
  seedRows([B]);
  const held = gate();
  mockDb.holdDelete = held.done;
  await wipe().work;
  await flush();
  expect(mockDb.events).toEqual(['delete']);

  const first = notificationService.subscribeAccount(A);
  const second = notificationService.subscribeAccount(C);
  await flush();
  expect(mockDb.events).toEqual(['delete']);

  held.open();
  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  expect(mockDb.events).toEqual([
    'delete',
    'delete landed',
    'upsert',
    'upsert',
  ]);
  expect(storedAddresses()).toEqual([A, C]);
});

it.each(WRITERS.filter(([name]) => name !== 'updatePreferences'))(
  'a wipe deletes the rows only after a %s request already sent has landed',
  async (_name, write) => {
    const held = gate();
    mockDb.holdUpsert = held.done;
    const writing = write();
    await flush();
    expect(sent('upsert')).toHaveLength(1);

    // The wipe itself does not wait for that request.
    await wipe().work;
    await flush();
    expect(sent('delete')).toEqual([]);
    expect(mockStorage.get(MARKER)).toBe('1');

    held.open();
    await writing;
    await flush();
    expect(sent('delete')).toHaveLength(1);
    expect(storedAddresses()).toEqual([]);
    expect(mockStorage.has(MARKER)).toBe(false);
  }
);

it('a row request that fails does not stop the clear', async () => {
  const held = gate();
  mockDb.holdUpsert = held.done;
  mockDb.throws.upsert = new TypeError('Network request failed');
  const writing = notificationService.subscribeAccount(A);
  await flush();
  await wipe().work;
  held.open();
  await expect(writing).rejects.toThrow('Network request failed');
  await flush();
  expect(sent('delete')).toHaveLength(1);
  expect(mockStorage.has(MARKER)).toBe(false);
});

it('a writer stops waiting for a stalled clear, which still finishes', async () => {
  mockStorage.set(MARKER, '1');
  const held = gate();
  mockDb.holdDelete = held.done;
  jest.useFakeTimers();
  try {
    const first = notificationService.subscribeAccount(A);
    // The second one joins the clear already running.
    await jest.advanceTimersByTimeAsync(1);
    const second = notificationService.subscribeAccount(C);
    await jest.advanceTimersByTimeAsync(CLEAR_WAIT_MS);
    await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
  } finally {
    jest.useRealTimers();
  }
  expect(mockDb.events).toEqual(['delete']);
  expect(mockStorage.get(MARKER)).toBe('1');

  held.open();
  await flush();
  expect(mockStorage.has(MARKER)).toBe(false);
  expect(writes()).toEqual([]);
  await expect(notificationService.subscribeAccount(A)).resolves.toBe(true);
  expect(sent('delete')).toHaveLength(1);
});

it('two writers that find the marker together send one delete, before either write', async () => {
  mockStorage.set(MARKER, '1');
  await Promise.all([
    notificationService.subscribeAccount(A),
    notificationService.subscribeAccount(C),
  ]);
  expect(mockDb.events).toEqual([
    'delete',
    'delete landed',
    'upsert',
    'upsert',
  ]);
  expect(storedAddresses()).toEqual([A, C]);
});

it('a wipe during the subscribe pass read drops its write', async () => {
  mockDb.onRequest = (op) => {
    if (op === 'select') wipe();
  };
  await WRITERS[1][1]();
  expect(sent('select')).toHaveLength(1);
  expect(writes()).toEqual([]);
});

describe('removeStaleSubscriptions', () => {
  const walletOf = (addresses: string[] | null) =>
    jest.fn(async () => {
      mockDb.events.push('wallet read');
      return addresses;
    });
  const remove = (
    read: () => Promise<string[] | null>,
    token = takeAccountSubscribeToken()
  ) => notificationService.removeStaleSubscriptions(read, token);

  it('deletes only the rows of accounts missing from the wallet, reading the rows first', async () => {
    seedRows([A, B, C]);
    seedRows([B], 'other-device');

    await remove(walletOf([A, C]));

    expect(storedAddresses()).toEqual([A, C]);
    expect(storedAddresses('other-device')).toEqual([B]);
    expect(mockDb.events).toEqual([
      'select',
      'wallet read',
      'delete',
      'delete landed',
    ]);
    expect(sent('delete')[0]).toMatchObject({
      eq: { device_id: DEVICE_ID },
      in: { account_address: [B] },
    });
  });

  it('sends no delete when every row is in the wallet', async () => {
    seedRows([A]);
    await remove(walletOf([A, B]));
    expect(sent('delete')).toEqual([]);
  });

  it('does not read the wallet when there are no rows', async () => {
    const read = walletOf([A]);
    await remove(read);
    expect(sent('select')).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ['null', walletOf(null)],
    ['empty', walletOf([])],
    [
      'unreadable',
      async () => {
        throw new Error('Wallet could not be read; try again');
      },
    ],
  ])('deletes nothing when the wallet is %s', async (_name, read) => {
    seedRows([A, B]);
    await expect(remove(read)).resolves.toBeUndefined();
    expect(sent('select')).toHaveLength(1);
    expect(sent('delete')).toEqual([]);
  });

  it('deletes nothing when the rows cannot be read', async () => {
    seedRows([A, B]);
    mockDb.errors.select = { message: 'denied' };
    const read = walletOf([A]);
    await expect(remove(read)).resolves.toBeUndefined();
    expect(sent('select')).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
    expect(sent('delete')).toEqual([]);
  });

  it('does nothing while a clear is pending or without a device id', async () => {
    seedRows([A, B]);
    mockStorage.set(MARKER, '1');
    mockDb.errors.delete = { message: 'offline' };
    await remove(walletOf([A]));
    expect(mockDb.events).toEqual(['delete']);

    mockDb.events = [];
    service.deviceId = null;
    await remove(walletOf([A]));
    expect(mockDb.events).toEqual([]);
  });

  it('deletes 120 stale rows in 3 chunks', async () => {
    const stale = Array.from({ length: 120 }, (_, i) => address(i + 10));
    seedRows([A, ...stale]);
    await remove(walletOf([A]));
    expect(
      sent('delete').map((request) => request.in.account_address.length)
    ).toEqual([50, 50, 20]);
    expect(storedAddresses()).toEqual([A]);
  });

  it.each([
    ['the token is stale', () => invalidateAccountSubscribePasses()],
    ['a wipe started', () => void runWipeResets()],
  ])('deletes nothing more once %s', async (_name, supersede) => {
    const stale = Array.from({ length: 60 }, (_, i) => address(i + 10));
    seedRows([A, ...stale]);
    // The device id is gone so the wipe itself sends no request here.
    await remove(async () => {
      service.deviceId = null;
      supersede();
      return [A];
    });
    expect(sent('select')).toHaveLength(1);
    expect(sent('delete')).toEqual([]);

    // Again, between the first delete and the second.
    await flush();
    service.deviceId = DEVICE_ID;
    mockStorage.clear();
    mockDb.requests = [];
    mockDb.onRequest = (op) => {
      if (op !== 'delete') return;
      service.deviceId = null;
      supersede();
    };
    await remove(walletOf([A]));
    expect(sent('delete')).toHaveLength(1);
    expect(storedAddresses()).toHaveLength(11);
  });

  it('resolves and stops when a delete fails', async () => {
    seedRows([A, ...Array.from({ length: 60 }, (_, i) => address(i + 10))]);
    mockDb.throws.delete = new TypeError('Network request failed');
    await expect(remove(walletOf([A]))).resolves.toBeUndefined();
    expect(sent('delete')).toHaveLength(1);
  });
});
