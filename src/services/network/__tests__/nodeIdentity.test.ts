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
import {
  checkNodeIdentity,
  NODE_RETRY_DELAY_MS,
  NodeCheckError,
} from '../nodeIdentity';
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

/** Runs the check on fake timers, past the retry pause, to its result. */
async function settled(): Promise<unknown> {
  jest.useFakeTimers();
  const result = checkNodeIdentity(input).then(
    () => 'passed',
    (error: unknown) => error
  );
  await jest.advanceTimersByTimeAsync(NODE_RETRY_DELAY_MS);
  return result;
}

async function failure(): Promise<NodeCheckError> {
  const error = await settled();
  if (error === 'passed') throw new Error('the check passed');
  expect(error).toBeInstanceOf(NodeCheckError);
  return error as NodeCheckError;
}

/** How many requests went to URLs ending in `suffix`. */
const requestsTo = (suffix: string) =>
  mockFetch.mock.calls.filter(([url]) => (url as string).endsWith(suffix))
    .length;

/** Answers as `nodesAnswering()` except where `override` returns a response. */
function answering(
  override: (url: string, init: { signal: AbortSignal }) => unknown
) {
  const base = nodesAnswering();
  mockFetch.mockImplementation(
    async (url: string, init: { signal: AbortSignal }) => {
      const response = override(url, init);
      return response === undefined ? base(url) : response;
    }
  );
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

it.each([
  ['answers 503', () => fakeResponse({}, 503)],
  [
    'is unreachable',
    () => Promise.reject(new TypeError('Network request failed')),
  ],
])(
  'an indexer on another chain is a mismatch even when the algod %s',
  async (_name, algod) => {
    answering((url) => {
      if (url.endsWith('/v2/transactions/params')) return algod();
      if (url.includes('/v2/blocks/'))
        return fakeResponse({
          'genesis-hash': OTHER_HASH,
          'genesis-id': 'x-v1',
        });
      return undefined;
    });
    const error = await failure();
    expect([error.reason, error.service]).toEqual(['mismatch', 'indexer']);
    // Both failures are logged, the algod's included.
    for (const service of ['algod', 'indexer'])
      expect(console.warn).toHaveBeenCalledWith(
        '[nodeIdentity] node check failed:',
        expect.any(String),
        service,
        expect.anything()
      );
  }
);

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
  expect([error.reason, error.service]).toEqual(['unavailable', 'algod']);
  expect(error.message).toBe(
    'The algod node is busy or unavailable. Try again.'
  );
  const everything = `${error.message} ${error.stack} ${JSON.stringify(error)}`;
  expect(everything).not.toContain(ALGOD_TOKEN);
  expect(everything).not.toContain('algod.fixture.example');
});

