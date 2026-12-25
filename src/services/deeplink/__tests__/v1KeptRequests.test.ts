/**
 * What becomes of the messages the bridge kept while the app was in the
 * background: they come again on every return. The link service, the
 * coordinator, the queue and the v1 connections are the real ones, on a fake
 * bridge. No key material: the keys and transactions are placeholders.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock(
  '@/platform',
  () => require('@/services/walletconnect/v1/__tests__/fakeStorage').platform
);
jest.mock('@react-navigation/native', () => ({ StackActions: {} }));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({ getActiveSessions: () => [] }),
  },
}));
jest.mock('@/services/notifications', () => ({ notificationService: {} }));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: null }) },
}));
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: { getState: () => ({ currentNetwork: 'voi-mainnet' }) },
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));

import { AppState } from 'react-native';
import { createCoordinatorTransport } from '@/services/walletconnect/coordinatorTransport';
import { HandledStore } from '@/services/walletconnect/handledStore';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import { requestRefFor } from '@/services/walletconnect/requestRefs';
import { WalletConnectV1Connections } from '@/services/walletconnect/v1';
import {
  FakeDapp,
  installFakeBridge,
} from '@/services/walletconnect/v1/__tests__/fakeBridge';
import {
  appState,
  controlAppState,
  keyOf,
  linkTo,
  settle,
  signRequest,
  storedRow,
} from '@/services/walletconnect/v1/__tests__/harness';
import { secure } from '@/services/walletconnect/v1/__tests__/fakeStorage';
import {
  WC_V1_SESSION_KEY_SLOT,
  WC_V1_SESSION_STORAGE_KEY,
} from '@/services/walletconnect/v1/config';
import { DeepLinkService } from '../index';

const A = 'topic-a';
const WALLET_A = 'wallet-topic-a';
const REF = requestRefFor({ id: 7, topic: A }, 1);
const SESSION_END = {
  id: 9,
  jsonrpc: '2.0' as const,
  method: 'wc_sessionUpdate',
  params: [{ approved: false, chainId: null, networkId: null, accounts: null }],
};
const ERROR_7 = expect.objectContaining({ id: 7, error: expect.anything() });

describe('a v1 message that the bridge kept', () => {
  let dapp: FakeDapp;
  let coordinator: RequestCoordinator;
  let queue: RequestQueue;
  let connections: WalletConnectV1Connections;
  let service: DeepLinkService;
  let bridge: ReturnType<typeof installFakeBridge>['bridge'];
  let restore: () => void;

  /** The app starts over what is stored, in the foreground. */
  const launch = async () => {
    coordinator = new RequestCoordinator({
      store: new HandledStore(),
      transport: createCoordinatorTransport(),
    });
    queue = new RequestQueue({ coordinator });
    connections = new WalletConnectV1Connections();
    jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
    jest.spyOn(RequestQueue, 'getInstance').mockReturnValue(queue);
    jest
      .spyOn(WalletConnectV1Connections, 'getInstance')
      .mockReturnValue(connections);
    service = new DeepLinkService();
    service.listenToV1();
    connections.on('session_ended', ({ topic }) => {
      void coordinator.onSessionEnded(topic);
    });
    connections.start();
    await settle();
  };
  const quit = async () => {
    await connections.resetForWipe();
    coordinator.__resetForTests();
    queue.__resetForTests();
  };
  const leave = async () => {
    appState('background');
    await settle();
  };
  const comeBack = async () => {
    appState('active');
    await settle();
  };
  const walletSockets = () =>
    bridge.sockets.filter(
      (socket) => socket !== dapp.socket && socket.readyState === 1
    );
  /** What the dApp was told, without the notice that the wallet is back. */
  const answers = async () =>
    (await dapp.received()).filter((message) => !('method' in message));

  beforeEach(async () => {
    controlAppState('active');
    for (const level of ['log', 'warn', 'error'] as const)
      jest.spyOn(console, level).mockImplementation(() => {});
    ({ bridge, restore } = installFakeBridge());
    await AsyncStorage.clear();
    await AsyncStorage.setItem(
      `${WC_V1_SESSION_STORAGE_KEY}:${A}`,
      JSON.stringify(storedRow(A))
    );
    secure.set(
      WC_V1_SESSION_KEY_SLOT,
      JSON.stringify([{ topic: A, key: keyOf(1) }])
    );
    dapp = new FakeDapp(`dapp-${A}`, keyOf(1));
    await dapp.open();
    await launch();
  });
  afterEach(async () => {
    await quit();
    secure.clear();
    restore();
    jest.restoreAllMocks();
  });

  it('is one request, that does not open again once it is answered', async () => {
    const send = await dapp.prepare(WALLET_A, signRequest(7));
    await leave();
    send();
    await comeBack();
    const { head } = queue.getSnapshot();
    expect(head?.ref).toEqual(REF);
    // Again while it is open.
    await leave();
    await comeBack();
    expect(queue.getSnapshot().head).toBe(head);
    expect(queue.getSnapshot().waiting).toEqual([]);

    await coordinator.decide(REF, 'approved');
    await connections.approveRequest(A, 7, ['signed']);
    queue.finishApproved(REF);
    queue.dismissResult();
    for (let i = 0; i < 2; i++) {
      await leave();
      await comeBack();
    }
    expect(queue.getSnapshot().head).toBeNull();
    expect(await answers()).toEqual([
      expect.objectContaining({ id: 7, result: ['signed'] }),
    ]);

    // A new process knows it only from the store: it says so once, after the
    // answer the dApp already has.
    await quit();
    await launch();
    await leave();
    await comeBack();
    expect(queue.getSnapshot().head).toBeNull();
    expect(await answers()).toEqual([
      expect.objectContaining({ id: 7, result: ['signed'] }),
      ERROR_7,
    ]);
  });

  it('is an ended request when the dApp gave up meanwhile', async () => {
    const request = await dapp.prepare(WALLET_A, signRequest(7));
    const end = await dapp.prepare(WALLET_A, SESSION_END);
    await leave();
    request();
    end();
    await comeBack();
    expect(queue.getSnapshot().head).toBeNull();
    expect(queue.getSnapshot().waiting).toEqual([]);
    expect(coordinator.isOpen(REF)).toBe(false);
    expect(connections.sessions()).toEqual([]);
    const store = new HandledStore();
    await store.load();
    expect(store.isHandled(REF)).toBe(true);
    expect(await answers()).toEqual([]);
  });

  it('ends the review that is already open for its request', async () => {
    (await dapp.prepare(WALLET_A, signRequest(7)))();
    await settle();
    expect(queue.getSnapshot().head?.ref).toEqual(REF);
    await leave();
    (await dapp.prepare(WALLET_A, SESSION_END))();
    await comeBack();
    expect(queue.getSnapshot().head).toBeNull();
    expect(queue.getSnapshot().result?.ref).toEqual(REF);
  });

  it('is not needed for a review that ends as the app is left: the dApp is told before the socket closes', async () => {
    (await dapp.prepare(WALLET_A, signRequest(7)))();
    await settle();
    // A review listens after the connections do, and ends in the background.
    appState('background');
    void coordinator.settle(REF, 'background');
    await settle();
    expect(await answers()).toEqual([ERROR_7]);
    expect(walletSockets()).toEqual([]);
    expect(bridge.log.slice(-2).map(({ entry }) => entry)).toEqual([
      `pub dapp-${A}`,
      'close',
    ]);
  });

  it('is asked of the person once the link is followed in the foreground', async () => {
    const other = new FakeDapp('dapp-b', keyOf(2));
    await other.open();
    await other.requestSession('topic-b', 5);
    await connections.pair(linkTo('topic-b', keyOf(2)));
    await settle();
    expect(AppState.currentState).toBe('active');
    expect(queue.getSnapshot().head?.ref).toMatchObject({
      kind: 'proposal',
      topic: 'topic-b',
      id: 5,
    });
  });
});
