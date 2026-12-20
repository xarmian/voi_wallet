import type { ImageSourcePropType } from 'react-native';

export type NetworkId = string;
// eslint-disable-next-line @typescript-eslint/no-redeclare -- Intentional shared type/value name keeps persisted ids and existing callers compatible.
export const NetworkId = {
  VOI_MAINNET: 'voi-mainnet',
  ALGORAND_MAINNET: 'algorand-mainnet',
} as const;

export interface Endpoint {
  url: string;
  token: string;
  port: number;
}
export interface NetworkCapabilities {
  arc200?: true;
  /** Asset icons and verification tiers from Pera. explorerAssetUrl contains an {id} placeholder. */
  assetMetadata?: {
    provider: 'pera';
    apiUrl: string;
    explorerAssetUrl: string;
  };
  mimir?: { apiUrl: string };
  envoi?: { apiUrl: string };
  /** A name service other than Envoi. Envoi keeps its own capability because messaging and friends depend on it. */
  names?: { provider: 'nfd'; apiUrl: string };
  pricing?: { provider: 'voirewards' | 'vestige'; apiUrl: string };
  swap?: { provider: 'snowball' | 'deflex'; defaultOutputAssetId: number };
  /** ARC-72 tokens from an indexer or ASA holdings enriched by Pera and ARC-3, ARC-19 and ARC-69 metadata. */
  nfts?: { provider: 'arc72'; arc72IndexerUrl: string } | { provider: 'asa' };
  claims?: true;
  messaging?: { storageScope: '' };
  discover?: { url: string };
  /**
   * Réti pool staking: the registry application's id, and the NFDomains API
   * host asked (only on the person's request) whether an address owns a
   * segment of an NFD, for a validator gated that way.
   */
  reti?: { registryAppId: number; nfdApiUrl?: string };
}

// Kept for existing UI feature selectors; derived from capabilities in config.
export interface NetworkFeatures {
  mimir: boolean;
  envoi: boolean;
  arc200: boolean;
  arc72: boolean;
  pricing: boolean;
  swap: boolean;
}
export interface NetworkConfiguration {
  id: NetworkId;
  name: string;
  /** The name where room is short (the header badge): "Voi" for "Voi Network". */
  shortName: string;
  kind: 'mainnet' | 'testnet' | 'custom';
  color: string;
  nativeToken: string;
  nativeTokenName: string;
  nativeDecimals: number;
  nativeTokenImage?: ImageSourcePropType;
  algod: Endpoint;
  indexer: Endpoint;
  genesisId: string;
  genesisHash: string;
  explorer: {
    name: string;
    tx: string;
    address: string;
    asset: string;
    block: string;
  };
  uriAliases: string[];
  /** ARC-0090 URI schemes that mean this network when a URI names none. */
  uriSchemes: string[];
  walletConnectV1ChainIds?: number[];
  scanOnRestore: boolean;
  capabilities: NetworkCapabilities;
  // Presentation metadata retained for the current screens and WC sessions.
  iconUrl?: string;
  walletConnect?: { name: string; logo: string; rgb: string };
}

export interface NetworkStatus {
  /** Whether network is currently reachable */
  isConnected: boolean;
  /** Last successful sync timestamp */
  lastSync: number;
  /** Current algod block height */
  algodHeight: number;
  /** Indexer health status */
  indexerHealth: boolean;
  /** Optional service health */
  mimirHealth?: boolean;
  envoiHealth?: boolean;
}

export interface NetworkState {
  /** Currently active network */
  currentNetwork: NetworkId;
  /** Available networks */
  availableNetworks: NetworkId[];
  /** Network configurations */
  networks: Record<NetworkId, NetworkConfiguration>;
  /** Network health status */
  status: Record<NetworkId, NetworkStatus>;
  /** Whether network switching is in progress */
  isSwitching: boolean;
}

// Network-related errors
export class NetworkError extends Error {
  constructor(
    message: string,
    public networkId: NetworkId,
    public code?: string
  ) {
    super(message);
    this.name = 'NetworkError';
  }
}

/**
 * algod refused the transaction at submit (a 4xx on sendRawTransaction, other
 * than "already in the ledger/pool"): it never entered the pool, so it can't
 * land. This is the only hard rejection. A pool error read after a successful
 * submit is one node's view and is NOT one: that transaction may still commit
 * until its last valid round (TASK-440 audit #8; director 10-29).
 */
export class TransactionRejectedError extends Error {
  constructor(
    public txId: string,
    public reason: string
  ) {
    super(`Transaction rejected by the network: ${reason}`);
    this.name = 'TransactionRejectedError';
  }
}

/**
 * A submitted transaction that never confirmed and can no longer land: the
 * node's own round is past its last valid round, and the node still reads it
 * as unconfirmed. Only from here is sending it again safe.
 */
export class TransactionExpiredError extends Error {
  constructor(
    public txId: string,
    public lastValid: bigint
  ) {
    super(
      `Transaction expired without being confirmed: its last valid round (${lastValid}) has passed, so it can no longer be committed`
    );
    this.name = 'TransactionExpiredError';
  }
}

/**
 * Submitted (or possibly submitted) but not confirmed within the wait: it may
 * still be committed, so it is not a failure and sending it again is unsafe.
 * The copy points at its status and never invites a resend (TASK-440 audit
 * #12, director 10-30).
 */
export class TransactionPendingError extends Error {
  constructor(public txId: string) {
    super(
      `Transaction ${txId} is not confirmed yet and may still be committed. Check its status in your transaction history.`
    );
    this.name = 'TransactionPendingError';
  }
}

/**
 * A send that the node may have accepted (it answered "already in the
 * ledger/pool", or every attempt failed ambiguously) whose transaction id
 * can't be derived from the signed bytes, so it can't be reconciled. Not a
 * failure: sending it again is unsafe until its history is checked.
 */
export class TransactionMaybeSubmittedError extends Error {
  constructor() {
    super(
      'This transaction may already have been submitted. Check your transaction history to see whether it went through.'
    );
    this.name = 'TransactionMaybeSubmittedError';
  }
}

export class NetworkUnavailableError extends NetworkError {
  constructor(networkId: NetworkId, service?: string) {
    const message = service
      ? `${service} service unavailable on ${networkId}`
      : `Network ${networkId} is unavailable`;
    super(message, networkId, 'NETWORK_UNAVAILABLE');
  }
}

export class NetworkSwitchError extends NetworkError {
  constructor(fromNetwork: NetworkId, toNetwork: NetworkId, reason: string) {
    super(
      `Failed to switch from ${fromNetwork} to ${toNetwork}: ${reason}`,
      toNetwork,
      'SWITCH_FAILED'
    );
  }
}

export class NetworkIdentityError extends NetworkError {
  constructor(networkId: NetworkId) {
    super(
      `Node identity does not match ${networkId}. Nothing was signed or sent.`,
      networkId,
      'NETWORK_IDENTITY_MISMATCH'
    );
    this.name = 'NetworkIdentityError';
  }
}
