// The balance on an account row: the known amount stays while it is refreshed
// (marked when it is old), "Loading..." only before a first balance, and
// "Unavailable" when that first load failed.
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import AccountListItem from '../AccountListItem';
import { AccountMetadata, AccountType } from '@/types/wallet';

let mockBalanceView: Record<string, unknown>;

jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('../AccountAvatar', () => () => null);
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: { accounts: [] } }),
  useRekeyState: () => ({ status: 'loading' }),
  useAccountBalance: () => mockBalanceView,
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));

const account = {
  id: 'a',
  address: 'ADDRESS_OF_A',
  label: 'Alpha',
  type: AccountType.STANDARD,
} as AccountMetadata;

const show = (
  view: Record<string, unknown>,
  props: { balance?: string | bigint; hideBalance?: boolean } = {}
) => {
  mockBalanceView = {
    balance: undefined,
    isLoading: false,
    isBackgroundRefreshing: false,
    isRefreshingStale: false,
    error: null,
    ...view,
  };
  return render(
    <AccountListItem
      account={account}
      isActive={false}
      onSelect={jest.fn()}
      {...props}
    />
  );
};
const known = { balance: { amount: 2_000_000n } };
const AMOUNT = /^2(\.0+)? VOI$/;

it('reads "Loading..." before a first balance', async () => {
  const row = await show({ isLoading: true });
  expect(row.getByText('Loading...')).toBeTruthy();
  expect(row.getByLabelText(/, Loading\.\.\.$/)).toBeTruthy();
});

it('reads "Unavailable" when the first load failed', async () => {
  const row = await show({ error: 'offline' });
  expect(row.getByText('Unavailable')).toBeTruthy();
  expect(row.queryByText('Loading...')).toBeNull();
  expect(row.getByLabelText(/, Unavailable$/)).toBeTruthy();
});

it('reads a zero that loaded', async () => {
  const row = await show({ balance: { amount: 0n } });
  expect(row.getByText(/^0(\.0+)? VOI$/)).toBeTruthy();
});

it('keeps a known amount while it is refreshed, unmarked', async () => {
  const row = await show({ ...known, isBackgroundRefreshing: true });
  expect(row.getByText(AMOUNT)).toBeTruthy();
  expect(row.queryByLabelText('Updating balance')).toBeNull();
  expect(row.queryByLabelText(/updating/)).toBeNull();
});

it('marks an old amount while it is refreshed, without a taller line', async () => {
  const row = await show({
    ...known,
    isBackgroundRefreshing: true,
    isRefreshingStale: true,
  });
  expect(row.getByText(AMOUNT)).toBeTruthy();
  expect(row.getByLabelText(/ VOI, updating$/)).toBeTruthy();
  const holder = row.getByLabelText('Updating balance').parent!;
  expect(StyleSheet.flatten(holder.props.style).height).toBe(0);
});

it('shows a balance it is given over the store’s', async () => {
  const row = await show({ isLoading: true }, { balance: 7_000_000n });
  expect(row.getByText(/^7(\.0+)? VOI$/)).toBeTruthy();
});

it('shows nothing of the balance when it is hidden', async () => {
  const row = await show(
    { ...known, isBackgroundRefreshing: true, isRefreshingStale: true },
    { hideBalance: true }
  );
  expect(row.queryByText(/VOI/)).toBeNull();
  expect(row.queryByLabelText('Updating balance')).toBeNull();
  expect(row.queryByLabelText(/updating/)).toBeNull();
});
