/**
 * TASK-603: Disable on the notification settings screen used to DELETE the
 * account's subscription row, and the next launch's `subscribeAllAccounts`
 * (insert-if-absent) re-subscribed the account with defaults. The opt-out is
 * now an "off" row: every `notify_*` false, thresholds kept. The push sender
 * sends nothing for such a row, and the launch pass leaves an existing row
 * alone, so the opt-out persists.
 *
 * Supabase is faked with a small row store keyed by (device_id,
 * account_address) that implements ON CONFLICT DO NOTHING for
 * `ignoreDuplicates`, so the launch-pass regression is asserted on stored
 * state rather than on call arguments.
 */

import algosdk from 'algosdk';

import { AccountMetadata, AccountType } from '@/types/wallet';

const DEVICE_ID = 'test-device-id';

type SubscriptionRow = Record<string, unknown>;

interface UpsertCall {
  rows: SubscriptionRow[];
  options: Record<string, unknown> | undefined;
}

const mockDb = {
  /** `${device_id}|${account_address}` -> stored row. */
  rows: new Map<string, SubscriptionRow>(),
  upsertCalls: [] as UpsertCall[],
  selectError: null as { message: string } | null,
  upsertError: null as { message: string } | null,
};

const mockKey = (deviceId: unknown, address: unknown): string =>
  `${String(deviceId)}|${String(address)}`;

const mockMatches = (
  row: SubscriptionRow,
  filters: Record<string, unknown>,
  inFilters: Record<string, unknown[]>
): boolean =>
  Object.entries(filters).every(([column, value]) => row[column] === value) &&
  Object.entries(inFilters).every(([column, values]) =>
    values.includes(row[column])
  );

const mockMakeSelectQuery = (columns: string) => {
  const filters: Record<string, unknown> = {};
  const inFilters: Record<string, unknown[]> = {};
  const matched = () =>
    Array.from(mockDb.rows.values()).filter((row) =>
      mockMatches(row, filters, inFilters)
    );

  const query = {
    eq(column: string, value: unknown) {
      filters[column] = value;
      return query;
    },
    in(column: string, values: unknown[]) {
      inFilters[column] = values;
      return query;
    },
    // Absent is not an error for maybeSingle; there is deliberately no
    // `single()` here, so a read that treats absent as an error fails loudly.
    async maybeSingle() {
      if (mockDb.selectError) return { data: null, error: mockDb.selectError };
      const rows = matched();
      return { data: rows[0] ?? null, error: null };
    },
    // The batch read in subscribeAllAccounts awaits the builder directly.
    then<T1, T2 = never>(
      onfulfilled?:
        | ((value: {
            data: SubscriptionRow[] | null;
            error: unknown;
          }) => T1 | PromiseLike<T1>)
        | null,
      onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null
    ) {
      const result = mockDb.selectError
        ? { data: null, error: mockDb.selectError }
        : {
            data: matched().map((row) =>
              columns === '*'
                ? row
                : { account_address: row.account_address as string }
            ),
            error: null,
          };
      return Promise.resolve(result).then(onfulfilled, onrejected);
    },
  };
  return query;
};

const mockSupabaseClient = {
  schema: (schemaName: string) => ({
    from: (table: string) => {
      if (schemaName !== 'voiwallet' || table !== 'account_subscriptions') {
        throw new Error(`Unexpected access to ${schemaName}.${table}`);
      }
      return {
        select: (columns: string) => mockMakeSelectQuery(columns),
        upsert: async (
          rows: SubscriptionRow | SubscriptionRow[],
          options?: Record<string, unknown>
        ) => {
          const list = Array.isArray(rows) ? rows : [rows];
          mockDb.upsertCalls.push({ rows: list, options });
          if (mockDb.upsertError) return { error: mockDb.upsertError };
          expect(options?.onConflict).toBe('device_id,account_address');
          for (const row of list) {
            const key = mockKey(row.device_id, row.account_address);
            const existing = mockDb.rows.get(key);
            // ON CONFLICT DO NOTHING when ignoreDuplicates is set; otherwise
            // ON CONFLICT DO UPDATE.
            if (existing && options?.ignoreDuplicates) continue;
            mockDb.rows.set(key, { ...(existing ?? {}), ...row });
          }
          return { error: null };
        },
      };
    },
  }),
};

