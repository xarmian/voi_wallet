import { Buffer } from 'buffer';
import {
  NetworkId,
  NetworkCapabilities,
  NetworkConfiguration,
  NetworkFeatures,
} from '@/types/network';

/**
 * Voi's numeric chain id over WalletConnect v1, which has no genesis hashes:
 * "VOI" in ASCII. No published chain list assigns it.
 */
export const VOI_V1_CHAIN_ID = 5656393;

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
    walletConnectV1ChainIds: [VOI_V1_CHAIN_ID],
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
        provider: 'arc72',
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
      pricing: {
        provider: 'pera',
        apiUrl: 'https://mainnet.api.perawallet.app/v1',
      },
      nfts: { provider: 'asa' },
      assetMetadata: {
        provider: 'pera',
        apiUrl: 'https://mainnet.api.perawallet.app/v1',
        explorerAssetUrl: 'https://explorer.perawallet.app/asset/{id}',
      },
      swap: { provider: 'deflex', defaultOutputAssetId: 31566704 },
      names: { provider: 'nfd', apiUrl: 'https://api.nf.domains' },
      reti: { registryAppId: 2714516089, nfdApiUrl: 'https://api.nf.domains' },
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
    capabilities: {
      names: { provider: 'nfd', apiUrl: 'https://api.testnet.nf.domains' },
      reti: {
        registryAppId: 734834614,
        nfdApiUrl: 'https://api.testnet.nf.domains',
      },
    },
  },
];

export const DEFAULT_NETWORK_ID = NETWORK_REGISTRY[0].id;
/**
 * The built-in networks by id. Built-ins only: custom networks are found with
 * getNetworkConfig/findNetworkConfig.
 */
export const NETWORK_CONFIGURATIONS: Record<NetworkId, NetworkConfiguration> =
  Object.fromEntries(NETWORK_REGISTRY.map((cfg) => [cfg.id, cfg]));
/**
 * Every built-in id, test networks included (no custom networks). What the
 * person can use now is getAvailableNetworks() and getSelectableNetworks().
 */
export const AVAILABLE_NETWORKS = NETWORK_REGISTRY.map((cfg) => cfg.id);

/** Networks the person added (Settings > Network), in the order added. */
let customNetworks: readonly NetworkConfiguration[] = [];
let allCache: readonly NetworkConfiguration[] = NETWORK_REGISTRY;
const customListeners = new Set<() => void>();

/** The built-in networks, then the custom ones in the order added. */
export function allNetworks(): readonly NetworkConfiguration[] {
  return allCache;
}
export function findNetworkConfig(
  id: NetworkId
): NetworkConfiguration | undefined {
  return allCache.find((network) => network.id === id);
}
export function getNetworkConfig(id: NetworkId): NetworkConfiguration {
  const cfg = findNetworkConfig(id);
  if (!cfg) throw new Error(`Network configuration not found for ${id}`);
  return cfg;
}

export const MAX_CUSTOM_NETWORKS = 5;
/** Every sentence that names a custom network carries this. */
export const UNVERIFIED_SUFFIX = ' (Unverified)';
export const CUSTOM_NETWORK_COLOR = '#64748B';

/** What a custom network is built from (no tokens: they live elsewhere). */
export interface CustomNetworkEntry {
  id: NetworkId;
  /** The label the person gave it. */
  name: string;
  nativeToken: string;
  genesisId: string;
  genesisHash: string;
  algodUrl: string;
  indexerUrl: string;
}

/** A custom network's id: fixed by its genesis hash, so re-adding keeps it. */
export function customNetworkId(genesisHashB64: string): NetworkId {
  return (
    'custom-' +
    Buffer.from(genesisHashB64, 'base64').toString('hex').slice(0, 16)
  );
}

/** Standard base64 of exactly 32 bytes that re-encodes to itself. */
export function isCanonicalGenesisHash(value: string): boolean {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length === 32 && bytes.toString('base64') === value;
}

const MAX_NODE_URL_LENGTH = 200;
/**
 * A node URL as it is stored (origin + path, no trailing slash), or null when
 * it isn't https, carries credentials, a query or a fragment, or is too long.
 */
