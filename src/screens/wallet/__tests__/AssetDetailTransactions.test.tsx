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
const mockAsync = jest.fn(async () => {});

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
  useAuth: () => ({ updateActivity: mockAsync }),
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
      getAccountBalance: async () => ({
        address: mockAccount.address,
        amount: 1_000_000n,
        minBalance: 0n,
        assets: [
          { assetId: 302189, assetType: 'asa', amount: 15n, decimals: 0 },
        ],
      }),
      getAssetTransactionHistory: async () => ({
        transactions: [mockTransfer],
        hasMore: false,
      }),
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

it('keeps the asset transfer on screen when account history loads afterward', async () => {
  setActiveNetworkResolver(() => NetworkId.VOI_MAINNET);
  const accountId = mockAccount.id;
  useWalletStore.setState({
    wallet: { accounts: [mockAccount], activeAccountId: accountId } as Wallet,
  });
  await useWalletStore.getState().loadAccountBalance(accountId);
  const screen = await render(<AssetDetailScreen />);
  expect(await screen.findByText('Asset Transfer')).toBeTruthy();

  await act(async () => {
    await useWalletStore.getState().loadAllTransactions(accountId);
  });

  expect(screen.queryByText('No transactions yet')).toBeNull();
  expect(screen.getByText('Asset Transfer')).toBeTruthy();
});
