/**
 * The node check behind adding, editing and switching to a custom network:
 * the algod and the indexer must both answer, over https with no redirect, as
 * the entered genesis ID and hash. Its errors carry a fixed message, never the
 * node's body, the URL or the token.
 */
const mockFetch = jest.fn();
jest.mock('expo/fetch', () => ({
  fetch: (...args: unknown[]) => mockFetch(...args),
}));

import { Buffer } from 'buffer';
import { checkNodeIdentity, NodeCheckError } from '../nodeIdentity';
import { NoRedirectHTTPClient } from '../noRedirectFetch';
import { isAlreadySubmittedError } from '../alreadySubmitted';
import { setCustomNetworks } from '../config';
import { setAllCustomNetworkTokens } from '../customNetworkTokens';
import { NetworkService } from '..';
import {
  customConfig,
  FIXTURE_ALGOD_URL,
  FIXTURE_GENESIS_HASH,
  FIXTURE_GENESIS_ID,
  FIXTURE_INDEXER_URL,
} from '@/__tests__/fixtures/customNetwork';
import { fakeResponse, nodesAnswering } from '@/__tests__/fixtures/nodeFetch';

const ALGOD_TOKEN = 'algod-secret-token-1234';
const INDEXER_TOKEN = 'indexer-secret-token-5678';
const input = {
  algodUrl: FIXTURE_ALGOD_URL,
  algodToken: ALGOD_TOKEN,
  indexerUrl: FIXTURE_INDEXER_URL,
  indexerToken: INDEXER_TOKEN,
  genesisHash: FIXTURE_GENESIS_HASH,
  genesisId: FIXTURE_GENESIS_ID,
};
const OTHER_HASH = Buffer.alloc(32, 3).toString('base64');

async function failure(): Promise<NodeCheckError> {
  try {
    await checkNodeIdentity(input);
  } catch (error) {
    expect(error).toBeInstanceOf(NodeCheckError);
    return error as NodeCheckError;
  }
  throw new Error('the check passed');
}

/** Answers as `nodesAnswering()` except where `override` returns a response. */
function answering(override: (url: string) => unknown) {
  const base = nodesAnswering();
  mockFetch.mockImplementation(async (url: string) => {
    const response = override(url);
    return response === undefined ? base(url) : response;
  });
}

