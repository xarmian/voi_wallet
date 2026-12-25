// A v1 connection that ends while something of it still awaits: it finishes, or
// is dropped, without touching another connection.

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

let mockReleaseDelete: () => void = () => {};
jest.mock('../sessionCleanup', () => ({
  deleteV1Session: () =>
    new Promise<void>((resolve) => {
      mockReleaseDelete = resolve;
    }),
  deleteV1Sessions: async () => {},
}));

let mockReleaseDecrypt: (value: unknown) => void = () => {};
jest.mock('../protocol', () => ({
  ...jest.requireActual('../protocol'),
  parseEncryptedPayload: () => ({ data: 'x', hmac: 'y', iv: 'z' }),
  decryptRequest: () =>
    new Promise((resolve) => {
      mockReleaseDecrypt = resolve;
    }),
}));

import { WalletConnectV1Client } from '../client';

const KEY = 'a1b2c3d4'.repeat(8);

const installSession = (
  client: WalletConnectV1Client,
  topic: string,
  peerId: string
) => {
  const publishToTopic = jest.fn();
  const destroy = jest.fn();
  const internals = client as unknown as Record<string, unknown>;
  internals.config = {
    topic,
    version: '1',
    bridge: 'https://bridge',
    key: KEY,
  };
  internals.socket = { publishToTopic, ready: async () => {}, destroy };
  internals.sessionData = {
    handshakeTopic: topic,
    peerId,
    connected: true,
    accounts: [],
  };
  return { publishToTopic, destroy };
};

const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('v1 answer window', () => {
  let client: WalletConnectV1Client;
  beforeEach(() => {
    client = new WalletConnectV1Client();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('disconnect leaves another connection alone during its storage delete', async () => {
    installSession(client, 'topic-s1', 'peer-s1');
    const other = new WalletConnectV1Client();
    const next = installSession(other, 'topic-s2', 'peer-s2');
    const done = client.disconnect();
    await tick();
    mockReleaseDelete();
    await done;
    expect(other.getOpenSession()?.peerId).toBe('peer-s2');
    expect(next.publishToTopic).not.toHaveBeenCalled();
    expect(next.destroy).not.toHaveBeenCalled();
  });

  it('a message still decrypting when its connection ends is dropped, and answered to no peer', async () => {
    const old = installSession(client, 'topic-s1', 'peer-s1');
    const next = installSession(
      new WalletConnectV1Client(),
      'topic-s2',
      'peer-s2'
    );
    const handling = (
      client as unknown as { handleMessage: (p: string) => Promise<void> }
    ).handleMessage('payload');
    await tick();
    client.destroy();
    mockReleaseDecrypt({ id: 9, method: 'unknown_method', params: [] });
    await handling;
    expect(old.publishToTopic).not.toHaveBeenCalled();
    expect(next.publishToTopic).not.toHaveBeenCalled();
  });

  it('a message that decrypts on an unchanged session is still handled', async () => {
    const only = installSession(client, 'topic-s1', 'peer-s1');
    const handling = (
      client as unknown as { handleMessage: (p: string) => Promise<void> }
    ).handleMessage('payload');
    await tick();
    mockReleaseDecrypt({ id: 9, method: 'unknown_method', params: [] });
    await handling;
    expect(only.publishToTopic).toHaveBeenCalledTimes(1);
  });
});
