jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * A notification tap that would land on or over an open review is dropped
 * with a toast; it is never held and replayed later. A review blocks a tap
 * when it is in the root stack, on the focused path inside a root route, or
 * anywhere in the tab the tap goes into (Home for payment-like taps, Friends
 * for a message tap). A review in another tab that isn't focused does not
 * block. A tap still waits while the WalletConnect review host is showing,
 * and is checked again once the host is idle.
 */

import type { NavigationContainerRef } from '@react-navigation/native';

jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({ pair: jest.fn() }) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ cancelPairing: () => {} }),
  },
}));
jest.mock('@/services/notifications', () => ({
  notificationService: { setNotificationTapHandler: jest.fn() },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: null }) },
}));
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: { getState: () => ({ currentNetwork: 'voi-mainnet' }) },
}));
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));

import Toast from 'react-native-toast-message';
import { DeepLinkService } from '../index';
import { notificationService } from '@/services/notifications';
import { RequestQueue } from '@/services/walletconnect/requestQueue';

const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

const DROPPED_TOAST = {
  type: 'info',
  text1: 'Request open',
  text2: 'Finish or close the open request first.',
};

const HOME = { screen: 'Home', params: { screen: 'HomeMain' } };

const TABS = ['Home', 'Friends', 'NFTs', 'Discover', 'Settings'];

type Route = { key: string; name: string; state?: TabState };
type TabState = { index: number; routes: Route[] };

/** A stack's state with its last route focused. */
const stack = (prefix: string, names: string[]): TabState => ({
  index: names.length - 1,
  routes: names.map((name, i) => ({ key: `${prefix}/${name}-${i}`, name })),
});

/** Main with `focused` the focused tab, and the given tabs' stacks. */
const mainWith = (
  focused: string,
  stacks: Record<string, string[]>
): Route => ({
  key: 'Main-0',
  name: 'Main',
  state: {
    index: TABS.indexOf(focused),
    routes: TABS.map((tab, i) => ({
      key: `${tab}-${i}`,
      name: tab,
      ...(stacks[tab] ? { state: stack(tab, stacks[tab]) } : {}),
    })),
  },
});

