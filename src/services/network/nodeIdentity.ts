/**
 * The node check for a custom network, run on add, on an edit that changes a
 * URL or token, on every switch to it, and in the background at launch. The
 * algod (`/v2/transactions/params`) and the indexer (the block at its
 * `/health` round) must both answer, with no redirect, as the expected genesis
 * ID and hash. A request the node didn't reach, or that a gateway answered
 * 502, 503 or 504, is sent once more after a short pause. Errors carry a fixed
 * message: never the node's body, the URL or a token.
 */
import { NetworkError, type NetworkConfiguration } from '@/types/network';
import { withTimeout } from '@/utils/withTimeout';
import { errorKind } from '@/utils/logRedaction';
import { getCustomNetworkTokens } from './customNetworkTokens';
import {
  fetchNoRedirect,
  RedirectRefusedError,
  type NoRedirectResponse,
} from './noRedirectFetch';

export const NODE_CHECK_TIMEOUT_MS = 10_000;
/** The pause before a node request's one retry. */
export const NODE_RETRY_DELAY_MS = 1_000;

export type NodeService = 'algod' | 'indexer';
export type NodeCheckReason =
  | 'unreachable'
  | 'unauthorized'
  | 'insecure-redirect'
  | 'redirect'
  | 'mismatch'
  | 'no-blocks'
  | 'bad-response'
  | 'unavailable'
  | 'tokens-unreadable';

export interface ReportedGenesis {
  genesisId: string;
  genesisHash: string;
}

function messageFor(
  reason: NodeCheckReason,
  service: NodeService | undefined,
  reported: ReportedGenesis | undefined
): string {
  const node = `The ${service ?? 'algod'} node`;
  switch (reason) {
    case 'unreachable':
      return `Couldn't reach the ${service ?? 'algod'} node. Check the URL and your connection.`;
    case 'unauthorized':
      return `${node} refused the token.`;
    case 'insecure-redirect':
      return `${node} redirected to an insecure address.`;
    case 'redirect':
      return `${node} redirected to another address. Enter the node's own address.`;
    case 'mismatch':
      return `${node} is on a different network (genesis ID ${reported?.genesisId ?? '?'}, hash ${reported?.genesisHash ?? '?'}).`;
    case 'no-blocks':
      return 'The indexer has no blocks yet.';
    case 'bad-response':
      return `${node} gave an unexpected answer.`;
    case 'unavailable':
      return `${node} is busy or unavailable. Try again.`;
    case 'tokens-unreadable':
      return "Couldn't read saved node tokens. Try again.";
  }
}

/**
 * A failed node check. `reported` is only the node's genesis ID and hash;
 * `status` is the HTTP status of the answer that failed it, when there was one.
 */
export class NodeCheckError extends NetworkError {
  constructor(
    public readonly reason: NodeCheckReason,
    public readonly service?: NodeService,
    public readonly reported?: ReportedGenesis,
    public readonly status?: number
  ) {
    super(messageFor(reason, service, reported), '', reason);
    this.name = 'NodeCheckError';
  }
}

export interface NodeCheckInput {
  algodUrl: string;
  algodToken: string;
  indexerUrl: string;
  indexerToken: string;
  genesisHash: string;
  genesisId: string;
}

/** A value the node reported, cut to something safe to show. */
function shown(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/[^\x21-\x7E]/g, '').slice(0, 64)
    : '?';
}

/** Gateway answers a public node's front end gives while the node is busy. */
const RETRIED_STATUSES = new Set([502, 503, 504]);

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One node's time bound: its abort signal, the time (ms) it ends, and the
 * status of a busy answer whose retry is still out.
 */
interface Bound {
  signal: AbortSignal;
  deadline: number;
  busy?: number;
}

/**
 * The error for a bound that ended: `unavailable` with its status when the
 * node had answered busy and its retry didn't come back in time, else
 * `unreachable`.
 */
function ended(service: NodeService, bound: Bound): NodeCheckError {
  return bound.busy === undefined
    ? new NodeCheckError('unreachable', service)
    : new NodeCheckError('unavailable', service, undefined, bound.busy);
}

/**
 * One request, never started once the check's time bound has ended: by its
 * abort, or by the clock, since timers can run out of order after the app is
 * suspended. A network error is `undefined`; an ended bound, a refused
 * redirect, a final address on http and a 401 or 403 throw, since a retry
 * can't change them.
 */
async function request(
  service: NodeService,
  url: string,
  headers: Record<string, string>,
  bound: Bound
): Promise<NoRedirectResponse | undefined> {
  const { signal, deadline } = bound;
  if (signal.aborted || Date.now() >= deadline) throw ended(service, bound);
  let response: NoRedirectResponse;
  try {
    response = await fetchNoRedirect(url, { headers, signal });
  } catch (error) {
    if (error instanceof RedirectRefusedError)
      throw new NodeCheckError('redirect', service);
    if (signal.aborted) throw ended(service, bound);
    return undefined;
  }
  if (response.url && !response.url.startsWith('https:'))
    throw new NodeCheckError('insecure-redirect', service);
  if (response.status === 401 || response.status === 403)
    throw new NodeCheckError(
      'unauthorized',
      service,
      undefined,
      response.status
    );
  return response;
}

/**
 * A request, sent once more after a pause when the node wasn't reached or
 * answered 502, 503 or 504, if the pause ends inside the check's time bound.
 * A 5xx still there after that is `unavailable`.
 */
