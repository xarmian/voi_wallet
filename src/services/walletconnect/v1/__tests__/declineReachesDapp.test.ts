// A v1 dApp hears only what is published to its own client id: it never
// subscribes to the handshake topic it sent the request to. The answer to a
// proposal is therefore followed here across a bridge that routes by topic, to
// a dApp that listens the way the reference client does.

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
import { decryptMessage, encryptMessage } from '../crypto';
import { WalletConnectV1Event, WalletConnectV1Response } from '../types';

const BRIDGE = 'https://bridge.example';
const KEY = 'a1b2c3d4'.repeat(8);
const HANDSHAKE_TOPIC = 'handshake-topic';
const DAPP_CLIENT_ID = 'dapp-client-id';
const REQUEST_ID = 1700000000000001;

/** Relays a publish only to the sockets subscribed to its topic. */
class FakeBridge {
  readonly sockets: FakeWebSocket[] = [];
  readonly log: { from: FakeWebSocket; entry: string }[] = [];

  receive(from: FakeWebSocket, data: string): void {
    const { topic, type } = JSON.parse(data) as { topic: string; type: string };
    if (type === 'sub') {
      from.topics.add(topic);
      return;
    }
    this.log.push({ from, entry: `pub ${topic}` });
    this.sockets
      .filter((socket) => socket.readyState === FakeWebSocket.OPEN)
      .filter((socket) => socket.topics.has(topic))
      .forEach((socket) => socket.onmessage?.({ data }));
  }
}

let bridge: FakeBridge;

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  readonly topics = new Set<string>();
  onopen: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;

  constructor() {
    bridge.sockets.push(this);
    queueMicrotask(() => {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    });
  }

  send(data: string): void {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error('Not open');
    bridge.receive(this, data);
  }

  close(): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    bridge.log.push({ from: this, entry: 'close' });
    this.onclose?.({ code: 1000 });
  }
}

/** Subscribes to its own client id only, as the reference client does. */
class FakeDapp {
  readonly socket = new FakeWebSocket();
  private readonly inbox: Promise<string>[] = [];

  async open(): Promise<void> {
    this.socket.onmessage = ({ data }) => {
      const { payload } = JSON.parse(data) as { payload: string };
      this.inbox.push(decryptMessage(JSON.parse(payload), KEY));
    };
    await new Promise<void>((resolve) => {
      this.socket.onopen = resolve;
    });
    this.socket.send(
      JSON.stringify({ topic: DAPP_CLIENT_ID, type: 'sub', payload: '' })
    );
  }

  async requestSession(): Promise<void> {
    const request = {
      id: REQUEST_ID,
      jsonrpc: '2.0',
      method: 'wc_sessionRequest',
      params: [
        {
          peerId: DAPP_CLIENT_ID,
          peerMeta: {
            name: 'dApp',
            description: null,
            url: 'https://dapp.example',
            icons: [],
          },
          chainId: 416001,
        },
      ],
    };
    const payload = await encryptMessage(JSON.stringify(request), KEY);
    this.socket.send(
      JSON.stringify({
        topic: HANDSHAKE_TOPIC,
        type: 'pub',
        payload: JSON.stringify(payload),
      })
    );
  }

  async received(): Promise<WalletConnectV1Response[]> {
    const messages = await Promise.all(this.inbox);
    return messages.map((message) => JSON.parse(message));
  }
}

describe('the answer to a v1 connection proposal', () => {
  const original = (globalThis as { WebSocket?: unknown }).WebSocket;
  let client: WalletConnectV1Client;
  let dapp: FakeDapp;

  /** What the wallet published, and when it closed its socket, in order. */
  const walletTraffic = () =>
    bridge.log
      .filter(({ from }) => from !== dapp.socket)
      .map(({ entry }) => entry);

  beforeEach(async () => {
    bridge = new FakeBridge();
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    client = new (
      WalletConnectV1Client as unknown as new () => WalletConnectV1Client
    )();
    dapp = new FakeDapp();
    await dapp.open();
    await client.connect({
      topic: HANDSHAKE_TOPIC,
      version: '1',
      bridge: BRIDGE,
      key: KEY,
    });
    const proposed = new Promise((resolve) =>
      client.once(WalletConnectV1Event.SESSION_REQUEST, resolve)
    );
    await dapp.requestSession();
    await proposed;
  });

  afterEach(async () => {
    await client.disconnect();
    dapp.socket.close();
    (globalThis as { WebSocket?: unknown }).WebSocket = original;
  });

  it('reaches the dApp when the user declines', async () => {
    await client.rejectSession();
    expect(await dapp.received()).toEqual([
      {
        id: REQUEST_ID,
        jsonrpc: '2.0',
        error: { code: 5001, message: 'User rejected session' },
      },
    ]);
  });

  it('is published to the dApp alone, before the socket closes, when the user declines', async () => {
    await client.rejectSession();
    expect(walletTraffic()).toEqual([`pub ${DAPP_CLIENT_ID}`, 'close']);
  });

  it('reaches the dApp when the user approves', async () => {
    await client.approveSession(['ADDR']);
    const received = await dapp.received();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      id: REQUEST_ID,
      result: { approved: true, accounts: ['ADDR'] },
    });
    expect(walletTraffic()).toEqual([`pub ${DAPP_CLIENT_ID}`]);
  });
});
