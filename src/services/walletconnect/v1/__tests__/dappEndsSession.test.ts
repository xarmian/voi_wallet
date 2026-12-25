// A v1 session can end without the user pressing Disconnect: the dApp ends it,
// or another session is approved in its place. These follow both across the
// bridge, through the real client, websocket class and crypto.

const mockRows = new Map<string, string>();
const mockSecure = new Map<string, string>();
// Runs before the next row write, so a test can hold or fail that write.
let mockBeforeNextRow: (() => Promise<void>) | null = null;

jest.mock('@/platform', () => ({
  secureStorage: {
    setItem: async (k: string, v: string) => {
      mockSecure.set(k, v);
    },
    getItem: async (k: string) => mockSecure.get(k) ?? null,
    deleteItem: async (k: string) => {
      mockSecure.delete(k);
    },
  },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: async (k: string, v: string) => {
      const before = mockBeforeNextRow;
      mockBeforeNextRow = null;
      await before?.();
      mockRows.set(k, v);
    },
    getItem: async (k: string) => mockRows.get(k) ?? null,
    removeItem: async (k: string) => {
      mockRows.delete(k);
    },
    getAllKeys: async () => [...mockRows.keys()],
    multiRemove: async (keys: string[]) => {
      keys.forEach((k) => mockRows.delete(k));
    },
  },
}));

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

import { WalletConnectV1Client } from '../client';
import { WC_V1_SESSION_KEY_SLOT, WC_V1_SESSION_STORAGE_KEY } from '../config';
import { WalletConnectV1Event, WalletConnectV1Request } from '../types';
import {
  FakeBridge,
  FakeDapp,
  FakeWebSocket,
  installFakeBridge,
} from './fakeBridge';

const KEY_A = 'a1b2c3d4'.repeat(8);
const KEY_B = 'b1c2d3e4'.repeat(8);
const KEY_C = 'c1d2e3f4'.repeat(8);
const REQUEST_ID = 1700000000000001;

const rowKey = (topic: string) => `${WC_V1_SESSION_STORAGE_KEY}:${topic}`;

const linkTo = (topic: string, key: string) => ({
  topic,
  version: '1',
  bridge: 'https://bridge.example',
  key,
});

const updateWith = (params: unknown) =>
  ({
    id: 1700000000000002,
    jsonrpc: '2.0',
    method: 'wc_sessionUpdate',
    params,
  }) as WalletConnectV1Request;

// What killSession in the reference client publishes.
const KILL_SESSION = updateWith([
  { approved: false, chainId: null, networkId: null, accounts: null },
]);

const APPROVAL = expect.objectContaining({
  result: expect.objectContaining({ approved: true }),
});
const ENDED_UPDATE = {
  id: expect.any(Number),
  jsonrpc: '2.0',
  method: 'wc_sessionUpdate',
  params: [{ approved: false, chainId: null, networkId: null, accounts: null }],
};

