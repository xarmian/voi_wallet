import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { SwapQuoteDisplay } from '../SwapQuoteDisplay';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));

const pool = {
  poolId: '1',
  dex: 'dex',
  inputAmount: '100',
  outputAmount: '250',
};
const warning =
  'High price impact. You may lose a significant portion of your funds.';

it('dims the previous quote and shows Updating... only while refreshing', async () => {
  const display = (loading: boolean) => (
    <SwapQuoteDisplay
      inputToken={{ id: 1, name: 'First', symbol: 'ONE', decimals: 2 }}
      outputToken={{ id: 2, name: 'Second', symbol: 'TWO', decimals: 2 }}
      quote={{
        inputAmount: pool.inputAmount,
        outputAmount: pool.outputAmount,
        rate: 2.5,
        minimumOutputAmount: '245',
        priceImpact: 1,
        route: { type: 'direct', pools: [pool], totalPools: 1 },
        networkFee: '1000',
        unsignedTransactions: [],
        provider: 'snowball',
      }}
      loading={loading}
      error={null}
      slippage={2}
      onRefresh={jest.fn()}
      onSlippagePress={jest.fn()}
      onRouteDetailPress={jest.fn()}
    />
  );
  const view = await render(display(true));
  const detailsOpacity = () => {
    const details = view.getByText('Rate').parent!.parent!;
    return StyleSheet.flatten(details.props.style).opacity ?? 1;
  };
  expect(view.getByText('Updating...')).toBeVisible();
  expect(detailsOpacity()).toBeLessThan(1);

  await view.rerender(display(false));
  expect(view.queryByText('Updating...')).toBeNull();
  expect(detailsOpacity()).toBe(1);
});

it.each([
  [0.99, lightTheme.colors.success],
  [1, lightTheme.colors.warning],
  [3, lightTheme.colors.error],
] as const)(
  'keeps quote details and warning thresholds at %s%% impact',
  async (priceImpact, color) => {
    const view = await render(
      <SwapQuoteDisplay
        inputToken={{ id: 1, name: 'First', symbol: 'ONE', decimals: 2 }}
        outputToken={{ id: 2, name: 'Second', symbol: 'TWO', decimals: 2 }}
        quote={{
          inputAmount: pool.inputAmount,
          outputAmount: pool.outputAmount,
          rate: 2.5,
          minimumOutputAmount: '245',
          priceImpact,
          route: { type: 'direct', pools: [pool], totalPools: 1 },
          networkFee: '1000',
          unsignedTransactions: [],
          provider: 'snowball',
        }}
        loading={false}
        error={null}
        slippage={2}
        onRefresh={jest.fn()}
        onSlippagePress={jest.fn()}
        onRouteDetailPress={jest.fn()}
      />
    );
    const impact = view.getByText(`${priceImpact.toFixed(2)}%`);
    expect(impact).toHaveStyle({ color });
    if (priceImpact >= 3) {
      expect(view.getByText(warning)).toHaveStyle({
        color: lightTheme.colors.warning,
        fontSize: lightTheme.typography.body.fontSize,
      });
    } else {
      expect(view.queryByText(warning)).toBeNull();
    }
    for (const value of ['1 ONE = 2.5 TWO', '2.45 TWO', '2%', 'Direct (DEX)']) {
      expect(view.getByText(value)).toBeVisible();
      expect(view.getByText(value)).toHaveStyle({
        fontSize: lightTheme.typography.body.fontSize,
      });
    }
  }
);
