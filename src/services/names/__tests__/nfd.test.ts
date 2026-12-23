import algosdk from 'algosdk';
import { shouldSkipForOffline } from '@/services/network/offline';
import { NfdNameService } from '../nfd';

jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: jest.fn(() => false),
}));

const apiUrl = 'https://example.com';
const addresses = Array.from({ length: 25 }, (_, i) =>
  algosdk.encodeAddress(new Uint8Array(32).fill(i + 1))
);
const [depositAccount, other] = addresses;
const owned = {
  name: 'alice.algo',
  state: 'owned',
  expired: false,
  depositAccount,
  owner: other,
  caAlgo: [other],
};
const avatar = 'https://images.nf.domains/avatar/alice';
const response = (body: unknown, status = 200) =>
  ({ status, ok: status === 200, json: async () => body }) as Response;
const fetchImpl = jest.fn<Promise<Response>, [unknown, RequestInit?]>();
let service: NfdNameService;

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  fetchImpl.mockReset().mockResolvedValue(response(owned));
  service = new NfdNameService(apiUrl, fetchImpl);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('forward resolution', () => {
  it('resolves the normalized name to its deposit account and caches it', async () => {
    await expect(service.getAddress(' Alice.ALGO ')).resolves.toEqual({
      name: 'alice.algo',
      address: depositAccount,
    });
    await service.getAddress('alice.algo');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      apiUrl + '/nfd/alice.algo?view=brief',
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        redirect: 'manual',
      })
    );
  });

  it.each([
    { state: 'forSale' },
    { expired: true },
    { depositAccount: undefined },
    { depositAccount: 'invalid' },
    { name: 'bob.algo' },
  ])('refuses an unsendable record %j', async (fields) => {
    fetchImpl.mockResolvedValue(response({ ...owned, ...fields }));
    await expect(service.getAddress(owned.name)).resolves.toBeNull();
  });

  it.each(['alice.voi', 'Al!ce.algo', 'a.b.c.algo', 'x'.repeat(28) + '.algo'])(
    'does not request %s',
    async (input) => {
      await expect(service.getAddress(input)).resolves.toBeNull();
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  );

  it('accepts one segment and preserves the case of a matching record', async () => {
    fetchImpl.mockResolvedValue(response({ ...owned, name: 'Ana.Alice.algo' }));
    await expect(service.getAddress('ana.alice.algo')).resolves.toMatchObject({
      name: 'Ana.Alice.algo',
      address: depositAccount,
    });
  });

  it('caches a 404 for five minutes', async () => {
    jest.useFakeTimers();
    fetchImpl.mockResolvedValueOnce(response(null, 404));
    await expect(service.getAddress(owned.name)).resolves.toBeNull();
    jest.advanceTimersByTime(299999);
    await expect(service.getAddress(owned.name)).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    await expect(service.getAddress(owned.name)).resolves.toMatchObject({
      address: depositAccount,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('neither retries nor caches rate limits or network failures and logs no request data', async () => {
    fetchImpl
      .mockResolvedValueOnce(response(null, 429))
      .mockRejectedValueOnce(new Error(apiUrl + owned.name + depositAccount));
    await expect(service.getAddress(owned.name)).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await expect(service.getAddress(owned.name)).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledTimes(2);
    const [[message]] = jest.mocked(console.warn).mock.calls;
    expect(jest.mocked(console.warn).mock.calls).toEqual([
      [message],
      [message],
    ]);
    expect(message).not.toContain(owned.name);
    expect(message).not.toContain(depositAccount);
    expect(message).not.toContain(apiUrl);
    await expect(service.getAddress(owned.name)).resolves.toMatchObject({
      address: depositAccount,
    });
  });

  it('aborts after ten seconds without caching the timeout', async () => {
    jest.useFakeTimers();
    fetchImpl.mockReturnValueOnce(new Promise(() => {}));
    const result = service.getAddress(owned.name);
    jest.advanceTimersByTime(10000);
    await expect(result).resolves.toBeNull();
    expect(fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await expect(service.getAddress(owned.name)).resolves.toMatchObject({
      address: depositAccount,
    });
  });
});

describe('reverse resolution', () => {
  it('requests thumbnails in batches of 20 and accepts only associated addresses', async () => {
    fetchImpl
      .mockResolvedValueOnce(
        response({
          [depositAccount]: owned,
          [other]: owned,
          [addresses[2]]: owned,
        })
      )
      .mockResolvedValueOnce(
        response({
          [addresses[24]]: { ...owned, depositAccount: addresses[24] },
        })
      );
    const results = await service.getNames([...addresses, 'invalid']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const [i, [url]] of fetchImpl.mock.calls.entries()) {
      const parsed = new URL(String(url));
      expect(parsed.origin + parsed.pathname).toBe(apiUrl + '/nfd/lookup');
      expect(parsed.searchParams.getAll('address')).toEqual(
        addresses.slice(i * 20, i * 20 + 20)
      );
      expect(parsed.searchParams.get('view')).toBe('thumbnail');
    }
    expect(results.size).toBe(26);
    for (const address of [depositAccount, other, addresses[24]]) {
      expect(results.get(address)).toEqual({ name: owned.name, address });
    }
    for (const address of [addresses[2], addresses[3], 'invalid']) {
      expect(results.get(address)).toBeNull();
    }
    await service.getNames(addresses);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    { state: 'forSale' },
    { expired: true },
    { name: 'alice.voi' },
    { name: 42 },
  ])('ignores an invalid reverse record %j', async (fields) => {
    fetchImpl.mockResolvedValue(
      response({ [depositAccount]: { ...owned, ...fields } })
    );
    await expect(service.getName(depositAccount)).resolves.toBeNull();
  });

  it('caches all misses for a 404', async () => {
    fetchImpl.mockResolvedValue(response(null, 404));
    const results = await service.getNames([depositAccount, other]);
    expect(results).toEqual(
      new Map([
        [depositAccount, null],
        [other, null],
      ])
    );
    await service.getName(other);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps successes and only requests the failed chunk again', async () => {
    const last = addresses[24];
    fetchImpl
      .mockResolvedValueOnce(response(null, 429))
      .mockResolvedValueOnce(
        response({ [last]: { ...owned, depositAccount: last } })
      )
      .mockResolvedValueOnce(response({ [depositAccount]: owned }));
    const results = await service.getNames(addresses);
    expect(results.get(depositAccount)).toBeNull();
    expect(results.get(last)?.name).toBe(owned.name);
    expect((await service.getNames(addresses)).get(depositAccount)?.name).toBe(
      owned.name
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('shares one pending request and prefers the verified avatar', async () => {
    fetchImpl.mockResolvedValue(
      response({
        [depositAccount]: {
          ...owned,
          properties: {
            verified: { avatar },
            userDefined: { avatar: avatar + '2' },
          },
        },
      })
    );
    const [name, image] = await Promise.all([
      service.getName(depositAccount),
      service.getAvatarUrl(depositAccount),
    ]);
    expect(name?.avatar).toBe(avatar);
    expect(image).toBe(avatar);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

it.each([
  avatar,
  'ipfs://avatar',
  'http://images.nf.domains/avatar',
  'https://evil.example/avatar',
  'bad url',
])('filters user-defined avatar %s', async (url) => {
  fetchImpl.mockResolvedValue(
    response({ ...owned, properties: { userDefined: { avatar: url } } })
  );
  expect((await service.getAddress(owned.name))?.avatar).toBe(
    url === avatar ? avatar : undefined
  );
});

describe('search', () => {
  const found = (...nfds: unknown[]) => response({ total: nfds.length, nfds });
  const requested = () => {
    const url = new URL(String(fetchImpl.mock.calls[0][0]));
    return {
      path: url.origin + url.pathname,
      params: Object.fromEntries(url.searchParams),
    };
  };
  const base = { state: 'owned', sort: 'nameAsc', limit: '20' };

  beforeEach(() => {
    fetchImpl.mockResolvedValue(found(owned));
  });

  it('looks up a bare label as a prefix of main names only', async () => {
    fetchImpl.mockResolvedValue(
      found({ ...owned, properties: { userDefined: { avatar } } })
    );
    await expect(service.searchNames(' Ali ')).resolves.toEqual([
      { name: owned.name, address: depositAccount, avatar },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(requested()).toEqual({
      path: apiUrl + '/nfd/v2/search',
      params: {
        ...base,
        prefix: 'ali',
        view: 'thumbnail',
        segmentRoot: 'true',
      },
    });
  });

  it.each([
    'alice',
    'alice.',
    'alice.a',
    'alice.al',
    'alice.alg',
    'alice.algo',
  ])('asks for main names only while %s can become one', async (text) => {
    await service.searchNames(text);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(requested().params).toEqual({
      ...base,
      prefix: text,
      view: 'thumbnail',
      segmentRoot: 'true',
    });
  });

  it.each(['alice.b', 'alice.demo.al', 'alice.ve', 'alice.voi.'])(
    'includes segments for the dotted text %s',
    async (text) => {
      await service.searchNames(text);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(requested()).toEqual({
        path: apiUrl + '/nfd/v2/search',
        params: { ...base, prefix: text, view: 'thumbnail' },
      });
    }
  );

  it.each(['alice.v', 'alice.vo', 'alice.voi'])(
    'does not offer a segment for the .voi name %s',
    async (text) => {
      await expect(service.searchNames(text)).resolves.toEqual([]);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  );

  it('keeps the order of the API, with the exact name first', async () => {
    const names = ['alice.algo', 'alicez.algo', 'alice1.algo'];
    fetchImpl.mockResolvedValue(
      found(...names.map((name) => ({ ...owned, name })))
    );
    const results = await service.searchNames('alice');
    expect(results.map(({ name }) => name)).toEqual(names);
  });

  it.each([
    '',
    ' a ',
    'al ice',
    'al-ice',
    'al_ice',
    '@alice',
    '.alice',
    'x'.repeat(28),
    'alice.' + 'x'.repeat(28),
    'a.b.c.d',
  ])('does not request "%s"', async (text) => {
    await expect(service.searchNames(text)).resolves.toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends 32 characters of a longer text and matches all of it', async () => {
    const label = 'x'.repeat(27);
    const match = { ...owned, name: `${label}.abcdefgh.algo` };
    fetchImpl.mockResolvedValue(
      found({ ...owned, name: `${label}.abcdzzzz.algo` }, match)
    );
    await expect(service.searchNames(`${label}.abcdefg`)).resolves.toEqual([
      { name: match.name, address: depositAccount },
    ]);
    expect(requested().params.prefix).toBe(`${label}.abcd`);
  });

  it.each([
    { ...owned, state: 'forSale' },
    { ...owned, expired: true },
    { ...owned, name: 'alice.voi' },
    { ...owned, name: 42 },
    { ...owned, name: 'bob.algo' },
    { ...owned, depositAccount: undefined },
    { ...owned, depositAccount: 'invalid' },
    null,
  ])('drops only the bad record %j', async (record) => {
    fetchImpl.mockResolvedValue(
      found(record, { ...owned, name: 'alice1.algo' })
    );
    await expect(service.searchNames('alice')).resolves.toEqual([
      { name: 'alice1.algo', address: depositAccount },
    ]);
  });

  it('returns the deposit account, not another account of the name', async () => {
    fetchImpl.mockResolvedValue(found({ ...owned, nfdAccount: other }));
    const [result] = await service.searchNames('alice');
    expect(result.address).toBe(depositAccount);
  });

  it('resolves to an empty list when nothing matches', async () => {
    fetchImpl.mockResolvedValue(found());
    await expect(service.searchNames('alice')).resolves.toEqual([]);
    expect(requested().params.prefix).toBe('alice');
  });

  it.each<[string, () => unknown]>([
    [
      'offline',
      () => jest.mocked(shouldSkipForOffline).mockReturnValueOnce(true),
    ],
    ['on a 429', () => fetchImpl.mockResolvedValue(response(null, 429))],
    ['on a 500', () => fetchImpl.mockResolvedValue(response(null, 500))],
    ['on a 404', () => fetchImpl.mockResolvedValue(response(null, 404))],
    [
      'on a network error',
      () =>
        fetchImpl.mockImplementation((url) =>
          Promise.reject(new Error(String(url)))
        ),
    ],
    [
      'on a body without a list',
      () => fetchImpl.mockResolvedValue(response({ nfds: 'zebra' })),
    ],
    [
      'on a body that is not an object',
      () => fetchImpl.mockResolvedValue(response([owned])),
    ],
  ])('rejects %s without exposing the typed text', async (_, fail) => {
    const output = (['log', 'info', 'debug', 'error'] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(() => {})
    );
    fail();
    const error: unknown = await service.searchNames('zebra').then(
      () => undefined,
      (reason: unknown) => reason
    );
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain('zebra');
    for (const spy of [...output, jest.mocked(console.warn)])
      expect(JSON.stringify(spy.mock.calls)).not.toContain('zebra');
  });

  it.each<[string, Response]>([
    ['address', response(owned)],
    ['miss', response(null, 404)],
  ])(
    'resolves a found name to its search result, not an older %s',
    async (_, older) => {
      fetchImpl
        .mockResolvedValueOnce(older)
        .mockResolvedValueOnce(
          found({ ...owned, name: 'Alice.algo', depositAccount: other })
        );
      await service.getAddress(owned.name);
      await service.searchNames('alice');
      await expect(service.getAddress(owned.name)).resolves.toEqual({
        name: 'Alice.algo',
        address: other,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      await service.getName(other);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    }
  );

  it('does not cache a dropped record', async () => {
    fetchImpl
      .mockResolvedValueOnce(found({ ...owned, expired: true }))
      .mockResolvedValueOnce(response({ ...owned, depositAccount: other }));
    await expect(service.searchNames('alice')).resolves.toEqual([]);
    await expect(service.getAddress(owned.name)).resolves.toMatchObject({
      address: other,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

it('skips offline requests without caching the failure', async () => {
  jest
    .mocked(shouldSkipForOffline)
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(true);
  await expect(service.getAddress(owned.name)).resolves.toBeNull();
  await expect(service.getName(depositAccount)).resolves.toBeNull();
  expect(shouldSkipForOffline).toHaveBeenCalledWith('nfd');
  expect(fetchImpl).not.toHaveBeenCalled();
  await expect(service.getAddress(owned.name)).resolves.toMatchObject({
    address: depositAccount,
  });
});
