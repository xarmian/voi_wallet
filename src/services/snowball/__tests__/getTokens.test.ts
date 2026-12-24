// networkStore, which services/swap imports for provider selection, needs it.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/utils/fetchBuffered');

import { fetchBuffered } from '@/utils/fetchBuffered';
import { SwapService } from '@/services/swap';
import { NetworkId } from '@/types/network';
import service from '..';

const answer = (status: number, body: unknown) => ({
  ok: status === 200,
  status,
  statusText: '',
  json: async () => body,
});
const TOKENS = [
  { id: '0', symbol: 'VOI', name: 'Voi', decimals: 6 },
  { id: 302190, symbol: 'aUSDC', name: 'Aramid USDC', decimals: 6 },
];
const answerTokens = () =>
  jest.mocked(fetchBuffered).mockResolvedValue(answer(200, { tokens: TOKENS }));
// A 4xx, which the service does not try again.
const failTokens = () =>
  jest
    .mocked(fetchBuffered)
    .mockResolvedValue(answer(429, { error: 'Too many requests' }));
const failure = {
  name: 'SnowballApiError',
  message: 'Too many requests',
  statusCode: 429,
};

let consoleError: jest.SpyInstance;
beforeEach(() => {
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  service.clearCache();
});
afterEach(() => {
  consoleError.mockRestore();
  jest.useRealTimers();
});

describe('getTokens', () => {
  it('rejects with the original error when nothing is cached', async () => {
    failTokens();
    await expect(service.getTokens()).rejects.toMatchObject(failure);
  });

  it('rejects when the network stays down through every attempt', async () => {
    jest.useFakeTimers();
    jest
      .mocked(fetchBuffered)
      .mockRejectedValue(new TypeError('Network request failed'));
    const result = expect(service.getTokens()).rejects.toThrow(
      'Network request failed'
    );
    await jest.runAllTimersAsync();
    await result;
    expect(fetchBuffered).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['is not a list', { tokens: 'none' }],
    ['is missing', {}],
  ])('rejects when the token list %s', async (_name, body) => {
    jest.mocked(fetchBuffered).mockResolvedValue(answer(200, body));
    await expect(service.getTokens()).rejects.toMatchObject({
      name: 'SnowballApiError',
    });
  });

  it.each([
    ['fails', () => failTokens()],
    [
      'is malformed',
      () => jest.mocked(fetchBuffered).mockResolvedValue(answer(200, {})),
    ],
  ])('answers the cached list when a refresh %s', async (_name, breakApi) => {
    answerTokens();
    const cached = await service.getTokens();
    expect(cached.map((t) => t.id)).toEqual([0, 302190]);
    breakApi();

    await expect(service.getTokens(true)).resolves.toBe(cached);

    // The same once the cache has expired.
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 3600 * 1000);
    await expect(service.getTokens()).resolves.toBe(cached);
    clock.mockRestore();
    expect(fetchBuffered).toHaveBeenCalledTimes(3);
  });

  it('answers a list that is really empty', async () => {
    jest.mocked(fetchBuffered).mockResolvedValue(answer(200, { tokens: [] }));
    await expect(service.getTokens()).resolves.toEqual([]);
  });

  it('passes a rejection on through the swap provider', async () => {
    failTokens();
    await expect(
      SwapService.getProvider(NetworkId.VOI_MAINNET).getTokens()
    ).rejects.toMatchObject(failure);
  });
});

it('answers lookups without an error when the list cannot be loaded', async () => {
  failTokens();
  await expect(service.isTokenSwappable(0)).resolves.toBe(false);
  await expect(service.getTokenById(0)).resolves.toBeUndefined();
  await expect(service.searchTokens('VOI')).resolves.toEqual([]);
});
