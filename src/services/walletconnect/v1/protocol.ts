/**
 * WalletConnect v1 Protocol Message Handler
 * Handles JSON-RPC message formatting and parsing
 */

import {
  WalletConnectV1Request,
  WalletConnectV1Response,
  WalletConnectV1SessionRequest,
  WalletConnectV1SessionUpdate,
  WalletConnectV1EncryptedPayload,
  WalletConnectV1PeerMeta,
  AlgoSignTxnRequest,
} from './types';
import { encryptMessage, decryptMessage } from './crypto';
import { readV1ChainId } from './config';

/**
 * Parse encrypted payload from socket message
 */
export function parseEncryptedPayload(
  payloadString: string
): WalletConnectV1EncryptedPayload | null {
  try {
    const payload = JSON.parse(payloadString);

    if (!payload.data || !payload.hmac || !payload.iv) {
      console.error('WC v1 Protocol: Invalid encrypted payload structure');
      return null;
    }

    return {
      data: payload.data,
      hmac: payload.hmac,
      iv: payload.iv,
    };
  } catch {
    console.error('WC v1 Protocol: Failed to parse encrypted payload');
    return null;
  }
}

/**
 * Decrypt and parse JSON-RPC request
 */
export async function decryptRequest(
  encryptedPayload: WalletConnectV1EncryptedPayload,
  key: string
): Promise<WalletConnectV1Request | null> {
  try {
    const decrypted = await decryptMessage(encryptedPayload, key);
    const request = JSON.parse(decrypted) as WalletConnectV1Request;

    if (!request.id || !request.jsonrpc || !request.method) {
      // Check if this is a response (has 'result' or 'error' instead of 'method')
      const isResponse = 'result' in request || 'error' in request;
      if (isResponse) {
        // Silently ignore responses - we don't currently process them
        return null;
      }

      // SECURITY (PLAN-260 / TASK-263): this used to echo the first 200 chars of
      // `decrypted`. That content is entirely PEER-CONTROLLED, and the connected
      // dApp shares the session key — so it could place the key (or anything
      // else) into device logs and crash reports simply by sending a malformed
      // request. `actualFields` is dropped for the same reason: object KEYS are
      // peer-chosen strings too. The boolean shape flags carry the diagnostic
      // value without reflecting any peer bytes.
      console.error('WC v1 Protocol: Invalid JSON-RPC request structure', {
        hasId: !!request.id,
        hasJsonrpc: !!request.jsonrpc,
        hasMethod: !!request.method,
      });
      return null;
    }

    return request;
  } catch {
    // Decryption operates directly on the session key, so no error text is
    // reflected here at all (DR-13) — a raw message is not provably key-free.
    // The payload lengths are our own measurements, not peer bytes, and are what
    // actually distinguish a truncated payload from a wrong-key HMAC failure.
    console.error('WC v1 Protocol: Failed to decrypt request', {
      payloadDataLength: encryptedPayload.data.length,
      payloadHmacLength: encryptedPayload.hmac.length,
      payloadIvLength: encryptedPayload.iv.length,
    });
    return null;
  }
}

/**
 * Encrypt and format JSON-RPC response
 */
export async function encryptResponse(
  response: WalletConnectV1Response,
  key: string
): Promise<string> {
  try {
    const responseJson = JSON.stringify(response);
    const encrypted = await encryptMessage(responseJson, key);
    return JSON.stringify(encrypted);
  } catch (error) {
    console.error('WC v1 Protocol: Failed to encrypt response');
    throw error;
  }
}

/**
 * Check if request is a session request
 */
export function isSessionRequest(
  request: WalletConnectV1Request
): request is WalletConnectV1SessionRequest {
  return request.method === 'wc_sessionRequest';
}

/**
 * Check if request is an algo_signTxn request (ARC-25)
 */
export function isAlgoSignTxnRequest(
  request: WalletConnectV1Request
): request is AlgoSignTxnRequest {
  return request.method === 'algo_signTxn';
}

/**
 * Check if a request ends the session. The params are peer input of any shape.
 */
