import { withTimeout } from '@/utils/withTimeout';

/** The network service's own request limit. */
export const NODE_READ_TIMEOUT_MS = 15_000;

/**
 * Bound a node read, which the SDK leaves waiting on a silent node. For reads
 * only: a send that times out may still have reached the network.
 *
 * Screens show this text as it is, and errorMapping recognizes 'timed out'
 * even after a caller wraps the message, so keep the wording.
 */
export function boundedNodeRead<T>(request: Promise<T>): Promise<T> {
  return withTimeout(
    request,
    NODE_READ_TIMEOUT_MS,
    () => new Error('The network request timed out')
  );
}
