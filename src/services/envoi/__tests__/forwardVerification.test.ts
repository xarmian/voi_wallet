import { makeAddress } from '@/__tests__/fixtures/algorand';
import { EnvoiService } from '@/services/envoi';
import { DEFAULT_NETWORK_ID } from '@/services/network/config';

jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => false,
}));

const envoi = EnvoiService.forNetwork(DEFAULT_NETWORK_ID)!;
const addressA = makeAddress(1);
const addressB = makeAddress(2);
const addressC = makeAddress(3);
const alice = { name: 'alice.voi', address: addressA };
const globals = global as unknown as { fetch: unknown };
const originalFetch = globals.fetch;
const fetchMock = jest.fn();

const respond = (results: unknown[], status = 200) => ({
  ok: status === 200,
  status,
  statusText: status === 200 ? 'OK' : 'Not Found',
  text: async () => JSON.stringify({ results }),
});

type MockResponse = ReturnType<typeof respond>;

function mockLookups(
  reverse: unknown[],
  forward: (name: string) => MockResponse | Promise<MockResponse>
) {
  fetchMock.mockImplementation(async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname.startsWith('/api/name/')) return respond(reverse);
    if (pathname.startsWith('/api/address/')) {
      return forward(pathname.slice('/api/address/'.length));
    }
    throw new Error('Unexpected Envoi endpoint');
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  globals.fetch = fetchMock;
  envoi['cache'].namesByAddress.clear();
  envoi['cache'].addressesByName.clear();
  envoi['pendingNameRequests'].clear();
  envoi['config'].retryDelay = 0;
  envoi['config'].timeout = 50;
});

afterEach(() => {
  globals.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('EnvoiService.getName', () => {
  it('caches a miss when the name resolves to another address', async () => {
    mockLookups([alice], () => respond([{ ...alice, address: addressB }]));

    await expect(envoi.getName(addressA)).resolves.toBeNull();
    await expect(envoi.getName(addressA)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the reverse metadata when the name resolves to the queried address', async () => {
    const metadata = { avatar: 'https://example.com/alice.png', bio: 'Alice' };
    mockLookups([{ ...alice, metadata }], () => respond([alice]));

    await expect(envoi.getName(addressA)).resolves.toMatchObject({
      ...alice,
      avatar: metadata.avatar,
      bio: metadata.bio,
      socialLinks: metadata,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns null when the forward lookup returns 404', async () => {
    mockLookups([alice], () => respond([], 404));

    await expect(envoi.getName(addressA)).resolves.toBeNull();
  });

  it('returns null when every forward lookup attempt fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockLookups([alice], async () => {
      throw new Error('Network error');
    });

    await expect(envoi.getName(addressA)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1 + envoi['config'].retryAttempts);
  });
});

describe('EnvoiService.getNames', () => {
  it('returns and caches only verified names in a mixed batch', async () => {
    const bob = { name: 'bob.voi', address: addressB };
    const forward = jest.fn((name: string) =>
      respond([name === alice.name ? alice : { ...bob, address: addressC }])
    );
    mockLookups([alice, bob], forward);

    const addresses = [addressA, addressB, addressC];
    const results = await envoi.getNames(addresses);
    expect(results.get(addressA)).toMatchObject(alice);
    expect(results.get(addressB)).toBeNull();
    expect(results.get(addressC)).toBeNull();
    await expect(envoi.getNames(addresses)).resolves.toEqual(results);
    expect(forward).toHaveBeenCalledWith(alice.name);
    expect(forward).toHaveBeenCalledWith(bob.name);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('checks a shared name once and shows it only for its forward address', async () => {
    const forward = jest.fn(() => respond([alice]));
    mockLookups([alice, { ...alice, address: addressB }], forward);

    const results = await envoi.getNames([addressA, addressB]);
    expect(results.get(addressA)).toMatchObject(alice);
    expect(results.get(addressB)).toBeNull();
    expect(forward).toHaveBeenCalledTimes(1);
    expect(forward).toHaveBeenCalledWith(alice.name);
  });
});

describe('a failed forward lookup', () => {
  const bob = { name: 'bob.voi', address: addressB };
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('takes only its own name out of a batch, and is asked again', async () => {
    let bobFails = true;
    mockLookups([alice, bob], (name) =>
      name === alice.name
        ? respond([alice])
        : bobFails
          ? respond([], 503)
          : respond([bob])
    );
    const results = await envoi.getNames([addressA, addressB]);
    expect(results.get(addressA)).toMatchObject(alice);
    expect(results.has(addressB)).toBe(false);

    bobFails = false;
    await expect(envoi.getName(addressB)).resolves.toMatchObject(bob);
  });

  it('shows no unverified name, and is asked again', async () => {
    let fails = true;
    mockLookups([alice], () => (fails ? respond([], 503) : respond([alice])));
    await expect(envoi.getName(addressA)).resolves.toBeNull();
    fails = false;
    await expect(envoi.getName(addressA)).resolves.toMatchObject(alice);
  });
});

describe('EnvoiService.getAddress', () => {
  it('shares an in-flight request for the same normalized name', async () => {
    let resolveFetch!: (response: MockResponse) => void;
    const pending = new Promise<MockResponse>((resolve) => {
      resolveFetch = resolve;
    });
    mockLookups([], () => pending);

    const first = envoi.getAddress('alice.voi');
    const second = envoi.getAddress(' Alice.VOI ');
    resolveFetch(respond([alice]));

    const [a, b] = await Promise.all([first, second]);
    expect(a).toMatchObject(alice);
    expect(b).toEqual(a);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(envoi['pendingAddressRequests'].size).toBe(0);
  });

  it('never seeds the forward cache with a reverse claim', async () => {
    const owner = { ...alice, address: addressB };
    mockLookups([alice], () => respond([owner]));

    await envoi.getName(addressA);
    await expect(envoi.getAddress(alice.name)).resolves.toMatchObject(owner);
  });
});