export function isSessionEndedUpdate(request: WalletConnectV1Request): boolean {
  return (
    request.method === 'wc_sessionUpdate' &&
    Array.isArray(request.params) &&
    request.params[0]?.approved === false
  );
}

/**
 * Create session approval response
 */
export function createSessionApprovalResponse(
  requestId: number,
  approved: boolean,
  chainId: number,
  accounts: string[],
  peerMeta: WalletConnectV1PeerMeta,
  peerId: string,
  declineMessage = 'User rejected session'
): WalletConnectV1Response {
  if (!approved) {
    return {
      id: requestId,
      jsonrpc: '2.0',
      error: {
        code: 5001,
        message: declineMessage,
      },
    };
  }

  return {
    id: requestId,
    jsonrpc: '2.0',
    result: {
      approved: true,
      chainId,
      networkId: chainId, // Use chainId as networkId for compatibility
      accounts,
      rpcUrl: '', // Empty string for Algorand (not used)
      peerId,
      peerMeta,
    },
  };
}

/**
 * The update that ends a session: on receiving it the dApp disconnects. The
 * nulls are what the reference client sends.
 */
export const SESSION_ENDED_UPDATE: WalletConnectV1SessionUpdate = {
  approved: false,
  chainId: null,
  networkId: null,
  accounts: null,
};

/**
 * Create session update message
 */
export function createSessionUpdateMessage(
  update: WalletConnectV1SessionUpdate
): WalletConnectV1Request {
  return {
    id: Date.now(),
    jsonrpc: '2.0',
    method: 'wc_sessionUpdate',
    params: [update],
  };
}

/**
 * Create transaction signing response.
 *
 * DR-12: the array is index-aligned with the request and admits `null` for the
 * entries the wallet DECLINED to sign, exactly as ARC-0001 requires. Nulls must
 * be neither filtered nor stringified — `JSON.stringify` preserves them, and the
 * dApp reassembles its group positionally.
 */
export function createSignTxnResponse(
  requestId: number,
  signedTxns: (string | null)[]
): WalletConnectV1Response {
  return {
    id: requestId,
    jsonrpc: '2.0',
    result: signedTxns,
  };
}

/**
 * Create error response
 */
export function createErrorResponse(
  requestId: number,
  code: number,
  message: string
): WalletConnectV1Response {
  return {
    id: requestId,
    jsonrpc: '2.0',
    error: {
      code,
      message,
    },
  };
}

/**
 * Error codes for WalletConnect v1
 */
export const WC_ERROR_CODES = {
  USER_REJECTED: 5001,
  UNAUTHORIZED_METHOD: 5002,
  INVALID_PARAMS: 5003,
  INTERNAL_ERROR: 5004,
  UNSUPPORTED_CHAIN: 5005,
} as const;

/**
 * Parse session request details. The chain id is peer input of any type, so it
 * is read here into a number that says which networks the request is offered.
 */
export function parseSessionRequest(request: WalletConnectV1SessionRequest): {
  peerId: string;
  peerMeta: WalletConnectV1PeerMeta;
  chainId: number;
} {
  const params = request.params[0];
  return {
    peerId: params.peerId,
    peerMeta: params.peerMeta,
    chainId: readV1ChainId(params.chainId),
  };
}

/**
 * Validate transaction signing request
 */
export function validateAlgoSignTxnRequest(
  request: AlgoSignTxnRequest
): boolean {
  if (
    !Array.isArray(request.params) ||
    (request.params as unknown[]).length === 0
  ) {
    return false;
  }

  const transactions = request.params[0];
  if (!Array.isArray(transactions) || transactions.length === 0) {
    return false;
  }

  // Validate each transaction has required fields
  for (const txn of transactions) {
    if (!txn.txn || typeof txn.txn !== 'string') {
      return false;
    }
  }

  return true;
}

/**
 * Extract transaction details from algo_signTxn request
 */
export function extractTransactionsFromRequest(request: AlgoSignTxnRequest) {
  return request.params[0];
}
