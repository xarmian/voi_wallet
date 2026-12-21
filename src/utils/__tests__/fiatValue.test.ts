import { fiatValueOfBalance } from '../fiatValue';

const cfg = { nativeDecimals: 6 };
const balance = { amount: 2_000_000, assets: [] };

it.each([undefined, 0, -1, NaN, Infinity])(
  'returns null for a positive native amount at price %s',
  (nativePrice) => {
    expect(fiatValueOfBalance({ ...balance, nativePrice }, cfg)).toBeNull();
  }
);

it('returns null for a positive bigint without a price', () => {
  expect(fiatValueOfBalance({ ...balance, amount: 1n }, cfg)).toBeNull();
});

it.each([0, 0n])(
  'knows a zero native amount (%p) without a price',
  (amount) => {
    expect(fiatValueOfBalance({ ...balance, amount }, cfg)).toBe(0);
  }
);

it('sums priced native and asset balances', () => {
  const assets = [{ assetId: 1, amount: 250n, decimals: 2, usdValue: '4' }];
  expect(fiatValueOfBalance({ ...balance, nativePrice: 3, assets }, cfg)).toBe(
    16
  );
});

it('ignores assets without usable unit prices', () => {
  const assets = [
    { assetId: 1, amount: 12n, decimals: 0 },
    { assetId: 2, amount: 7, decimals: 0, usdValue: 'invalid' },
  ];
  expect(fiatValueOfBalance({ ...balance, nativePrice: 3, assets }, cfg)).toBe(
    6
  );
});
