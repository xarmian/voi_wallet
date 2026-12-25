// Several v1 connections at once: each has its own key, peer and socket, and
// what happens to one leaves the others as they are. The manager, the client,
// the websocket class and the crypto are the real ones.

jest.mock('@/platform', () => require('./fakeStorage').platform);
jest.mock(
  '@react-native-async-storage/async-storage',
  () => require('./fakeStorage').asyncStorage
);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => [{ address: 'ADDR' }],
  },
}));
jest.mock('../../utils', () => ({
  resolveProposalEligibility: async () => [
    { account: { address: 'ADDR' }, eligibleChains: [416001], errorChains: [] },
  ],
}));
// Only the random source is replaced: the native one yields zeros under jest.
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: async (count: number) =>
    new Uint8Array(jest.requireActual('crypto').randomBytes(count)),
}));

import {
  openWipeWindow,
  closeWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { walletConnectProposalKey } from '@/services/auth/reviewGrant';
import { v1ProposalRefFor } from '../../requestRefs';
import { RequestCoordinator } from '../../requestCoordinator';
import { HandledStore } from '../../handledStore';
import { FakeWebSocket, installFakeBridge } from './fakeBridge';
import { resetStorage, rows, secure } from './fakeStorage';
import {
  APPROVAL,
  CONNECTING,
  controlAppState,
  ENDED_UPDATE,
  keyOf,
  linkTo,
  settle,
  signRequest,
  store,
  storedKeys,
  storedTopics,
  UNANSWERED,
  UNREACHABLE,
  Wallet,
} from './harness';

const SIGNED = (id: number, signed: string) => ({
  id,
  jsonrpc: '2.0',
  result: [signed],
});

describe('v1 connections', () => {
  let wallet: Wallet;
  let restoreWebSocket: () => void;

  beforeEach(() => {
    resetStorage();
    controlAppState('active');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { bridge, restore } = installFakeBridge();
    restoreWebSocket = restore;
    wallet = new Wallet(bridge);
  });

  afterEach(async () => {
    jest.useRealTimers();
    await wallet.close();
    restoreWebSocket();
    jest.restoreAllMocks();
  });

  it('answers each of two requests with the same id on its own connection', async () => {
    const a = await wallet.connect('topic-a', keyOf(1));
    const b = await wallet.connect('topic-b', keyOf(2));
    (await a.dapp.prepare(a.walletId, signRequest(7)))();
    (await b.dapp.prepare(b.walletId, signRequest(7)))();
    await settle();
    expect(wallet.requests).toEqual([
      expect.objectContaining({ topic: 'topic-a', id: 7, chainId: 416001 }),
      expect.objectContaining({ topic: 'topic-b', id: 7, chainId: 416001 }),
    ]);

    await wallet.connections.approveRequest('topic-b', 7, ['signed-b']);
    await wallet.connections.rejectRequest('topic-a', 7, 'Declined');

    // Each inbox is decrypted with that dApp's own key.
    expect(await b.dapp.received()).toEqual([APPROVAL, SIGNED(7, 'signed-b')]);
    expect(await a.dapp.received()).toEqual([
      APPROVAL,
      expect.objectContaining({
        id: 7,
        error: expect.objectContaining({ message: 'Declined' }),
      }),
    ]);
  });

  it.each(['approved', 'declined'])(
    'leaves the first connection as it was when a second one is %s',
    async (answer) => {
      const a = await wallet.connect('topic-a', keyOf(1));
      const rowA = [...rows];
      const keyA = storedKeys();
      if (answer === 'approved') {
        await wallet.connect('topic-b', keyOf(2));
      } else {
        await wallet.pair('topic-b', keyOf(2), 2);
        await wallet.connections.rejectSession('topic-b', 2);
      }
      await settle();

      expect(await a.dapp.received()).toEqual([APPROVAL]);
      expect(a.socket.readyState).toBe(FakeWebSocket.OPEN);
      expect([...rows].slice(0, 1)).toEqual(rowA);
      expect(storedKeys().slice(0, 1)).toEqual(keyA);
      expect(wallet.topics()).toEqual(
        answer === 'approved' ? ['topic-a', 'topic-b'] : ['topic-a']
      );
      expect(storedTopics()).toEqual(wallet.topics());
      expect(storedKeys()).toHaveLength(wallet.topics().length);
      expect(wallet.openSockets()).toHaveLength(wallet.topics().length);
    }
  );

  it('gives two connections different client ids', async () => {
    const a = await wallet.connect('topic-a', keyOf(1));
    const b = await wallet.connect('topic-b', keyOf(2));
    expect(a.walletId).toMatch(/^[0-9a-f]{64}$/);
    expect(b.walletId).toMatch(/^[0-9a-f]{64}$/);
    expect(b.walletId).not.toBe(a.walletId);
  });

  it('names two proposals with the same id apart, and shows the second', async () => {
    const coordinator = new RequestCoordinator({
      store: new HandledStore(),
      transport: {
        rejectRequestV1: async () => {},
        rejectRequestV2: async () => {},
        rejectProposalV2: async () => {},
        rejectProposalV1: (id, topic) =>
          wallet.connections.rejectSession(topic, id),
      },
    });
    await wallet.pair('topic-a', keyOf(1), 5);
    const first = v1ProposalRefFor(wallet.proposals[0]);
    expect((await coordinator.admit(first)).action).toBe('show');
    await coordinator.settle(first, 'declined');

    await wallet.pair('topic-b', keyOf(2), 5);
    const second = v1ProposalRefFor(wallet.proposals[1]);
    expect(second).not.toEqual(first);
    expect(walletConnectProposalKey(second.topic, second.id)).not.toBe(
      walletConnectProposalKey(first.topic, first.id)
    );
    expect((await coordinator.admit(second)).action).toBe('show');
    coordinator.__resetForTests();
  });

  it('tells only the dApp it disconnects, and the other still gets answers', async () => {
    const a = await wallet.connect('topic-a', keyOf(1));
    const b = await wallet.connect('topic-b', keyOf(2));
    await wallet.connections.disconnect('topic-a');
    await wallet.connections.approveRequest('topic-b', 9, ['signed-b']);
    expect(await a.dapp.received()).toEqual([APPROVAL, ENDED_UPDATE]);
    expect(await b.dapp.received()).toEqual([APPROVAL, SIGNED(9, 'signed-b')]);
    expect(a.socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(wallet.topics()).toEqual(['topic-b']);
    expect(storedTopics()).toEqual(['topic-b']);
    expect(storedKeys()).toEqual([{ topic: 'topic-b', key: keyOf(2) }]);
  });

  it('refuses an answer on an unknown or an ended topic and publishes nothing', async () => {
    const a = await wallet.connect('topic-a', keyOf(1));
    const b = await wallet.connect('topic-b', keyOf(2));
    await wallet.connections.disconnect('topic-a');
    const { connections } = wallet;
    const before = wallet.bridge.log.length;
    for (const topic of ['topic-a', 'topic-x', '__proto__']) {
      for (const answer of [
        connections.approveRequest(topic, 7, ['signed']),
        connections.rejectRequest(topic, 7),
        connections.approveSession(topic, 1, ['ADDR'], undefined),
        connections.rejectSession(topic, 1),
        connections.disconnect(topic),
      ]) {
        await expect(answer).rejects.toThrow('Connection is no longer open');
      }
    }
    expect(wallet.bridge.log).toHaveLength(before);
    expect(await a.dapp.received()).toHaveLength(2);
    expect(await b.dapp.received()).toEqual([APPROVAL]);
  });

  it('refuses a session answer that names another request', async () => {
    const dapp = await wallet.pair('topic-a', keyOf(1), 5);
    const { connections } = wallet;
    await expect(
      connections.approveSession('topic-a', 6, ['ADDR'], undefined)
    ).rejects.toThrow('Session request is no longer held');
    await expect(connections.rejectSession('topic-a', 6)).rejects.toThrow(
      'Session request is no longer held'
    );
    expect(await dapp.received()).toEqual([]);
    await wallet.approve('topic-a', 5);
    expect(await dapp.received()).toEqual([APPROVAL]);
  });

  it('publishes nothing for a connection that ends while its answer is prepared', async () => {
    const a = await wallet.connect('topic-a', keyOf(1));
    const b = await wallet.connect('topic-b', keyOf(2));
    const answer = wallet.connections.approveRequest('topic-a', 7, ['signed']);
    const ending = wallet.connections.disconnect('topic-a');
    await expect(answer).rejects.toThrow('Connection is no longer open');
    await ending;
    expect(await a.dapp.received()).toEqual([APPROVAL, ENDED_UPDATE]);
    expect(await b.dapp.received()).toEqual([APPROVAL]);
  });

  describe('with ten connections', () => {
    beforeEach(() => {
      store(
        Object.fromEntries(
          Array.from({ length: 10 }, (_, i) => [`topic-${i}`, keyOf(i)])
        )
      );
      wallet.connections.start();
    });

    it('refuses one more without opening a socket, and takes it once one is gone', async () => {
      await settle();
      expect(wallet.topics()).toHaveLength(10);
      const sockets = wallet.sockets().length;
      const link = linkTo('topic-new', keyOf(20));
      expect(await wallet.connections.pair(link)).toBe('full');
      expect(wallet.sockets()).toHaveLength(sockets);
      expect(wallet.topics()).toHaveLength(10);
      expect(wallet.openSockets()).toHaveLength(10);

      await wallet.connections.disconnect('topic-3');
      await wallet.connect('topic-new', keyOf(20));
      expect(wallet.topics()).toHaveLength(10);
      expect(wallet.topics()).not.toContain('topic-3');
    });

    it('pairs the last of two links followed at once when one place is left', async () => {
      await settle();
      await wallet.connections.disconnect('topic-3');
      const sockets = wallet.sockets().length;
      expect(
        await Promise.all([
          wallet.connections.pair(linkTo('topic-x', keyOf(21))),
          wallet.connections.pair(linkTo('topic-y', keyOf(22))),
        ])
      ).toEqual(['connecting', 'connecting']);
      await settle();
      expect(wallet.sockets()).toHaveLength(sockets + 1);
      expect([...wallet.sockets().slice(-1)[0].topics]).toEqual(['topic-y']);
    });
  });

  it('only wakes a connection when its link is opened again', async () => {
    const a = await wallet.connect('topic-a', keyOf(1));
    const stored = [...rows];
    const link = linkTo('topic-a', keyOf(1));
    expect(await wallet.connections.pair(link)).toBe('connecting');
    expect(wallet.sockets()).toHaveLength(1);

    a.socket.close();
    expect(await wallet.connections.pair(link)).toBe('connecting');
    await settle();
    expect(wallet.sockets()).toHaveLength(2);
    expect(wallet.openSockets()).toHaveLength(1);
    expect([...rows]).toEqual(stored);
    expect(wallet.proposals).toHaveLength(1);
    (await a.dapp.prepare(a.walletId, signRequest(8)))();
    await settle();
    expect(wallet.requests).toHaveLength(1);
  });

  it('goes on with its own key when a link names its topic with another key', async () => {
    const a = await wallet.connect('topic-a', keyOf(1));
    const link = linkTo('topic-a', keyOf(9));
    expect(await wallet.connections.pair(link)).toBe('connecting');
    await wallet.connections.approveRequest('topic-a', 7, ['signed']);
    expect(await a.dapp.received()).toEqual([APPROVAL, SIGNED(7, 'signed')]);
    expect(storedKeys()).toEqual([{ topic: 'topic-a', key: keyOf(1) }]);
  });

  it('closes a pairing the dApp never answers after 60 seconds', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    await wallet.connections.pair(linkTo('topic-a', keyOf(1)));
    await jest.advanceTimersByTimeAsync(59_999);
    expect(wallet.openSockets()).toHaveLength(1);
    expect(wallet.pairings).toEqual([CONNECTING]);
    await jest.advanceTimersByTimeAsync(1);

    expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED]);
    expect(wallet.openSockets()).toEqual([]);
    expect(secure.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(await wallet.connections.pair(linkTo('topic-b', keyOf(2)))).toBe(
      'connecting'
    );
  });

  it('keeps a pairing that was asked to connect past the 60 seconds', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    await wallet.pair('topic-a', keyOf(1), 1);
    await jest.advanceTimersByTimeAsync(61_000);
    expect(wallet.pairings).toEqual([CONNECTING, null]);
    expect(wallet.openSockets()).toHaveLength(1);
  });

  it('takes the next link while the bridge of a pairing can not be reached', async () => {
    wallet.bridge.unreachable = true;
    expect(await wallet.connections.pair(linkTo('topic-a', keyOf(1)))).toBe(
      'connecting'
    );
    await settle();
    wallet.bridge.unreachable = false;
    expect(wallet.pairings).toEqual([CONNECTING]);
    expect(wallet.openSockets()).toEqual([]);
    await wallet.connect('topic-b', keyOf(2));
    expect(wallet.topics()).toEqual(['topic-b']);
  });

  it('reports a pairing whose bridge is lost for good, once', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    await wallet.connections.pair(linkTo('topic-a', keyOf(1)));
    await jest.advanceTimersByTimeAsync(0);
    wallet.bridge.unreachable = true;
    wallet.openSockets()[0].close(1006);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(wallet.pairings).toEqual([CONNECTING, UNREACHABLE]);
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(wallet.pairings).toEqual([CONNECTING, UNREACHABLE]);
    wallet.bridge.unreachable = false;
    expect(await wallet.connections.pair(linkTo('topic-b', keyOf(2)))).toBe(
      'connecting'
    );
  });

  it('forgets a declined pairing also when the decline can not be sent', async () => {
    await wallet.pair('topic-a', keyOf(1), 1);
    wallet.openSockets()[0].close();
    await expect(
      wallet.connections.rejectSession('topic-a', 1)
    ).rejects.toThrow('WebSocket not connected');
    expect(await wallet.connections.pair(linkTo('topic-b', keyOf(2)))).toBe(
      'connecting'
    );
  });

  it('shows no signing request before the connection is approved', async () => {
    const dapp = await wallet.pair('topic-a', keyOf(1), 1);
    (await dapp.prepare('topic-a', signRequest(7)))();
    await settle();
    expect(wallet.requests).toEqual([]);
    expect(await dapp.received()).toEqual([]);
  });

  it('sends no answer of an ended connection to a new pairing on its topic', async () => {
    await wallet.connect('topic-a', keyOf(1));
    await wallet.connections.disconnect('topic-a');
    const dapp = await wallet.pair('topic-a', keyOf(2), 2);
    for (const answer of [
      wallet.connections.approveRequest('topic-a', 7, ['signed']),
      wallet.connections.rejectRequest('topic-a', 7),
    ]) {
      await expect(answer).rejects.toThrow('Connection is no longer open');
    }
    expect(await dapp.received()).toEqual([]);
  });

  it('lists a new connection, and drops one its dApp ends, saying so once', async () => {
    await wallet.connect('topic-a', keyOf(1));
    expect(wallet.changes).toBe(1);
    const b = await wallet.connect('topic-b', keyOf(2));
    expect(wallet.changes).toBe(2);
    const kill = {
      id: 3,
      jsonrpc: '2.0' as const,
      method: 'wc_sessionUpdate',
      params: [
        { approved: false, chainId: null, networkId: null, accounts: null },
      ],
    };
    (await b.dapp.prepare(b.walletId, kill))();
    (await b.dapp.prepare(b.walletId, kill))();
    await settle();
    expect(wallet.ended).toEqual([{ topic: 'topic-b' }]);
    expect(wallet.changes).toBe(3);
    expect(wallet.topics()).toEqual(['topic-a']);
    expect(storedTopics()).toEqual(['topic-a']);
  });

  it.each([
    ['empty', '', keyOf(1)],
    ['64 characters long', 'a'.repeat(64), keyOf(1)],
    ['a path', '../x', keyOf(1)],
    ['not ASCII', 'töpic', keyOf(1)],
    ['fine and the key is short', 'topic-a', 'ab'.repeat(31)],
  ])('refuses a link whose topic is %s', async (_name, topic, key) => {
    await expect(wallet.connections.pair(linkTo(topic, key))).rejects.toThrow(
      'Invalid WalletConnect v1 URI format'
    );
    expect(wallet.sockets()).toEqual([]);
  });

  it('takes __proto__ as a topic like any other', async () => {
    expect(wallet.connections.has('__proto__')).toBe(false);
    const { dapp } = await wallet.connect('__proto__', keyOf(1));
    expect(storedKeys()).toEqual([{ topic: '__proto__', key: keyOf(1) }]);
    await wallet.connections.approveRequest('__proto__', 7, ['signed']);
    expect(await dapp.received()).toEqual([APPROVAL, SIGNED(7, 'signed')]);
    await wallet.connections.disconnect('__proto__');
    expect(rows.size + secure.size).toBe(0);
  });

  describe('a link that starts the app', () => {
    it('wakes the stored connection: one socket and no proposal', async () => {
      store({ 'topic-a': keyOf(1) });
      wallet.connections.start();
      expect(await wallet.connections.pair(linkTo('topic-a', keyOf(1)))).toBe(
        'connecting'
      );
      await settle();
      expect(wallet.sockets()).toHaveLength(1);
      expect(wallet.topics()).toEqual(['topic-a']);
      expect([...wallet.openSockets()[0].topics]).toEqual(['wallet-topic-a']);
      expect(wallet.proposals).toEqual([]);
    });

    it('is answered from the stored connections once they are loaded', async () => {
      store({ 'topic-a': keyOf(1) });
      wallet.connections.start();
      expect(wallet.connections.wake('topic-a')).toBe(false);
      await wallet.connections.load();
      expect(wallet.connections.wake('topic-a')).toBe(true);
      expect(wallet.sockets()).toHaveLength(1);
    });
  });

  it('forwards nothing from the connections of a wiped wallet', async () => {
    const a = await wallet.connect('topic-a', keyOf(1));
    const send = await a.dapp.prepare(a.walletId, signRequest(7));
    const { onmessage } = a.socket;
    const relayed: string[] = [];
    a.socket.onmessage = ({ data }) => relayed.push(data);
    send();
    openWipeWindow();
    runWipeResets();
    const reset = wallet.connections.resetForWipe();
    onmessage?.({ data: relayed[0] });
    await reset;
    closeWipeWindow();
    await settle();
    expect(wallet.requests).toEqual([]);
    expect(wallet.ended).toEqual([]);
    expect(wallet.topics()).toEqual([]);
    expect(await a.dapp.received()).toEqual([APPROVAL]);
  });
});
