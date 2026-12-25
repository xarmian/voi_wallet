/**
 * A v1 pairing link that is still reaching its bridge does not hold up the link
 * after it. The link service, its route queue and the v1 connections are the
 * real ones, on a fake bridge. No key material: the keys are placeholders.
 */
import type { NavigationContainerRef } from '@react-navigation/native';

type UrlListener = (event: { url: string }) => void;
const mockUrlListeners: UrlListener[] = [];
jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');
  Object.defineProperty(RN, 'Linking', {
    configurable: true,
    get: () => ({
      getInitialURL: async () => null,
      addEventListener: (type: string, listener: UrlListener) => {
        if (type === 'url') mockUrlListeners.push(listener);
        return { remove: () => {} };
      },
    }),
  });
  return RN;
});
jest.mock(
  '@/platform',
  () => require('@/services/walletconnect/v1/__tests__/fakeStorage').platform
);
jest.mock(
  '@react-native-async-storage/async-storage',
  () =>
    require('@/services/walletconnect/v1/__tests__/fakeStorage').asyncStorage
);
jest.mock('@react-navigation/native', () => ({
  StackActions: jest.requireActual('@react-navigation/native').StackActions,
}));
const mockPairV2 = jest.fn();
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({ pair: mockPairV2 }) },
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
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));

import Toast from 'react-native-toast-message';
import { notificationService } from '@/services/notifications';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import { WalletConnectV1Connections } from '@/services/walletconnect/v1';
import {
  FakeWebSocket,
  installFakeBridge,
} from '@/services/walletconnect/v1/__tests__/fakeBridge';
import { controlAppState } from '@/services/walletconnect/v1/__tests__/harness';
import { DeepLinkService } from '../index';

