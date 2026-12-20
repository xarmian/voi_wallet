import algosdk from 'algosdk';
import { DEFAULT_NETWORK_ID } from '@/services/network/config';
import { VoiPriceService, VoiPriceError } from '@/services/price';
import { MimirApiService, MimirApiError } from '@/services/mimir';
import { NetworkService } from '@/services/network';
import { fetchMetadataDocument } from '@/services/asaNft/fetchDocument';
import { NFTService } from '@/services/nft';
import { NFT_ERROR_MESSAGES } from '@/constants/nft';

// TASK-440 #9 wiring: the three audit-named services must reach the body
// deadline through their real entry points, not just via the helper. Each
// fetch returns headers at once and then a body that never arrives; before
// the fix every one of these calls hung forever.

const ADDRESS = 'A'.repeat(58);

const stalledBody = () =>
  Promise.resolve({
    ok: true,
    headers: { get: () => null },
    status: 200,
    statusText: 'OK',
    // Both body readers stall, so the test measures the deadline, not which
    // reader a given implementation happens to call.
    text: () => new Promise<string>(() => {}),
    json: () => new Promise<unknown>(() => {}),
  });

describe('HTTP deadlines cover the response body (TASK-440 #9)', () => {
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock = jest.fn(stalledBody);
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    (global as unknown as { fetch: unknown }).fetch = realFetch;
  });

  // Every retry attempt times out, then backs off; this covers the full ladder
  // (3 x 10 s deadlines + 1 s + 2 s backoff) with room to spare.
  const LADDER_MS = 60_000;
  it('IPFS metadata fetch rejects instead of hanging', async () => {
    const assertion = expect(
      fetchMetadataDocument('https://ipfs.io/ipfs/example')
    ).rejects.toMatchObject({ name: 'AbortError' });
    await jest.advanceTimersByTimeAsync(10000);
    await assertion;
  });
  it('the ARC-69 indexer lookup rejects instead of hanging', async () => {
    const assertion = expect(
      NetworkService.getInstance('algorand-mainnet').getAssetConfigTransactions(
        2004
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    await jest.advanceTimersByTimeAsync(15000);
    await assertion;
  });
  it('the ARC-69 manager lookup rejects when the response body stalls', async () => {
    const manager = algosdk.encodeAddress(new Uint8Array(32).fill(7));
    const assertion = expect(
      NetworkService.getInstance(
        DEFAULT_NETWORK_ID
      ).getManagerAssetConfigTransactions(manager, 2004)
    ).rejects.toMatchObject({ name: 'AbortError' });
    await jest.advanceTimersByTimeAsync(15000);
    await assertion;
  });
  it('rejects an invalid manager before requesting transactions', async () => {
    await expect(
      NetworkService.getInstance(
        DEFAULT_NETWORK_ID
      ).getManagerAssetConfigTransactions(ADDRESS, 2004)
    ).rejects.toThrow('Invalid manager address');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('maps asset configuration pages and encodes their cursor', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      text: async () =>
        JSON.stringify({
          'next-token': 'n1',
          transactions: [
            { 'confirmed-round': 20, 'intra-round-offset': 3, note: 'e30=' },
          ],
        }),
    });
    expect(
      await NetworkService.getInstance(
        'algorand-mainnet'
      ).getAssetConfigTransactions(2004, 'a+b=')
    ).toEqual({
      nextToken: 'n1',
      transactions: [{ round: 20, intraRoundOffset: 3, note: 'e30=' }],
    });
    expect(fetchMock.mock.calls[0][0]).toContain(
      '/v2/assets/2004/transactions?tx-type=acfg&limit=50&next=a%2Bb%3D'
    );
  });

  it('VoiPriceService.getVoiMarketData rejects instead of hanging', async () => {
    const result = VoiPriceService.getInstance().getVoiMarketData();
    const assertion = expect(result).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    await jest.advanceTimersByTimeAsync(LADDER_MS);
    await assertion;
    await expect(result).rejects.toBeInstanceOf(VoiPriceError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('MimirApiService.getAccountAssets rejects instead of hanging', async () => {
    const result =
      MimirApiService.forNetwork(DEFAULT_NETWORK_ID)!.getAccountAssets(ADDRESS);
    const assertion = expect(result).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    await jest.advanceTimersByTimeAsync(LADDER_MS);
    await assertion;
    await expect(result).rejects.toBeInstanceOf(MimirApiError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('NFTService.fetchUserNFTs rejects with the timeout message instead of hanging', async () => {
    const result = NFTService.fetchUserNFTs(ADDRESS, 'voi-mainnet');
    const assertion = expect(result).rejects.toThrow(
      NFT_ERROR_MESSAGES.NETWORK_TIMEOUT
    );
    await jest.advanceTimersByTimeAsync(LADDER_MS);
    await assertion;
  });

  // Codex bug-hunter: a known HTTP failure whose body stalls must surface its
  // status at once, not become a transport timeout that runs the retry ladder.
  it('MimirApiService keeps a 429 status when the error body stalls (no retries)', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        text: () => new Promise<string>(() => {}),
        json: () => new Promise<unknown>(() => {}),
      })
    );

    const result =
      MimirApiService.forNetwork(DEFAULT_NETWORK_ID)!.getAccountAssets(ADDRESS);
    const assertion = expect(result).rejects.toMatchObject({ status: 429 });
    await jest.advanceTimersByTimeAsync(LADDER_MS);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