export function normalizeNodeUrl(raw: string): string | null {
  if (raw.length > MAX_NODE_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  // Some URL implementations keep a bare '?' or '#' out of search/hash.
  if (/[?#@]/.test(raw.slice(url.protocol.length + 2))) return null;
  const normalized = (url.origin + url.pathname).replace(/\/+$/, '');
  return normalized.length > MAX_NODE_URL_LENGTH ? null : normalized;
}

function nodePort(url: string): number {
  return Number(new URL(url).port || 443);
}

/** The label rules; a message when `label` breaks one, else undefined. */
export function customLabelProblem(
  label: string,
  others: readonly string[] = []
): string | undefined {
  if (label.length === 0) return 'Enter a name.';
  if (label !== label.trim() || label.length > 24)
    return 'Use 1 to 24 characters.';
  if (/[\u0000-\u001F\u007F-\u009F]/.test(label))
    return 'Use letters, numbers and punctuation.';
  const taken = [
    ...NETWORK_REGISTRY.flatMap((cfg) => [cfg.name, cfg.shortName]),
    ...others,
  ].map((name) => name.toLowerCase());
  if (taken.includes(label.toLowerCase())) return 'That name is taken.';
  return undefined;
}

/** The configuration of a custom network. Tokens are never part of it. */
export function buildCustomNetworkConfig(
  entry: CustomNetworkEntry
): NetworkConfiguration {
  return {
    id: entry.id,
    name: `${entry.name}${UNVERIFIED_SUFFIX}`,
    shortName: entry.name,
    kind: 'custom',
    color: CUSTOM_NETWORK_COLOR,
    nativeToken: entry.nativeToken,
    nativeTokenName: entry.nativeToken,
    nativeDecimals: 6,
    algod: { url: entry.algodUrl, token: '', port: nodePort(entry.algodUrl) },
    indexer: {
      url: entry.indexerUrl,
      token: '',
      port: nodePort(entry.indexerUrl),
    },
    genesisId: entry.genesisId,
    genesisHash: entry.genesisHash,
    explorer: { name: '', tx: '', address: '', asset: '', block: '' },
    uriAliases: [],
    uriSchemes: [],
    scanOnRestore: false,
    capabilities: {},
  };
}

/**
 * Throws unless `list` is a valid set of custom networks beside the built-ins:
 * at most five, each with no capabilities, routes in or explorer, a derived id,
 * a canonical hash, https node URLs, an untaken label, and an identity (id,
 * genesis hash, chain id) no other network has.
 */
export function validateCustomNetworks(
  list: readonly NetworkConfiguration[]
): void {
  if (list.length > MAX_CUSTOM_NETWORKS)
    throw new Error(`Up to ${MAX_CUSTOM_NETWORKS} custom networks`);
  const labels: string[] = [];
  for (const cfg of list) {
    if (cfg.kind !== 'custom') throw new Error('Not a custom network');
    if (!isCanonicalGenesisHash(cfg.genesisHash))
      throw new Error('Invalid genesis hash');
    if (cfg.id !== customNetworkId(cfg.genesisHash))
      throw new Error('Custom network id does not match its genesis hash');
    if (
      Object.keys(cfg.capabilities).length > 0 ||
      cfg.uriAliases.length > 0 ||
      cfg.uriSchemes.length > 0 ||
      cfg.walletConnect !== undefined ||
      cfg.walletConnectV1ChainIds !== undefined ||
      cfg.nativeTokenImage !== undefined ||
      cfg.iconUrl !== undefined
    )
      throw new Error('A custom network has no capabilities or routes in');
    if (Object.values(cfg.explorer).some((value) => value !== ''))
      throw new Error('A custom network has no explorer');
    if (customLabelProblem(cfg.shortName, labels) !== undefined)
      throw new Error('Invalid custom network name');
    if (cfg.name !== `${cfg.shortName}${UNVERIFIED_SUFFIX}`)
      throw new Error('A custom network is named unverified');
    labels.push(cfg.shortName);
    if (!/^[A-Z0-9]{1,8}$/.test(cfg.nativeToken))
      throw new Error('Invalid token symbol');
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(cfg.genesisId))
      throw new Error('Invalid genesis ID');
    for (const endpoint of [cfg.algod, cfg.indexer]) {
      if (normalizeNodeUrl(endpoint.url) !== endpoint.url)
        throw new Error('Invalid node URL');
      if (endpoint.token !== '')
        throw new Error('Node tokens are never part of a configuration');
    }
  }
  validateRegistry([...NETWORK_REGISTRY, ...list]);
}

/**
 * Install the custom networks (replacing any before), then tell every
 * listener. Throws, installing nothing, when the list is invalid.
 */
export function setCustomNetworks(list: readonly NetworkConfiguration[]): void {
  validateCustomNetworks(list);
  customNetworks = Object.freeze(list.map((cfg) => Object.freeze(cfg)));
  allCache = Object.freeze([...NETWORK_REGISTRY, ...customNetworks]);
  for (const listener of [...customListeners]) listener();
}
/** Called after every setCustomNetworks. Returns an unsubscribe function. */
export function onCustomNetworksChanged(listener: () => void): () => void {
  customListeners.add(listener);
  return () => {
    customListeners.delete(listener);
  };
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
/** Any network, custom included, by genesis hash. */
export function networkByGenesisHashHex(
  hex: string
): NetworkConfiguration | undefined {
  return allNetworks().find(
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
  return feature === 'arc72'
    ? capabilities.nfts?.provider === 'arc72'
    : !!capabilities[feature];
}
export function getNetworksWithFeature(
  feature: keyof NetworkFeatures
): NetworkId[] {
  return AVAILABLE_NETWORKS.filter((id) => isFeatureAvailable(id, feature));
}
export function networkCapability<K extends keyof NetworkCapabilities>(
  id: NetworkId,
  capability: K
): NetworkCapabilities[K] | undefined {
  return findNetworkConfig(id)?.capabilities[capability];
}

export function networksWithCapability(
  capability: keyof NetworkCapabilities,
  registry: readonly NetworkConfiguration[] = NETWORK_REGISTRY
): NetworkId[] {
  return registry
    .filter((cfg) => cfg.capabilities[capability])
    .map((cfg) => cfg.id);
}

/**
 * Returns the first match only for features that one network serves whichever
 * network is active (claims, messaging). Per-network features read
 * networkCapability(activeId, ...) instead.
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
  const kind = findNetworkConfig(id)?.kind;
  return (
    kind === 'mainnet' ||
    kind === 'custom' ||
    (kind === 'testnet' && testNetworksShown())
  );
}
/**
 * The built-in networks the person can use now, in registry order: the ones
 * cross-network features read (other-network balances, rekey status, account
 * discovery) and dApps are offered. Never a custom network, so no address is
 * sent to a node the person typed in except the active one.
 */
export function getAvailableNetworks(): NetworkId[] {
  return NETWORK_REGISTRY.filter((cfg) => isNetworkAvailable(cfg.id)).map(
    (cfg) => cfg.id
  );
}
/** What the network switcher lists: the available built-ins, then customs. */
export function getSelectableNetworks(): NetworkId[] {
  return [...getAvailableNetworks(), ...customNetworks.map((cfg) => cfg.id)];
}
/** False for a network with no block explorer (a custom network). */
export function hasExplorer(id: NetworkId): boolean {
  return (findNetworkConfig(id)?.explorer.tx ?? '') !== '';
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
  if (networksWithCapability('envoi', registry).length > 1) {
    throw new Error('Only one network may offer Envoi');
  }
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
    if (c.names && c.envoi) throw new Error('One name service per network');
    if (c.claims && !c.mimir) throw new Error('Claims require Mimir');
    if (c.messaging && (!c.mimir || !c.envoi))
      throw new Error('Messaging requires Mimir and Envoi');
    if (
      c.reti &&
      !(Number.isSafeInteger(c.reti.registryAppId) && c.reti.registryAppId > 0)
    )
      throw new Error('Invalid Réti registry id');
    if (c.reti?.nfdApiUrl !== undefined) https(c.reti.nfdApiUrl);
    [cfg.algod.url, cfg.indexer.url].forEach(https);
    // A custom network has no explorer: its fields are empty.
    [
      cfg.explorer.tx,
      cfg.explorer.address,
      cfg.explorer.asset,
      cfg.explorer.block,
    ].forEach((url) => {
      if (!(cfg.kind === 'custom' && url === '')) https(url);
    });
    [
      cfg.iconUrl,
      cfg.walletConnect?.logo,
      c.mimir?.apiUrl,
      c.assetMetadata?.apiUrl,
      c.assetMetadata?.explorerAssetUrl,
      c.envoi?.apiUrl,
      c.names?.apiUrl,
      c.pricing?.apiUrl,
      c.nfts?.provider === 'arc72' ? c.nfts.arc72IndexerUrl : undefined,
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
