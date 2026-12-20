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

describe('name format', () => {
  it.each([
    '😀.algo',
    'abc😀.algo',
    '😀abc.algo',
    '😀.abc.algo',
    'abc.😀.algo',
    '👍\u{1F3FD}.algo',
    '\u{261D}\u{1F3FD}.algo',
    '\u{2764}\u{FE0F}.algo',
    '\u{00A9}\u{FE0F}.algo',
    '🏴.algo',
    '🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}.algo',
    '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}.algo',
    '🏴\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}.algo',
    'abc🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}.algo',
    '1\u{FE0F}\u{20E3}.algo',
    '😀'.repeat(27) + '.algo',
    'ABC😀.ALGO',
    'alice.algo',
    'pay.alice.algo',
    'x'.repeat(27) + '.algo',
  ])('accepts %s', (input) => {
    expect(service.isValidNameFormat(input)).toBe(true);
  });

  it.each([
    '😀'.repeat(28) + '.algo',
    'alice\u{200D}.algo',
    '\u{200D}alice.algo',
    'alice\u{FE0F}.algo',
    '\u{1F3FD}.algo',
    '\u{20E3}.algo',
    '\u{1F1FA}.algo',
    '\u{1F1FA}\u{1F1F8}.algo',
    '\u{1F1FA}\u{1F1F2}.algo',
    '\u{1F1F3}\u{1F1F4}.algo',
    '\u{1F1E7}\u{1F1FB}.algo',
    'abc\u{1F1EB}\u{1F1F7}.algo',
    '😀\u{200D}.algo',
    '😀\u{200D}😀.algo',
    '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}.algo',
    '😀\u{FE0F}.algo',
    '\u{2764}.algo',
    '\u{00A9}.algo',
    '1\u{20E3}.algo',
    '😀\u{1F3FD}.algo',
    '\u{1F02C}\u{FE0F}.algo',
    '\u{1F02F}\u{FE0F}.algo',
    'abc\u{1F02C}\u{FE0F}.algo',
    '\u{E0067}\u{E007F}.algo',
    '😀\u{E0067}\u{E007F}.algo',
    '😀\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}.algo',
    '🏴\u{E007A}\u{E007A}\u{E007F}.algo',
    '🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}.algo',
    '\u{0430}lice.algo',
    'café.algo',
    'a-b.algo',
    'a_b.algo',
    '😀.b.c.algo',
    'alice.voi',
    'Al!ce.algo',
    'a.b.c.algo',
    'x'.repeat(28) + '.algo',
  ])('rejects %s', (input) => {
    expect(service.isValidNameFormat(input)).toBe(false);
  });

  it('rejects every pictographic code point that is not an emoji, even with a variation selector', () => {
    const pictographic = /^\p{Extended_Pictographic}$/u;
    const emoji = /^\p{Emoji}$/u;
    const accepted: string[] = [];
    let checked = 0;
    for (let cp = 0; cp <= 0x10ffff; cp += 1) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const char = String.fromCodePoint(cp);
      if (!pictographic.test(char) || emoji.test(char)) continue;
      checked += 1;
      if (
        service.isValidNameFormat(`${char}.algo`) ||
        service.isValidNameFormat(`${char}\u{FE0F}.algo`)
      )
        accepted.push(cp.toString(16));
    }
    expect(checked).toBeGreaterThan(1000);
    expect(accepted).toEqual([]);
  });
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

  it('requests the encoded emoji name and resolves its deposit account', async () => {
    const name = '😀.algo';
    fetchImpl.mockResolvedValue(response({ ...owned, name }));
    await expect(service.getAddress(name)).resolves.toEqual({
      name,
      address: depositAccount,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      apiUrl + '/nfd/' + encodeURIComponent(name) + '?view=brief',
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('rejects a record with an extra variation selector in the emoji name', async () => {
    fetchImpl.mockResolvedValue(
      response({ ...owned, name: '😀\u{FE0F}.algo' })
    );
    await expect(service.getAddress('😀.algo')).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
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
  it('returns the emoji name for its deposit account', async () => {
    const name = '😀.algo';
    fetchImpl.mockResolvedValue(
      response({ [depositAccount]: { ...owned, name } })
    );
    const results = await service.getNames([depositAccount]);
    expect(results.get(depositAccount)).toEqual({
      name,
      address: depositAccount,
    });
  });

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

it('suggests the exact name for a bare label of at least two characters', async () => {
  await expect(service.searchNames('a')).resolves.toEqual([]);
  expect(fetchImpl).not.toHaveBeenCalled();
  await expect(service.searchNames(' Alice ')).resolves.toEqual([
    { name: owned.name, address: depositAccount },
  ]);
  expect(fetchImpl.mock.calls[0][0]).toBe(
    apiUrl + '/nfd/alice.algo?view=brief'
  );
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
