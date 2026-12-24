import React from 'react';
import { NetworkId } from '@/types/network';
import { fetchBuffered } from '@/utils/fetchBuffered';
import { act, render, fireEvent } from '@testing-library/react-native';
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
let mockRenders = 0;
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => {
    mockRenders++;
    return require('@/services/network/config').getNetworkConfig(mockNetwork);
  },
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
  expect(onPress).toHaveBeenCalledWith(asset);
  expect(BlurView).not.toHaveBeenCalled();
  expect(view.getByText(asset.symbol)).toHaveStyle({ fontWeight: '600' });
});

it.each([undefined, '0', 'invalid'])(
  'shows no value for a holding at price %p',
  async (usdValue) => {
    const gold = { assetId: 9, name: 'Gold Token', amount: 5n, decimals: 0 };
    const view = await render(
      <AssetItem asset={{ ...gold, usdValue }} onPress={jest.fn()} />
    );
    expect(view.getByText('--')).toBeTruthy();
    expect(view.queryByText(/\$/)).toBeNull();
  }
);

it('shows no value for a zero amount', async () => {
  const gold = { assetId: 9, amount: 0n, decimals: 0, usdValue: '2' };
  const view = await render(<AssetItem asset={gold} onPress={jest.fn()} />);
  expect(view.getByText('--')).toBeTruthy();
});

it('renders again only when its props change', async () => {
  const onPress = jest.fn();
  const gold = { assetId: 9, name: 'Gold Token', amount: 1n, decimals: 0 };
  const view = await render(<AssetItem asset={gold} onPress={onPress} />);
  const before = mockRenders;
  await view.rerender(<AssetItem asset={gold} onPress={onPress} />);
  expect(mockRenders).toBe(before);
  await view.rerender(
    <AssetItem asset={{ ...gold, amount: 5n }} onPress={onPress} />
  );
  expect(view.getByText('5')).toBeTruthy();
});

it('labels the dash for an unpriced native holding', async () => {
  const native = { assetId: 0, amount: 1_000_000n, decimals: 6 };
  const view = await render(
    <AssetItem isNative asset={native} onPress={jest.fn()} />
  );
  expect(view.getByLabelText('Price loading')).toHaveTextContent('—');
  expect(view.queryByText(formatCurrency(0))).toBeNull();
});

it('shows zero for an empty native holding without a price', async () => {
  const native = { assetId: 0, amount: 0n, decimals: 6 };
  const view = await render(
    <AssetItem isNative asset={native} onPress={jest.fn()} />
  );
  expect(view.getByText(formatCurrency(0))).toBeTruthy();
  expect(view.queryByLabelText('Price loading')).toBeNull();
});

jest.mock('@/utils/fetchBuffered');
jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return {
    Image: ({
      source,
      onError,
    }: {
      source: { uri: string };
      onError: () => void;
    }) => <View testID={source.uri} onError={onError} />,
  };
});
let mockNetwork: NetworkId = NetworkId.VOI_MAINNET;
const asset = {
  assetId: 10,
  name: 'Gold Token',
  amount: 2n,
  decimals: 0,
  verificationTier: 'verified' as const,
};

describe('Pera asset metadata', () => {
  beforeEach(() => {
    mockNetwork = NetworkId.ALGORAND_MAINNET;
  });
  afterEach(() => {
    mockNetwork = NetworkId.VOI_MAINNET;
  });

  it('shows the balance badge while loading, then prioritizes details and uses their logo', async () => {
    const logo = 'https://example.com/gold.png';
    let finish!: () => void;
    jest.mocked(fetchBuffered).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              ok: true,
              status: 200,
              statusText: '',
              json: async () => ({
                asset_id: 10,
                verification_tier: 'suspicious',
                logo,
              }),
            });
        })
    );
    const view = await render(<AssetItem asset={asset} onPress={jest.fn()} />);
    expect(view.getByTestId('pera-badge-verified')).toBeTruthy();
    await act(async () => finish());
    expect(view.getByTestId('pera-badge-suspicious')).toBeTruthy();
    expect(view.queryByTestId('pera-badge-verified')).toBeNull();
    const image = view.getByTestId(logo);
    await fireEvent(image, 'error');
    expect(view.queryByTestId(logo)).toBeNull();
    const imageUrl = 'https://example.com/new.png';
    await view.rerender(
      <AssetItem asset={{ ...asset, imageUrl }} onPress={jest.fn()} />
    );
    expect(view.getByTestId(imageUrl)).toBeTruthy();
  });

  it('ignores a late response after switching assets', async () => {
    let finish!: () => void;
    jest
      .mocked(fetchBuffered)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                ok: true,
                status: 200,
                statusText: '',
                json: async () => ({
                  asset_id: 11,
                  verification_tier: 'suspicious',
                }),
              });
          })
      )
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: '',
        json: async () => null,
      });
    const view = await render(
      <AssetItem asset={{ ...asset, assetId: 11 }} onPress={jest.fn()} />
    );
    await view.rerender(
      <AssetItem asset={{ ...asset, assetId: 12 }} onPress={jest.fn()} />
    );
    await act(async () => finish());
    expect(view.getByTestId('pera-badge-verified')).toBeTruthy();
    expect(view.queryByTestId('pera-badge-suspicious')).toBeNull();
  });

  it('skips ARC-200 assets and networks without Pera', async () => {
    const view = await render(
      <AssetItem
        asset={{ ...asset, assetType: 'arc200', assetId: 13 }}
        onPress={jest.fn()}
      />
    );
    expect(view.queryByTestId('pera-badge-verified')).toBeNull();
    mockNetwork = NetworkId.VOI_MAINNET;
    await view.rerender(
      <AssetItem asset={{ ...asset, assetId: 14 }} onPress={jest.fn()} />
    );
    expect(view.queryByTestId('pera-badge-verified')).toBeNull();
    expect(fetchBuffered).not.toHaveBeenCalled();
  });
});
