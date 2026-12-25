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
import { WalletConnectV1Event } from '../types';
import { FakeBridge, FakeDapp, installFakeBridge } from './fakeBridge';

const BRIDGE = 'https://bridge.example';
const KEY = 'a1b2c3d4'.repeat(8);
const HANDSHAKE_TOPIC = 'handshake-topic';
const DAPP_CLIENT_ID = 'dapp-client-id';
const REQUEST_ID = 1700000000000001;

describe('the answer to a v1 connection proposal', () => {
  let bridge: FakeBridge;
  let restoreWebSocket: () => void;
  let client: WalletConnectV1Client;
  let dapp: FakeDapp;

  /** What the wallet published, and when it closed its socket, in order. */
  const walletTraffic = () =>
    bridge.log
      .filter(({ from }) => from !== dapp.socket)
      .map(({ entry }) => entry);

  beforeEach(async () => {
    ({ bridge, restore: restoreWebSocket } = installFakeBridge());
    client = new (
      WalletConnectV1Client as unknown as new () => WalletConnectV1Client
    )();
    dapp = new FakeDapp(DAPP_CLIENT_ID, KEY);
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
    await dapp.requestSession(HANDSHAKE_TOPIC, REQUEST_ID);
    await proposed;
  });

  afterEach(async () => {
    await client.disconnect();
    dapp.socket.close();
    restoreWebSocket();
  });

  it('reaches the dApp when the user declines', async () => {
    await client.rejectSession(REQUEST_ID);
    expect(await dapp.received()).toEqual([
      {
        id: REQUEST_ID,
        jsonrpc: '2.0',
        error: { code: 5001, message: 'User rejected session' },
      },
    ]);
  });

  it('is published to the dApp alone, before the socket closes, when the user declines', async () => {
    await client.rejectSession(REQUEST_ID);
    expect(walletTraffic()).toEqual([`pub ${DAPP_CLIENT_ID}`, 'close']);
  });

  it('reaches the dApp when the user approves', async () => {
    await client.approveSession(['ADDR'], undefined, REQUEST_ID);
    const received = await dapp.received();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      id: REQUEST_ID,
      result: { approved: true, accounts: ['ADDR'] },
    });
    expect(walletTraffic()).toEqual([`pub ${DAPP_CLIENT_ID}`]);
  });
});
