import React from 'react';
import { act, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { useWalletStore } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import type { Wallet } from '@/types/wallet';
import AssetDetailScreen from '../AssetDetailScreen';

const mockAccount = {
  id: 'account',
  address: makeAddress('asset-history'),
  type: 'standard',
};
const mockTransfer = {
  id: 'transfer',
  type: 'asset-transfer',
  assetId: 302189,
  from: makeAddress('sender'),
  to: mockAccount.address,
  amount: 15,
  fee: 1000,
  timestamp: 1700000000,
};
const mockUpdateActivity = jest.fn();
const mockGetAssetHistory = jest.fn(async () => ({
  transactions: [mockTransfer],
  hasMore: false,
}));
const mockGetAccountBalance = jest.fn(async () => ({
  address: mockAccount.address,
  amount: 1_000_000n,
  minBalance: 0n,
  assets: [{ assetId: 302189, assetType: 'asa', amount: 15n, decimals: 0 }],
}));

jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({
    params: { assetName: 'Gold', assetId: 302189, accountId: 'account' },
  }),
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ updateActivity: mockUpdateActivity }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsSwapEnabled: () => false,
}));
jest.mock('@/services/swap', () => ({
  SwapService: { isSwapAvailable: () => false },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAccount: async () => mockAccount },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getCurrentNetworkId: () => 'voi-mainnet',
      getAccountBalance: mockGetAccountBalance,
      getAssetTransactionHistory: () => mockGetAssetHistory(),
      getAllTransactionHistory: async () => ({
        transactions: [{ ...mockTransfer, id: 'payment', type: 'payment' }],
      }),
    }),
  },
}));
jest.mock('@/hooks/useAddressNames', () => ({
  useAddressNames: () => new Map(),
}));
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));
jest.mock('@/components/UnifiedAuthModal', () => () => null);
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/envoi', () => ({
  getEnvoi: () => null,
  EnvoiService: { forNetwork: () => null },
}));
jest.mock('@/services/mimir', () => ({ MimirApiService: {} }));
jest.mock('@/services/notifications', () => ({
  notificationService: {},
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));
jest.mock('@/services/realtime', () => ({ realtimeService: {} }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiGet: jest.fn(async () => []),
    multiSet: jest.fn(async () => {}),
  },
}));

jest.mock('@/components/transaction/TransactionAddressDisplay', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/utils/fetchBuffered');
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
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: () => null,
}));
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));

beforeEach(async () => {
  mockUpdateActivity.mockClear();
  setActiveNetworkResolver(() => NetworkId.VOI_MAINNET);
  const accountId = mockAccount.id;
  useWalletStore.setState({
    wallet: { accounts: [mockAccount], activeAccountId: accountId } as Wallet,
    accountStates: {},
  });
  await useWalletStore.getState().loadAccountBalance(accountId);
});

it('reads the balance from the network on pull to refresh even when just loaded', async () => {
  const screen = await render(<AssetDetailScreen />);
  expect(mockGetAccountBalance).toHaveBeenCalledTimes(1);
  const [scrollHost] = screen.container.queryAll(
    (node) => typeof node.props.refreshControl?.props?.onRefresh === 'function'
  );
  await act(async () => {
    await scrollHost.props.refreshControl.props.onRefresh();
  });
  expect(mockGetAccountBalance).toHaveBeenCalledTimes(2);
});

it('keeps the asset transfer on screen when account history loads afterward', async () => {
  const accountId = mockAccount.id;
  const screen = await render(<AssetDetailScreen />);
  expect(await screen.findByText('Asset Transfer')).toBeTruthy();

  await act(async () => {
    await useWalletStore.getState().loadAllTransactions(accountId);
  });

  expect(screen.queryByText('No transactions yet')).toBeNull();
  expect(screen.getByText('Asset Transfer')).toBeTruthy();
});

it('counts only opening the asset as activity, and keeps older pages when a refresh finds the same balance', async () => {
  const refresh = () =>
    act(async () => {
      await useWalletStore.getState().loadAccountBalance(mockAccount.id, true);
    });
  mockGetAssetHistory.mockResolvedValue({
    transactions: [mockTransfer],
    hasMore: true,
  });
  const screen = await render(<AssetDetailScreen />);
  expect(await screen.findByText('Asset Transfer')).toBeTruthy();
  mockGetAssetHistory.mockClear();

  // On the first page, a refresh also picks up what the indexer lists late.
  await refresh();
  expect(mockGetAssetHistory).toHaveBeenCalledTimes(1);

  const [list] = screen.container.queryAll(
    (node) => typeof node.props.onEndReached === 'function'
  );
  await act(async () => {
    list.props.onEndReached();
  });
  expect(mockGetAssetHistory).toHaveBeenCalledTimes(2);

  await refresh();
  expect(mockGetAssetHistory).toHaveBeenCalledTimes(2);

  mockGetAccountBalance.mockResolvedValueOnce({
    address: mockAccount.address,
    amount: 1_000_000n,
    minBalance: 0n,
    assets: [{ assetId: 302189, assetType: 'asa', amount: 20n, decimals: 0 }],
  });
  await refresh();
  expect(mockGetAssetHistory).toHaveBeenCalledTimes(3);
  expect(mockUpdateActivity).toHaveBeenCalledTimes(1);
});
