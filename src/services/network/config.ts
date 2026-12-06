import { Buffer } from 'buffer';
import {
  NetworkId,
  NetworkCapabilities,
  NetworkConfiguration,
  NetworkFeatures,
} from '@/types/network';

export const NETWORK_REGISTRY: readonly NetworkConfiguration[] = [
  {
    id: NetworkId.VOI_MAINNET,
    name: 'Voi Network',
    shortName: 'Voi',
    kind: 'mainnet',
    color: '#8B5CF6',
    nativeToken: 'VOI',
    nativeTokenName: 'Voi',
    nativeDecimals: 6,
    nativeTokenImage: require('../../../assets/voi-token.png'),
    iconUrl: 'https://voirewards.com/voi_logo.png',
    algod: { url: 'https://mainnet-api.voi.nodely.dev', token: '', port: 443 },
    indexer: {
      url: 'https://mainnet-idx.voi.nodely.dev',
      token: '',
      port: 443,
    },
    genesisId: 'voimain-v1.0',
    genesisHash: 'r20fSQI8gWe/kFZziNonSPCXLwcQmH/nxROvnnueWOk=',
    explorer: {
      name: 'Voi Explorer',
      tx: 'https://block.voi.network/explorer/transaction/{id}',
      address: 'https://block.voi.network/explorer/address/{address}',
      asset: 'https://block.voi.network/explorer/asset/{id}',
      block: 'https://block.voi.network/explorer/block/{round}',
    },
    uriAliases: ['voi'],
    uriSchemes: ['voi'],
    scanOnRestore: true,
    walletConnect: {
      name: 'Voi Network',
      logo: 'https://voi.network/voi-logo.svg',
      rgb: '0, 122, 255',
    },
    capabilities: {
      arc200: true,
      mimir: { apiUrl: 'https://voi-mainnet-mimirapi.voirewards.com' },
      envoi: { apiUrl: 'https://api.envoi.sh' },
      pricing: { provider: 'voirewards', apiUrl: 'https://voirewards.com/api' },
      swap: { provider: 'snowball', defaultOutputAssetId: 302190 },
      nfts: {
        arc72IndexerUrl:
          'https://voi-mainnet-mimirapi.voirewards.com/nft-indexer/v1',
      },
      claims: true,
      messaging: { storageScope: '' },
      discover: { url: 'https://voirewards.com/discover' },
    },
  },
  {
    id: NetworkId.ALGORAND_MAINNET,
    name: 'Algorand',
    shortName: 'Algorand',
    kind: 'mainnet',
    color: '#059669',
    nativeToken: 'ALGO',
    nativeTokenName: 'ALGO',
    nativeDecimals: 6,
    nativeTokenImage: require('../../../assets/algo-token.png'),
    iconUrl: 'https://algorand.foundation/logo.png',
    algod: { url: 'https://mainnet-api.4160.nodely.dev', token: '', port: 443 },
    indexer: {
      url: 'https://mainnet-idx.4160.nodely.dev',
      token: '',
      port: 443,
    },
    genesisId: 'mainnet-v1.0',
    genesisHash: 'wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=',
    explorer: {
      name: 'Allo Explorer',
      tx: 'https://allo.info/tx/{id}',
      address: 'https://allo.info/account/{address}',
      asset: 'https://allo.info/asset/{id}',
      block: 'https://allo.info/block/{round}',
    },
    uriAliases: ['algorand'],
    uriSchemes: ['algorand', 'perawallet'],
    walletConnectV1ChainIds: [416001, 4160],
    scanOnRestore: true,
    walletConnect: {
      name: 'Algorand Mainnet',
      logo: 'https://algorand.co/hubfs/Website-2024/Typography/algorand-logo-dark.svg',
      rgb: '0, 0, 0',
    },
    capabilities: {
      pricing: { provider: 'vestige', apiUrl: 'https://api.vestigelabs.org' },
      swap: { provider: 'deflex', defaultOutputAssetId: 31566704 },
    },
  },
  // Shown only with "Show test networks" (isNetworkAvailable). Genesis hash
  // and id checked against the node's /v2/transactions/params on 12-06.
  {
    id: 'algorand-testnet',
    name: 'Algorand Testnet',
    shortName: 'Algorand',
    kind: 'testnet',
    color: '#F59E0B',
    nativeToken: 'ALGO',
    nativeTokenName: 'Test ALGO',
    nativeDecimals: 6,
    nativeTokenImage: require('../../../assets/algo-token.png'),
    algod: { url: 'https://testnet-api.4160.nodely.dev', token: '', port: 443 },
    indexer: {
      url: 'https://testnet-idx.4160.nodely.dev',
      token: '',
      port: 443,
    },
    genesisId: 'testnet-v1.0',
    genesisHash: 'SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=',
    explorer: {
      name: 'Lora',
      tx: 'https://lora.algokit.io/testnet/transaction/{id}',
      address: 'https://lora.algokit.io/testnet/account/{address}',
      asset: 'https://lora.algokit.io/testnet/asset/{id}',
      block: 'https://lora.algokit.io/testnet/block/{round}',
    },
    uriAliases: ['algorand-testnet'],
    uriSchemes: [],
    scanOnRestore: false,
    walletConnect: {
      name: 'Algorand Testnet',
      logo: 'https://algorand.co/hubfs/Website-2024/Typography/algorand-logo-dark.svg',
      rgb: '0, 0, 0',
    },
    capabilities: {},
  },
];

