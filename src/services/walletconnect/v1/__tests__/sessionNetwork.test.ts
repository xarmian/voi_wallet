// The network of a v1 session, followed from the session request to the answer
// the dApp receives, the stored row and a restored session. The client, the
// websocket class, the crypto and the account eligibility check are the real
// ones; the bridge, the storage and the signing lookup are stand-ins.

const mockKv = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: async (k: string, v: string) => void mockKv.set(k, v),
    getItem: async (k: string) => mockKv.get(k) ?? null,
    removeItem: async (k: string) => void mockKv.delete(k),
    getAllKeys: async () => [...mockKv.keys()],
    multiRemove: async (keys: string[]) =>
      void keys.forEach((k) => mockKv.delete(k)),
  },
}));
const mockSecure = new Map<string, string>();
jest.mock('@/platform', () => ({
  secureStorage: {
    setItem: async (k: string, v: string) => void mockSecure.set(k, v),
    getItem: async (k: string) => mockSecure.get(k) ?? null,
    deleteItem: async (k: string) => void mockSecure.delete(k),
  },
  connectivity: { subscribe: () => () => {} },
  isOffline: () => false,
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => [
      { id: 'std', address: 'STD', type: 'standard' },
      { id: 'rk', address: 'RK', type: 'rekeyed' },
    ],
  },
}));
const mockSigningInfo = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: (address: string, networkId: string) =>
      mockSigningInfo(address, networkId),
  },
}));
// Only the random source is replaced: the native one yields zeros under jest.
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: async (count: number) =>
    new Uint8Array(jest.requireActual('crypto').randomBytes(count)),
}));
// What the service pulls in at load time and this test does not use.
jest.mock('../../client', () => ({
  WalletConnectClient: { getInstance: () => ({}) },
}));
jest.mock('../../messagesRetention', () => ({
  sweepWalletConnectMessageStore: jest.fn(async () => ({})),
}));
jest.mock('@/services/deeplink', () => ({ DeepLinkService: {} }));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
  },
}));

import { chainIdFor, getNetworkConfig } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import { WalletConnectService } from '../..';
import { WalletConnectV1Client } from '../client';
import { WalletConnectV1Connections } from '../connections';
import { WC_V1_SESSION_STORAGE_KEY } from '../config';
import { WalletConnectV1Event, type WalletConnectV1Response } from '../types';
import { FakeBridge, FakeDapp, installFakeBridge } from './fakeBridge';

const VOI = chainIdFor(getNetworkConfig(NetworkId.VOI_MAINNET));
const ALGORAND = chainIdFor(getNetworkConfig(NetworkId.ALGORAND_MAINNET));
const BRIDGE = 'https://bridge.example';
const KEY = 'a1b2c3d4'.repeat(8);
const TOPIC = 'handshake-topic';
const REQUEST_ID = 1700000000000001;
const NEXT_REQUEST_ID = 1700000000000002;

