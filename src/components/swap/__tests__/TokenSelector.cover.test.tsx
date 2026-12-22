import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));

// Stable references: a new balance object would reload the list by itself.
const mockState = {
  wallet: { accounts: [{ id: 'acc1', address: 'ADDR1' }] },
  accountStates: { acc1: { balance: { amount: 1000000, assets: [] } } },
};
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (s: unknown) => unknown) => selector(mockState),
}));
const mockGetAccountBalance = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({ getAccountBalance: mockGetAccountBalance }),
  },
}));
const mockGetTokens = jest.fn();
jest.mock('@/services/swap', () => ({
  SwapService: { getProvider: () => ({ getTokens: mockGetTokens }) },
}));

import { TokenSelector } from '../TokenSelector';

const cover = (next: boolean) => act(async () => setCovered(next));
const PLACEHOLDER = 'Search by name, symbol, or ID...';

beforeEach(() => {
  resetCoverForTests();
  mockGetTokens.mockResolvedValue([
    { id: 1, symbol: 'AAA', name: 'Token A', decimals: 6 },
    { id: 2, symbol: 'BBB', name: 'Token B', decimals: 6 },
  ]);
  mockGetAccountBalance.mockResolvedValue({ amount: 1000000, assets: [] });
});
afterEach(() => resetCoverForTests());

it.each([
  ['store', NetworkId.VOI_MAINNET, 0],
  ['network', NetworkId.ALGORAND_MAINNET, 1],
] as const)(
  'keeps the search and the loaded list across a lock with a %s balance',
  async (_source, networkId, balanceLoads) => {
    const onClose = jest.fn();
    const view = await render(
      <TokenSelector
        visible
        accountId="acc1"
        networkId={networkId}
        onClose={onClose}
        onSelect={jest.fn()}
      />
    );
    await view.findByText('AAA');
    await fireEvent.changeText(view.getByPlaceholderText(PLACEHOLDER), 'BBB');
    expect(view.queryByText('AAA')).toBeNull();
    const tokenLoads = mockGetTokens.mock.calls.length;
    expect(tokenLoads).toBeGreaterThan(0);
    expect(mockGetAccountBalance).toHaveBeenCalledTimes(balanceLoads);

    await cover(true);
    expect(view.queryByPlaceholderText(PLACEHOLDER)).toBeNull();

    await cover(false);
    expect(view.getByPlaceholderText(PLACEHOLDER).props.value).toBe('BBB');
    expect(view.getByText('Token B')).toBeTruthy();
    expect(view.queryByText('AAA')).toBeNull();
    expect(mockGetTokens).toHaveBeenCalledTimes(tokenLoads);
    expect(mockGetAccountBalance).toHaveBeenCalledTimes(balanceLoads);
    expect(onClose).not.toHaveBeenCalled();
  }
);
