import {
  NETWORK_REGISTRY,
  chainIdFor,
  networkByChainId,
} from '@/services/network/config';
import { Buffer } from 'buffer';
import { isValidAddress } from 'algosdk';
import {
  WalletTransaction,
  WalletConnectSession,
  WalletConnectMetadata,
  SessionProposal,
} from './types';
import type { WalletConnectV1PeerMeta } from './v1/types';
import { AccountType, AccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import {
  CHAIN_DATA,
  ALGORAND_METHODS,
  WALLETCONNECT_HANDLED_METHODS,
  supportedChainIds,
} from './config';

const GENESIS_HASH_NETWORK_MAP: Record<
  string,
  { chainId: string; networkId: NetworkId }
> = Object.fromEntries(
  NETWORK_REGISTRY.map((cfg) => [
    Buffer.from(cfg.genesisHash, 'base64').toString('hex'),
    { chainId: chainIdFor(cfg), networkId: cfg.id },
  ])
);

export function parseWalletConnectUri(uri: string): {
  topic?: string;
  version?: string;
  params?: Record<string, string>;
} {
  try {
    // WalletConnect v2 URI format: wc:{topic}@{version}?{params}
    if (!uri.startsWith('wc:')) {
      throw new Error('Invalid WalletConnect URI: must start with wc:');
    }

    const withoutProtocol = uri.substring(3);
    const [topicAndVersion, paramsString] = withoutProtocol.split('?');
    const [topic, version] = topicAndVersion.split('@');

    const params: Record<string, string> = {};
    if (paramsString) {
      const searchParams = new URLSearchParams(paramsString);
      for (const [key, value] of searchParams.entries()) {
        params[key] = value;
      }
    }

    return { topic, version, params };
  } catch {
    return {};
  }
}

export function isWalletConnectUri(uri: string): boolean {
  return uri.startsWith('wc:');
}

/**
 * Detect WalletConnect protocol version from URI
 * @returns 1 for v1, 2 for v2, null if invalid
 *
 * v1 format: wc:<topic>@1?bridge=https://...&key=...
 * v2 format: wc:<topic>@2?relay-protocol=irn&symKey=...
 */
export function detectWalletConnectVersion(uri: string): 1 | 2 | null {
  if (!isWalletConnectUri(uri)) return null;

  try {
    const parsed = parseWalletConnectUri(uri);
    const version = parsed.version;

    if (version === '1') return 1;
    if (version === '2') return 2;

    // Fallback: detect by params
    if (parsed.params?.bridge && parsed.params?.key) return 1;
    if (parsed.params?.['relay-protocol'] || parsed.params?.symKey) return 2;

    return null;
  } catch {
    return null;
  }
}

/**
 * Check if URI is a WalletConnect v1 URI
 */
export function isWalletConnectV1Uri(uri: string): boolean {
  return detectWalletConnectVersion(uri) === 1;
}

/**
 * Check if URI is a WalletConnect v2 URI
 */
export function isWalletConnectV2Uri(uri: string): boolean {
  return detectWalletConnectVersion(uri) === 2;
}

/**
 * Detect WalletConnect pairing URIs vs request URIs
 *
 * Pairing URI example (v2):
 *   wc:{topic}@2?relay-protocol=irn&symKey=...
 * Request URI example (v2 mobile):
 *   wc:{requestTopic}@2/wc?requestId=...&sessionTopic=...
 */
export function isWalletConnectPairingUri(uri: string): boolean {
  if (!isWalletConnectUri(uri)) return false;
  // Pairing URIs contain query with relay-protocol and no "/wc" path segment
  const hasRelay = /[?&]relay-protocol=/i.test(uri);
  const hasPath = /@\d+\/wc\?/i.test(uri);
  return hasRelay && !hasPath;
}

/**
 * The WalletConnect URI that a `voi://wc?uri=…` or `voi://connect?wc_uri=…`
 * link carries, or null for any other link.
 */
export function wrappedWalletConnectUri(link: string): string | null {
  const [, action, query] = /^voi:\/\/([^?]*)\?([^?]*)/i.exec(link) ?? [];
  const name = { wc: 'uri', connect: 'wc_uri' }[action];
  const uri = name ? new URLSearchParams(query).get(name) : null;
  return uri && isWalletConnectUri(uri) ? uri : null;
}

export function isWalletConnectRequestUri(uri: string): boolean {
  if (!isWalletConnectUri(uri)) return false;
  // Request URIs include the /wc path and requestId/sessionTopic params
  if (!/@\d+\/wc\?/i.test(uri)) return false;
  const qs = uri.split('?')[1] || '';
  const params = new URLSearchParams(qs);
  return params.has('requestId') && params.has('sessionTopic');
}

export interface WakeLink {
  wake: boolean;
  sessionTopic?: string;
  requestId?: string;
}

const notWake = (): WakeLink => ({ wake: false });

/** A WalletConnect request id: 1-32 decimal digits. */
const WAKE_REQUEST_ID = /^[0-9]{1,32}$/;
/** A WalletConnect topic (hex): 1-128 letters and digits. */
const WAKE_SESSION_TOPIC = /^[A-Za-z0-9]{1,128}$/;

/**
 * A request query: a requestId of 1-32 decimal digits and a sessionTopic of
 * 1-128 letters and digits. Anything else is not a wake query.
 */
function wakeFromQuery(params: URLSearchParams): WakeLink {
  const requestId = params.get('requestId');
  const sessionTopic = params.get('sessionTopic');
  if (
    requestId === null ||
    sessionTopic === null ||
    !WAKE_REQUEST_ID.test(requestId) ||
    !WAKE_SESSION_TOPIC.test(sessionTopic)
  ) {
    return notWake();
  }
  return { wake: true, sessionTopic, requestId };
}

/**
 * Whether `url` only wakes the wallet for a request that arrives over the
 * relay (nothing to pair, nothing to show), and the session topic and request
 * id it names.
 *
 * Wake links: `wc:` or `wc://` alone; a `wc:` URI whose query has a valid
 * requestId and sessionTopic and no relay-protocol or symKey (with or without
 * the `/wc` path); `voi://wc` alone; `voi://wc?…` and
 * `https://www.getvoi.app/wc?…` whose query has a valid requestId and
 * sessionTopic and no `uri`. Never throws.
 */
export function wakeLinkSessionTopic(url: unknown): WakeLink {
  try {
    if (typeof url !== 'string') return notWake();
    if (url === 'wc:' || url === 'wc://' || url === 'voi://wc') {
      return { wake: true };
    }
    if (url.startsWith('wc:')) {
      const at = url.indexOf('?');
      if (at < 0) return notWake();
      const params = new URLSearchParams(url.slice(at + 1));
      if (params.has('relay-protocol') || params.has('symKey')) {
        return notWake();
      }
      return wakeFromQuery(params);
    }
    if (url.startsWith('voi://wc?')) {
      const params = new URLSearchParams(url.slice('voi://wc?'.length));
      return params.has('uri') ? notWake() : wakeFromQuery(params);
    }
    if (url.startsWith('https://')) {
      const parsed = new URL(url);
      if (
        parsed.hostname !== 'www.getvoi.app' ||
        (parsed.pathname !== '/wc' && parsed.pathname !== '/wc/') ||
        parsed.searchParams.has('uri')
      ) {
        return notWake();
      }
      return wakeFromQuery(parsed.searchParams);
    }
    return notWake();
  } catch {
    return notWake();
  }
}

export function parseWalletConnectRequestUri(uri: string): {
  requestId?: number;
  sessionTopic?: string;
} {
  try {
    const qs = uri.split('?')[1] || '';
    const params = new URLSearchParams(qs);
    const requestIdStr = params.get('requestId') || undefined;
    const sessionTopic = params.get('sessionTopic') || undefined;
    const requestId = requestIdStr ? Number(requestIdStr) : undefined;
    return { requestId, sessionTopic };
  } catch {
    return {};
  }
}

/**
 * Parse WalletConnect v1 URI into its components
 * @param uri - WalletConnect v1 URI (e.g., wc:460d3411...@1?bridge=https://...&key=...&algorand=true)
 * @returns Parsed v1 URI components or null if invalid
 *
 * Example URI:
 * wc:460d3411-9391-4521-9eb1-e7bb370e22e2@1
 *   ?bridge=https%3A%2F%2Fwallet-connect-f.perawallet.app
 *   &key=956eaf3dd8ddf8472f81f9aa9745c2c242d4b1cb0e356014bc65b99cf9c4b475
 *   &algorand=true
 */
export interface WalletConnectV1URI {
  topic: string;
  version: string;
  bridge: string;
  key: string;
  algorand?: boolean;
}

export function parseWalletConnectV1Uri(
  uri: string
): WalletConnectV1URI | null {
  try {
    if (!isWalletConnectV1Uri(uri)) {
      return null;
    }

    const parsed = parseWalletConnectUri(uri);
    if (!parsed.topic || !parsed.version || !parsed.params) {
      return null;
    }

    const bridge = parsed.params.bridge;
    const key = parsed.params.key;

    if (!bridge || !key) {
      return null;
    }

    return {
      topic: parsed.topic,
      version: parsed.version,
      bridge: decodeURIComponent(bridge),
      key,
      algorand: parsed.params.algorand === 'true',
    };
  } catch (error) {
    console.error('Failed to parse WalletConnect v1 URI:', error);
    return null;
  }
}

export function isVoiUri(uri: string): boolean {
  return uri.startsWith('voi:');
}

export function validateAlgorandTransaction(txn: WalletTransaction): boolean {
  try {
    // Basic validation - check if transaction string is base64 encoded
    if (!txn.txn || typeof txn.txn !== 'string') {
      return false;
    }

    // Try to decode base64
    const decoded = Buffer.from(txn.txn, 'base64');
    if (decoded.length === 0) {
      return false;
    }

    // Validate signers if provided
    if (txn.signers && Array.isArray(txn.signers)) {
      for (const signer of txn.signers) {
        if (signer && !isValidAddress(signer)) {
          return false;
        }
      }
    }

    // Validate authAddr if provided
    if (txn.authAddr && !isValidAddress(txn.authAddr)) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export function getSignableAccounts(
  accounts: AccountMetadata[]
): AccountMetadata[] {
  return accounts.filter((account) => {
    switch (account.type) {
      case AccountType.STANDARD:
        return true;
      case AccountType.LEDGER:
        return true;
      case AccountType.REMOTE_SIGNER:
        return true;
      case AccountType.REKEYED:
        // Candidate only: proposal eligibility must probe each chain.
        return true;
      case AccountType.WATCH:
        return false;
      case AccountType.FALCON:
        // A post-quantum signer signs only on a network it can be checked
        // on, so it is never offered for a chain eligibility can't probe.
        return false;
      default:
        return false;
    }
  });
}

export async function resolveProposalEligibility(
  accounts: AccountMetadata[],
  chainIds: string[]
) {
  const { SecureKeyManager } = await import('@/services/secure/keyManager');
  return Promise.all(
    accounts.map(async (account) => {
      const eligibleChains: string[] = [];
      const errorChains: string[] = [];
      // The eligible chains on which this account signs with a post-quantum key.
      const postQuantumChains: string[] = [];
      for (const chain of chainIds) {
        const network = getNetworkByChainId(chain);
        if (network) {
          try {
            const info = await SecureKeyManager.getSigningInfo(
              account.address,
              network
            );
            // Eligible wherever it can sign on that chain; a post-quantum
            // signer that can't (not ready, or rekeyed on chain) isn't.
            if (info.canSign) {
              eligibleChains.push(chain);
              if (info.scheme === 'falcon') postQuantumChains.push(chain);
            }
          } catch {
            errorChains.push(chain);
          }
        } else if (
          account.type !== AccountType.REKEYED &&
          getSignableAccounts([account]).length
        ) {
          eligibleChains.push(chain);
        }
      }
      return { account, eligibleChains, errorChains, postQuantumChains };
    })
  );
}

type ProposalNamespaces = SessionProposal['optionalNamespaces'];

/** True for the `algorand` namespace key and chain keys `algorand:<genesis>`. */
function isAlgorandNamespaceKey(key: string): boolean {
  return key === 'algorand' || key.startsWith('algorand:');
}

function chainsOf(
  namespaces: ProposalNamespaces,
  keep: (key: string) => boolean
): string[] {
  const chains = Object.entries(namespaces ?? {})
    .filter(([key]) => keep(key))
    .flatMap(([key, namespace]) =>
      key.includes(':') ? [key] : (namespace?.chains ?? [])
    );
  return [...new Set(chains)];
}

/**
 * Every chain a proposal namespaces record names, deduplicated in first-seen
 * order. Mirrors the SDK builder's `normalizeNamespaces`: a namespace keyed by
 * a CAIP-2 chain (`algorand:<genesis>`, `eip155:1`) names that chain, and its
 * `chains` array is ignored; any other key's chains are its `chains` array.
 * Read proposal chains only through this or `algorandNamespaceChains`, never
 * `namespace.chains` directly, or a chain-keyed proposal goes unseen.
 */
export function namespaceChains(namespaces: ProposalNamespaces): string[] {
  return chainsOf(namespaces, () => true);
}

/**
 * The chains of the `algorand` namespace and the `algorand:<genesis>` chain
 * keys, which the SDK builder merges into the one `algorand` namespace.
 */
export function algorandNamespaceChains(
  namespaces: ProposalNamespaces
): string[] {
  return chainsOf(namespaces, isAlgorandNamespaceKey);
}

/** Shared approval chain policy; unsupported required chains are rejected by the service. */
export function getProposalChains(
  proposal: SessionProposal,
  allowUnsupportedNetworks: boolean
): string[] {
  const chains = allowUnsupportedNetworks
    ? [
        ...new Set([
          ...algorandNamespaceChains(proposal.requiredNamespaces),
          ...algorandNamespaceChains(proposal.optionalNamespaces),
        ]),
      ]
    : detectRequestedChains(proposal);
  if (chains.length) return chains;
  // Chains named but none supported: nothing to offer (flag OFF). Only a
  // proposal that names no chain is offered the supported ones.
  if (!allowUnsupportedNetworks && proposalChains(proposal).length) return [];
  return supportedChainIds();
}

/** Every chain a proposal names, required then optional. */
function proposalChains(proposal: SessionProposal): string[] {
  return [
    ...namespaceChains(proposal.requiredNamespaces),
    ...namespaceChains(proposal.optionalNamespaces),
  ];
}

/**
 * True when the wallet cannot offer this proposal with "Allow unsupported
 * networks" OFF: a required chain is unsupported, or the proposal names
 * chains of which none is supported. Always false with the flag ON. A
 * proposal that names no chain is offerable (it is offered the supported
 * chains).
 */
export function isProposalUnofferable(
  proposal: SessionProposal,
  allowUnsupportedNetworks: boolean
): boolean {
  if (allowUnsupportedNetworks) return false;
  if (!areAllRequiredChainsSupported(proposal)) return true;
  const named = proposalChains(proposal);
  const supported = supportedChainIds();
  return named.length > 0 && !named.some((chain) => supported.includes(chain));
}

/**
 * Methods to advertise for a session (TASK-583): the handled methods, plus any
 * ALGORAND_METHODS entry the proposal REQUIRES so that dApp still connects. In
 * ALGORAND_METHODS order, deduplicated; a required method outside
 * ALGORAND_METHODS is left for the SDK builder to reject. Reads both the
 * `algorand` key and chain-keyed `algorand:<genesis>` keys, which the SDK
 * builder normalizes into the same namespace.
 */
export function advertisedMethods(proposal: SessionProposal): string[] {
  const required = Object.entries(proposal.requiredNamespaces ?? {})
    .filter(([key]) => isAlgorandNamespaceKey(key))
    .flatMap(([, namespace]) => namespace?.methods ?? []);
  return ALGORAND_METHODS.filter(
    (method) =>
      WALLETCONNECT_HANDLED_METHODS.includes(method) ||
      required.includes(method)
  );
}

export function formatChainId(genesisHash: string): string {
  // Algorand chain ID format: algorand:{genesisHash}
  return `algorand:${genesisHash}`;
}

export function extractGenesisHash(chainId: string): string | null {
  if (!chainId.startsWith('algorand:')) {
    return null;
  }
  return chainId.substring(9);
}

export function formatAccountAddress(chainId: string, address: string): string {
  return `${chainId}:${address}`;
}

export function parseAccountAddress(
  formattedAddress: string
): { chainId: string; address: string } | null {
  const parts = formattedAddress.split(':');
  if (parts.length !== 3) {
    return null;
  }
  return {
    chainId: `${parts[0]}:${parts[1]}`,
    address: parts[2],
  };
}

export function isSessionExpired(session: WalletConnectSession): boolean {
  const now = Math.floor(Date.now() / 1000);
  return now > session.expiry;
}

export function formatSessionExpiry(expiry: number): string {
  const expiryDate = new Date(expiry * 1000);
  const now = new Date();
  const diffMs = expiryDate.getTime() - now.getTime();

  if (diffMs < 0) {
    return 'Expired';
  }

  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const diffHours = Math.floor(
    (diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60)
  );

  if (diffDays > 0) {
    return `${diffDays}d ${diffHours}h`;
  } else if (diffHours > 0) {
    return `${diffHours}h`;
  } else {
    const diffMinutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
    return `${diffMinutes}m`;
  }
}

export function truncateAddress(address: string, chars = 4): string {
  if (!address) {
    return '';
  }

  if (address.length <= chars * 2) {
    return address;
  }
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

/** Longest redirect.native kept from a dApp's metadata. */
export const MAX_REDIRECT_NATIVE_LENGTH = 512;

export function sanitizeMetadata(metadata: any): WalletConnectMetadata {
  const sanitized: WalletConnectMetadata = {
    name: metadata?.name || 'Unknown dApp',
    description: metadata?.description || 'No description provided',
    url: metadata?.url || '',
    icons: Array.isArray(metadata?.icons) ? metadata.icons : [],
  };
  // Only redirect.native is kept (the return to the dApp reads its scheme);
  // redirect.universal and linkMode never reach app state.
  const native: unknown = metadata?.redirect?.native;
  if (
    typeof native === 'string' &&
    native.length <= MAX_REDIRECT_NATIVE_LENGTH
  ) {
    sanitized.redirect = { native };
  }
  return sanitized;
}

/**
 * Normalize WalletConnect v1 peer/client metadata to the display
 * `WalletConnectMetadata` shape. v1 metadata permits a `null` description, but
 * the display type requires a string, so a null description is coerced to ''.
 * When the v1 metadata is absent (`null`), the caller-provided fallback is
 * returned unchanged. All other fields are preserved verbatim.
 */
export function normalizeV1Metadata(
  meta: WalletConnectV1PeerMeta | null,
  fallback: WalletConnectMetadata
): WalletConnectMetadata {
  return meta ? { ...meta, description: meta.description ?? '' } : fallback;
}

/**
 * Get network ID from WalletConnect chain ID
 */
export function getNetworkByChainId(chainId: string): NetworkId | null {
  return networkByChainId(chainId)?.id ?? null;
}

/**
 * Get chain data by chain ID
 */
export function getChainDataByChainId(chainId: string) {
  return CHAIN_DATA.find((chain) => chain.chainId === chainId) ?? null;
}

/**
 * Get network display name from chain ID
 */
export function getNetworkNameByChainId(chainId: string): string {
  const chainData = getChainDataByChainId(chainId);
  return chainData?.name || 'Unknown Network';
}

/**
 * Get network currency from chain ID
 */
export function getNetworkCurrencyByChainId(chainId: string): string {
  return networkByChainId(chainId)?.nativeToken ?? 'TOKEN';
}

/**
 * Extract requested chains from session proposal and filter to only supported chains
 * This allows us to connect to dApps that request multiple chains, including some we don't support
 */
export function detectRequestedChains(proposal: SessionProposal): string[] {
  const chains = new Set<string>();
  const supportedChains = supportedChainIds();

  // Required then optional chains (array or chain key), only if supported.
  for (const chain of [
    ...namespaceChains(proposal.requiredNamespaces),
    ...namespaceChains(proposal.optionalNamespaces),
  ]) {
    if (supportedChains.includes(chain)) {
      chains.add(chain);
    }
  }

  return Array.from(chains);
}

/**
 * Strict predicate for session approval: returns true only when EVERY chain
 * listed across the proposal's required namespaces is one this wallet supports.
 *
 * This is deliberately NOT "at least one supported required chain" — a proposal
 * whose required list is `[voi-mainnet, attacker-chosen-chain]` must be rejected,
 * because approving it would publish the wallet's addresses as signable on the
 * unrecognized chain too. A chain key (`eip155:1` as a required namespace key)
 * counts as a required chain. A proposal with no required chains (absent, empty, or
 * a namespace with an empty `chains` array) is trivially satisfied and returns
 * true. Used by `approveSession` when the `allowUnsupportedNetworks` flag is OFF.
 */
export function areAllRequiredChainsSupported(
  proposal: SessionProposal
): boolean {
  const supportedChains = supportedChainIds();

  // Every chain in every required namespace, listed in `chains` or given as
  // the namespace key, must be supported. No required chain -> true.
  return namespaceChains(proposal.requiredNamespaces).every((chain) =>
    supportedChains.includes(chain)
  );
}

/**
 * Resolve WalletConnect chain ID from a transaction genesis hash
 */
export function getChainIdByGenesisHash(
  genesisHash: Uint8Array | string | null | undefined
): string | null {
  const hex = decodeGenesisHashToHex(genesisHash);
  if (!hex) {
    return null;
  }

  const match = GENESIS_HASH_NETWORK_MAP[hex.toLowerCase()];
  return match?.chainId || null;
}

/**
 * Resolve network ID from a transaction genesis hash
 */
export function getNetworkByGenesisHash(
  genesisHash: Uint8Array | string | null | undefined
): NetworkId | null {
  const hex = decodeGenesisHashToHex(genesisHash);
  if (!hex) {
    return null;
  }

  const match = GENESIS_HASH_NETWORK_MAP[hex.toLowerCase()];
  return match?.networkId || null;
}

function decodeGenesisHashToHex(
  hash: string | Uint8Array | null | undefined
): string | null {
  if (!hash) {
    return null;
  }

  try {
    if (hash instanceof Uint8Array) {
      return Buffer.from(hash).toString('hex');
    }

    if (typeof hash === 'string') {
      const base64 = hash.replace(/-/g, '+').replace(/_/g, '/');
      const padded =
        base64.length % 4 === 0
          ? base64
          : base64 + '='.repeat(4 - (base64.length % 4));
      return Buffer.from(padded, 'base64').toString('hex');
    }

    return null;
  } catch (error) {
    console.error('Failed to decode genesis hash', error);
    return null;
  }
}
