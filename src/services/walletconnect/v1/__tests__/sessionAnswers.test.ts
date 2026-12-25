// The answer to a proposal takes a while to build. When the connection ends
// meanwhile, nothing is published; another connection is never touched.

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

let mockReleaseAccounts: () => void = () => {};
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: () =>
      new Promise((resolve) => {
        mockReleaseAccounts = () => resolve([{ address: 'ADDR' }]);
      }),
  },
}));
jest.mock('../../utils', () => ({
  resolveProposalEligibility: async () => [
    { account: { address: 'ADDR' }, eligibleChains: [416001], errorChains: [] },
  ],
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
  internals.socket = {
    publishToTopic,
    ready: async () => {},
    destroy,
    onTopicMessage: jest.fn(),
    subscribeToTopic: jest.fn(async () => {}),
  };
  internals.clientId = `client-${peerId}`;
  internals.handshakeId = 1;
  internals.sessionData = {
    handshakeTopic: topic,
    peerId,
    handshakeId: 1,
    chainId: 416001,
    connected: false,
    accounts: [],
  };
  return { publishToTopic, destroy };
};

describe('v1 session answers', () => {
  let client: WalletConnectV1Client;
  beforeEach(() => {
    client = new WalletConnectV1Client();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('rejectSession publishes nothing when the connection ended meanwhile, and leaves another alone', async () => {
    const old = installSession(client, 'topic-s1', 'peer-s1');
    const other = new WalletConnectV1Client();
    const next = installSession(other, 'topic-s2', 'peer-s2');
    const answer = client.rejectSession(1);
    client.destroy();
    await expect(answer).rejects.toThrow('Connection is no longer open');
    expect(old.publishToTopic).not.toHaveBeenCalled();
    expect(next.publishToTopic).not.toHaveBeenCalled();
    expect(next.destroy).not.toHaveBeenCalled();
    expect(other.getSessionData()?.peerId).toBe('peer-s2');
  });

  it('rejectSession on an unchanged session publishes to its peer and disconnects it', async () => {
    const only = installSession(client, 'topic-s1', 'peer-s1');
    await client.rejectSession(1);
    expect(only.publishToTopic).toHaveBeenCalledTimes(1);
    expect(only.publishToTopic.mock.calls[0][0]).toBe('peer-s1');
    expect(only.destroy).toHaveBeenCalledTimes(1);
  });

  it('rejectSession without session data refuses and publishes nothing', async () => {
    const only = installSession(client, 'topic-s1', 'peer-s1');
    (client as unknown as Record<string, unknown>).sessionData = null;
    await expect(client.rejectSession(1)).rejects.toThrow(
      'Session request is no longer held'
    );
    expect(only.publishToTopic).not.toHaveBeenCalled();
    expect(only.destroy).not.toHaveBeenCalled();
  });

  it('rejectSession of a request without a client id publishes to the handshake topic and disconnects', async () => {
    const only = installSession(client, 'topic-s1', '');
    await client.rejectSession(1);
    expect(only.publishToTopic).toHaveBeenCalledTimes(1);
    expect(only.publishToTopic.mock.calls[0][0]).toBe('topic-s1');
    expect(only.destroy).toHaveBeenCalledTimes(1);
  });

  it('approveSession answers once when it is called twice', async () => {
    const only = installSession(client, 'topic-s1', 'peer-s1');
    const first = client.approveSession(['ADDR'], undefined, 1);
    await expect(client.approveSession(['ADDR'], undefined, 1)).rejects.toThrow(
      'Connection was already approved'
    );
    mockReleaseAccounts();
    await first;
    expect(only.publishToTopic).toHaveBeenCalledTimes(1);
  });

  it('approveSession publishes nothing when the connection ended meanwhile, and leaves another alone', async () => {
    const old = installSession(client, 'topic-s1', 'peer-s1');
    const other = new WalletConnectV1Client();
    const next = installSession(other, 'topic-s2', 'peer-s2');
    const answer = client.approveSession(['ADDR'], undefined, 1);
    client.destroy();
    await Promise.resolve();
    mockReleaseAccounts();
    await expect(answer).rejects.toThrow('Connection is no longer open');
    expect(old.publishToTopic).not.toHaveBeenCalled();
    expect(next.publishToTopic).not.toHaveBeenCalled();
    expect(other.getSessionData()?.peerId).toBe('peer-s2');
  });

  it('approveSession on an unchanged session publishes to its peer', async () => {
    const only = installSession(client, 'topic-s1', 'peer-s1');
    const answer = client.approveSession(['ADDR'], undefined, 1);
    await Promise.resolve();
    mockReleaseAccounts();
    await answer;
    expect(only.publishToTopic).toHaveBeenCalledTimes(1);
    expect(only.publishToTopic.mock.calls[0][0]).toBe('peer-s1');
  });
});
