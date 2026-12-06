import { DEFAULT_NETWORK_ID, getNetworkConfig } from './config';

let resolveActiveNetwork: (() => string) | undefined;
export function setActiveNetworkResolver(resolver: () => string): void {
  resolveActiveNetwork = resolver;
}
export function getActiveNetworkId(): string {
  return resolveActiveNetwork?.() ?? DEFAULT_NETWORK_ID;
}
export class NetworkChangedError extends Error {
  constructor(networkId: string) {
    super(
      `The network changed to ${getNetworkConfig(networkId).name}. Nothing was signed or sent.`
    );
    this.name = 'NetworkChangedError';
  }
}
export function assertActiveNetwork(id: string): void {
  const active = getActiveNetworkId();
  if (active !== id) throw new NetworkChangedError(active);
}
/** A signing request that names no network: it is refused, never guessed. */
export class RequestNetworkMissingError extends Error {
  constructor() {
    super('This request names no network. Nothing was signed or sent.');
    this.name = 'RequestNetworkMissingError';
  }
}
/**
 * The request's network, which must be named and must be the active one.
 * Throws RequestNetworkMissingError when it is missing and NetworkChangedError
 * when it isn't active.
 */
export function requireRequestNetwork(
  id: string | null | undefined
): asserts id is string {
  if (!id) throw new RequestNetworkMissingError();
  assertActiveNetwork(id);
}
