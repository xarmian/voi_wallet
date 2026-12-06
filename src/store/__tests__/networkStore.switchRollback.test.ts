/** A rejected preference write never changes the active network. Switch turns
 * remain serialized; slow health probes do not hold the queue. */

import { NetworkId } from '@/types/network';
import {
  AVAILABLE_NETWORKS,
  DEFAULT_NETWORK_ID,
} from '@/services/network/config';

// networkStore resets the claimables on a switch; that store reaches
// AsyncStorage, whose native module is absent under jest.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/utils/storage', () => ({
  AppStorage: {
    getSelectedNetwork: jest.fn(),
    saveSelectedNetwork: jest.fn(),
  },
}));

jest.mock('@/services/network', () => {
  class NetworkError extends Error {
    networkId?: string;
    constructor(message: string, networkId?: string) {
      super(message);
      this.networkId = networkId;
    }
  }
  return { NetworkService: { getInstance: jest.fn() }, NetworkError };
});

const mockInvalidateBalanceRequests = jest.fn();
jest.mock('../walletStore', () => ({
  invalidateBalanceRequests: () => mockInvalidateBalanceRequests(),
  useWalletStore: {
    getState: () => ({
      clearSingleNetworkCache: jest.fn().mockResolvedValue(undefined),
    }),
  },
}));

import { AppStorage } from '@/utils/storage';
import { NetworkService } from '@/services/network';
import { useNetworkStore } from '../networkStore';

const TARGET = AVAILABLE_NETWORKS.find(
  (n) => n !== DEFAULT_NETWORK_ID
) as NetworkId;

