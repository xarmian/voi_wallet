// A post-quantum account in the account list: it holds its own key, so the
// list never offers to delete it, and its type label reads "Post-quantum",
// both on its own row and on an account whose signer it is.
import React from 'react';
import { render } from '@testing-library/react-native';
import AccountListItem from '../AccountListItem';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';

jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native');
  return { Ionicons: ({ name }: { name: string }) => <Text>{name}</Text> };
});
jest.mock('../AccountAvatar', () => () => null);
let mockRekeyState: object = { status: 'loading' };
let mockStoreAccounts: AccountMetadata[] = [];
jest.mock('@/store/walletStore', () => ({
  useWalletStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({ wallet: { accounts: mockStoreAccounts } }),
    { getState: () => ({ wallet: { accounts: mockStoreAccounts } }) }
  ),
  useRekeyState: () => mockRekeyState,
  useAccountBalance: () => ({ balance: undefined, isLoading: false }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));

const probe = jest.mocked(AccountSecureStorage.probeSecretPresenceStrict);
const postQuantum = {
  id: 'pq',
  address: 'PQ_ADDRESS_0000000000',
  type: AccountType.FALCON,
  scheme: 'f1',
  salt: 3,
  label: 'Quantum',
} as unknown as AccountMetadata;
const row = (metadata: AccountMetadata) => (
  <AccountListItem
    account={metadata}
    isActive={false}
    onSelect={jest.fn()}
    onDelete={jest.fn()}
  />
);

beforeEach(() => {
  mockRekeyState = { status: 'loading' };
  mockStoreAccounts = [postQuantum];
  probe.mockReset();
  probe.mockResolvedValue(false);
});

it('no list delete for a post-quantum account, and no key probe', async () => {
  const view = await render(row(postQuantum));
  expect(view.queryByText('trash-outline')).toBeNull();
  expect(probe).not.toHaveBeenCalled();
});

it('labels a post-quantum account Post-quantum', async () => {
  const view = await render(row(postQuantum));
  expect(view.getByText('Post-quantum')).toBeTruthy();
});

it('labels it Post-quantum once its chain state loads as not rekeyed', async () => {
  mockRekeyState = { status: 'loaded', isRekeyed: false, canSign: false };
  const view = await render(row(postQuantum));
  expect(view.getByText('Post-quantum')).toBeTruthy();
});

it('labels an account whose signer is a post-quantum account Post-quantum', async () => {
  const watched = {
    id: 'watched',
    address: 'WATCHED_ADDRESS',
    type: AccountType.WATCH,
    label: 'Watched',
  } as AccountMetadata;
  mockStoreAccounts = [postQuantum, watched];
  mockRekeyState = {
    status: 'loaded',
    isRekeyed: true,
    authAddress: postQuantum.address,
    canSign: false,
  };
  const view = await render(row(watched));
  expect(view.getByText('Post-quantum')).toBeTruthy();
  expect(view.queryByText('Rekeyed (No Key)')).toBeNull();
});
