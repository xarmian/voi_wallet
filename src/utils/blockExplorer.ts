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
export const getBlockExplorerUrl = (networkId: NetworkId): string =>
  getNetworkConfig(networkId).explorer.tx.replace(
    /\/(?:tx|transaction)\/\{id\}$/,
    ''
  );