export const DEFAULT_NETWORK_ID = NETWORK_REGISTRY[0].id;
export const NETWORK_CONFIGURATIONS: Record<NetworkId, NetworkConfiguration> =
  Object.fromEntries(NETWORK_REGISTRY.map((cfg) => [cfg.id, cfg]));
/**
 * Every registry id, test networks included. What the person can use now is
 * getAvailableNetworks().
 */
export const AVAILABLE_NETWORKS = NETWORK_REGISTRY.map((cfg) => cfg.id);
export function getNetworkConfig(id: NetworkId): NetworkConfiguration {
  const cfg = NETWORK_REGISTRY.find((network) => network.id === id);
  if (!cfg) throw new Error(`Network configuration not found for ${id}`);
  return cfg;
}
export function chainIdFor(cfg: NetworkConfiguration): string {
  return (
    'algorand:' +
    cfg.genesisHash
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
      .slice(0, 32)
  );
}
export function networkByGenesisHashHex(
  hex: string
): NetworkConfiguration | undefined {
  return NETWORK_REGISTRY.find(
    (cfg) =>
      Buffer.from(cfg.genesisHash, 'base64').toString('hex') ===
      hex.toLowerCase()
  );
}
export function networkByChainId(
  chainId: string
): NetworkConfiguration | undefined {
  return NETWORK_REGISTRY.find((cfg) => chainIdFor(cfg) === chainId);
}
export function networkByAlias(
  alias: string
): NetworkConfiguration | undefined {
  return NETWORK_REGISTRY.find((cfg) =>
    [cfg.id, cfg.genesisId, ...cfg.uriAliases].includes(alias.toLowerCase())
  );
}
/** The network an ARC-0090 URI scheme means when the URI names none. */
export function networkByUriScheme(
  scheme: string
): NetworkConfiguration | undefined {
  return NETWORK_REGISTRY.find((cfg) =>
    cfg.uriSchemes.includes(scheme.toLowerCase())
  );
}
export function explorerUrl(
  id: NetworkId,
  kind: 'tx' | 'address' | 'asset' | 'block',
  value: string | number
): string {
  return getNetworkConfig(id).explorer[kind].replace(
    /\{(?:id|address|round)\}/g,
    String(value)
  );
}
export function isFeatureAvailable(
  id: NetworkId,
  feature: keyof NetworkFeatures
): boolean {
  const capabilities = getNetworkConfig(id).capabilities;
  return !!capabilities[feature === 'arc72' ? 'nfts' : feature];
}
export function getNetworksWithFeature(
  feature: keyof NetworkFeatures
): NetworkId[] {
  return AVAILABLE_NETWORKS.filter((id) => isFeatureAvailable(id, feature));
}
/**
 * The first registry network that declares a capability, for features that
 * serve one network whichever is active (claims, friends, Mimir lookups).
 */
