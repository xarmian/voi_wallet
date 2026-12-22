// The two reads a send is checked against: what the sender holds, and whether
// the recipient opted in. Each is one algod request with no asset details.
import algosdk from 'algosdk';
import { NetworkService } from '../index';
import { NetworkId } from '@/types/network';

const ADDRESS = algosdk.encodeAddress(new Uint8Array(32));
const REQUEST_TIMEOUT_MS = 15_000;
// The first integer a Number can't hold, and the one it rounds to.
const BIG = 9_007_199_254_740_993n;
const ROUNDED = 9_007_199_254_740_992n;

const httpError = (status: number) =>
  Object.assign(new Error(`Received status ${status}`), {
    response: { status },
  });

let service: NetworkService;
let accountRead: jest.Mock;
let holdingRead: jest.Mock;
let accountInformation: jest.Mock;
let accountAssetInformation: jest.Mock;

beforeEach(() => {
  service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
  accountRead = jest.fn(async () => ({
    amount: 5_000_000n,
    minBalance: 300_000n,
    assets: [
      { assetId: 7n, amount: 40n },
      { assetId: 8n, amount: 0n },
      { assetId: ROUNDED, amount: 1n },
    ],
  }));
  holdingRead = jest.fn(async () => ({
    round: 1n,
    assetHolding: { assetId: 7n, amount: 0n, isFrozen: false },
  }));
  accountInformation = jest.fn(() => ({ do: accountRead }));
  accountAssetInformation = jest.fn(() => ({ do: holdingRead }));
  // No other method: asking for asset details would throw.
  (service as any).algodClient = {
    accountInformation,
    accountAssetInformation,
  };
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** Runs `read` against a node that never answers, up to its deadline. */
async function untilTimeout(read: () => Promise<unknown>, request: jest.Mock) {
  jest.useFakeTimers();
  request.mockImplementation(() => new Promise(() => {}));
  const failure = read().catch((error: unknown) => error);
  await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
  const signal: AbortSignal = request.mock.calls[0][1].signal;
  expect(signal.aborted).toBe(false);
  await jest.advanceTimersByTimeAsync(1);
  return { error: await failure, signal };
}

describe('getAccountFunds', () => {
  it('returns the native figures and one asset from a single request', async () => {
    await expect(service.getAccountFunds(ADDRESS, 7)).resolves.toEqual({
      amount: 5_000_000n,
      minBalance: 300_000n,
      assetAmount: 40n,
    });
    expect(accountInformation).toHaveBeenCalledTimes(1);
    expect(accountRead).toHaveBeenCalledTimes(1);
    expect(accountAssetInformation).not.toHaveBeenCalled();
  });

  it('tells an empty holding from an asset the account does not hold', async () => {
    expect((await service.getAccountFunds(ADDRESS, 8)).assetAmount).toBe(0n);
    expect((await service.getAccountFunds(ADDRESS, 9)).assetAmount).toBeNull();
  });

  it('has no asset amount when no asset is asked for', async () => {
    expect((await service.getAccountFunds(ADDRESS)).assetAmount).toBeNull();
  });

  it('reads an account with no asset list as holding none', async () => {
    accountRead.mockResolvedValue({ amount: 0n, minBalance: 100_000n });
    expect((await service.getAccountFunds(ADDRESS, 7)).assetAmount).toBeNull();
  });

  it('does not take an id for the one it rounds to', async () => {
    expect(
      (await service.getAccountFunds(ADDRESS, BIG)).assetAmount
    ).toBeNull();
    accountRead.mockResolvedValue({
      amount: BIG,
      minBalance: 0n,
      assets: [{ assetId: BIG, amount: BIG }],
    });
    await expect(service.getAccountFunds(ADDRESS, BIG)).resolves.toEqual({
      amount: BIG,
      minBalance: 0n,
      assetAmount: BIG,
    });
  });

  it('throws on a failed read and on an invalid address', async () => {
    accountRead.mockRejectedValue(httpError(500));
    await expect(service.getAccountFunds(ADDRESS, 7)).rejects.toThrow('500');
    accountInformation.mockClear();
    await expect(service.getAccountFunds('nope', 7)).rejects.toThrow(
      'Invalid Algorand address'
    );
    expect(accountInformation).not.toHaveBeenCalled();
  });

  it('gives up at the request deadline and aborts the request', async () => {
    const { error, signal } = await untilTimeout(
      () => service.getAccountFunds(ADDRESS, 7),
      accountRead
    );
    expect(String(error)).toContain('timed out');
    expect(signal.aborted).toBe(true);
  });
});

describe('isOptedIn', () => {
  it('is true for a holding, an empty one included', async () => {
    await expect(service.isOptedIn(ADDRESS, 7)).resolves.toBe(true);
    expect(accountAssetInformation).toHaveBeenCalledTimes(1);
    expect(accountAssetInformation).toHaveBeenCalledWith(ADDRESS, 7);
    expect(accountInformation).not.toHaveBeenCalled();
  });

  it('is false for a creator that opted out: only createdAsset comes back', async () => {
    holdingRead.mockResolvedValue({
      round: 1n,
      createdAsset: { decimals: 0, total: 1n },
    });
    await expect(service.isOptedIn(ADDRESS, 7)).resolves.toBe(false);
  });

  it('is false when the node answers 404', async () => {
    holdingRead.mockRejectedValue(httpError(404));
    await expect(service.isOptedIn(ADDRESS, 7)).resolves.toBe(false);
  });

  it.each([429, 500, 503])('throws on status %s', async (status) => {
    holdingRead.mockRejectedValue(httpError(status));
    await expect(service.isOptedIn(ADDRESS, 7)).rejects.toThrow(String(status));
  });

  it('throws when the network fails, and on an invalid address', async () => {
    holdingRead.mockRejectedValue(new TypeError('Network request failed'));
    await expect(service.isOptedIn(ADDRESS, 7)).rejects.toThrow(
      'Network request failed'
    );
    accountAssetInformation.mockClear();
    await expect(service.isOptedIn('nope', 7)).rejects.toThrow(
      'Invalid Algorand address'
    );
    expect(accountAssetInformation).not.toHaveBeenCalled();
  });

  it('gives up at the request deadline and aborts the request', async () => {
    const { error, signal } = await untilTimeout(
      () => service.isOptedIn(ADDRESS, 7),
      holdingRead
    );
    expect(String(error)).toContain('timed out');
    expect(signal.aborted).toBe(true);
  });
});
