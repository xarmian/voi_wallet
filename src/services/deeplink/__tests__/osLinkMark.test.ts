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
  WalletConnectV1Connections: { getInstance: jest.fn() },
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
import {
  arrivedByLink,
  bindProposalToLink,
  clearLinkMarks,
  noteSelfOpenedLink,
} from '@/services/walletconnect/returnToDapp';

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

const PAIRING_TOPIC =
  '7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9';
const PAIRING = `wc:${PAIRING_TOPIC}@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303`;
const REQUEST_LINK = 'wc:abc@2/wc?requestId=1&sessionTopic=sessiona';
const sessionRef = {
  version: 2 as const,
  kind: 'request' as const,
  topic: 'sessiona',
  id: 1,
};
const pairingRef = {
  version: 2 as const,
  kind: 'proposal' as const,
  topic: PAIRING_TOPIC,
  id: 1,
};

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('links the OS delivers are marked for the return to the dApp', () => {
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNavRef>;

  beforeEach(() => {
    clearLinkMarks();
    mockUrlListeners.length = 0;
    mockLinking.getInitialURL.mockResolvedValue(null);
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    service = new DeepLinkService();
    nav = makeNavRef();
    service.setNavigationRef(nav.ref);
    nav.becomeReady();
  });

  afterEach(() => {
    service.cleanup();
    jest.restoreAllMocks();
  });

  it('a request link from the url event marks its session', async () => {
    await service.initialize();
    expect(mockUrlListeners).toHaveLength(1);
    mockUrlListeners[0]({ url: REQUEST_LINK });
    await flush();
    expect(arrivedByLink(sessionRef)).toBe(true);
  });

  it('a pairing link from the url event marks its pairing', async () => {
    await service.initialize();
    mockUrlListeners[0]({
      url: `voi://wc?uri=${encodeURIComponent(PAIRING)}`,
    });
    await flush();
    // The mark carries over to the first proposal admitted on that pairing.
    bindProposalToLink(pairingRef);
    expect(arrivedByLink(pairingRef)).toBe(true);
  });

  it('the launch link marks its session', async () => {
    mockLinking.getInitialURL.mockResolvedValue(REQUEST_LINK);
    await service.initialize();
    await flush();
    expect(arrivedByLink(sessionRef)).toBe(true);
  });

  it('a request link marks only the request it names', async () => {
    await service.initialize();
    mockUrlListeners[0]({ url: REQUEST_LINK });
    await flush();
    expect(arrivedByLink({ ...sessionRef, id: 2 })).toBe(false);
  });

  it('a link the wallet opened itself, handed back by the OS, marks nothing', async () => {
    await service.initialize();
    const pairingLink = `voi://wc?uri=${encodeURIComponent(PAIRING)}`;
    noteSelfOpenedLink(REQUEST_LINK);
    noteSelfOpenedLink(pairingLink);
    mockUrlListeners[0]({ url: REQUEST_LINK });
    mockUrlListeners[0]({ url: pairingLink });
    await flush();
    bindProposalToLink(pairingRef);
    expect(arrivedByLink(sessionRef)).toBe(false);
    expect(arrivedByLink(pairingRef)).toBe(false);
  });

  it('a different link than the one the wallet opened still marks', async () => {
    await service.initialize();
    noteSelfOpenedLink('wc:abc@2/wc?requestId=2&sessionTopic=sessiona');
    mockUrlListeners[0]({ url: REQUEST_LINK });
    await flush();
    expect(arrivedByLink(sessionRef)).toBe(true);
  });

  it('a scanned (testDeepLink) link marks nothing', async () => {
    await service.testDeepLink(PAIRING);
    await service.testDeepLink(REQUEST_LINK);
    bindProposalToLink(pairingRef);
    expect(arrivedByLink(pairingRef)).toBe(false);
    expect(arrivedByLink(sessionRef)).toBe(false);
  });
});