jest.mock('../../supabase', () => ({
  getSupabaseClient: () => mockSupabaseClient,
  isSupabaseConfigured: () => true,
  setDeviceId: jest.fn(),
}));

// The service reaches for these at import/init time only; none of them carry
// behaviour these specs depend on.
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({
    remove: jest.fn(),
  })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: 'token' })),
  setBadgeCountAsync: jest.fn(async () => {}),
  setNotificationChannelAsync: jest.fn(async () => {}),
  AndroidImportance: { HIGH: 4, DEFAULT: 3 },
}));

jest.mock('expo-device', () => ({ isDevice: true }));

jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn(), hide: jest.fn() },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
  },
}));

jest.mock('../../../platform', () => ({
  deviceId: { getDeviceId: jest.fn(async () => DEVICE_ID) },
}));

jest.mock('@/services/wallet/ownKeyCustody', () => ({
  probeOwnKey: jest.fn(async () => 'present'),
}));

import { notificationService } from '../index';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationPreferences,
  hasAnyNotificationOn,
} from '../types';

const ADDRESS = algosdk.encodeAddress(new Uint8Array(32).fill(1));
const OTHER_ADDRESS = algosdk.encodeAddress(new Uint8Array(32).fill(2));

const NOTIFY_COLUMNS = [
  'notify_messages',
  'notify_voi_payments',
  'notify_proposer_payouts',
  'notify_arc200_transfers',
  'notify_arc72_transfers',
  'notify_outgoing_confirmations',
  'notify_price_alerts',
];

const KEEP: NotificationPreferences = {
  ...DEFAULT_NOTIFICATION_PREFERENCES,
  minVoiAmount: 5_000_000,
  minArc200Amount: 12,
  priceAlertThreshold: 7.5,
};

const service = notificationService as unknown as { deviceId: string | null };

const storedRow = (addr: string, deviceId = DEVICE_ID) =>
  mockDb.rows.get(mockKey(deviceId, addr));

const seedRow = (addr: string, overrides: SubscriptionRow = {}): void => {
  mockDb.rows.set(mockKey(DEVICE_ID, addr), {
    device_id: DEVICE_ID,
    account_address: addr,
    notify_messages: true,
    notify_voi_payments: true,
    notify_proposer_payouts: true,
    notify_arc200_transfers: true,
    notify_arc72_transfers: true,
    notify_outgoing_confirmations: true,
    notify_price_alerts: true,
    min_voi_amount: 1,
    min_arc200_amount: 2,
    price_alert_threshold_percent: 3,
    ...overrides,
  });
};

const expectOffRow = (row: SubscriptionRow | undefined) => {
  expect(row).toBeDefined();
  for (const column of NOTIFY_COLUMNS) {
    expect({ column, value: row![column] }).toEqual({ column, value: false });
  }
  expect(row).toMatchObject({
    min_voi_amount: KEEP.minVoiAmount,
    min_arc200_amount: KEEP.minArc200Amount,
    price_alert_threshold_percent: KEEP.priceAlertThreshold,
  });
};

beforeEach(() => {
  service.deviceId = DEVICE_ID;
  mockDb.rows.clear();
  mockDb.upsertCalls = [];
  mockDb.selectError = null;
  mockDb.upsertError = null;
});

