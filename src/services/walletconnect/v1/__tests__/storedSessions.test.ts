// What the wallet stores of its v1 connections and what it restores from that:
// one row each, and every key in one slot. The manager, the loader and the key
// store are the real ones; the stores are in memory.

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
import { WC_V1_SESSION_KEY_SLOT } from '../config';
import { installFakeBridge } from './fakeBridge';
import { fail, hold, resetStorage, rows, secure, state } from './fakeStorage';
import {
  appState,
  controlAppState,
  keyOf,
  linkTo,
  rowKey,
  settle,
  store,
  storedKeys,
  storedRow,
  storedTopics,
  Wallet,
} from './harness';

const slotOf = (value: unknown) =>
  secure.set(WC_V1_SESSION_KEY_SLOT, JSON.stringify(value));

describe('stored v1 connections', () => {
  let wallet: Wallet;
  let restoreWebSocket: () => void;
  let logged: string[];

  beforeEach(() => {
    resetStorage();
    controlAppState('active');
    logged = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest
        .spyOn(console, level)
        .mockImplementation((...args) => void logged.push(args.join(' ')));
    }
    const { bridge, restore } = installFakeBridge();
    restoreWebSocket = restore;
    wallet = new Wallet(bridge);
  });

  afterEach(async () => {
    await wallet.close();
    restoreWebSocket();
    jest.restoreAllMocks();
  });

  const start = async () => {
    wallet.connections.start();
    await wallet.connections.load();
    await settle();
  };

  it('restores the one session an earlier version stored, and adds a second key to it', async () => {
    rows.set(rowKey('topic-a'), JSON.stringify(storedRow('topic-a')));
    slotOf({ topic: 'topic-a', key: keyOf(1) });
    await start();
    expect(wallet.topics()).toEqual(['topic-a']);
    expect([...wallet.openSockets()[0].topics]).toEqual(['wallet-topic-a']);

    await wallet.connect('topic-b', keyOf(2));
    expect(storedKeys()).toEqual([
      { topic: 'topic-a', key: keyOf(1) },
      { topic: 'topic-b', key: keyOf(2) },
    ]);
    expect(storedTopics()).toEqual(['topic-a', 'topic-b']);
  });

  it('restores all of them, the oldest first', async () => {
    store({ 'topic-c': keyOf(3), 'topic-a': keyOf(1), 'topic-b': keyOf(2) });
    await start();
    expect(wallet.topics()).toEqual(['topic-c', 'topic-a', 'topic-b']);
    expect(wallet.openSockets()).toHaveLength(3);
    expect(wallet.changes).toBe(1);
  });

  it.each([
    ['is not JSON', '{"bridge":"https://b.example","key":"' + keyOf(2)],
    ['is null', 'null'],
    ['is a list', '[1,2,3]'],
    ['lacks a client id', JSON.stringify(storedRow('b', { clientId: '' }))],
    ['is not approved', JSON.stringify(storedRow('b', { connected: false }))],
  ])('deletes a row that %s, with its key alone', async (_name, bad) => {
    store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2), 'topic-c': keyOf(3) });
    rows.set(rowKey('topic-b'), bad);
    await start();
    expect(wallet.topics()).toEqual(['topic-a', 'topic-c']);
    expect(storedTopics()).toEqual(['topic-a', 'topic-c']);
    expect(storedKeys()).toEqual([
      { topic: 'topic-a', key: keyOf(1) },
      { topic: 'topic-c', key: keyOf(3) },
    ]);
  });

  it('deletes a row without a key and nothing else', async () => {
    store({ 'topic-a': keyOf(1) });
    rows.set(rowKey('topic-b'), JSON.stringify(storedRow('topic-b')));
    await start();
    expect(storedTopics()).toEqual(['topic-a']);
    expect(storedKeys()).toEqual([{ topic: 'topic-a', key: keyOf(1) }]);
  });

  it('removes a key without a row and leaves the others', async () => {
    store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2), 'topic-c': keyOf(3) });
    rows.delete(rowKey('topic-b'));
    await start();
    expect(storedKeys().map(({ topic }) => topic)).toEqual([
      'topic-a',
      'topic-c',
    ]);
    expect(wallet.topics()).toEqual(['topic-a', 'topic-c']);
  });

  it('keeps a row whose handshake topic differs, under the topic of the row', async () => {
    store({ 'topic-a': keyOf(1) });
    const row = JSON.stringify(
      storedRow('topic-a', { handshakeTopic: 'other-topic' })
    );
    rows.set(rowKey('topic-a'), row);
    await start();
    expect(wallet.topics()).toEqual(['topic-a']);
    expect(rows.get(rowKey('topic-a'))).toBe(row);
    expect(storedKeys()).toHaveLength(1);
  });

  it('moves the keys of all old rows to the slot', async () => {
    rows.set(
      rowKey('topic-a'),
      JSON.stringify(storedRow('topic-a', { key: keyOf(1), updatedAt: 1 }))
    );
    rows.set(
      rowKey('topic-b'),
      JSON.stringify(storedRow('topic-b', { key: keyOf(2), updatedAt: 2 }))
    );
    await start();
    expect(wallet.topics()).toEqual(['topic-a', 'topic-b']);
    expect(storedKeys()).toEqual([
      { topic: 'topic-a', key: keyOf(1) },
      { topic: 'topic-b', key: keyOf(2) },
    ]);
    expect([...rows.values()].join()).not.toContain(keyOf(1));
    expect([...rows.values()].join()).not.toContain(keyOf(2));
  });

  it('keeps both keys of two approvals stored at once', async () => {
    const a = await wallet.pair('topic-a', keyOf(1), 1);
    const slot = hold('slotWrite');
    const approvingA = wallet.approve('topic-a', 1);
    await slot.reached;
    await wallet.pair('topic-b', keyOf(2), 2);
    const approvingB = wallet.approve('topic-b', 2);
    await new Promise((done) => setTimeout(done, 200));
    slot.release();
    await Promise.all([approvingA, approvingB]);
    expect(await a.received()).toHaveLength(1);
    expect(storedKeys()).toEqual([
      { topic: 'topic-a', key: keyOf(1) },
      { topic: 'topic-b', key: keyOf(2) },
    ]);
  });

  it('takes back only its own key when a row can not be written', async () => {
    await wallet.connect('topic-a', keyOf(1));
    await wallet.pair('topic-b', keyOf(2), 2);
    const { reached, release } = hold('rowWrite', { fails: true });
    const approvingB = wallet.approve('topic-b', 2);
    await reached;
    await wallet.connect('topic-c', keyOf(3));
    expect(storedKeys()).toHaveLength(3);
    release();
    await approvingB;
    expect(storedKeys()).toEqual([
      { topic: 'topic-a', key: keyOf(1) },
      { topic: 'topic-c', key: keyOf(3) },
    ]);
    expect(storedTopics()).toEqual(['topic-a', 'topic-c']);
    // It works until the app restarts.
    expect(wallet.topics()).toContain('topic-b');
  });

  describe('when the slot can not be read', () => {
    const realOS = Platform.OS;
    afterEach(() => {
      Platform.OS = realOS;
    });

    beforeEach(() => {
      store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2) });
      state.slotUnreadable = true;
    });

    it('on Android deletes the rows and the slot', async () => {
      Platform.OS = 'android';
      await start();
      expect(wallet.topics()).toEqual([]);
      expect(rows.size + secure.size).toBe(0);
    });

    it('on iOS deletes nothing and restores both when the app is active again', async () => {
      Platform.OS = 'ios';
      await start();
      expect(wallet.topics()).toEqual([]);
      expect(rows.size).toBe(2);
      appState('active');
      await settle();
      expect(wallet.topics()).toEqual([]);

      state.slotUnreadable = false;
      appState('inactive');
      appState('active');
      await settle();
      expect(wallet.topics()).toEqual(['topic-a', 'topic-b']);
      expect(wallet.openSockets()).toHaveLength(2);
      expect(storedKeys()).toHaveLength(2);
    });

    it('on iOS restores both after a start in the background', async () => {
      Platform.OS = 'ios';
      controlAppState('background');
      await start();
      expect(wallet.topics()).toEqual([]);
      state.slotUnreadable = false;
      appState('active');
      await settle();
      expect(wallet.topics()).toEqual(['topic-a', 'topic-b']);
      expect(wallet.openSockets()).toHaveLength(2);
    });

    it('on iOS still pairs, and a later load leaves that connection alone', async () => {
      Platform.OS = 'ios';
      await start();
      await wallet.pair('topic-c', keyOf(3), 3);
      state.slotUnreadable = false;
      // Held at the last step, so the approval is stored while the load runs.
      const listed = hold('keyList');
      listed.release();
      const loading = wallet.connections.load();
      await listed.reached;
      await Promise.all([loading, wallet.approve('topic-c', 3)]);
      await settle();
      expect(wallet.topics().sort()).toEqual(['topic-a', 'topic-b', 'topic-c']);
      expect(wallet.openSockets()).toHaveLength(3);
      expect(storedKeys().map(({ topic }) => topic)).toEqual([
        'topic-a',
        'topic-b',
        'topic-c',
      ]);
    });

    it('on iOS leaves a pairing on the topic of a stored row alone when it loads later', async () => {
      Platform.OS = 'ios';
      await start();
      const dapp = await wallet.pair('topic-a', keyOf(3), 3);
      state.slotUnreadable = false;
      appState('active');
      await settle();
      expect(wallet.topics()).toEqual(['topic-b']);
      expect(wallet.openSockets()).toHaveLength(2);
      await wallet.connections.rejectSession('topic-a', 3);
      expect(await dapp.received()).toHaveLength(1);
      expect(storedTopics()).toEqual(['topic-a', 'topic-b']);
      expect(storedKeys()).toHaveLength(2);
    });

    it.each(['ios', 'android'] as const)(
      'on %s an approval writes a new list with the keys of the open connections',
      async (os) => {
        Platform.OS = os;
        state.slotUnreadable = false;
        await start();
        state.slotUnreadable = true;
        await wallet.connect('topic-c', keyOf(3));
        expect(storedKeys()).toEqual([
          { topic: 'topic-a', key: keyOf(1) },
          { topic: 'topic-b', key: keyOf(2) },
          { topic: 'topic-c', key: keyOf(3) },
        ]);
        expect(storedTopics()).toEqual(['topic-a', 'topic-b', 'topic-c']);
      }
    );

    it('on iOS a removal writes nothing, and the next start cleans up', async () => {
      Platform.OS = 'ios';
      state.slotUnreadable = false;
      await start();
      state.slotUnreadable = true;
      const written = state.slotLog.length;
      await wallet.connections.disconnect('topic-a');
      expect(state.slotLog).toHaveLength(written);
      expect(storedTopics()).toEqual(['topic-b']);
      expect(storedKeys()).toHaveLength(2);

      state.slotUnreadable = false;
      const next = new Wallet(wallet.bridge);
      await next.connections.load();
      expect(next.topics()).toEqual(['topic-b']);
      expect(storedKeys()).toEqual([{ topic: 'topic-b', key: keyOf(2) }]);
      await next.close();
    });
  });

  it('keeps the key of an approval whose row is not written yet while a load ends', async () => {
    store({ 'topic-a': keyOf(1) });
    await wallet.connections.load();
    await wallet.pair('topic-b', keyOf(2), 2);
    const row = hold('rowWrite');
    const approving = wallet.approve('topic-b', 2);
    await row.reached;
    const { loadStoredSessions } = require('../storedSessions');
    await loadStoredSessions(() => ['topic-a', 'topic-b']);
    row.release();
    await approving;
    expect(storedKeys().map(({ topic }) => topic)).toEqual([
      'topic-a',
      'topic-b',
    ]);
    expect(storedTopics()).toEqual(['topic-a', 'topic-b']);
  });

  it('does not bring back a connection whose row went away during the load', async () => {
    store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2) });
    const { loadStoredSessions } = require('../storedSessions');
    const { deleteV1Session } = require('../sessionCleanup');
    const first = hold('keyList');
    const loading = loadStoredSessions(() => []);
    await first.reached;
    // The rows are listed a second time once the sessions are read.
    const second = hold('keyList');
    first.release();
    await second.reached;
    const deleting = deleteV1Session('topic-a');
    await settle();
    second.release();
    await deleting;
    expect(
      (await loading).map(
        ({ handshakeTopic }: { handshakeTopic: string }) => handshakeTopic
      )
    ).toEqual(['topic-b']);
  });

  it('fits ten keys with the longest topics in 2,048 bytes', async () => {
    const { putSessionKey } = require('../sessionKeyStore');
    const { wipeEpoch } = require('@/services/wipe/gate');
    for (let i = 0; i < 10; i++) {
      await putSessionKey(`${i}`.padEnd(63, 'x'), keyOf(i), wipeEpoch());
    }
    expect(storedKeys()).toHaveLength(10);
    expect(secure.get(WC_V1_SESSION_KEY_SLOT)!.length).toBeLessThan(2048);
  });

  it('logs no topic and no key while it loads, deletes and fails', async () => {
    store({ 'topic-a': keyOf(1), 'topic-b': keyOf(2) });
    rows.set(rowKey('topic-b'), `garbage ${keyOf(2)}`);
    rows.set(rowKey('topic-c'), JSON.stringify(storedRow('topic-c')));
    await start();
    await wallet.pair('topic-d', keyOf(4), 4);
    fail('rowWrite');
    await wallet.approve('topic-d', 4);
    slotOf(`garbage ${keyOf(1)}`);
    await wallet.connections.disconnect('topic-a');
    await expect(
      wallet.connections.pair(linkTo('bad topic', keyOf(5)))
    ).rejects.toThrow();
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toMatch(/topic-|[0-9a-f]{64}|wc_v1|garbage/);
  });
});
