import { chainIdFor, getNetworkConfig } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import { CHAIN_DATA } from '../config';

// The CHAIN_DATA entries of the two mainnets, the same objects, for tests that
// name a chain. Production code finds chains through the registry.
const chainDataOf = (id: string) =>
  CHAIN_DATA.find(
    (chain) => chain.chainId === chainIdFor(getNetworkConfig(id))
  )!;

export const VOI_CHAIN_DATA = chainDataOf(NetworkId.VOI_MAINNET);
export const ALGORAND_MAINNET_CHAIN_DATA = chainDataOf(
  NetworkId.ALGORAND_MAINNET
);
