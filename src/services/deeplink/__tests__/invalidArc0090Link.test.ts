jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { Alert } from 'react-native';
import algosdk from 'algosdk';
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
    getInstance: () => ({ cancelPairing: () => {} }),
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

jest.mock('@/utils/arc0090Uri', () => {
  const actual = jest.requireActual('@/utils/arc0090Uri');
  return {
    ...actual,
    getArc0090UriType: (uri: string) =>
      uri === 'algorand://SENTINELTYPE' ? null : actual.getArc0090UriType(uri),
  };
});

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

describe('invalid ARC-0090 links', () => {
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
    ['parse failure', `voi://${'A'.repeat(56)}?amount=1000`],
    ['unknown type', 'algorand://SENTINELTYPE'],
    ['not an ARC-0090 shape', 'voi:ABC'],
  ])(
    'shows one Invalid Link alert for %s without navigating',
    async (_name, uri) => {
      expect(await service.testDeepLink(uri)).toBe(false);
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

  it('navigates for a valid payment without an Invalid Link alert', async () => {
    const address = algosdk.generateAccount().addr.toString();

    expect(await service.testDeepLink(`voi://${address}?amount=1`)).toBe(true);
    expect(alert).not.toHaveBeenCalled();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    // Main has no tab state yet: the Home stack is created with HomeMain
    // beneath Send.
    expect(nav.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
      params: {
        state: {
          routes: [
            { name: 'HomeMain' },
            {
              name: 'Send',
              params: {
                recipient: address,
                amount: '1',
                networkId: 'voi-mainnet',
                paymentRequest: true,
              },
            },
          ],
        },
      },
    });
    expect(nav.dispatch).not.toHaveBeenCalled();
  });
});
