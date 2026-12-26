/**
 * WalletConnect v1 Types
 * Based on WalletConnect v1 protocol and ARC-25 specification
 */

export interface WalletConnectV1SessionConfig {
  topic: string;
  version: string;
  bridge: string;
  key: string;
}

export interface WalletConnectV1PeerMeta {
  name: string;
  description: string | null;
  url: string;
  icons: string[];
}

export interface WalletConnectV1SessionData {
  connected: boolean;
  accounts: string[];
  chainId: number;
  bridge: string;
  key: string;
  clientId: string;
  clientMeta: WalletConnectV1PeerMeta | null;
  peerId: string;
  peerMeta: WalletConnectV1PeerMeta | null;
  handshakeId: number;
  handshakeTopic: string;
  /**
   * When the connection was approved (ms). A row stored by an earlier version
   * holds its last start instead, or lacks it.
   */
  updatedAt?: number;
}

export interface WalletConnectV1SessionRequest {
  id: number;
  jsonrpc: '2.0';
  method: 'wc_sessionRequest';
  params: [
    {
      peerId: string;
      peerMeta: WalletConnectV1PeerMeta;
      /** Peer input of any type: read it with `parseSessionRequest`. */
      chainId?: unknown;
    },
  ];
}

/** Either a change to a live session, or the end of it. */
export type WalletConnectV1SessionUpdate =
  | {
      approved: true;
      chainId: number;
      accounts: string[];
      /** The client id the wallet listens on. */
      peerId: string;
      peerMeta: WalletConnectV1PeerMeta;
    }
  | {
      approved: false;
      chainId: null;
      networkId: null;
      accounts: null;
    };

/**
 * WalletConnect v1 JSON-RPC Request
 */
export interface WalletConnectV1Request {
  id: number;
  jsonrpc: '2.0';
  method: string;
  params: any[];
}

/**
 * WalletConnect v1 JSON-RPC Response
 */
export interface WalletConnectV1Response {
  id: number;
  jsonrpc: '2.0';
  result?: any;
  error?: {
    code: number;
    message: string;
  };
}

/**
 * ARC-25: algo_signTxn method parameters
 * WalletTransaction format for Algorand
 */
export interface WalletConnectV1Transaction {
  /**
   * Base64 encoded unsigned transaction
   */
  txn: string;

  /**
   * Optional message for the user
   */
  message?: string;

  /**
   * Optional list of addresses that must sign (multisig)
   */
  signers?: string[];

  /**
   * Optional auth address for rekeyed accounts
   */
  authAddr?: string;

  /**
   * Optional MSIG structure
   */
  msig?: {
    version: number;
    threshold: number;
    addrs: string[];
  };
}

/**
 * ARC-25: algo_signTxn request
 */
export interface AlgoSignTxnRequest extends WalletConnectV1Request {
  method: 'algo_signTxn';
  params: [WalletConnectV1Transaction[]];
}

/**
 * Encrypted message format for WalletConnect v1
 */
export interface WalletConnectV1EncryptedPayload {
  data: string;
  hmac: string;
  iv: string;
}

/**
 * WebSocket message types
 */
export enum WalletConnectV1MessageType {
  PUB = 'pub',
  SUB = 'sub',
  ACK = 'ack',
}

export interface WalletConnectV1SocketMessage {
  topic: string;
  type: WalletConnectV1MessageType;
  payload: string;
  silent?: boolean;
}

/**
 * Session storage structure
 */
/**
 * What actually gets persisted to AsyncStorage as of PLAN-260 (DR-11).
 *
 * This type CANNOT express `key` — that is the point. The symmetric session key
 * lives in secure storage (`sessionKeyStore.ts`); everything here is routing
 * metadata and is safe in AsyncStorage. Making it a type rather than a
 * convention is what stops a future `JSON.stringify(session)` from silently
 * reintroducing the secret, since nothing would catch that at review time.
 *
 * Distinct from the in-memory `WalletConnectV1SessionData` above, which
 * legitimately holds `key` as runtime state.
 */
export interface WalletConnectV1PersistedSession {
  connected: boolean;
  accounts: string[];
  chainId: number;
  bridge: string;
  clientId: string;
  clientMeta: WalletConnectV1PeerMeta | null;
  peerId: string;
  peerMeta: WalletConnectV1PeerMeta | null;
  handshakeId: number;
  handshakeTopic: string;
  updatedAt?: number;
}

/**
 * Rows written BEFORE PLAN-260 carried the session key inline. This shape exists
 * solely so the migration reader can recognise and drain them; nothing should
 * ever WRITE it. `key` is optional because a row may already have been migrated.
 */
export type WalletConnectV1LegacyPersistedSession =
  WalletConnectV1PersistedSession & { key?: string };

/**
 * Does a persisted row carry EVERY field a reconnect needs (PLAN-260)?
 *
 * Partial validation is not enough. A row carrying only `bridge`,
 * `handshakeTopic`, `accounts` and `chainId` would be restored with an
 * undefined `clientId` onto a dead handshake topic — an unusable session that
 * looks live, which is worse than deleting it and asking the user to re-pair.
 *
 * `key` is deliberately NOT checked here: it no longer lives on the row.
 *
 * `connected` is checked for TYPE only; `loadStoredSessions` restores nothing
 * that isn't connected.
 */
export function isRestorableV1Session(
  candidate: WalletConnectV1LegacyPersistedSession | null | undefined
): boolean {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  return (
    typeof candidate.connected === 'boolean' &&
    Array.isArray(candidate.accounts) &&
    typeof candidate.chainId === 'number' &&
    typeof candidate.bridge === 'string' &&
    candidate.bridge.length > 0 &&
    typeof candidate.clientId === 'string' &&
    candidate.clientId.length > 0 &&
    typeof candidate.peerId === 'string' &&
    candidate.peerId.length > 0 &&
    typeof candidate.handshakeId === 'number' &&
    typeof candidate.handshakeTopic === 'string' &&
    candidate.handshakeTopic.length > 0
  );
}

/**
 * Events of a v1 connection. Each payload names the topic of its connection.
 * `WalletConnectV1Connections` forwards them, except the last two.
 */
export enum WalletConnectV1Event {
  /** {topic, id, peerMeta, chainId}: a dApp asks to connect. */
  SESSION_REQUEST = 'session_request',
  /** {topic, chainId, id, method, params}: a dApp asks for signatures. */
  CALL_REQUEST = 'call_request',
  /** {topic}: the dApp ended the session. */
  SESSION_ENDED = 'session_ended',
  /** The list of approved connections changed. */
  CHANGED = 'changed',
  /**
   * {reason}, from one connection to its owner: a pairing failed before the
   * dApp asked to connect.
   */
  PAIRING_FAILED = 'pairing_failed',
  /** {wasApproved}, from one connection to its owner: it has ended. */
  CLOSED = 'closed',
}

/**
 * The pairing link being followed, for the screens to show: null when there is
 * none. It never says which link it is.
 */
export type V1PairingState =
  | null
  | { readonly phase: 'connecting' }
  | { readonly phase: 'failed'; readonly reason: V1PairingFailure };

/**
 * `unreachable`: the bridge could not be reached. `unanswered`: it was, and no
 * usable request to connect came.
 */
export type V1PairingFailure = 'unreachable' | 'unanswered';