describe('disableAccount', () => {
  it('keeps an existing row, turns every notify_* off and keeps the thresholds', async () => {
    seedRow(ADDRESS);
    seedRow(OTHER_ADDRESS);

    await expect(
      notificationService.disableAccount(ADDRESS, KEEP)
    ).resolves.toBe(true);

    expectOffRow(storedRow(ADDRESS));
    // A plain upsert (ON CONFLICT DO UPDATE), not insert-if-absent.
    expect(mockDb.upsertCalls).toHaveLength(1);
    expect(mockDb.upsertCalls[0].options?.ignoreDuplicates).toBeFalsy();
    // Other accounts are untouched.
    expect(storedRow(OTHER_ADDRESS)).toMatchObject({ notify_messages: true });
  });

  it('inserts an off row for an account with no row', async () => {
    await expect(
      notificationService.disableAccount(ADDRESS, KEEP)
    ).resolves.toBe(true);

    expectOffRow(storedRow(ADDRESS));
  });

  it('stays off after the launch pass runs subscribeAllAccounts', async () => {
    seedRow(ADDRESS);
    await notificationService.disableAccount(ADDRESS, KEEP);

    await notificationService.subscribeAllAccounts([
      {
        id: 'id-1',
        address: ADDRESS,
        publicKey: '00',
        type: AccountType.STANDARD,
      } as AccountMetadata,
    ]);

    expectOffRow(storedRow(ADDRESS));
  });

  it('returns false and writes nothing for an invalid address', async () => {
    await expect(
      notificationService.disableAccount('ADDR1', KEEP)
    ).resolves.toBe(false);
    expect(mockDb.upsertCalls).toHaveLength(0);
  });

  it('returns false and writes nothing without a device id', async () => {
    service.deviceId = null;

    await expect(
      notificationService.disableAccount(ADDRESS, KEEP)
    ).resolves.toBe(false);
    expect(mockDb.upsertCalls).toHaveLength(0);
  });

  it('returns false when the upsert errors', async () => {
    mockDb.upsertError = { message: 'denied' };

    await expect(
      notificationService.disableAccount(ADDRESS, KEEP)
    ).resolves.toBe(false);
  });
});

describe('getSubscription', () => {
  it('returns present with the mapped preferences', async () => {
    seedRow(ADDRESS, {
      notify_messages: false,
      notify_voi_payments: true,
      notify_proposer_payouts: null,
      notify_arc200_transfers: false,
      notify_arc72_transfers: true,
      notify_outgoing_confirmations: false,
      notify_price_alerts: true,
      min_voi_amount: 100,
      min_arc200_amount: 200,
      price_alert_threshold_percent: 9,
    });
    // Another device's row for the same account must not be read.
    mockDb.rows.set(mockKey('other-device', ADDRESS), {
      device_id: 'other-device',
      account_address: ADDRESS,
      notify_messages: true,
    });

    await expect(notificationService.getSubscription(ADDRESS)).resolves.toEqual(
      {
        state: 'present',
        preferences: {
          messages: false,
          voiPayments: true,
          blockRewards: false,
          arc200Transfers: false,
          arc72Transfers: true,
          outgoingConfirmations: false,
          priceAlerts: true,
          minVoiAmount: 100,
          minArc200Amount: 200,
          priceAlertThreshold: 9,
        },
      }
    );
  });

  it('returns absent when the account has no row', async () => {
    await expect(notificationService.getSubscription(ADDRESS)).resolves.toEqual(
      { state: 'absent' }
    );
  });

  it('returns error when the read errors', async () => {
    seedRow(ADDRESS);
    mockDb.selectError = { message: 'boom' };

    await expect(notificationService.getSubscription(ADDRESS)).resolves.toEqual(
      { state: 'error' }
    );
  });

  it('returns error for an invalid address or no device id', async () => {
    await expect(notificationService.getSubscription('ADDR1')).resolves.toEqual(
      { state: 'error' }
    );
    service.deviceId = null;
    await expect(notificationService.getSubscription(ADDRESS)).resolves.toEqual(
      { state: 'error' }
    );
  });
});

describe('hasAnyNotificationOn', () => {
  const allOff: NotificationPreferences = {
    ...KEEP,
    messages: false,
    voiPayments: false,
    blockRewards: false,
    arc200Transfers: false,
    arc72Transfers: false,
    outgoingConfirmations: false,
    priceAlerts: false,
  };

  it('is false when every flag is off, whatever the thresholds', () => {
    expect(hasAnyNotificationOn(allOff)).toBe(false);
  });

  it.each([
    'messages',
    'voiPayments',
    'blockRewards',
    'arc200Transfers',
    'arc72Transfers',
    'outgoingConfirmations',
    'priceAlerts',
  ] as const)('is true when only %s is on', (flag) => {
    expect(hasAnyNotificationOn({ ...allOff, [flag]: true })).toBe(true);
  });
});