describe('a notification tap while a review is open', () => {
  let service: DeepLinkService;
  // The root stack: a route name, or a built route.
  let root: (string | Route)[];
  let snapshot: { head: unknown; result: unknown };
  const queueListeners = new Set<() => void>();
  const stateListeners = new Set<() => void>();
  const nav = {
    isReady: jest.fn(() => true),
    navigate: jest.fn(),
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn(),
    getRootState: () => ({
      key: 'root-stack',
      index: root.length - 1,
      routes: root.map((entry, i) =>
        typeof entry === 'string'
          ? { key: `${entry}-${i}`, name: entry }
          : entry
      ),
    }),
    addListener: jest.fn((type: string, cb: () => void) => {
      if (type !== 'state') return () => {};
      stateListeners.add(cb);
      return () => {
        stateListeners.delete(cb);
      };
    }),
  };
  const emitState = () => stateListeners.forEach((cb) => cb());
  const emitQueue = () => queueListeners.forEach((cb) => cb());

  beforeEach(() => {
    root = ['Main'];
    snapshot = { head: null, result: null };
    queueListeners.clear();
    stateListeners.clear();
    nav.navigate.mockReset();
    nav.dispatch.mockReset();
    jest.mocked(Toast.show).mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(RequestQueue, 'getInstance').mockReturnValue({
      getSnapshot: () => snapshot,
      subscribe: (cb: () => void) => {
        queueListeners.add(cb);
        return () => {
          queueListeners.delete(cb);
        };
      },
    } as unknown as RequestQueue);
    service = new DeepLinkService();
    service.setNavigationRef(nav as unknown as NavigationContainerRef<any>);
    service.setUnlockState(true);
  });

  afterEach(() => {
    service.cleanup();
    jest.restoreAllMocks();
  });

  /** The tap handler the service registers. */
  const tapHandler = () => {
    (service as any).setupNotificationHandler();
    return jest
      .mocked(notificationService.setNotificationTapHandler)
      .mock.calls.slice(-1)[0][0] as (
      data: unknown,
      id?: string
    ) => Promise<void>;
  };

  const expectDropped = () => {
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(nav.dispatch).not.toHaveBeenCalled();
    expect(Toast.show).toHaveBeenCalledTimes(1);
    expect(Toast.show).toHaveBeenCalledWith(DROPPED_TOAST);
  };

  it('with a review in the root stack, a payment tap is dropped and not replayed when it closes', async () => {
    const tap = tapHandler();

    root = ['Main', 'KeyregConfirm'];
    await tap({ type: 'payment' }, 'n-1');
    await flush();
    expectDropped();

    root = ['Main'];
    emitState();
    emitQueue();
    await flush();
    expectDropped();
  });

  it("with a review in Home's stack while Settings is focused, a payment tap is dropped", async () => {
    const tap = tapHandler();

    root = [
      mainWith('Settings', {
        Home: ['HomeMain', 'Swap', 'UniversalTransactionSigning'],
        Settings: ['SettingsMain'],
      }),
    ];
    await tap({ type: 'payment' }, 'n-2');
    await flush();
    expectDropped();

    root = [mainWith('Settings', { Home: ['HomeMain'] })];
    emitState();
    await flush();
    expectDropped();
  });

  it('with a review in Home while Friends is focused, a message tap opens the inbox', async () => {
    jest.useFakeTimers();
    try {
      const tap = tapHandler();

      root = [
        mainWith('Friends', {
          Home: ['HomeMain', 'Send', 'TransactionConfirmation'],
          Friends: ['MessagesInbox'],
        }),
      ];
      await tap({ type: 'message', sender: 'SENDERADDRESS' }, 'n-3');
      await flush();
      expect(Toast.show).not.toHaveBeenCalled();
      expect(nav.navigate).toHaveBeenCalledTimes(1);
      // The Friends stack exists: the inbox is pushed onto it.
      expect(nav.navigate).toHaveBeenCalledWith('Main', {
        screen: 'Friends',
        params: { screen: 'MessagesInbox', initial: false },
      });

      jest.advanceTimersByTime(200);
      await flush();
      expect(nav.navigate).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('with Rekey open in Settings while Home is focused, a payment tap goes home once', async () => {
    const tap = tapHandler();

    root = [
      mainWith('Home', {
        Home: ['HomeMain'],
        Settings: ['SettingsMain', 'RekeyAccount'],
      }),
    ];
    await tap({ type: 'payment' }, 'n-4');
    await flush();
    expect(Toast.show).not.toHaveBeenCalled();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('Main', HOME);

    emitState();
    emitQueue();
    await flush();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
  });

  it('holds a group tap during WalletConnect review and respects a review in Friends', async () => {
    const tap = tapHandler();
    snapshot = { head: { ref: { id: 1 } }, result: null };
    await tap({ type: 'group' }, 'group');
    await flush();
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(Toast.show).not.toHaveBeenCalled();
    root = [
      mainWith('Settings', { Friends: ['MessagesInbox', 'KeyregConfirm'] }),
    ];
    snapshot = { head: null, result: null };
    emitQueue();
    await flush();
    expectDropped();
  });

  it('while the review host is showing a tap waits, then goes home once the queue is idle', async () => {
    const tap = tapHandler();
    // The service's own listeners; the wait adds none.
    const listening = stateListeners.size;

    snapshot = { head: { ref: { id: 1 } }, result: null };
    await tap({ type: 'payment' }, 'n-5');
    await flush();
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(Toast.show).not.toHaveBeenCalled();
    expect(stateListeners.size).toBe(listening);

    snapshot = { head: null, result: null };
    emitQueue();
    await flush();
    expect(Toast.show).not.toHaveBeenCalled();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('Main', HOME);

    emitQueue();
    await flush();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
  });

  it('a tap that waited for the review host is dropped if a review route is open once it is idle', async () => {
    const tap = tapHandler();

    snapshot = { head: { ref: { id: 1 } }, result: null };
    await tap({ type: 'payment' }, 'n-6');
    await flush();
    expect(nav.navigate).not.toHaveBeenCalled();

    root = ['Main', 'KeyregConfirm'];
    snapshot = { head: null, result: null };
    emitQueue();
    await flush();
    expectDropped();
  });
});
