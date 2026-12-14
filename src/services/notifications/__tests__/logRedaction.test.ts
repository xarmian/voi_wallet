/**
 * Notification logs carry no payload: a notification's data (sender and
 * receiver addresses, txid, amount) and its title/body text stay out of the
 * device log, and an account address is logged only in its redacted form. The
 * handlers still receive the full data; only the log text is constrained.
 */

import algosdk from 'algosdk';

const DEVICE_ID = 'test-device-id';

type Listener = (event: unknown) => void;
const mockListeners: { received: Listener | null; response: Listener | null } =
  {
    received: null,
    response: null,
  };

const mockSupabaseClient = {
  schema: () => ({
    from: () => ({
      upsert: async () => ({ error: null }),
      delete: () => {
        const query = {
          eq: () => query,
          then: <T>(onfulfilled: (value: { error: null }) => T) =>
            Promise.resolve({ error: null }).then(onfulfilled),
        };
        return query;
      },
    }),
  }),
};

jest.mock('../../supabase', () => ({
  getSupabaseClient: () => mockSupabaseClient,
  isSupabaseConfigured: () => true,
  setDeviceId: jest.fn(),
}));

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: (listener: Listener) => {
    mockListeners.received = listener;
    return { remove: jest.fn() };
  },
  addNotificationResponseReceivedListener: (listener: Listener) => {
    mockListeners.response = listener;
    return { remove: jest.fn() };
  },
  getLastNotificationResponseAsync: jest.fn(async () => null),
  clearLastNotificationResponse: jest.fn(),
  dismissAllNotificationsAsync: jest.fn(async () => {}),
  setBadgeCountAsync: jest.fn(async () => true),
  AndroidImportance: { HIGH: 4, DEFAULT: 3 },
}));

jest.mock('expo-device', () => ({ isDevice: true }));

const mockToastShow = jest.fn();
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: {
    show: (options: unknown) => mockToastShow(options),
    hide: jest.fn(),
  },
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

import { notificationService } from '../index';
import { redactAddress } from '@/utils/logRedaction';

const SENDER = algosdk.encodeAddress(new Uint8Array(32).fill(7));
const RECEIVER = algosdk.encodeAddress(new Uint8Array(32).fill(9));
const TX_ID = 'TXIDQ6Z5KXLW3MBFNYV2HJ4ARGD7SECU5OP6IT3WKZLQXHVNAB2C';
const AMOUNT = 4821.5379;
const TITLE = 'Received 4821.5379 VOI';
const BODY = `From ${SENDER}`;

const PAYLOAD = {
  type: 'payment',
  txId: TX_ID,
  sender: SENDER,
  receiver: RECEIVER,
  amount: AMOUNT,
  round: 123,
};

const SENSITIVE = [SENDER, RECEIVER, TX_ID, String(AMOUNT), TITLE, BODY];

const notification = (
  identifier: string,
  content: { title?: string; body?: string; data: Record<string, unknown> }
) => ({ request: { identifier, content } });

const allConsoleOutput = (spies: jest.SpyInstance[]): string =>
  spies.map((spy) => JSON.stringify(spy.mock.calls)).join('\n');

const expectNoSensitive = (logged: string) => {
  for (const value of SENSITIVE) {
    expect({ value, leaked: logged.includes(value) }).toEqual({
      value,
      leaked: false,
    });
  }
};

let spies: jest.SpyInstance[];

beforeEach(async () => {
  mockToastShow.mockClear();
  notificationService.cleanup();
  notificationService.clearPendingNotificationTap();
  (
    notificationService as unknown as { onNotificationTap: unknown }
  ).onNotificationTap = null;
  spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
    jest.spyOn(console, level).mockImplementation(() => {})
  );
  await notificationService.initialize();
});

afterEach(() => {
  notificationService.cleanup();
  jest.restoreAllMocks();
});

describe('notification tap logging', () => {
  it('logs no address, txid or amount from a tapped notification, and the handler gets the full data', () => {
    const handler = jest.fn();
    notificationService.setNotificationTapHandler(handler);

    mockListeners.response!({
      notification: notification('notif-1', { data: { ...PAYLOAD } }),
    });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(PAYLOAD, 'notif-1');
    expectNoSensitive(allConsoleOutput(spies));
  });

  it('logs none of a tap payload queued before the handler is set, and still delivers it', () => {
    mockListeners.response!({
      notification: notification('notif-2', { data: { ...PAYLOAD } }),
    });
    const handler = jest.fn();
    notificationService.setNotificationTapHandler(handler);

    expect(handler).toHaveBeenCalledWith(PAYLOAD, 'notif-2');
    expectNoSensitive(allConsoleOutput(spies));
  });
});

describe('foreground notification logging', () => {
  it('logs nothing from the data, title or body, and still shows the toast', () => {
    const handler = jest.fn();
    notificationService.setNotificationTapHandler(handler);

    mockListeners.received!(
      notification('notif-3', { title: TITLE, body: BODY, data: PAYLOAD })
    );

    expectNoSensitive(allConsoleOutput(spies));
    expect(mockToastShow).toHaveBeenCalledTimes(1);
    const toast = mockToastShow.mock.calls[0][0] as {
      type: string;
      text1: string;
      text2?: string;
      onPress: () => void;
    };
    expect(toast).toMatchObject({ type: 'info', text1: TITLE, text2: BODY });
    toast.onPress();
    expect(handler).toHaveBeenCalledWith(PAYLOAD);
  });
});

describe('account subscription logging', () => {
  it.each([
    ['subscribeAccount', () => notificationService.subscribeAccount(RECEIVER)],
    [
      'unsubscribeAccount',
      () => notificationService.unsubscribeAccount(RECEIVER),
    ],
    [
      'disableAccount',
      () =>
        notificationService.disableAccount(RECEIVER, {
          messages: true,
          voiPayments: true,
          blockRewards: false,
          arc200Transfers: true,
          arc72Transfers: true,
          outgoingConfirmations: true,
          priceAlerts: false,
          minVoiAmount: 0,
          minArc200Amount: 0,
          priceAlertThreshold: 5,
        }),
    ],
  ] as const)(
    '%s logs the redacted address, never the full one',
    async (_name, run) => {
      await expect(run()).resolves.toBe(true);
      const logged = allConsoleOutput(spies);
      expect(logged).not.toContain(RECEIVER);
      expect(logged).toContain(redactAddress(RECEIVER));
      expect(redactAddress(RECEIVER)).toBe(
        `${RECEIVER.slice(0, 6)}…[redacted]`
      );
    }
  );
});

it('recognizes a group push in logs without including its payload', () => {
  mockListeners.response!({
    notification: notification('group-tap', {
      data: { ...PAYLOAD, type: 'group', eventType: 'group_activity' },
    }),
  });
  const logged = allConsoleOutput(spies);
  expect(logged).toContain('group');
  expectNoSensitive(logged);
});
