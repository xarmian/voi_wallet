// The portfolio total and asset count on Account Info: a spinner before the
// balance loads, a dash when it failed, and a zero only when it loaded as one.
// Another account's profile shows no figure from the active account's balance.
import React from 'react';
import { act, render, within } from '@testing-library/react-native';
import AccountInfoScreen from '../AccountInfoScreen';
import EnvoiProfileCard from '@/components/envoi/EnvoiProfileCard';
import { getNetworkConfig } from '@/services/network/config';
import { EnvoiService } from '@/services/envoi';
import { formatCurrency } from '@/utils/formatting';

const mockAccount = { id: 'a', address: 'A'.repeat(58), type: 'standard' };
const mockOtherAccount = { ...mockAccount, id: 'b', address: 'B'.repeat(58) };
let mockActiveAccount = mockAccount;
let mockRouteParams: { address?: string } = {};
let mockBalanceView: Record<string, unknown>;
// Stable across renders, as the stores' values are.
const mockWalletState = {
  wallet: { accounts: [mockAccount, mockOtherAccount] },
  loadAccountBalance: jest.fn(),
};
const mockNetworks = ['algorand-mainnet'];
let mockNetwork = 'algorand-mainnet';
const mockEnvoiName = { nameInfo: null, isLoading: false, reload: jest.fn() };

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockRouteParams }),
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
jest.mock('@/services/envoi', () => ({
  __esModule: true,
  getEnvoi: () => null,
  EnvoiService: { forNetwork: jest.fn(() => null) },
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
  mockNetwork = 'algorand-mainnet';
  mockActiveAccount = mockAccount;
  mockRouteParams = {};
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
const balanceCards = [
  'Total Portfolio',
  'Total Assets',
  'Network Breakdown',
  'Asset Distribution',
];
const balanceFigures = [formatCurrency(16), '3.00 ALGO', /^ALGO \(/, /GOLD/];
type Screen = Awaited<ReturnType<typeof show>>['screen'];
const expectBalanceShown = (screen: Screen) => {
  for (const text of [...balanceCards, ...balanceFigures])
    expect(screen.queryAllByText(text)).not.toHaveLength(0);
};
const expectNoBalance = (screen: Screen) => {
  for (const text of [...balanceCards, ...balanceFigures])
    expect(screen.queryAllByText(text)).toHaveLength(0);
  expect(screen.getByText('Account Age')).toBeTruthy();
};

it("shows none of the active account's holdings on another account's profile", async () => {
  mockRouteParams = { address: mockOtherAccount.address };
  const { screen } = await show({ balance: holdings });
  expectNoBalance(screen);
});

it.each([
  ['is loading', { isLoading: true }],
  ['failed to load', { error: 'offline' }],
])(
  "shows no spinner or dash on another account's profile when the active balance %s",
  async (_state, view) => {
    mockRouteParams = { address: mockOtherAccount.address };
    const { screen } = await show(view);
    // The key type card, headed by the network's name, has its own spinner.
    const { name } = getNetworkConfig('algorand-mainnet');
    const otherCards = screen
      .getAllByTestId('card')
      .filter((node) => within(node).queryByText(name) === null);
    expect(otherCards.map(spinners)).toEqual(otherCards.map(() => 0));
    expect(screen.queryAllByText('—')).toHaveLength(0);
    expectNoBalance(screen);
  }
);

it.each([
  ['no address', {}],
  ["the active account's address", { address: mockAccount.address }],
])('shows the active balance when opened with %s', async (_route, params) => {
  mockRouteParams = params;
  const { screen } = await show({ balance: holdings });
  expectBalanceShown(screen);
});

it('drops the figures when the viewed account stops being the active one', async () => {
  mockRouteParams = { address: mockAccount.address };
  const { screen } = await show({ balance: holdings });
  expectBalanceShown(screen);
  mockActiveAccount = mockOtherAccount;
  await screen.rerender(<AccountInfoScreen />);
  await act(async () => {});
  expectNoBalance(screen);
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

it('looks up another profile on the active network after a switch', async () => {
  mockRouteParams = { address: mockOtherAccount.address };
  const { screen } = await show({});
  expect(EnvoiService.forNetwork).toHaveBeenCalledWith('algorand-mainnet');
  mockNetwork = 'voi-mainnet';
  await screen.rerender(<AccountInfoScreen />);
  expect(EnvoiService.forNetwork).toHaveBeenLastCalledWith('voi-mainnet');
});

it('keeps age alone when viewing another profile', async () => {
  mockRouteParams = { address: mockOtherAccount.address };
  const { screen } = await show({ balance: holdings });
  expect(screen.getByText('Unable to determine')).toBeTruthy();
  expectNoBalance(screen);
});
