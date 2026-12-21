/**
 * Algorand testnet is one registry entry behind "Show test networks". Hidden
 * (the default), no list, check or saved selection offers it; shown, it is
 * available like a mainnet. Turning the setting off while testnet is active
 * switches to the default network as a person-chosen switch.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/utils/storage', () => ({
  AppStorage: {
    getSelectedNetwork: jest.fn(async () => null),
    saveSelectedNetwork: jest.fn(async () => {}),
  },
}));
const mockRefreshAllBalances = jest.fn(async () => {});
jest.mock('@/store/walletStore', () => ({
  invalidateBalanceRequests: jest.fn(),
  useWalletStore: {
    getState: () => ({
      clearSingleNetworkCache: jest.fn(async () => {}),
      refreshAllBalances: mockRefreshAllBalances,
    }),
  },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      checkNetworkHealth: async () => ({
        isConnected: true,
        lastSync: 0,
        algodHeight: 1,
        indexerHealth: true,
      }),
    }),
  },
}));
jest.mock('@/navigation/networkSwitchNavigation', () => ({
  resetNavigationToTabRoots: jest.fn(),
}));

import { Buffer } from 'buffer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  chainIdFor,
  DEFAULT_NETWORK_ID,
  getAvailableNetworks,
  getNetworkConfig,
  isNetworkAvailable,
  networkByAlias,
  networkByGenesisHashHex,
  networkByUriScheme,
} from '../config';
import { setTestNetworksShown } from '../testNetworks';
import { resolveNetworkFromAuthority } from '@/utils/arc0090Uri';
import { getNetworkByGenesisHash } from '@/services/walletconnect/utils';
import { networkFromGenesisHash } from '@/services/transactions/unifiedSigner';
import { useExperimentalStore } from '@/store/experimentalStore';
import { useNetworkStore } from '@/store/networkStore';
import { resetNavigationToTabRoots } from '@/navigation/networkSwitchNavigation';
import { AppStorage } from '@/utils/storage';
import { NetworkId } from '@/types/network';

const TESTNET = 'algorand-testnet';
const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const GENESIS = 'SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=';

const show = (shown: boolean) =>
  useExperimentalStore.setState({ showTestNetworks: shown });

beforeEach(() => {
  jest.clearAllMocks();
  show(false);
  useNetworkStore.setState({ currentNetwork: VOI, isSwitching: false });
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the registry entry', () => {
  it('is Algorand testnet, checked against the live node', () => {
    const cfg = getNetworkConfig(TESTNET);
    expect(cfg.kind).toBe('testnet');
    expect(cfg.genesisId).toBe('testnet-v1.0');
    expect(cfg.genesisHash).toBe(GENESIS);
    expect(cfg.algod.url).toBe('https://testnet-api.4160.nodely.dev');
    expect(cfg.indexer.url).toBe('https://testnet-idx.4160.nodely.dev');
    expect(cfg.scanOnRestore).toBe(false);
    // Réti staking and NFDomains only: no Mimir, pricing, swap or messaging.
    expect(cfg.capabilities).toEqual({
      names: { provider: 'nfd', apiUrl: 'https://api.testnet.nf.domains' },
      reti: {
        registryAppId: 734834614,
        nfdApiUrl: 'https://api.testnet.nf.domains',
      },
    });
    expect(chainIdFor(cfg)).toBe('algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe');
  });

  it('resolves by alias, genesis id, ARC-0090 authority and genesis hash', () => {
    expect(networkByAlias('algorand-testnet')?.id).toBe(TESTNET);
    expect(networkByAlias('testnet-v1.0')?.id).toBe(TESTNET);
    expect(
      resolveNetworkFromAuthority(
        { type: 'network-alias', value: 'testnet-v1.0' },
        'algorand'
      )
    ).toBe(TESTNET);
    expect(
      resolveNetworkFromAuthority(
        { type: 'network-alias', value: 'algorand-testnet' },
        'algorand'
      )
    ).toBe(TESTNET);
    expect(
      resolveNetworkFromAuthority(
        { type: 'genesis-hash', value: GENESIS },
        'algorand'
      )
    ).toBe(TESTNET);
    const bytes = Buffer.from(GENESIS, 'base64');
    expect(networkByGenesisHashHex(bytes.toString('hex'))?.id).toBe(TESTNET);
    expect(getNetworkByGenesisHash(new Uint8Array(bytes))).toBe(TESTNET);
    // The DR-7 sign-time binding maps a testnet transaction to testnet.
    expect(networkFromGenesisHash(new Uint8Array(bytes))).toBe(TESTNET);
  });

  it('owns no URI scheme: a bare algorand:// or voi:// URI is a mainnet', () => {
    expect(networkByUriScheme('algorand')?.id).toBe(ALGO);
    expect(networkByUriScheme('perawallet')?.id).toBe(ALGO);
    expect(networkByUriScheme('voi')?.id).toBe(VOI);
    expect(networkByUriScheme('unknown')).toBeUndefined();
    expect(getNetworkConfig(TESTNET).uriSchemes).toEqual([]);
    for (const scheme of ['algorand', 'perawallet', 'voi'] as const) {
      expect(resolveNetworkFromAuthority({ type: 'none' }, scheme)).toBe(
        networkByUriScheme(scheme)!.id
      );
      expect(
        resolveNetworkFromAuthority(
          { type: 'network-alias', value: 'mainnet' },
          scheme
        )
      ).toBe(networkByUriScheme(scheme)!.id);
    }
    expect(resolveNetworkFromAuthority({ type: 'none' })).toBe(
      DEFAULT_NETWORK_ID
    );
  });
});

describe('Show test networks', () => {
  it('hidden by default: not available, and not in the available list', () => {
    expect(useExperimentalStore.getState().showTestNetworks).toBe(false);
    expect(isNetworkAvailable(TESTNET)).toBe(false);
    expect(getAvailableNetworks()).toEqual([VOI, ALGO]);
    expect(useNetworkStore.getState().availableNetworks).toEqual([VOI, ALGO]);
    // The store still knows its configuration and status.
    expect(useNetworkStore.getState().networks[TESTNET]?.id).toBe(TESTNET);
    expect(useNetworkStore.getState().status[TESTNET]).toBeDefined();
  });

  it('shown: available, and listed after the mainnets', () => {
    show(true);
    expect(isNetworkAvailable(TESTNET)).toBe(true);
    expect(getAvailableNetworks()).toEqual([VOI, ALGO, TESTNET]);
    expect(useNetworkStore.getState().availableNetworks).toEqual([
      VOI,
      ALGO,
      TESTNET,
    ]);
    show(false);
    expect(useNetworkStore.getState().availableNetworks).toEqual([VOI, ALGO]);
  });

  it('a hidden test network cannot be switched to', async () => {
    await expect(
      useNetworkStore.getState().switchNetworkTurn(TESTNET)
    ).rejects.toThrow();
    expect(useNetworkStore.getState().currentNetwork).toBe(VOI);
    expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
  });

  it('turning it off while testnet is active switches to the default and resets navigation', async () => {
    show(true);
    await useNetworkStore.getState().switchNetworkTurn(TESTNET);
    expect(useNetworkStore.getState().currentNetwork).toBe(TESTNET);
    await setTestNetworksShown(false);
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
    expect(useExperimentalStore.getState().showTestNetworks).toBe(false);
    expect(resetNavigationToTabRoots).toHaveBeenCalledTimes(1);
    expect(mockRefreshAllBalances).toHaveBeenCalledWith({ force: true });
    expect(useNetworkStore.getState().availableNetworks).toEqual([VOI, ALGO]);
  });

  it('turning it off on a mainnet does not switch or reset', async () => {
    show(true);
    useNetworkStore.setState({ currentNetwork: ALGO });
    await setTestNetworksShown(false);
    expect(useNetworkStore.getState().currentNetwork).toBe(ALGO);
    expect(resetNavigationToTabRoots).not.toHaveBeenCalled();
    expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
  });

  it('a failed fallback switch leaves test networks shown', async () => {
    show(true);
    await useNetworkStore.getState().switchNetworkTurn(TESTNET);
    (AppStorage.saveSelectedNetwork as jest.Mock).mockRejectedValueOnce(
      new Error('disk full')
    );
    await expect(setTestNetworksShown(false)).rejects.toThrow();
    expect(useNetworkStore.getState().currentNetwork).toBe(TESTNET);
    expect(useExperimentalStore.getState().showTestNetworks).toBe(true);
  });
});

describe('initializeNetwork with a saved testnet selection', () => {
  const saved = (id: string) =>
    (AppStorage.getSelectedNetwork as jest.Mock).mockResolvedValue(id);
  /** Start a hydration of the setting whose storage read is held. */
  const holdHydration = () => {
    let release!: (value: string | null) => void;
    (AsyncStorage.getItem as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    void useExperimentalStore.persist.rehydrate();
    return (shown: boolean) =>
      release(
        JSON.stringify({ state: { showTestNetworks: shown }, version: 0 })
      );
  };

  it('falls back to the default while test networks are hidden', async () => {
    saved(TESTNET);
    await useNetworkStore.getState().initializeNetwork();
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
  });

  it('keeps testnet when the setting hydrates as shown', async () => {
    saved(TESTNET);
    const release = holdHydration();
    expect(useExperimentalStore.persist.hasHydrated()).toBe(false);
    const init = useNetworkStore.getState().initializeNetwork();
    await new Promise((resolve) => setTimeout(resolve, 0));
    release(true);
    await init;
    expect(useNetworkStore.getState().currentNetwork).toBe(TESTNET);
  });

  it('treats test networks as hidden when hydration does not finish within the bound', async () => {
    jest.useFakeTimers();
    saved(TESTNET);
    holdHydration();
    const init = useNetworkStore.getState().initializeNetwork();
    await jest.advanceTimersByTimeAsync(1_000);
    await init;
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
  });
});
