// The portfolio total and asset count on Account Info: a spinner before the
// balance loads, a dash when it failed, and a zero only when it loaded as one.
// The profile follows the active account when it changes.
import React from 'react';
import { act, render, within } from '@testing-library/react-native';
import AccountInfoScreen from '../AccountInfoScreen';
import EnvoiProfileCard from '@/components/envoi/EnvoiProfileCard';
import { formatCurrency } from '@/utils/formatting';

const mockAccount = { id: 'a', address: 'A'.repeat(58), type: 'standard' };
const mockOtherAccount = { ...mockAccount, id: 'b', address: 'B'.repeat(58) };
let mockActiveAccount = mockAccount;
let mockBalanceView: Record<string, unknown>;
// Stable across renders, as the stores' values are.
const mockWalletState = {
  wallet: { accounts: [mockAccount, mockOtherAccount] },
  loadAccountBalance: jest.fn(),
};
const mockNetworks = ['algorand-mainnet'];
const mockNetwork = 'algorand-mainnet';
const mockEnvoiName = { nameInfo: null, isLoading: false, reload: jest.fn() };

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
  useAccountEnvoiName: () => mockEnvoiName,
  useActiveAccountBalance: () => mockBalanceView,
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector(mockWalletState),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig(mockNetwork),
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
jest.mock('@/components/envoi/EnvoiProfileCard', () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassSurface', () => {
  const { View } = require('react-native');
  return {
    GlassSurface: ({ children }: { children: React.ReactNode }) => (
      <View testID="card">{children}</View>
    ),
  };
});
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));

beforeEach(() => {
  mockActiveAccount = mockAccount;
});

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
  return {
    screen,
    total: screen.queryByText('Total Portfolio')?.parent?.parent!,
    count: screen.queryByText('Total Assets')?.parent!,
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

it('embeds the profile inside the account card', async () => {
  await show({ balance: balanceOf(0n) });
  expect(jest.mocked(EnvoiProfileCard).mock.calls[0][0].embedded).toBe(true);
});

it('fits the portfolio amount on one line at the default text size', async () => {
  const { total, count } = await show({
    balance: balanceOf(5_002_673_535_265_000n),
  });
  const value = within(total).getByText(formatCurrency(10_005_347_070.53));
  expect(value.props.numberOfLines).toBe(1);
  expect(value.props.adjustsFontSizeToFit).toBe(true);
  expect(
    within(count).getByText('1').props.adjustsFontSizeToFit
  ).toBeUndefined();
});

it('fits both network amounts on one line without shrinking the asset count', async () => {
  const { screen } = await show({ balance: balanceOf(5_002_673_535_265_000n) });
  const breakdown = within(screen.getByText('Network Breakdown').parent!);
  for (const text of [
    '5002673535.27 ALGO',
    formatCurrency(10_005_347_070.53),
  ]) {
    const amount = breakdown.getByText(text);
    expect(amount.props.numberOfLines).toBe(1);
    expect(amount.props.adjustsFontSizeToFit).toBe(true);
  }
  expect(breakdown.getByText('1').props.adjustsFontSizeToFit).toBeUndefined();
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

// 3 ALGO at 2 and 2 GOLD at 5: a total of 16.
const holdings = {
  ...balanceOf(3_000_000n),
  assets: [
    {
      assetId: 7,
      symbol: 'GOLD',
      amount: 2_000_000n,
      decimals: 6,
      usdValue: '5',
    },
  ],
};
it('withholds the portfolio and network values but charts priced assets when native pricing is missing', async () => {
  const { screen, total } = await show({
    balance: { ...holdings, nativePrice: undefined },
  });
  expect(within(total).getByText('—')).toBeTruthy();
  expect(
    within(screen.getByText('Network Breakdown').parent!).getByText('—')
  ).toBeTruthy();
  expect(screen.queryByText(/^ALGO \(/)).toBeNull();
  expect(screen.getByText('GOLD (100.0%)')).toBeTruthy();
});

it("shows the active account's balance cards and figures", async () => {
  const { screen } = await show({ balance: holdings });
  for (const text of [
    'Total Portfolio',
    'Total Assets',
    'Network Breakdown',
    'Asset Distribution',
    formatCurrency(16),
    '3.00 ALGO',
    /^ALGO \(/,
    /GOLD/,
  ])
    expect(screen.queryAllByText(text)).not.toHaveLength(0);
});

it('counts the assets still loading, and says the total lacks them', async () => {
  const { screen, total, count } = await show({
    balance: { ...holdings, unresolvedAssets: 3 },
  });
  expect(within(count).getByText('5')).toBeTruthy();
  expect(
    within(screen.getByText('Network Breakdown').parent!).getByText('5')
  ).toBeTruthy();
  expect(within(total).getByText('3 assets are still loading')).toBeTruthy();
});

it('shows the new address when the active account changes', async () => {
  const { screen } = await show({});
  const profileAddress = () =>
    jest.mocked(EnvoiProfileCard).mock.calls.at(-1)?.[0].address;
  expect(profileAddress()).toBe(mockAccount.address);

  mockActiveAccount = mockOtherAccount;
  await screen.rerender(<AccountInfoScreen />);
  expect(profileAddress()).toBe(mockOtherAccount.address);
  expect(profileAddress()).not.toBe(mockAccount.address);
});

it('groups the portfolio, asset count and age on the active profile', async () => {
  const { screen, count } = await show({ balance: holdings });
  expect(within(count).getByText('2')).toBeTruthy();
  const profile = screen
    .getAllByTestId('card')
    .find((node) => within(node).queryByText('Account Age'))!;
  expect(within(profile).getByText('Unable to determine')).toBeTruthy();
  expect(within(profile).getByText('Total Assets')).toBeTruthy();
  expect(within(profile).getByText('Total Portfolio')).toBeTruthy();
  expect(within(profile).getByText(formatCurrency(16))).toBeTruthy();
});

it('says that some tokens could not be loaded, and gives the count as a minimum', async () => {
  const { screen, total, count } = await show({
    balance: { ...holdings, tokensUnavailable: true },
  });
  expect(
    within(total).getByText("Some tokens couldn't be loaded")
  ).toBeTruthy();
  expect(within(count).getByText('2+')).toBeTruthy();
  expect(
    within(screen.getByText('Network Breakdown').parent!).getByText('2+')
  ).toBeTruthy();
});
