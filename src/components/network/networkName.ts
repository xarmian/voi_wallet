import { getNetworkConfig } from '@/services/network/config';
import type { NetworkId } from '@/types/network';

/** A network's display name, or its id when the registry doesn't know it. */
export function networkName(id: NetworkId): string {
  try {
    return getNetworkConfig(id).name;
  } catch {
    return id;
  }
}
