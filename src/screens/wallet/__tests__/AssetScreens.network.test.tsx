import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import type { MappedAsset } from '@/services/token-mapping/types';
import AssetDetailScreen from '../AssetDetailScreen';
import MultiNetworkAssetScreen from '../MultiNetworkAssetScreen';

const mockIsSwapAvailable = jest.fn((_networkId: NetworkId) => false);
let mockSwapEnabled = false;
const mockNavigate = jest.fn();
const mockLoad = jest.fn(async () => {});
const mockAccounts = [{ id: 'account', address: 'ADDR' }];
let mockParams: Record<string, unknown>;
let mockCurrentNetwork: NetworkId = NetworkId.ALGORAND_MAINNET;
let mockAssets: MappedAsset[] = [];
let mockMultiView = false;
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
      loadMultiNetworkBalance: mockLoad,
    }),
  useAccountState: () => mockState,
  useAccountBalance: () => ({ balance: mockBalance }),
  useAccounts: () => mockAccounts,
  useActiveAccount: () => mockAccounts[0],
  useIsMultiNetworkView: () => mockMultiView,
  useMultiNetworkBalance: () => ({
    balance: { assets: mockAssets, perNetworkPrices: {} },
  }),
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
jest.mock('@/services/token-mapping', () => ({
  __esModule: true,
  default: { getMappingForToken: () => undefined },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountBalance: async () => mockBalance,
      getAssetTransactionHistory: async () => ({ transactions: [] }),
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
    default: ({ subtitle }: { subtitle: string }) => (
      <Text testID="network-subtitle">{subtitle}</Text>
    ),
  };
});

beforeEach(() => {
  mockParams = { assetName: 'Asset', assetId: 7, accountId: 'account' };
  mockCurrentNetwork = NetworkId.ALGORAND_MAINNET;
  mockAssets = [];
  mockMultiView = false;
  mockSwapEnabled = false;
  mockIsSwapAvailable.mockReturnValue(false);
});

