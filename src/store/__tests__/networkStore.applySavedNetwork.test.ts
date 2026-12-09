/**
 * A restore on a fresh device writes the file's network to storage while the
 * app runs. applySavedNetwork makes the running store follow it, by the rules
 * launch uses, on its turn of the switch queue.
 */

import { NetworkId } from '@/types/network';
import { DEFAULT_NETWORK_ID } from '@/services/network/config';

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
jest.mock('../walletStore', () => ({
  invalidateBalanceRequests: jest.fn(),
  useWalletStore: {
    getState: () => ({
      clearSingleNetworkCache: jest.fn().mockResolvedValue(undefined),
    }),
  },
}));

import { AppStorage } from '@/utils/storage';
import { NetworkService } from '@/services/network';
import { useNetworkStore } from '../networkStore';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;

const getSaved = AppStorage.getSelectedNetwork as jest.Mock;
const save = AppStorage.saveSelectedNetwork as jest.Mock;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('networkStore.applySavedNetwork', () => {
  let checkNetworkHealth: jest.Mock;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(DEFAULT_NETWORK_ID).toBe(VOI);
    useNetworkStore.setState({ currentNetwork: VOI, isSwitching: false });
    checkNetworkHealth = jest.fn().mockResolvedValue({ isConnected: true });
    (NetworkService.getInstance as jest.Mock).mockImplementation(() => ({
      checkNetworkHealth,
    }));
    save.mockResolvedValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('switches to a saved usable network that differs from the current one', async () => {
    getSaved.mockResolvedValue(ALGO);

    await useNetworkStore.getState().applySavedNetwork();

    expect(useNetworkStore.getState().currentNetwork).toBe(ALGO);
    expect(useNetworkStore.getState().isSwitching).toBe(false);
    // The switch path ran: it saved the id it published.
    expect(save).toHaveBeenCalledWith(ALGO);
    // The status refresh for the new network was started.
    expect(NetworkService.getInstance).toHaveBeenCalledWith(ALGO);
    expect(checkNetworkHealth).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not wait for the status refresh', async () => {
    getSaved.mockResolvedValue(ALGO);
    checkNetworkHealth.mockReturnValue(new Promise(() => {}));

    await useNetworkStore.getState().applySavedNetwork();

    expect(useNetworkStore.getState().currentNetwork).toBe(ALGO);
    expect(checkNetworkHealth).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the saved id equals the current network', VOI],
    ['the saved id is not an available network', 'no-such-network'],
    ['nothing is saved', null],
  ])('does nothing when %s', async (_case, saved) => {
    getSaved.mockResolvedValue(saved);

    await useNetworkStore.getState().applySavedNetwork();

    expect(getSaved).toHaveBeenCalledTimes(1);
    expect(useNetworkStore.getState().currentNetwork).toBe(VOI);
    expect(save).not.toHaveBeenCalled();
    expect(NetworkService.getInstance).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('runs after a switch already queued, never interleaved with it', async () => {
    const saves: (() => void)[] = [];
    save.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          saves.push(resolve);
        })
    );
    getSaved.mockResolvedValue(VOI);

    const userSwitch = useNetworkStore.getState().switchNetworkTurn(ALGO);
    const apply = useNetworkStore.getState().applySavedNetwork();
    await tick();

    // The queued switch holds its turn: the saved id is not even read yet.
    expect(saves).toHaveLength(1);
    expect(getSaved).not.toHaveBeenCalled();

    saves[0]();
    await userSwitch;
    await tick();

    // Its turn reads the saved id against the network the switch left, so it
    // switches back.
    expect(getSaved).toHaveBeenCalledTimes(1);
    expect(saves).toHaveLength(2);
    saves[1]();
    await apply;

    expect(useNetworkStore.getState().currentNetwork).toBe(VOI);
    expect(save.mock.calls).toEqual([[ALGO], [VOI]]);
  });

  it('a failed switch is logged and never rejects', async () => {
    getSaved.mockResolvedValue(ALGO);
    save.mockRejectedValue(new Error('disk full'));

    await expect(
      useNetworkStore.getState().applySavedNetwork()
    ).resolves.toBeUndefined();

    expect(useNetworkStore.getState().currentNetwork).toBe(VOI);
    expect(useNetworkStore.getState().isSwitching).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a failed read is logged and never rejects', async () => {
    getSaved.mockRejectedValue(new Error('read failed'));

    await expect(
      useNetworkStore.getState().applySavedNetwork()
    ).resolves.toBeUndefined();

    expect(useNetworkStore.getState().currentNetwork).toBe(VOI);
    expect(save).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
