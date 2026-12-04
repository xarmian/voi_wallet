/**
 * Rekey discovery's strict mode: an indexer failure is reported in `errors`
 * instead of reading as "no accounts". Existing callers (no `strict`) keep
 * the old behaviour, where a failure is logged and swallowed.
 */
const mockFetch = jest.fn();
jest.mock('@/utils/fetchBuffered', () => ({
  fetchBuffered: (...args: unknown[]) => mockFetch(...args),
}));
jest.mock('@/services/network', () => {
  const service = {
    getCurrentNetworkId: () => 'voi-mainnet',
    getIndexerClient: () => ({}),
    switchNetwork: jest.fn(),
    getFirstTransaction: jest.fn(async () => null),
  };
  return { NetworkService: { getInstance: () => service } };
});
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    findAccountByAddress: jest.fn(async () => null),
  },
}));

import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';
import { AuthAccountDiscoveryService } from '../index';

const service = AuthAccountDiscoveryService.getInstance();
const AUTH = algosdk.generateAccount().addr.toString();
const REKEYED = algosdk.generateAccount().addr.toString();

function ok(accounts: unknown[]) {
  return { ok: true, status: 200, json: async () => ({ accounts }) };
}
const failing = {
  ok: false,
  status: 503,
  statusText: 'down',
  json: async () => ({}),
};

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const request = (strict?: boolean) => ({
  ledgerAddresses: [AUTH],
  networks: [NetworkId.VOI_MAINNET, NetworkId.ALGORAND_MAINNET],
  includeExisting: true,
  ...(strict === undefined ? {} : { strict }),
});

describe('discoverAuthAccounts', () => {
  it('without strict, an indexer failure is swallowed (unchanged)', async () => {
    mockFetch.mockResolvedValue(failing);
    const result = await service.discoverAuthAccounts(request());
    expect(result.authAccounts).toEqual([]);
    expect(result.errors).toBeUndefined();
  });

  it('with strict, an indexer failure is reported for that network', async () => {
    mockFetch.mockImplementation(async (url: string) =>
      url.includes('4160.nodely')
        ? failing
        : ok([{ address: REKEYED, amount: 1 }])
    );
    const result = await service.discoverAuthAccounts(request(true));
    expect(result.errors).toEqual([
      expect.objectContaining({
        networkId: NetworkId.ALGORAND_MAINNET,
        ledgerAddress: AUTH,
        code: 'NETWORK_SEARCH_FAILED',
      }),
    ]);
    expect(result.authAccounts.map((a) => a.address)).toEqual([REKEYED]);
  });

  it('with strict, a thrown request is reported too', async () => {
    mockFetch.mockRejectedValue(new Error('offline'));
    const result = await service.discoverAuthAccounts(request(true));
    expect(result.errors).toHaveLength(2);
  });

  it('with strict and no failure, there are no errors', async () => {
    mockFetch.mockResolvedValue(ok([]));
    const result = await service.discoverAuthAccounts(request(true));
    expect(result.errors).toBeUndefined();
  });
});

describe('a malformed indexer body', () => {
  const body = (data: unknown) => ({
    ok: true,
    status: 200,
    json: async () => data,
  });

  it.each([
    ['no accounts field', {}],
    ['accounts is not an array', { accounts: { address: 'x' } }],
  ])('with strict, %s is a failed search', async (_name, data) => {
    mockFetch.mockResolvedValue(body(data));
    const result = await service.discoverAuthAccounts(request(true));
    expect(result.errors).toHaveLength(2);
    expect(result.authAccounts).toEqual([]);
  });

  it('with strict, a row that does not parse is a failed search', async () => {
    mockFetch.mockResolvedValue(
      ok([{ address: REKEYED, amount: 1 }, { address: 'not-an-address' }])
    );
    const result = await service.discoverAuthAccounts(request(true));
    expect(result.errors).toHaveLength(2);
    expect(result.authAccounts).toEqual([]);
  });

  it('without strict, both are skipped as before', async () => {
    mockFetch.mockResolvedValueOnce(body({}));
    mockFetch.mockResolvedValue(
      ok([{ address: REKEYED, amount: 1 }, { address: 'not-an-address' }])
    );
    const result = await service.discoverAuthAccounts(request());
    expect(result.errors).toBeUndefined();
    expect(result.authAccounts.map((a) => a.address)).toEqual([REKEYED]);
  });
});
