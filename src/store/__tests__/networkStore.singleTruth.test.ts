import {
  assertActiveNetwork,
  NetworkChangedError,
} from '@/services/network/activeNetwork';
// networkStore resets the claimables on a switch; that store reaches
// AsyncStorage, whose native module is absent under jest.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/utils/storage', () => ({
  AppStorage: { getSelectedNetwork: jest.fn(), saveSelectedNetwork: jest.fn() },
}));
const mockInvalidate = jest.fn();
const mockClearCache = jest.fn().mockResolvedValue(undefined);
jest.mock('../walletStore', () => ({
  invalidateBalanceRequests: () => mockInvalidate(),
  useWalletStore: {
    getState: () => ({ clearSingleNetworkCache: mockClearCache }),
  },
}));
import { NetworkService } from '@/services/network';
import { NetworkId } from '@/types/network';
import { MimirApiService, getMimir } from '@/services/mimir';
import { EnvoiService } from '@/services/envoi';
import { getActiveNameProvider } from '@/services/names';
import { NfdNameService } from '@/services/names/nfd';
import { AppStorage } from '@/utils/storage';
import { useNetworkStore } from '../networkStore';

describe('single network source of truth', () => {
  beforeEach(() => {
    (NetworkService as any).instances.clear();
    useNetworkStore.setState({
      currentNetwork: NetworkId.VOI_MAINNET,
      isSwitching: false,
    });
    (AppStorage.saveSelectedNetwork as jest.Mock).mockResolvedValue(undefined);
    jest
      .spyOn(NetworkService.prototype, 'checkNetworkHealth')
      .mockResolvedValue({
        isConnected: true,
        lastSync: 0,
        algodHeight: 1,
        indexerHealth: true,
      });
  });
  afterEach(() => jest.restoreAllMocks());
  it('resolves the active instance from the store after switching', async () => {
    const voi = NetworkService.getInstance();
    await useNetworkStore.getState().switchNetwork(NetworkId.ALGORAND_MAINNET);
    expect(NetworkService.getInstance().getCurrentNetworkId()).toBe(
      NetworkId.ALGORAND_MAINNET
    );
    expect(NetworkService.getInstance()).not.toBe(voi);
    expect(voi.getCurrentNetworkId()).toBe(NetworkId.VOI_MAINNET);
    expect(NetworkService.getInstance(NetworkId.VOI_MAINNET)).toBe(voi);
  });
  it('keeps explicit per-network instances distinct', () => {
    expect(NetworkService.getInstance(NetworkId.VOI_MAINNET)).not.toBe(
      NetworkService.getInstance(NetworkId.ALGORAND_MAINNET)
    );
  });
  it('constructing Algorand leaves Voi services untouched', () => {
    const mimir = MimirApiService.forNetwork(NetworkId.VOI_MAINNET);
    const envoi = EnvoiService.forNetwork(NetworkId.VOI_MAINNET);
    expect(mimir).not.toBeNull();
    expect(envoi).not.toBeNull();
    const config = mimir!.getConfig();
    const cache = (envoi as any).cache;
    NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
    expect(MimirApiService.forNetwork(NetworkId.VOI_MAINNET)).toBe(mimir);
    expect(mimir!.getConfig()).toEqual(config);
    expect((envoi as any).cache).toBe(cache);
    expect(EnvoiService.forNetwork(NetworkId.VOI_MAINNET)).toBe(envoi);
    expect(MimirApiService.forNetwork(NetworkId.ALGORAND_MAINNET)).toBeNull();
    expect(EnvoiService.forNetwork(NetworkId.ALGORAND_MAINNET)).toBeNull();
  });
  it('a failed save leaves store and services on the old network', async () => {
    const old = NetworkService.getInstance();
    (AppStorage.saveSelectedNetwork as jest.Mock).mockRejectedValue(
      new Error('disk full')
    );
    await expect(
      useNetworkStore.getState().switchNetwork(NetworkId.ALGORAND_MAINNET)
    ).rejects.toThrow();
    expect(useNetworkStore.getState().currentNetwork).toBe(
      NetworkId.VOI_MAINNET
    );
    expect(NetworkService.getInstance()).toBe(old);
    expect(old.getCurrentNetworkId()).toBe(NetworkId.VOI_MAINNET);
    expect(mockClearCache).not.toHaveBeenCalled();
  });
  it('publishes the new id only after saving and before clearing caches', async () => {
    (AppStorage.saveSelectedNetwork as jest.Mock).mockImplementation(
      async () => {
        expect(mockInvalidate).toHaveBeenCalledTimes(1);
        expect(NetworkService.getInstance().getCurrentNetworkId()).toBe(
          NetworkId.VOI_MAINNET
        );
      }
    );
    // The switch swallows errors thrown by the cache clear, so record what the
    // clear saw and assert after the switch.
    let activeAtClear: string | undefined;
    mockClearCache.mockImplementationOnce(async () => {
      activeAtClear = NetworkService.getInstance().getCurrentNetworkId();
    });
    await useNetworkStore.getState().switchNetwork(NetworkId.ALGORAND_MAINNET);
    expect(mockClearCache).toHaveBeenCalledTimes(1);
    expect(activeAtClear).toBe(NetworkId.ALGORAND_MAINNET);
  });
  it('active optional services and signing assertions follow the resolver', async () => {
    expect(getMimir()).toBe(MimirApiService.forNetwork(NetworkId.VOI_MAINNET));
    expect(getActiveNameProvider()).toBe(
      EnvoiService.forNetwork(NetworkId.VOI_MAINNET)
    );
    expect(() => assertActiveNetwork(NetworkId.VOI_MAINNET)).not.toThrow();
    await useNetworkStore.getState().switchNetwork(NetworkId.ALGORAND_MAINNET);
    expect(getMimir()).toBeNull();
    expect(getActiveNameProvider()).toBe(
      NfdNameService.forNetwork(NetworkId.ALGORAND_MAINNET)
    );
    expect(() => assertActiveNetwork(NetworkId.VOI_MAINNET)).toThrow(
      NetworkChangedError
    );
    expect(() => assertActiveNetwork(NetworkId.ALGORAND_MAINNET)).not.toThrow();
  });
});
