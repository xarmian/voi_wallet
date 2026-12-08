/**
 * Send's asset selector. With one option it is a single card; with more it is
 * a row showing the selected token (whatever opened Send) that opens a
 * searchable picker. The chip names the asset's network by its short name
 * ("Voi", "Algorand"), with the TESTNET mark on a test network. It never names
 * the native token, so a USDC row on Algorand doesn't read "ALGO".
 */
import React from 'react';
import { fireEvent, render, within } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import { formatAssetBalance } from '@/utils/bigint';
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
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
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

it('the selected row names the network, not the native token', async () => {
  const view = await render(
    <NetworkAssetSelector
      tokenName="Network Tokens"
      options={[
        native(NetworkId.ALGORAND_MAINNET, 'ALGO'),
        { ...native(NetworkId.ALGORAND_MAINNET, 'USDC'), assetId: 31566704 },
      ]}
      selectedAssetId={31566704}
      selectedNetworkId={NetworkId.ALGORAND_MAINNET}
      onSelect={jest.fn()}
    />
  );
  const row = view.getByLabelText(/change token/);
  expect(within(row).getByText('Algorand')).toBeTruthy();
  // The USDC row has no "ALGO", and the picker is closed.
  expect(view.queryByText('ALGO')).toBeNull();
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
  await single.unmount();

  const row = await render(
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
  expect(row.getAllByText('Algorand')).toHaveLength(1);
  expect(row.getAllByText('TESTNET')).toHaveLength(1);
});

describe('the selected row and the picker', () => {
  const VOI = NetworkId.VOI_MAINNET;
  const LONG_NAME =
    'A Remarkably Long Token Name That Cannot Possibly Fit On One Line';
  // Twenty tokens; the 15th is USDC, the 20th has a very long name.
  const options = Array.from({ length: 20 }, (_, i) => {
    const n = i + 1;
    if (n === 1) return { ...native(VOI, 'VOI'), balance: 5_000_000n };
    if (n === 15)
      return {
        networkId: VOI,
        assetId: 31566704,
        balance: 12_340_000n,
        decimals: 6,
        symbol: 'USDC',
        name: 'USD Coin',
      };
    if (n === 20)
      return {
        networkId: VOI,
        assetId: 4242,
        balance: 1n,
        decimals: 0,
        symbol: 'LONG',
        name: LONG_NAME,
      };
    return {
      networkId: VOI,
      assetId: 1000 + n,
      balance: BigInt(n),
      decimals: 0,
      symbol: `T${n}`,
      name: `Token ${n}`,
    };
  });

  const SEARCH = 'Search by symbol, name or ID';

  const renderSelector = (
    props: Partial<React.ComponentProps<typeof NetworkAssetSelector>> = {}
  ) =>
    render(
      <NetworkAssetSelector
        tokenName="Network Tokens"
        options={options}
        selectedAssetId={31566704}
        selectedNetworkId={VOI}
        onSelect={jest.fn()}
        {...props}
      />
    );

  const openPicker = async (view: Awaited<ReturnType<typeof render>>) => {
    await fireEvent.press(view.getByLabelText(/change token/));
    return view.getByPlaceholderText(SEARCH);
  };

  it('shows a preselected token far down the list', async () => {
    const view = await renderSelector();
    const row = view.getByLabelText('USDC, USD Coin, change token');
    expect(within(row).getByText('USDC')).toBeTruthy();
    expect(within(row).getByText('USD Coin')).toBeTruthy();
    expect(within(row).getByText('12.34')).toBeTruthy();
    // Only the selection: the other tokens are in the closed picker.
    expect(view.queryByText('VOI')).toBeNull();
    expect(view.queryByText('T2')).toBeNull();
  });

  it('lists the tokens in their order and marks the selected one', async () => {
    const view = await renderSelector({ selectedAssetId: 0 });
    await openPicker(view);
    const rows = view.getAllByRole('radio');
    expect(rows[0]).toHaveAccessibleName(/^VOI/);
    expect(rows[1]).toHaveAccessibleName(/^T2, Token 2/);
    expect(rows[2]).toHaveAccessibleName(/^T3, Token 3/);
    expect(rows[0].props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true })
    );
    expect(rows[1].props.accessibilityState).toEqual(
      expect.objectContaining({ checked: false })
    );
  });

  it.each([
    ['symbol', 'usdc'],
    ['name', 'usd COIN'],
    ['asset id', '315667'],
  ])('finds a token by its %s, case-insensitive', async (_what, query) => {
    const view = await renderSelector({ selectedAssetId: 0 });
    const search = await openPicker(view);
    await fireEvent.changeText(search, query);
    const rows = view.getAllByRole('radio');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveAccessibleName(/^USDC, USD Coin/);
  });

  it('choosing a token selects it with the same arguments and closes the picker', async () => {
    const onSelect = jest.fn();
    const view = await renderSelector({ onSelect });
    const search = await openPicker(view);
    await fireEvent.changeText(search, 'token 3');
    const [row] = view.getAllByRole('radio');
    expect(row).toHaveAccessibleName(/^T3, Token 3/);
    await fireEvent.press(row);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(VOI, 1003);
    expect(view.queryByPlaceholderText(SEARCH)).toBeNull();
  });

  it('says so when no token matches', async () => {
    const view = await renderSelector();
    const search = await openPicker(view);
    await fireEvent.changeText(search, 'zzz-nothing');
    expect(view.getByText('No tokens match')).toBeTruthy();
    expect(view.queryAllByRole('radio')).toHaveLength(0);
  });

  it('truncates a long name to one line, in the row and the picker', async () => {
    const view = await renderSelector({ selectedAssetId: 4242 });
    const inRow = within(view.getByLabelText(/change token/)).getByText(
      LONG_NAME
    );
    expect(inRow.props.numberOfLines).toBe(1);
    const search = await openPicker(view);
    await fireEvent.changeText(search, 'long');
    const [pickerRow] = view.getAllByRole('radio');
    expect(within(pickerRow).getByText(LONG_NAME).props.numberOfLines).toBe(1);
  });

  it('does not open while disabled', async () => {
    const view = await renderSelector({ disabled: true });
    await fireEvent.press(view.getByLabelText(/change token/));
    expect(view.queryByPlaceholderText(SEARCH)).toBeNull();
  });
});

