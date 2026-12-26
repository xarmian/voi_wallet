// A dApp's connection can die without the bridge noticing, and the answer that
// is published to it is lost. So the wallet sends its last answer once more when
// the app is back in front: the same bytes, and only while nothing newer came.

jest.mock('@/platform', () => require('./fakeStorage').platform);
jest.mock(
  '@react-native-async-storage/async-storage',
  () => require('./fakeStorage').asyncStorage
);
const mockAccounts = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: () => mockAccounts() },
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
jest.mock('../protocol', () => {
  const actual = jest.requireActual('../protocol');
  return {
    ...actual,
    encryptResponse: jest.fn(actual.encryptResponse),
    decryptRequest: jest.fn(actual.decryptRequest),
  };
});

import { Platform } from 'react-native';
import { AppLockSignal } from '@/services/secure/appLockState';
import { useRemoteSignerStore } from '@/store/remoteSignerStore';
import { proposalArrival, requestArrival } from '../../arrivalItems';
import { feedQueue } from '../../feedQueue';
import type { RequestRef } from '../../requestCoordinator';
import { RequestQueue } from '../../requestQueue';
import { DEFAULT_PEER_META } from '../config';
import { WalletConnectV1Connections } from '../connections';
import { decryptRequest, encryptResponse } from '../protocol';
import {
  WalletConnectV1Event,
  type WalletConnectV1Request,
  type WalletConnectV1Response,
} from '../types';
import {
  FakeBridge,
  FakeDapp,
  FakeWebSocket,
  installFakeBridge,
} from './fakeBridge';
import { report, resetStorage, rows, secure } from './fakeStorage';
import {
  appState,
  APPROVAL,
  controlAppState,
  ENDED_UPDATE,
  keyOf,
  linkTo,
  ONLINE_UPDATE,
  rowKey,
  signRequest,
  storedRow,
  Wallet,
} from './harness';

const A = 'topic-a';
const B = 'topic-b';
const WAIT = 300;
const WITHIN = 5 * 60_000;
const SIGNED_7 = expect.objectContaining({ id: 7, result: ['signed'] });

