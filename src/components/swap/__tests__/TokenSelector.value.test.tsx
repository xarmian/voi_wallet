import React from 'react';
import { render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import type { AssetBalance } from '@/types/wallet';
import { formatCurrency } from '@/utils/formatting';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));

let mockBalance: Record<string, unknown>;
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (s: unknown) => unknown) =>
    selector({
      wallet: { accounts: [{ id: 'acc1', address: 'ADDR1' }] },
      accountStates: { acc1: { balance: mockBalance } },
    }),
}));
jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: jest.fn() },
}));
jest.mock('@/services/swap', () => ({
  SwapService: {
    getProvider: () => ({
      getTokens: async () => [
        { id: 0, symbol: 'VOI', name: 'Voi', decimals: 6 },
        { id: 1, symbol: 'AAA', name: 'Token A', decimals: 6 },
      ],
    }),
  },
}));

import { TokenSelector } from '../TokenSelector';

const show = async (balance: Record<string, unknown>) => {
  mockBalance = balance;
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
  await view.findByText(balance.amount ? 'VOI' : 'AAA');
  return view;
};

const asa: AssetBalance = {
  assetId: 1,
  amount: 500_000_000n,
  decimals: 6,
  assetType: 'asa',
};
const arc200: AssetBalance = { ...asa, assetType: 'arc200', contractId: 1 };
const showAsset = (asset: AssetBalance) =>
  show({ amount: 0n, assets: [asset] });

describe.each([
  ['an ASA', asa],
  ['an ARC-200 token', arc200],
])('%s', (_kind, token) => {
  it('shows what the holding is worth, not the unit price', async () => {
    const view = await showAsset({ ...token, usdValue: '0.02' });
    expect(view.getByText('500')).toBeTruthy();
    expect(view.getByText(formatCurrency(10))).toBeTruthy();
    expect(view.queryByText(formatCurrency(0.02))).toBeNull();
  });

  it('groups a value over 1,000', async () => {
    const view = await showAsset({ ...token, usdValue: '24.6912' });
    expect(view.getByText(formatCurrency(12345.6))).toBeTruthy();
  });

  it("uses the asset's own decimals for the value", async () => {
    const view = await showAsset({ ...token, decimals: 7, usdValue: '0.2' });
    expect(view.getByText(formatCurrency(10))).toBeTruthy();
  });

  it('shows a value below one cent as in the asset list', async () => {
    const view = await showAsset({ ...token, usdValue: '0.000001' });
    expect(view.getByText(formatCurrency(0.0005))).toBeTruthy();
    expect(view.getByText(/^<.*0\.01$/)).toBeTruthy();
  });

  it.each([undefined, '0', 'invalid'])(
    'shows no dollar line at price %p',
    async (usdValue) => {
      const view = await showAsset({ ...token, usdValue });
      expect(view.getByText('500')).toBeTruthy();
      expect(view.queryByText(/\$|NaN/)).toBeNull();
    }
  );
});

it('groups the native value over 1,000 too', async () => {
  const view = await show({
    amount: 6_172_800_000n,
    nativePrice: 2,
    assets: [],
  });
  expect(view.getByText(formatCurrency(12345.6))).toBeTruthy();
});

it('shows no dollar line for a native balance without a price', async () => {
  const view = await show({ amount: 6_000_000n, assets: [] });
  expect(view.getByText('6')).toBeTruthy();
  expect(view.queryByText(/\$/)).toBeNull();
});
