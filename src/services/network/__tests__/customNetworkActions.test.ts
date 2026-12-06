/**
 * Adding, editing and deleting a custom network. A built-in chain is refused
 * before any request; a node that fails the check saves nothing; the active
 * network is never edited in place; deleting it switches to the default first.
 */
jest.mock(
  '@/platform',
  () => require('@/__tests__/fixtures/memoryPlatform').memoryPlatform
);
const mockFetch = jest.fn();
jest.mock('expo/fetch', () => ({
  fetch: (...args: unknown[]) => mockFetch(...args),
}));
let mockCurrentNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({ currentNetwork: mockCurrentNetwork }),
  },
  withSwitchTurn: <T>(fn: () => Promise<T>) => fn(),
}));
const mockSwitchByPerson = jest.fn();
jest.mock('../switchByPerson', () => ({
  switchNetworkByPerson: (id: string) => mockSwitchByPerson(id),
}));

import { Buffer } from 'buffer';
import {
  memoryPlatform,
  memoryStores,
} from '@/__tests__/fixtures/memoryPlatform';
import {
  FIXTURE_ALGOD_URL,
  FIXTURE_GENESIS_HASH,
  FIXTURE_GENESIS_ID,
  FIXTURE_INDEXER_URL,
} from '@/__tests__/fixtures/customNetwork';
import { nodesAnswering } from '@/__tests__/fixtures/nodeFetch';
import {
  __resetCustomNetworksForTests,
  CUSTOM_NETWORKS_STORAGE_KEY,
  CUSTOM_NETWORK_TOKENS_KEY,
  getStoredCustomNetworks,
  installCustomNetworks,
  loadCustomNetworks,
  type CustomNetworkInput,
} from '../customNetworks';
import {
  addCustomNetwork,
  deleteCustomNetwork,
  editCustomNetwork,
} from '../customNetworkActions';
import { getCustomNetworkTokens } from '../customNetworkTokens';
import {
  customNetworkId,
  DEFAULT_NETWORK_ID,
  findNetworkConfig,
  NETWORK_REGISTRY,
} from '../config';
import { NodeCheckError } from '../nodeIdentity';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
  wipeWindowClosed,
} from '@/services/wipe/gate';

const ID = customNetworkId(FIXTURE_GENESIS_HASH);
const input = (over: Partial<CustomNetworkInput> = {}): CustomNetworkInput => ({
  name: 'Fixture',
  nativeToken: 'FIX',
  algodUrl: FIXTURE_ALGOD_URL,
  algodToken: 'algod-token',
  indexerUrl: FIXTURE_INDEXER_URL,
  indexerToken: 'indexer-token',
  genesisId: FIXTURE_GENESIS_ID,
  genesisHash: FIXTURE_GENESIS_HASH,
  ...over,
});

beforeEach(async () => {
  memoryStores.reset();
  mockCurrentNetwork = DEFAULT_NETWORK_ID;
  mockFetch.mockReset().mockImplementation(nodesAnswering());
  mockSwitchByPerson.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  __resetCustomNetworksForTests();
  await loadCustomNetworks();
  installCustomNetworks([], {});
});
afterEach(async () => {
  await wipeWindowClosed();
  jest.restoreAllMocks();
});

const OTHER_HASH = Buffer.alloc(32, 9).toString('base64');
const otherInput = () =>
  input({ name: 'Other', genesisHash: OTHER_HASH, genesisId: 'other-v1' });

/**
 * The next write to `store` lands only after a wipe has run its resets and
 * swept both keys; the wipe window closes a moment later.
 */
function wipeDuringNextWrite(store: 'secure' | 'plain') {
  const target =
    store === 'secure'
      ? memoryPlatform.secureStorage.setItem
      : memoryPlatform.storage.setItem;
  const write = target.getMockImplementation()!;
  target.mockImplementationOnce(async (key: string, value: string) => {
    openWipeWindow();
    runWipeResets();
    memoryStores.plain.delete(CUSTOM_NETWORKS_STORAGE_KEY);
    memoryStores.secure.delete(CUSTOM_NETWORK_TOKENS_KEY);
    await write(key, value);
    setTimeout(closeWipeWindow, 5);
  });
}
const nothingSurvives = () => {
  expect(memoryStores.plain.has(CUSTOM_NETWORKS_STORAGE_KEY)).toBe(false);
  expect(memoryStores.secure.has(CUSTOM_NETWORK_TOKENS_KEY)).toBe(false);
  expect(getStoredCustomNetworks()).toEqual([]);
};

