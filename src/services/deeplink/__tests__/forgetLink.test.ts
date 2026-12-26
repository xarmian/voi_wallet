jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * A handled link is taken out of the Android activity, so that a JavaScript
 * restart (a new service, the same activity) does not run it again.
 *
 * The real DeepLinkService and the real JavaScript side of the native module
 * run here, on a fake activity that keeps its link the way the native side
 * does.
 */

import { Platform } from 'react-native';
import type { NavigationContainerRef } from '@react-navigation/native';

type UrlListener = (event: { url: string }) => void;

const mockUrlListeners = new Set<UrlListener>();
const mockLinking = {
  getInitialURL: jest.fn(async (): Promise<string | null> => null),
  addEventListener: (_type: string, listener: UrlListener) => {
    mockUrlListeners.add(listener);
    return { remove: () => mockUrlListeners.delete(listener) };
  },
};

jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');
  Object.defineProperty(RN, 'Linking', {
    configurable: true,
    get: () => mockLinking,
  });
  return RN;
});

// jest.setup.js replaces this module; these tests need the real one.
jest.mock('../../../../modules/voi-process-session', () =>
  jest.requireActual('../../../../modules/voi-process-session')
);

jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({ pair: async () => {} }) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ cancelPairing: () => {} }),
  },
}));
const mockSetTapHandler = jest.fn();
jest.mock('@/services/notifications', () => ({
  notificationService: {
    setNotificationTapHandler: (handler: unknown) => mockSetTapHandler(handler),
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
      switchNetwork: async () => {},
    }),
  },
}));

// What happened, in order: a link was queued, or the native side was called.
const mockSteps: string[] = [];
jest.mock('../pendingRoute', () => {
  const actual = jest.requireActual('../pendingRoute');
  return {
    ...actual,
    createPendingRouteQueue: (deps: unknown) => {
      const queue = actual.createPendingRouteQueue(deps);
      return {
        ...queue,
        deliver: (key: string, run: () => unknown) => {
          const delivered = queue.deliver(key, run);
          mockSteps.push(`queued ${key}`);
          return delivered;
        },
      };
    },
  };
});

import { DeepLinkService } from '../index';

const core = require('expo-modules-core') as typeof import('expo-modules-core');

const PAY = 'voi://send?to=VOIADDRESS&amount=5';
const PAY_LATER = 'voi://send?to=OTHERADDRESS&amount=7';

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** The Android activity: it outlives a JavaScript restart. */
const activity = {
  link: null as string | null,
  /** A link reaches the running app: stored first, then the url event. */
  open(url: string) {
    activity.link = url;
    mockUrlListeners.forEach((listener) => listener({ url }));
  },
};
const forgetLink = jest.fn((url: string) => {
  mockSteps.push(`forget ${url}`);
  if (activity.link === url) activity.link = null;
});

let native: object | null;
let service: DeepLinkService;
let ready: boolean;
let navigate: jest.Mock;

/** Start the JavaScript side: a new service and a new navigation container. */
const start = async () => {
  service?.cleanup();
  navigate = jest.fn();
  service = new DeepLinkService();
  service.setNavigationRef({
    isReady: () => ready,
    navigate,
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn(),
    getRootState: () => ({ index: 0, routes: [{ key: 'main', name: 'Main' }] }),
    addListener: () => () => {},
  } as unknown as NavigationContainerRef<never>);
  await service.initialize();
  await flush();
};

/** The recipients of the Send screens opened since the last start. */
const recipients = () =>
  navigate.mock.calls.map(
    ([, params]) => params.params.state.routes[1].params.recipient
  );

beforeEach(() => {
  jest.useFakeTimers();
  jest.replaceProperty(Platform, 'OS', 'android');
  for (const level of ['log', 'warn', 'error'] as const)
    jest.spyOn(console, level).mockImplementation(() => {});
  const lookup = core.requireOptionalNativeModule;
  jest
    .spyOn(core, 'requireOptionalNativeModule')
    .mockImplementation(((name: string) =>
      name === 'VoiProcessSession' ? native : lookup(name)) as never);
  mockLinking.getInitialURL.mockImplementation(async () => activity.link);
  mockSetTapHandler.mockClear();
  forgetLink.mockClear();
  mockUrlListeners.clear();
  mockSteps.length = 0;
  activity.link = null;
  native = { forgetLink };
  ready = true;
});

afterEach(() => {
  service.cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('a link from the system is forgotten once it is queued', () => {
  it('the initial link', async () => {
    ready = false;
    activity.link = PAY;
    await start();
    expect(mockSteps).toEqual([`queued url:${PAY}`, `forget ${PAY}`]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('a link from the url event', async () => {
    ready = false;
    await start();
    activity.open(PAY_LATER);
    expect(mockSteps).toEqual([
      `queued url:${PAY_LATER}`,
      `forget ${PAY_LATER}`,
    ]);
  });

  it('but not a scanned link', async () => {
    await start();
    await service.testDeepLink(PAY);
    expect(recipients()).toEqual(['VOIADDRESS']);
    expect(forgetLink).not.toHaveBeenCalled();
  });
});

describe('the link opens whatever the native side does', () => {
  it.each<[string, () => object | null]>([
    ['the module is missing', () => null],
    ['the function is missing', () => ({ id: 'id' })],
    [
      'the function throws',
      () => ({
        forgetLink: () => {
          throw new Error(`failed for ${PAY}`);
        },
      }),
    ],
  ])('%s', async (_name, create) => {
    native = create();
    activity.link = PAY;
    await start();
    expect(recipients()).toEqual(['VOIADDRESS']);
    expect(mockSetTapHandler).toHaveBeenCalledTimes(1);
    activity.open(PAY_LATER);
    await flush();
    expect(recipients()).toEqual(['VOIADDRESS', 'OTHERADDRESS']);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe('after a JavaScript restart in the same activity', () => {
  it('a link that started the app does not run again', async () => {
    activity.link = PAY;
    await start();
    expect(recipients()).toEqual(['VOIADDRESS']);
    await start();
    expect(recipients()).toEqual([]);
  });

  it('a link that reached the running app does not run again', async () => {
    await start();
    activity.open(PAY);
    await flush();
    expect(recipients()).toEqual(['VOIADDRESS']);
    await start();
    expect(recipients()).toEqual([]);
  });

  it('a second link, stored after the first was read, still runs, once', async () => {
    activity.link = PAY;
    mockLinking.getInitialURL.mockImplementationOnce(async () => {
      const read = activity.link;
      activity.link = PAY_LATER;
      return read;
    });
    await start();
    expect(recipients()).toEqual(['VOIADDRESS']);
    await start();
    expect(recipients()).toEqual(['OTHERADDRESS']);
    await start();
    expect(recipients()).toEqual([]);
  });
});
