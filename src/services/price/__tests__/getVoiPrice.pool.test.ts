import priceService from '@/services/price';
import fixture from './fixtures/markets-voi.json';

const pool = fixture.marketData.find(
  (row) => row.base_token_id === 390001 && row.quote_token_id === 395614
)!;
const withoutPool = fixture.marketData.filter((row) => row !== pool);

function respond(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: async () => JSON.stringify(body),
  };
}

describe('VOI USD price from the Humble wVOI/aUSDC pool', () => {
  let fetchMock: jest.SpyInstance;
  let now: number;

  beforeEach(() => {
    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock = jest.spyOn(global, 'fetch');
    priceService.clearCache();
    priceService.updateConfig({ retryAttempts: 1, cacheDuration: 1000 });
  });

  afterEach(() => jest.restoreAllMocks());

  it('returns the aUSDC row price instead of the aggregate or voiUsd', async () => {
    fetchMock.mockResolvedValue(respond(fixture));
    await expect(priceService.getVoiPrice()).resolves.toBe(pool.price);
  });

  it('ignores a different wVOI/aUSDC pool before the configured pool', async () => {
    fetchMock.mockResolvedValue(
      respond({
        marketData: [{ ...pool, trading_pair_id: 999999, price: 123 }, pool],
      })
    );
    await expect(priceService.getVoiPrice()).resolves.toBe(pool.price);
  });

  it('accepts case-insensitive exchange and network without aggregates', async () => {
    fetchMock.mockResolvedValue(
      respond({ marketData: [{ ...pool, exchange: 'HUMBLE', network: 'vOI' }] })
    );
    await expect(priceService.getVoiPrice()).resolves.toBe(pool.price);
  });

  it.each<[string, unknown]>([
    ['missing row', withoutPool],
    ...[0, -1, NaN, Infinity, '0.5', null].map<[string, unknown]>((price) => [
      `invalid price ${String(price)}`,
      [...withoutPool, { ...pool, price }],
    ]),
    ...[
      { exchange: 'other' },
      { network: 'Algorand' },
      { base_token_id: 0 },
      { quote_token_id: 302190 },
    ].map<[string, unknown]>((mismatch) => [
      `wrong pool ${JSON.stringify(mismatch)}`,
      [...withoutPool, { ...pool, ...mismatch }],
    ]),
  ])('returns zero with no cache and %s', async (_name, marketData) => {
    // JSON encodes non-finite numbers as null, also an invalid pool price.
    fetchMock.mockResolvedValue(respond({ ...fixture, marketData }));
    await expect(priceService.getVoiPrice()).resolves.toBe(0);
  });

  it('retains the stale good price when the next response lacks the pool', async () => {
    fetchMock.mockResolvedValueOnce(respond(fixture));
    await priceService.getVoiPrice();
    now += 1001;
    fetchMock.mockResolvedValueOnce(
      respond({ ...fixture, marketData: withoutPool })
    );
    await expect(priceService.getVoiPrice()).resolves.toBe(pool.price);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
