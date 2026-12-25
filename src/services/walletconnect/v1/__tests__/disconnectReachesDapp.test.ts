// A v1 dApp learns that the user disconnected only from a session update with
// `approved: false`. These follow a Disconnect across the bridge to the dApp,
// and what may happen while that update is still being encrypted.

const mockRows = new Map<string, string>();
const mockRemovedRows: string[] = [];
const mockSecure = new Map<string, string>();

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
      mockRows.set(k, v);
    },
    getItem: async (k: string) => mockRows.get(k) ?? null,
    removeItem: async (k: string) => {
      mockRemovedRows.push(k);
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
// Each encryption draws 16 bytes, so a test can hold or fail the next one.
let mockBeforeNextIv: (() => Promise<void>) | null = null;
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: async (count: number) => {
    if (count === 16 && mockBeforeNextIv) {
      const before = mockBeforeNextIv;
      mockBeforeNextIv = null;
      await before();
    }
    return new Uint8Array(jest.requireActual('crypto').randomBytes(count));
  },
}));

import { WalletConnectV1Client } from '../client';
import { WC_V1_SESSION_KEY_SLOT, WC_V1_SESSION_STORAGE_KEY } from '../config';
import { WalletConnectV1Event } from '../types';
import {
  FakeBridge,
  FakeDapp,
  FakeWebSocket,
  installFakeBridge,
} from './fakeBridge';

const KEY = 'a1b2c3d4'.repeat(8);
const OTHER_KEY = 'b1c2d3e4'.repeat(8);
const REQUEST_ID = 1700000000000001;
const STORED_CLIENT_ID = 'stored-client-id';
const CLIENT_ID = /^[0-9a-f]{64}$/;

const rowKey = (topic: string) => `${WC_V1_SESSION_STORAGE_KEY}:${topic}`;

const linkTo = (topic: string, key: string) => ({
  topic,
  version: '1',
  bridge: 'https://bridge.example',
  key,
});

const ENDED_UPDATE = {
  id: expect.any(Number),
  jsonrpc: '2.0',
  method: 'wc_sessionUpdate',
  params: [{ approved: false, chainId: null, networkId: null, accounts: null }],
};

