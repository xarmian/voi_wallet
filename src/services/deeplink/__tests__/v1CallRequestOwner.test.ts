/**
 * Entry-point behaviour of the v1 producers in DeepLinkService: the single
 * `call_request` listener, what a v1 link does and what the person is told,
 * and what the coordinator answers before anything reaches the review queue
 * (replay, expiry, publish retry, setup-incomplete refusal). What an admitted
 * arrival does once it reaches the queue is in v1Feed.test.ts. No key material:
 * the transactions are opaque placeholders.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { HandledStore } from '@/services/walletconnect/handledStore';
import {
  RequestCoordinator,
  CoordinatorTransport,
} from '@/services/walletconnect/requestCoordinator';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import {
  requestRefFor,
  v1ProposalRefFor,
} from '@/services/walletconnect/requestRefs';
import { markPinSetupPending } from '@/services/secure/pinSetupPending';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { setupIncompleteGuard } from '@/services/walletconnect/entryGuard';
import { EventEmitter } from 'events';
import type { NavigationContainerRef } from '@react-navigation/native';
import { Alert } from 'react-native';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-navigation/native', () => ({
  StackActions: jest.requireActual('@react-navigation/native').StackActions,
}));
jest.mock('@/services/walletconnect', () => ({
  ...jest.requireActual('@/services/walletconnect/config'),
  getNetworkNameByChainId: jest.requireActual('@/services/walletconnect/utils')
    .getNetworkNameByChainId,
  WalletConnectService: { getInstance: () => ({ pair: jest.fn() }) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: { getInstance: jest.fn() },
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
jest.mock('@/services/network/config', () => ({
  ...jest.requireActual('@/services/network/config'),
  getNetworkConfig: () => ({ name: 'Voi' }),
}));

jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    hasKeyBearingAccountStrict: async () => true,
  },
}));

import { DeepLinkService, V1_BUSY_TOAST } from '../index';
import Toast from 'react-native-toast-message';

/** The v1 connections as this service sees them; `pair` is set per test. */
class FakeV1Connections extends EventEmitter {
  load = jest.fn(async () => {});
  wake = jest.fn((_topic: string) => false);
  pair = jest.fn(async (_config: unknown) => 'connecting');
  rejectSession = jest.fn(
    async (_topic: string, _id: unknown, _message?: string) => {}
  );
}

const flush = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

const makeNav = () => {
  const ref = {
    isReady: jest.fn(() => true),
    navigate: jest.fn(),
    getRootState: () => ({ index: 0, routes: [{ key: 'main', name: 'Main' }] }),
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn((): { name: string } | undefined => undefined),
    addListener: jest.fn(() => () => {}),
  };
  return ref;
};

const callRequest = (id: number, topic: string) => ({
  topic,
  chainId: 416101,
  id,
  method: 'algo_signTxn',
  params: [{ txn: 'opaque' }],
});

const link = (name: string) =>
  'wc:' +
  name +
  '@1?bridge=https%3A%2F%2Fbridge.example&key=' +
  'ab'.repeat(32);

