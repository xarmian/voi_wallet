import {
  NETWORK_REGISTRY,
  chainIdFor,
  networkByAlias,
} from '@/services/network/config';
import { NetworkConfiguration } from '@/types/network';
import Constants from 'expo-constants';
import { WalletConnectConfig, WalletConnectChainData } from './types';

const resolveWalletConnectProjectId = (): string => {
  const fromEnv =
    process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID ||
    process.env.WALLETCONNECT_PROJECT_ID;
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }

  const extra = (Constants?.expoConfig?.extra ??
    (Constants as any)?.manifest2?.extra ??
    {}) as Record<string, unknown>;

  const fromExtra = extra['walletConnectProjectId'];
  if (typeof fromExtra === 'string' && fromExtra.trim().length > 0) {
    return fromExtra.trim();
  }

  throw new Error(
    'WalletConnect project ID is not configured. Set EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID (recommended) or WALLETCONNECT_PROJECT_ID, or provide extra.walletConnectProjectId in app config.'
  );
};

export const WALLET_CONNECT_PROJECT_ID = resolveWalletConnectProjectId();

export function chainDataFor(
  cfg: NetworkConfiguration
): WalletConnectChainData {
  return {
    chainId: chainIdFor(cfg),
    name: cfg.walletConnect?.name ?? cfg.name,
    logo: cfg.walletConnect?.logo ?? cfg.iconUrl ?? '',
    rgb: cfg.walletConnect?.rgb ?? '0, 0, 0',
    rpc: cfg.algod.url,
    namespace: 'algorand',
  };
}
export const CHAIN_DATA = NETWORK_REGISTRY.map(chainDataFor);
// Named exports remain for existing protocol callers and tests.
export const VOI_CHAIN_DATA = CHAIN_DATA.find(
  (chain) => chain.chainId === chainIdFor(networkByAlias('voi')!)
)!;
export const ALGORAND_MAINNET_CHAIN_DATA = CHAIN_DATA.find(
  (chain) => chain.chainId === chainIdFor(networkByAlias('algorand')!)
)!;

export const WALLET_METADATA = {
  name: 'Voi Wallet',
  description: 'Mobile wallet for Voi Network and Algorand ecosystem',
  url: 'https://getvoi.app',
  icons: [
    'https://getvoi.app/android-chrome-192x192.png',
    'https://getvoi.app/android-chrome-512x512.png',
  ],
};

export const ALGORAND_METHODS = [
  'algo_accounts',
  'algo_signTxn',
  'algo_signAndPostTxn',
  'algo_signData',
];

// The methods a session request is actually served for (signRequestController).
export const WALLETCONNECT_HANDLED_METHODS = ['algo_signTxn'];

export const ALGORAND_EVENTS = ['accountsChanged', 'chainChanged'];

export const WALLETCONNECT_CONFIG: WalletConnectConfig = {
  projectId: WALLET_CONNECT_PROJECT_ID,
  metadata: WALLET_METADATA,
  chains: CHAIN_DATA,
};

export const DEFAULT_NAMESPACES = {
  algorand: {
    methods: ALGORAND_METHODS,
    events: ALGORAND_EVENTS,
    accounts: [],
    chains: NETWORK_REGISTRY.map(chainIdFor),
  },
};
