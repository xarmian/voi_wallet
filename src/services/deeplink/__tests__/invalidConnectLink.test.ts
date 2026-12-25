jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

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
  StackActions: {
    replace: (name: string, params?: object) => ({
      type: 'REPLACE',
      payload: { name, params },
    }),
  },
}));

const mockWcService = { pair: jest.fn(async (_uri: string) => {}) };
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => mockWcService },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ getPairing: () => null, cancelPairing: () => {} }),
  },
}));

jest.mock('@/services/notifications', () => ({
  notificationService: { setNotificationTapHandler: jest.fn() },
}));

jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({ wallet: null, setActiveAccount: jest.fn() }),
  },
}));
const mockSwitchNetwork = jest.fn(async () => {});
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({
      currentNetwork: 'voi-mainnet',
      switchNetwork: mockSwitchNetwork,
    }),
  },
}));
jest.mock('@/services/network/config', () => ({
  ...jest.requireActual('@/services/network/config'),
  getNetworkConfig: (networkId: string) => ({
    name: networkId === 'algorand-mainnet' ? 'Algorand' : 'Voi',
  }),
}));

import { DeepLinkService } from '../index';

const makeNavRef = () => {
  let ready = false;
  const listeners: Record<string, Set<() => void>> = {
    ready: new Set(),
    state: new Set(),
  };
  const ref = {
    isReady: jest.fn(() => ready),
    navigate: jest.fn(),
    getRootState: () => ({ index: 0, routes: [{ key: 'main', name: 'Main' }] }),
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn(),
    addListener: jest.fn((type: string, cb: () => void) => {
      listeners[type].add(cb);
      return () => listeners[type].delete(cb);
    }),
  };
  return {
    ref: ref as unknown as NavigationContainerRef<any>,
    navigate: ref.navigate,
    dispatch: ref.dispatch,
    listenerCount: () => listeners.ready.size + listeners.state.size,
    /** What BaseNavigationContainer does when its navigator mounts. */
    becomeReady: () => {
      ready = true;
      listeners.ready.forEach((cb) => cb());
    },
  };
};

describe('invalid connect links', () => {
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNavRef>;
  let alert: jest.SpyInstance;

  beforeEach(() => {
    mockUrlListeners.length = 0;
    service = new DeepLinkService();
    nav = makeNavRef();
    service.setNavigationRef(nav.ref);
    nav.becomeReady();
    alert = jest
      .spyOn(Alert, 'alert')
      .mockImplementation((_title, _message, buttons) =>
        buttons?.[0]?.onPress?.()
      );
  });

  afterEach(() => {
    service.cleanup();
    jest.restoreAllMocks();
  });

  it.each([
    ['missing wc_uri', 'voi://connect'],
    [
      'non-wc wc_uri',
      'voi://connect?wc_uri=' + encodeURIComponent('https://example.com'),
    ],
    [
      'unknown action',
      'voi://Connect?wc_uri=' +
        encodeURIComponent('wc:abc@2?relay-protocol=irn&symKey=00'),
    ],
    ['missing universal uri', 'https://www.getvoi.app/wc'],
    [
      'non-wc universal uri',
      'https://www.getvoi.app/wc?uri=' + encodeURIComponent('notwc'),
    ],
  ])(
    'shows one Invalid Link alert for %s without navigating',
    async (_name, url) => {
      expect(await service.testDeepLink(url)).toBe(false);
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith(
        'Invalid Link',
        'This link could not be read. It may be incomplete or damaged.',
        expect.any(Array)
      );
      expect(nav.navigate).not.toHaveBeenCalled();
      expect(nav.dispatch).not.toHaveBeenCalled();
    }
  );

  it('routes a malformed wc URI to the pairing error without an Invalid Link alert', async () => {
    const url = 'voi://connect?wc_uri=' + encodeURIComponent('wc:garbage');
    expect(await service.testDeepLink(url)).toBe(false);
    expect(alert).not.toHaveBeenCalled();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('WalletConnectError', {
      error: expect.any(String),
    });
    expect(nav.dispatch).not.toHaveBeenCalled();
  });
});