const link = (topic: string) =>
  'voi://wc?uri=' +
  encodeURIComponent(
    `wc:${topic}@1?bridge=${encodeURIComponent('https://bridge.example')}&key=${'ab'.repeat(32)}`
  );
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('a link that is opened while a v1 pairing is connecting', () => {
  let service: DeepLinkService;
  let restore: () => void;
  let bridge: ReturnType<typeof installFakeBridge>['bridge'];
  const connections = WalletConnectV1Connections.getInstance();
  const nav = {
    isReady: () => true,
    navigate: jest.fn(),
    dispatch: jest.fn(),
    getCurrentRoute: () => undefined,
    getRootState: () => ({ index: 0, routes: [{ key: 'main', name: 'Main' }] }),
    addListener: () => () => {},
  };
  const open = async (url: string) => {
    mockUrlListeners.forEach((listener) => listener({ url }));
    await flush();
  };

  beforeEach(async () => {
    for (const level of ['log', 'warn', 'error'] as const)
      jest.spyOn(console, level).mockImplementation(() => {});
    jest.clearAllMocks();
    mockUrlListeners.length = 0;
    ({ bridge, restore } = installFakeBridge());
    bridge.holding = true;
    controlAppState('active');
    service = new DeepLinkService();
    service.setNavigationRef(nav as unknown as NavigationContainerRef<any>);
    await service.initialize();
  });
  afterEach(async () => {
    service.cleanup();
    await connections.resetForWipe();
    restore();
    jest.restoreAllMocks();
  });

  it('is followed at once', async () => {
    await open(link('topic-a'));
    expect(bridge.sockets).toHaveLength(1);
    expect(bridge.sockets[0].readyState).toBe(FakeWebSocket.CONNECTING);
    await open(link('topic-b'));
    expect(bridge.sockets).toHaveLength(2);
    expect(bridge.sockets[0].readyState).toBe(FakeWebSocket.CLOSED);
    expect(connections.getPairing()).toEqual({ phase: 'connecting' });
    expect(Toast.show).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('is reported by a toast when it is not valid, as the card hides the error screen', async () => {
    await open(link('topic-a'));
    await open('voi://wc?uri=' + encodeURIComponent('wc:bad@1?bridge=x'));
    expect(jest.mocked(Toast.show).mock.calls).toEqual([
      [expect.objectContaining({ type: 'error', text1: 'Connection failed' })],
    ]);
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(connections.getPairing()).toEqual({ phase: 'connecting' });
  });

  describe('and is a v2 one', () => {
    const TOPIC = 'cd'.repeat(32);
    beforeEach(() => open(link('topic-a')));

    it('ends the pairing before it is followed', async () => {
      const pairingThen: unknown[] = [];
      mockPairV2.mockImplementationOnce(() => {
        pairingThen.push(connections.getPairing());
      });
      await open(`wc:${TOPIC}@2?relay-protocol=irn&symKey=${'ab'.repeat(32)}`);
      expect(mockPairV2).toHaveBeenCalledTimes(1);
      expect(pairingThen).toEqual([null]);
      expect(connections.getPairing()).toBeNull();
      expect(bridge.sockets).toHaveLength(1);
      expect(bridge.sockets[0].readyState).toBe(FakeWebSocket.CLOSED);
    });

    it.each([
      ['only wakes the wallet', `wc:${TOPIC}@2/wc?requestId=1&sessionTopic=ab`],
      ['names a request', `wc:${TOPIC}@2/wc?requestId=x&sessionTopic=ab`],
      ['is not valid', `wc:${TOPIC}@2?symKey=x`],
    ])('leaves the pairing when it %s', async (_name, url) => {
      await open(url);
      expect(mockPairV2).not.toHaveBeenCalled();
      expect(connections.getPairing()).toEqual({ phase: 'connecting' });
      expect(bridge.sockets[0].readyState).toBe(FakeWebSocket.CONNECTING);
    });
  });

  describe('or a notification that is tapped', () => {
    const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
    const PAYMENT = `algorand://${PAYEE}?amount=1`;
    const APP_QUERY = 'algorand://app/123';
    const tap = async () => {
      const [[onTap]] = jest.mocked(
        notificationService.setNotificationTapHandler
      ).mock.calls;
      await onTap!({ type: 'payment' }, 'tap-1');
      await flush();
    };
    const navigations = () =>
      nav.navigate.mock.calls.length + nav.dispatch.mock.calls.length;
    beforeEach(async () => {
      nav.navigate.mockReset();
      nav.dispatch.mockReset();
      service.setUnlockState(true);
      await open(link('topic-a'));
    });

    it.each([
      ['a payment link', () => open(PAYMENT)],
      ['a link that is pushed over the app', () => open(APP_QUERY)],
      ['a notification', tap],
    ])('ends the pairing before %s opens', async (_name, follow) => {
      const pairingThen: unknown[] = [];
      const note = () => pairingThen.push(connections.getPairing());
      nav.navigate.mockImplementation(note);
      nav.dispatch.mockImplementation(note);
      await follow();
      expect(navigations()).toBe(1);
      expect(pairingThen).toEqual([null]);
      expect(bridge.sockets).toHaveLength(1);
      expect(bridge.sockets[0].readyState).toBe(FakeWebSocket.CLOSED);
    });

    it('closes the card of a pairing that failed', async () => {
      await connections.resetForWipe();
      const target = globalThis as { WebSocket?: unknown };
      const fake = target.WebSocket;
      target.WebSocket = Object.assign(
        () => {
          throw new Error('Refused');
        },
        { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }
      );
      await open(link('topic-b'));
      target.WebSocket = fake;
      expect(connections.getPairing()).toMatchObject({ phase: 'failed' });
      await open(PAYMENT);
      expect(connections.getPairing()).toBeNull();
      expect(navigations()).toBe(1);
    });

    it('counts under the lock when it opens, not when it is tapped', async () => {
      service.setUnlockState(false);
      await tap();
      expect(connections.getPairing()).toEqual({ phase: 'connecting' });
      service.setUnlockState(true);
      await flush();
      expect(navigations()).toBe(1);
      expect(connections.getPairing()).toBeNull();
    });

    it.each([
      ['is not valid', 'algorand://nonsense'],
      ['is refused while a request is open', PAYMENT],
    ])('leaves the pairing when the link %s', async (_name, url) => {
      if (url === PAYMENT)
        jest.spyOn(RequestQueue.getInstance(), 'getSnapshot').mockReturnValue({
          head: {},
          result: null,
          waiting: [],
        } as unknown as ReturnType<RequestQueue['getSnapshot']>);
      await open(url);
      expect(navigations()).toBe(0);
      expect(connections.getPairing()).toEqual({ phase: 'connecting' });
    });
  });
});