export function networkWithCapability(
  capability: keyof NetworkCapabilities
): NetworkId | undefined {
  return NETWORK_REGISTRY.find((cfg) => cfg.capabilities[capability])?.id;
}
let testNetworksShown: () => boolean = () => false;
/**
 * Where "Show test networks" is read from. networkStore registers the
 * setting; until then test networks are hidden. The registry imports no store.
 */
export function setTestNetworksShownResolver(resolver: () => boolean): void {
  testNetworksShown = resolver;
}
/**
 * Whether the person can use this network now: every mainnet in the registry
 * is; a test network only while "Show test networks" is on. An unknown id is
 * not available.
 */
export function isNetworkAvailable(id: NetworkId): boolean {
  const kind = NETWORK_REGISTRY.find((cfg) => cfg.id === id)?.kind;
  return kind === 'mainnet' || (kind === 'testnet' && testNetworksShown());
}
/** The networks the person can use now, in registry order. */
export function getAvailableNetworks(): NetworkId[] {
  return NETWORK_REGISTRY.filter((cfg) => isNetworkAvailable(cfg.id)).map(
    (cfg) => cfg.id
  );
}
export function getNetworkDisplayName(id: NetworkId): string {
  return getNetworkConfig(id).name;
}
export function getNetworkCurrency(id: NetworkId): string {
  return getNetworkConfig(id).nativeToken;
}

export function validateRegistry(
  registry: readonly NetworkConfiguration[] = NETWORK_REGISTRY
): void {
  const ids = new Set<string>();
  const hashes = new Set<string>();
  const chains = new Set<string>();
  const v1Chains = new Set<number>();
  const schemes = new Set<string>();
  const https = (url: string) => {
    if (new URL(url).protocol !== 'https:')
      throw new Error('Network URLs must use https');
  };
  for (const cfg of registry) {
    const hash = Buffer.from(cfg.genesisHash, 'base64').toString('hex');
    const chain = chainIdFor(cfg);
    if (ids.has(cfg.id) || hashes.has(hash) || chains.has(chain))
      throw new Error('Duplicate network identity');
    ids.add(cfg.id);
    hashes.add(hash);
    chains.add(chain);
    for (const scheme of cfg.uriSchemes) {
      if (schemes.has(scheme)) throw new Error('Duplicate URI scheme');
      schemes.add(scheme);
    }
    for (const id of cfg.walletConnectV1ChainIds ?? []) {
      if (v1Chains.has(id)) throw new Error('Duplicate v1 chain id');
      v1Chains.add(id);
    }
    const c = cfg.capabilities;
    if (c.claims && !c.mimir) throw new Error('Claims require Mimir');
    if (c.messaging && (!c.mimir || !c.envoi))
      throw new Error('Messaging requires Mimir and Envoi');
    [
      cfg.algod.url,
      cfg.indexer.url,
      cfg.explorer.tx,
      cfg.explorer.address,
      cfg.explorer.asset,
      cfg.explorer.block,
    ].forEach(https);
    [
      cfg.iconUrl,
      cfg.walletConnect?.logo,
      c.mimir?.apiUrl,
      c.envoi?.apiUrl,
      c.pricing?.apiUrl,
      c.nfts?.arc72IndexerUrl,
      c.discover?.url,
    ].forEach((url) => {
      if (url !== undefined) https(url);
    });
  }
}
if (
  (typeof __DEV__ !== 'undefined' && __DEV__) ||
  process.env.NODE_ENV === 'test'
)
  validateRegistry();
