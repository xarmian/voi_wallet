import React from 'react';
import { Linking } from 'react-native';
import { fetchBuffered } from '@/utils/fetchBuffered';
import { act, fireEvent, render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import { formatAssetBalance, formatNativeBalance } from '@/utils/bigint';
import { formatCurrency } from '@/utils/formatting';
import AssetDetailScreen from '../AssetDetailScreen';

const mockIsSwapAvailable = jest.fn((_networkId: NetworkId) => false);
let mockSwapEnabled = false;
const mockNavigate = jest.fn();
const mockLoad = jest.fn(async () => {});
const mockLoadAccountBalance = jest.fn(async () => {});
const mockGetAccountBalance = jest.fn(async () => mockBalance);
const mockGetAssetTransactionHistory = jest.fn(async () => ({
  transactions: [],
}));
const mockAccounts = [
  { id: 'account', address: 'ADDR' },
  { id: 'second', address: 'ADDR2' },
];
let mockActiveAccount = mockAccounts[0];
let mockParams: Record<string, unknown>;
let mockCurrentNetwork: NetworkId = NetworkId.ALGORAND_MAINNET;
const mockBalance = {
  address: 'ADDR',
  amount: 1000000n,
  minBalance: 0n,
  assets: [],
};
let mockBalanceView: Record<string, unknown>;
let mockSecondBalanceView: Record<string, unknown>;
let mockState: Record<string, unknown>;
const mockGetAccount = jest.fn(async () => mockAccounts[0]);

jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
}));
jest.mock('@/store/walletStore', () => ({
  EMPTY_TRANSACTION_LIST: {
    transactions: [],
    isLoading: false,
    error: null,
    hasMore: false,
    isLoadingMore: false,
  },
  assetTransactionsScope: (id: number) => `${id}_asa`,
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({
      loadAssetTransactions: mockLoad,
      loadMoreAssetTransactions: mockLoad,
      loadAccountBalance: mockLoadAccountBalance,
    }),
  useAccountState: () => mockState,
  useAccountBalance: (accountId: string) =>
    accountId === 'second' ? mockSecondBalanceView : mockBalanceView,
  useAccounts: () => mockAccounts,
  useActiveAccount: () => mockActiveAccount,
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
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAccount: () => mockGetAccount() },
}));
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
jest.mock('@/utils/fetchBuffered');
jest.mock('@/components/common/Ionicons', () => {
  const { View } = require('react-native');
  return { Ionicons: ({ name }: { name: string }) => <View testID={name} /> };
});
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
  jest.mocked(fetchBuffered).mockResolvedValue({
    ok: false,
    status: 404,
    statusText: '',
    json: async () => null,
  });
  mockParams = { assetName: 'Asset', assetId: 7, accountId: 'account' };
  mockCurrentNetwork = NetworkId.ALGORAND_MAINNET;
  mockSwapEnabled = false;
  mockIsSwapAvailable.mockReturnValue(false);
  mockActiveAccount = mockAccounts[0];
  mockBalanceView = { balance: mockBalance };
  mockSecondBalanceView = {
    balance: { ...mockBalance, address: 'ADDR2', amount: 2000000n },
  };
  mockState = { transactionLists: {} };
  mockGetAccount.mockResolvedValue(mockAccounts[0]);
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

it('shows the balance of the account that is active now, after a switch while it is open', async () => {
  mockParams.assetId = 0;
  const first = `${formatNativeBalance(1_000_000n)} Asset`;
  const second = `${formatNativeBalance(2_000_000n)} Asset`;
  const screen = await render(<AssetDetailScreen />);
  await act(async () => {});
  expect(screen.getByText(first)).toBeTruthy();

  mockActiveAccount = mockAccounts[1];
  await screen.rerender(<AssetDetailScreen />);
  await act(async () => {});
  expect(screen.getByText(second)).toBeTruthy();
  expect(screen.queryByText(first)).toBeNull();
});

