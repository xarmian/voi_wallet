/**
 * Remote Signer Service
 *
 * Core service for QR-based air-gapped transaction signing.
 * Handles encoding/decoding of payloads and transaction operations.
 */

import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { getCrypto } from '@/platform';
import { NetworkService } from '../network';
import { NetworkId } from '@/types/network';
import { findNetworkConfig } from '../network/config';
import { SecureKeyManager } from '../secure/keyManager';
import { keyBelongsToAddress } from '@/utils/keyIdentity';
import {
  RemoteSignerRequest,
  RemoteSignerResponse,
  RemoteSignerPairing,
  RemoteSignerPayload,
  PairedAccount,
  SignableTransaction,
  SignedTransaction,
  DecodedTransactionInfo,
  TransactionDisplayType,
  RemoteSignerErrorCode,
  isRemoteSignerRequest,
  isRemoteSignerResponse,
  isRemoteSignerPairing,
  REMOTE_SIGNER_CONSTANTS,
  PAIRING_VERSION,
} from '../../types/remoteSigner';
import {
  buildPairingMessage,
  verifyPairing,
  assertCanonicalAddressSet,
} from './pairing';
import { isPlainObject, validateResponseEnvelope } from './responseValidation';
import {
  describeTransactionDangers,
  detectTransactionDangers,
} from '@/utils/transactionDangers';
import { assertSignableKeyreg } from '@/utils/keyregSafety';

// ============================================================================
// Authenticated pairing crypto core (v2) — signer-side (key-touching)
// ============================================================================
//
// The pure serializer/verifier (`buildPairingMessage`, `verifyPairing`) live in
// `./pairing` (dependency-light, unit-tested in isolation). The two functions
// below load the private key and therefore stay here alongside the rest of the
// secure-storage-dependent service surface.
//
// A v2 pairing proves the signer device controls each exported account by
// attaching a per-account Ed25519 self-signature over a DOMAIN-SEPARATED,
// SET-BINDING message. The wallet re-derives every verification key from the
// address (never from the transmitted `pk`) and requires ALL accounts to
// verify, or the whole pairing is rejected (all-or-nothing). See DR-1..DR-8.

/**
 * Sign a pairing message with the account's Ed25519 secret key.
 *
 * Loads the key the SAME way transaction signing does
 * (`SecureKeyManager.getPrivateKey`) and produces a RAW `nacl.sign.detached`
 * signature over `messageBytes`. It deliberately does NOT route through
 * `signTransaction`/`algosdk.signTransaction` (those prepend "TX" + msgpack),
 * which would break domain separation.
 *
 * The secret key is zero-filled in a `finally` (mirrors keyManager.ts). The
 * returned 64-byte signature is an independent buffer allocated by tweetnacl.
 *
 * @returns the 64-byte detached signature
 */
export async function signPairingMessage(
  address: string,
  messageBytes: Uint8Array,
  pin?: string
): Promise<Uint8Array> {
  let sk: Uint8Array | null = null;
  try {
    sk = await SecureKeyManager.getPrivateKey(
      { address, purpose: 'verification' },
      pin
    );
    // TASK-425 U2: a pairing proof is signed only with the address's own key.
    if (!keyBelongsToAddress(sk, address)) {
      throw new Error('The stored key does not belong to this account');
    }
    return nacl.sign.detached(messageBytes, sk);
  } finally {
    if (sk) {
      sk.fill(0);
      sk = null;
    }
  }
}

/**
 * Assemble an authenticated (v2) pairing payload.
 *
 * Stamps ONE `ts`, computes the canonical set once, then signs EACH selected
 * account over the shared set-binding message. Keeps `pk` on the wire
 * (additive; never trusted on verify).
 *
 * This is a NEW function — the legacy sync {@link RemoteSignerServiceClass.createPairingPayload}
 * (v1, unsigned) is intentionally left unchanged so the current export screen
 * keeps compiling until it is migrated (later task).
 */
export async function createSignedPairingPayload(
  deviceId: string,
  deviceName: string | undefined,
  accounts: { address: string; publicKey: string; label?: string }[],
  pin?: string
): Promise<RemoteSignerPairing> {
  // The signer must only sign a canonical, de-duplicated set — otherwise the
  // ","-joined set-binding in buildPairingMessage would be ambiguous. Throws
  // before any key access on a malformed set.
  assertCanonicalAddressSet(accounts.map((a) => a.address));

  const ts = Date.now();
  // The full set every per-account signature binds to.
  const setAccts = accounts.map((a) => ({ addr: a.address }));

  const signedAccts: PairedAccount[] = [];
  for (const acc of accounts) {
    const messageBytes = buildPairingMessage({
      dev: deviceId,
      ts,
      accts: setAccts,
      addr: acc.address,
    });
    const sig = await signPairingMessage(acc.address, messageBytes, pin);
    signedAccts.push({
      addr: acc.address,
      pk: acc.publicKey, // additive; ignored by the verifier
      sig: Buffer.from(sig).toString('base64'),
      label: acc.label,
    });
  }

  return {
    v: PAIRING_VERSION,
    t: 'pair',
    dev: deviceId,
    name: deviceName,
    accts: signedAccts,
    ts,
  };
}

