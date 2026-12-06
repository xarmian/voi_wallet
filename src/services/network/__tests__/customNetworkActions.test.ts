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
import { memoryStores } from '@/__tests__/fixtures/memoryPlatform';
import {
  FIXTURE_ALGOD_URL,
  FIXTURE_GENESIS_HASH,
  FIXTURE_GENESIS_ID,
  FIXTURE_INDEXER_URL,
} from '@/__tests__/fixtures/customNetwork';
import { nodesAnswering } from '@/__tests__/fixtures/nodeFetch';
import {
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
  await loadCustomNetworks();
  installCustomNetworks([], {});
});
afterEach(() => jest.restoreAllMocks());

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

  it("removes the network's tokens", async () => {
    await deleteCustomNetwork(ID);
    expect(memoryStores.secure.has(CUSTOM_NETWORK_TOKENS_KEY)).toBe(false);
    expect(getCustomNetworkTokens(ID)).toEqual({ algod: '', indexer: '' });
    expect(getStoredCustomNetworks()).toEqual([]);
  });
});
