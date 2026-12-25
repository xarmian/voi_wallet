// TASK-469: a v1 session store that a wipe overlaps leaves nothing behind. When
// the store fails after a wipe started, it only tries to delete the key it
// wrote; with no wipe, a failed store removes its own key and no other.

jest.mock('@/platform', () => ({
  secureStorage: {
    setItem: async () => {},
    getItem: async () => null,
    deleteItem: async () => {},
  },
}));

const mockSetItem = jest.fn(async (_key: string, _value: string) => {});
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: (key: string, value: string) => mockSetItem(key, value),
    getItem: async () => null,
    removeItem: async () => {},
    getAllKeys: async () => [],
    multiRemove: async () => {},
  },
}));

const mockPut = jest.fn(async (_topic: string, _key: string) => true);
const mockRemove = jest.fn(async (_topic: string) => {});
jest.mock('../sessionKeyStore', () => ({
  ...jest.requireActual('../sessionKeyStore'),
  putSessionKey: (topic: string, key: string) => mockPut(topic, key),
  removeSessionKey: (topic: string) => mockRemove(topic),
}));

import { WalletConnectV1Client } from '../client';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';

const KEY = 'a1b2c3d4'.repeat(8);

function startWipe() {
  openWipeWindow();
  runWipeResets();
}

function clientWithSession() {
  const client = new WalletConnectV1Client() as unknown as {
    config: unknown;
    sessionData: unknown;
    storeSession: () => Promise<boolean>;
  };
  client.config = {
    topic: 'topic-b',
    version: '1',
    bridge: 'https://b',
    key: KEY,
  };
  client.sessionData = {
    connected: true,
    accounts: [],
    chainId: 1,
    bridge: 'https://b',
    key: KEY,
    clientId: 'client',
    clientMeta: null,
    peerId: 'peer',
    peerMeta: null,
    handshakeId: 1,
    handshakeTopic: 'handshake',
  };
  return client;
}

beforeEach(() => {
  mockSetItem.mockReset().mockImplementation(async () => {});
  mockPut.mockReset().mockImplementation(async () => true);
  mockRemove.mockReset().mockImplementation(async () => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  closeWipeWindow();
  jest.restoreAllMocks();
});

describe('v1 storeSession and a wipe', () => {
  it('a wipe that starts mid-store, with the delete of the written key failing, writes no row', async () => {
    mockPut.mockImplementation(async () => {
      startWipe();
      throw new Error('secure delete failed');
    });
    mockRemove.mockImplementation(async () => {
      throw new Error('secure delete failed');
    });
    await expect(clientWithSession().storeSession()).resolves.toBe(false);
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockRemove.mock.calls).toEqual([['topic-b']]);
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('a metadata write that fails after a wipe started deletes the written key, and nothing else', async () => {
    mockSetItem.mockImplementation(async () => {
      startWipe();
      throw new Error('write failed');
    });
    await clientWithSession().storeSession();
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockRemove.mock.calls).toEqual([['topic-b']]);
  });

  it('with no wipe, a failed metadata write removes only its own key', async () => {
    mockSetItem.mockImplementation(async () => {
      throw new Error('write failed');
    });
    await clientWithSession().storeSession();
    expect(mockRemove.mock.calls).toEqual([['topic-b']]);
  });

  it('a failed metadata write leaves a key that was there before', async () => {
    mockPut.mockResolvedValue(false);
    mockSetItem.mockImplementation(async () => {
      throw new Error('write failed');
    });
    await clientWithSession().storeSession();
    expect(mockRemove).not.toHaveBeenCalled();
  });
});
