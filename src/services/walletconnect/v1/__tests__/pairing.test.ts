// What becomes of a pairing link: it goes on trying to reach its bridge, says
// where it stands without saying which link it is, and ends with one request,
// one failure or nothing. The manager, the client, the websocket class and the
// crypto are the real ones.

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
let mockRandomFails = false;
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: async (count: number) => {
    if (mockRandomFails) throw new Error('No random bytes');
    return new Uint8Array(jest.requireActual('crypto').randomBytes(count));
  },
}));

import { FakeBridge, FakeWebSocket, installFakeBridge } from './fakeBridge';
import { report, resetStorage } from './fakeStorage';
import {
  appState,
  BRIDGE,
  CONNECTING,
  controlAppState,
  keyOf,
  linkTo,
  store,
  UNANSWERED,
  UNREACHABLE,
  Wallet,
} from './harness';

const A = 'topic-a';
const B = 'topic-b';
const LINK_A = linkTo(A, keyOf(1));
const LINK_B = linkTo(B, keyOf(2));

describe('a v1 pairing link', () => {
  let bridge: FakeBridge;
  let wallet: Wallet;
  let restoreWebSocket: () => void;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    mockRandomFails = false;
    resetStorage();
    controlAppState('active');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    ({ bridge, restore: restoreWebSocket } = installFakeBridge());
    wallet = new Wallet(bridge);
  });

  afterEach(async () => {
    await wallet.close();
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
    restoreWebSocket();
    jest.restoreAllMocks();
  });

  const pass = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
  const flush = async () => {
    for (let i = 0; i < 5; i++) await pass();
  };
  /** Follows a link; its first socket has opened or failed. */
  const follow = async (link = LINK_A) => {
    const result = await wallet.connections.pair(link);
    await flush();
    return result;
  };
  const dappA = () => wallet.dapp('dapp-a', keyOf(1));
  /** An approval waits a moment for its subscribe. */
  const approve = async () => {
    const approving = wallet.approve(A, 1);
    await pass(100);
    await approving;
  };
  const asked = () => wallet.proposals.map(({ topic, id }) => [topic, id]);
  /** No socket and no timer, now and after every signal that opens sockets. */
  const expectNothingLeft = async () => {
    wallet.connections.start();
    expect(wallet.openSockets()).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
    const made = wallet.sockets().length;
    const published = wallet.pairings.length;
    report('none', false);
    report('wifi');
    appState('background');
    await pass(61_000);
    appState('active');
    await flush();
    expect(wallet.sockets()).toHaveLength(made);
    expect(wallet.pairings).toHaveLength(published);
  };

  describe('goes on trying', () => {
    it('and gets its session request when only its first socket failed', async () => {
      const dapp = await dappA();
      bridge.unreachable = true;
      expect(await follow()).toBe('connecting');
      expect(wallet.openSockets()).toEqual([]);
      expect(wallet.connections.getPairing()).toEqual(CONNECTING);

      bridge.unreachable = false;
      await pass(1_000);
      expect(wallet.openSockets()).toHaveLength(1);
      await wallet.propose(dapp, A, 1);
      expect(asked()).toEqual([[A, 1]]);
      expect(wallet.pairings).toEqual([CONNECTING, null]);
    });

    it('without holding up its caller while a socket opens', async () => {
      bridge.holding = true;
      expect(await wallet.connections.pair(LINK_A)).toBe('connecting');
      await flush();
      expect(wallet.openSockets()[0].readyState).toBe(FakeWebSocket.CONNECTING);
      expect(wallet.pairings).toEqual([CONNECTING]);
    });

    it('at once when the network comes back during the first attempt', async () => {
      const dapp = await dappA();
      wallet.connections.start();
      report('none', false);
      bridge.holding = true;
      await follow();
      bridge.holding = false;
      report('wifi');
      await flush();
      expect(wallet.sockets()).toHaveLength(2);
      expect(wallet.openSockets()).toHaveLength(1);
      await wallet.propose(dapp, A, 1);
      expect(asked()).toEqual([[A, 1]]);
      expect(wallet.pairings).toEqual([CONNECTING, null]);
    });

    it('when the bridge closes the socket normally before the request', async () => {
      const dapp = await dappA();
      await follow();
      wallet.openSockets()[0].close(1000);
      await pass(1_000);
      expect(wallet.openSockets()).toHaveLength(1);
      await wallet.propose(dapp, A, 1);
      expect(wallet.pairings).toEqual([CONNECTING, null]);

      // With the request here a normal close is left alone.
      wallet.openSockets()[0].close(1000);
      await pass(60_000);
      expect(wallet.sockets()).toHaveLength(2);
    });

    it('for no longer than a pairing waits, when the bridge closes each socket', async () => {
      await follow();
      for (let second = 0; second < 60; second++) {
        wallet.openSockets().forEach((socket) => socket.close(1000));
        await pass(1_000);
      }
      expect(wallet.pairings).toEqual([
        CONNECTING,
        expect.objectContaining({ phase: 'failed' }),
      ]);
      await expectNothingLeft();
    });
  });

  describe('ends with a failure', () => {
    it('when its retries are used up, and starts anew on retry', async () => {
      const dapp = await dappA();
      bridge.unreachable = true;
      await follow();
      await pass(14_999);
      expect(wallet.pairings).toEqual([CONNECTING]);
      await pass(1);
      expect(wallet.pairings).toEqual([CONNECTING, UNREACHABLE]);
      expect(wallet.sockets()).toHaveLength(6);
      await expectNothingLeft();

      bridge.unreachable = false;
      wallet.connections.retryPairing();
      await flush();
      expect(wallet.openSockets()).toHaveLength(1);
      // One retry at a time.
      wallet.connections.retryPairing();
      await flush();
      expect(wallet.sockets()).toHaveLength(7);
      await wallet.propose(dapp, A, 1);
      expect(asked()).toEqual([[A, 1]]);
      expect(wallet.pairings).toEqual([
        CONNECTING,
        UNREACHABLE,
        CONNECTING,
        null,
      ]);
      await approve();
      expect(wallet.topics()).toEqual([A]);
    });

    it('when no request comes in 60 seconds, though the bridge is there', async () => {
      await follow();
      await pass(59_999);
      expect(wallet.pairings).toEqual([CONNECTING]);
      await pass(1);
      expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED]);
      await expectNothingLeft();
    });

    it('when its sockets have hung for 60 seconds', async () => {
      bridge.holding = true;
      await follow();
      await pass(60_000);
      expect(wallet.pairings).toEqual([CONNECTING, UNREACHABLE]);
      await expectNothingLeft();
    });

    it.each(['the first', 'a later'])(
      'at once when %s socket can not be made',
      async (which) => {
        const target = globalThis as { WebSocket?: unknown };
        const fake = target.WebSocket;
        const broken = Object.assign(
          jest.fn(() => {
            throw new Error('Refused');
          }),
          { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }
        );
        if (which === 'the first') target.WebSocket = broken;
        else bridge.unreachable = true;
        expect(await follow()).toBe('connecting');
        if (which === 'a later') {
          target.WebSocket = broken;
          await pass(1_000);
        }
        expect(broken).toHaveBeenCalledTimes(1);
        expect(wallet.pairings).toEqual([CONNECTING, UNREACHABLE]);
        await expectNothingLeft();

        target.WebSocket = fake;
        bridge.unreachable = false;
        wallet.connections.retryPairing();
        await flush();
        expect(wallet.openSockets()).toHaveLength(1);
      }
    );

    it('when it could not be started', async () => {
      mockRandomFails = true;
      await follow();
      expect(wallet.pairings).toEqual([CONNECTING, UNREACHABLE]);
      await expectNothingLeft();
    });

    it('when a message can not be handled', async () => {
      const dapp = await dappA();
      await follow();
      const send = await dapp.prepare(A, {
        id: 1,
        jsonrpc: '2.0',
        method: 'wc_sessionRequest',
        params: [],
      });
      send();
      await flush();
      expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED]);
      await expectNothingLeft();
    });
  });

  describe('gives way to a newer link', () => {
    it('while it has no session request, and then shows nothing more', async () => {
      const dapp = await dappA();
      const other = await wallet.dapp('dapp-b', keyOf(2));
      await follow();
      await pass(30_000);
      expect(await follow(LINK_B)).toBe('connecting');
      expect(wallet.openSockets()).toHaveLength(1);
      expect([...wallet.openSockets()[0].topics]).toEqual([B]);

      await dapp.requestSession(A, 1);
      await pass(59_999);
      expect(asked()).toEqual([]);
      expect(wallet.pairings).toEqual([CONNECTING]);
      await wallet.propose(other, B, 2);
      expect(asked()).toEqual([[B, 2]]);
      expect(wallet.pairings).toEqual([CONNECTING, null]);
      await pass(60_000);
      expect(wallet.pairings).toEqual([CONNECTING, null]);
      expect(wallet.openSockets()).toHaveLength(1);
    });

    it('that names its topic with another key', async () => {
      const dapp = await wallet.dapp('dapp-a', keyOf(9));
      await follow();
      expect(await follow(linkTo(A, keyOf(9)))).toBe('connecting');
      expect(wallet.sockets()).toHaveLength(2);
      expect(wallet.openSockets()).toHaveLength(1);
      await wallet.propose(dapp, A, 1);
      expect(asked()).toEqual([[A, 1]]);
    });

    it('also after it failed', async () => {
      await follow();
      await pass(60_000);
      await follow(LINK_B);
      expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED, CONNECTING]);
      expect([...wallet.openSockets()[0].topics]).toEqual([B]);
    });

    it('in the last free place', async () => {
      store(
        Object.fromEntries(
          Array.from({ length: 9 }, (_, i) => [`topic-${i}`, keyOf(i + 10)])
        )
      );
      await follow();
      expect(await follow(LINK_B)).toBe('connecting');
      expect(wallet.openSockets()).toHaveLength(10);
    });

    it('but not once its session request is here', async () => {
      const dapp = await wallet.pair(A, keyOf(1), 1);
      expect(await follow(LINK_B)).toBe('busy');
      expect(await follow(LINK_A)).toBe('busy');
      expect(wallet.pairings).toEqual([CONNECTING, null]);
      expect(wallet.sockets()).toHaveLength(1);
      await approve();
      expect(await dapp.received()).toHaveLength(1);
    });

    it('but not to a link that is not valid', async () => {
      await follow();
      await expect(
        wallet.connections.pair(linkTo('', keyOf(2)))
      ).rejects.toThrow('Invalid WalletConnect v1 URI format');
      expect(wallet.pairings).toEqual([CONNECTING]);
      expect(wallet.openSockets()).toHaveLength(1);
    });
  });

  describe('followed twice', () => {
    it('keeps its one socket', async () => {
      await follow();
      await pass(30_000);
      expect(await follow()).toBe('connecting');
      expect(wallet.sockets()).toHaveLength(1);
      // The time it waits is counted from the last.
      await pass(59_999);
      expect(wallet.pairings).toEqual([CONNECTING]);
      await pass(1);
      expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED]);
    });

    it('does not wait for the next retry', async () => {
      bridge.unreachable = true;
      await follow();
      bridge.unreachable = false;
      await follow();
      expect(wallet.sockets()).toHaveLength(2);
      expect(wallet.openSockets()).toHaveLength(1);
      await pass(30_000);
      expect(wallet.sockets()).toHaveLength(2);
    });

    it('starts anew after it failed', async () => {
      const dapp = await dappA();
      await follow();
      await pass(60_000);
      expect(await follow()).toBe('connecting');
      await wallet.propose(dapp, A, 1);
      expect(wallet.pairings).toEqual([
        CONNECTING,
        UNANSWERED,
        CONNECTING,
        null,
      ]);
    });
  });

  describe('that is canceled', () => {
    it.each(['while its socket opens', 'while it waits to retry', 'open'])(
      '%s ends without a word and is forgotten',
      async (when) => {
        bridge.holding = when === 'while its socket opens';
        bridge.unreachable = when === 'while it waits to retry';
        await follow();
        bridge.holding = bridge.unreachable = false;
        wallet.connections.cancelPairing();
        expect(wallet.pairings).toEqual([CONNECTING, null]);
        wallet.connections.retryPairing();
        await flush();
        await expectNothingLeft();
      }
    );

    it('after it failed is forgotten', async () => {
      await follow();
      await pass(60_000);
      wallet.connections.cancelPairing();
      expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED, null]);
      wallet.connections.retryPairing();
      await flush();
      await expectNothingLeft();
    });

    it('shows no session request that was on its way', async () => {
      const dapp = await dappA();
      await follow();
      const { onmessage } = wallet.openSockets()[0];
      await dapp.requestSession(A, 1);
      wallet.connections.cancelPairing();
      onmessage?.({ data: '{"topic":"topic-a","type":"pub","payload":"{}"}' });
      await flush();
      await dapp.requestSession(A, 2);
      await flush();
      expect(asked()).toEqual([]);
      expect(wallet.pairings).toEqual([CONNECTING, null]);
    });

    it('stays when its session request is already here', async () => {
      await wallet.pair(A, keyOf(1), 1);
      wallet.connections.cancelPairing();
      await approve();
      expect(wallet.topics()).toEqual([A]);
    });
  });

  it('publishes one snapshot per state, and never says which link it is', async () => {
    const { connections } = wallet;
    const published: string[] = [];
    connections.subscribePairing(() => {
      expect(connections.getPairing()).toBe(connections.getPairing());
      published.push(JSON.stringify(connections.getPairing()));
    });
    const unsubscribed = jest.fn();
    connections.subscribePairing(unsubscribed)();
    bridge.unreachable = true;
    await follow();
    await pass(15_000);
    bridge.unreachable = false;
    connections.retryPairing();
    await flush();
    await pass(60_000);
    await follow(LINK_B);
    connections.cancelPairing();
    expect(published).toEqual([
      '{"phase":"connecting"}',
      '{"phase":"failed","reason":"unreachable"}',
      '{"phase":"connecting"}',
      '{"phase":"failed","reason":"unanswered"}',
      '{"phase":"connecting"}',
      'null',
    ]);
    for (const secret of [A, B, BRIDGE, keyOf(1), keyOf(2)])
      expect(published.join()).not.toContain(secret);
    expect(unsubscribed).not.toHaveBeenCalled();
  });

  it('logs nothing of the link', async () => {
    const logged = () =>
      JSON.stringify([
        ...jest.mocked(console.warn).mock.calls,
        ...jest.mocked(console.error).mock.calls,
      ]);
    bridge.unreachable = true;
    await follow();
    await pass(15_000);
    wallet.connections.retryPairing();
    await pass(15_000);
    expect(logged()).not.toBe('[]');
    for (const secret of [A, 'bridge.example', keyOf(1)])
      expect(logged()).not.toContain(secret);
  });

  it('is not what a stored connection is: that one goes on as before', async () => {
    store({ [A]: keyOf(1) });
    bridge.unreachable = true;
    wallet.connections.start();
    await flush();
    await pass(60_000);
    expect(wallet.sockets()).toHaveLength(6);
    expect(wallet.topics()).toEqual([A]);

    bridge.unreachable = false;
    appState('background');
    await flush();
    appState('active');
    await flush();
    expect(wallet.openSockets()).toHaveLength(1);
    // A normal close is not retried; the next return to the app opens it.
    wallet.openSockets()[0].close(1000);
    await pass(60_000);
    expect(wallet.sockets()).toHaveLength(7);
    expect(wallet.topics()).toEqual([A]);
    expect(wallet.pairings).toEqual([]);
  });
});
