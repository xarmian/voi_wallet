// ensureActiveNetwork returns once the switch turn has committed (preference
// saved, store published), without waiting on the health probe that follows it.
// networkStore resets the claimables on a switch; that store reaches
// AsyncStorage, whose native module is absent under jest.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/utils/storage', () => ({
  AppStorage: { getSelectedNetwork: jest.fn(), saveSelectedNetwork: jest.fn() },
}));
jest.mock('@/store/walletStore', () => ({
  invalidateBalanceRequests: jest.fn(),
  useWalletStore: {
    getState: () => ({ clearSingleNetworkCache: jest.fn(async () => {}) }),
  },
}));
let mockAvailable = (_id: string) => true;
jest.mock('@/services/network/config', () => ({
  ...jest.requireActual('@/services/network/config'),
  isNetworkAvailable: (id: string) => mockAvailable(id),
}));

import { NetworkService } from '@/services/network';
import {
  ensureActiveNetwork,
  NetworkUnavailableError,
} from '@/services/network/ensureActiveNetwork';
import { getActiveNetworkId } from '@/services/network/activeNetwork';
import { isNetworkAvailable } from '@/services/network/config';
import { useNetworkStore } from '@/store/networkStore';
import { AppStorage } from '@/utils/storage';
import { NetworkId } from '@/types/network';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const health = jest.fn();

beforeEach(() => {
  mockAvailable = () => true;
  useNetworkStore.setState({ currentNetwork: VOI, isSwitching: false });
  (AppStorage.saveSelectedNetwork as jest.Mock)
    .mockReset()
    .mockResolvedValue(undefined);
  // A probe that never answers: the switch must not wait on it.
  health.mockReset().mockReturnValue(new Promise(() => {}));
  jest
    .spyOn(NetworkService.prototype, 'checkNetworkHealth')
    .mockImplementation(health);
});
afterEach(() => jest.restoreAllMocks());

it('returns at once on the active network', async () => {
  await ensureActiveNetwork(VOI);
  expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
  expect(getActiveNetworkId()).toBe(VOI);
});

it('switches and returns without waiting on the health probe', async () => {
  await ensureActiveNetwork(ALGO);
  expect(AppStorage.saveSelectedNetwork).toHaveBeenCalledWith(ALGO);
  expect(useNetworkStore.getState().currentNetwork).toBe(ALGO);
  expect(getActiveNetworkId()).toBe(ALGO);
  expect(health).toHaveBeenCalledTimes(1);
});

it('refuses a hidden network and changes nothing', async () => {
  mockAvailable = (id) => id !== ALGO;
  const error = await ensureActiveNetwork(ALGO).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(NetworkUnavailableError);
  expect((error as Error).message).toBe(
    'Enable test networks to use Algorand.'
  );
  expect(getActiveNetworkId()).toBe(VOI);
  expect(AppStorage.saveSelectedNetwork).not.toHaveBeenCalled();
});

it('a failed switch rejects and leaves the network unchanged', async () => {
  (AppStorage.saveSelectedNetwork as jest.Mock).mockRejectedValue(
    new Error('disk full')
  );
  await expect(ensureActiveNetwork(ALGO)).rejects.toThrow();
  expect(getActiveNetworkId()).toBe(VOI);
});

it('mainnets are always available; a test network only when shown', () => {
  const actual = jest.requireActual('@/services/network/config');
  try {
    for (const shown of [false, true]) {
      actual.setTestNetworksShownResolver(() => shown);
      expect(actual.isNetworkAvailable(VOI)).toBe(true);
      expect(actual.isNetworkAvailable(ALGO)).toBe(true);
      expect(actual.isNetworkAvailable('algorand-testnet')).toBe(shown);
      expect(actual.isNetworkAvailable('not-a-network')).toBe(false);
    }
  } finally {
    actual.setTestNetworksShownResolver(() => false);
  }
  expect(isNetworkAvailable).toBeDefined();
});