describe('DeepLinkService v1 call_request owner (TASK-257)', () => {
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNav>;

  let store: HandledStore;
  let coordinator: RequestCoordinator;
  let queue: RequestQueue;
  let transport: jest.Mocked<CoordinatorTransport>;

  beforeEach(async () => {
    await AsyncStorage.clear();
    HandledStore.getInstance().__resetForTests();
    store = new HandledStore();
    transport = {
      rejectRequestV2: jest.fn<
        Promise<void>,
        Parameters<CoordinatorTransport['rejectRequestV2']>
      >(async () => {}),
      rejectRequestV1: jest.fn<
        Promise<void>,
        Parameters<CoordinatorTransport['rejectRequestV1']>
      >(async () => {}),
      rejectProposalV2: jest.fn<
        Promise<void>,
        Parameters<CoordinatorTransport['rejectProposalV2']>
      >(async () => {}),
      rejectProposalV1: jest.fn<
        Promise<void>,
        Parameters<CoordinatorTransport['rejectProposalV1']>
      >(async () => {}),
    };
    coordinator = new RequestCoordinator({ store, transport });
    jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
    queue = new RequestQueue({ coordinator });
    jest.spyOn(RequestQueue, 'getInstance').mockReturnValue(queue);
    jest.mocked(Toast.show).mockClear();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    service = new DeepLinkService();
    nav = makeNav();
    service.setNavigationRef(nav as unknown as NavigationContainerRef<any>);
  });

  afterEach(async () => {
    coordinator.__resetForTests();
    queue.__resetForTests();
    service.cleanup();
    jest.restoreAllMocks();
  });

  const installClient = () => {
    const client = new FakeV1Connections();
    const {
      WalletConnectV1Connections,
    } = require('@/services/walletconnect/v1');
    WalletConnectV1Connections.getInstance.mockReturnValue(client);
    return client;
  };
  /** The connections, with this service listening to them. */
  const listen = () => {
    const client = installClient();
    service.listenToV1();
    return client;
  };

  it('U8 refuses a link while another pairing is open', async () => {
    const client = installClient();
    client.pair.mockResolvedValueOnce('busy');
    expect(await service.testDeepLink(link('B'))).toBe(false);
    expect(client.listenerCount('session_request')).toBe(1);
    expect(Toast.show).toHaveBeenCalledWith({ type: 'info', ...V1_BUSY_TOAST });
    expect(nav.dispatch).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it.each(['pairing_failed event', 'pair rejection'] as const)(
    'U8 shows a pairing %s once on the error screen, and permits a retry',
    async (failure) => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const client = installClient();
      const error = new Error('connection failed');
      if (failure === 'pair rejection')
        client.pair.mockRejectedValueOnce(error);
      await service.testDeepLink(link('A'));
      if (failure === 'pairing_failed event')
        client.emit('pairing_failed', { topic: 'A', error });
      await flush();
      expect(nav.navigate.mock.calls).toEqual([
        ['WalletConnectError', { error: 'connection failed' }],
      ]);
      expect(await service.testDeepLink(link('C'))).toBe(true);
      expect(client.pair).toHaveBeenCalledTimes(2);
      expect(Toast.show).not.toHaveBeenCalled();
    }
  );

  it('U8 a pairing that never produces a proposal is reported by a toast, not the error screen', async () => {
    const client = listen();
    client.emit('pairing_unanswered', { topic: 'A' });
    await flush();
    expect(jest.mocked(Toast.show).mock.calls).toEqual([
      [
        {
          type: 'info',
          text1: 'No answer from the website',
          text2: 'Open the link again if you still want to connect.',
        },
      ],
    ]);
    expect(nav.dispatch).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('a link past the most connections shows an alert that says what to do', async () => {
    const client = installClient();
    client.pair.mockResolvedValueOnce('full');
    const alert = jest
      .spyOn(Alert, 'alert')
      .mockImplementation((_title, _message, buttons) =>
        buttons?.[0]?.onPress?.()
      );
    expect(await service.testDeepLink(link('A'))).toBe(false);
    expect(alert.mock.calls.map(([title, body]) => [title, body])).toEqual([
      [
        'Too Many Connections',
        'You can stay connected to 10 sites this way. Disconnect one under WalletConnect Sessions, then open the link again.',
      ],
    ]);
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(Toast.show).not.toHaveBeenCalled();
  });

  it.each([
    ['whole', link('stored')],
    ['without its parameters', 'wc:stored@1'],
  ])(
    'the link of a stored connection, %s, waits for the load and only wakes it',
    async (_name, url) => {
      const client = installClient();
      let finish!: () => void;
      client.load.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
      );
      client.wake.mockImplementation((topic) => topic === 'stored');
      const opening = service.testDeepLink(url);
      await flush();
      expect(client.wake).not.toHaveBeenCalled();
      finish();
      expect(await opening).toBe(true);
      expect(client.wake.mock.calls).toEqual([['stored']]);
      expect(client.pair).not.toHaveBeenCalled();
      expect(Toast.show).not.toHaveBeenCalled();
      expect(nav.navigate).not.toHaveBeenCalled();
      expect(queue.getSnapshot().head).toBeNull();
    }
  );

  it('DEFECT a handled v1 request gets the v1 answer without navigation', async () => {
    const client = listen();
    await store.markHandled(
      requestRefFor({ id: 51801, topic: 'handshake-handled' }, 1),
      'approved'
    );
    client.emit('call_request', callRequest(51801, 'handshake-handled'));
    await flush();
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(transport.rejectRequestV1).toHaveBeenCalledWith(
      51801,
      'Request already handled.',
      'handshake-handled'
    );
  });

  it('DEFECT v1 expired admissions are each answered expired', async () => {
    const client = listen();
    const clock = jest.spyOn(Date, 'now');
    const started = Date.now();
    coordinator.__resetForTests();
    store = new HandledStore({ now: () => Date.now() });
    coordinator = new RequestCoordinator({
      store,
      transport,
      now: () => Date.now(),
    });
    jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
    for (let id = 5300; id < 5310; id++) {
      clock.mockReturnValue(started);
      await store.noteSeen(
        requestRefFor({ id, topic: 'handshake-expired' }, 1)
      );
      clock.mockReturnValue(started + 300_000);
      client.emit('call_request', callRequest(id, 'handshake-expired'));
      await flush();
    }
    expect(transport.rejectRequestV1).toHaveBeenCalledTimes(10);
  });
  it('DEFECT duplicate v1 delivery retries failed publish once', async () => {
    const client = listen();
    client.emit('call_request', callRequest(5311, 'handshake-retry'));
    await flush();
    transport.rejectRequestV1.mockRejectedValueOnce(
      new Error('publish failed')
    );
    await coordinator.settle(
      requestRefFor({ id: 5311, topic: 'handshake-retry' }, 1),
      'expired'
    );
    client.emit('call_request', callRequest(5311, 'handshake-retry'));
    await flush();
    expect(transport.rejectRequestV1).toHaveBeenCalledTimes(2);
    client.emit('call_request', callRequest(5311, 'handshake-retry'));
    await flush();
    expect(transport.rejectRequestV1).toHaveBeenCalledTimes(2);
  });
  describe('setup incomplete is refused at the entry point (S2)', () => {
    beforeEach(async () => {
      coordinator.setEntryGuard(setupIncompleteGuard);
      await markPinSetupPending();
      jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(false);
    });

    it('DEFECT a v1 request is answered setup-incomplete without a route or a queue entry', async () => {
      const client = listen();
      client.emit('call_request', callRequest(53101, 'handshake-s2'));
      await flush();
      expect(nav.navigate).not.toHaveBeenCalled();
      expect(nav.dispatch).not.toHaveBeenCalled();
      expect(transport.rejectRequestV1).toHaveBeenCalledTimes(1);
      expect(transport.rejectRequestV1).toHaveBeenCalledWith(
        53101,
        'Wallet setup incomplete.',
        'handshake-s2'
      );
      expect(queue.getSnapshot().head).toBeNull();
    });

    it('DEFECT a v1 proposal is answered setup-incomplete without a route, and does not block the next link', async () => {
      const client = installClient();
      expect(await service.testDeepLink(link('A'))).toBe(true);
      const sessionRequest = { topic: 'A', id: 53102, chainId: 416001 };
      client.emit('session_request', sessionRequest);
      await flush();
      expect(nav.dispatch).not.toHaveBeenCalled();
      expect(nav.navigate).not.toHaveBeenCalled();
      expect(transport.rejectProposalV1).toHaveBeenCalledTimes(1);
      expect(coordinator.isOpen(v1ProposalRefFor(sessionRequest))).toBe(false);
      expect(await service.testDeepLink(link('B'))).toBe(true);
      expect(Toast.show).not.toHaveBeenCalledWith({
        type: 'info',
        ...V1_BUSY_TOAST,
      });
    });
  });
});
