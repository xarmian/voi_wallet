// The portfolio total and asset count on Account Info: a spinner before the
// balance loads, a dash when it failed, and a zero only when it loaded as one.
import React from 'react';
import { act, render, within } from '@testing-library/react-native';
import AccountInfoScreen from '../AccountInfoScreen';
import { formatCurrency } from '@/utils/formatting';

const mockAccount = { id: 'a', address: 'A'.repeat(58), type: 'standard' };
let mockBalanceView: Record<string, unknown>;
// Stable across renders, as the stores' values are.
const mockWalletState = {
  wallet: { accounts: [mockAccount] },
  loadAccountBalance: jest.fn(),
};
const mockNetworks = ['algorand-mainnet'];
const mockEnvoiName = { nameInfo: null, isLoading: false, reload: jest.fn() };

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: {} }),
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
  useAccountEnvoiName: () => mockEnvoiName,
  useActiveAccountBalance: () => mockBalanceView,
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector(mockWalletState),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'algorand-mainnet',
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('algorand-mainnet'),
  useAvailableNetworks: () => mockNetworks,
}));
jest.mock('@/store/useNetworkRekeyStatus', () => ({
  useNetworkRekeyStatus: () => undefined,
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountInfo: async () => null,
      getAccountCreatedAt: async () => null,
    }),
  },
}));
jest.mock('@/services/mimir', () => ({
  MimirApiService: { forNetwork: () => null },
}));
jest.mock('@/services/envoi', () => ({
  __esModule: true,
  getEnvoi: () => null,
  EnvoiService: { forNetwork: () => null },
}));
jest.mock('@/components/envoi/EnvoiProfileCard', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/BlurredContainer', () => {
  const { View } = require('react-native');
  return {
    BlurredContainer: ({ children }: { children: React.ReactNode }) => (
      <View testID="card">{children}</View>
    ),
  };
});
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));

const show = async (view: Record<string, unknown>) => {
  mockBalanceView = {
    balance: undefined,
    isLoading: false,
    isRefreshingStale: false,
    error: null,
    ...view,
  };
  const screen = await render(<AccountInfoScreen />);
  await act(async () => {});
  const card = (label: string) =>
    screen
      .getAllByTestId('card')
      .find((node) => within(node).queryByText(label) !== null)!;
  return {
    screen,
    total: card('Total Portfolio'),
    count: card('Total Assets'),
  };
};
type Card = Awaited<ReturnType<typeof show>>['total'];
const spinners = (card: Card) =>
  card.queryAll((node) => node.type === 'ActivityIndicator').length;
const balanceOf = (amount: bigint) => ({
  address: mockAccount.address,
  amount,
  minBalance: 0n,
  nativePrice: 2,
  assets: [],
});

it('shows spinners, not zeros, before the balance loads', async () => {
  const { total, count } = await show({ isLoading: true });
  for (const node of [total, count]) {
    expect(spinners(node)).toBe(1);
    expect(within(node).queryByText(/0/)).toBeNull();
    expect(within(node).queryByText('—')).toBeNull();
  }
});

it('shows dashes, not zeros, when the balance failed to load', async () => {
  const { total, count } = await show({ error: 'offline' });
  for (const node of [total, count]) {
    expect(within(node).getByText('—')).toBeTruthy();
    expect(spinners(node)).toBe(0);
  }
});

it('shows the zero of a balance that loaded as one', async () => {
  const { total, count } = await show({ balance: balanceOf(0n) });
  expect(within(total).getByText(formatCurrency(0))).toBeTruthy();
  expect(within(count).getByText('1')).toBeTruthy();
});

it.each([true, false])(
  'keeps the known total while it is refreshed (marked as old: %s)',
  async (isRefreshingStale) => {
    const { screen, total } = await show({
      balance: balanceOf(3_000_000n),
      isBackgroundRefreshing: true,
      isRefreshingStale,
    });
    expect(within(total).getByText(formatCurrency(6))).toBeTruthy();
    expect(Boolean(screen.queryByLabelText('Updating balance'))).toBe(
      isRefreshingStale
    );
  }
);