describe('the balance lines', () => {
  const show = async (assetId: number, view: Record<string, unknown>) => {
    mockParams = { assetName: 'Asset', assetId, accountId: 'account' };
    mockBalanceView = { error: null, isLoading: false, ...view };
    const screen = await render(<AssetDetailScreen />);
    await act(async () => {});
    return screen;
  };
  const expectNoZero = (screen: Awaited<ReturnType<typeof show>>) => {
    expect(screen.queryByText(/^0/)).toBeNull();
    expect(screen.queryByText(/USD/)).toBeNull();
  };

  it.each([0, 7])(
    'asset %s: a balance that has not loaded shows a spinner, not a zero',
    async (assetId) => {
      const screen = await show(assetId, { isLoading: true });
      expect(screen.getByText('Loading balance...')).toBeTruthy();
      expect(screen.queryByText('—')).toBeNull();
      expectNoZero(screen);
    }
  );

  it.each([0, 7])(
    'asset %s: a balance that failed to load shows a dash, not a zero',
    async (assetId) => {
      const screen = await show(assetId, { error: 'offline' });
      expect(screen.getByText('—')).toBeTruthy();
      expect(screen.queryByText('Loading balance...')).toBeNull();
      expectNoZero(screen);
    }
  );

  it('shows a labeled dash for an unpriced native balance in asset details', async () => {
    const screen = await show(0, { balance: mockBalance });
    expect(screen.getByLabelText('Price loading')).toHaveTextContent('—');
    expect(screen.queryByText(/USD/)).toBeNull();
  });

  it('a loaded zero, and an asset missing from a loaded balance, read 0', async () => {
    const zero = await show(0, { balance: { ...mockBalance, amount: 0n } });
    expect(zero.getByText(`${formatNativeBalance(0n)} Asset`)).toBeTruthy();
    const missing = await show(7, { balance: mockBalance });
    expect(missing.getByText('0 Asset')).toBeTruthy();
  });

  it('an asset missing while some are still loading shows a dash, not a zero', async () => {
    const screen = await show(7, {
      balance: { ...mockBalance, unresolvedAssets: 2 },
    });
    expect(screen.getAllByText(/—/)).toHaveLength(2);
    expectNoZero(screen);
  });

  it('a token missing while tokens could not be loaded shows a dash, and its history a retry', async () => {
    const screen = await show(7, {
      balance: { ...mockBalance, tokensUnavailable: true },
    });
    expect(screen.getAllByText(/—/)).toHaveLength(2);
    expectNoZero(screen);
    expect(screen.queryByText('No transactions yet')).toBeNull();
    expect(screen.getByText("Couldn't load this token.")).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
    expect(mockLoadAccountBalance).toHaveBeenCalledWith('account', true);
  });

  const showHolding = (holding: { amount: bigint; usdValue?: string }) =>
    show(7, {
      balance: {
        ...mockBalance,
        assets: [{ assetId: 7, assetType: 'asa', decimals: 2, ...holding }],
      },
    });

  it.each([undefined, '0', 'invalid'])(
    'a held token at price %p shows that it has no price, not a zero',
    async (usdValue) => {
      const screen = await showHolding({ amount: 500n, usdValue });
      expect(screen.getByText('--')).toBeTruthy();
      expect(screen.getByLabelText('No price available')).toHaveTextContent(
        '--'
      );
      expect(screen.queryByText(/\$|USD/)).toBeNull();
      expect(screen.queryByLabelText('Price loading')).toBeNull();
    }
  );

  it('a held token with a price shows what the holding is worth', async () => {
    const screen = await showHolding({ amount: 50_000n, usdValue: '0.02' });
    expect(screen.getByText(`${formatCurrency(10)} USD`)).toBeTruthy();
    expect(screen.queryByLabelText('No price available')).toBeNull();
  });

  it.each([undefined, '2'])(
    'a token with a zero amount at price %p shows a zero value',
    async (usdValue) => {
      const screen = await showHolding({ amount: 0n, usdValue });
      expect(screen.getByText(`${formatCurrency(0)} USD`)).toBeTruthy();
      expect(screen.queryByText('--')).toBeNull();
    }
  );

  it.each([true, false])(
    'keeps the known balance while it is refreshed (marked as old: %s)',
    async (isRefreshingStale) => {
      const screen = await show(0, {
        balance: mockBalance,
        isBackgroundRefreshing: true,
        isRefreshingStale,
      });
      expect(
        screen.getByText(`${formatNativeBalance(1_000_000n)} Asset`)
      ).toBeTruthy();
      expect(screen.queryByText('Loading balance...')).toBeNull();
      expect(Boolean(screen.queryByLabelText('Updating balance'))).toBe(
        isRefreshingStale
      );
    }
  );
});

