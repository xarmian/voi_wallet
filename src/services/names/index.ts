import { EnvoiService } from '@/services/envoi';
import { getActiveNetworkId } from '@/services/network/activeNetwork';
import { getNetworkConfig } from '@/services/network/config';
import type { NetworkId } from '@/types/network';
import { NfdNameService } from './nfd';
import type { NameProvider } from './types';

export * from './types';

export function getNameProvider(
  id: NetworkId | undefined
): NameProvider | null {
  if (id === undefined) return null;
  const { envoi, names } = getNetworkConfig(id).capabilities;
  if (envoi) return EnvoiService.forNetwork(id);
  if (names?.provider === 'nfd') return NfdNameService.forNetwork(id);
  return null;
}

export function getActiveNameProvider(): NameProvider | null {
  return getNameProvider(getActiveNetworkId());
}
