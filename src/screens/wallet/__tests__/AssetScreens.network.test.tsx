import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import AssetDetailScreen from '../AssetDetailScreen';

const mockIsSwapAvailable = jest.fn((_networkId: NetworkId) => false);
let mockSwapEnabled = false;
const mockNavigate = jest.fn();
const mockLoad = jest.fn(async () => {});
const mockGetAccountBalance = jest.fn(async () => mockBalance);
const mockGetAssetTransactionHistory = jest.fn(async () => ({
  transactions: [],
}));
const mockAccounts = [{ id: 'account', address: 'ADDR' }];
let mockParams: Record<string, unknown>;
let mockCurrentNetwork: NetworkId = NetworkId.ALGORAND_MAINNET;
const mockBalance = {
  address: 'ADDR',
  amount: 1000000n,
  minBalance: 0n,
  assets: [],
};
const mockState = { recentTransactions: [], isTransactionsLoading: false };

jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
}));
jest.mock('@/store/walletStore', () => ({
  assetTransactionsScope: (id: number) => `${id}_asa`,
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({
      loadAssetTransactions: mockLoad,
      loadMoreAssetTransactions: mockLoad,
    }),
  useAccountState: () => mockState,
  useAccountBalance: () => ({ balance: mockBalance }),
  useAccounts: () => mockAccounts,
  useActiveAccount: () => mockAccounts[0],
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockCurrentNetwork,
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig(mockCurrentNetwork),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ updateActivity: mockLoad }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsSwapEnabled: () => mockSwapEnabled,
}));
jest.mock('@/services/swap', () => ({
  SwapService: {
    isSwapAvailable: (networkId: NetworkId) => mockIsSwapAvailable(networkId),
  },
}));
jest.mock('@/services/transactions/asa', () => ({}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountBalance: mockGetAccountBalance,
      getAssetTransactionHistory: mockGetAssetTransactionHistory,
    }),
  },
}));
jest.mock('@/components/UnifiedAuthModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/transaction/TransactionAddressDisplay', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassButton', () => {
  const { Pressable, Text } = require('react-native');
  return {
    GlassButton: ({
      label,
      onPress,
    }: {
      label: string;
      onPress: () => void;
    }) => (
      <Pressable onPress={onPress}>
        <Text>{label}</Text>
      </Pressable>
    ),
  };
});
jest.mock('@/components/common/UniversalHeader', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({
      subtitle,
      rightAction,
    }: {
      subtitle: string;
      rightAction?: React.ReactNode;
    }) => (
      <>
        <Text testID="network-subtitle">{subtitle}</Text>
        {rightAction}
      </>
    ),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { assetName: 'Asset', assetId: 7, accountId: 'account' };
  mockCurrentNetwork = NetworkId.ALGORAND_MAINNET;
  mockSwapEnabled = false;
  mockIsSwapAvailable.mockReturnValue(false);
});

// A route network is the active one here; one that isn't gets the prompt.
it.each([
  [undefined, NetworkId.ALGORAND_MAINNET],
  [NetworkId.VOI_MAINNET, NetworkId.VOI_MAINNET],
])(
  'Send carries the asset network with route network %s',
  async (networkId, active) => {
    mockParams.networkId = networkId;
    mockCurrentNetwork = active;
    const screen = await render(<AssetDetailScreen />);
    await act(async () => {});
    await fireEvent.press(screen.getByText('Send'));
    expect(mockNavigate).toHaveBeenCalledWith(
      'Send',
      expect.objectContaining({
        networkId: networkId ?? NetworkId.ALGORAND_MAINNET,
      })
    );
  }
);

it('checks and opens Swap on the current Algorand network without a route network', async () => {
  mockSwapEnabled = true;
  mockIsSwapAvailable.mockImplementation(
    (networkId) => networkId === NetworkId.ALGORAND_MAINNET
  );
  const screen = await render(<AssetDetailScreen />);
  await act(async () => {});
  expect(mockIsSwapAvailable).toHaveBeenCalledWith(NetworkId.ALGORAND_MAINNET);
  await fireEvent.press(screen.getByText('Swap'));
  expect(mockNavigate).toHaveBeenCalledWith(
    'Swap',
    expect.objectContaining({
      assetId: 7,
      networkId: NetworkId.ALGORAND_MAINNET,
    })
  );
});

it('opened for a network that is not active, shows the switch prompt and no asset', async () => {
  // Home and links name the asset's network; another network's asset id is
  // never shown on the active one.
  mockParams.networkId = NetworkId.VOI_MAINNET;
  const screen = await render(<AssetDetailScreen />);
  await act(async () => {});
  expect(
    screen.getByText('This request is for Voi Network; you are on Algorand.')
  ).toBeTruthy();
  expect(screen.getByText('Switch')).toBeTruthy();
  expect(screen.queryByText('Send')).toBeNull();
  expect(screen.queryByText('Balance')).toBeNull();
  expect(mockGetAccountBalance).not.toHaveBeenCalled();
  expect(mockGetAssetTransactionHistory).not.toHaveBeenCalled();
  expect(mockLoad).not.toHaveBeenCalled();
});

it('shows the active network badge in the header', async () => {
  const screen = await render(<AssetDetailScreen />);
  await act(async () => {});
  expect(screen.getByLabelText('Network: Algorand')).toBeTruthy();
});
