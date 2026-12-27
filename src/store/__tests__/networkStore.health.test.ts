import { act, renderHook } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import { useIsCurrentNetworkHealthy, useNetworkStore } from '../networkStore';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/utils/storage', () => ({
  AppStorage: { getSelectedNetwork: jest.fn(), saveSelectedNetwork: jest.fn() },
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
jest.mock('../walletStore', () => ({
  invalidateBalanceRequests: jest.fn(),
  useWalletStore: {
    getState: () => ({ clearSingleNetworkCache: jest.fn() }),
  },
}));

it('follows the status of the current network', async () => {
  useNetworkStore.setState({
    currentNetwork: NetworkId.VOI_MAINNET,
    status: {
      [NetworkId.ALGORAND_MAINNET]: {
        isConnected: true,
        lastSync: 0,
        algodHeight: 1,
        indexerHealth: false,
      },
    },
  });
  const { result } = await renderHook(useIsCurrentNetworkHealthy);
  expect(result.current).toBe(false);

  await act(async () => {
    await useNetworkStore.getState().refreshNetworkStatus();
  });
  expect(result.current).toBe(true);

  await act(() => {
    useNetworkStore.setState({ currentNetwork: NetworkId.ALGORAND_MAINNET });
  });
  expect(result.current).toBe(false);
});
