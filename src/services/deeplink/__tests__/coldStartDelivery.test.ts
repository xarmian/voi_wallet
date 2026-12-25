jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * Wiring tests for cold-start route delivery (DR-10 / TASK-381).
 *
 * Under UIScene the initial URL / launch notification can reach JS before the
 * NavigationContainer has mounted a navigator. The old navigateToRoute waited
 * 100 ms and then dropped the route. These specs drive the REAL DeepLinkService
 * with `react-native` Linking mocked and a fake navigation container ref, and
 * assert that each cold-start route reaches `deliver()` and is routed once the
 * container signals ready, even well after 100 ms. Parsing and WalletConnect
 * handling are the real (unchanged) code; only their leaves are mocked.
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
  StackActions: {
    replace: (name: string, params?: object) => ({
      type: 'REPLACE',
      payload: { name, params },
    }),
    push: (name: string, params?: object) => ({
      type: 'PUSH',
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
let mockCurrentNetwork = 'voi-mainnet';
const mockSwitchNetwork = jest.fn(async () => {});
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({
      currentNetwork: mockCurrentNetwork,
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

// Spy on deliver() while keeping the real queue behaviour.
const mockDeliverCalls: string[] = [];
jest.mock('../pendingRoute', () => {
  const actual = jest.requireActual('../pendingRoute');
  return {
    ...actual,
    createPendingRouteQueue: (deps: any) => {
      const queue = actual.createPendingRouteQueue(deps);
      return {
        ...queue,
        deliver: (key: string, run: () => unknown) => {
          mockDeliverCalls.push(key);
          return queue.deliver(key, run);
        },
      };
    },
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
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn(),
    getRootState: () => ({ index: 0, routes: [{ key: 'main', name: 'Main' }] }),
    addListener: jest.fn((type: string, cb: () => void) => {
      listeners[type].add(cb);
      return () => listeners[type].delete(cb);
    }),
  };
  return {
    ref: ref as unknown as NavigationContainerRef<any>,
    navigate: ref.navigate,
    listenerCount: () => listeners.ready.size + listeners.state.size,
    /** What BaseNavigationContainer does when its navigator mounts. */
    becomeReady: () => {
      ready = true;
      listeners.ready.forEach((cb) => cb());
    },
  };
};

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/**
 * The params a link into Home navigates Main with when Main has no tab state
 * yet (these mocks' root): the Home stack is created with HomeMain beneath
 * the link's screen.
 */
const homeStackWith = (screen: string, params: object) => ({
  screen: 'Home',
  params: {
    state: { routes: [{ name: 'HomeMain' }, { name: screen, params }] },
  },
});

const ADDRESS = 'VOIADDRESS';
const WC_URI =
  'wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303';

describe('DeepLinkService cold-start delivery (TASK-381)', () => {
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNavRef>;

  beforeEach(() => {
    mockCurrentNetwork = 'voi-mainnet';
    jest.useFakeTimers();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockDeliverCalls.length = 0;
    mockUrlListeners.length = 0;
    mockTapHandler = null;
    mockLinking.getInitialURL.mockResolvedValue(null);
    service = new DeepLinkService();
    nav = makeNavRef();
    service.setNavigationRef(nav.ref);
  });

  afterEach(() => {
    service.cleanup();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** Cold start: init, then readiness arrives well past the old 100 ms. */
  const coldStartThenReady = async () => {
    await service.initialize();
    await jest.advanceTimersByTimeAsync(1_500);
    expect(nav.navigate).not.toHaveBeenCalled();
    nav.becomeReady();
    await flush();
  };

  it('a cold voi:// link is queued and routed once navigation is ready', async () => {
    const url = `voi://send?to=${ADDRESS}&amount=5`;
    mockLinking.getInitialURL.mockResolvedValue(url);

    await coldStartThenReady();

    expect(mockDeliverCalls).toEqual([`url:${url}`]);
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith(
      'Main',
      homeStackWith('Send', {
        recipient: ADDRESS,
        amount: '5',
        note: undefined,
        networkId: 'voi-mainnet',
        paymentRequest: true,
      })
    );
  });

  it('a cold wc: pairing URI is queued and paired once navigation is ready', async () => {
    mockLinking.getInitialURL.mockResolvedValue(WC_URI);

    await service.initialize();
    await jest.advanceTimersByTimeAsync(1_500);
    expect(mockWcService.pair).not.toHaveBeenCalled();
    nav.becomeReady();
    await flush();

    expect(mockDeliverCalls).toEqual([`url:${WC_URI}`]);
    expect(mockWcService.pair).toHaveBeenCalledTimes(1);
    expect(mockWcService.pair).toHaveBeenCalledWith(WC_URI);
  });

  it('a cold https://www.getvoi.app/wc universal link is queued and paired once navigation is ready', async () => {
    const url = `https://www.getvoi.app/wc?uri=${encodeURIComponent(WC_URI)}`;
    mockLinking.getInitialURL.mockResolvedValue(url);

    await service.initialize();
    await jest.advanceTimersByTimeAsync(1_500);
    expect(mockWcService.pair).not.toHaveBeenCalled();
    nav.becomeReady();
    await flush();

    expect(mockDeliverCalls).toEqual([`url:${url}`]);
    expect(mockWcService.pair).toHaveBeenCalledWith(WC_URI);
  });

  it('getInitialURL and the first url event for the same URL route once', async () => {
    const url = `voi://send?to=${ADDRESS}&amount=5`;
    // The 'url' event fires while getInitialURL is still pending (UIScene can
    // deliver the launch URL both ways). The listener must already be
    // attached, and the duplicate must not route twice.
    mockLinking.getInitialURL.mockImplementation(async () => {
      mockUrlListeners.forEach((listener) => listener({ url }));
      return url;
    });

    await coldStartThenReady();

    expect(mockDeliverCalls).toEqual([`url:${url}`, `url:${url}`]);
    expect(nav.navigate).toHaveBeenCalledTimes(1);
  });

  it('a warm url event routes immediately when navigation is ready', async () => {
    await service.initialize();
    nav.becomeReady();

    mockUrlListeners.forEach((listener) =>
      listener({ url: `voi://receive?x=1` })
    );
    await flush();

    // Receive is a Home tab route; it takes none of the link's params.
    expect(nav.navigate).toHaveBeenCalledWith(
      'Main',
      homeStackWith('Receive', {})
    );
  });

  it('a cold notification response (unlocked) is queued and routed once navigation is ready', async () => {
    await service.initialize();
    service.setUnlockState(true);
    expect(mockTapHandler).not.toBeNull();

    void mockTapHandler!({ type: 'payment' }, 'notif-1');
    await jest.advanceTimersByTimeAsync(1_500);
    expect(nav.navigate).not.toHaveBeenCalled();

    nav.becomeReady();
    await flush();

    expect(mockDeliverCalls).toEqual(['notification:notif-1']);
    expect(nav.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
      params: { screen: 'HomeMain' },
    });
  });

  it('the same notification identifier (cold-start + response listener) routes once', async () => {
    await service.initialize();
    service.setUnlockState(true);
    nav.becomeReady();

    await mockTapHandler!({ type: 'payment' }, 'notif-1');
    await mockTapHandler!({ type: 'payment' }, 'notif-1');

    expect(nav.navigate).toHaveBeenCalledTimes(1);
  });

  it('an unlock-gated notification still waits for unlock AFTER readiness', async () => {
    await service.initialize();
    service.setUnlockState(false);

    void mockTapHandler!({ type: 'payment' }, 'notif-2');
    nav.becomeReady();
    await flush();

    // Ready, but locked: held, not routed.
    expect(mockDeliverCalls).toEqual(['notification:notif-2']);
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(service.hasPendingNotification()).toBe(true);

    service.setUnlockState(true);
    await flush();

    expect(service.hasPendingNotification()).toBe(false);
    expect(nav.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
      params: { screen: 'HomeMain' },
    });
  });

  it('teardown removes the Linking subscription and the navigation listeners', async () => {
    await service.initialize();
    expect(mockLinking.addEventListener).toHaveBeenCalledWith(
      'url',
      expect.any(Function)
    );
    expect(nav.listenerCount()).toBe(2);

    service.cleanup();

    expect(mockUrlSubscription.remove).toHaveBeenCalledTimes(1);
    expect(nav.listenerCount()).toBe(0);
  });

  it('teardown keeps a route still waiting for readiness; a remount delivers it', async () => {
    mockLinking.getInitialURL.mockResolvedValue(`voi://receive?x=1`);
    await service.initialize();

    service.cleanup();
    nav.becomeReady(); // the torn-down container: listeners already detached
    await flush();
    expect(nav.navigate).not.toHaveBeenCalled();

    const remounted = makeNavRef();
    service.setNavigationRef(remounted.ref);
    remounted.becomeReady();
    await flush();

    expect(remounted.navigate).toHaveBeenCalledTimes(1);
    // Receive is a Home tab route; it takes none of the link's params.
    expect(remounted.navigate).toHaveBeenCalledWith(
      'Main',
      homeStackWith('Receive', {})
    );
  });
});

// Links push over the root so Main or Onboarding stays beneath the request
// (TASK-701); replace is only for dismissing an open scanner.
it.each([true, false])(
  'a link replaces the scanner when one is open, else pushes over the root: %s',
  async (scannerPresent) => {
    const service = new DeepLinkService();
    const nav = {
      isReady: () => true,
      addListener: () => () => {},
      dispatch: jest.fn(),
      getRootState: () => ({
        key: 'root-stack',
        routes: [
          { key: 'main', name: 'Main' },
          ...(scannerPresent ? [{ key: 'scanner', name: 'QRScanner' }] : []),
          { key: 'request', name: 'UniversalTransactionSigning' },
        ],
      }),
    };
    service.setNavigationRef(nav as unknown as NavigationContainerRef<never>);
    const route = service as unknown as {
      navigateToRoute(
        route: { screen: string },
        options: { replaceScanner: true }
      ): Promise<boolean>;
    };
    await route.navigateToRoute(
      { screen: 'KeyregConfirm' },
      { replaceScanner: true }
    );
    expect(nav.dispatch).toHaveBeenCalledTimes(1);
    expect(nav.dispatch).toHaveBeenCalledWith(
      scannerPresent
        ? {
            type: 'REPLACE',
            payload: { name: 'KeyregConfirm', params: undefined },
            source: 'scanner',
            target: 'root-stack',
          }
        : {
            type: 'PUSH',
            payload: { name: 'KeyregConfirm', params: undefined },
          }
    );
    service.cleanup();
  }
);

describe('payment links pass their network to Send', () => {
  // A valid address, so the payment URI passes validation.
  const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNavRef>;

  beforeEach(() => {
    mockCurrentNetwork = 'voi-mainnet';
    jest.useFakeTimers();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockUrlListeners.length = 0;
    mockLinking.getInitialURL.mockResolvedValue(null);
    service = new DeepLinkService();
    nav = makeNavRef();
    service.setNavigationRef(nav.ref);
  });

  afterEach(() => {
    service.cleanup();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const sendParams = async (url: string) => {
    await service.initialize();
    nav.becomeReady();
    mockUrlListeners.forEach((listener) => listener({ url }));
    await flush();
    const send = (params: any) => params?.params?.state?.routes?.[1];
    const call = nav.navigate.mock.calls.find(
      ([name, params]) => name === 'Main' && send(params)?.name === 'Send'
    );
    expect(call).toBeDefined();
    return send(call![1]).params as Record<string, unknown>;
  };

  it.each([
    ['a network alias', `voi://net:voi-mainnet/${PAYEE}?asset=302190`],
    ['the voi scheme', `voi://${PAYEE}?asset=302190`],
  ])('%s is passed to Send as its network', async (_name, url) => {
    expect((await sendParams(url)).networkId).toBe('voi-mainnet');
  });

  it.each([
    ['without an authority', `perawallet://${PAYEE}?asset=31566704`],
    ['with net:mainnet', `perawallet://net:mainnet/${PAYEE}?asset=31566704`],
  ])(
    'perawallet:// %s stays on Algorand and passes its network',
    async (_name, url) => {
      mockCurrentNetwork = 'algorand-mainnet';
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const params = await sendParams(url);
      expect(params.asset).toBe('31566704');
      expect(params.networkId).toBe('algorand-mainnet');
      expect(alert).not.toHaveBeenCalledWith(
        'Switch Network?',
        expect.any(String),
        expect.any(Array)
      );
    }
  );
});

describe('ARC-0090 network routing', () => {
  const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNavRef>;
  let alert: jest.SpyInstance;

  beforeEach(() => {
    mockCurrentNetwork = 'voi-mainnet';
    jest.spyOn(console, 'log').mockImplementation(() => {});
    service = new DeepLinkService();
    nav = makeNavRef();
    service.setNavigationRef(nav.ref);
    nav.becomeReady();
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => {
    service.cleanup();
    jest.restoreAllMocks();
  });

  it.each([
    ['algorand://', `algorand://${PAYEE}?asset=31566704`],
    ['perawallet://', `perawallet://${PAYEE}?asset=31566704`],
    [
      'perawallet://net:mainnet',
      `perawallet://net:mainnet/${PAYEE}?asset=31566704`,
    ],
  ])(
    'opens Send for a %s payment on Voi with its network, with no switch dialog',
    async (_name, url) => {
      expect(await service.testDeepLink(url)).toBe(true);
      expect(alert).not.toHaveBeenCalled();
      expect(mockSwitchNetwork).not.toHaveBeenCalled();
      expect(nav.navigate).toHaveBeenCalledWith(
        'Main',
        homeStackWith(
          'Send',
          expect.objectContaining({
            asset: '31566704',
            networkId: 'algorand-mainnet',
          })
        )
      );
    }
  );

  it.each([
    ['testnet payment', `algorand://net:testnet/${PAYEE}?amount=1`],
    ['unknown genesis payment', `algorand://gh:unknown/${PAYEE}?amount=1`],
    ['testnet key registration', `algorand://net:testnet/${PAYEE}?type=keyreg`],
    [
      'testnet application call',
      `algorand://net:testnet/${PAYEE}?type=appl&app=123`,
    ],
    ['testnet application query', 'algorand://net:testnet/app/123'],
    ['testnet asset query', 'algorand://net:testnet/asset/123'],
  ])('refuses an unsupported authority for %s', async (_name, uri) => {
    const handled = service.testDeepLink(uri);
    await flush();
    expect(alert).toHaveBeenCalledWith(
      'Unsupported Network',
      "This link is for a network this wallet doesn't support.",
      expect.any(Array)
    );
    alert.mock.calls[0][2][0].onPress();
    expect(await handled).toBe(false);
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(mockSwitchNetwork).not.toHaveBeenCalled();
  });
});

describe.each(['QRScanner', 'Main', 'WalletConnectSessions'])(
  'payment delivery with %s focused at the root',
  (focused) => {
    it.each(['algorand', 'legacy'])(
      '%s uses pop only for the scanner',
      async (kind) => {
        const address =
          'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
        const service = new DeepLinkService();
        const nav = {
          isReady: () => true,
          addListener: () => () => {},
          navigate: jest.fn(),
          dispatch: jest.fn(),
          getRootState: () => ({
            key: 'root',
            index: 2,
            routes: [
              { key: 'main', name: 'Main' },
              { key: 'scanner-underneath', name: 'QRScanner' },
              { key: 'focused', name: focused },
            ],
          }),
        };
        service.setNavigationRef(
          nav as unknown as NavigationContainerRef<never>
        );
        const alert = jest
          .spyOn(Alert, 'alert')
          .mockImplementation((_title, _message, buttons) => {
            buttons?.find((button) => button.text === 'Switch')?.onPress?.();
          });
        const legacy = kind === 'legacy';
        const url = legacy
          ? `voi://send?to=${address}&amount=1000`
          : `algorand://${address}?amount=1000`;
        // Neither Main here has tab state: the Home stack is created.
        const params = homeStackWith('Send', {
          recipient: address,
          amount: '1000',
          paymentRequest: true,
          ...(legacy
            ? { note: undefined, networkId: 'voi-mainnet' }
            : { networkId: 'algorand-mainnet' }),
        });
        try {
          expect(await service.testDeepLink(url)).toBe(true);
          if (focused === 'QRScanner') {
            expect(nav.dispatch).toHaveBeenCalledTimes(1);
            expect(nav.dispatch).toHaveBeenCalledWith({
              type: 'NAVIGATE',
              payload: { name: 'Main', params, pop: true },
            });
            expect(nav.navigate).not.toHaveBeenCalled();
          } else {
            expect(nav.navigate).toHaveBeenCalledTimes(1);
            expect(nav.navigate).toHaveBeenCalledWith('Main', params);
            expect(nav.dispatch).not.toHaveBeenCalled();
          }
        } finally {
          alert.mockRestore();
          service.cleanup();
        }
      }
    );
  }
);
