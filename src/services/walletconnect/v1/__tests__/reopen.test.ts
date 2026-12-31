// How a v1 connection gets its socket back: after its retries are used up,
// after the background and after a network change. An open socket stays in use
// until the one that replaces it is subscribed. These run as the web, where a
// socket also stays open in the background; background.test.ts has the apps.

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
import { HandledStore } from '../../handledStore';
import { RequestCoordinator } from '../../requestCoordinator';
import { requestRefFor } from '../../requestRefs';
import { FakeBridge, FakeWebSocket, installFakeBridge } from './fakeBridge';
import { report, resetStorage, rows } from './fakeStorage';
import {
  appState,
  APPROVAL,
  controlAppState,
  keyOf,
  linkTo,
  ONLINE_UPDATE,
  rowKey,
  signRequest,
  store,
  storedRow,
  Wallet,
} from './harness';

const A = 'topic-a';
const WALLET_A = 'wallet-topic-a';

describe('a v1 connection that is reopened', () => {
  let bridge: FakeBridge;
  let wallet: Wallet;
  let restoreWebSocket: () => void;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    resetStorage();
    jest.replaceProperty(Platform, 'OS', 'web');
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
  const away = async (ms: number) => {
    appState('background');
    await pass(ms);
    appState('active');
  };
  const start = async (
    sessions: Record<string, string> = { [A]: keyOf(1) }
  ) => {
    store(sessions);
    wallet.connections.start();
    report('wifi');
    await flush();
  };
  /** The dApp of topic A asks for a signature. */
  const ask = async (id: number) => {
    const dapp = await wallet.dapp(`dapp-${A}`, keyOf(1));
    (await dapp.prepare(WALLET_A, signRequest(id)))();
    await flush();
    return dapp;
  };
  const shown = () => wallet.requests.map(({ id }) => id);
  const connecting = () =>
    wallet
      .sockets()
      .filter(({ readyState }) => readyState === FakeWebSocket.CONNECTING);

  it('opens one socket when the app is active again after its retries are used up', async () => {
    await start();
    bridge.unreachable = true;
    wallet.openSockets()[0].close(1006);
    await pass(60_000);
    // One socket of the start, and five retries.
    expect(wallet.sockets()).toHaveLength(6);
    expect(wallet.connections.has(A)).toBe(true);

    bridge.unreachable = false;
    await away(5_000);
    await flush();
    expect(wallet.sockets()).toHaveLength(7);
    expect([...wallet.openSockets()[0].topics]).toEqual([WALLET_A]);
    const dapp = await ask(7);
    expect(shown()).toEqual([7]);
    await wallet.connections.approveRequest(A, 7, ['signed']);
    expect(await dapp.received()).toEqual([
      ONLINE_UPDATE,
      expect.objectContaining({ id: 7, result: ['signed'] }),
    ]);
  });

  it('stays listed when the bridge is out of reach at the start, and tells its dApp once that it is back', async () => {
    const dapp = await wallet.dapp(`dapp-${A}`, keyOf(1));
    bridge.unreachable = true;
    await start();
    await pass(60_000);
    expect(wallet.topics()).toEqual([A]);
    expect(wallet.pairings).toEqual([]);
    expect(await dapp.received()).toEqual([]);

    bridge.unreachable = false;
    await away(5_000);
    await flush();
    expect(await dapp.received()).toEqual([ONLINE_UPDATE]);
    wallet.openSockets()[0].close(1006);
    await pass(2_000);
    expect(wallet.openSockets()).toHaveLength(1);
    expect(await dapp.received()).toEqual([ONLINE_UPDATE]);
  });

  it('tells its dApp each address once when an older version stored one twice', async () => {
    store({ [A]: keyOf(1) });
    rows.set(
      rowKey(A),
      JSON.stringify(storedRow(A, { accounts: ['ADDR', 'ADDR', 'OTHER'] }))
    );
    const dapp = await wallet.dapp(`dapp-${A}`, keyOf(1));
    wallet.connections.start();
    report('wifi');
    await flush();
    expect(await dapp.received()).toEqual([
      expect.objectContaining({
        method: 'wc_sessionUpdate',
        params: [expect.objectContaining({ accounts: ['ADDR', 'OTHER'] })],
      }),
    ]);
  });

  it('replaces an open socket after a long background, and still reads the old one', async () => {
    await start();
    const [old] = wallet.sockets();
    const dapp = await wallet.dapp(`dapp-${A}`, keyOf(1));
    const send = await dapp.prepare(WALLET_A, signRequest(7));
    bridge.holding = true;
    await away(60_000);
    expect(wallet.openSockets()).toHaveLength(2);
    send();
    await flush();
    expect(shown()).toEqual([7]);
    expect(old.readyState).toBe(FakeWebSocket.OPEN);

    const [, next] = wallet.sockets();
    next.open();
    expect([...next.topics]).toEqual([WALLET_A]);
    expect(old.readyState).toBe(FakeWebSocket.OPEN);
    await pass(100);
    expect(old.readyState).toBe(FakeWebSocket.CLOSED);
    expect(wallet.openSockets()).toEqual([next]);
  });

  it('answers while the new socket opens, on the old one, and then on the new one', async () => {
    await start();
    const [old] = wallet.sockets();
    const dapp = await wallet.dapp(`dapp-${A}`, keyOf(1));
    bridge.holding = true;
    await away(60_000);
    const sentOn = () => bridge.log.slice(-1)[0].from;
    await wallet.connections.approveRequest(A, 7, ['signed']);
    expect(sentOn()).toBe(old);

    const [, next] = wallet.sockets();
    next.open();
    await wallet.connections.approveRequest(A, 8, ['signed']);
    expect(sentOn()).toBe(next);
    expect(await dapp.received()).toEqual([
      ONLINE_UPDATE,
      expect.objectContaining({ id: 7 }),
      expect.objectContaining({ id: 8 }),
    ]);
  });

  it('answers on the new socket only, once it is open, after a network change', async () => {
    await start();
    const dapp = await wallet.dapp(`dapp-${A}`, keyOf(1));
    bridge.holding = true;
    report('cellular');
    const answering = wallet.connections.approveRequest(A, 7, ['signed']);
    await flush();
    expect(wallet.openSockets()).toHaveLength(2);
    expect(await dapp.received()).toEqual([ONLINE_UPDATE]);

    const [, next] = wallet.sockets();
    next.open();
    await answering;
    expect(bridge.log.slice(-1)[0].from).toBe(next);
    expect(await dapp.received()).toEqual([
      ONLINE_UPDATE,
      expect.objectContaining({ id: 7, result: ['signed'] }),
    ]);
  });

  it.each([
    ['a short background', () => away(5_000)],
    [
      'an inactive moment',
      async () => {
        appState('inactive');
        await pass(60_000);
        appState('active');
      },
    ],
  ])('leaves an open socket as it is after %s', async (_name, happen) => {
    await start();
    await happen();
    await flush();
    expect(wallet.sockets()).toHaveLength(1);
  });

  it('counts a start in the background as one', async () => {
    controlAppState('background');
    await start();
    expect(wallet.openSockets()).toHaveLength(1);
    await pass(60_000);
    appState('active');
    await pass(100);
    expect(wallet.sockets()).toHaveLength(2);
    expect(wallet.openSockets()).toHaveLength(1);
  });

  it('holds two sockets at most for each of ten connections, and one in the end', async () => {
    await start(
      Object.fromEntries(
        Array.from({ length: 10 }, (_, i) => [`topic-${i}`, keyOf(i)])
      )
    );
    expect(wallet.openSockets()).toHaveLength(10);
    bridge.holding = true;
    report('none', false);
    await away(60_000);
    expect(connecting()).toHaveLength(10);
    report('wifi');
    expect(wallet.openSockets()).toHaveLength(20);
    expect(connecting()).toHaveLength(10);
    await away(60_000 - 55_000);
    connecting().forEach((socket) => socket.open());
    await pass(100);
    expect(wallet.openSockets()).toHaveLength(10);
    const made = wallet.sockets().length;
    await pass(120_000);
    expect(wallet.sockets()).toHaveLength(made);
  });

  it('starts no third socket on a second return to the app', async () => {
    await start();
    bridge.holding = true;
    await away(60_000);
    appState('background');
    appState('active');
    wallet.connections.wake(A);
    expect(wallet.sockets()).toHaveLength(2);
    expect(connecting()).toHaveLength(1);
  });

  it('replaces the opening socket on a network change, and the replaced one does nothing', async () => {
    await start();
    bridge.holding = true;
    await away(60_000);
    const [old, replaced] = wallet.sockets();
    const { onopen, onclose, onmessage } = replaced;
    report('cellular');
    expect(wallet.sockets()).toHaveLength(3);
    expect(replaced.readyState).toBe(FakeWebSocket.CLOSED);
    const [, , next] = wallet.sockets();

    onopen?.();
    onclose?.({ code: 1006 });
    onmessage?.({ data: '{' });
    await pass(1_000);
    expect(wallet.sockets()).toHaveLength(3);
    expect(old.readyState).toBe(FakeWebSocket.OPEN);
    expect(replaced.topics.size).toBe(0);

    next.open();
    await pass(100);
    expect(wallet.openSockets()).toEqual([next]);
  });

  it('starts no retry when the old socket closes during the switch', async () => {
    await start();
    bridge.holding = true;
    await away(60_000);
    const [old, next] = wallet.sockets();
    old.close(1006);
    await pass(5_000);
    expect(wallet.sockets()).toHaveLength(2);
    next.open();
    await pass(100);
    expect(wallet.openSockets()).toEqual([next]);
    await pass(60_000);
    expect(wallet.sockets()).toHaveLength(2);
  });

  it('closes the old socket and retries when the new one can not open', async () => {
    await start();
    bridge.unreachable = true;
    const [old] = wallet.sockets();
    await away(60_000);
    await flush();
    expect(old.readyState).toBe(FakeWebSocket.CLOSED);
    expect(wallet.openSockets()).toEqual([]);
    bridge.unreachable = false;
    await pass(1_000);
    expect(wallet.sockets()).toHaveLength(3);
    expect(wallet.openSockets()).toHaveLength(1);
  });

  it('gets requests after an approval that subscribed during the switch', async () => {
    wallet.connections.start();
    const dapp = await wallet.pair(A, keyOf(1), 1);
    const [old] = wallet.sockets();
    bridge.holding = true;
    await away(60_000);
    const [, next] = wallet.sockets();
    next.open();
    // Its own subscribes are sent; the switch is 100 ms away.
    expect([...next.topics]).toEqual([A]);
    const approving = wallet.approve(A, 1);
    await pass(99);
    expect(old.readyState).toBe(FakeWebSocket.OPEN);
    await pass(200);
    await approving;
    expect(wallet.openSockets()).toEqual([next]);

    const { clientId } = wallet.connections.session(A)!;
    (await dapp.prepare(clientId, signRequest(7)))();
    await flush();
    expect(shown()).toEqual([7]);
    expect(await dapp.received()).toEqual([APPROVAL]);
  });

  it('ignores a late close of a replaced socket', async () => {
    await start();
    const [old] = wallet.sockets();
    const { onclose, onerror } = old;
    await away(60_000);
    await pass(100);
    expect(wallet.sockets()).toHaveLength(2);
    onerror?.(new Error('Late'));
    onclose?.({ code: 1006 });
    await pass(60_000);
    expect(wallet.sockets()).toHaveLength(2);
  });

  it('retries after a connect that timed out', async () => {
    bridge.holding = true;
    await start();
    await pass(10_000);
    expect(wallet.openSockets()).toEqual([]);
    bridge.holding = false;
    await pass(1_000);
    expect(wallet.sockets()).toHaveLength(2);
    expect(wallet.openSockets()).toHaveLength(1);
  });

  it('replaces its socket when the network returns or changes, not on the first report', async () => {
    store({ [A]: keyOf(1) });
    wallet.connections.start();
    await flush();
    expect(wallet.sockets()).toHaveLength(1);
    report('wifi');
    report('wifi');
    expect(wallet.sockets()).toHaveLength(1);
    report('none', false);
    expect(wallet.sockets()).toHaveLength(1);
    report('wifi');
    await pass(100);
    expect(wallet.sockets()).toHaveLength(2);
    report('cellular');
    await pass(100);
    expect(wallet.sockets()).toHaveLength(3);
    expect(wallet.openSockets()).toHaveLength(1);
  });

  it('goes on pairing when the network changes while its first socket opens', async () => {
    wallet.connections.start();
    report('wifi');
    bridge.holding = true;
    const pairing = wallet.connections.pair(linkTo(A, keyOf(1)));
    await flush();
    bridge.holding = false;
    report('cellular');
    expect(await pairing).toBe('connecting');
    expect(wallet.openSockets()).toHaveLength(1);
    expect([...wallet.openSockets()[0].topics]).toEqual([A]);
  });

  it('shows a request once that is delivered again after the socket is replaced', async () => {
    await start();
    const coordinator = new RequestCoordinator({ store: new HandledStore() });
    const actions: string[] = [];
    wallet.connections.on('call_request', (event) => {
      void coordinator
        .admit(requestRefFor(event, 1))
        .then(({ action }) => actions.push(action));
    });
    const dapp = await wallet.dapp(`dapp-${A}`, keyOf(1));
    const send = await dapp.prepare(WALLET_A, signRequest(7));
    send();
    await flush();
    await away(60_000);
    await pass(100);
    send();
    await flush();
    expect(actions).toEqual(['show', 'suppressed']);
    coordinator.__resetForTests();
  });
});
