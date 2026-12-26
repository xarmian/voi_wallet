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
import { addOpenSheet } from '@/utils/openSheets';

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

const PAIRING =
  'wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303';

describe('wake links', () => {
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNavRef>;
  let alert: jest.SpyInstance;
  const closeSheet = jest.fn();
  let sheetClosed: () => void;

  beforeEach(() => {
    closeSheet.mockClear();
    sheetClosed = addOpenSheet(closeSheet);
    mockUrlListeners.length = 0;
    mockWcService.pair.mockClear();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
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
    sheetClosed();
    service.cleanup();
    jest.restoreAllMocks();
  });

  it.each([
    'wc:',
    'wc://',
    'wc:abc@2/wc?requestId=1&sessionTopic=t',
    'wc:abc@2?requestId=1&sessionTopic=t',
    'voi://wc',
    'voi://wc?requestId=1&sessionTopic=t',
    'https://www.getvoi.app/wc?requestId=1&sessionTopic=t',
  ])('%s wakes the app: no alert, no navigation, no pairing', async (url) => {
    expect(await service.testDeepLink(url)).toBe(true);
    // The request it wakes the wallet for draws behind an open sheet.
    expect(closeSheet).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(nav.dispatch).not.toHaveBeenCalled();
    expect(mockWcService.pair).not.toHaveBeenCalled();
  });

  it.each([
    ['voi://wc?uri=', 'voi://wc?uri=' + encodeURIComponent(PAIRING)],
    [
      'voi://connect?wc_uri=',
      'voi://connect?wc_uri=' + encodeURIComponent(PAIRING),
    ],
  ])('%s pairs once with the decoded pairing uri', async (_name, url) => {
    expect(await service.testDeepLink(url)).toBe(true);
    expect(mockWcService.pair).toHaveBeenCalledTimes(1);
    expect(mockWcService.pair).toHaveBeenCalledWith(PAIRING);
    expect(closeSheet).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('shows one Invalid Link alert for a voi://wc uri that is not a wc uri', async () => {
    expect(await service.testDeepLink('voi://wc?uri=notwc')).toBe(false);
    expect(closeSheet).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'Invalid Link',
      'This link could not be read. It may be incomplete or damaged.',
      expect.any(Array)
    );
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(nav.dispatch).not.toHaveBeenCalled();
    expect(mockWcService.pair).not.toHaveBeenCalled();
  });

  // Empty or malformed wake parameters are not a wake link: such a link takes
  // the path it took before wake links were accepted.
  it.each([
    'voi://wc?requestId=&sessionTopic=t',
    'voi://wc?requestId=1&sessionTopic=',
    'voi://wc?requestId=abc&sessionTopic=t',
    'voi://wc?requestId=1&sessionTopic=a/b',
    'voi://wc?requestId=1&sessionTopic=a%2Fb',
    'https://www.getvoi.app/wc?requestId=&sessionTopic=',
    'https://www.getvoi.app/wc?requestId=&sessionTopic=t',
    'https://www.getvoi.app/wc?requestId=1&sessionTopic=',
    'https://www.getvoi.app/wc?requestId=abc&sessionTopic=t',
    'https://www.getvoi.app/wc?requestId=1&sessionTopic=a/b',
    'https://www.getvoi.app/wc?requestId=1&sessionTopic=a%2Fb',
  ])('%s is not a wake link: one Invalid Link alert', async (url) => {
    expect(await service.testDeepLink(url)).toBe(false);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'Invalid Link',
      'This link could not be read. It may be incomplete or damaged.',
      expect.any(Array)
    );
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(mockWcService.pair).not.toHaveBeenCalled();
  });

  it.each([
    'wc:abc@2/wc?requestId=&sessionTopic=t',
    'wc:abc@2/wc?requestId=1&sessionTopic=',
    'wc:abc@2/wc?requestId=abc&sessionTopic=t',
    'wc:abc@2/wc?requestId=1&sessionTopic=a%2Fb',
    'wc:abc@2?requestId=&sessionTopic=t',
    'wc:abc@2?requestId=1&sessionTopic=a/b',
  ])('%s is not a wake link: the pairing error', async (url) => {
    expect(await service.testDeepLink(url)).toBe(false);
    expect(alert).not.toHaveBeenCalled();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('WalletConnectError', {
      error: expect.any(String),
    });
    expect(mockWcService.pair).not.toHaveBeenCalled();
  });

  it('routes a malformed wc uri inside voi://wc to the pairing error, as voi://connect does', async () => {
    const url = 'voi://wc?uri=' + encodeURIComponent('wc:garbage');
    expect(await service.testDeepLink(url)).toBe(false);
    expect(alert).not.toHaveBeenCalled();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('WalletConnectError', {
      error: expect.any(String),
    });
    expect(mockWcService.pair).not.toHaveBeenCalled();
  });
});
