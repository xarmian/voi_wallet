import { ProposalTypes } from '@walletconnect/types';

export interface WalletConnectMetadata {
  name: string;
  description: string;
  url: string;
  icons: string[];
  /** Where the dApp asks to be returned to; only the native link is kept. */
  redirect?: { native?: string };
}

export interface WalletConnectChainData {
  chainId: string;
  name: string;
  logo: string;
  rgb: string;
  rpc: string;
  namespace: string;
}

export interface WalletTransaction {
  txn: string;
  signers?: string[];
  authAddr?: string;
  msig?: {
    subsig: {
      pk: string;
    }[];
    thr: number;
    v: number;
  };
  message?: string;
}

export interface AlgorandNamespace {
  chains: string[];
  methods: string[];
  events: string[];
  accounts: string[];
}

/** WalletConnect Verify's check of the website a request came from. */
export type VerifyValidation = 'VALID' | 'INVALID' | 'UNKNOWN';

/**
 * The sanitised Verify result for one proposal or request. `origin` is the
 * website Verify saw, cleaned for display; `verifyUrl` is not kept.
 */
export interface DappVerify {
  validation: VerifyValidation;
  origin: string;
  isScam: boolean;
}

export interface WalletConnectRequestEvent {
  id: number;
  topic: string;
  params: {
    request: {
      method: string;
      params: any;
    };
    chainId: string;
  };
  /** This request's own Verify result; never inherited from the proposal. */
  verify?: DappVerify;
}

export interface WalletConnectSession {
  topic: string;
  peerMetadata: WalletConnectMetadata;
  namespaces: Record<
    string,
    {
      accounts: string[];
      methods: string[];
      events: string[];
      chains: string[];
    }
  >;
  expiry: number;
  /**
   * v1 sessions only, which don't expire: when the session was approved (ms),
   * for one stored by an earlier version its last start under that version, or
   * null when no time was stored.
   */
  connectedAt?: number | null;
  acknowledged: boolean;
  controller: string;
  self: {
    publicKey: string;
    metadata: WalletConnectMetadata;
  };
  peer: {
    publicKey: string;
    metadata: WalletConnectMetadata;
  };
}

export interface SessionProposal {
  id: number;
  pairingTopic: string;
  proposer: {
    publicKey: string;
    metadata: WalletConnectMetadata;
  };
  requiredNamespaces: Record<string, ProposalTypes.RequiredNamespace>;
  optionalNamespaces?: Record<string, ProposalTypes.RequiredNamespace>;
  sessionProperties?: Record<string, string>;
  expiryTimestamp: number;
  verify?: DappVerify;
}

export type WalletConnectEventType =
  | 'session_proposal'
  | 'session_request'
  | 'session_delete'
  | 'session_expire'
  | 'session_update'
  | 'pairing_proposal'
  | 'pairing_delete';

export interface WalletConnectEventListener {
  type: WalletConnectEventType;
  handler: (event: any) => void;
}

export interface WalletConnectConfig {
  projectId: string;
  metadata: WalletConnectMetadata;
  chains: WalletConnectChainData[];
}
