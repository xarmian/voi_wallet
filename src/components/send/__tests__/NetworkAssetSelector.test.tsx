/**
 * Send's asset card marks the asset with its network's native token symbol:
 * VOI on Voi and ALGO on Algorand, not the network's name.
 */
import React from 'react';
import { render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import NetworkAssetSelector from '../NetworkAssetSelector';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/common/BlurredContainer', () => {
  const { View } = require('react-native');
  return { BlurredContainer: View };
});
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) }),
}));

const native = (networkId: NetworkId, symbol: string) => ({
  networkId,
  assetId: 0,
  balance: 0n,
  decimals: 6,
  symbol,
  name: symbol,
});

it.each([
  [NetworkId.VOI_MAINNET, 'VOI'],
  [NetworkId.ALGORAND_MAINNET, 'ALGO'],
])('the single card on %s reads %s', async (networkId, symbol) => {
  const view = await render(
    <NetworkAssetSelector
      tokenName="Network Tokens"
      options={[native(networkId, symbol)]}
      onSelect={jest.fn()}
    />
  );
  // Name, symbol row and chip: the chip is the third.
  expect(view.getAllByText(symbol)).toHaveLength(3);
  expect(view.queryByText('Algorand')).toBeNull();
  expect(view.queryByText('Voi')).toBeNull();
});

it('the option cards mark each asset with its native token symbol', async () => {
  const view = await render(
    <NetworkAssetSelector
      tokenName="Network Tokens"
      options={[
        native(NetworkId.ALGORAND_MAINNET, 'ALGO'),
        { ...native(NetworkId.ALGORAND_MAINNET, 'USDC'), assetId: 31566704 },
      ]}
      selectedAssetId={0}
      selectedNetworkId={NetworkId.ALGORAND_MAINNET}
      onSelect={jest.fn()}
    />
  );
  expect(view.queryByText('Algorand')).toBeNull();
  expect(view.getAllByText('ALGO').length).toBeGreaterThanOrEqual(2);
});