/**
 * Remote Signer Service - singleton instance
 */
class RemoteSignerServiceClass {
  private static instance: RemoteSignerServiceClass | null = null;

  public static getInstance(): RemoteSignerServiceClass {
    if (!RemoteSignerServiceClass.instance) {
      RemoteSignerServiceClass.instance = new RemoteSignerServiceClass();
    }
    return RemoteSignerServiceClass.instance;
  }

  // ============ Payload Encoding/Decoding ============

  /**
   * Encode a payload to JSON string for QR code
   */
  encodePayload(payload: RemoteSignerPayload): string {
    return JSON.stringify(payload);
  }

  /**
   * Decode a JSON string from QR code to payload
   */
  decodePayload(data: string): RemoteSignerPayload {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error('Invalid QR code: not valid JSON');
      }
      throw error;
    }

    // Never trust the wire: the payload must be a plain object carrying a
    // numeric version and a known type discriminator. Deeper, type-specific
    // validation happens in validateRequest / validateResponse / verifyPairing.
    if (!isPlainObject(parsed)) {
      throw new Error('Invalid payload: not an object');
    }
    const { v, t } = parsed;
    if (typeof v !== 'number' || (t !== 'req' && t !== 'res' && t !== 'pair')) {
      throw new Error('Invalid payload: missing or invalid version/type');
    }

    return parsed as unknown as RemoteSignerPayload;
  }

  /**
   * Get the size of an encoded payload in bytes
   */
  getPayloadSize(payload: RemoteSignerPayload): number {
    return new TextEncoder().encode(this.encodePayload(payload)).length;
  }

  /**
   * Check if payload needs animated QR (too large for single QR)
   */
  needsAnimatedQR(payload: RemoteSignerPayload): boolean {
    return (
      this.getPayloadSize(payload) > REMOTE_SIGNER_CONSTANTS.SINGLE_QR_MAX_BYTES
    );
  }

  // ============ Request Creation ============

  /**
   * Create a signing request from unsigned transactions
   */
  async createSigningRequest(
    unsignedTxns: algosdk.Transaction[],
    signerAddresses: string[],
    options?: {
      networkId?: NetworkId;
      authAddresses?: (string | undefined)[];
      dappName?: string;
      description?: string;
    }
  ): Promise<RemoteSignerRequest> {
    const networkService = NetworkService.getInstance();
    const networkId =
      options?.networkId ?? networkService.getCurrentNetworkId();
    // An offline signer can't check a custom network's node, and refuses a
    // genesis hash it doesn't know.
    if (findNetworkConfig(networkId)?.kind === 'custom')
      throw new Error("Airgap signing isn't available on custom networks.");
    const genesisHash = unsignedTxns[0]?.genesisHash
      ? Buffer.from(unsignedTxns[0].genesisHash).toString('base64')
      : '';

    const txns: SignableTransaction[] = unsignedTxns.map((txn, index) => {
      const txnAny = txn as any;
      const senderField = txnAny.from || txnAny.sender;
      const senderAddress = senderField?.publicKey
        ? algosdk.encodeAddress(senderField.publicKey)
        : String(senderField || '');
      return {
        i: index,
        b: Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString(
          'base64'
        ),
        s: signerAddresses[index] || senderAddress,
        a: options?.authAddresses?.[index],
      };
    });

    const request: RemoteSignerRequest = {
      v: REMOTE_SIGNER_CONSTANTS.PROTOCOL_VERSION,
      t: 'req',
      id: getCrypto().randomUUID(),
      ts: Date.now(),
      net: networkId,
      gh: genesisHash,
      txns,
    };

    // Add metadata if provided
    if (options?.dappName || options?.description) {
      request.meta = {
        app: options.dappName,
        desc: options.description,
      };
    }

    return request;
  }

  /**
   * Create a signing request from a single unsigned transaction
   */
  async createSingleTxnRequest(
    unsignedTxn: algosdk.Transaction,
    signerAddress: string,
    authAddress?: string
  ): Promise<RemoteSignerRequest> {
    return this.createSigningRequest(
      [unsignedTxn],
      [signerAddress],
      authAddress ? { authAddresses: [authAddress] } : undefined
    );
  }

  // ============ Response Creation ============

  /**
   * Create a success response with signed transactions
   */
  createSuccessResponse(
    requestId: string,
    signedTxns: Uint8Array[]
  ): RemoteSignerResponse {
    const sigs: SignedTransaction[] = signedTxns.map((txn, index) => ({
      i: index,
      b: Buffer.from(txn).toString('base64'),
    }));

    return {
      v: REMOTE_SIGNER_CONSTANTS.PROTOCOL_VERSION,
      t: 'res',
      id: requestId,
      ts: Date.now(),
      ok: true,
      sigs,
    };
  }

  /**
   * Create an error response
   */
  createErrorResponse(
    requestId: string,
    code: RemoteSignerErrorCode,
    message: string
  ): RemoteSignerResponse {
    return {
      v: REMOTE_SIGNER_CONSTANTS.PROTOCOL_VERSION,
      t: 'res',
      id: requestId,
      ts: Date.now(),
      ok: false,
      err: { c: code, m: message },
    };
  }

  // ============ Pairing ============

  /**
   * Create a pairing payload to export accounts from signer
   */
  createPairingPayload(
    deviceId: string,
    deviceName: string | undefined,
    accounts: { address: string; publicKey: string; label?: string }[]
  ): RemoteSignerPairing {
    return {
      v: REMOTE_SIGNER_CONSTANTS.PROTOCOL_VERSION,
      t: 'pair',
      dev: deviceId,
      name: deviceName,
      accts: accounts.map((acc) => ({
        addr: acc.address,
        pk: acc.publicKey,
        label: acc.label,
      })),
      ts: Date.now(),
    };
  }

  /**
   * Create an authenticated (v2) pairing payload. Delegates to the shared
   * module-level {@link createSignedPairingPayload}.
   */
  createSignedPairingPayload = createSignedPairingPayload;

  /**
   * Verify a scanned pairing payload (all-or-nothing, set-bound). Delegates to
   * the shared module-level {@link verifyPairing}.
   */
  verifyPairing = verifyPairing;

  // ============ Transaction Decoding ============

  /**
   * Decode a base64 unsigned transaction to human-readable format
   */
  decodeTransaction(base64Txn: string): DecodedTransactionInfo {
    const txnBytes = Buffer.from(base64Txn, 'base64');
    const txn = algosdk.decodeUnsignedTransaction(txnBytes);

    // Determine transaction type
    let type: TransactionDisplayType = 'unknown';
    switch (txn.type) {
      case 'pay':
        type = 'payment';
        break;
      case 'axfer':
        type = 'asset_transfer';
        break;
      case 'appl':
        type = 'app_call';
        break;
      case 'acfg':
        type = 'asset_config';
        break;
      case 'afrz':
        type = 'asset_freeze';
        break;
      case 'keyreg':
        type = 'key_registration';
        break;
      case 'stpf':
        type = 'state_proof';
        break;
    }

    // Decode note field
    let note: string | undefined;
    if (txn.note && txn.note.length > 0) {
      try {
        note = new TextDecoder().decode(txn.note);
      } catch {
        note = Buffer.from(txn.note).toString('hex');
      }
    }

    // algosdk 3.x keeps type-specific fields in per-type sub-objects
    // (`payment`, `assetTransfer`, `applicationCall`, ...), not at the top level
    // as v2 did. Reading the v2 names left the review screen's amount,
    // receiver, asset id and close-to blank (TASK-393). Display only: the bytes
    // that get signed are decoded separately in signRequest.
    const encodeAddr = (addr: algosdk.Address | undefined) =>
      addr ? addr.toString() : undefined;
    const pay = txn.payment;
    const axfer = txn.assetTransfer;
    const dangers = detectTransactionDangers(txn);
    const assetIndex: bigint | undefined =
      axfer?.assetIndex ??
      txn.assetConfig?.assetIndex ??
      txn.assetFreeze?.assetIndex;

    return {
      type,
      sender: txn.sender.toString(),
      receiver: encodeAddr(pay?.receiver ?? axfer?.receiver),
      amount: pay?.amount ?? axfer?.amount,
      fee: txn.fee,
      assetId: assetIndex,
      appId: txn.applicationCall?.appIndex,
      note,
      firstValid: txn.firstValid,
      lastValid: txn.lastValid,
      genesisId: txn.genesisID,
      genesisHash: txn.genesisHash
        ? Buffer.from(txn.genesisHash).toString('base64')
        : '',
      rekeyTo: dangers.rekeyTo,
      closeRemainderTo: dangers.closeRemainderTo,
      assetCloseTo: dangers.assetCloseTo,
      assetSender: encodeAddr(axfer?.assetSender),
      dangers: describeTransactionDangers(txn),
      raw: txn,
    };
  }

  /**
   * Decode all transactions in a request
   */
  decodeRequestTransactions(
    request: RemoteSignerRequest
  ): DecodedTransactionInfo[] {
    return request.txns.map((txn) => this.decodeTransaction(txn.b));
  }

  // ============ Signing (Signer Mode) ============

  /**
   * Sign all transactions in a request
   * This is called on the signer device
   */
  async signRequest(
    request: RemoteSignerRequest,
    pin: string,
    onProgress?: (index: number, total: number) => void
  ): Promise<RemoteSignerResponse> {
    try {
      const signedTxns: Uint8Array[] = [];
      const total = request.txns.length;

      // TASK-439: refuse the whole request, before any key is loaded, if any
      // transaction is a permanent non-participation keyreg.
      for (const txnData of request.txns) {
        assertSignableKeyreg(Buffer.from(txnData.b, 'base64'));
      }

      for (let i = 0; i < total; i++) {
        const txnData = request.txns[i];
        onProgress?.(i + 1, total);

        // Decode the unsigned transaction
        const txnBytes = Buffer.from(txnData.b, 'base64');
        const txn = algosdk.decodeUnsignedTransaction(txnBytes);

        // Sign with the appropriate address
        const signerAddress = txnData.a || txnData.s; // Use auth address if provided
        const signedTxnBlob = await SecureKeyManager.signTransaction(
          txn,
          signerAddress,
          pin
        );

        signedTxns.push(signedTxnBlob);
      }

      return this.createSuccessResponse(request.id, signedTxns);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Signing failed';
      return this.createErrorResponse(request.id, 'FAILED', message);
    }
  }

  // ============ Response Processing (Wallet Mode) ============

  /**
   * Extract signed transactions from a response
   */
  extractSignedTransactions(response: RemoteSignerResponse): Uint8Array[] {
    if (!response.ok || !response.sigs) {
      throw new Error(
        response.err?.m || 'Response does not contain signatures'
      );
    }

    return response.sigs
      .sort((a, b) => a.i - b.i)
      .map((sig) => Buffer.from(sig.b, 'base64'));
  }

  /**
   * Strictly validate a response ENVELOPE against its request.
   *
   * This runs BEFORE any blob is mapped onto a request transaction or decoded
   * (see {@link verifyRemoteSignerResponse} for the content/signature gate). It
   * never trusts the wire: the response must be a plain `res` object stamped
   * with the UNCHANGED protocol version, and — for a success response — its
   * signatures must be an EXACT `0..n-1` permutation over the request
   * transactions (integer indices, no dup/gap), each blob a bounded, canonical
   * base64 string. Any deviation is rejected here, before mapping.
   */
  validateResponse(
    response: RemoteSignerResponse,
    request: RemoteSignerRequest
  ): { valid: boolean; error?: string } {
    // Delegate to the dependency-light, unit-tested pure core. Treat the
    // response as untrusted runtime data (it came from a scanned QR).
    return validateResponseEnvelope(response, request.id, request.txns.length);
  }

  // ============ Type Guards (re-exported for convenience) ============

  isRequest = isRemoteSignerRequest;
  isResponse = isRemoteSignerResponse;
  isPairing = isRemoteSignerPairing;
}

// Export singleton instance
export const RemoteSignerService = RemoteSignerServiceClass.getInstance();

// Export class for testing
export { RemoteSignerServiceClass };

// Export animated QR service
export { AnimatedQRService } from './animatedQR';
export type {
  AnimatedQRConfig,
  AnimatedQREncodeResult,
  AnimatedQRDecodeState,
} from './animatedQR';

// Re-export the pure pairing crypto surface so consumers (and tests) can import
// it from the service entry point as well as from './pairing'.
export {
  buildPairingMessage,
  verifyPairing,
  PAIRING_MESSAGE_DOMAIN,
} from './pairing';
export type {
  BuildPairingMessageParams,
  VerifiedPairing,
  VerifiedPairingAccount,
  PairingVerificationResult,
} from './pairing';

// Pairing QR transport helpers (static-vs-animated threshold + UR detection).
export {
  encodedByteLength,
  shouldUseAnimatedQR,
  isUrEncodedFrame,
} from './qrTransport';

// Verify-result → wallet-import mapping (derived pubkey + authLevel wiring).
export { mapVerifiedPairingToImportRequests } from './pairingImport';
