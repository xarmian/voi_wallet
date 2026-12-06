/**
 * Send's asset card chip names the asset's network by its short name ("Voi",
 * "Algorand"), with the TESTNET mark on a test network. It never names the
 * native token, so a USDC card on Algorand doesn't read "ALGO".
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
  [NetworkId.VOI_MAINNET, 'VOI', 'Voi'],
  [NetworkId.ALGORAND_MAINNET, 'ALGO', 'Algorand'],
])(
  'the single card on %s names the network',
  async (networkId, symbol, short) => {
    const view = await render(
      <NetworkAssetSelector
        tokenName="Network Tokens"
        options={[native(networkId, symbol)]}
        onSelect={jest.fn()}
      />
    );
    expect(view.getByText(short)).toBeTruthy();
    // Name and symbol row only: the chip doesn't repeat the token.
    expect(view.getAllByText(symbol)).toHaveLength(2);
    expect(view.queryByText('TESTNET')).toBeNull();
  }
);

it('the option cards name the network, not the native token', async () => {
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
  // One chip per card.
  expect(view.getAllByText('Algorand')).toHaveLength(2);
  // ALGO only as the ALGO card's name; the USDC card has no "ALGO".
  expect(view.getAllByText('ALGO')).toHaveLength(1);
  expect(view.queryByText('TESTNET')).toBeNull();
});

it("a test network's chip carries the TESTNET mark", async () => {
  const single = await render(
    <NetworkAssetSelector
      tokenName="Network Tokens"
      options={[native('algorand-testnet', 'ALGO')]}
      onSelect={jest.fn()}
    />
  );
  expect(single.getByText('Algorand')).toBeTruthy();
  expect(single.getByText('TESTNET')).toBeTruthy();
  single.unmount();

  const cards = await render(
    <NetworkAssetSelector
      tokenName="Network Tokens"
      options={[
        native('algorand-testnet', 'ALGO'),
        { ...native('algorand-testnet', 'USDC'), assetId: 10458941 },
      ]}
      selectedAssetId={0}
      selectedNetworkId="algorand-testnet"
      onSelect={jest.fn()}
    />
  );
  expect(cards.getAllByText('Algorand')).toHaveLength(2);
  expect(cards.getAllByText('TESTNET')).toHaveLength(2);
});
