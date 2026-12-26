// The app in the background. The bridge gives a message to a connected socket
// once and does not keep it, and the system may freeze or end the app at any
// time, so a native app holds no socket there: what is published meanwhile is
// kept by the bridge and arrives when the app is back.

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

import { Platform } from 'react-native';
import { FakeBridge, FakeWebSocket, installFakeBridge } from './fakeBridge';
import { hold, report, resetStorage } from './fakeStorage';
import {
  appState,
  APPROVAL,
  CONNECTING,
  controlAppState,
  ENDED_UPDATE,
  keyOf,
  linkTo,
  signRequest,
  store,
  storedKeys,
  UNANSWERED,
  UNREACHABLE,
  Wallet,
} from './harness';

const A = 'topic-a';
const LINK_A = linkTo(A, keyOf(1));
const SIGNED_7 = expect.objectContaining({ id: 7, result: ['signed'] });
/** What a network change is, for a wallet on Wi-Fi. */
const CHANGES: [string, () => void][] = [
  ['another network', () => report('cellular')],
  [
    'the same one, after a time without any',
    () => {
      report('none', false);
      report('wifi');
    },
  ],
];

describe('v1 connections and the background', () => {
  let bridge: FakeBridge;
  let wallet: Wallet;
  let restoreWebSocket: () => void;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    resetStorage();
    controlAppState('active');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    ({ bridge, restore: restoreWebSocket } = installFakeBridge());
    wallet = new Wallet(bridge);
    wallet.connections.start();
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
  const leave = async () => {
    appState('background');
    await flush();
  };
  const comeBack = async () => {
    appState('active');
    await flush();
  };
  /** An approved connection, and what its dApp publishes to. */
  const connect = async () => {
    const dapp = await wallet.pair(A, keyOf(1), 1);
    const approving = wallet.approve(A, 1);
    await pass(100);
    await approving;
    return { dapp, walletId: wallet.connections.session(A)!.clientId };
  };
  const follow = async () => {
    expect(await wallet.connections.pair(LINK_A)).toBe('connecting');
    await flush();
  };
  /** The app starts again, over the same stores. */
  const restart = async () => {
    wallet = await wallet.restart();
  };
  const shown = () => wallet.requests.map(({ id }) => id);
  const asked = () => wallet.proposals.map(({ id }) => id);

  it('closes every socket at once, with no timer', async () => {
    store({ 'topic-b': keyOf(2), 'topic-c': keyOf(3) });
    await restart();
    wallet.connections.start();
    await flush();
    await follow();
    expect(wallet.openSockets()).toHaveLength(3);
    const timers = jest.getTimerCount();
    appState('background');
    await Promise.resolve();
    expect(wallet.openSockets()).toEqual([]);
    expect(jest.getTimerCount()).toBe(timers);
    await comeBack();
    expect(wallet.openSockets()).toHaveLength(3);
  });

  it('gets a request that is published meanwhile when it is back, once', async () => {
    const { dapp, walletId } = await connect();
    const send = await dapp.prepare(walletId, signRequest(7));
    await leave();
    send();
    await flush();
    expect(shown()).toEqual([]);
    await comeBack();
    expect(shown()).toEqual([7]);
    await wallet.connections.approveRequest(A, 7, ['signed']);
    expect((await dapp.received()).slice(1)).toEqual([
      expect.objectContaining({ id: 7, result: ['signed'] }),
    ]);
  });

  it('gets the session request of a pairing that waited in the background', async () => {
    const dapp = await wallet.dapp('dapp-a', keyOf(1));
    await follow();
    await leave();
    await dapp.requestSession(A, 1);
    expect(asked()).toEqual([]);
    await comeBack();
    expect(asked()).toEqual([1]);
    expect(wallet.pairings).toEqual([CONNECTING, null]);

    // The bridge gives it again on every join: it stays the one request.
    await leave();
    await comeBack();
    expect(asked()).toEqual([1]);
    const approving = wallet.approve(A, 1);
    await pass(100);
    await approving;
    expect(await dapp.received()).toEqual([APPROVAL]);
  });

  it('gets the request also when the app was ended meanwhile', async () => {
    const { dapp, walletId } = await connect();
    const send = await dapp.prepare(walletId, signRequest(7));
    await leave();
    send();
    await restart();
    // Started by the system, in the background, it only reads what is stored.
    wallet.connections.start();
    await flush();
    expect(wallet.topics()).toEqual([A]);
    expect(wallet.sockets()).toHaveLength(1);
    expect(wallet.openSockets()).toEqual([]);
    await comeBack();
    expect(wallet.openSockets()).toHaveLength(1);
    expect(shown()).toEqual([7]);
  });

  it('would lose the request for good with a socket left open', async () => {
    // The web keeps its sockets in the background, so it stands in here for a
    // native app that does.
    jest.replaceProperty(Platform, 'OS', 'web');
    const { dapp, walletId } = await connect();
    const send = await dapp.prepare(walletId, signRequest(7));
    await leave();
    expect(wallet.openSockets()).toHaveLength(1);
    // The frozen app never gets to read what its socket is given.
    wallet.openSockets()[0].onmessage = null;
    send();
    await restart();
    wallet.connections.start();
    await comeBack();
    expect(wallet.topics()).toEqual([A]);
    expect(wallet.openSockets()).toHaveLength(1);
    expect(shown()).toEqual([]);
  });

  describe('an answer that is being sent', () => {
    /** Starts `answer`, leaves the app, and returns what the wallet sent then. */
    const leaveDuring = async (answer: () => Promise<unknown>) => {
      const before = bridge.log.length;
      const answering = answer();
      appState('background');
      await Promise.resolve();
      expect(wallet.openSockets()).toHaveLength(1);
      await pass(100);
      await answering;
      await flush();
      expect(wallet.openSockets()).toEqual([]);
      return bridge.log
        .slice(before)
        .filter(({ from }) => wallet.sockets().includes(from))
        .map(({ entry }) => entry);
    };

    it.each([
      [
        'the signatures',
        () => wallet.connections.approveRequest(A, 7, ['signed']),
        expect.objectContaining({ id: 7, result: ['signed'] }),
      ],
      [
        'a decline',
        () => wallet.connections.rejectRequest(A, 7, 'Declined'),
        expect.objectContaining({ id: 7, error: expect.anything() }),
      ],
      ['a disconnect', () => wallet.connections.disconnect(A), ENDED_UPDATE],
    ])('goes out before the socket closes: %s', async (_name, answer, sent) => {
      const { dapp } = await connect();
      expect(await leaveDuring(answer)).toEqual(['pub dapp-topic-a', 'close']);
      expect((await dapp.received()).slice(1)).toEqual([sent]);
    });

    it.each(['approval', 'decline'])(
      'goes out before the socket closes: the %s of a connection',
      async (answer) => {
        const dapp = await wallet.pair(A, keyOf(1), 1);
        expect(
          await leaveDuring(() =>
            answer === 'approval'
              ? wallet.approve(A, 1)
              : wallet.connections.rejectSession(A, 1)
          )
        ).toEqual(['pub dapp-topic-a', 'close']);
        expect(await dapp.received()).toEqual([
          answer === 'approval'
            ? APPROVAL
            : expect.objectContaining({ id: 1, error: expect.anything() }),
        ]);
        expect(storedKeys()).toHaveLength(answer === 'approval' ? 1 : 0);
      }
    );

    // React Native on Android runs no timer while the app is in the background.
    it.each(['a connection', 'signatures'])(
      'needs no timer to go out: the approval of %s',
      async (kind) => {
        const connecting = kind === 'a connection';
        const dapp = connecting
          ? await wallet.pair(A, keyOf(1), 1)
          : (await connect()).dapp;
        const before = (await dapp.received()).length;
        const [socket] = wallet.openSockets();
        const sending = jest.spyOn(socket, 'send');
        const answering = connecting
          ? wallet.approve(A, 1)
          : wallet.connections.approveRequest(A, 7, ['signed']);
        appState('background');
        for (let i = 0; i < 20; i++)
          await new Promise<void>((resolve) => process.nextTick(resolve));

        const sent = sending.mock.calls.map(([data]) => JSON.parse(data));
        expect(sent.map(({ type, topic }) => [type, topic])).toEqual([
          ...(connecting
            ? [['sub', wallet.connections.session(A)?.clientId]]
            : []),
          ['pub', 'dapp-topic-a'],
        ]);
        expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
        await answering;
        expect((await dapp.received()).slice(before)).toEqual([
          connecting
            ? APPROVAL
            : expect.objectContaining({ id: 7, result: ['signed'] }),
        ]);
      }
    );

    it('keeps the socket when the app is back before it was sent', async () => {
      const { dapp } = await connect();
      const answering = wallet.connections.approveRequest(A, 7, ['signed']);
      appState('background');
      await Promise.resolve();
      appState('active');
      await answering;
      await flush();
      expect(wallet.sockets()).toHaveLength(1);
      expect(wallet.openSockets()).toHaveLength(1);
      expect(await dapp.received()).toHaveLength(2);
    });

    it('closes the socket also when it could not be sent', async () => {
      await connect();
      const answering = wallet.connections.approveRequest(A, 7, ['signed']);
      const failed = expect(answering).rejects.toThrow();
      const [socket] = wallet.openSockets();
      socket.send = () => {
        throw new Error('Broken');
      };
      appState('background');
      await failed;
      await flush();
      expect(wallet.openSockets()).toEqual([]);
    });
  });

  describe('an answer that finds no open socket', () => {
    it('waits for the one that is opening after the return', async () => {
      const { dapp } = await connect();
      await leave();
      bridge.holding = true;
      appState('active');
      const answering = wallet.connections.approveRequest(A, 7, ['signed']);
      await flush();
      expect(await dapp.received()).toHaveLength(1);
      wallet.openSockets()[0].open();
      await answering;
      expect(await dapp.received()).toHaveLength(2);
    });

    it('waits for the return when it is given in the background', async () => {
      const { dapp } = await connect();
      await leave();
      const answering = wallet.connections.rejectRequest(A, 7, 'Expired');
      await pass(60_000);
      expect(wallet.openSockets()).toEqual([]);
      await comeBack();
      await answering;
      expect((await dapp.received()).slice(1)).toEqual([
        expect.objectContaining({ id: 7, error: expect.anything() }),
      ]);
    });

    it('fails when that socket can not be opened, or the wallet is wiped', async () => {
      await connect();
      await leave();
      bridge.unreachable = true;
      appState('active');
      await expect(
        wallet.connections.approveRequest(A, 7, ['signed'])
      ).rejects.toThrow('WebSocket not connected');
      await leave();
      const answering = expect(
        wallet.connections.rejectRequest(A, 7, 'Expired')
      ).rejects.toThrow('Connection is no longer open');
      await flush();
      await wallet.connections.resetForWipe();
      await answering;
    });

    it('does not wait for the return with signatures: the wallet may be locked by then', async () => {
      const { dapp } = await connect();
      await leave();
      let outcome: unknown = 'waiting';
      const answering = wallet.connections
        .approveRequest(A, 7, ['signed'])
        .then(() => 'sent', String)
        .then((end) => (outcome = end));
      await flush();
      expect(outcome).toBe('Error: WebSocket not connected');
      await comeBack();
      await answering;
      expect(await dapp.received()).toHaveLength(1);
    });

    it('does not wait for the return with the approval of a connection either', async () => {
      const dapp = await wallet.pair(A, keyOf(1), 1);
      await leave();
      let outcome: unknown = 'waiting';
      const answering = wallet
        .approve(A, 1)
        .then(() => 'sent', String)
        .then((end) => (outcome = end));
      await flush();
      expect(outcome).toBe('Error: WebSocket not connected');
      await comeBack();
      await pass(100);
      await answering;
      expect(await dapp.received()).toEqual([]);
      expect(wallet.topics()).toEqual([]);
      expect(storedKeys()).toEqual([]);
    });
  });

  describe('a socket that is held for an answer', () => {
    const HOUR = 3_600_000;
    /** The system freezes the app for `ms`: the clock goes on, no timer runs. */
    const freeze = (ms: number) => jest.setSystemTime(Date.now() + ms);
    /** The connection is gone, and neither side has noticed. */
    const die = (socket: FakeWebSocket) => {
      socket.send = () => {};
    };

    it('is open in the background until the last hold has ended', async () => {
      await connect();
      const releases = [1, 2].map(() => wallet.connections.holdSocket(A));
      await leave();
      releases[0]();
      releases[0]();
      expect(wallet.openSockets()).toHaveLength(1);
      releases[1]();
      expect(wallet.openSockets()).toEqual([]);
    });

    it('is replaced on the return after a long time, and the answer waits for the new one', async () => {
      const { dapp } = await connect();
      const [old] = wallet.openSockets();
      const release = wallet.connections.holdSocket(A);
      await leave();
      die(old);
      freeze(HOUR);
      bridge.holding = true;
      appState('active');
      const answering = wallet.connections.approveRequest(A, 7, ['signed']);
      await flush();
      expect(wallet.openSockets()).toHaveLength(2);
      expect(await dapp.received()).toHaveLength(1);
      wallet.openSockets()[1].open();
      await answering;
      release();
      await pass(100);
      expect((await dapp.received()).slice(1)).toEqual([SIGNED_7]);
      expect(wallet.openSockets()).toHaveLength(1);
      expect(old.readyState).toBe(FakeWebSocket.CLOSED);
      // The new one is as good as any: the next answer goes out at once.
      await wallet.connections.approveRequest(A, 8, ['signed']);
      expect(await dapp.received()).toHaveLength(3);
      expect(wallet.sockets()).toHaveLength(2);
    });

    it('is replaced also when the answer is ready before the app hears of the return', async () => {
      const { dapp } = await connect();
      const [old] = wallet.openSockets();
      const release = wallet.connections.holdSocket(A);
      await leave();
      die(old);
      freeze(HOUR);
      await wallet.connections.approveRequest(A, 7, ['signed']);
      expect((await dapp.received()).slice(1)).toEqual([SIGNED_7]);
      await comeBack();
      await pass(100);
      release();
      expect(wallet.sockets()).toHaveLength(2);
      expect(wallet.openSockets()).toHaveLength(1);
    });

    it('fails its answer when the new socket can not be opened', async () => {
      const { dapp } = await connect();
      const release = wallet.connections.holdSocket(A);
      await leave();
      die(wallet.openSockets()[0]);
      freeze(HOUR);
      bridge.unreachable = true;
      appState('active');
      await expect(
        wallet.connections.approveRequest(A, 7, ['signed'])
      ).rejects.toThrow('WebSocket not connected');
      release();
      expect(await dapp.received()).toHaveLength(1);
    });

    it('is kept on the return after a short time', async () => {
      const { dapp } = await connect();
      const release = wallet.connections.holdSocket(A);
      await leave();
      freeze(29_000);
      appState('active');
      await wallet.connections.approveRequest(A, 7, ['signed']);
      release();
      expect((await dapp.received()).slice(1)).toEqual([SIGNED_7]);
      expect(wallet.sockets()).toHaveLength(1);
    });

    describe('when the network changes in the background', () => {
      /** Connected on Wi-Fi, held, left, and the socket gone with the network. */
      const holdAndLeave = async () => {
        const { dapp } = await connect();
        report('wifi');
        const [old] = wallet.openSockets();
        const release = wallet.connections.holdSocket(A);
        await leave();
        die(old);
        return { dapp, old, release };
      };

      it.each(CHANGES)(
        'is replaced at once, and the answer waits for the new one: %s',
        async (_name, change) => {
          const { dapp, old, release } = await holdAndLeave();
          bridge.holding = true;
          change();
          const answering = wallet.connections.approveRequest(A, 7, ['signed']);
          await flush();
          expect(wallet.openSockets()).toHaveLength(2);
          expect(await dapp.received()).toHaveLength(1);
          wallet.openSockets()[1].open();
          await answering;
          expect((await dapp.received()).slice(1)).toEqual([SIGNED_7]);
          // Also before the timer of the switch, which waits for the return.
          release();
          expect(old.readyState).toBe(FakeWebSocket.CLOSED);
          expect(wallet.openSockets()).toEqual([]);
          expect(jest.getTimerCount()).toBe(0);
          expect(wallet.sockets()).toHaveLength(2);
        }
      );

      it.each(CHANGES)(
        'is not kept on the return after a short time: %s',
        async (_name, change) => {
          const { dapp, old, release } = await holdAndLeave();
          change();
          await comeBack();
          await wallet.connections.approveRequest(A, 7, ['signed']);
          release();
          await pass(100);
          expect((await dapp.received()).slice(1)).toEqual([SIGNED_7]);
          expect(old.readyState).toBe(FakeWebSocket.CLOSED);
          expect(wallet.sockets()).toHaveLength(2);
          expect(wallet.openSockets()).toHaveLength(1);
        }
      );

      // No timer has run since, so the new one has not taken over yet.
      it.each([
        ['before the app hears of the return', false],
        ['after the return', true],
      ])(
        'the new one is replaced too after a long time: an answer %s',
        async (_name, returned) => {
          const { dapp, release } = await holdAndLeave();
          report('cellular');
          await flush();
          const second = wallet.openSockets()[1];
          die(second);
          freeze(HOUR);
          bridge.holding = true;
          if (returned) appState('active');
          const answering = wallet.connections.approveRequest(A, 7, ['signed']);
          await flush();
          expect(await dapp.received()).toHaveLength(1);
          expect(wallet.sockets()).toHaveLength(3);
          wallet.sockets()[2].open();
          await answering;
          expect((await dapp.received()).slice(1)).toEqual([SIGNED_7]);
          if (!returned) appState('active');
          release();
          await pass(100);
          expect(second.readyState).toBe(FakeWebSocket.CLOSED);
          expect(wallet.openSockets()).toEqual([wallet.sockets()[2]]);
        }
      );

      it('closes with the one that is still opening when the hold ends', async () => {
        const { release } = await holdAndLeave();
        bridge.holding = true;
        report('cellular');
        expect(wallet.openSockets()).toHaveLength(2);
        release();
        expect(wallet.openSockets()).toEqual([]);
        await pass(60_000);
        expect(wallet.sockets()).toHaveLength(2);
        bridge.holding = false;
        await comeBack();
        expect(wallet.openSockets()).toHaveLength(1);
      });

      it('stays closed when it was closed before the hold', async () => {
        await connect();
        report('wifi');
        await leave();
        const release = wallet.connections.holdSocket(A);
        report('cellular');
        await pass(60_000);
        expect(wallet.sockets()).toHaveLength(1);
        release();
      });
    });

    it('closes once a connection is approved, before that is stored', async () => {
      const dapp = await wallet.pair(A, keyOf(1), 1);
      const release = wallet.connections.holdSocket(A);
      const storing = hold('slotWrite');
      const approving = wallet.approve(A, 1);
      await leave();
      await storing.reached;
      const open = wallet.openSockets();
      storing.release();
      await approving;
      release();
      expect(open).toEqual([]);
      expect(await dapp.received()).toEqual([APPROVAL]);
      await comeBack();
      expect(wallet.openSockets()).toHaveLength(1);
    });

    it.each([
      ['a disconnect', () => wallet.connections.disconnect(A)],
      ['a wipe', () => wallet.connections.resetForWipe()],
    ])('closes with its connection: %s', async (_name, end) => {
      await connect();
      const release = wallet.connections.holdSocket(A);
      await leave();
      await end();
      expect(wallet.openSockets()).toEqual([]);
      release();
      await comeBack();
      expect(wallet.sockets()).toHaveLength(1);
    });

    it('closes with its connection: a decline', async () => {
      await wallet.pair(A, keyOf(1), 1);
      const release = wallet.connections.holdSocket(A);
      await leave();
      await wallet.connections.rejectSession(A, 1);
      expect(wallet.openSockets()).toEqual([]);
      release();
      await comeBack();
      expect(wallet.sockets()).toHaveLength(1);
    });
  });

  it('opens nothing in the background, whatever would open a socket', async () => {
    await connect();
    report('wifi');
    await leave();
    const made = wallet.sockets().length;
    report('none', false);
    report('wifi');
    report('cellular');
    expect(wallet.connections.wake(A)).toBe(true);
    await pass(120_000);
    expect(wallet.sockets()).toHaveLength(made);
    expect(jest.getTimerCount()).toBe(0);
    await comeBack();
    expect(wallet.sockets()).toHaveLength(made + 1);
    expect(wallet.openSockets()).toHaveLength(1);
  });

  it('drops a retry in the background, and starts with fresh ones', async () => {
    await connect();
    bridge.unreachable = true;
    wallet.openSockets()[0].close(1006);
    await pass(6_000);
    const before = wallet.sockets().length;
    await leave();
    await pass(60_000);
    expect(wallet.sockets()).toHaveLength(before);
    await comeBack();
    await pass(60_000);
    // One socket for the return, and five retries.
    expect(wallet.sockets()).toHaveLength(before + 6);
    expect(wallet.topics()).toEqual([A]);
  });

  it('keeps its socket while the app is only inactive', async () => {
    await connect();
    appState('inactive');
    await pass(60_000);
    appState('active');
    await flush();
    expect(wallet.sockets()).toHaveLength(1);
    expect(wallet.openSockets()).toHaveLength(1);
  });

  it('replaces its socket when the network changes in front', async () => {
    await connect();
    report('wifi');
    report('cellular');
    await pass(100);
    expect(wallet.sockets()).toHaveLength(2);
    expect(wallet.openSockets()).toHaveLength(1);
  });

  describe('an answer after the network has changed in front', () => {
    const connectOnWifi = async () => {
      const { dapp } = await connect();
      report('wifi');
      return dapp;
    };
    const sign = (id: number) =>
      wallet.connections.approveRequest(A, id, ['signed']);
    /** Which of the wallet's sockets each message to the dApp went out on. */
    const sentOn = () =>
      bridge.log
        .filter(({ entry }) => entry === 'pub dapp-topic-a')
        .map(({ from }) => wallet.sockets().indexOf(from));

    describe.each(CHANGES)('to %s', (_name, change) => {
      it.each([
        ['signatures', () => sign(7), SIGNED_7],
        [
          'a decline',
          () => wallet.connections.rejectRequest(A, 7, 'Declined'),
          expect.objectContaining({ id: 7, error: expect.anything() }),
        ],
      ])('waits for the new socket: %s', async (_kind, answer, sent) => {
        const dapp = await connectOnWifi();
        bridge.holding = true;
        change();
        const answering = answer();
        await flush();
        expect(wallet.openSockets()).toHaveLength(2);
        expect(await dapp.received()).toEqual([APPROVAL]);
        wallet.sockets()[1].open();
        await answering;
        await pass(100);
        expect(await dapp.received()).toEqual([APPROVAL, sent]);
        expect(sentOn()).toEqual([0, 1]);
      });

      it('waits for the new socket: the approval of a connection', async () => {
        const dapp = await wallet.pair(A, keyOf(1), 1);
        report('wifi');
        bridge.holding = true;
        change();
        const approving = wallet.approve(A, 1);
        await flush();
        expect(wallet.openSockets()).toHaveLength(2);
        expect(await dapp.received()).toEqual([]);
        wallet.sockets()[1].open();
        await pass(100);
        await approving;
        expect(await dapp.received()).toEqual([APPROVAL]);
        expect(sentOn()).toEqual([1]);
        expect(wallet.topics()).toEqual([A]);
      });
    });

    it('fails when the new socket can not be opened', async () => {
      const dapp = await connectOnWifi();
      bridge.unreachable = true;
      report('cellular');
      await expect(sign(7)).rejects.toThrow('WebSocket not connected');
      expect(await dapp.received()).toEqual([APPROVAL]);
    });

    it('fails when the new socket is lost while the answer waits for it', async () => {
      const dapp = await connectOnWifi();
      bridge.holding = true;
      report('cellular');
      const failed = expect(sign(7)).rejects.toThrow('WebSocket not connected');
      await flush();
      wallet.sockets()[1].close(1006);
      await failed;
      expect(await dapp.received()).toEqual([APPROVAL]);
    });

    it('goes out at once when the new socket has taken over', async () => {
      const dapp = await connectOnWifi();
      report('cellular');
      await pass(100);
      bridge.holding = true;
      await sign(7);
      expect(await dapp.received()).toEqual([APPROVAL, SIGNED_7]);
      expect(sentOn()).toEqual([0, 1]);
      expect(wallet.sockets()).toHaveLength(2);
    });

    it('waits for the last socket when the network changes again while one opens', async () => {
      const dapp = await connectOnWifi();
      bridge.holding = true;
      report('cellular');
      const answering = sign(7);
      await flush();
      report('wifi');
      await flush();
      expect(wallet.sockets()[1].readyState).toBe(FakeWebSocket.CLOSED);
      expect(await dapp.received()).toEqual([APPROVAL]);
      wallet.sockets()[2].open();
      await answering;
      await pass(100);
      expect(await dapp.received()).toEqual([APPROVAL, SIGNED_7]);
      expect(sentOn()).toEqual([0, 2]);
      expect(wallet.sockets()).toHaveLength(3);
    });

    it('waits for the newest socket when the network changes again before one took over', async () => {
      const dapp = await connectOnWifi();
      bridge.holding = true;
      report('cellular');
      wallet.sockets()[1].open();
      await pass(99);
      report('wifi');
      const answering = sign(7);
      await flush();
      expect(await dapp.received()).toEqual([APPROVAL]);
      wallet.sockets()[2].open();
      await answering;
      await pass(100);
      expect(await dapp.received()).toEqual([APPROVAL, SIGNED_7]);
      expect(sentOn()).toEqual([0, 2]);
      expect(wallet.openSockets()).toEqual([wallet.sockets()[2]]);
    });
  });

  it('leaves the sockets of the web as they are', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    await connect();
    const [socket] = wallet.openSockets();
    await leave();
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    await comeBack();
    expect(wallet.sockets()).toEqual([socket]);
  });

  describe('a pairing', () => {
    it('ends unanswered when its time is over in the background', async () => {
      await follow();
      await leave();
      await pass(60_000);
      expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED]);
      await comeBack();
      expect(wallet.sockets()).toHaveLength(1);
    });

    it('ends unanswered on the return when the app was frozen meanwhile', async () => {
      await follow();
      await leave();
      // The clock went on, and the timers did not.
      jest.setSystemTime(Date.now() + 60_000);
      await comeBack();
      expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED]);
      expect(wallet.sockets()).toHaveLength(1);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('goes on when its link is followed again, though its time was over', async () => {
      const dapp = await wallet.dapp('dapp-a', keyOf(1));
      await follow();
      await leave();
      await dapp.requestSession(A, 1);
      jest.setSystemTime(Date.now() + 3_600_000);
      // The link is heard of before the return.
      await follow();
      expect(wallet.pairings).toEqual([CONNECTING]);
      await comeBack();
      expect(asked()).toEqual([1]);
      expect(wallet.pairings).toEqual([CONNECTING, null]);
      expect(wallet.sockets()).toHaveLength(2);
    });

    it('goes on trying after the return', async () => {
      bridge.unreachable = true;
      await follow();
      await leave();
      await comeBack();
      await pass(14_999);
      expect(wallet.pairings).toEqual([CONNECTING]);
      await pass(1);
      expect(wallet.pairings).toEqual([CONNECTING, UNREACHABLE]);
    });

    it.each(['background', 'inactive'] as const)(
      'of a link that is followed while the app is %s waits for the app',
      async (state) => {
        const dapp = await wallet.dapp('dapp-a', keyOf(1));
        await dapp.requestSession(A, 1);
        controlAppState(state);
        await restart();
        // The link may come before anything has started the connections.
        await follow();
        await pass(5_000);
        expect(wallet.sockets()).toEqual([]);
        expect(wallet.pairings).toEqual([CONNECTING]);
        await comeBack();
        expect(wallet.openSockets()).toHaveLength(1);
        expect(asked()).toEqual([1]);
      }
    );
  });

  it('refuses a request it can not take once, however often it comes', async () => {
    const { dapp, walletId } = await connect();
    await leave();
    (
      await dapp.prepare(walletId, {
        id: 7,
        jsonrpc: '2.0',
        method: 'eth_sign',
        params: [],
      })
    )();
    (
      await dapp.prepare(walletId, { ...signRequest(8), params: ['nonsense'] })
    )();
    for (let i = 0; i < 3; i++) {
      await comeBack();
      await leave();
    }
    expect((await dapp.received()).slice(1)).toEqual([
      expect.objectContaining({ id: 7, error: expect.anything() }),
      expect.objectContaining({ id: 8, error: expect.anything() }),
    ]);
  });
});
