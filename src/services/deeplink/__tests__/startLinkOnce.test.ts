jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * On iOS the link that started the app stays in the launch options until the
 * process ends. It opens once, and not again after a JavaScript restart.
 *
 * The real DeepLinkService and the real JavaScript side of the native module
 * run here, on a fake native process that outlives a restart.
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

import { DeepLinkService } from '../index';

const core = require('expo-modules-core') as typeof import('expo-modules-core');

const PAY = 'voi://send?to=VOIADDRESS&amount=5';
const PAY_LATER = 'voi://send?to=OTHERADDRESS&amount=7';

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** The iOS process: it outlives a JavaScript restart. */
const nativeProcess = {
  startLink: null as string | null,
  taken: false,
  /** A new process, started by `link` or without one. */
  launch(link: string | null) {
    nativeProcess.startLink = link;
    nativeProcess.taken = false;
  },
  /** A link reaches the running app: only a url event. */
  open(url: string) {
    mockUrlListeners.forEach((listener) => listener({ url }));
  },
};
const takeStartLink = jest.fn(() => {
  const first = !nativeProcess.taken;
  nativeProcess.taken = true;
  return first;
});

let native: object | null;
let service: DeepLinkService | undefined;
let navigate: jest.Mock;

/** Start the JavaScript side: a new service and a new navigation container. */
const start = async () => {
  service?.cleanup();
  navigate = jest.fn();
  mockSetTapHandler.mockClear();
  service = new DeepLinkService();
  service.setNavigationRef({
    isReady: () => true,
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
  jest.replaceProperty(Platform, 'OS', 'ios');
  for (const level of ['log', 'warn', 'error'] as const)
    jest.spyOn(console, level).mockImplementation(() => {});
  const lookup = core.requireOptionalNativeModule;
  jest
    .spyOn(core, 'requireOptionalNativeModule')
    .mockImplementation(((name: string) =>
      name === 'VoiProcessSession' ? native : lookup(name)) as never);
  mockLinking.getInitialURL.mockImplementation(
    async () => nativeProcess.startLink
  );
  takeStartLink.mockClear();
  mockUrlListeners.clear();
  nativeProcess.launch(null);
  native = { takeStartLink };
});

afterEach(() => {
  service?.cleanup();
  service = undefined;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('a start link opens once, and not again after a restart', async () => {
  nativeProcess.launch(PAY);
  await start();
  expect(recipients()).toEqual(['VOIADDRESS']);
  expect(mockSetTapHandler).toHaveBeenCalledTimes(1);
  await start();
  expect(recipients()).toEqual([]);
  expect(mockSetTapHandler).toHaveBeenCalledTimes(1);
});

it('a new process opens its start link', async () => {
  nativeProcess.launch(PAY);
  await start();
  nativeProcess.launch(PAY);
  await start();
  expect(recipients()).toEqual(['VOIADDRESS']);
});

it('another link that arrives before the start link is read does not replace it', async () => {
  nativeProcess.launch(PAY);
  mockLinking.getInitialURL.mockImplementationOnce(async () => {
    nativeProcess.open(PAY_LATER);
    return nativeProcess.startLink;
  });
  await start();
  expect(recipients()).toEqual(['OTHERADDRESS', 'VOIADDRESS']);
});

it('the same link tapped again after a restart opens', async () => {
  nativeProcess.launch(PAY);
  await start();
  await start();
  nativeProcess.open(PAY);
  await flush();
  expect(recipients()).toEqual(['VOIADDRESS']);
  expect(takeStartLink).toHaveBeenCalledTimes(2);
});

it('without a start link the native side is not asked', async () => {
  await start();
  nativeProcess.open(PAY);
  await flush();
  await service?.testDeepLink(PAY_LATER);
  expect(recipients()).toEqual(['VOIADDRESS', 'OTHERADDRESS']);
  expect(takeStartLink).not.toHaveBeenCalled();
});

it('an older app without the native function opens the link after each start', async () => {
  native = { id: 'id' };
  nativeProcess.launch(PAY);
  await start();
  expect(recipients()).toEqual(['VOIADDRESS']);
  await start();
  expect(recipients()).toEqual(['VOIADDRESS']);
});
