// Every v1 connection answers with its own key, to its own peer. An answer names
// the topic its request arrived on, and is refused when that connection is not
// open, so it can never reach a peer that did not make the request.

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

import { WalletConnectV1Client } from '../client';
import { WalletConnectV1Connections } from '../connections';

const KEY = 'a1b2c3d4'.repeat(8);

const installSession = (
  client: WalletConnectV1Client,
  topic: string,
  peerId: string
) => {
  const publishToTopic = jest.fn();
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
    destroy: jest.fn(),
  };
  internals.sessionData = {
    handshakeTopic: topic,
    peerId,
    connected: true,
    accounts: [],
  };
  return publishToTopic;
};

describe('v1 answers name the session their request arrived on', () => {
  let client: WalletConnectV1Client;
  beforeEach(() => {
    client = new WalletConnectV1Client();
  });

  /** A wallet whose only connection is `client`, on `topic`. */
  const connectionsWith = (topic: string) => {
    const connections = new WalletConnectV1Connections();
    (
      connections as unknown as { clients: Map<string, WalletConnectV1Client> }
    ).clients.set(topic, client);
    return connections;
  };

  it('approves a request to the peer that made it', async () => {
    const publish = installSession(client, 'topic-s1', 'peer-s1');
    await client.approveRequest(7, ['signed']);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0][0]).toBe('peer-s1');
  });

  it('refuses to approve a request of a topic that is not open and publishes nothing', async () => {
    const publish = installSession(client, 'topic-s2', 'peer-s2');
    await expect(
      connectionsWith('topic-s2').approveRequest('topic-s1', 7, ['signed'])
    ).rejects.toThrow('Connection is no longer open');
    expect(publish).not.toHaveBeenCalled();
  });

  it('rejects a request to the peer that made it', async () => {
    const publish = installSession(client, 'topic-s1', 'peer-s1');
    await client.rejectRequest(7, 'expired');
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0][0]).toBe('peer-s1');
  });

  it('refuses to answer a request of a topic that is not open and publishes nothing', async () => {
    const publish = installSession(client, 'topic-s2', 'peer-s2');
    await expect(
      connectionsWith('topic-s2').rejectRequest('topic-s1', 7, 'expired')
    ).rejects.toThrow('Connection is no longer open');
    expect(publish).not.toHaveBeenCalled();
  });

  it('keeps answering without a topic for the client’s own internal rejections', async () => {
    const publish = installSession(client, 'topic-s1', 'peer-s1');
    await client.rejectRequest(7, 'Unsupported method');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('publishes an approval to its own peer when another connection opens during the encrypt', async () => {
    const oldPublish = installSession(client, 'topic-s1', 'peer-s1');
    const answer = client.approveRequest(7, ['signed']);
    // Synchronously, before the encrypt resolves.
    const newPublish = installSession(
      new WalletConnectV1Client(),
      'topic-s2',
      'peer-s2'
    );
    await answer;
    expect(oldPublish).toHaveBeenCalledTimes(1);
    expect(oldPublish.mock.calls[0][0]).toBe('peer-s1');
    expect(newPublish).not.toHaveBeenCalled();
  });

  it('publishes a rejection to its own peer when another connection opens during the encrypt', async () => {
    const oldPublish = installSession(client, 'topic-s1', 'peer-s1');
    const answer = client.rejectRequest(7, 'expired');
    const newPublish = installSession(
      new WalletConnectV1Client(),
      'topic-s2',
      'peer-s2'
    );
    await answer;
    expect(oldPublish).toHaveBeenCalledTimes(1);
    expect(oldPublish.mock.calls[0][0]).toBe('peer-s1');
    expect(newPublish).not.toHaveBeenCalled();
  });
});