describe('a busy node gets one retry', () => {
  /** Answers `status` to the first `times` requests ending in `suffix`. */
  function failingFirst(suffix: string, status: number | 'network', times = 1) {
    let left = times;
    answering((url) => {
      if (!url.endsWith(suffix) || left <= 0) return undefined;
      left -= 1;
      return status === 'network'
        ? Promise.reject(new TypeError('Network request failed'))
        : fakeResponse({ message: 'gateway' }, status);
    });
  }

  it.each([502, 503, 504])(
    'a %i and then a 200 passes, after a pause',
    async (status) => {
      failingFirst('/v2/transactions/params', status);
      await expect(settled()).resolves.toBe('passed');
      expect(requestsTo('/v2/transactions/params')).toBe(2);
    }
  );

  it.each([504, 'network'] as const)(
    'the second request after a %s waits the retry pause',
    async (status) => {
      jest.useFakeTimers();
      failingFirst('/health', status);
      const result = checkNodeIdentity(input);
      await jest.advanceTimersByTimeAsync(NODE_RETRY_DELAY_MS - 1);
      expect(requestsTo('/health')).toBe(1);
      await jest.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toBeUndefined();
      expect(requestsTo('/health')).toBe(2);
    }
  );

  it('a network error and then a 200 passes', async () => {
    failingFirst('/health', 'network');
    await expect(settled()).resolves.toBe('passed');
    expect(requestsTo('/health')).toBe(2);
  });

  it('a 504 twice is unavailable, with the status logged', async () => {
    failingFirst('/health', 504, 2);
    const error = await failure();
    expect([error.reason, error.service, error.status]).toEqual([
      'unavailable',
      'indexer',
      504,
    ]);
    expect(error.message).toBe(
      'The indexer node is busy or unavailable. Try again.'
    );
    expect(console.warn).toHaveBeenCalledWith(
      '[nodeIdentity] node check failed:',
      'unavailable',
      'indexer',
      504
    );
    expect(requestsTo('/health')).toBe(2);
  });

  it('a network error twice is unreachable after two requests', async () => {
    failingFirst('/v2/transactions/params', 'network', 2);
    const error = await failure();
    expect([error.reason, error.service]).toEqual(['unreachable', 'algod']);
    expect(requestsTo('/v2/transactions/params')).toBe(2);
  });

  it('a 504 too late in the time bound for a retry is unavailable, with no second request', async () => {
    jest.useFakeTimers();
    let first = true;
    answering((url) => {
      if (!url.endsWith('/v2/transactions/params') || !first) return undefined;
      first = false;
      return new Promise((resolve) =>
        setTimeout(() => resolve(fakeResponse({}, 504)), 9_500)
      );
    });
    const result = checkNodeIdentity(input).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(10_000);
    const error = (await result) as NodeCheckError;
    expect([error.reason, error.service, error.status]).toEqual([
      'unavailable',
      'algod',
      504,
    ]);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(requestsTo('/v2/transactions/params')).toBe(1);
  });

  it('sends no retry once the time bound has passed, even when the pause ends first (an app suspended and resumed)', async () => {
    jest.useFakeTimers();
    let first = true;
    answering((url) => {
      if (!url.endsWith('/v2/transactions/params') || !first) return undefined;
      first = false;
      return new Promise((resolve) =>
        setTimeout(() => resolve(fakeResponse({}, 504)), 8_500)
      );
    });
    const result = checkNodeIdentity(input).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(8_500);
    // Suspended: the wall clock moves on, and no timer runs until it resumes.
    jest.setSystemTime(Date.now() + 20_000);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(requestsTo('/v2/transactions/params')).toBe(1);
    await jest.advanceTimersByTimeAsync(1_000);
    const error = (await result) as NodeCheckError;
    expect([error.reason, error.service, error.status]).toEqual([
      'unavailable',
      'algod',
      504,
    ]);
    expect(requestsTo('/v2/transactions/params')).toBe(1);
  });

  it('a busy answer whose retry runs out of time is unavailable with its status', async () => {
    jest.useFakeTimers();
    let first = true;
    answering((url) => {
      if (!url.endsWith('/v2/transactions/params')) return undefined;
      if (!first) return new Promise(() => {});
      first = false;
      return new Promise((resolve) =>
        setTimeout(() => resolve(fakeResponse({}, 503)), 8_950)
      );
    });
    const result = checkNodeIdentity(input).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(10_000);
    const error = (await result) as NodeCheckError;
    expect(requestsTo('/v2/transactions/params')).toBe(2);
    expect([error.reason, error.service, error.status]).toEqual([
      'unavailable',
      'algod',
      503,
    ]);
  });

  it('a finished check releases its requests', async () => {
    answering((url) =>
      url.endsWith('/v2/transactions/params')
        ? fakeResponse({}, 401)
        : undefined
    );
    await failure();
    for (const [, init] of mockFetch.mock.calls)
      expect((init as { signal: AbortSignal }).signal.aborted).toBe(true);
  });

  it('the time bound aborts the request in flight, which is not retried', async () => {
    jest.useFakeTimers();
    answering((url, init) =>
      url.startsWith(FIXTURE_INDEXER_URL)
        ? new Promise((_resolve, reject) =>
            init.signal.addEventListener('abort', () =>
              reject(new Error('aborted'))
            )
          )
        : undefined
    );
    const result = checkNodeIdentity(input).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(10_000);
    const error = (await result) as NodeCheckError;
    expect([error.reason, error.service]).toEqual(['unreachable', 'indexer']);
    const [, init] = mockFetch.mock.calls.find(([url]) =>
      (url as string).endsWith('/health')
    )!;
    expect((init as { signal: AbortSignal }).signal.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(requestsTo('/health')).toBe(1);
  });

  it('a block request is retried too', async () => {
    failingFirst('/v2/blocks/42', 503);
    await expect(settled()).resolves.toBe('passed');
    expect(requestsTo('/v2/blocks/42')).toBe(2);
  });

  it.each([
    ['a 401', () => fakeResponse({}, 401), 'unauthorized'],
    ['a 403', () => fakeResponse({}, 403), 'unauthorized'],
    ['a 404', () => fakeResponse({}, 404), 'bad-response'],
    ['a 500', () => fakeResponse({}, 500), 'unavailable'],
    [
      'a redirect',
      () =>
        fakeResponse('', 302, { headers: { location: 'https://x.example' } }),
      'redirect',
    ],
    [
      'a mismatch',
      () => fakeResponse({ 'genesis-hash': OTHER_HASH, 'genesis-id': 'x-v1' }),
      'mismatch',
    ],
    ['a bad body', () => fakeResponse('not json'), 'bad-response'],
  ])('%s makes one request only', async (_name, respond, reason) => {
    answering((url) =>
      url.endsWith('/v2/transactions/params') ? respond() : undefined
    );
    const error = await failure();
    expect([error.reason, error.service]).toEqual([reason, 'algod']);
    expect(requestsTo('/v2/transactions/params')).toBe(1);
  });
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
      'unavailable',
      'indexer',
      503,
    ]);
    expect(console.warn).toHaveBeenCalledWith(
      FAILED,
      'unavailable',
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
