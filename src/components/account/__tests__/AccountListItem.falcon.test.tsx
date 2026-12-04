// A post-quantum account in the account list: it holds its own key, so the
// list never offers to delete it, and its type label reads "Post-quantum";
// an account whose signer it is reads "Post-quantum (rekeyed)". Its address is
// copied only after this device's key for it is checked to derive it.
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import AccountListItem from '../AccountListItem';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { verifyFalconRecord } from '@/services/wallet/falconRecordCheck';
import { FALCON_RECORD_CHECK_COPY } from '@/services/secure/falcon/postQuantum';

jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native');
  return { Ionicons: ({ name }: { name: string }) => <Text>{name}</Text> };
});
jest.mock('../AccountAvatar', () => () => null);
let mockDisplayRekey: object | undefined;
jest.mock('@/store/rekeyDisplayStatus', () => ({
  ...jest.requireActual('@/store/rekeyDisplayStatus'),
  useRekeyDisplayStatus: () => mockDisplayRekey,
}));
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
const check = jest.mocked(verifyFalconRecord);
const copy = jest.mocked(Clipboard.setStringAsync);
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
  mockDisplayRekey = undefined;
  mockRekeyState = { status: 'loading' };
  mockStoreAccounts = [postQuantum];
  probe.mockReset();
  probe.mockResolvedValue(false);
  check.mockReset();
  copy.mockClear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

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

it('labels an account whose signer is a post-quantum account Post-quantum (rekeyed)', async () => {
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
  expect(view.getByText('Post-quantum (rekeyed)')).toBeTruthy();
  expect(view.queryByText('Post-quantum')).toBeNull();
  expect(view.queryByText('Rekeyed (No Key)')).toBeNull();
});

it('labels it Post-quantum (rekeyed) while chain state is re-checked too', async () => {
  const watched = {
    id: 'watched',
    address: 'WATCHED_ADDRESS',
    type: AccountType.WATCH,
    label: 'Watched',
  } as AccountMetadata;
  mockStoreAccounts = [postQuantum, watched];
  mockRekeyState = { status: 'loading' } as never;
  mockDisplayRekey = { status: 'delegated', authAddress: postQuantum.address };
  const view = await render(row(watched));
  expect(view.getByText('Post-quantum (rekeyed)')).toBeTruthy();
});

describe('copying the address', () => {
  it('copies a post-quantum address once its key check passes', async () => {
    check.mockResolvedValue('ok');
    const view = await render(row(postQuantum));
    await fireEvent.press(view.getByLabelText('Copy address'));
    expect(check).toHaveBeenCalledWith('pq', 'PQ_ADDRESS_0000000000');
    expect(copy).toHaveBeenCalledWith('PQ_ADDRESS_0000000000');
  });

  it.each(['mismatch', 'missing', 'unreadable', 'unavailable'] as const)(
    'a %s check copies nothing and says why',
    async (result) => {
      check.mockResolvedValue(result);
      const view = await render(row(postQuantum));
      await fireEvent.press(view.getByLabelText('Copy address'));
      expect(copy).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenCalledWith(
        "Can't copy this address",
        FALCON_RECORD_CHECK_COPY[result]
      );
    }
  );

  it('a check that throws copies nothing', async () => {
    check.mockRejectedValue(new Error('wallet unreadable'));
    const view = await render(row(postQuantum));
    await fireEvent.press(view.getByLabelText('Copy address'));
    expect(copy).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      "Can't copy this address",
      FALCON_RECORD_CHECK_COPY.unreadable
    );
  });

  it('an ed25519 address is copied without a check', async () => {
    const standard = {
      id: 'std',
      address: 'STD_ADDRESS',
      type: AccountType.STANDARD,
      label: 'Main',
    } as AccountMetadata;
    mockStoreAccounts = [standard];
    const view = await render(row(standard));
    await fireEvent.press(view.getByLabelText('Copy address'));
    expect(copy).toHaveBeenCalledWith('STD_ADDRESS');
    expect(check).not.toHaveBeenCalled();
  });
});
