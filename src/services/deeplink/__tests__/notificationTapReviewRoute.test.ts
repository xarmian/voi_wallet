jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * A notification tap that arrives while a link's request is open (a review
 * route in the root stack) waits for the person to leave it, then goes where
 * it always went, once. It never puts Main over the request.
 */

import type { NavigationContainerRef } from '@react-navigation/native';

jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({ pair: jest.fn() }) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Client: { getInstance: jest.fn() },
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

import { DeepLinkService } from '../index';
import { notificationService } from '@/services/notifications';
import { RequestQueue } from '@/services/walletconnect/requestQueue';

const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

describe('a notification tap while a review route is open', () => {
  let service: DeepLinkService;
  let names: string[];
  const stateListeners = new Set<() => void>();
  const nav = {
    isReady: jest.fn(() => true),
    navigate: jest.fn(),
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn(),
    getRootState: () => ({
      key: 'root-stack',
      index: names.length - 1,
      routes: names.map((name, i) => ({ key: `${name}-${i}`, name })),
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

  beforeEach(() => {
    names = ['Main'];
    stateListeners.clear();
    nav.navigate.mockReset();
    nav.dispatch.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(RequestQueue, 'getInstance').mockReturnValue({
      getSnapshot: () => ({ head: null, result: null }),
      subscribe: () => () => {},
    } as unknown as RequestQueue);
    service = new DeepLinkService();
    service.setNavigationRef(nav as unknown as NavigationContainerRef<any>);
    service.setUnlockState(true);
  });

  afterEach(() => {
    service.cleanup();
    jest.restoreAllMocks();
  });

  it('waits for the request to close, then goes home exactly once', async () => {
    (service as any).setupNotificationHandler();
    const tap = jest
      .mocked(notificationService.setNotificationTapHandler)
      .mock.calls.slice(-1)[0][0] as (
      data: unknown,
      id?: string
    ) => Promise<void>;

    names = ['Main', 'KeyregConfirm'];
    await tap({ type: 'payment' }, 'n-1');
    await flush();
    expect(nav.navigate).not.toHaveBeenCalled();

    names = ['Main'];
    emitState();
    await flush();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
      params: { screen: 'HomeMain' },
    });

    emitState();
    await flush();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
  });
});