describe('the network of a v1 session', () => {
  let bridge: FakeBridge;
  let restoreWebSocket: () => void;
  let client: WalletConnectV1Client;
  const dapps: FakeDapp[] = [];

  const newClient = () => new WalletConnectV1Client();
  const link = (topic = TOPIC) => ({
    topic,
    version: '1',
    bridge: BRIDGE,
    key: KEY,
  });
  const nextRequest = () =>
    new Promise<{ id: number; chainId: number }>((resolve) =>
      client.once(WalletConnectV1Event.SESSION_REQUEST, resolve)
    );
  const openDapp = async (clientId: string) => {
    const dapp = new FakeDapp(clientId, KEY);
    dapps.push(dapp);
    await dapp.open();
    return dapp;
  };
  /** Pairs with a dApp that requested `chainId`. */
  const pair = async (chainId?: unknown) => {
    const dapp = await openDapp('dapp');
    await client.connect(link());
    const proposed = nextRequest();
    await dapp.requestSession(TOPIC, REQUEST_ID, chainId);
    return { dapp, request: await proposed };
  };
  const storedRow = () => {
    const row = mockKv.get(`${WC_V1_SESSION_STORAGE_KEY}:${TOPIC}`);
    return row ? JSON.parse(row) : null;
  };
  const answerTo = async (dapp: FakeDapp) => {
    const received = (await dapp.received()) as WalletConnectV1Response[];
    expect(received).toHaveLength(1);
    return received[0];
  };

  beforeEach(() => {
    mockKv.clear();
    mockSecure.clear();
    mockSigningInfo.mockReset().mockResolvedValue({
      canSign: true,
      scheme: 'ed25519',
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    ({ bridge, restore: restoreWebSocket } = installFakeBridge());
    client = newClient();
  });

  afterEach(async () => {
    await client.disconnect();
    dapps.splice(0).forEach((dapp) => dapp.socket.close());
    restoreWebSocket();
    jest.restoreAllMocks();
  });

  it('a request with no chain id states no network and is not approved without a pick', async () => {
    const dapp = await openDapp('dapp');
    await client.connect(link());
    const proposed = nextRequest();
    (
      await dapp.prepare(TOPIC, {
        id: REQUEST_ID,
        jsonrpc: '2.0',
        method: 'wc_sessionRequest',
        params: [{ peerId: 'dapp', peerMeta: { name: 'dApp' } }],
      })
    )();
    expect((await proposed).chainId).toBe(4160);

    await expect(
      client.approveSession(['STD'], undefined, REQUEST_ID)
    ).rejects.toThrow('Unsupported v1 chain');
    expect(await dapp.received()).toEqual([]);
    expect(client.getSessionData()?.connected).toBe(false);
    expect(storedRow()).toBeNull();
  });

  it.each([
    [4160, VOI, 5656393, 'Pera Wallet'],
    [4160, ALGORAND, 4160, 'Pera Wallet'],
    [0, VOI, 5656393, 'Pera Wallet'],
    [416001, ALGORAND, 416001, 'Pera Wallet'],
    [5656393, VOI, 5656393, 'Voi Wallet'],
  ])(
    'a request for %s approved on %s is answered and stored with %s',
    async (requested, picked, expected, name) => {
      const { dapp } = await pair(requested);
      await client.approveSession(['STD'], picked, REQUEST_ID);

      const { result } = await answerTo(dapp);
      expect(result).toMatchObject({
        approved: true,
        chainId: expected,
        networkId: expected,
        accounts: ['STD'],
      });
      expect(result.peerMeta.name).toBe(name);
      expect(storedRow()).toMatchObject({ connected: true, chainId: expected });
      expect(storedRow().clientMeta.name).toBe(name);
    }
  );

  it.each([
    [416001, undefined, 416001],
    [5656393, undefined, 5656393],
  ])(
    'a request that states one network, %s, needs no pick',
    async (requested, picked, expected) => {
      const { dapp } = await pair(requested);
      await client.approveSession(['STD'], picked, REQUEST_ID);
      expect((await answerTo(dapp)).result.chainId).toBe(expected);
    }
  );

  it.each([
    [416001, VOI],
    [5656393, ALGORAND],
    [4160, 'algorand:unknown'],
    ['4160', ALGORAND],
    [1, ALGORAND],
  ])(
    'a request for %j is not approved on %s, which it was not offered',
    async (requested, picked) => {
      const { dapp } = await pair(requested);
      await expect(
        client.approveSession(['STD'], picked, REQUEST_ID)
      ).rejects.toThrow('Unsupported v1 chain');
      expect(await dapp.received()).toEqual([]);
      expect(client.getSessionData()?.connected).toBe(false);
      expect(storedRow()).toBeNull();
      expect(mockSigningInfo).not.toHaveBeenCalled();
    }
  );

  it('probes the accounts on the picked network only', async () => {
    // RK is rekeyed to a key this wallet holds on Algorand alone.
    mockSigningInfo.mockImplementation(
      async (address: string, networkId: string) => ({
        canSign: address === 'STD' || networkId === NetworkId.ALGORAND_MAINNET,
        scheme: 'ed25519',
      })
    );
    const { dapp } = await pair(4160);
    await client.approveSession(['STD', 'RK'], VOI, REQUEST_ID);
    expect((await answerTo(dapp)).result.accounts).toEqual(['STD']);
    expect(new Set(mockSigningInfo.mock.calls.map(([, id]) => id))).toEqual(
      new Set([NetworkId.VOI_MAINNET])
    );
  });

  it('a restored session approves accounts on the picked network only', async () => {
    await pair(4160);
    await client.approveSession(['STD'], VOI, REQUEST_ID);
    (client as unknown as { socket: { destroy(): void } }).socket.destroy();

    const connections = new WalletConnectV1Connections();
    jest
      .spyOn(WalletConnectV1Connections, 'getInstance')
      .mockReturnValue(connections);
    const service = new WalletConnectService();
    await connections.load();
    expect(connections.has(TOPIC)).toBe(true);
    expect(service.getApprovedAccountsForChain(TOPIC, VOI)).toEqual([
      `${VOI}:STD`,
    ]);
    expect(service.getApprovedAccountsForChain(TOPIC, ALGORAND)).toEqual([]);
    await connections.resetForWipe();
  });

  describe('a decline', () => {
    it('reads as a rejection by default and carries another reason as given', async () => {
      const { dapp } = await pair(416001);
      await client.rejectSession(REQUEST_ID);
      expect(await answerTo(dapp)).toEqual({
        id: REQUEST_ID,
        jsonrpc: '2.0',
        error: { code: 5001, message: 'User rejected session' },
      });
    });

    it('carries the reason it is given', async () => {
      const { dapp } = await pair(416001);
      await client.rejectSession(REQUEST_ID, 'Request expired.');
      expect((await answerTo(dapp)).error).toEqual({
        code: 5001,
        message: 'Request expired.',
      });
    });
  });

  describe('an answer that names a request of another connection', () => {
    /** The reviewed request, and a second connection with its own. */
    const two = async () => {
      const first = await pair(4160);
      const next = await openDapp('next');
      const other = newClient();
      await other.connect(link('next-topic'));
      const proposed = new Promise((resolve) =>
        other.once(WalletConnectV1Event.SESSION_REQUEST, resolve)
      );
      await next.requestSession('next-topic', NEXT_REQUEST_ID, 5656393);
      await proposed;
      return { first: first.dapp, next, other };
    };
    const expectBothIntact = async (
      first: FakeDapp,
      next: FakeDapp,
      other: WalletConnectV1Client
    ) => {
      expect(await first.received()).toEqual([]);
      expect(await next.received()).toEqual([]);
      expect(other.getSessionData()).toMatchObject({
        peerId: 'next',
        handshakeId: NEXT_REQUEST_ID,
        connected: false,
      });
      expect(mockKv.size).toBe(0);
      // Each request can still be answered, on its own connection.
      await other.approveSession(['STD'], VOI, NEXT_REQUEST_ID);
      expect((await answerTo(next)).result).toMatchObject({
        approved: true,
        chainId: 5656393,
      });
      expect(await first.received()).toEqual([]);
      await client.approveSession(['STD'], ALGORAND, REQUEST_ID);
      expect((await answerTo(first)).result.chainId).toBe(4160);
      await other.disconnect();
    };

    it('an approval publishes, changes and stores nothing', async () => {
      const { first, next, other } = await two();
      await expect(
        other.approveSession(['STD'], VOI, REQUEST_ID)
      ).rejects.toThrow('Session request is no longer held');
      expect(mockSigningInfo).not.toHaveBeenCalled();
      await expectBothIntact(first, next, other);
    });

    it('a decline publishes nothing and keeps the connection', async () => {
      const { first, next, other } = await two();
      await expect(other.rejectSession(REQUEST_ID)).rejects.toThrow(
        'Session request is no longer held'
      );
      await expectBothIntact(first, next, other);
    });

    it('a decline is refused before the connection has a request', async () => {
      await pair(4160);
      const other = newClient();
      await other.connect(link('next-topic'));
      await expect(other.rejectSession(REQUEST_ID)).rejects.toThrow(
        'Session request is no longer held'
      );
      expect(
        bridge.log.filter(({ entry }) => entry === 'pub next-topic')
      ).toEqual([]);
      const next = await openDapp('next');
      const proposed = new Promise<{ id: number }>((resolve) =>
        other.once(WalletConnectV1Event.SESSION_REQUEST, resolve)
      );
      await next.requestSession('next-topic', NEXT_REQUEST_ID, 5656393);
      expect((await proposed).id).toBe(NEXT_REQUEST_ID);
      await other.disconnect();
    });
  });

  it('a message with one changed byte is dropped and not answered', async () => {
    const dapp = await openDapp('dapp');
    await client.connect(link());
    const requested = jest.fn();
    client.on(WalletConnectV1Event.SESSION_REQUEST, requested);
    const handled = jest.spyOn(
      client as unknown as { handleMessage: () => Promise<void> },
      'handleMessage'
    );
    const publish = await dapp.prepare(TOPIC, {
      id: REQUEST_ID,
      jsonrpc: '2.0',
      method: 'wc_sessionRequest',
      params: [{ peerId: 'dapp', peerMeta: { name: 'dApp' }, chainId: 4160 }],
    });
    const { send } = dapp.socket;
    dapp.socket.send = (data: string) => {
      const message = JSON.parse(data);
      const payload = JSON.parse(message.payload);
      // The last IV byte: the message still decrypts, with one digit of its id
      // changed.
      const last = parseInt(payload.iv.slice(-2), 16) ^ 1;
      payload.iv = payload.iv.slice(0, -2) + last.toString(16).padStart(2, '0');
      send.call(
        dapp.socket,
        JSON.stringify({ ...message, payload: JSON.stringify(payload) })
      );
    };
    publish();
    expect(handled).toHaveBeenCalledTimes(1);
    await handled.mock.results[0].value;
    expect(requested).not.toHaveBeenCalled();
    expect(client.getSessionData()).toBeNull();
    expect(await dapp.received()).toEqual([]);
  });
});