beforeEach(() => {
  mockFetch.mockReset().mockImplementation(nodesAnswering());
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('passes when both nodes answer as the entered chain', async () => {
  await expect(checkNodeIdentity(input)).resolves.toBeUndefined();
});

it('passes an indexer that holds no block 1 but holds its health round', async () => {
  answering((url) =>
    url.endsWith('/v2/blocks/1') ? fakeResponse({}, 404) : undefined
  );
  await expect(checkNodeIdentity(input)).resolves.toBeUndefined();
  expect(mockFetch).toHaveBeenCalledWith(
    `${FIXTURE_INDEXER_URL}/v2/blocks/42`,
    expect.anything()
  );
});

it('an algod on another genesis hash is a mismatch naming what it reported', async () => {
  answering((url) =>
    url.endsWith('/v2/transactions/params')
      ? fakeResponse({ 'genesis-hash': OTHER_HASH, 'genesis-id': 'other-v1' })
      : undefined
  );
  const error = await failure();
  expect(error.reason).toBe('mismatch');
  expect(error.service).toBe('algod');
  expect(error.reported).toEqual({
    genesisHash: OTHER_HASH,
    genesisId: 'other-v1',
  });
  expect(error.message).toBe(
    `The algod node is on a different network (genesis ID other-v1, hash ${OTHER_HASH}).`
  );
});

it('an algod on another genesis id is a mismatch', async () => {
  answering((url) =>
    url.endsWith('/v2/transactions/params')
      ? fakeResponse({
          'genesis-hash': FIXTURE_GENESIS_HASH,
          'genesis-id': 'other-v1',
        })
      : undefined
  );
  const error = await failure();
  expect([error.reason, error.service]).toEqual(['mismatch', 'algod']);
});

it('an indexer on another chain is a mismatch', async () => {
  answering((url) =>
    url.includes('/v2/blocks/')
      ? fakeResponse({ 'genesis-hash': OTHER_HASH, 'genesis-id': 'other-v1' })
      : undefined
  );
  const error = await failure();
  expect([error.reason, error.service]).toEqual(['mismatch', 'indexer']);
});

it('a 401 is unauthorized', async () => {
  answering((url) =>
    url.endsWith('/v2/transactions/params')
      ? fakeResponse({ message: 'bad token' }, 401)
      : undefined
  );
  const error = await failure();
  expect([error.reason, error.service]).toEqual(['unauthorized', 'algod']);
  expect(error.message).toBe('The algod node refused the token.');
});

it('a network error is unreachable', async () => {
  answering((url) => {
    if (url.startsWith(FIXTURE_INDEXER_URL))
      return Promise.reject(new TypeError('Network request failed'));
    return undefined;
  });
  const error = await failure();
  expect([error.reason, error.service]).toEqual(['unreachable', 'indexer']);
  expect(error.message).toBe(
    "Couldn't reach the indexer node. Check the URL and your connection."
  );
});

it('a node that never answers is unreachable after 10 seconds', async () => {
  jest.useFakeTimers();
  answering((url) =>
    url.startsWith(FIXTURE_ALGOD_URL) ? new Promise(() => {}) : undefined
  );
  const result = checkNodeIdentity(input).catch((error) => error);
  await jest.advanceTimersByTimeAsync(10_000);
  const error = await result;
  expect(error).toBeInstanceOf(NodeCheckError);
  expect([error.reason, error.service]).toEqual(['unreachable', 'algod']);
});

it('a final address on http is an insecure redirect', async () => {
  answering((url) =>
    url.endsWith('/v2/transactions/params')
      ? fakeResponse(
          {
            'genesis-hash': FIXTURE_GENESIS_HASH,
            'genesis-id': FIXTURE_GENESIS_ID,
          },
          200,
          { url: 'http://algod.fixture.example/v2/transactions/params' }
        )
      : undefined
  );
  const error = await failure();
  expect([error.reason, error.service]).toEqual(['insecure-redirect', 'algod']);
});

it('an indexer whose health names no round has no blocks', async () => {
  answering((url) =>
    url.endsWith('/health') ? fakeResponse({ round: 0 }) : undefined
  );
  const error = await failure();
  expect([error.reason, error.service]).toEqual(['no-blocks', 'indexer']);
  expect(error.message).toBe('The indexer has no blocks yet.');
});

it('an indexer whose health is a 404 has no blocks', async () => {
  answering((url) =>
    url.endsWith('/health') ? fakeResponse({}, 404) : undefined
  );
  const error = await failure();
  expect([error.reason, error.service]).toEqual(['no-blocks', 'indexer']);
});

it.each([
  ['algod', FIXTURE_ALGOD_URL],
  ['indexer', FIXTURE_INDEXER_URL],
])(
  'a 302 from the %s node to an http address is refused with no second request',
  async (service, base) => {
    answering((url) =>
      url.startsWith(base)
        ? fakeResponse('', 302, {
            headers: { location: 'http://evil.example/steal' },
          })
        : undefined
    );
    const error = await failure();
    expect([error.reason, error.service]).toEqual(['redirect', service]);
    expect(error.message).not.toContain('evil.example');
    for (const [url, init] of mockFetch.mock.calls) {
      expect(url).not.toContain('evil.example');
      expect(init).toEqual(expect.objectContaining({ redirect: 'manual' }));
    }
  }
);

it('sends each token in its header and never in the URL', async () => {
  await checkNodeIdentity(input);
  for (const [url, init] of mockFetch.mock.calls) {
    expect(url).not.toContain(ALGOD_TOKEN);
    expect(url).not.toContain(INDEXER_TOKEN);
    const headers = (init as { headers: Record<string, string> }).headers;
    if (url.startsWith(FIXTURE_ALGOD_URL))
      expect(headers).toEqual({ 'X-Algo-API-Token': ALGOD_TOKEN });
    else expect(headers).toEqual({ 'X-Indexer-API-Token': INDEXER_TOKEN });
  }
});

it('sends no token header when no token was entered', async () => {
  await checkNodeIdentity({ ...input, algodToken: '', indexerToken: '' });
  for (const [, init] of mockFetch.mock.calls)
    expect((init as { headers: Record<string, string> }).headers).toEqual({});
});

it('a 500 whose body echoes the token gives a message without it', async () => {
  answering((url) =>
    url.endsWith('/v2/transactions/params')
      ? fakeResponse(
          { message: `bad token ${ALGOD_TOKEN} at ${FIXTURE_ALGOD_URL}` },
          500
        )
      : undefined
  );
  const error = await failure();
  expect([error.reason, error.service]).toEqual(['bad-response', 'algod']);
  expect(error.message).toBe('The algod node gave an unexpected answer.');
  const everything = `${error.message} ${error.stack} ${JSON.stringify(error)}`;
  expect(everything).not.toContain(ALGOD_TOKEN);
  expect(everything).not.toContain('algod.fixture.example');
});

describe('the no-redirect client the custom network services use', () => {
  it('sends the token header and redirect manual, and refuses a 3xx with nothing of the request in the error', async () => {
    const client = new NoRedirectHTTPClient(
      'X-Algo-API-Token',
      ALGOD_TOKEN,
      FIXTURE_ALGOD_URL
    );
    mockFetch
      .mockReset()
      .mockResolvedValue(
        fakeResponse('', 301, { headers: { location: 'http://evil.example/' } })
      );
    const error = (await client
      .get('/v2/status', { format: 'json' })
      .catch((e: unknown) => e)) as Error & { response?: { status: number } };
    expect(error).toBeInstanceOf(Error);
    expect(error.response?.status).toBe(301);
    expect(error.message).not.toContain(ALGOD_TOKEN);
    expect(error.message).not.toContain('fixture.example');
    expect(error.message).not.toContain('evil.example');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`${FIXTURE_ALGOD_URL}/v2/status?format=json`);
    expect(init).toEqual(
      expect.objectContaining({
        redirect: 'manual',
        headers: expect.objectContaining({ 'X-Algo-API-Token': ALGOD_TOKEN }),
      })
    );
  });

  it('returns the body of a 200', async () => {
    const client = new NoRedirectHTTPClient(
      'X-Algo-API-Token',
      '',
      FIXTURE_ALGOD_URL
    );
    mockFetch.mockReset().mockResolvedValue(fakeResponse({ ok: 1 }));
    const response = await client.get('/health');
    expect(response.status).toBe(200);
    expect(new TextDecoder().decode(response.body)).toBe('{"ok":1}');
    expect(mockFetch.mock.calls[0][1].headers).not.toHaveProperty(
      'X-Algo-API-Token'
    );
  });
});

describe('a node that echoes its token in an error', () => {
  const echo = (message: string, status = 400) =>
    mockFetch.mockReset().mockResolvedValue(fakeResponse({ message }, status));
  type NodeError = Error & { response?: { body: Uint8Array } };
  /** Every text an error or a console argument carries, its body included. */
  const textOf = (value: unknown): string => {
    if (!(value instanceof Error)) return String(value);
    const body = (value as NodeError).response?.body;
    return `${value.message} ${value.stack} ${body ? new TextDecoder().decode(body) : ''}`;
  };
  const algodClient = () =>
    new NoRedirectHTTPClient(
      'X-Algo-API-Token',
      ALGOD_TOKEN,
      FIXTURE_ALGOD_URL
    );

  afterEach(() => {
    setAllCustomNetworkTokens({});
    setCustomNetworks([]);
  });

  it('the client redacts it in the message and the carried body, keeping the rest', async () => {
    echo(`bad token ${ALGOD_TOKEN}, and again ${ALGOD_TOKEN}`);
    const error = (await algodClient()
      .get('/v2/status')
      .catch((e: unknown) => e)) as NodeError;
    expect(textOf(error)).not.toContain(ALGOD_TOKEN);
    expect(error.message).toBe(
      'Network request error. Received status 400: bad token [redacted], and again [redacted]'
    );
  });

  it('an "already in ledger" answer with the token still reads as already submitted', async () => {
    echo(`transaction already in ledger: txid; token ${ALGOD_TOKEN}`);
    const error = (await algodClient()
      .post('/v2/transactions', new Uint8Array([1]))
      .catch((e: unknown) => e)) as NodeError;
    expect(error.message).not.toContain(ALGOD_TOKEN);
    expect(isAlreadySubmittedError(error)).toBe(true);
  });

  it('getSuggestedParams on a custom network throws and logs it redacted', async () => {
    const cfg = customConfig();
    setCustomNetworks([cfg]);
    setAllCustomNetworkTokens({
      [cfg.id]: { algod: ALGOD_TOKEN, indexer: INDEXER_TOKEN },
    });
    echo(`bad token ${ALGOD_TOKEN}`);
    const error = await NetworkService.getInstance(cfg.id)
      .getSuggestedParams()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(textOf(error)).not.toContain(ALGOD_TOKEN);
    expect((error as Error).message).toContain('[redacted]');
    const logged = [
      ...(console.error as jest.Mock).mock.calls,
      ...(console.warn as jest.Mock).mock.calls,
    ].flat();
    expect(logged.length).toBeGreaterThan(0);
    for (const arg of logged) expect(textOf(arg)).not.toContain(ALGOD_TOKEN);
  });
});

describe('the failure warning', () => {
  const FAILED = '[nodeIdentity] node check failed:';
  const warnings = () =>
    (console.warn as jest.Mock).mock.calls.map((call) =>
      call.map((arg: unknown) =>
        typeof arg === 'string' ? arg : JSON.stringify(arg)
      )
    );

  it('names the service and the HTTP status, never the URL, body or token', async () => {
    answering((url) =>
      url.endsWith('/health')
        ? fakeResponse(
            { message: `down ${INDEXER_TOKEN} at ${FIXTURE_INDEXER_URL}` },
            503
          )
        : undefined
    );
    const error = await failure();
    expect([error.reason, error.service, error.status]).toEqual([
      'bad-response',
      'indexer',
      503,
    ]);
    expect(console.warn).toHaveBeenCalledWith(
      FAILED,
      'bad-response',
      'indexer',
      503
    );
    for (const args of warnings())
      for (const arg of args) {
        expect(arg).not.toMatch(/https?:|fixture\.example|down/);
        expect(arg).not.toContain(INDEXER_TOKEN);
        expect(arg).not.toContain(ALGOD_TOKEN);
      }
  });

  it('says there was no HTTP status when the node was not reached', async () => {
    answering((url) =>
      url.startsWith(FIXTURE_ALGOD_URL)
        ? Promise.reject(new TypeError(`failed ${FIXTURE_ALGOD_URL}`))
        : undefined
    );
    const error = await failure();
    expect(error.status).toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(
      FAILED,
      'unreachable',
      'algod',
      'no HTTP status'
    );
    for (const args of warnings())
      for (const arg of args) expect(arg).not.toMatch(/https?:/);
  });
});