/** Lets everything that waits on no timer of its own finish. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((done) => setTimeout(done, 0));
};

describe('a v1 session that ends without a Disconnect', () => {
  let bridge: FakeBridge;
  let restoreWebSocket: () => void;
  let client: WalletConnectV1Client;
  let dappSockets: FakeWebSocket[];
  let ended: unknown[];
  let errors: unknown[];

  beforeEach(() => {
    mockRows.clear();
    mockSecure.clear();
    mockBeforeNextRow = null;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    ({ bridge, restore: restoreWebSocket } = installFakeBridge());
    client = new (
      WalletConnectV1Client as unknown as new () => WalletConnectV1Client
    )();
    dappSockets = [];
    ended = [];
    errors = [];
    client.on(WalletConnectV1Event.SESSION_ENDED, (e) => ended.push(e));
    client.on(WalletConnectV1Event.ERROR, (e) => errors.push(e));
  });

  afterEach(async () => {
    jest.useRealTimers();
    await client.disconnect();
    await settle();
    bridge.sockets.forEach((socket) => socket.close());
    restoreWebSocket();
    jest.restoreAllMocks();
  });

  const openDapp = async (dappId: string, key: string) => {
    const dapp = new FakeDapp(dappId, key);
    dappSockets.push(dapp.socket);
    await dapp.open();
    return dapp;
  };

  const openWalletSockets = () =>
    bridge.sockets.filter(
      (socket) =>
        !dappSockets.includes(socket) &&
        socket.readyState !== FakeWebSocket.CLOSED
    );

  /** The dApp behind a link the client has opened asks for a session. */
  const propose = async (dapp: FakeDapp, topic: string) => {
    const proposed = new Promise((resolve) =>
      client.once(WalletConnectV1Event.SESSION_REQUEST, resolve)
    );
    await dapp.requestSession(topic, REQUEST_ID);
    await proposed;
  };

  /** Follows a link to a new dApp, up to the proposal shown to the user. */
  const pair = async (topic: string, dappId: string, key: string) => {
    const dapp = await openDapp(dappId, key);
    await client.connect(linkTo(topic, key));
    await propose(dapp, topic);
    return dapp;
  };

  const pairAndApprove = async (topic: string, dappId: string, key: string) => {
    const dapp = await pair(topic, dappId, key);
    await client.approveSession(['ADDR'], undefined, REQUEST_ID);
    await settle();
    return dapp;
  };

  /** Keeps the next row write waiting: `storing` resolves once it is reached. */
  const holdNextRow = () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const storing = new Promise<void>((reached) => {
      mockBeforeNextRow = () => {
        reached();
        return held;
      };
    });
    return { storing, release };
  };

  const walletId = () => client.getSessionData()?.clientId ?? '';

  const expectStored = (topic: string) => {
    expect([...mockRows.keys()]).toEqual([rowKey(topic)]);
    expect(
      JSON.parse(mockSecure.get(WC_V1_SESSION_KEY_SLOT) ?? '{}')
    ).toMatchObject({ topic });
  };

  const expectNothingLeft = () => {
    expect(client.getSessionData()).toBeNull();
    expect(mockRows.size).toBe(0);
    expect(mockSecure.size).toBe(0);
    expect(openWalletSockets()).toEqual([]);
  };

  describe('ended by the dApp', () => {
    it('is gone from memory and storage, and the dApp is sent nothing', async () => {
      const dapp = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      expectStored('topic-a');
      (await dapp.prepare(walletId(), KILL_SESSION))();
      await settle();
      expectNothingLeft();
      expect(ended).toEqual([{ topic: 'topic-a' }]);
      expect(errors).toEqual([]);
      expect(await dapp.received()).toEqual([APPROVAL]);
      expect(client.isAnswering()).toBe(false);
    });

    it('does not come back when a restore is still storing it', async () => {
      mockRows.set(
        rowKey('topic-a'),
        JSON.stringify({
          connected: true,
          accounts: ['ADDR'],
          chainId: 416001,
          bridge: 'https://bridge.example',
          clientId: 'stored-client-id',
          clientMeta: null,
          peerId: 'dapp-a',
          peerMeta: null,
          handshakeId: 1,
          handshakeTopic: 'topic-a',
        })
      );
      mockSecure.set(
        WC_V1_SESSION_KEY_SLOT,
        JSON.stringify({ topic: 'topic-a', key: KEY_A })
      );
      const dapp = await openDapp('dapp-a', KEY_A);
      const { storing, release } = holdNextRow();
      const restoring = client.connect(linkTo('topic-a', KEY_A), {
        onlyIfIdle: true,
      });
      await storing;
      (await dapp.prepare('stored-client-id', KILL_SESSION))();
      await settle();
      release();
      await restoring;
      await settle();

      expectNothingLeft();
      expect(ended).toEqual([{ topic: 'topic-a' }]);
      expect(errors).toEqual([]);
      expect(await dapp.received()).toEqual([
        expect.objectContaining({
          params: [expect.objectContaining({ approved: true })],
        }),
      ]);
      expect(client.isAnswering()).toBe(false);
    });

    it('means nothing while only a proposal is waiting', async () => {
      const dapp = await pair('topic-a', 'dapp-a', KEY_A);
      const proposal = client.getSessionData();
      (await dapp.prepare('topic-a', KILL_SESSION))();
      await settle();
      expect(client.getSessionData()).toBe(proposal);
      expect(openWalletSockets()).toHaveLength(1);
      expect(await dapp.received()).toEqual([]);
      expect(ended).toEqual([]);
      expect(errors).toEqual([]);
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['an empty list', []],
      ['a list of null', [null]],
      ['an object', { approved: false }],
      ['an approval', [{ approved: true, chainId: 416001, accounts: [] }]],
    ])('is not what an update means when its params are %s', async (_n, p) => {
      const dapp = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      (await dapp.prepare(walletId(), updateWith(p)))();
      await settle();
      expect(client.isConnected()).toBe(true);
      expectStored('topic-a');
      expect(ended).toEqual([]);
      expect(errors).toEqual([]);
    });

    it('leaves alone a connection that replaced it while the update was read', async () => {
      const dappA = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      const dappB = await openDapp('dapp-b', KEY_B);
      const end = await dappA.prepare(walletId(), KILL_SESSION);
      end();
      await client.connect(linkTo('topic-b', KEY_B));
      expect(ended).toEqual([]);
      expect(openWalletSockets()).toHaveLength(1);
      await propose(dappB, 'topic-b');
      await client.approveSession(['ADDR'], undefined, REQUEST_ID);
      expect(client.isConnected()).toBe(true);
      expect(client.getSessionData()?.peerId).toBe('dapp-b');
      expectStored('topic-b');
    });
  });

  describe('replaced by a new link', () => {
    it('ends for its dApp once the new session is approved, not before', async () => {
      const dappA = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      const dappB = await pair('topic-b', 'dapp-b', KEY_B);
      await settle();
      expect(await dappA.received()).toEqual([APPROVAL]);

      await client.approveSession(['ADDR'], undefined, REQUEST_ID);
      await settle();
      expect(await dappA.received()).toEqual([APPROVAL, ENDED_UPDATE]);
      expect(await dappB.received()).toEqual([APPROVAL]);
      expect(openWalletSockets()).toHaveLength(1);
      expect([...openWalletSockets()[0].topics]).toContain(walletId());
      expectStored('topic-b');
      expect(errors).toEqual([]);
    });

    it('ends for its dApp once, also when a link in between was declined', async () => {
      const dappA = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      await pair('topic-b', 'dapp-b', KEY_B);
      await client.rejectSession(REQUEST_ID);
      await settle();
      expect(await dappA.received()).toEqual([APPROVAL]);
      await pairAndApprove('topic-c', 'dapp-c', KEY_C);
      expect(await dappA.received()).toEqual([APPROVAL, ENDED_UPDATE]);
    });

    it('does not end when its own link restores it', async () => {
      const dappA = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      await pair('topic-b', 'dapp-b', KEY_B);
      await client.connect(linkTo('topic-a', KEY_A));
      await settle();
      expect(client.isConnected()).toBe(true);
      expect(await dappA.received()).toEqual([
        APPROVAL,
        expect.objectContaining({
          params: [expect.objectContaining({ approved: true })],
        }),
      ]);

      // Once restored it is no longer a replaced session: a Disconnect tells
      // its dApp, and the next approval does not tell it again.
      await client.disconnect();
      await pairAndApprove('topic-c', 'dapp-c', KEY_C);
      expect((await dappA.received()).slice(2)).toEqual([ENDED_UPDATE]);
    });

    it('goes on when the new session could not be stored', async () => {
      const dappA = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      const dappB = await pair('topic-b', 'dapp-b', KEY_B);
      mockBeforeNextRow = async () => {
        throw new Error('Disk full');
      };
      await client.approveSession(['ADDR'], undefined, REQUEST_ID);
      await settle();
      expect(await dappB.received()).toEqual([APPROVAL]);
      expect(await dappA.received()).toEqual([APPROVAL]);
      expectStored('topic-a');

      // The next one that is stored ends both.
      await pairAndApprove('topic-c', 'dapp-c', KEY_C);
      expect(await dappA.received()).toEqual([APPROVAL, ENDED_UPDATE]);
      expect(await dappB.received()).toEqual([APPROVAL, ENDED_UPDATE]);
    });

    it('does not end when a link replaced it while it was being stored', async () => {
      const dappA = await pair('topic-a', 'dapp-a', KEY_A);
      const { storing, release } = holdNextRow();
      const approving = client.approveSession(['ADDR'], undefined, REQUEST_ID);
      await storing;
      await client.connect(linkTo('topic-b', KEY_B));
      release();
      await approving;
      await settle();
      expect(await dappA.received()).toEqual([APPROVAL]);
      expectStored('topic-a');
    });

    it('does not hold up the approval when its bridge cannot be reached', async () => {
      await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      const dappB = await pair('topic-b', 'dapp-b', KEY_B);
      const before = bridge.sockets.length;
      jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
      bridge.unreachable = true;
      const approving = client.approveSession(['ADDR'], undefined, REQUEST_ID);
      await jest.advanceTimersByTimeAsync(200);
      await expect(approving).resolves.toBeUndefined();
      await jest.advanceTimersByTimeAsync(0);

      // One attempt, and nothing left to try again.
      expect(bridge.sockets).toHaveLength(before + 1);
      expect(jest.getTimerCount()).toBe(0);
      expect(openWalletSockets()).toHaveLength(1);
      expect(client.isConnected()).toBe(true);
      expect(await dappB.received()).toEqual([APPROVAL]);
      expect(errors).toEqual([]);
    });

    it('is forgotten in a wipe', async () => {
      const dappA = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      await pair('topic-b', 'dapp-b', KEY_B);
      client.resetForWipe();
      await pairAndApprove('topic-c', 'dapp-c', KEY_C);
      expect(await dappA.received()).toEqual([APPROVAL]);
    });
  });
});
