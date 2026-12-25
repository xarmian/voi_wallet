import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));

const mockLoadAccountBalance = jest.fn(async () => {});
const mockState = {
  loadAccountBalance: (...args: unknown[]) =>
    mockLoadAccountBalance(...(args as [])),
  wallet: { accounts: [{ id: 'acc1', address: 'ADDR1' }] },
  accountStates: {
    acc1: {
      balance: {
        amount: 1000000,
        assets: [
          { assetId: 1, amount: 1000000n, decimals: 6, assetType: 'asa' },
        ],
        unresolvedAssets: 2,
        unresolvedHoldings: [
          { assetId: 2, amount: 1234567n },
          { assetId: 3, amount: 0n },
        ],
      },
    },
  },
};
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (s: unknown) => unknown) => selector(mockState),
}));
jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: jest.fn() },
}));
jest.mock('@/services/swap', () => ({
  SwapService: {
    getProvider: () => ({
      getTokens: async () => [
        { id: 1, symbol: 'AAA', name: 'Token A', decimals: 6 },
        { id: 2, symbol: 'BBB', name: 'Token B', decimals: 3 },
        { id: 3, symbol: 'CCC', name: 'Token C', decimals: 6 },
        { id: 4, symbol: 'DDD', name: 'Token D', decimals: 6 },
      ],
    }),
  },
}));

import { TokenSelector } from '../TokenSelector';

it('lists a held token whose details are still loading among the owned tokens', async () => {
  const onSelect = jest.fn();
  const view = await render(
    <TokenSelector
      visible
      ownedOnly
      accountId="acc1"
      networkId={NetworkId.VOI_MAINNET}
      onClose={jest.fn()}
      onSelect={onSelect}
    />
  );
  expect(await view.findByText('AAA')).toBeTruthy();
  const formatted = (1234.567).toLocaleString();
  expect(view.getByText(formatted)).toBeTruthy();
  expect(view.queryByText('CCC')).toBeNull();
  expect(view.queryByText('DDD')).toBeNull();
  expect(view.queryByText(/couldn't be loaded/)).toBeNull();

  await fireEvent.press(view.getByText('BBB'));
  const token = onSelect.mock.calls[0][0];
  expect(token).toMatchObject({
    id: 2,
    balance: '1234567',
    balanceFormatted: formatted,
  });
  expect(token.usdValue).toBeUndefined();
});

it('says that some tokens could not be loaded, and Retry loads them again', async () => {
  const { balance } = mockState.accountStates.acc1;
  mockState.accountStates.acc1.balance = {
    ...balance,
    tokensUnavailable: true,
  } as typeof balance;
  mockLoadAccountBalance.mockClear();
  const view = await render(
    <TokenSelector
      visible
      ownedOnly
      accountId="acc1"
      networkId={NetworkId.VOI_MAINNET}
      onClose={jest.fn()}
      onSelect={jest.fn()}
    />
  );
  expect(await view.findByText('AAA')).toBeTruthy();
  expect(view.getByText("Some tokens couldn't be loaded")).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  expect(mockLoadAccountBalance).toHaveBeenCalledWith('acc1', true);
  mockState.accountStates.acc1.balance = balance;
});
