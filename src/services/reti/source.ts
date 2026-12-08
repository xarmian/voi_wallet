/**
 * Where Réti reads go: the network's own nodes and its configured registry.
 */
import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { getNetworkConfig } from '@/services/network/config';
import type { NetworkConfiguration, NetworkId } from '@/types/network';

export interface RetiSource {
  networkId: NetworkId;
  registryAppId: bigint;
  /** The registry's application account, which creates every pool. */
  registryAddress: string;
  /** Base64, as the network's configuration holds it. */
  genesisHash: string;
  algod: algosdk.Algodv2;
  indexer: algosdk.Indexer;
}

/** A source from explicit clients, or null without the reti capability. */
export function retiSourceFromClients(
  config: NetworkConfiguration,
  algod: algosdk.Algodv2,
  indexer: algosdk.Indexer
): RetiSource | null {
  const reti = config.capabilities.reti;
  if (!reti) return null;
  const registryAppId = BigInt(reti.registryAppId);
  return {
    networkId: config.id,
    registryAppId,
    registryAddress: algosdk.getApplicationAddress(registryAppId).toString(),
    genesisHash: config.genesisHash,
    algod,
    indexer,
  };
}

/** The network's source, or null when it has no Réti registry. */
export function retiSourceFor(networkId: NetworkId): RetiSource | null {
  const config = getNetworkConfig(networkId);
  if (!config.capabilities.reti) return null;
  const service = NetworkService.getInstance(networkId);
  return retiSourceFromClients(
    config,
    service.getAlgodClient(),
    service.getIndexerClient()
  );
}