describe('networkStore.switchNetwork rollback (TASK-486)', () => {
  let fakeService: {
    checkNetworkHealth: jest.Mock;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    useNetworkStore.setState({
      currentNetwork: DEFAULT_NETWORK_ID,
      isSwitching: false,
    });
    fakeService = {
      checkNetworkHealth: jest.fn().mockResolvedValue({ isConnected: true }),
    };
    (NetworkService.getInstance as jest.Mock).mockImplementation(
      (id?: NetworkId) => ({
        ...fakeService,
        getCurrentNetworkId: () =>
          id ?? useNetworkStore.getState().currentNetwork,
      })
    );
    (AppStorage.saveSelectedNetwork as jest.Mock).mockResolvedValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('a rejected preference save puts the service back on the old network', async () => {
    (AppStorage.saveSelectedNetwork as jest.Mock).mockRejectedValue(
      new Error('disk full')
    );

    await expect(
      useNetworkStore.getState().switchNetwork(TARGET)
    ).rejects.toThrow();

    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
    expect(useNetworkStore.getState().isSwitching).toBe(false);
    expect(NetworkService.getInstance().getCurrentNetworkId()).toBe(
      DEFAULT_NETWORK_ID
    );
    expect(AppStorage.saveSelectedNetwork).toHaveBeenCalledWith(TARGET);
  });

  it('invalidates old balance requests before attempting the preference save', async () => {
    (AppStorage.saveSelectedNetwork as jest.Mock).mockRejectedValue(
      new Error('disk full')
    );
    await expect(
      useNetworkStore.getState().switchNetwork(TARGET)
    ).rejects.toThrow(/Failed to switch/);
    expect(mockInvalidateBalanceRequests).toHaveBeenCalledTimes(1);
    expect(
      mockInvalidateBalanceRequests.mock.invocationCallOrder[0]
    ).toBeLessThan(
      (AppStorage.saveSelectedNetwork as jest.Mock).mock.invocationCallOrder[0]
    );
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
  });

  it('a failed save resets isSwitching without constructing or rolling back a service', async () => {
    (AppStorage.saveSelectedNetwork as jest.Mock).mockRejectedValue(
      new Error('disk full')
    );
    await expect(
      useNetworkStore.getState().switchNetwork(TARGET)
    ).rejects.toThrow(/Failed to switch/);
    expect(NetworkService.getInstance).not.toHaveBeenCalled();
    expect(useNetworkStore.getState().isSwitching).toBe(false);
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
  });

  it('an unavailable network is refused before saving or changing the active network', async () => {
    await expect(
      useNetworkStore.getState().switchNetwork('unknown')
    ).rejects.toThrow(/not available/);
    expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
    expect(NetworkService.getInstance).not.toHaveBeenCalled();
    expect(useNetworkStore.getState().currentNetwork).toBe(DEFAULT_NETWORK_ID);
  });

  describe('overlapping switches are serialized', () => {
    // Lets a test decide when, and how, each preference save settles.
    function controllableSaves() {
      const saves: { resolve: () => void; reject: (e: Error) => void }[] = [];
      (AppStorage.saveSelectedNetwork as jest.Mock).mockImplementation(
        () =>
          new Promise<void>((resolve, reject) => {
            saves.push({ resolve, reject });
          })
      );
      return saves;
    }
    const tick = () => new Promise((r) => setTimeout(r, 0));

    it('a failed first switch cannot leave the service behind a second one that succeeded', async () => {
      const saves = controllableSaves();
      const first = useNetworkStore.getState().switchNetwork(TARGET);
      const second = useNetworkStore.getState().switchNetwork(TARGET);
      first.catch(() => {});
      await tick();

      saves[0].reject(new Error('disk full'));
      await expect(first).rejects.toThrow();
      await tick();
      // The second switch starts after the failed write, still on the old network.
      saves[1].resolve();
      await second;

      expect(useNetworkStore.getState().currentNetwork).toBe(TARGET);
      expect(NetworkService.getInstance().getCurrentNetworkId()).toBe(TARGET);
    });

    it('the second switch does not touch the service until the first has finished', async () => {
      const saves = controllableSaves();
      const first = useNetworkStore.getState().switchNetwork(TARGET);
      const second = useNetworkStore
        .getState()
        .switchNetwork(DEFAULT_NETWORK_ID);
      await tick();

      // Only the first switch has reached the preference write so far.
      expect(AppStorage.saveSelectedNetwork).toHaveBeenCalledTimes(1);
      saves[0].resolve();
      await first;
      await tick();
      saves[1].resolve();
      await second; // the store is on TARGET by now, so this really switches back

      expect(NetworkService.getInstance().getCurrentNetworkId()).toBe(
        DEFAULT_NETWORK_ID
      );
      expect(useNetworkStore.getState().currentNetwork).toBe(
        DEFAULT_NETWORK_ID
      );
    });

    it('a queued switch to the network the first one just reached is a no-op', async () => {
      const saves = controllableSaves();
      const first = useNetworkStore.getState().switchNetwork(TARGET);
      const second = useNetworkStore.getState().switchNetwork(TARGET);
      await tick();
      saves[0].resolve();
      await first;
      await second;

      expect(AppStorage.saveSelectedNetwork).toHaveBeenCalledTimes(1);
      expect(saves).toHaveLength(1);
    });

    it('the post-switch health probe does not hold up the next switch', async () => {
      const saves = controllableSaves();
      // A hung node: the probe after the FIRST switch never settles.
      fakeService.checkNetworkHealth.mockReturnValueOnce(new Promise(() => {}));

      const first = useNetworkStore.getState().switchNetwork(TARGET);
      first.catch(() => {});
      await tick();
      saves[0].resolve();
      await tick();
      expect(useNetworkStore.getState().currentNetwork).toBe(TARGET);

      // `first` is still awaiting its probe; the next switch must not queue
      // behind it.
      const second = useNetworkStore
        .getState()
        .switchNetwork(DEFAULT_NETWORK_ID);
      await tick();
      saves[1].resolve();
      const outcome = await Promise.race([
        second.then(() => 'switched'),
        new Promise((r) => setTimeout(() => r('blocked'), 50)),
      ]);
      expect(outcome).not.toBe('blocked');
      expect(useNetworkStore.getState().currentNetwork).toBe(
        DEFAULT_NETWORK_ID
      );
    });
  });
});
