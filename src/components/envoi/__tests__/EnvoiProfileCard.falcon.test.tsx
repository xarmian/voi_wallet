// The profile card's address copy (My Profile, Account Information) hands out
// one of this wallet's post-quantum addresses only after the same key check
// Receive runs. Any other address, an ed25519 account's included, is copied
// unchecked as before.
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import EnvoiProfileCard from '../EnvoiProfileCard';
import { verifyFalconRecord } from '@/services/wallet/falconRecordCheck';
import { FALCON_RECORD_CHECK_COPY } from '@/services/secure/falcon/postQuantum';
import { formatAddress } from '@/utils/address';

const PQ_ADDRESS = 'PQADDRESSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const STD_ADDRESS =
  'STDADDRESSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER_ADDRESS =
  'OTHERADDRESSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const mockWallet = {
  accounts: [
    { id: 'pq', address: PQ_ADDRESS, type: 'falcon' },
    { id: 's', address: STD_ADDRESS, type: 'standard' },
  ],
};

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: mockWallet }),
}));
jest.mock('@/hooks/useThemedStyles', () => {
  const { lightTheme } = require('@/constants/themes');
  return {
    useThemedStyles: (create: (theme: unknown) => unknown) =>
      create(lightTheme),
    useThemeColors: () => lightTheme.colors,
  };
});
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));

const check = jest.mocked(verifyFalconRecord);
const copy = jest.mocked(Clipboard.setStringAsync);

beforeEach(() => {
  check.mockReset();
  copy.mockClear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

async function pressAddress(address: string) {
  const view = await render(
    <EnvoiProfileCard address={address} name="Profile" title="My Profile" />
  );
  await fireEvent.press(view.getByText(formatAddress(address)));
}

it("copies this wallet's post-quantum address once its key check passes", async () => {
  check.mockResolvedValue('ok');
  await pressAddress(PQ_ADDRESS);
  expect(check).toHaveBeenCalledWith('pq', PQ_ADDRESS);
  expect(copy).toHaveBeenCalledWith(PQ_ADDRESS);
});

it.each(['mismatch', 'missing', 'unreadable', 'unavailable'] as const)(
  'a %s check copies nothing and says why',
  async (result) => {
    check.mockResolvedValue(result);
    await pressAddress(PQ_ADDRESS);
    expect(copy).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      "Can't copy this address",
      FALCON_RECORD_CHECK_COPY[result]
    );
  }
);

it.each([
  ['an ed25519 account of this wallet', STD_ADDRESS],
  ['an address this wallet does not hold', OTHER_ADDRESS],
])('%s is copied without a check', async (_name, address) => {
  await pressAddress(address);
  expect(copy).toHaveBeenCalledWith(address);
  expect(check).not.toHaveBeenCalled();
});
