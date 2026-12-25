/**
 * Send's asset selector. With one option it is a single card; with more it is
 * a row showing the selected token (whatever opened Send) that opens a
 * searchable picker. The chip names the asset's network by its short name
 * ("Voi", "Algorand"), with the TESTNET mark on a test network. It never names
 * the native token, so a USDC row on Algorand doesn't read "ALGO".
 */
import React from 'react';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import { __resetPeraAssetMetadataForTests } from '@/services/assetMetadata/pera';
import { formatAssetBalance } from '@/utils/bigint';
import { fetchBuffered } from '@/utils/fetchBuffered';
import NetworkAssetSelector from '../NetworkAssetSelector';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => {
  const { View } = require('react-native');
  return {
    Ionicons: ({ name }: { name: string }) => <View testID={`icon-${name}`} />,
  };
});
jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return {
    Image: ({
      source,
      onError,
    }: {
      source: { uri?: string };
      onError?: () => void;
    }) => <View testID={source.uri} onError={onError} />,
  };
});
jest.mock('@/utils/fetchBuffered');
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

const logoOf = (assetId: number) => `https://example.com/logo-${assetId}.png`;

beforeEach(() => {
  __resetPeraAssetMetadataForTests();
  // Pera answers for any asset id, with a logo of its own per asset.
  jest.mocked(fetchBuffered).mockImplementation(async (url) => {
    const assetId = Number(/\/assets\/(\d+)\/$/.exec(String(url))?.[1]);
    return {
      ok: true,
      status: 200,
      statusText: '',
      json: async () => ({
        asset_id: assetId,
        verification_tier: 'verified',
        logo: logoOf(assetId),
      }),
    };
  });
});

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

  it('a single token that is not the selected one can be chosen, and is not shown as the selection', async () => {
    const onSelect = jest.fn();
    const view = await renderSelector({ options: [options[0]], onSelect });
    expect(view.queryByText('VOI')).toBeNull();
    expect(view.getByText('Choose a token')).toBeTruthy();
    await openPicker(view);
    await fireEvent.press(view.getByRole('radio'));
    expect(onSelect).toHaveBeenCalledWith(VOI, 0);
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

describe('token images', () => {
  const ALGO = NetworkId.ALGORAND_MAINNET;
  const VOI = NetworkId.VOI_MAINNET;
  const PLACEHOLDER = 'icon-disc';
  const token = (assetId: number, networkId: NetworkId = ALGO) => ({
    ...native(networkId, `T${assetId}`),
    assetId,
  });
  type Props = Partial<React.ComponentProps<typeof NetworkAssetSelector>>;
  const selector = (props: Props) => (
    <NetworkAssetSelector
      tokenName="Network Tokens"
      options={[]}
      onSelect={jest.fn()}
      {...props}
    />
  );
  const renderSelector = async (props: Props) => {
    const view = await render(selector(props));
    await act(async () => {});
    return view;
  };

  it("shows Pera's logo on the selected card and the picker rows", async () => {
    const view = await renderSelector({
      options: [native(ALGO, 'ALGO'), token(11), token(12)],
      selectedAssetId: 11,
      selectedNetworkId: ALGO,
    });
    const card = view.getByLabelText(/change token/);
    expect(within(card).getByTestId(logoOf(11))).toBeTruthy();
    expect(within(card).queryByTestId(PLACEHOLDER)).toBeNull();

    await fireEvent.press(card);
    await act(async () => {});
    const rows = view.getAllByRole('radio');
    expect(within(rows[1]).getByTestId(logoOf(11))).toBeTruthy();
    expect(within(rows[2]).getByTestId(logoOf(12))).toBeTruthy();
    // The native row has the network's image, and is not looked up.
    expect(within(rows[0]).queryByTestId(PLACEHOLDER)).toBeNull();
    expect(
      jest.mocked(fetchBuffered).mock.calls.map(([url]) => String(url))
    ).toEqual([
      expect.stringMatching(/\/assets\/11\/$/),
      expect.stringMatching(/\/assets\/12\/$/),
    ]);
  });

  it.each([
    ['single-option card', {}],
    [
      'compact chip',
      { compact: true, selectedAssetId: 11, selectedNetworkId: ALGO },
    ],
  ])("shows Pera's logo on the %s", async (_what, props) => {
    const view = await renderSelector({ options: [token(11)], ...props });
    expect(view.getByTestId(logoOf(11))).toBeTruthy();
  });

  it("prefers the option's own image and makes no request", async () => {
    const imageUrl = 'https://example.com/own.png';
    const view = await renderSelector({
      options: [{ ...token(11), imageUrl }],
    });
    expect(view.getByTestId(imageUrl)).toBeTruthy();
    expect(fetchBuffered).not.toHaveBeenCalled();
  });

  it.each([
    ['a Voi token', token(11, VOI)],
    ['an ARC-200 token', { ...token(11), assetType: 'arc200' as const }],
  ])('makes no request for %s without an image', async (_what, option) => {
    const view = await renderSelector({ options: [option] });
    expect(view.getByTestId(PLACEHOLDER)).toBeTruthy();
    expect(fetchBuffered).not.toHaveBeenCalled();
  });

  it('makes no request for the native token', async () => {
    const view = await renderSelector({ options: [native(ALGO, 'ALGO')] });
    expect(view.queryByTestId(PLACEHOLDER)).toBeNull();
    expect(fetchBuffered).not.toHaveBeenCalled();
  });

  it('shows the placeholder when the logo fails to load, until the URL changes', async () => {
    const view = await renderSelector({ options: [token(11)] });
    await fireEvent(view.getByTestId(logoOf(11)), 'error');
    expect(view.queryByTestId(logoOf(11))).toBeNull();
    expect(view.getByTestId(PLACEHOLDER)).toBeTruthy();

    const imageUrl = 'https://example.com/new.png';
    await view.rerender(selector({ options: [{ ...token(11), imageUrl }] }));
    expect(view.getByTestId(imageUrl)).toBeTruthy();
    expect(view.queryByTestId(PLACEHOLDER)).toBeNull();
  });
});