const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('a v1 Disconnect', () => {
  let bridge: FakeBridge;
  let restoreWebSocket: () => void;
  // The connection the test looks at: the one made last.
  let client: WalletConnectV1Client;
  let clients: WalletConnectV1Client[];

  beforeEach(() => {
    mockRows.clear();
    mockRemovedRows.length = 0;
    mockSecure.clear();
    mockBeforeNextIv = null;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    ({ bridge, restore: restoreWebSocket } = installFakeBridge());
    clients = [];
  });

  afterEach(async () => {
    await Promise.all(clients.map((made) => made.disconnect()));
    bridge.sockets.forEach((socket) => socket.close());
    restoreWebSocket();
    jest.restoreAllMocks();
  });

  const newClient = () => {
    client = new WalletConnectV1Client();
    clients.push(client);
    return client;
  };

  /** Follows a link to a new dApp, up to the proposal shown to the user. */
  const pair = async (topic: string, dappId: string, key = KEY) => {
    const dapp = new FakeDapp(dappId, key);
    await dapp.open();
    await newClient().connect(linkTo(topic, key));
    const socket = bridge.sockets[bridge.sockets.length - 1];
    const proposed = new Promise((resolve) =>
      client.once(WalletConnectV1Event.SESSION_REQUEST, resolve)
    );
    await dapp.requestSession(topic, REQUEST_ID);
    await proposed;
    return { dapp, socket };
  };

  /** As `pair`, then approves; `clientId` is the one the dApp was given. */
  const pairAndApprove = async (topic: string, dappId: string, key = KEY) => {
    const { dapp, socket } = await pair(topic, dappId, key);
    await client.approveSession(['ADDR'], undefined, REQUEST_ID);
    const [answer] = await dapp.received();
    const clientId: string = 'result' in answer ? answer.result.peerId : '';
    return { dapp, socket, clientId };
  };

  /** What a wallet socket published, and when it closed, in order. */
  const trafficOf = (socket: FakeWebSocket) =>
    bridge.log.filter(({ from }) => from === socket).map(({ entry }) => entry);

  /** Keeps the next encryption waiting until the returned function is called. */
  const holdNextEncryption = () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockBeforeNextIv = () => held;
    return release;
  };

  it('tells the dApp, and it alone, that the session ended before the socket closes', async () => {
    const { dapp, socket } = await pairAndApprove('topic-a', 'dapp-a');
    await client.disconnect();
    const received = await dapp.received();
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ result: { approved: true } });
    expect(received[1]).toEqual(ENDED_UPDATE);
    expect(trafficOf(socket)).toEqual(['pub dapp-a', 'pub dapp-a', 'close']);
  });

  it('that ends a declined proposal sends nothing after the decline', async () => {
    const { dapp, socket } = await pair('topic-a', 'dapp-a');
    await client.rejectSession(REQUEST_ID);
    const received = await dapp.received();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ error: { code: 5001 } });
    expect(trafficOf(socket)).toEqual(['pub dapp-a', 'close']);
  });

  it.each([
    [
      'the socket is already closed',
      (socket: FakeWebSocket) => socket.close(1006),
    ],
    [
      'the update cannot be encrypted',
      () => {
        mockBeforeNextIv = async () => {
          throw new Error('No random source');
        };
      },
    ],
  ])('still finishes, telling nobody, when %s', async (_name, breakIt) => {
    const { dapp, socket } = await pairAndApprove('topic-a', 'dapp-a');
    expect([...mockRows.keys()]).toEqual([rowKey('topic-a')]);
    breakIt(socket);
    await expect(client.disconnect()).resolves.toBeUndefined();
    expect(await dapp.received()).toHaveLength(1);
    expect(trafficOf(socket)).toEqual(['pub dapp-a', 'close']);
    expect(mockRows.size).toBe(0);
    expect(mockSecure.size).toBe(0);
    expect(client.getSessionData()).toBeNull();
  });

  it('drops what the dApp sends while the update is being encrypted', async () => {
    const { dapp, socket, clientId } = await pairAndApprove(
      'topic-a',
      'dapp-a'
    );
    const shown: number[] = [];
    const errors: unknown[] = [];
    client.on(WalletConnectV1Event.CALL_REQUEST, ({ id }) => shown.push(id));
    client.on(WalletConnectV1Event.PAIRING_FAILED, (error) =>
      errors.push(error)
    );
    const request = (id: number, method: string) =>
      dapp.prepare(clientId, {
        id,
        jsonrpc: '2.0',
        method,
        params: [[{ txn: 'opaque' }]],
      });
    const sendBefore = await request(1, 'algo_signTxn');
    const sendDuring = await request(2, 'algo_signTxn');
    const sendUnknownDuring = await request(3, 'unknown_method');

    sendBefore();
    await tick();
    expect(shown).toEqual([1]);

    const release = holdNextEncryption();
    const disconnecting = client.disconnect();
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    sendDuring();
    sendUnknownDuring();
    await tick();
    release();
    await disconnecting;

    expect(shown).toEqual([1]);
    expect(errors).toEqual([]);
    expect((await dapp.received()).slice(1)).toEqual([ENDED_UPDATE]);
  });

  it('leaves alone a connection made while the update was being encrypted', async () => {
    const old = await pairAndApprove('topic-a', 'dapp-a');
    const release = holdNextEncryption();
    const disconnecting = client.disconnect();
    const next = await pairAndApprove('topic-b', 'dapp-b', OTHER_KEY);
    release();
    await disconnecting;

    expect((await old.dapp.received()).slice(1)).toEqual([ENDED_UPDATE]);
    expect(trafficOf(old.socket)).toEqual([
      'pub dapp-a',
      'pub dapp-a',
      'close',
    ]);
    expect(mockRemovedRows).toEqual([rowKey('topic-a')]);
    expect([...mockRows.keys()]).toEqual([rowKey('topic-b')]);

    // The new connection still works: its request arrives and is shown.
    expect(client.isConnected()).toBe(true);
    expect(client.getSessionData()?.peerId).toBe('dapp-b');
    expect(await next.dapp.received()).toHaveLength(1);
    const shown: number[] = [];
    client.on(WalletConnectV1Event.CALL_REQUEST, ({ id }) => shown.push(id));
    const send = await next.dapp.prepare(next.clientId, {
      id: 4,
      jsonrpc: '2.0',
      method: 'algo_signTxn',
      params: [[{ txn: 'opaque' }]],
    });
    send();
    await tick();
    expect(shown).toEqual([4]);
  });

  describe('client id', () => {
    it('is new for every connection', async () => {
      const first = await pairAndApprove('topic-a', 'dapp-a');
      const second = await pairAndApprove('topic-b', 'dapp-b', OTHER_KEY);
      expect(first.clientId).toMatch(CLIENT_ID);
      expect(second.clientId).toMatch(CLIENT_ID);
      expect(second.clientId).not.toBe(first.clientId);
    });

    it('is used by one connection: a client that failed to connect connects no more', async () => {
      bridge.unreachable = true;
      await expect(newClient().connect(linkTo('topic-a', KEY))).rejects.toThrow(
        'WebSocket error'
      );
      bridge.unreachable = false;
      await expect(client.connect(linkTo('topic-a', KEY))).rejects.toThrow(
        'Connection was already used'
      );
      expect(bridge.sockets).toHaveLength(1);
    });

    it('is new for the pairing after a Disconnect', async () => {
      const first = await pairAndApprove('topic-a', 'dapp-a');
      await client.disconnect();
      const second = await pairAndApprove('topic-b', 'dapp-b');
      expect(first.clientId).toMatch(CLIENT_ID);
      expect(second.clientId).toMatch(CLIENT_ID);
      expect(second.clientId).not.toBe(first.clientId);
    });

    it('is new for the pairing after a decline', async () => {
      await pair('topic-a', 'dapp-a');
      // A decline does not carry the client id, so it is read from the session.
      const declined = client.getSessionData()?.clientId;
      await client.rejectSession(REQUEST_ID);
      const { clientId } = await pairAndApprove('topic-b', 'dapp-b');
      expect(declined).toMatch(CLIENT_ID);
      expect(clientId).toMatch(CLIENT_ID);
      expect(clientId).not.toBe(declined);
    });

    it('is the stored one for a restored session', async () => {
      await newClient().connect(linkTo('topic-stored', KEY), {
        connected: true,
        accounts: ['ADDR'],
        chainId: 416001,
        bridge: 'https://bridge.example',
        key: KEY,
        clientId: STORED_CLIENT_ID,
        clientMeta: null,
        peerId: 'stored-dapp',
        peerMeta: null,
        handshakeId: 1,
        handshakeTopic: 'topic-stored',
      });
      expect([...bridge.sockets[0].topics]).toEqual([STORED_CLIENT_ID]);
    });
  });
});