describe('add', () => {
  it.each(NETWORK_REGISTRY.map((n) => [n.name, n.genesisHash, n.genesisId]))(
    "refuses %s's genesis hash without a request",
    async (_name, genesisHash, genesisId) => {
      await expect(
        addCustomNetwork(input({ genesisHash, genesisId }))
      ).rejects.toThrow();
      expect(mockFetch).not.toHaveBeenCalled();
      expect(memoryStores.events).toEqual([]);
    }
  );

  it('saves nothing when the node fails the check', async () => {
    mockFetch.mockImplementation(
      nodesAnswering({ hash: Buffer.alloc(32, 1).toString('base64') })
    );
    await expect(addCustomNetwork(input())).rejects.toBeInstanceOf(
      NodeCheckError
    );
    expect(memoryStores.events).toEqual([]);
    expect(findNetworkConfig(ID)).toBeUndefined();
    expect(getCustomNetworkTokens(ID)).toEqual({ algod: '', indexer: '' });
  });

  it('checks, saves and installs a matching node', async () => {
    await expect(addCustomNetwork(input())).resolves.toBe(ID);
    expect(mockFetch).toHaveBeenCalled();
    expect(findNetworkConfig(ID)?.name).toBe('Fixture (Unverified)');
    expect(memoryStores.plain.has(CUSTOM_NETWORKS_STORAGE_KEY)).toBe(true);
    expect(getCustomNetworkTokens(ID)).toEqual({
      algod: 'algod-token',
      indexer: 'indexer-token',
    });
  });

  it('restores the token record when the list write fails', async () => {
    memoryStores.secure.set(CUSTOM_NETWORK_TOKENS_KEY, '{}');
    memoryStores.plainWriteError = new Error('disk full');
    await expect(addCustomNetwork(input())).rejects.toThrow();
    expect(memoryStores.secure.get(CUSTOM_NETWORK_TOKENS_KEY)).toBe('{}');
    expect(findNetworkConfig(ID)).toBeUndefined();
  });

  it.each(['secure', 'plain'] as const)(
    'keeps and installs nothing when a wipe runs during its %s write',
    async (store) => {
      wipeDuringNextWrite(store);
      await addCustomNetwork(input()).catch(() => undefined);
      nothingSurvives();
      expect(findNetworkConfig(ID)).toBeUndefined();
      expect(getCustomNetworkTokens(ID)).toEqual({ algod: '', indexer: '' });
    }
  );
});

