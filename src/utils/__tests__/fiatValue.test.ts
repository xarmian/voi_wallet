import { fiatValueOfAsset, fiatValueOfBalance } from '../fiatValue';

const cfg = {
  nativeDecimals: 6,
  capabilities: { pricing: { provider: 'vestige' as const, apiUrl: '' } },
};
// A test or custom network: nothing on it has a fiat value.
const unpricedNetwork = { nativeDecimals: 6, capabilities: {} };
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

it('counts an unpriced native amount as 0 on a network without pricing', () => {
  expect(fiatValueOfBalance(balance, unpricedNetwork)).toBe(0);
  expect(fiatValueOfBalance({ ...balance, amount: 1n }, unpricedNetwork)).toBe(
    0
  );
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
    { assetId: 3, amount: 7, decimals: 0, usdValue: '0' },
    { assetId: 4, amount: 7, decimals: 0, usdValue: '-1' },
  ];
  expect(fiatValueOfBalance({ ...balance, nativePrice: 3, assets }, cfg)).toBe(
    6
  );
});

describe('fiatValueOfAsset', () => {
  it.each([50_000, 50_000n])('multiplies amount %p by its price', (amount) => {
    expect(
      fiatValueOfAsset({ amount, decimals: 2, usdValue: '0.02' })
    ).toBeCloseTo(10);
  });

  it.each([undefined, '', '0', '-1', 'invalid', 'Infinity'])(
    'does not know the value at price %p',
    (usdValue) => {
      expect(
        fiatValueOfAsset({ amount: 5n, decimals: 0, usdValue })
      ).toBeNull();
      expect(
        fiatValueOfAsset({ amount: 0n, decimals: 0, usdValue })
      ).toBeNull();
    }
  );

  it.each([0, 0n])('values a priced zero amount (%p) at 0', (amount) => {
    expect(fiatValueOfAsset({ amount, decimals: 6, usdValue: '2' })).toBe(0);
  });

  it('values a large holding of a very cheap token', () => {
    expect(
      fiatValueOfAsset({
        amount: 1_000_000_000_000_000n,
        decimals: 6,
        usdValue: '1e-7',
      })
    ).toBeCloseTo(100);
  });
});
