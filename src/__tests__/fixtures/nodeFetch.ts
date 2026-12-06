/**
 * Stand-in responses for `fetch` from expo/fetch, and a node pair that answers
 * the identity check with a given genesis. Tests mock expo/fetch with
 * `jest.mock('expo/fetch', () => ({ fetch: (...a) => mockFetch(...a) }))`.
 */
import { FIXTURE_GENESIS_HASH, FIXTURE_GENESIS_ID } from './customNetwork';

export interface FakeResponse {
  status: number;
  ok: boolean;
  statusText: string;
  url: string;
  headers: { forEach: (fn: (value: string, key: string) => void) => void };
  json: () => Promise<unknown>;
  text: () => Promise<string>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

export function fakeResponse(
  body: unknown,
  status = 200,
  options: { url?: string; headers?: Record<string, string> } = {}
): FakeResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const headers = options.headers ?? {};
  return {
    status,
    ok: status >= 200 && status < 300,
    statusText: '',
    url: options.url ?? '',
    headers: {
      forEach: (fn) =>
        Object.entries(headers).forEach(([key, value]) => fn(value, key)),
    },
    json: async () => JSON.parse(text),
    text: async () => text,
    arrayBuffer: async () => {
      const bytes = new TextEncoder().encode(text);
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      ) as ArrayBuffer;
    },
  };
}

/**
 * An algod and indexer that both answer as the given chain. The indexer's
 * health reports `round`, and only that block (not block 1) is held.
 */
export function nodesAnswering(
  genesis: { hash?: string; id?: string } = {},
  round = 42
) {
  const hash = genesis.hash ?? FIXTURE_GENESIS_HASH;
  const id = genesis.id ?? FIXTURE_GENESIS_ID;
  return async (url: string): Promise<FakeResponse> => {
    const path = new URL(url).pathname;
    if (path.endsWith('/v2/transactions/params'))
      return fakeResponse({
        'genesis-hash': hash,
        'genesis-id': id,
        'last-round': round,
        fee: 0,
        'min-fee': 1000,
        'consensus-version': 'fixture',
      });
    if (path.endsWith('/health'))
      return fakeResponse({ round, 'db-available': true });
    if (path.endsWith(`/v2/blocks/${round}`))
      return fakeResponse({ 'genesis-hash': hash, 'genesis-id': id, round });
    return fakeResponse({ message: 'not found' }, 404);
  };
}
