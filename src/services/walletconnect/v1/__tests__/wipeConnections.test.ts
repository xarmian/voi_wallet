// A wipe ends every v1 connection, whatever it is doing. Once the reset has
// settled nothing is left: no socket, no timer, and no write still to come. The
// stored rows and keys are deleted here as the wipe does it, after the reset.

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
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { WC_V1_SESSION_KEY_SLOT } from '../config';
import { WalletConnectV1Connections } from '../connections';
import { FakeBridge, installFakeBridge } from './fakeBridge';
import {
  hold,
  platform,
  report,
  resetStorage,
  rows,
  secure,
} from './fakeStorage';
import {
  appState,
  CONNECTING,
  controlAppState,
  keyOf,
  linkTo,
  store,
  UNANSWERED,
  Wallet,
} from './harness';

describe('v1 connections and a wipe', () => {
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
  });

  afterEach(async () => {
    closeWipeWindow();
    await wallet.close();
    jest.useRealTimers();
    restoreWebSocket();
    jest.restoreAllMocks();
  });

  const pass = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
  const flush = async () => {
    for (let i = 0; i < 5; i++) await pass();
  };

  /**
   * The wipe with its storage sweep. `release` lets a held step go on: until
   * then the reset must not settle. Returns the rows the sweep found.
   */
  const wipe = async (release?: () => void) => {
    openWipeWindow();
    runWipeResets();
    const reset = wallet.connections.resetForWipe();
    expect(wallet.openSockets()).toEqual([]);
    expect(wallet.topics()).toEqual([]);
    let settled = false;
    void reset.then(() => (settled = true));
    await flush();
    expect(settled).toBe(release === undefined);
    release?.();
    await reset;
    const found = [...rows.values()];
    await platform.secureStorage.deleteItem(WC_V1_SESSION_KEY_SLOT);
    rows.clear();
    closeWipeWindow();
    return found;
  };

  /** Also after every signal that could bring a connection back. */
  const expectNothingLeft = async () => {
    expect(jest.getTimerCount()).toBe(0);
    report('none', false);
    report('wifi');
    appState('background');
    await pass(60_000);
    appState('active');
    await flush();
    expect(wallet.openSockets()).toEqual([]);
    expect(wallet.topics()).toEqual([]);
    expect(rows.size + secure.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  };

  it('is run by the wipe itself, which waits for it', async () => {
    store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2) });
    const app = new Wallet(bridge, WalletConnectV1Connections.getInstance());
    await app.connections.load();
    await flush();
    expect(app.openSockets()).toHaveLength(2);
    openWipeWindow();
    const { failed, pending } = runWipeResets();
    expect(app.openSockets()).toEqual([]);
    expect(app.topics()).toEqual([]);
    expect(failed).toEqual([]);
    const reset = pending.find(({ name }) => name === 'walletconnect-v1');
    await expect(reset?.done).resolves.toBeUndefined();
    expect(reset).toBeDefined();
  });

  it('during the load', async () => {
    store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2) });
    const listing = hold('keyList');
    wallet.connections.start();
    await listing.reached;
    await wipe(listing.release);
    await flush();
    expect(wallet.sockets()).toEqual([]);
    await expectNothingLeft();
  });

  it('while a load moves an old key', async () => {
    store({ 'topic-a': keyOf(1) });
    const row = JSON.parse([...rows.values()][0]);
    rows.set([...rows.keys()][0], JSON.stringify({ ...row, key: keyOf(1) }));
    secure.clear();
    const slot = hold('slotWrite');
    wallet.connections.start();
    await slot.reached;
    // The load stops: it does not go on to write the row.
    expect(JSON.parse((await wipe(slot.release))[0]).key).toBe(keyOf(1));
    expect(wallet.sockets()).toEqual([]);
    await expectNothingLeft();
  });

  it('while a link waits for the load', async () => {
    const listing = hold('keyList');
    wallet.connections.start();
    const pairing = wallet.connections.pair(linkTo('topic-a', keyOf(1)));
    const refused = expect(pairing).rejects.toThrow('the wallet was wiped');
    await listing.reached;
    await wipe(listing.release);
    await refused;
    expect(wallet.sockets()).toEqual([]);
    await expectNothingLeft();
  });

  it('during a pairing that is connecting, and one that waits for its dApp', async () => {
    wallet.connections.start();
    bridge.holding = true;
    await wallet.connections.pair(linkTo('topic-a', keyOf(1)));
    await flush();
    await wipe();
    expect(wallet.pairings).toEqual([CONNECTING, null]);
    wallet.connections.retryPairing();
    await expectNothingLeft();

    bridge.holding = false;
    await wallet.connections.pair(linkTo('topic-b', keyOf(2)));
    await wipe();
    expect(wallet.pairings).toEqual([CONNECTING, null, CONNECTING, null]);
    await expectNothingLeft();
  });

  it('before a pairing has made its socket', async () => {
    wallet.connections.start();
    await wallet.connections.load();
    await wallet.connections.pair(linkTo('topic-a', keyOf(1)));
    await wipe();
    expect(wallet.pairings).toEqual([CONNECTING, null]);
    await expectNothingLeft();
  });

  it('while a failed pairing is shown, which then can not be tried again', async () => {
    wallet.connections.start();
    await wallet.connections.pair(linkTo('topic-a', keyOf(1)));
    await pass(60_000);
    await wipe();
    expect(wallet.pairings).toEqual([CONNECTING, UNANSWERED, null]);
    wallet.connections.retryPairing();
    await expectNothingLeft();
  });

  it('while an approval waits for its socket', async () => {
    wallet.connections.start();
    const dapp = await wallet.pair('topic-a', keyOf(1), 1);
    appState('background');
    await flush();
    bridge.holding = true;
    appState('active');
    const refused = expect(wallet.approve('topic-a', 1)).rejects.toThrow(
      'Connection is no longer open'
    );
    await flush();
    await wipe();
    await refused;
    expect(await dapp.received()).toEqual([]);
    await expectNothingLeft();
  });

  it.each(['slotWrite', 'rowWrite'] as const)(
    'during a held %s of an approval',
    async (step) => {
      wallet.connections.start();
      await wallet.pair('topic-a', keyOf(1), 1);
      const write = hold(step);
      const approving = wallet.approve('topic-a', 1);
      await pass(100);
      await write.reached;
      await wipe(write.release);
      await approving;
      await expectNothingLeft();
    }
  );

  it('during a disconnect', async () => {
    store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2) });
    wallet.connections.start();
    await flush();
    const slot = hold('slotWrite');
    const ending = wallet.connections.disconnect('topic-a');
    await slot.reached;
    await wipe(slot.release);
    await ending;
    await expectNothingLeft();
  });

  it('while sockets are replaced, and while one waits to retry', async () => {
    store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2) });
    wallet.connections.start();
    await flush();
    wallet.openSockets()[0].close(1006);
    bridge.holding = true;
    appState('background');
    await pass(60_000);
    appState('active');
    wallet.openSockets().slice(-1)[0].open();
    await wipe();
    await expectNothingLeft();
  });

  it('leaves alone a connection made after it', async () => {
    wallet.connections.start();
    await wallet.pair('topic-a', keyOf(1), 1);
    await wipe();
    const connecting = wallet.connect('topic-b', keyOf(2));
    await pass(100);
    await connecting;
    expect(wallet.topics()).toEqual(['topic-b']);
    expect(rows.size).toBe(1);
    expect(secure.size).toBe(1);
  });
});