describe('a large balance', () => {
  const VOI = NetworkId.VOI_MAINNET;
  const NAME = 'Aramid Bridged Token';
  const big = {
    networkId: VOI,
    assetId: 777,
    balance: 95_588_985_447_012n,
    decimals: 2,
    symbol: 'ARAMID',
    name: NAME,
  };
  const options = [
    { ...native(VOI, 'VOI'), balance: 9_999_985_101_720_000n },
    big,
  ];
  const BALANCE = formatAssetBalance(big.balance, big.decimals);

  // The balance is never cut with an ellipsis: it sits on the symbol's line
  // and scales down when it alone would overflow; the name has its own line.
  const expectTwoLineRow = (row: Parameters<typeof within>[0]) => {
    const balance = within(row).getByText(BALANCE);
    expect(balance.props.numberOfLines).toBe(1);
    expect(balance.props.adjustsFontSizeToFit).toBe(true);
    expect(balance.props.minimumFontScale).toBe(0.6);
    expect(balance.props.ellipsizeMode).toBeUndefined();

    const symbol = within(row).getByText(big.symbol);
    expect(symbol.parent).toBeTruthy();
    expect(within(symbol.parent!).getByText(BALANCE)).toBe(balance);

    const name = within(row).getByText(NAME);
    expect(name).not.toBe(balance);
    expect(name.props.numberOfLines).toBe(1);
    expect(name.props.ellipsizeMode).toBe('tail');
    expect(name.parent).toBeTruthy();
    expect(within(name.parent!).queryByText(BALANCE)).toBeNull();
  };

  it('shows it in full on the symbol line of the selected row', async () => {
    const view = await render(
      <NetworkAssetSelector
        tokenName="Network Tokens"
        options={options}
        selectedAssetId={777}
        selectedNetworkId={VOI}
        onSelect={jest.fn()}
      />
    );
    expectTwoLineRow(view.getByLabelText(/change token/));
  });

  it('shows it in full on the symbol line of a picker row', async () => {
    const view = await render(
      <NetworkAssetSelector
        tokenName="Network Tokens"
        options={options}
        selectedAssetId={0}
        selectedNetworkId={VOI}
        onSelect={jest.fn()}
      />
    );
    await fireEvent.press(view.getByLabelText(/change token/));
    const rows = view.getAllByRole('radio');
    expect(rows).toHaveLength(2);
    expectTwoLineRow(rows[1]);
  });
});