it.each([undefined, NetworkId.VOI_MAINNET])(
  'Send carries the asset network with route network %s',
  async (networkId) => {
    mockParams.networkId = networkId;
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

const asset = (networkId: NetworkId, name: string): MappedAsset => ({
  assetId: 7,
  name,
  symbol: name,
  amount: 100n,
  decimals: 0,
  isMapped: false,
  primaryNetwork: networkId,
  sourceBalances: [
    { networkId, balance: { assetId: 7, amount: 100n, decimals: 0 } },
  ],
});

it('shows the unmapped asset on the route network when ids collide', async () => {
  mockAssets = [
    asset(NetworkId.VOI_MAINNET, 'First'),
    asset(NetworkId.ALGORAND_MAINNET, 'Second'),
  ];
  mockParams.networkId = NetworkId.ALGORAND_MAINNET;
  const screen = await render(<MultiNetworkAssetScreen />);
  expect(screen.getAllByText('Second')).toHaveLength(2);
  expect(screen.queryAllByText('First')).toHaveLength(0);
});

it.each([7, 5])(
  'matches the aggregate sources on the current network for id %s',
  async (assetId) => {
    mockMultiView = true;
    mockParams.assetId = assetId;
    mockAssets = [
      {
        ...asset(NetworkId.VOI_MAINNET, 'Mapped'),
        assetId: 5,
        isMapped: true,
        sourceBalances: [
          {
            networkId: NetworkId.VOI_MAINNET,
            balance: { assetId: 5, amount: 100n, decimals: 0 },
          },
          {
            networkId: NetworkId.ALGORAND_MAINNET,
            balance: { assetId: 7, amount: 100n, decimals: 0 },
          },
        ],
      },
    ];
    const screen = await render(<AssetDetailScreen />);
    await act(async () => {});
    if (assetId === 7) {
      expect(screen.getByText('Per-Network Breakdown')).toBeTruthy();
      expect(screen.getByTestId('network-subtitle').props.children).toBe(
        'Voi + Algorand'
      );
    } else {
      expect(screen.queryByText('Per-Network Breakdown')).toBeNull();
      expect(
        screen.getByTestId('network-subtitle').props.children
      ).toBeUndefined();
    }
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

describe('the multi-network asset screen opens Send and Swap', () => {
  const held = (...networks: [NetworkId, number][]): MappedAsset => ({
    ...asset(networks[0][0], 'Mapped'),
    assetId: networks[0][1],
    isMapped: true,
    mappingId: 'usdc',
    sourceBalances: networks.map(([networkId, assetId]) => ({
      networkId,
      balance: { assetId, amount: 100n, decimals: 0 },
    })),
  });

  beforeEach(() => {
    mockSwapEnabled = true;
    mockIsSwapAvailable.mockReturnValue(true);
    mockParams = {
      assetName: 'Mapped',
      assetId: 5,
      accountId: 'account',
      mappingId: 'usdc',
    };
  });

  it('on the active network when the asset is held there', async () => {
    mockAssets = [
      held([NetworkId.VOI_MAINNET, 5], [NetworkId.ALGORAND_MAINNET, 7]),
    ];
    const screen = await render(<MultiNetworkAssetScreen />);
    await fireEvent.press(screen.getByText('Send'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Send',
      expect.objectContaining({
        assetId: 7,
        mappingId: 'usdc',
        networkId: NetworkId.ALGORAND_MAINNET,
      })
    );
    await fireEvent.press(screen.getByText('Swap'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Swap',
      expect.objectContaining({
        assetId: 7,
        networkId: NetworkId.ALGORAND_MAINNET,
      })
    );
  });

  it('on its own network when the asset is not held on the active one', async () => {
    mockAssets = [held([NetworkId.VOI_MAINNET, 5])];
    const screen = await render(<MultiNetworkAssetScreen />);
    await fireEvent.press(screen.getByText('Send'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Send',
      expect.objectContaining({
        assetId: 5,
        networkId: NetworkId.VOI_MAINNET,
      })
    );
    await fireEvent.press(screen.getByText('Swap'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Swap',
      expect.objectContaining({
        assetId: 5,
        networkId: NetworkId.VOI_MAINNET,
      })
    );
  });

  it('on its own network when the active one holds only an empty opt-in', async () => {
    const optedInEmpty = held(
      [NetworkId.VOI_MAINNET, 5],
      [NetworkId.ALGORAND_MAINNET, 7]
    );
    optedInEmpty.sourceBalances[1].balance.amount = 0n;
    mockAssets = [optedInEmpty];
    const screen = await render(<MultiNetworkAssetScreen />);
    await fireEvent.press(screen.getByText('Send'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Send',
      expect.objectContaining({
        assetId: 5,
        networkId: NetworkId.VOI_MAINNET,
      })
    );
    await fireEvent.press(screen.getByText('Swap'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Swap',
      expect.objectContaining({
        assetId: 5,
        networkId: NetworkId.VOI_MAINNET,
      })
    );
  });

  it('on the network holding funds when the active, primary one holds only an empty opt-in', async () => {
    mockCurrentNetwork = NetworkId.VOI_MAINNET;
    const fundedElsewhere = held(
      [NetworkId.VOI_MAINNET, 5],
      [NetworkId.ALGORAND_MAINNET, 7]
    );
    fundedElsewhere.sourceBalances[0].balance.amount = 0n;
    mockAssets = [fundedElsewhere];
    const screen = await render(<MultiNetworkAssetScreen />);
    await fireEvent.press(screen.getByText('Send'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Send',
      expect.objectContaining({
        assetId: 7,
        networkId: NetworkId.ALGORAND_MAINNET,
      })
    );
    await fireEvent.press(screen.getByText('Swap'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Swap',
      expect.objectContaining({
        assetId: 7,
        networkId: NetworkId.ALGORAND_MAINNET,
      })
    );
  });

  it('on the active network when no network holds funds', async () => {
    const emptyEverywhere = held(
      [NetworkId.VOI_MAINNET, 5],
      [NetworkId.ALGORAND_MAINNET, 7]
    );
    emptyEverywhere.sourceBalances[0].balance.amount = 0n;
    emptyEverywhere.sourceBalances[1].balance.amount = 0n;
    mockAssets = [emptyEverywhere];
    const screen = await render(<MultiNetworkAssetScreen />);
    await fireEvent.press(screen.getByText('Send'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Send',
      expect.objectContaining({
        assetId: 7,
        networkId: NetworkId.ALGORAND_MAINNET,
      })
    );
    await fireEvent.press(screen.getByText('Swap'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Swap',
      expect.objectContaining({
        assetId: 7,
        networkId: NetworkId.ALGORAND_MAINNET,
      })
    );
  });

  it('Swap on a network that swaps when the active one does not', async () => {
    mockIsSwapAvailable.mockImplementation(
      (networkId) => networkId === NetworkId.VOI_MAINNET
    );
    mockAssets = [
      held([NetworkId.VOI_MAINNET, 5], [NetworkId.ALGORAND_MAINNET, 7]),
    ];
    const screen = await render(<MultiNetworkAssetScreen />);
    await fireEvent.press(screen.getByText('Swap'));
    expect(mockNavigate).toHaveBeenLastCalledWith(
      'Swap',
      expect.objectContaining({
        assetId: 5,
        networkId: NetworkId.VOI_MAINNET,
      })
    );
  });
});
