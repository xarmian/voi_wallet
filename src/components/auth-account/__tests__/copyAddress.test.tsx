/** "Tap to copy" in both Ledger previews says whether it copied. */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import AuthAccountPreview from '../AuthAccountPreview';
import LedgerAccountPreview from '@/components/ledger/AccountPreview';

const mockSetString = jest.fn(async (_text: string) => {});
const mockAlert = jest.fn();
jest.mock('@/platform', () => ({
  clipboard: { setString: (text: string) => mockSetString(text) },
  alert: { show: (...args: unknown[]) => mockAlert(...args) },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/NetworkTokenChip', () => () => null);

beforeEach(() => {
  mockSetString.mockClear();
  mockAlert.mockClear();
});
afterEach(() => jest.restoreAllMocks());

const ledger = () => (
  <LedgerAccountPreview
    account={
      {
        address: 'LEDGER',
        derivationIndex: 0,
        derivationPath: '',
        publicKey: '',
      } as never
    }
    selectedCount={1}
  />
);
const rekeyed = () => (
  <AuthAccountPreview
    account={
      {
        address: 'ACCOUNT',
        authAddress: 'AUTH',
        networkName: 'Voi Network',
        networkId: 'voi-mainnet',
      } as never
    }
    selectedCount={1}
  />
);

it.each([
  ['LEDGER', ledger],
  ['ACCOUNT', rekeyed],
  ['AUTH', rekeyed],
])('copying %s says so', async (address, preview) => {
  const view = await render(preview());
  await fireEvent.press(view.getByText(address));
  expect(mockSetString).toHaveBeenCalledWith(address);
  expect(mockAlert.mock.calls).toEqual([
    ['Copied!', 'Address copied to clipboard'],
  ]);
});

it.each([
  ['LEDGER', ledger],
  ['ACCOUNT', rekeyed],
])('says when %s could not be copied', async (address, preview) => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockSetString.mockRejectedValueOnce(new Error('denied'));
  const view = await render(preview());
  await fireEvent.press(view.getByText(address));
  expect(mockAlert.mock.calls).toEqual([
    ['Error', 'Failed to copy to clipboard'],
  ]);
});
