jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * An alert about a refused link can lose its OK press: Android recreates the
 * activity and the restored dialog has no listener, or another alert replaces
 * it. Links and notification taps after it must still be handled. Here
 * Alert.alert never presses OK unless a test does.
 */

import { Alert } from 'react-native';
import type { NavigationContainerRef } from '@react-navigation/native';

type UrlListener = (event: { url: string }) => void;

const mockUrlSubscription = { remove: jest.fn() };
const mockUrlListeners: UrlListener[] = [];
const mockLinking = {
  getInitialURL: jest.fn(async (): Promise<string | null> => null),
  addEventListener: jest.fn((type: string, listener: UrlListener) => {
    if (type === 'url') mockUrlListeners.push(listener);
    return mockUrlSubscription;
  }),
};

// Real react-native (expo-constants etc. need its native-module shims), with
// only Linking swapped for the mock.
jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');
  Object.defineProperty(RN, 'Linking', {
    configurable: true,
    get: () => mockLinking,
  });
  return RN;
});

jest.mock('@react-navigation/native', () => ({
  CommonActions: jest.requireActual('@react-navigation/native').CommonActions,
  StackActions: jest.requireActual('@react-navigation/native').StackActions,
}));

const mockWcService = { pair: jest.fn(async (_uri: string) => {}) };
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => mockWcService },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ cancelPairing: () => {} }),
  },
}));

type TapHandler = (data: any, notificationId?: string) => unknown;
let mockTapHandler: TapHandler | null = null;
jest.mock('@/services/notifications', () => ({
  notificationService: {
    setNotificationTapHandler: (handler: TapHandler) => {
      mockTapHandler = handler;
    },
  },
}));

jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({ wallet: null, setActiveAccount: jest.fn() }),
  },
}));
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({
      currentNetwork: 'voi-mainnet',
      switchNetwork: jest.fn(async () => {}),
    }),
  },
}));

import { DeepLinkService } from '../index';

const makeNavRef = () => {
  const ref = {
    isReady: () => true,
    navigate: jest.fn(),
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn(),
    getRootState: () => ({ index: 0, routes: [{ key: 'main', name: 'Main' }] }),
    addListener: () => () => {},
  };
  return {
    ref: ref as unknown as NavigationContainerRef<any>,
    navigate: ref.navigate,
  };
};

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
const PAYMENT = `voi://${PAYEE}?amount=1`;
// Two links that are refused with different alerts.
const INVALID = 'voi://connect';
const UNSUPPORTED = `algorand://net:testnet/${PAYEE}?amount=1`;

describe('a link alert that is never answered', () => {
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNavRef>;
  let alert: jest.SpyInstance;

  const openLink = (url: string) =>
    mockUrlListeners.forEach((listener) => listener({ url }));
  const alertTitles = () => alert.mock.calls.map(([title]) => title);
  const pressOk = (index: number) => alert.mock.calls[index][2][0].onPress();
  const expectSendOpened = () => {
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
      params: {
        state: {
          routes: [
            { name: 'HomeMain' },
            {
              name: 'Send',
              params: expect.objectContaining({ recipient: PAYEE }),
            },
          ],
        },
      },
    });
  };

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockUrlListeners.length = 0;
    mockTapHandler = null;
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    service = new DeepLinkService();
    nav = makeNavRef();
    service.setNavigationRef(nav.ref);
    await service.initialize();
    service.setUnlockState(true);
  });

  afterEach(() => {
    service.cleanup();
    jest.restoreAllMocks();
  });

  it('does not stop the next refused link from raising its own alert', async () => {
    openLink(INVALID);
    await flush();
    expect(alertTitles()).toEqual(['Invalid Link']);

    openLink(UNSUPPORTED);
    await flush();
    expect(alertTitles()).toEqual(['Invalid Link', 'Unsupported Network']);
  });

  it('does not stop the next payment link from opening Send', async () => {
    openLink(INVALID);
    await flush();
    expect(alertTitles()).toEqual(['Invalid Link']);

    openLink(PAYMENT);
    await flush();
    expectSendOpened();
  });

  it('raises both alerts, in order, for two refused links in the same tick', async () => {
    openLink(INVALID);
    openLink(UNSUPPORTED);
    await flush();
    expect(alertTitles()).toEqual(['Invalid Link', 'Unsupported Network']);
  });

  it('does not stop the next notification tap from routing', async () => {
    openLink(INVALID);
    await flush();
    expect(alertTitles()).toEqual(['Invalid Link']);

    void mockTapHandler!({ type: 'payment' }, 'notif-1');
    await flush();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
      params: { screen: 'HomeMain' },
    });
  });

  it('keeps the scan that raised it pending until OK is pressed', async () => {
    const settled = jest.fn();
    const scan = service.testDeepLink(INVALID).then(settled);
    await flush();
    expect(alertTitles()).toEqual(['Invalid Link']);
    expect(settled).not.toHaveBeenCalled();

    pressOk(0);
    await scan;
    expect(settled).toHaveBeenCalledWith(false);
  });

  it('does not hold a later scan, which waits only for its own alert', async () => {
    openLink(INVALID);
    await flush();
    expect(alertTitles()).toEqual(['Invalid Link']);

    expect(await service.testDeepLink(PAYMENT)).toBe(true);
    expectSendOpened();

    const settled = jest.fn();
    const scan = service.testDeepLink(UNSUPPORTED).then(settled);
    await flush();
    expect(alertTitles()).toEqual(['Invalid Link', 'Unsupported Network']);
    expect(settled).not.toHaveBeenCalled();

    pressOk(1);
    await scan;
    expect(settled).toHaveBeenCalledWith(false);
  });
});
