import { NetworkId } from '@/types/network';
import {
  DEFAULT_NETWORK_ID,
  explorerUrl,
  getNetworkConfig,
} from '@/services/network/config';

export const getTransactionUrl = (
  id: string,
  networkId: NetworkId = DEFAULT_NETWORK_ID
): string => explorerUrl(networkId, 'tx', id);
export const getAddressUrl = (
  address: string,
  networkId: NetworkId = DEFAULT_NETWORK_ID
): string => explorerUrl(networkId, 'address', address);
export const getAssetUrl = (
  id: number,
  networkId: NetworkId = DEFAULT_NETWORK_ID
): string => explorerUrl(networkId, 'asset', id);
export const getBlockUrl = (
  round: number,
  networkId: NetworkId = DEFAULT_NETWORK_ID
): string => explorerUrl(networkId, 'block', round);
export const getBlockExplorerUrl = (networkId: NetworkId): string =>
  getNetworkConfig(networkId).explorer.tx.replace(
    /\/(?:tx|transaction)\/\{id\}$/,
    ''
  );
export const getBlockExplorerName = (networkId: NetworkId): string =>
  getNetworkConfig(networkId).explorer.name;
