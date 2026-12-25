// A connection serves the first session request it receives. A later one on the
// same connection changes nothing, whether or not the first was answered.

jest.mock('@/platform', () => ({
  secureStorage: {
    setItem: async () => {},
    getItem: async () => null,
    deleteItem: async () => {},
  },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: async () => {},
    getItem: async () => null,
    removeItem: async () => {},
    getAllKeys: async () => [],
    multiRemove: async () => {},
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
import { WalletConnectV1Event, type WalletConnectV1Request } from '../types';
import { FakeBridge, FakeDapp, installFakeBridge } from './fakeBridge';

const BRIDGE = 'https://bridge.example';
const KEY = 'a1b2c3d4'.repeat(8);
const HANDSHAKE_TOPIC = 'handshake-topic';
const DAPP_CLIENT_ID = 'dapp-client-id';
const REQUEST_ID = 1700000000000001;

describe('a later session request on the same connection', () => {
  let bridge: FakeBridge;
  let restoreWebSocket: () => void;
  let client: WalletConnectV1Client;
  let dapp: FakeDapp;
  let requests: { id: number }[];

  const walletTraffic = () =>
    bridge.log
      .filter(({ from }) => from !== dapp.socket)
      .map(({ entry }) => entry);

  /** Resolves once the wallet has handled every message sent before it. */
  const send = async (topic: string, request: WalletConnectV1Request) => {
    const handleMessage = jest.spyOn(
      client as unknown as { handleMessage: () => Promise<void> },
      'handleMessage'
    );
    (await dapp.prepare(topic, request))();
    expect(handleMessage).toHaveBeenCalledTimes(1);
    await handleMessage.mock.results[0].value;
    handleMessage.mockRestore();
  };

  const sessionRequest = (
    over: Partial<WalletConnectV1Request> = {}
  ): WalletConnectV1Request => ({
    id: REQUEST_ID + 7,
    jsonrpc: '2.0',
    method: 'wc_sessionRequest',
    params: [
      {
        peerId: 'other-peer',
        peerMeta: {
          name: 'Other',
          description: null,
          url: 'https://other.example',
          icons: [],
        },
        chainId: 4160,
      },
    ],
    ...over,
  });

  beforeEach(async () => {
    ({ bridge, restore: restoreWebSocket } = installFakeBridge());
    client = new WalletConnectV1Client();
    dapp = new FakeDapp(DAPP_CLIENT_ID, KEY);
    await dapp.open();
    await client.connect({
      topic: HANDSHAKE_TOPIC,
      version: '1',
      bridge: BRIDGE,
      key: KEY,
    });
    requests = [];
    const proposed = new Promise<void>((resolve) =>
      client.on(WalletConnectV1Event.SESSION_REQUEST, (request) => {
        requests.push(request);
        resolve();
      })
    );
    await dapp.requestSession(HANDSHAKE_TOPIC, REQUEST_ID);
    await proposed;
  });

  afterEach(async () => {
    await client.disconnect();
    dapp.socket.close();
    restoreWebSocket();
  });

  it('before an answer: the first request is the one approved', async () => {
    await send(HANDSHAKE_TOPIC, sessionRequest());
    expect(requests.map(({ id }) => id)).toEqual([REQUEST_ID]);

    await client.approveSession(['ADDR'], undefined, REQUEST_ID);
    expect({
      chainId: client.getSessionData()?.chainId,
      peer: client.getSessionData()?.peerId,
      sentTo: walletTraffic(),
    }).toEqual({
      chainId: 416001,
      peer: DAPP_CLIENT_ID,
      sentTo: [`pub ${DAPP_CLIENT_ID}`],
    });
  });

  it('after an approval: the session stays connected with its accounts', async () => {
    await client.approveSession(['ADDR'], undefined, REQUEST_ID);
    const before = { ...client.getSessionData() };
    const { clientId } = client.getSessionData()!;

    await send(HANDSHAKE_TOPIC, sessionRequest());
    await send(clientId, sessionRequest());

    expect(client.getSessionData()).toEqual(before);
    expect(client.getSessionData()?.connected).toBe(true);
    expect(client.getSessionData()?.accounts).toEqual(['ADDR']);
    expect(requests.map(({ id }) => id)).toEqual([REQUEST_ID]);
    expect(walletTraffic()).toEqual([`pub ${DAPP_CLIENT_ID}`]);
  });

  it('leaves the topic of the first request as it was', async () => {
    const topicOf = () =>
      (client as unknown as { handshakeTopic: string }).handshakeTopic;
    await client.approveSession(['ADDR'], undefined, REQUEST_ID);
    await send(client.getSessionData()!.clientId, sessionRequest());
    expect(topicOf()).toBe(HANDSHAKE_TOPIC);
  });

  it('another connection serves its own request, and this one keeps its peer', async () => {
    const next = new FakeDapp('next-client-id', KEY);
    await next.open();
    const other = new WalletConnectV1Client();
    await other.connect({
      topic: 'next-topic',
      version: '1',
      bridge: BRIDGE,
      key: KEY,
    });
    const proposed = new Promise((resolve) =>
      other.once(WalletConnectV1Event.SESSION_REQUEST, resolve)
    );
    await next.requestSession('next-topic', REQUEST_ID + 9);
    await expect(proposed).resolves.toMatchObject({ id: REQUEST_ID + 9 });
    expect(other.getSessionData()?.peerId).toBe('next-client-id');
    expect(client.getSessionData()?.peerId).toBe(DAPP_CLIENT_ID);
    expect(requests.map(({ id }) => id)).toEqual([REQUEST_ID]);
    await other.disconnect();
    next.socket.close();
  });
});