describe('the last answer of a v1 connection', () => {
  let bridge: FakeBridge;
  let wallet: Wallet;
  let restoreWebSocket: () => void;
  let received: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    resetStorage();
    controlAppState('active');
    mockAccounts.mockResolvedValue([{ address: 'ADDR' }]);
    for (const level of ['log', 'info', 'debug', 'warn', 'error'] as const)
      jest.spyOn(console, level).mockImplementation(() => {});
    ({ bridge, restore: restoreWebSocket } = installFakeBridge());
    received = jest.spyOn(bridge, 'receive');
    wallet = new Wallet(bridge);
    wallet.connections.start();
  });

  afterEach(async () => {
    await wallet.close();
    expect(jest.getTimerCount()).toBe(0);
    useRemoteSignerStore.setState({ appMode: 'wallet' });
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
  const connect = async (topic = A, n = 1, site?: string) => {
    const dapp = await wallet.dapp(`dapp-${topic}`, keyOf(n));
    if (site) dapp.site = site;
    await wallet.connections.pair(linkTo(topic, keyOf(n)));
    await wallet.propose(dapp, topic, n);
    await wallet.approve(topic, n);
    await flush();
    return { dapp, walletId: wallet.connections.session(topic)!.clientId };
  };
  const sign = (id = 7) => wallet.connections.approveRequest(A, id, ['signed']);
  /** Connected on topic A, asked for a signature there, and signed. */
  const connectAndSign = async () => {
    const connected = await connect();
    const again = await ask(connected, 7);
    await sign();
    return { ...connected, again };
  };
  /** The returned function publishes the same bytes again. */
  const ask = async (
    { dapp, walletId }: { dapp: FakeDapp; walletId: string },
    id: number
  ): Promise<() => void> => {
    const send = await dapp.prepare(walletId, signRequest(id));
    send();
    await flush();
    return send;
  };
  /** What the wallet has published on `topic`: the payloads, as sent. */
  const published = (topic = `dapp-${A}`): string[] =>
    received.mock.calls
      .filter(([from]) => wallet.sockets().includes(from as FakeWebSocket))
      .map(([, data]) => JSON.parse(data as string))
      .filter((message) => message.type === 'pub' && message.topic === topic)
      .map(({ payload }) => payload);
  /** What the dApp has read of the wallet, except the first approval. */
  const answers = async (
    dapp: FakeDapp
  ): Promise<(WalletConnectV1Request | WalletConnectV1Response)[]> =>
    (await dapp.received()).slice(1);
  /** Every arrival goes to the review queue, as in the app. */
  const feedArrivals = () => {
    jest
      .spyOn(WalletConnectV1Connections, 'getInstance')
      .mockReturnValue(wallet.connections);
    const queue = new RequestQueue({
      coordinator: { isOpen: () => true, subscribe: () => () => {} },
    });
    const sessions = () =>
      wallet.connections.sessions().map((session) => ({
        topic: session.handshakeTopic,
        peerMetadata: session.peerMeta ?? undefined,
      }));
    const ref = (
      version: 1 | 2,
      kind: RequestRef['kind'],
      { topic, id }: { topic: string; id: number }
    ): RequestRef => ({ version, kind, topic, id });
    wallet.connections.on(WalletConnectV1Event.CALL_REQUEST, (event) =>
      feedQueue(
        requestArrival({
          ref: ref(1, 'request', event),
          requestEvent: {},
          firstSeenMs: 0,
          sessions,
        }),
        { queue }
      )
    );
    wallet.connections.on(WalletConnectV1Event.SESSION_REQUEST, (event) =>
      feedQueue(
        proposalArrival({
          ref: ref(1, 'proposal', event),
          payload: {},
          metadata: event.peerMeta,
          firstSeenMs: 0,
        }),
        { queue }
      )
    );
    return {
      v2: (url: string | undefined) =>
        feedQueue(
          proposalArrival({
            ref: ref(2, 'proposal', { topic: 'v2', id: 1 }),
            payload: {},
            metadata: { name: 'dApp', url },
            firstSeenMs: 0,
          }),
          { queue }
        ),
    };
  };

  describe('goes out once more on the return', () => {
    it('signatures: the same bytes, once, with nothing signed or encrypted', async () => {
      const { dapp } = await connectAndSign();
      const [, sent] = published();
      const encrypted = jest.mocked(encryptResponse).mock.calls.length;
      const read = mockAccounts.mock.calls.length;
      await leave();
      await comeBack();
      await pass(WAIT - 1);
      expect(published()).toHaveLength(2);
      await pass(1);
      expect(published().slice(1)).toEqual([sent, sent]);
      expect(await answers(dapp)).toEqual([SIGNED_7, SIGNED_7]);
      expect(encryptResponse).toHaveBeenCalledTimes(encrypted);
      expect(mockAccounts).toHaveBeenCalledTimes(read);

      await leave();
      await comeBack();
      await pass(60_000);
      expect(published()).toHaveLength(3);
    });

    it('the approval of a connection: the same bytes, once', async () => {
      const { dapp } = await connect();
      const [sent] = published();
      const encrypted = jest.mocked(encryptResponse).mock.calls.length;
      await leave();
      await comeBack();
      await pass(WAIT - 1);
      expect(published()).toEqual([sent]);
      await pass(1);
      expect(published()).toEqual([sent, sent]);
      expect(await dapp.received()).toEqual([APPROVAL, APPROVAL]);
      expect(encryptResponse).toHaveBeenCalledTimes(encrypted);

      await leave();
      await comeBack();
      await pass(60_000);
      expect(published()).toHaveLength(2);
    });

    it.each([
      ['whose socket is closed then', false],
      ['whose socket stays open until the return', true],
    ])(
      'an answer that was sent in the background, %s',
      async (_name, isHeld) => {
        await ask(await connect(), 7);
        const release = wallet.connections.holdSocket(A);
        await leave();
        await sign();
        if (!isHeld) release();
        await pass(10_000);
        expect(published()).toHaveLength(2);
        await comeBack();
        expect(wallet.sockets()).toHaveLength(isHeld ? 1 : 2);
        await pass(WAIT - 1);
        expect(published()).toHaveLength(2);
        await pass(1);
        const [, sent, ...repeats] = published();
        expect(repeats).toEqual([sent]);
        release();
      }
    );

    it('only the last answer', async () => {
      await ask(await connectAndSign(), 8);
      await sign(8);
      const [, , sent] = published();
      await leave();
      await comeBack();
      await pass(60_000);
      expect(published().slice(3)).toEqual([sent]);
    });

    it('not a new answer in place of the one that was due', async () => {
      const connected = await connectAndSign();
      await leave();
      await comeBack();
      await ask(connected, 8);
      await sign(8);
      await pass(60_000);
      expect(published()).toHaveLength(3);
      await leave();
      await comeBack();
      await pass(60_000);
      expect(published()).toHaveLength(4);
    });
  });

  describe('within five minutes', () => {
    it.each([
      ['goes out at the limit', WITHIN, 1],
      ['does not go out after it', WITHIN + 1, 0],
      ['does not go out when the clock went back', -1, 0],
    ])('%s', async (_name, age, repeats) => {
      await connectAndSign();
      const sentAt = Date.now();
      await leave();
      jest.setSystemTime(sentAt + age - WAIT);
      await comeBack();
      await pass(WAIT);
      expect(published()).toHaveLength(2 + repeats);
      // Forgotten for good, whatever the clock says later.
      jest.setSystemTime(sentAt + 1_000);
      await pass(60_000);
      wallet.openSockets()[0].close(1006);
      await pass(60_000);
      expect(published()).toHaveLength(2 + repeats);
    });
  });

  describe('waits', () => {
    it('for the next open when the socket is lost, and goes out once', async () => {
      await connectAndSign();
      await leave();
      await comeBack();
      await pass(100);
      wallet.openSockets()[0].close(1006);
      await pass(1_000 + WAIT - 1);
      expect(published()).toHaveLength(2);
      await pass(1);
      expect(published()).toHaveLength(3);
      wallet.openSockets()[0].close(1006);
      await pass(60_000);
      expect(published()).toHaveLength(3);
    });

    it('as long as the socket took to open', async () => {
      await connectAndSign();
      await leave();
      bridge.holding = true;
      await comeBack();
      await pass(2_000);
      wallet.openSockets()[0].open();
      await pass(1_999);
      expect(published()).toHaveLength(2);
      await pass(1);
      expect(published()).toHaveLength(3);
    });

    it('as long as a socket that stayed open once took', async () => {
      bridge.holding = true;
      const dapp = new FakeDapp(`dapp-${A}`, keyOf(1));
      wallet.dappSockets.push(dapp.socket);
      const opening = dapp.open();
      dapp.socket.open();
      await opening;
      await wallet.connections.pair(linkTo(A, keyOf(1)));
      await pass(2_000);
      wallet.openSockets()[0].open();
      await wallet.propose(dapp, A, 1);
      await wallet.approve(A, 1);
      const release = wallet.connections.holdSocket(A);
      await leave();
      await comeBack();
      await pass(1_999);
      expect(published()).toHaveLength(1);
      await pass(1);
      expect(published()).toHaveLength(2);
      release();
    });

    it('anew when another socket opens', async () => {
      await connectAndSign();
      report('wifi');
      await leave();
      await comeBack();
      await pass(200);
      report('cellular');
      await flush();
      await pass(WAIT - 1);
      expect(published()).toHaveLength(2);
      await pass(1);
      expect(published()).toHaveLength(3);
    });

    it('for the socket that takes over: the old one may be dead', async () => {
      await connectAndSign();
      report('wifi');
      await leave();
      await comeBack();
      bridge.holding = true;
      report('cellular');
      await pass(400);
      expect(published()).toHaveLength(2);
      const next = wallet.openSockets()[1];
      next.open();
      await pass(400);
      expect(published()).toHaveLength(3);
      expect(received.mock.calls.slice(-1)[0][0]).toBe(next);
    });

    it('for nothing that is still being read: what is new ends it at once', async () => {
      const connected = await connectAndSign();
      await leave();
      await comeBack();
      let read: () => void = () => {};
      const reading = new Promise<void>((resolve) => {
        read = resolve;
      });
      const { decryptRequest: decrypt } = jest.requireActual('../protocol');
      jest
        .mocked(decryptRequest)
        .mockImplementationOnce(async (payload, key) => {
          await reading;
          return decrypt(payload, key);
        });
      await ask(connected, 8);
      expect(jest.getTimerCount()).toBe(0);
      await pass(10_000);
      read();
      await flush();
      expect(wallet.requests.map(({ id }) => id)).toEqual([7, 8]);
      expect(published()).toHaveLength(2);
    });
  });

  describe('is forgotten', () => {
    type Connected = Awaited<ReturnType<typeof connectAndSign>>;
    /** Whether the answer goes out again although `happen` came before. */
    const isRepeatedAfter = async (
      happen: (connected: Connected) => unknown,
      when: 'before leaving' | 'during the wait'
    ): Promise<boolean> => {
      const connected = await connectAndSign();
      if (when === 'before leaving') await happen(connected);
      await flush();
      await leave();
      await comeBack();
      if (when === 'during the wait') await happen(connected);
      await flush();
      // The end of a session is published too, and is no answer.
      const before = published().length;
      await pass(60_000);
      await leave();
      await comeBack();
      await pass(60_000);
      return published().length > before;
    };
    const TIMES = ['before leaving', 'during the wait'] as const;

    describe.each(TIMES)('%s', (when) => {
      it('by a new request on its connection', async () => {
        const repeated = await isRepeatedAfter(
          (connected) => ask(connected, 8),
          when
        );
        expect(repeated).toBe(false);
        expect(wallet.requests.map(({ id }) => id)).toEqual([7, 8]);
      });

      it('by a session update of its website', async () => {
        const update = {
          id: 99,
          jsonrpc: '2.0' as const,
          method: 'wc_sessionUpdate',
          params: [{ approved: true, chainId: 416001, accounts: ['ADDR'] }],
        };
        expect(
          await isRepeatedAfter(async ({ dapp, walletId }) => {
            (await dapp.prepare(walletId, update))();
          }, when)
        ).toBe(false);
      });

      it.each([
        ['is no message', 'nonsense'],
        [
          'can not be decrypted',
          JSON.stringify({ data: '00', hmac: '00', iv: '00' }),
        ],
      ])('by a payload that %s', async (_name, payload) => {
        expect(
          await isRepeatedAfter(({ dapp, walletId: topic }) => {
            dapp.socket.send(JSON.stringify({ topic, type: 'pub', payload }));
          }, when)
        ).toBe(false);
      });

      it('by a disconnect', async () => {
        expect(
          await isRepeatedAfter(() => wallet.connections.disconnect(A), when)
        ).toBe(false);
      });

      it('when the website ends the session', async () => {
        expect(
          await isRepeatedAfter(async ({ dapp, walletId }) => {
            const end = {
              id: 99,
              jsonrpc: '2.0' as const,
              method: 'wc_sessionUpdate',
              params: [{ approved: false }],
            };
            (await dapp.prepare(walletId, end))();
          }, when)
        ).toBe(false);
        expect(wallet.topics()).toEqual([]);
      });

      it('by a wipe', async () => {
        expect(
          await isRepeatedAfter(() => wallet.connections.resetForWipe(), when)
        ).toBe(false);
      });

      it('when the signer mode is switched', async () => {
        expect(
          await isRepeatedAfter(
            () => useRemoteSignerStore.setState({ appMode: 'signer' }),
            when
          )
        ).toBe(false);
      });

      it.each([
        ['by a v2 arrival of its website', 'https://dapp.example/b', false],
        ['by a v2 arrival of a website without a URL', undefined, false],
        ['not by one of another website', 'https://other.example', true],
      ])('%s', async (_name, url, repeated) => {
        const { v2 } = feedArrivals();
        expect(await isRepeatedAfter(() => v2(url), when)).toBe(repeated);
      });

      it.each([
        ['by a request of its website', undefined, false],
        ['not by a request of another one', 'https://other.example', true],
      ])('%s, on another connection', async (_name, site, repeated) => {
        const other = await connect(B, 2, site);
        feedArrivals();
        expect(await isRepeatedAfter(() => ask(other, 8), when)).toBe(repeated);
      });

      it.each([
        ['by a new connection of its website', undefined, false],
        ['not by one of another website', 'https://other.example', true],
      ])('%s', async (_name, site, repeated) => {
        feedArrivals();
        expect(
          await isRepeatedAfter(async () => {
            const dapp = await wallet.dapp('dapp-b', keyOf(2));
            if (site) dapp.site = site;
            await wallet.connections.pair(linkTo(B, keyOf(2)));
            await wallet.propose(dapp, B, 2);
          }, when)
        ).toBe(repeated);
      });

      it('by a new request with the id of an old one', async () => {
        expect(
          await isRepeatedAfter((connected) => ask(connected, 7), when)
        ).toBe(false);
      });

      it('not by a request that comes again', async () => {
        feedArrivals();
        expect(await isRepeatedAfter(({ again }) => again(), when)).toBe(true);
        expect(wallet.requests.map(({ id }) => id)).toEqual([7, 7]);
      });

      it('not by a lock', async () => {
        AppLockSignal.setUnlocked(true);
        expect(
          await isRepeatedAfter(() => AppLockSignal.setUnlocked(false), when)
        ).toBe(true);
      });
    });

    it('by a new request that the bridge kept, which comes first', async () => {
      const { dapp, walletId } = await connectAndSign();
      const send = await dapp.prepare(walletId, signRequest(8));
      await leave();
      send();
      await comeBack();
      await pass(60_000);
      expect(wallet.requests.map(({ id }) => id)).toEqual([7, 8]);
      expect(published()).toHaveLength(2);
    });

    it('by a request of its website that the bridge kept on another connection', async () => {
      const other = await connect(B, 2);
      await connectAndSign();
      feedArrivals();
      await leave();
      await ask(other, 8);
      await comeBack();
      await pass(60_000);
      expect(wallet.requests.map(({ id }) => id)).toEqual([7, 8]);
      expect(published()).toHaveLength(2);
    });

    it('by any new arrival when its own website can not be read', async () => {
      const connected = await connect(A, 1, 'nonsense');
      await ask(connected, 7);
      await sign();
      await feedArrivals().v2('https://other.example');
      await leave();
      await comeBack();
      await pass(60_000);
      expect(published()).toHaveLength(2);
    });

    describe('when a newer request came before the answer', () => {
      const isRepeated = async (): Promise<boolean> => {
        await sign();
        const before = published().length;
        await leave();
        await comeBack();
        await pass(60_000);
        return published().length > before;
      };

      it('on the same connection', async () => {
        const connected = await connect();
        feedArrivals();
        await ask(connected, 7);
        await ask(connected, 8);
        expect(await isRepeated()).toBe(false);
      });

      it('and the older one comes again', async () => {
        const connected = await connect();
        const again = await ask(connected, 7);
        await ask(connected, 8);
        again();
        await flush();
        expect(await isRepeated()).toBe(false);
      });

      it.each([
        ['of its website', undefined, false],
        ['not of another website', 'https://other.example', true],
      ])('on another connection, %s', async (_name, site, repeated) => {
        const other = await connect(B, 2, site);
        const connected = await connect();
        feedArrivals();
        await ask(connected, 7);
        await ask(other, 8);
        expect(await isRepeated()).toBe(repeated);
      });

      it('over v2', async () => {
        const connected = await connect();
        const { v2 } = feedArrivals();
        await ask(connected, 7);
        await v2('https://dapp.example');
        expect(await isRepeated()).toBe(false);
      });

      it('but not when it is the newer one that is answered', async () => {
        const connected = await connect();
        const { v2 } = feedArrivals();
        await v2('https://dapp.example');
        const again = await ask(connected, 6);
        await ask(connected, 7);
        again();
        await flush();
        expect(await isRepeated()).toBe(true);
      });
    });

    it('not by the requests that the bridge gives again on every join', async () => {
      const { dapp, walletId } = await connect();
      const send = await dapp.prepare(walletId, signRequest(7));
      await leave();
      send();
      await comeBack();
      expect(wallet.requests.map(({ id }) => id)).toEqual([7]);
      await sign();
      await leave();
      await comeBack();
      await pass(WAIT);
      expect(wallet.requests.map(({ id }) => id)).toEqual([7, 7]);
      const [, sent, ...repeats] = published();
      expect(repeats).toEqual([sent]);
    });

    it.each([
      ['a disconnect', () => wallet.connections.disconnect(A)],
      ['a wipe', () => wallet.connections.resetForWipe()],
      ['a switch', () => useRemoteSignerStore.setState({ appMode: 'signer' })],
    ])('with its timer, at once: %s', async (_name, happen) => {
      await connectAndSign();
      await leave();
      await comeBack();
      expect(jest.getTimerCount()).toBe(1);
      void happen();
      expect(jest.getTimerCount()).toBe(0);
      await flush();
    });

    it('when the app goes to the background again before it went out', async () => {
      await connectAndSign();
      await leave();
      await comeBack();
      await pass(WAIT - 1);
      await leave();
      expect(jest.getTimerCount()).toBe(0);
      await comeBack();
      await pass(60_000);
      expect(published()).toHaveLength(2);
    });
  });

  describe('is not repeated', () => {
    const returnTwice = async () => {
      for (let i = 0; i < 2; i++) {
        await leave();
        await comeBack();
        await pass(60_000);
      }
    };

    it('when it was not sent the first time', async () => {
      await connect();
      await returnTwice();
      const before = published().length;
      const [socket] = wallet.openSockets();
      socket.send = () => {
        throw new Error('Broken');
      };
      await expect(sign()).rejects.toThrow('Broken');
      await returnTwice();
      expect(published()).toHaveLength(before);
    });

    it('when a request is declined', async () => {
      await connect();
      await returnTwice();
      const before = published().length;
      await wallet.connections.rejectRequest(A, 7, 'Declined');
      await returnTwice();
      expect(published()).toHaveLength(before + 1);
    });

    it('when a request is refused that nobody is shown', async () => {
      const { dapp, walletId } = await connect();
      await returnTwice();
      const before = published().length;
      (
        await dapp.prepare(walletId, {
          ...signRequest(8),
          method: 'eth_sign',
        })
      )();
      await flush();
      await returnTwice();
      expect(published()).toHaveLength(before + 1);
    });

    it('when a connection is declined', async () => {
      const dapp = await wallet.pair(A, keyOf(1), 1);
      await wallet.connections.rejectSession(A, 1);
      await returnTwice();
      expect(await dapp.received()).toEqual([
        expect.objectContaining({ id: 1, error: expect.anything() }),
      ]);
    });

    it('on the web, which never closes its sockets', async () => {
      jest.replaceProperty(Platform, 'OS', 'web');
      await connectAndSign();
      await returnTwice();
      report('wifi');
      report('cellular');
      await pass(60_000);
      expect(published()).toHaveLength(2);
    });
  });

  describe('a connection that is restored', () => {
    const restart = async () => {
      wallet = await wallet.restart();
      wallet.connections.start();
      await flush();
    };

    it('says in its update who the wallet is, as the approval did', async () => {
      const { dapp } = await connect();
      await restart();
      const [approval, update] = (await dapp.received()) as any[];
      const { peerId, peerMeta, chainId, accounts } = approval.result;
      expect(peerId).toBe(wallet.connections.session(A)!.clientId);
      expect(peerMeta).toEqual(DEFAULT_PEER_META);
      expect(update.method).toBe('wc_sessionUpdate');
      expect(update.params).toEqual([
        { approved: true, chainId, accounts, peerId, peerMeta },
      ]);
    });

    it('is given the default name when its row holds none', async () => {
      const { dapp } = await connect();
      const { clientId } = wallet.connections.session(A)!;
      rows.set(rowKey(A), JSON.stringify(storedRow(A, { clientId })));
      await restart();
      const [, update] = (await dapp.received()) as any[];
      expect(update.params[0]).toMatchObject({
        peerId: clientId,
        peerMeta: DEFAULT_PEER_META,
      });
    });

    it('sends the update once, and says nothing of the wallet in its goodbye', async () => {
      const { dapp } = await connect();
      await restart();
      await leave();
      await comeBack();
      await pass(60_000);
      expect(await answers(dapp)).toEqual([ONLINE_UPDATE]);
      await wallet.connections.disconnect(A);
      await leave();
      await comeBack();
      await pass(60_000);
      const [, goodbye, ...more] = (await answers(dapp)) as any[];
      expect(goodbye).toEqual(ENDED_UPDATE);
      expect(goodbye.params).toEqual([
        { approved: false, chainId: null, networkId: null, accounts: null },
      ]);
      expect(more).toEqual([]);
    });
  });

  it('is neither logged nor stored', async () => {
    await connectAndSign();
    const [approval, sent] = published();
    await leave();
    await comeBack();
    await pass(WAIT);
    expect(published()).toEqual([approval, sent, sent]);
    const written = JSON.stringify([
      ...[console.log, console.info, console.debug, console.warn].flatMap(
        (log) => jest.mocked(log).mock.calls
      ),
      ...jest.mocked(console.error).mock.calls,
      ...rows.values(),
      ...secure.values(),
    ]);
    const { data, hmac } = JSON.parse(sent);
    for (const secret of [data, hmac, 'signed'])
      expect(written).not.toContain(secret);
  });
});
