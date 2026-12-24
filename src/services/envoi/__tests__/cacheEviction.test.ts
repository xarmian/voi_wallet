import { makeAddress } from '@/__tests__/fixtures/algorand';
import { DEFAULT_NETWORK_ID } from '@/services/network/config';
import { EnvoiService } from '@/services/envoi';

jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => false,
}));

const envoi = EnvoiService.forNetwork(DEFAULT_NETWORK_ID)!;
const addressA = makeAddress(1);
const addressB = makeAddress(2);
const addressC = makeAddress(3);
const globals = global as unknown as { fetch: unknown };
const originalFetch = globals.fetch;
const fetchMock = jest.fn();

const START = 1_700_000_000_000;
const MINUTE = 60 * 1000;
const LIFETIME = 5 * MINUTE;
let now = START;
let nowSpy: jest.SpyInstance;

const names = envoi['cache'].namesByAddress;
const addresses = envoi['cache'].addressesByName;

const respond = (results: { name: string; address: string }[]) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  text: async () => JSON.stringify({ results }),
});

const failure = (status: number) => ({
  ok: false,
  status,
  statusText: 'Error',
  text: async () => '',
});

/** Resolves alice.voi for address A, which fills both Maps. */
const cacheAlice = async () => {
  const alice = respond([{ name: 'alice.voi', address: addressA }]);
  fetchMock.mockResolvedValueOnce(alice).mockResolvedValueOnce(alice);
  await envoi.getName(addressA);
  expect(names.has(addressA)).toBe(true);
  expect(addresses.has('alice.voi')).toBe(true);
};

beforeEach(() => {
  now = START;
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(failure(404));
  globals.fetch = fetchMock;
  names.clear();
  addresses.clear();
  envoi['pendingNameRequests'].clear();
  envoi['pendingAddressRequests'].clear();
  envoi['lastSweepAt'] = 0;
  envoi['config'].retryDelay = 0;
  envoi['config'].timeout = 50;
});

afterEach(() => {
  nowSpy.mockRestore();
  globals.fetch = originalFetch;
});

describe('EnvoiService cache eviction', () => {
  // The other lookups find nothing, so none of them reaches a second method
  // that could run the sweep in its place.
  it.each([
    ['getName', () => envoi.getName(addressB)],
    ['getNames', () => envoi.getNames([addressB])],
    ['getAddress', () => envoi.getAddress('bob.voi')],
  ])(
    'removes expired entries from both Maps when %s looks up something else',
    async (_label, lookup) => {
      await cacheAlice();

      now = START + LIFETIME + 1;
      await lookup();

      expect(names.has(addressA)).toBe(false);
      expect(addresses.has('alice.voi')).toBe(false);
    }
  );

  it('keeps serving a younger entry without a request after a sweep', async () => {
    await envoi.getName(addressC);
    now = START + MINUTE;
    await cacheAlice();

    now = START + LIFETIME + 1;
    await envoi.getName(addressB);
    expect(names.has(addressC)).toBe(false); // the sweep ran

    fetchMock.mockClear();
    const alice = { name: 'alice.voi', address: addressA };
    await expect(envoi.getName(addressA)).resolves.toMatchObject(alice);
    await expect(envoi.getAddress('alice.voi')).resolves.toMatchObject(alice);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shares a lookup that outlived its entry, and asks again if it fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    envoi['config'].timeout = 5000;
    let finish!: (response: ReturnType<typeof failure>) => void;
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const running = envoi.getName(addressA);

    now = START + LIFETIME + 1;
    await envoi.getName(addressB);
    expect(names.has(addressA)).toBe(false); // the sweep ran

    fetchMock.mockClear();
    const shared = envoi.getName(addressA);
    finish(failure(500));
    await expect(running).resolves.toBeNull();
    await expect(shared).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();

    await envoi.getName(addressA);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('leaves an expired entry in place until the next sweep is due', async () => {
    await envoi.getName(addressC);
    now = START + MINUTE;
    await cacheAlice();

    now = START + LIFETIME; // sweeps; alice is 4 minutes old
    await envoi.getName(addressB);

    now = START + 2 * LIFETIME - 1; // alice has expired, no sweep is due
    await envoi.getName(addressB);
    expect(names.has(addressA)).toBe(true);
    expect(addresses.has('alice.voi')).toBe(true);

    now = START + 2 * LIFETIME;
    await envoi.getName(addressB);
    expect(names.has(addressA)).toBe(false);
    expect(addresses.has('alice.voi')).toBe(false);
  });
});
