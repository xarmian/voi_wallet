import { makeAddress } from '@/__tests__/fixtures/algorand';
import { DEFAULT_NETWORK_ID } from '@/services/network/config';
import { EnvoiService } from '@/services/envoi';

jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => false,
}));

const envoi = EnvoiService.forNetwork(DEFAULT_NETWORK_ID)!;
const addressA = makeAddress(1);
const addressB = makeAddress(2);
const globals = global as unknown as { fetch: unknown };
const originalFetch = globals.fetch;
const fetchMock = jest.fn();

const respond = (results: { name: string; address: string }[]) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  text: async () => JSON.stringify({ results }),
});

beforeEach(() => {
  fetchMock.mockReset();
  globals.fetch = fetchMock;
  envoi['cache'].namesByAddress.clear();
  envoi['cache'].addressesByName.clear();
  envoi['config'].retryDelay = 0;
  envoi['config'].timeout = 50;
});

afterEach(() => {
  globals.fetch = originalFetch;
});

describe('EnvoiService.getName', () => {
  it('caches a miss when only another address is returned', async () => {
    fetchMock.mockResolvedValue(
      respond([{ name: 'other.voi', address: addressB }])
    );

    await expect(envoi.getName(addressA)).resolves.toBeNull();
    await expect(envoi.getName(addressA)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('selects the queried address after an unrelated result', async () => {
    const match = { name: 'alice.voi', address: addressA };
    fetchMock.mockResolvedValue(
      respond([{ name: 'other.voi', address: addressB }, match])
    );

    await expect(envoi.getName(addressA)).resolves.toMatchObject(match);
  });
});

describe('EnvoiService.getAddress', () => {
  it('rejects another name without caching its address in reverse', async () => {
    fetchMock
      .mockResolvedValueOnce(respond([{ name: 'bob.voi', address: addressB }]))
      .mockResolvedValueOnce(respond([]));

    await expect(envoi.getAddress('alice.voi')).resolves.toBeNull();
    await expect(envoi.getName(addressB)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['getName', (address: string) => envoi.getName(address)],
    ['getNames', (address: string) => envoi.getNames([address])],
  ])(
    'asks the forward lookup for a name that %s found for an address',
    async (_label, reverseLookup) => {
      fetchMock
        .mockResolvedValueOnce(
          respond([{ name: 'alice.voi', address: addressB }])
        )
        .mockResolvedValueOnce(
          respond([{ name: 'alice.voi', address: addressA }])
        );

      await reverseLookup(addressB);
      await expect(envoi.getAddress('alice.voi')).resolves.toMatchObject({
        name: 'alice.voi',
        address: addressA,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  );

  it('selects the queried name case-insensitively after an unrelated result', async () => {
    const match = { name: 'alice.voi', address: addressA };
    fetchMock.mockResolvedValue(
      respond([{ name: 'bob.voi', address: addressB }, match])
    );

    await expect(envoi.getAddress('Alice.VOI')).resolves.toMatchObject(match);
  });
});
