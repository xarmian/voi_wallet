/**
 * Switching to a custom network runs the node check first: a node that fails
 * it leaves the wallet where it was, with nothing saved. At launch a saved
 * custom network is used once its entry has loaded, and checked in the
 * background; a node that answers as another chain moves the wallet to the
 * default and says why.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock(
  '@/platform',
  () => require('@/__tests__/fixtures/memoryPlatform').memoryPlatform
);
jest.mock('@/utils/storage', () => ({
  AppStorage: {
    getSelectedNetwork: jest.fn(),
    saveSelectedNetwork: jest.fn(),
  },
}));
jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: jest.fn() },
}));
const mockInvalidateBalanceRequests = jest.fn();
jest.mock('../walletStore', () => ({
  invalidateBalanceRequests: () => mockInvalidateBalanceRequests(),
  useWalletStore: {
    getState: () => ({
      clearSingleNetworkCache: jest.fn().mockResolvedValue(undefined),
    }),
  },
}));
const mockAssertIdentity = jest.fn();
jest.mock('@/services/network/nodeIdentity', () => ({
  ...jest.requireActual('@/services/network/nodeIdentity'),
  assertCustomNodeIdentity: (...args: unknown[]) => mockAssertIdentity(...args),
  checkNodeIdentity: async () => undefined,
}));
const mockSwitchByPerson = jest.fn();
jest.mock('@/services/network/switchByPerson', () => ({
  switchNetworkByPerson: (id: string) => mockSwitchByPerson(id),
}));

import { Buffer } from 'buffer';
import {
  memoryPlatform,
  memoryStores,
} from '@/__tests__/fixtures/memoryPlatform';
import { customConfig, customEntry } from '@/__tests__/fixtures/customNetwork';
import { AppStorage } from '@/utils/storage';
import { NetworkService } from '@/services/network';
import {
  DEFAULT_NETWORK_ID,
  getNetworkConfig,
  setCustomNetworks,
} from '@/services/network/config';
import {
  __resetCustomNetworksForTests,
  CUSTOM_NETWORKS_STORAGE_KEY,
  getStoredCustomNetworks,
  installCustomNetworks,
} from '@/services/network/customNetworks';
import { addCustomNetwork } from '@/services/network/customNetworkActions';
import { NodeCheckError } from '@/services/network/nodeIdentity';
import { setTestNetworksShown } from '@/services/network/testNetworks';
import { runWipeResets } from '@/services/wipe/gate';
import { useNetworkStore, useSelectableNetworks } from '../networkStore';

const cfg = customConfig();
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const saveList = () =>
  memoryStores.plain.set(
    CUSTOM_NETWORKS_STORAGE_KEY,
    JSON.stringify({
      v: 1,
      networks: [
        { ...customEntry(), algodTokenSet: false, indexerTokenSet: false },
      ],
    })
  );

beforeEach(() => {
  memoryStores.reset();
  __resetCustomNetworksForTests();
  installCustomNetworks([], {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  useNetworkStore.setState({
    currentNetwork: DEFAULT_NETWORK_ID,
    isSwitching: false,
  });
  (NetworkService.getInstance as jest.Mock).mockReturnValue({
    checkNetworkHealth: jest.fn().mockResolvedValue({ isConnected: true }),
  });
  (AppStorage.saveSelectedNetwork as jest.Mock).mockResolvedValue(undefined);
  mockAssertIdentity.mockReset().mockResolvedValue(undefined);
  mockSwitchByPerson
    .mockReset()
    .mockImplementation((id: string) =>
      useNetworkStore.getState().switchNetworkTurn(id)
    );
  mockInvalidateBalanceRequests.mockClear();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('switching to a custom network', () => {
  beforeEach(() => setCustomNetworks([cfg]));

  it('lists it as selectable and in the store networks', () => {
    expect(useNetworkStore.getState().selectableNetworks).toContain(cfg.id);
    expect(useNetworkStore.getState().networks[cfg.id]).toBe(
      getNetworkConfig(cfg.id)
    );
    expect(typeof useSelectableNetworks).toBe('function');
  });

  it('switches when the node answers as the chain', async () => {
    await useNetworkStore.getState().switchNetwork(cfg.id);
    expect(mockAssertIdentity).toHaveBeenCalledWith(getNetworkConfig(cfg.id));
    expect(useNetworkStore.getState().currentNetwork).toBe(cfg.id);
    expect(AppStorage.saveSelectedNetwork).toHaveBeenCalledWith(cfg.id);
  });

  it('stays where it was, saving nothing, when the check fails', async () => {
    const failure = new NodeCheckError('mismatch', 'algod', {
      genesisId: 'other',
      genesisHash: 'other',
    });
    mockAssertIdentity.mockRejectedValue(failure);
    await expect(useNetworkStore.getState().switchNetwork(cfg.id)).rejects.toBe(
      failure
    );
    const state = useNetworkStore.getState();
    expect(state.currentNetwork).toBe(DEFAULT_NETWORK_ID);
    expect(state.isSwitching).toBe(false);
    expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
    expect(mockInvalidateBalanceRequests).not.toHaveBeenCalled();
  });

  it('saves and publishes nothing when a wipe ran during the node check', async () => {
    let answer!: () => void;
    mockAssertIdentity.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        })
    );
    const switching = useNetworkStore.getState().switchNetwork(cfg.id);
    await flush();
    expect(mockAssertIdentity).toHaveBeenCalled();
    runWipeResets();
    answer();
    await switching;
    const state = useNetworkStore.getState();
    expect(state.currentNetwork).toBe(DEFAULT_NETWORK_ID);
    expect(state.isSwitching).toBe(false);
    expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
    expect(mockInvalidateBalanceRequests).not.toHaveBeenCalled();
  });

  it('refuses a custom network after a wipe, until a restart', async () => {
    runWipeResets();
    await expect(
      useNetworkStore.getState().switchNetwork(cfg.id)
    ).rejects.toThrow('Restart the app to use custom networks.');
    const state = useNetworkStore.getState();
    expect(state.currentNetwork).toBe(DEFAULT_NETWORK_ID);
    expect(state.isSwitching).toBe(false);
    expect(mockAssertIdentity).not.toHaveBeenCalled();
    expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
  });

  it('does not check a built-in network', async () => {
    await useNetworkStore.getState().switchNetwork('algorand-mainnet');
    expect(mockAssertIdentity).not.toHaveBeenCalled();
  });

  it('stays on it when test networks are hidden', async () => {
    useNetworkStore.setState({ currentNetwork: cfg.id });
    await setTestNetworksShown(false);
    expect(mockSwitchByPerson).not.toHaveBeenCalled();
    expect(useNetworkStore.getState().currentNetwork).toBe(cfg.id);
  });
});

describe('launch with a saved custom network', () => {
  beforeEach(() => {
    setCustomNetworks([]);
    (AppStorage.getSelectedNetwork as jest.Mock).mockResolvedValue(cfg.id);
  });

  it('selects it once its entry has loaded, and checks it in the background', async () => {
    saveList();
    let settle!: () => void;
    mockAssertIdentity.mockReturnValue(
      new Promise<void>((resolve) => {
        settle = resolve;
      })
    );
    await useNetworkStore.getState().initializeNetwork();
    expect(useNetworkStore.getState().currentNetwork).toBe(cfg.id);
    await flush();
    expect(mockAssertIdentity).toHaveBeenCalled();
    settle();
  });

  it('falls back to the default when the entry was deleted', async () => {
    await useNetworkStore.getState().initializeNetwork();
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
  });

  it('falls back to the default when the entry needs a token it cannot read', async () => {
    memoryStores.plain.set(
      CUSTOM_NETWORKS_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        networks: [
          { ...customEntry(), algodTokenSet: true, indexerTokenSet: false },
        ],
      })
    );
    memoryStores.secureReadError = new Error('keystore desync');
    await useNetworkStore.getState().initializeNetwork();
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
    expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
  });

  it('falls back to the default when the list takes too long to load', async () => {
    jest.useFakeTimers();
    saveList();
    const getItem = memoryPlatform.storage.getItem;
    const original = getItem.getMockImplementation()!;
    getItem.mockImplementation((key: string) =>
      key === CUSTOM_NETWORKS_STORAGE_KEY
        ? new Promise<string | null>(() => {})
        : original(key)
    );
    try {
      const done = useNetworkStore.getState().initializeNetwork();
      await jest.advanceTimersByTimeAsync(2_000);
      await done;
      expect(useNetworkStore.getState().currentNetwork).toBe(
        DEFAULT_NETWORK_ID
      );
    } finally {
      getItem.mockImplementation(original);
    }
  });

  it('a load slower than the launch wait never installs over a network added meanwhile', async () => {
    jest.useFakeTimers();
    saveList();
    const getItem = memoryPlatform.storage.getItem;
    const original = getItem.getMockImplementation()!;
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let paused = false;
    getItem.mockImplementation(async (key: string) => {
      const value = await original(key);
      if (key !== CUSTOM_NETWORKS_STORAGE_KEY || paused) return value;
      paused = true;
      await released;
      return value;
    });
    const done = useNetworkStore.getState().initializeNetwork();
    await jest.advanceTimersByTimeAsync(2_000);
    await done;
    jest.useRealTimers();
    const other = Buffer.alloc(32, 9).toString('base64');
    const adding = addCustomNetwork({
      name: 'Other',
      nativeToken: 'OTH',
      algodUrl: 'https://algod.other.example',
      algodToken: '',
      indexerUrl: 'https://indexer.other.example',
      indexerToken: '',
      genesisId: 'other-v1',
      genesisHash: other,
    });
    release();
    const otherId = await adding;
    await flush();
    await flush();
    getItem.mockImplementation(original);
    const saved = JSON.parse(
      memoryStores.plain.get(CUSTOM_NETWORKS_STORAGE_KEY)!
    ).networks.map((n: { id: string }) => n.id);
    expect(saved).toEqual([cfg.id, otherId]);
    expect(getStoredCustomNetworks().map((n) => n.id)).toEqual(saved);
    expect(getNetworkConfig(otherId).kind).toBe('custom');
  });

  it('moves to the default and says why when the node answers as another chain', async () => {
    saveList();
    mockAssertIdentity.mockRejectedValue(
      new NodeCheckError('mismatch', 'algod', {
        genesisId: 'other',
        genesisHash: 'other',
      })
    );
    await useNetworkStore.getState().initializeNetwork();
    await flush();
    await flush();
    expect(mockSwitchByPerson).toHaveBeenCalledWith(DEFAULT_NETWORK_ID);
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
    expect(memoryPlatform.alert.show).toHaveBeenCalledWith(
      'Network switched',
      'Fixture (Unverified) answered as a different network, so the wallet switched to Voi Network.'
    );
  });

  it('stays on it when the node is only unreachable', async () => {
    saveList();
    mockAssertIdentity.mockRejectedValue(
      new NodeCheckError('unreachable', 'algod')
    );
    await useNetworkStore.getState().initializeNetwork();
    await flush();
    await flush();
    expect(mockSwitchByPerson).not.toHaveBeenCalled();
    expect(useNetworkStore.getState().currentNetwork).toBe(cfg.id);
  });
});
