import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { BlurView } from 'expo-blur';
import { formatAssetBalance } from '@/utils/bigint';
import { formatCurrency } from '@/utils/formatting';
import AssetItem from '../AssetItem';

jest.mock('expo-blur', () => ({ BlurView: jest.fn(() => null) }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));

it('keeps the spoken name, formatted amounts and press action without blur', async () => {
  const onPress = jest.fn();
  const asset = {
    assetId: 9,
    name: 'Gold Token',
    symbol: 'GOLD',
    amount: 1250n,
    decimals: 2,
    usdValue: '2',
  };
  const view = await render(<AssetItem asset={asset} onPress={onPress} />);
  const parts = [
    asset.name,
    asset.symbol,
    formatAssetBalance(asset.amount, asset.decimals),
    formatCurrency(25),
  ];
  for (const part of parts) expect(view.getByText(part)).toBeTruthy();
  await fireEvent.press(view.getByRole('none', { name: parts.join(' ') }));
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(BlurView).not.toHaveBeenCalled();
  expect(view.getByText(asset.symbol)).toHaveStyle({ fontWeight: '600' });
});