describe('edit', () => {
  beforeEach(async () => {
    await addCustomNetwork(input());
    mockFetch.mockClear();
  });

  it('refuses to edit the active network', async () => {
    mockCurrentNetwork = ID;
    await expect(
      editCustomNetwork(ID, input({ name: 'Renamed' }))
    ).rejects.toThrow(
      'Switch to another network to edit Fixture (Unverified).'
    );
    expect(findNetworkConfig(ID)?.shortName).toBe('Fixture');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('a label-only edit saves without a request', async () => {
    await editCustomNetwork(
      ID,
      input({ name: 'Renamed', algodToken: '', indexerToken: '' })
    );
    expect(mockFetch).not.toHaveBeenCalled();
    expect(findNetworkConfig(ID)?.shortName).toBe('Renamed');
    // Blank token fields keep the saved tokens.
    expect(getCustomNetworkTokens(ID)).toEqual({
      algod: 'algod-token',
      indexer: 'indexer-token',
    });
  });

  it('a URL edit checks the node again', async () => {
    const algodUrl = 'https://algod2.fixture.example';
    await editCustomNetwork(
      ID,
      input({ algodUrl, algodToken: '', indexerToken: '' })
    );
    expect(mockFetch).toHaveBeenCalledWith(
      `${algodUrl}/v2/transactions/params`,
      expect.objectContaining({
        headers: { 'X-Algo-API-Token': 'algod-token' },
      })
    );
    expect(findNetworkConfig(ID)?.algod.url).toBe(algodUrl);
  });

  it('removing a saved token checks the node again and drops the token', async () => {
    await editCustomNetwork(
      ID,
      input({ algodToken: '', indexerToken: '', removeAlgodToken: true })
    );
    expect(mockFetch).toHaveBeenCalled();
    expect(getCustomNetworkTokens(ID)).toEqual({
      algod: '',
      indexer: 'indexer-token',
    });
    expect(getStoredCustomNetworks()[0].algodTokenSet).toBe(false);
  });

  it('a failed check on edit keeps the saved network as it was', async () => {
    mockFetch.mockImplementation(async () => {
      throw new TypeError('Network request failed');
    });
    await expect(
      editCustomNetwork(
        ID,
        input({ algodUrl: 'https://algod2.fixture.example' })
      )
    ).rejects.toBeInstanceOf(NodeCheckError);
    expect(findNetworkConfig(ID)?.algod.url).toBe(FIXTURE_ALGOD_URL);
  });
});

describe('delete', () => {
  beforeEach(async () => {
    await addCustomNetwork(input());
    memoryStores.events.length = 0;
  });

  it('switches to the default first when the network is active', async () => {
    mockCurrentNetwork = ID;
    mockSwitchByPerson.mockImplementation(async (id: string) => {
      memoryStores.events.push(`switch:${id}`);
      mockCurrentNetwork = id;
    });
    await deleteCustomNetwork(ID);
    expect(mockSwitchByPerson).toHaveBeenCalledWith(DEFAULT_NETWORK_ID);
    expect(memoryStores.events[0]).toBe(`switch:${DEFAULT_NETWORK_ID}`);
    expect(memoryStores.events).toContain(
      `plain-set:${CUSTOM_NETWORKS_STORAGE_KEY}`
    );
    expect(findNetworkConfig(ID)).toBeUndefined();
  });

  it('removes nothing when the switch away loses the race', async () => {
    mockCurrentNetwork = ID;
    mockSwitchByPerson.mockResolvedValue(undefined);
    await expect(deleteCustomNetwork(ID)).rejects.toThrow(
      'Switch away from Fixture (Unverified) before deleting it.'
    );
    expect(findNetworkConfig(ID)).toBeDefined();
    expect(memoryStores.events).toEqual([]);
  });

  it.each(['secure', 'plain'] as const)(
    'keeps and installs nothing when a wipe runs during its %s write',
    async (store) => {
      mockFetch.mockImplementation(
        nodesAnswering({ hash: OTHER_HASH, id: 'other-v1' })
      );
      await addCustomNetwork(otherInput());
      wipeDuringNextWrite(store);
      await deleteCustomNetwork(ID).catch(() => undefined);
      nothingSurvives();
      expect(getCustomNetworkTokens(customNetworkId(OTHER_HASH))).toEqual({
        algod: '',
        indexer: '',
      });
    }
  );

  it.each([
    [
      'read',
      () => {
        memoryStores.secureReadError = new Error('keystore desync');
      },
    ],
    [
      'write',
      () => {
        memoryPlatform.secureStorage.deleteItem.mockRejectedValueOnce(
          new Error('keystore write failed')
        );
      },
    ],
  ])(
    'rejects and changes nothing when the token record %s fails',
    async (_kind, fail) => {
      const list = memoryStores.plain.get(CUSTOM_NETWORKS_STORAGE_KEY);
      const record = memoryStores.secure.get(CUSTOM_NETWORK_TOKENS_KEY);
      fail();
      await expect(deleteCustomNetwork(ID)).rejects.toThrow(
        "Couldn't delete this network's saved tokens. Try again."
      );
      expect(memoryStores.plain.get(CUSTOM_NETWORKS_STORAGE_KEY)).toBe(list);
      expect(memoryStores.secure.get(CUSTOM_NETWORK_TOKENS_KEY)).toBe(record);
      expect(getStoredCustomNetworks().map((n) => n.id)).toEqual([ID]);
      expect(getCustomNetworkTokens(ID).algod).toBe('algod-token');
    }
  );

  it("removes the network's tokens", async () => {
    await deleteCustomNetwork(ID);
    expect(memoryStores.secure.has(CUSTOM_NETWORK_TOKENS_KEY)).toBe(false);
    expect(getCustomNetworkTokens(ID)).toEqual({ algod: '', indexer: '' });
    expect(getStoredCustomNetworks()).toEqual([]);
  });
});