async function get(
  service: NodeService,
  url: string,
  headers: Record<string, string>,
  bound: Bound
): Promise<NoRedirectResponse> {
  let response = await request(service, url, headers, bound);
  if (
    (response === undefined || RETRIED_STATUSES.has(response.status)) &&
    Date.now() + NODE_RETRY_DELAY_MS < bound.deadline
  ) {
    bound.busy = response?.status;
    await pause(NODE_RETRY_DELAY_MS);
    response = await request(service, url, headers, bound);
    if (response === undefined) throw ended(service, bound);
    bound.busy = undefined;
  }
  if (response === undefined) throw new NodeCheckError('unreachable', service);
  if (response.status >= 500)
    throw new NodeCheckError(
      'unavailable',
      service,
      undefined,
      response.status
    );
  return response;
}

/** A response's JSON object body, with its status kept for the log. */
interface Answer {
  body: Record<string, unknown>;
  status: number;
}

async function jsonOf(
  service: NodeService,
  response: NoRedirectResponse
): Promise<Answer> {
  const badResponse = () =>
    new NodeCheckError('bad-response', service, undefined, response.status);
  if (!response.ok) throw badResponse();
  try {
    const body = await response.json();
    if (body && typeof body === 'object')
      return { body: body as Record<string, unknown>, status: response.status };
  } catch {
    // Falls through to bad-response.
  }
  throw badResponse();
}

function compare(
  service: NodeService,
  { body, status }: Answer,
  expected: { genesisHash: string; genesisId: string }
): void {
  const genesisHash = body['genesis-hash'];
  const genesisId = body['genesis-id'];
  if (typeof genesisHash !== 'string' || typeof genesisId !== 'string')
    throw new NodeCheckError('bad-response', service, undefined, status);
  if (genesisHash !== expected.genesisHash || genesisId !== expected.genesisId)
    throw new NodeCheckError(
      'mismatch',
      service,
      { genesisId: shown(genesisId), genesisHash: shown(genesisHash) },
      status
    );
}

async function checkAlgod(input: NodeCheckInput, bound: Bound): Promise<void> {
  const headers: Record<string, string> = input.algodToken
    ? { 'X-Algo-API-Token': input.algodToken }
    : {};
  const response = await get(
    'algod',
    `${input.algodUrl}/v2/transactions/params`,
    headers,
    bound
  );
  compare('algod', await jsonOf('algod', response), input);
}

async function checkIndexer(
  input: NodeCheckInput,
  bound: Bound
): Promise<void> {
  const headers: Record<string, string> = input.indexerToken
    ? { 'X-Indexer-API-Token': input.indexerToken }
    : {};
  // The health round, not block 1: an indexer started after genesis holds no
  // block 1.
  const health = await get(
    'indexer',
    `${input.indexerUrl}/health`,
    headers,
    bound
  );
  if (health.status === 404)
    throw new NodeCheckError('no-blocks', 'indexer', undefined, 404);
  const answer = await jsonOf('indexer', health);
  const round = answer.body.round;
  if (typeof round !== 'number' || !Number.isSafeInteger(round) || round <= 0)
    throw new NodeCheckError('no-blocks', 'indexer', undefined, answer.status);
  const block = await get(
    'indexer',
    `${input.indexerUrl}/v2/blocks/${round}`,
    headers,
    bound
  );
  compare('indexer', await jsonOf('indexer', block), input);
}

/**
 * One node's check, bounded at NODE_CHECK_TIMEOUT_MS. The bound aborts the
 * request in flight and stops any later one (a retry, the indexer's block),
 * so a check that has ended sends nothing more. A finished check aborts too,
 * releasing any answer it didn't read.
 */
function bounded(
  service: NodeService,
  check: (bound: Bound) => Promise<void>
): Promise<void> {
  const controller = new AbortController();
  const bound: Bound = {
    signal: controller.signal,
    deadline: Date.now() + NODE_CHECK_TIMEOUT_MS,
  };
  return withTimeout(check(bound), NODE_CHECK_TIMEOUT_MS, () => {
    controller.abort();
    return ended(service, bound);
  }).finally(() => controller.abort());
}

/**
 * Both nodes, in parallel. Throws NodeCheckError: a mismatch from either node
 * first, since it says the network is wrong, else the algod's; logs each
 * failure with only the error's kind, the service and the HTTP status (fixed
 * words and a number: never the URL, the body or a token).
 */
export async function checkNodeIdentity(input: NodeCheckInput): Promise<void> {
  const results = await Promise.allSettled([
    bounded('algod', (bound) => checkAlgod(input, bound)),
    bounded('indexer', (bound) => checkIndexer(input, bound)),
  ]);
  const services: NodeService[] = ['algod', 'indexer'];
  const errors: NodeCheckError[] = [];
  for (let index = 0; index < results.length; index++) {
    const result = results[index];
    if (result.status === 'rejected') {
      const error =
        result.reason instanceof NodeCheckError
          ? result.reason
          : new NodeCheckError('bad-response');
      console.warn(
        '[nodeIdentity] node check failed:',
        error.reason,
        error.service ?? services[index],
        typeof error.status === 'number' ? error.status : 'no HTTP status'
      );
      if (!(result.reason instanceof NodeCheckError))
        console.warn('[nodeIdentity] unexpected:', errorKind(result.reason));
      errors.push(error);
    }
  }
  if (errors.length > 0)
    throw errors.find((error) => error.reason === 'mismatch') ?? errors[0];
}

/** The check for an installed custom network, with its saved tokens. */
export function assertCustomNodeIdentity(
  cfg: NetworkConfiguration
): Promise<void> {
  const tokens = getCustomNetworkTokens(cfg.id);
  return checkNodeIdentity({
    algodUrl: cfg.algod.url,
    algodToken: tokens.algod,
    indexerUrl: cfg.indexer.url,
    indexerToken: tokens.indexer,
    genesisHash: cfg.genesisHash,
    genesisId: cfg.genesisId,
  });
}
