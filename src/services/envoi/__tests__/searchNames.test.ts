import { DEFAULT_NETWORK_ID } from '@/services/network/config';
/**
 * searchNames rejects when the search fails, so a caller can tell that from a
 * search with no match, which resolves to an empty list.
 */
import algosdk from 'algosdk';

let mockOffline = false;
jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => mockOffline,
}));

import { EnvoiService } from '@/services/envoi';

const envoi = EnvoiService.forNetwork(DEFAULT_NETWORK_ID)!;
const globals = global as unknown as { fetch: unknown };
const originalFetch = globals.fetch;
const fetchMock = jest.fn();

const respond = (status: number, body: string) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: `status ${status}`,
  text: async () => body,
});

beforeEach(() => {
  mockOffline = false;
  fetchMock.mockReset();
  globals.fetch = fetchMock;
  const config = (envoi as unknown as { config: Record<string, number> })
    .config;
  config.retryDelay = 0;
  config.timeout = 50;
});

afterEach(() => {
  globals.fetch = originalFetch;
});

describe('EnvoiService.searchNames', () => {
  it('rejects while offline, without a request', async () => {
    mockOffline = true;
    await expect(envoi.searchNames('alice')).rejects.toThrow('Offline');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects on a network error, after the retries', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    await expect(envoi.searchNames('alice')).rejects.toThrow('network down');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([500, 429, 404])('rejects on a %i', async (status) => {
    fetchMock.mockResolvedValue(respond(status, '{}'));
    await expect(envoi.searchNames('alice')).rejects.toMatchObject({
      name: 'EnvoiApiError',
      status,
    });
  });

  it('rejects when the body is not JSON', async () => {
    fetchMock.mockResolvedValue(respond(200, '<html>'));
    await expect(envoi.searchNames('alice')).rejects.toThrow();
  });

  it('resolves to an empty list when nothing matches', async () => {
    fetchMock.mockResolvedValue(respond(200, '{"results":[]}'));
    await expect(envoi.searchNames('alice')).resolves.toEqual([]);
  });

  it('resolves to an empty list for a short pattern, without a request', async () => {
    await expect(envoi.searchNames('')).resolves.toEqual([]);
    await expect(envoi.searchNames(' a ')).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resolves to the matches', async () => {
    const address = algosdk.generateAccount().addr.toString();
    fetchMock.mockResolvedValue(
      respond(
        200,
        JSON.stringify({ results: [{ name: 'alice.voi', address }] })
      )
    );
    await expect(envoi.searchNames('alice')).resolves.toEqual([
      { name: 'alice.voi', address, avatar: undefined },
    ]);
  });
});
