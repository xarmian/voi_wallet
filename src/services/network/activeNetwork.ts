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