describe('history amounts', () => {
  const show = async (assets: Record<string, unknown>[]) => {
    mockBalanceView = {
      balance: { ...mockBalance, assets, tokensUnavailable: !assets.length },
    };
    mockState = {
      transactionLists: {
        '7_asa': {
          isLoading: false,
          error: null,
          hasMore: false,
          isLoadingMore: false,
          transactions: [
            {
              id: 'TX',
              type: 'asset-transfer',
              from: 'OTHER',
              to: 'ADDR',
              amount: 1500000n,
              timestamp: 1,
            },
          ],
        },
      },
    };
    const screen = await render(<AssetDetailScreen />);
    await act(async () => {});
    return screen;
  };
  const held = (decimals: number) => [
    { assetId: 7, assetType: 'asa', amount: 0n, decimals, symbol: 'GOLD' },
  ];

  it('are unknown while the details of the asset are missing', async () => {
    const screen = await show([]);
    expect(screen.queryByText(/1.?500.?000/)).toBeNull();
    expect(screen.getByText('Unknown amount')).toBeTruthy();
  });

  it.each([
    [6, 1.5],
    [0, 1500000],
  ])('are scaled by %s known decimals', async (decimals, amount) => {
    const screen = await show(held(decimals));
    expect(
      screen.getByText(`+${formatAssetBalance(1500000n, decimals)} GOLD`)
    ).toBeTruthy();
    expect(
      Number(formatAssetBalance(1500000n, decimals).replace(/,/g, ''))
    ).toBe(amount);
    expect(screen.queryByText('Unknown amount')).toBeNull();
  });

  it.each([
    ['known', held(6), 6],
    ['missing', [], undefined],
  ])(
    'open with %s details when the account cannot be read',
    async (_what, assets, decimals) => {
      jest.spyOn(console, 'error').mockImplementationOnce(() => {});
      mockGetAccount.mockRejectedValue(new Error('unreadable'));
      const screen = await show(assets);
      await fireEvent.press(screen.getByText('Received'));
      expect(mockNavigate).toHaveBeenCalledWith(
        'TransactionDetail',
        expect.objectContaining({ assetId: 7, accountAddress: '', decimals })
      );
    }
  );
});

it('warns about a suspicious asset and opens its Pera Explorer page', async () => {
  mockParams.assetId = 98;
  jest.mocked(fetchBuffered).mockResolvedValueOnce({
    ok: true,
    status: 200,
    statusText: '',
    json: async () => ({ asset_id: 98, verification_tier: 'suspicious' }),
  });
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const screen = await render(<AssetDetailScreen />);
  expect(screen.getByTestId('pera-suspicious-notice')).toBeTruthy();
  expect(screen.getByText('Suspicious asset')).toBeTruthy();
  expect(
    screen.getByText(
      'Pera flags this asset as suspicious. It may copy the name or logo of another asset. Check the asset ID before you send, swap or accept it.'
    )
  ).toBeTruthy();
  expect(screen.getAllByTestId('pera-badge-suspicious')).toHaveLength(2);
  expect(screen.getByTestId('pera-attribution')).toBeTruthy();
  expect(screen.getByText('Data provided by Pera')).toBeTruthy();
  await fireEvent.press(
    screen.getByRole('link', { name: 'View on Pera Explorer' })
  );
  expect(open).toHaveBeenCalledWith('https://explorer.perawallet.app/asset/98');
  open.mockRestore();
});

it('keeps the Mimir check on Voi without Pera', async () => {
  mockCurrentNetwork = NetworkId.VOI_MAINNET;
  mockBalanceView = {
    balance: {
      ...mockBalance,
      assets: [
        { assetId: 7, assetType: 'asa', amount: 1n, decimals: 0, verified: 1 },
      ],
    },
  };
  const screen = await render(<AssetDetailScreen />);
  expect(screen.getByTestId('checkmark-circle')).toBeTruthy();
  expect(screen.queryByTestId('pera-attribution')).toBeNull();
  expect(fetchBuffered).not.toHaveBeenCalled();
});
