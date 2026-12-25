import { makeAddress } from '@/__tests__/fixtures/algorand';
import { DEFAULT_NETWORK_ID } from '@/services/network/config';
import { shouldSkipForOffline } from '@/services/network/offline';
import { EnvoiService } from '@/services/envoi';

jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: jest.fn(() => false),
}));

const envoi = EnvoiService.forNetwork(DEFAULT_NETWORK_ID)!;
const address = makeAddress(1);
const alice = { name: 'alice.voi', address };
const globals = global as unknown as { fetch: unknown };
const originalFetch = globals.fetch;
const fetchMock = jest.fn();
const response = (text: string, status = 200) => ({
  ok: status === 200,
  status,
  statusText: 'Status',
  text: async () => text,
});
const answer = (results: unknown[]) => response(JSON.stringify({ results }));

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.mocked(shouldSkipForOffline).mockReturnValue(false);
  fetchMock.mockReset().mockResolvedValue(answer([alice]));
  globals.fetch = fetchMock;
  envoi['cache'].namesByAddress.clear();
  envoi['cache'].addressesByName.clear();
  envoi['config'].retryDelay = 0;
  envoi['config'].timeout = 50;
});
afterEach(() => {
  globals.fetch = originalFetch;
  jest.restoreAllMocks();
});

const FAILURES: [string, () => void][] = [
  ['a 503', () => fetchMock.mockResolvedValue(response('', 503))],
  ['a 429', () => fetchMock.mockResolvedValue(response('', 429))],
  ['a dead network', () => fetchMock.mockRejectedValue(new Error('down'))],
  ['a timeout', () => fetchMock.mockReturnValue(new Promise(() => {}))],
  ['an unreadable body', () => fetchMock.mockResolvedValue(response('<html>'))],
  [
    'the offline skip',
    () => jest.mocked(shouldSkipForOffline).mockReturnValue(true),
  ],
];
const recover = () => {
  jest.mocked(shouldSkipForOffline).mockReturnValue(false);
  fetchMock.mockReset().mockResolvedValue(answer([alice]));
};

describe.each(FAILURES)('after %s', (_name, fail) => {
  it('getAddress rejects, and the next lookup asks again', async () => {
    fail();
    await expect(envoi.getAddress('alice.voi')).rejects.toThrow();
    recover();
    await expect(envoi.getAddress('alice.voi')).resolves.toMatchObject(alice);
  });

  it('lookUpName rejects, getName has no name, and the next lookup asks again', async () => {
    fail();
    await expect(envoi.lookUpName(address)).rejects.toThrow();
    await expect(envoi.getName(address)).resolves.toBeNull();
    recover();
    await expect(envoi.getName(address)).resolves.toMatchObject(alice);
  });

  it('getNames leaves the address out, and the next lookup asks again', async () => {
    fail();
    expect((await envoi.getNames([address])).has(address)).toBe(false);
    recover();
    expect((await envoi.getNames([address])).get(address)).toMatchObject(alice);
  });
});

it('fails every caller that shares a failed lookup, and none after it', async () => {
  fetchMock.mockResolvedValueOnce(response('', 503));
  const results = await Promise.allSettled([
    envoi.getAddress('alice.voi'),
    envoi.getAddress('Alice.voi'),
  ]);
  expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await expect(envoi.getAddress('alice.voi')).resolves.toMatchObject(alice);
});

it.each([
  ['a 404', response('', 404)],
  ['an answer without the name', answer([])],
  ['an invalid address', answer([{ ...alice, address: 'invalid' }])],
])('%s means there is no address, and is cached', async (_name, reply) => {
  fetchMock.mockResolvedValue(reply);
  await expect(envoi.getAddress('alice.voi')).resolves.toBeNull();
  await expect(envoi.getAddress('alice.voi')).resolves.toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
