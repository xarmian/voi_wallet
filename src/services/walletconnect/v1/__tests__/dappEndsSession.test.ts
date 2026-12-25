// A v1 session can end without the user pressing Disconnect: the dApp ends it.
// These follow that across the bridge, through the real client, websocket class
// and crypto.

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
    client = new WalletConnectV1Client();
    dappSockets = [];
    ended = [];
    errors = [];
    client.on(WalletConnectV1Event.SESSION_ENDED, (e) => ended.push(e));
    client.on(WalletConnectV1Event.PAIRING_FAILED, (e) => errors.push(e));
  });

  afterEach(async () => {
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
    expect(JSON.parse(mockSecure.get(WC_V1_SESSION_KEY_SLOT) ?? '[]')).toEqual([
      { topic, key: expect.any(String) },
    ]);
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
    });

    it('does not come back when its approval is still being stored', async () => {
      const dapp = await pair('topic-a', 'dapp-a', KEY_A);
      const { storing, release } = holdNextRow();
      const approving = client.approveSession(['ADDR'], undefined, REQUEST_ID);
      await storing;
      (await dapp.prepare(walletId(), KILL_SESSION))();
      await settle();
      release();
      await approving;
      await settle();

      expectNothingLeft();
      expect(ended).toEqual([{ topic: 'topic-a' }]);
      expect(errors).toEqual([]);
      expect(await dapp.received()).toEqual([APPROVAL]);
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

    it('leaves another connection alone', async () => {
      const dappA = await pairAndApprove('topic-a', 'dapp-a', KEY_A);
      const end = await dappA.prepare(walletId(), KILL_SESSION);
      const first = client;
      client = new WalletConnectV1Client();
      const dappB = await pairAndApprove('topic-b', 'dapp-b', KEY_B);
      end();
      await settle();
      expect(first.getSessionData()).toBeNull();
      expect(ended).toEqual([{ topic: 'topic-a' }]);
      expect(client.isConnected()).toBe(true);
      expect(client.getSessionData()?.peerId).toBe('dapp-b');
      expect(await dappB.received()).toEqual([APPROVAL]);
      expectStored('topic-b');
    });
  });
});
