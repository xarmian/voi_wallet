import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import {
  assertActiveNetwork,
  getActiveNetworkId,
  NetworkChangedError,
} from '@/services/network/activeNetwork';
import { NetworkId } from '@/types/network';
import { isUserRejection } from '@/services/auth/userRejection';
import {
  type AccountBalance,
  WalletAccount,
  LedgerSigningInfo,
  LedgerAccountError,
  LedgerDeviceNotConnectedError,
  LedgerUserRejectedError,
  AccountType,
} from '@/types/wallet';
import { isSoftwareAuthError } from '@/services/secure/authErrors';
import {
  compareBigIntSafe,
  compareBigInt,
  subtractBigIntSafe,
} from '@/utils/bigint';
import { SECURITY_CONFIG, SECURITY_MESSAGES } from '@/config/security';
import {
  SecureKeyManager,
  type PostQuantumSigningOptions,
} from '@/services/secure/keyManager';
import {
  FalconFeeTooLowError,
  FalconSigningCheckError,
  POST_QUANTUM_REKEY_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
  PostQuantumUnsupportedError,
  controllerCantSignCopy,
} from '@/services/secure/falcon/postQuantum';
import {
  FalconEntropyLengthError,
  FalconSelfCheckError,
  FalconUnavailableError,
} from '@/services/secure/falcon/falconKeys';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  findFalconSigner,
  findOwnKeySigner,
  findUsableOwnKey,
  holdsUsableFalconKey,
} from '@/services/wallet/ownKeyCustody';
import { TransactionTracker } from '@/services/security/transactionTracker';
import { Arc200TransactionService, Arc200TransactionGroup } from './arc200';
import { Arc72TransactionService, Arc72TransactionGroup } from './arc72';
import {
  toLedgerFriendlyError,
  buildUserFacingLedgerMessage,
} from '@/services/ledger/errors';
import { ledgerTransportService } from '@/services/ledger/transport';
import { ledgerAlgorandService } from '@/services/ledger/algorand';
import { useWalletStore } from '@/store/walletStore';
import { safeDappText } from '@/utils/dappText';
import { errorKind, redactError } from '@/utils/logRedaction';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import {
  applyFalconPerByteFee,
  noteSurcharge,
  senderFeeParams,
  type SenderFeeParams,
  signerSchemeFor,
  type SignerScheme,
} from './pqFees';
import { applyReviewedFee } from './reviewedFee';
import { CHAT_KEY_NOTE_PREFIX } from '@/services/messaging/types';

/** Why a send that would publish a chat key is refused. */
const CHAT_REGISTRATION_REFUSED =
  'This note would change your chat key, the key others use to send you messages. Chat keys can only be changed from Messages.';

/**
 * A payment to the sender's own address whose note starts like a chat key
 * registration publishes that key. A payment link or QR code can fill in both
 * the receiver and the note, so the send flow never builds one; the wallet's
 * own registration uses its own builder and signing review.
 */
function publishesChatKey(params: TransactionParams): boolean {
  return (
    params.note?.startsWith(CHAT_KEY_NOTE_PREFIX) === true &&
    sameAccount(params.from, params.to)
  );
}

/**
 * Whether two address strings name one account. The last base32 character
 * carries 2 bits no decoder reads, so one account has up to four valid
 * spellings: compare the decoded keys, not the strings.
 */
function sameAccount(a: string, b: string): boolean {
  try {
    return (
      algosdk.encodeAddress(algosdk.decodeAddress(a).publicKey) ===
      algosdk.encodeAddress(algosdk.decodeAddress(b).publicKey)
    );
  } catch {
    return a === b;
  }
}

/**
 * A post-quantum refusal from the signer: a path without the opt-in, a fee
 * below the Falcon floor, a failed network or fee check, a failed self-check,
 * or Falcon unusable here. None is a device problem, so none is relabelled or
 * retried (a retry would only read the key again).
 */
function isPostQuantumRefusal(error: unknown): boolean {
  return (
    error instanceof PostQuantumUnsupportedError ||
    error instanceof FalconFeeTooLowError ||
    error instanceof FalconSigningCheckError ||
    error instanceof FalconSelfCheckError ||
    error instanceof FalconUnavailableError ||
    error instanceof FalconEntropyLengthError
  );
}

export interface TransactionParams {
  /** The ARC-200 or ARC-72 group to sign, instead of building one. */
  preparedGroup?: Arc200TransactionGroup | Arc72TransactionGroup;
  from: string;
  to: string;
  amount: number | bigint;
  assetId?: number;
  assetType?: 'voi' | 'asa' | 'arc200' | 'arc72';
  contractId?: number;
  tokenId?: string;
  note?: string;
  payForNoteSize?: true;
  /** The fee the person approved for a native or ASA send only. */
  reviewedFee?: number;
  networkId?: NetworkId; // Network to execute the transaction on
}

export interface UnsignedTransaction {
  txn: algosdk.Transaction;
  txnBytes: Uint8Array;
}

export interface UnsignedTransactionGroup {
  transactions: algosdk.Transaction[];
  txnBytes: Uint8Array[];
  needsMbrPayment?: boolean;
}

export interface SignProgressCallbacks {
  onLedgerPrompt?: (ctx: { index: number; total: number }) => void;
  onLedgerSigned?: (ctx: { index: number; total: number }) => void;
  onLedgerRejected?: (ctx: {
    index: number;
    total: number;
    error: Error;
  }) => void;
  onNetworkSubmit?: () => void;
  // `confirmed` is false when the tx was submitted but not yet confirmed within
  // the round window. Carried here (not just in the return value) because the
  // auth modal consumes the result published from this callback.
  onNetworkConfirmed?: (txId: string, confirmed?: boolean) => void;
}

export class TransactionService {
  private static readonly CACHE_TTL_MS = 5 * 60_000; // Extend TTL to 5 minutes for Ledger flows
  private static readonly MAX_CACHE_ENTRIES = 100;
  private static transactionCache = new Map<
    string,
    {
      timestamp: number;
      txn: UnsignedTransaction | UnsignedTransactionGroup;
    }
  >();

  /**
   * The unsigned-transaction cache key. The network and the signer scheme are
   * part of it: the same send on another network, or after the sender's
   * signer changed scheme (a rekey to a post-quantum key), must not reuse a
   * transaction built with another genesis or fee.
   */
  private static getTransactionCacheKey(
    params: TransactionParams,
    scheme: SignerScheme
  ): string {
    const normalized = {
      networkId: params.networkId ?? null,
      scheme,
      from: params.from,
      to: params.to,
      // JSON.stringify throws on bigint; serialize to string so the cache key
      // stays stable and serializable for both number and bigint amounts.
      amount: params.amount?.toString() ?? null,
      assetId: params.assetId ?? null,
      assetType: params.assetType ?? null,
      contractId: params.contractId ?? null,
      tokenId: params.tokenId ?? null,
      note: params.note ?? null,
      payForNoteSize: params.payForNoteSize,
      reviewedFee: params.reviewedFee,
    };
    return JSON.stringify(normalized);
  }

  private static async transactionCacheKeyFor(
    params: TransactionParams
  ): Promise<string> {
    return TransactionService.getTransactionCacheKey(
      params,
      await signerSchemeFor(params.from, params.networkId)
    );
  }

  /** The rekey cache key, with the network and the signer scheme in it. */
  private static getRekeyCacheKey(params: {
    fromAddress: string;
    rekeyToAddress?: string;
    note?: string;
    reverse?: boolean;
    networkId?: NetworkId;
    scheme: SignerScheme;
  }): string {
    const base = params.reverse ? 'rekey:reverse' : 'rekey';
    return `${base}:${params.networkId ?? ''}:${params.scheme}:${
      params.fromAddress
    }:${params.rekeyToAddress ?? ''}:${params.note ?? ''}`;
  }

  private static async rekeyCacheKeyFor(params: {
    fromAddress: string;
    rekeyToAddress?: string;
    note?: string;
    reverse?: boolean;
    networkId?: NetworkId;
  }): Promise<string> {
    return TransactionService.getRekeyCacheKey({
      ...params,
      scheme: await signerSchemeFor(params.fromAddress, params.networkId),
    });
  }

  private static getCachedTransaction(
    cacheKey: string
  ): UnsignedTransaction | UnsignedTransactionGroup | null {
    const cached = TransactionService.transactionCache.get(cacheKey);
    if (!cached) {
      return null;
    }
    if (Date.now() - cached.timestamp > TransactionService.CACHE_TTL_MS) {
      TransactionService.transactionCache.delete(cacheKey);
      return null;
    }
    return cached.txn;
  }

  /**
   * `epoch` is the wipe epoch the preparation took when it started: one that
   * straddled a wipe, or started during one, built from the previous wallet's
   * state, so its result is returned but not cached (TASK-469).
   */
  private static cacheTransaction(
    cacheKey: string,
    txn: UnsignedTransaction | UnsignedTransactionGroup,
    epoch: number
  ) {
    if (wipedSince(epoch)) return;
    // Prune expired entries first
    TransactionService.pruneExpiredEntries();
    // Evict LRU/oldest entries if over limit
    if (
      TransactionService.transactionCache.size >=
      TransactionService.MAX_CACHE_ENTRIES
    ) {
      TransactionService.evictOldestEntries(
        TransactionService.transactionCache.size -
          TransactionService.MAX_CACHE_ENTRIES +
          1
      );
    }
    TransactionService.transactionCache.set(cacheKey, {
      timestamp: Date.now(),
      txn,
    });
  }

  /** TASK-469: forget every prepared transaction (the wipe reset). */
  static resetForWipe(): void {
    TransactionService.transactionCache.clear();
  }

  private static clearCachedTransaction(cacheKey: string) {
    TransactionService.transactionCache.delete(cacheKey);
  }

  /**
   * Forget a transaction that was sent, so the same request builds a new one.
   * Found by id, not by a rebuilt key: the key holds the sender's signer
   * scheme, which a rekey that just landed can change.
   */
  static forgetSubmittedTransaction(txId: string): void {
    for (const [key, { txn }] of TransactionService.transactionCache) {
      const first = 'transactions' in txn ? txn.transactions[0] : txn.txn;
      if (first.txID() === txId) {
        TransactionService.transactionCache.delete(key);
      }
    }
  }

  private static pruneExpiredEntries(): void {
    const now = Date.now();
    for (const [key, value] of TransactionService.transactionCache.entries()) {
      if (now - value.timestamp > TransactionService.CACHE_TTL_MS) {
        TransactionService.transactionCache.delete(key);
      }
    }
  }

  private static evictOldestEntries(count: number): void {
    if (count <= 0) return;
    // Create an array of [key, timestamp] and sort by timestamp ascending
    const entries = Array.from(
      TransactionService.transactionCache.entries()
    ).map(([key, value]) => ({ key, timestamp: value.timestamp }));
    entries.sort((a, b) => a.timestamp - b.timestamp);
    for (let i = 0; i < Math.min(count, entries.length); i += 1) {
      TransactionService.transactionCache.delete(entries[i].key);
    }
  }

  private static cacheAndReturn<
    T extends UnsignedTransaction | UnsignedTransactionGroup,
  >(cacheKey: string, txn: T, epoch: number): T {
    TransactionService.cacheTransaction(cacheKey, txn, epoch);
    return txn;
  }

  /**
   * Expose the cached unsigned transaction for recovery flows.
   */
  static async getCachedUnsignedTransaction(
    params: TransactionParams
  ): Promise<UnsignedTransaction | UnsignedTransactionGroup | null> {
    // ARC-200 and ARC-72 decisions depend on current escrow state; never reuse
    // the cache.
    const assetType = TransactionService.determineAssetType(params);
    if (assetType === 'arc200' || assetType === 'arc72') {
      return params.preparedGroup ?? null;
    }
    const cacheKey = await TransactionService.transactionCacheKeyFor(params);
    const cached = TransactionService.getCachedTransaction(cacheKey);
    return cached;
  }

  private static async ensureLedgerSigningReadiness(
    account: Pick<WalletAccount, 'address'>,
    networkId?: NetworkId
  ): Promise<LedgerSigningInfo | null> {
    try {
      const signingInfo = await SecureKeyManager.getSigningInfo(
        account.address,
        networkId ?? NetworkService.getInstance().getCurrentNetworkId()
      );
      if (!signingInfo) {
        return null;
      }

      let ledgerInfo: LedgerSigningInfo | null = null;

      if (signingInfo.signingAccountId) {
        ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
          signingInfo.signingAccountId,
          { lookupByAddress: false }
        ).catch(() => null);
      }

      if (!ledgerInfo && signingInfo.signingAddress) {
        ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
          signingInfo.signingAddress
        ).catch(() => null);
      }

      if (!ledgerInfo) {
        ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
          account.address
        ).catch(() => null);
      }

      // If we have Ledger signing info, return it regardless of current connection state.
      // Connection will be established on-demand during signing.
      return ledgerInfo ?? null;
    } catch (error) {
      if (error instanceof LedgerDeviceNotConnectedError) {
        throw error;
      }
      return null;
    }
  }
  static async buildTransaction(
    params: TransactionParams
  ): Promise<UnsignedTransaction | UnsignedTransactionGroup> {
    if (publishesChatKey(params)) {
      throw new Error(CHAT_REGISTRATION_REFUSED);
    }
    const epoch = wipeEpoch();
    const assetType = TransactionService.determineAssetType(params);
    if (assetType === 'arc200') {
      return TransactionService.buildArc200Transaction(params);
    }
    if (assetType === 'arc72') {
      return TransactionService.buildArc72Transaction(params);
    }
    const cacheKey = await TransactionService.transactionCacheKeyFor(params);
    const cached = TransactionService.getCachedTransaction(cacheKey);
    if (cached) {
      return cached;
    }

    switch (assetType) {
      case 'voi':
        return TransactionService.cacheAndReturn(
          cacheKey,
          await TransactionService.buildVoiTransaction(params),
          epoch
        );
      case 'asa':
        return TransactionService.cacheAndReturn(
          cacheKey,
          await TransactionService.buildAsaTransaction(params),
          epoch
        );
      default:
        throw new Error('Unknown asset type');
    }
  }

  static determineAssetType(
    params: TransactionParams
  ): 'voi' | 'asa' | 'arc200' | 'arc72' {
    if (params.assetType) {
      return params.assetType;
    }

    // Legacy support: determine from assetId, contractId, and tokenId
    if (params.contractId && params.tokenId) {
      return 'arc72';
    }

    if (params.contractId) {
      return 'arc200';
    }

    if (params.assetId && params.assetId > 0) {
      return 'asa';
    }

    return 'voi';
  }

  private static async transferFee(
    params: TransactionParams,
    groupParams?: algosdk.SuggestedParams
  ) {
    if (groupParams)
      return {
        params: { ...groupParams, flatFee: true, fee: groupParams.minFee },
        scheme: 'ed25519' as const,
        quote: { minFee: BigInt(groupParams.minFee), perByte: 0n },
      };
    const service = params.networkId
      ? NetworkService.getInstance(params.networkId)
      : NetworkService.getInstance();
    return senderFeeParams(service, params.from, params.networkId);
  }

  private static makeTransfer(
    params: TransactionParams,
    assetType: 'voi' | 'asa',
    fee: SenderFeeParams
  ): algosdk.Transaction {
    const transfer = {
      sender: params.from,
      receiver: params.to,
      amount: params.amount,
      note: params.note ? new Uint8Array(Buffer.from(params.note)) : undefined,
      suggestedParams: fee.params,
    };
    const txn =
      assetType === 'voi'
        ? algosdk.makePaymentTxnWithSuggestedParamsFromObject(transfer)
        : algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
            ...transfer,
            assetIndex: params.assetId!,
          });
    applyFalconPerByteFee(txn, fee);
    if (assetType === 'voi' && params.payForNoteSize)
      txn.fee += noteSurcharge(txn.note.length, fee.quote.minFee);
    return txn;
  }

  private static async estimateTransferFee(
    params: TransactionParams,
    assetType: 'voi' | 'asa'
  ): Promise<bigint> {
    const fee = await TransactionService.transferFee(params);
    // Validation already reports invalid amounts. The SDK cannot encode negatives.
    const amount = BigInt(params.amount);
    if (amount < 0n || (assetType === 'asa' && amount === 0n))
      return fee.scheme === 'falcon'
        ? BigInt(fee.params.fee)
        : fee.quote.minFee;

    // Before a recipient is entered, the sender has the same encoded size.
    const to = algosdk.isValidAddress(params.to) ? params.to : params.from;
    return TransactionService.makeTransfer({ ...params, to }, assetType, fee)
      .fee;
  }

  static async buildVoiTransaction(
    params: TransactionParams,
    groupParams?: algosdk.SuggestedParams
  ): Promise<UnsignedTransaction> {
    try {
      const fee = await TransactionService.transferFee(params, groupParams);

      if (!algosdk.isValidAddress(params.from)) {
        throw new Error('Invalid sender address');
      }

      if (!algosdk.isValidAddress(params.to)) {
        throw new Error('Invalid recipient address');
      }

      if (BigInt(params.amount) < 0n) {
        throw new Error('Amount cannot be negative');
      }

      const txn = TransactionService.makeTransfer(params, 'voi', fee);
      applyReviewedFee(txn, params.reviewedFee);

      const txnBytes = algosdk.encodeUnsignedTransaction(txn);

      const result: UnsignedTransaction = {
        txn,
        txnBytes,
      };
      return result;
    } catch (error) {
      console.error('Failed to build VOI transaction:', redactError(error));
      throw new Error(
        `VOI transaction build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async buildAsaTransaction(
    params: TransactionParams,
    groupParams?: algosdk.SuggestedParams
  ): Promise<UnsignedTransaction> {
    try {
      const fee = await TransactionService.transferFee(params, groupParams);

      if (!algosdk.isValidAddress(params.from)) {
        throw new Error('Invalid sender address');
      }

      if (!algosdk.isValidAddress(params.to)) {
        throw new Error('Invalid recipient address');
      }

      if (
        BigInt(params.amount) <= 0n &&
        !(
          groupParams &&
          params.from === params.to &&
          BigInt(params.amount) === 0n
        )
      ) {
        throw new Error('Amount must be greater than 0');
      }

      if (!params.assetId) {
        throw new Error('Asset ID is required for ASA transactions');
      }

      const txn = TransactionService.makeTransfer(params, 'asa', fee);
      applyReviewedFee(txn, params.reviewedFee);

      const txnBytes = algosdk.encodeUnsignedTransaction(txn);

      const result: UnsignedTransaction = {
        txn,
        txnBytes,
      };
      return result;
    } catch (error) {
      console.error('Failed to build ASA transaction:', redactError(error));
      throw new Error(
        `ASA transaction build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async buildArc200Transaction(
    params: TransactionParams
  ): Promise<UnsignedTransactionGroup> {
    try {
      if (!params.contractId) {
        throw new Error('Contract ID is required for ARC-200 transactions');
      }

      const arc200Params = {
        from: params.from,
        to: params.to,
        amount: params.amount,
        contractId: params.contractId,
        note: params.note,
        networkId: params.networkId,
      };

      const result =
        params.preparedGroup ??
        (await Arc200TransactionService.buildArc200TransferGroup(arc200Params));

      return {
        transactions: result.transactions,
        txnBytes: result.txnBytes,
        needsMbrPayment: result.needsMbrPayment,
      };
    } catch (error) {
      console.error('Failed to build ARC-200 transaction:', redactError(error));
      throw new Error(
        `ARC-200 transaction build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  static async buildArc72Transaction(
    params: TransactionParams
  ): Promise<UnsignedTransactionGroup> {
    try {
      if (!params.contractId) {
        throw new Error('Contract ID is required for ARC-72 transactions');
      }

      if (!params.tokenId) {
        throw new Error('Token ID is required for ARC-72 transactions');
      }

      const arc72Params = {
        from: params.from,
        to: params.to,
        tokenId: params.tokenId,
        contractId: params.contractId,
        note: params.note,
        networkId: params.networkId,
      };

      const result =
        params.preparedGroup ??
        (await Arc72TransactionService.buildArc72TransferGroup(arc72Params));

      return {
        transactions: result.transactions,
        txnBytes: result.txnBytes,
        needsMbrPayment: result.needsMbrPayment,
      };
    } catch (error) {
      console.error('Failed to build ARC-72 transaction:', redactError(error));
      throw new Error(
        `ARC-72 transaction build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  // Legacy method for backward compatibility
  static async buildPaymentTransaction(
    params: TransactionParams
  ): Promise<UnsignedTransaction> {
    const result = await TransactionService.buildTransaction(params);

    if ('transactions' in result) {
      throw new Error(
        'Legacy buildPaymentTransaction cannot handle transaction groups. Use buildTransaction instead.'
      );
    }

    return result;
  }

  /**
   * @param opts - The caller's post-quantum opt-in, passed on unchanged to
   *   SecureKeyManager.signTransaction; only the supported send paths have it.
   */
  static async signTransaction(
    unsignedTxn: UnsignedTransaction | UnsignedTransactionGroup,
    account: Pick<WalletAccount, 'address'>,
    pin?: string,
    callbacks?: SignProgressCallbacks,
    networkId?: NetworkId,
    signal?: AbortSignal,
    opts?: PostQuantumSigningOptions
  ): Promise<Uint8Array | Uint8Array[]> {
    try {
      // Determine if this is a Ledger signing flow by probing readiness
      const ledgerInfo = await TransactionService.ensureLedgerSigningReadiness(
        account,
        networkId
      ).catch(() => null);

      if ('transactions' in unsignedTxn) {
        // Handle transaction group
        const signedTxns: Uint8Array[] = [];
        const total = unsignedTxn.transactions.length;
        for (let i = 0; i < total; i += 1) {
          const txn = unsignedTxn.transactions[i];
          // After Cancel, no entry of the group reaches the device.
          TransactionService.throwIfAborted(signal);
          if (ledgerInfo) {
            callbacks?.onLedgerPrompt?.({ index: i + 1, total });
          }
          const signedTxn = await SecureKeyManager.signTransaction(
            txn,
            account.address,
            pin,
            networkId,
            signal,
            opts
          ).catch((err) => {
            // A signing stopped by its abort is not a device rejection.
            if (ledgerInfo && !TransactionService.stoppedByAbort(err, signal)) {
              const error = err instanceof Error ? err : new Error(String(err));
              callbacks?.onLedgerRejected?.({ index: i + 1, total, error });
            }
            throw err;
          });
          signedTxns.push(signedTxn);
          if (ledgerInfo) {
            callbacks?.onLedgerSigned?.({ index: i + 1, total });
          }
        }
        return signedTxns;
      } else {
        // Handle single transaction
        if (ledgerInfo) {
          callbacks?.onLedgerPrompt?.({ index: 1, total: 1 });
        }
        const result = await SecureKeyManager.signTransaction(
          unsignedTxn.txn,
          account.address,
          pin,
          networkId,
          signal,
          opts
        ).catch((err) => {
          // A signing stopped by its abort is not a device rejection.
          if (ledgerInfo && !TransactionService.stoppedByAbort(err, signal)) {
            const error = err instanceof Error ? err : new Error(String(err));
            callbacks?.onLedgerRejected?.({ index: 1, total: 1, error });
          }
          throw err;
        });
        if (ledgerInfo) {
          callbacks?.onLedgerSigned?.({ index: 1, total: 1 });
        }
        return result;
      }
    } catch (error) {
      console.error(
        'TransactionService: Failed to sign transaction:',
        redactError(error)
      );

      // Propagate Ledger errors and a cancellation unchanged: the recovery
      // loop classifies a Ledger error by its type and code, so a rejection
      // on the device must keep both. A post-quantum refusal keeps its type
      // too, so the recovery loop never retries it as a device error.
      if (
        error instanceof LedgerAccountError ||
        signal?.aborted ||
        isPostQuantumRefusal(error)
      ) {
        throw error;
      }
      throw new Error(
        `Transaction signing failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Attempt to sign the transaction, and if a recoverable Ledger error occurs,
   * try to reconnect and verify the app, then retry once.
   */
  private static async signTransactionWithRecovery(
    unsignedTxn: UnsignedTransaction | UnsignedTransactionGroup,
    account: Pick<WalletAccount, 'address'>,
    pin?: string,
    maxRetries: number = 2,
    callbacks?: SignProgressCallbacks,
    networkId?: NetworkId,
    signal?: AbortSignal,
    opts?: PostQuantumSigningOptions
  ): Promise<Uint8Array | Uint8Array[]> {
    let attempt = 0;
    let lastError: unknown;
    const baseDelayMs = 400;

    while (attempt <= maxRetries) {
      try {
        TransactionService.throwIfAborted(signal);
        if (attempt > 0) {
          // On retries, ensure connection/app are ready
          const signingInfo = await SecureKeyManager.getSigningInfo(
            account.address,
            networkId ?? NetworkService.getInstance().getCurrentNetworkId()
          ).catch((e) => {
            console.warn(
              'Recovery: failed to read signing info:',
              redactError(e)
            );
            return null;
          });
          TransactionService.throwIfAborted(signal);

          const targetIdentifier =
            signingInfo?.signingAccountId || account.address;
          const ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
            targetIdentifier,
            { lookupByAddress: !signingInfo?.signingAccountId }
          ).catch((e) => {
            console.warn(
              'Recovery: failed to get Ledger signing info:',
              redactError(e)
            );
            return null;
          });
          TransactionService.throwIfAborted(signal);

          if (ledgerInfo?.deviceId) {
            const connected = ledgerTransportService.getConnectedDevice();
            if (!connected || connected.id !== ledgerInfo.deviceId) {
              // The connect runs on this send's signal, so an abort while it
              // runs cancels it. A cancelled connect's rejection is swallowed
              // below, and the check after it throws 'Signing cancelled'.
              TransactionService.throwIfAborted(signal);
              await ledgerTransportService
                .connect(ledgerInfo.deviceId, { signal })
                .catch((connectError) => {
                  console.warn(
                    'Recovery: Failed to reconnect to Ledger device:',
                    redactError(connectError)
                  );
                });
              TransactionService.throwIfAborted(signal);
            }
            try {
              await ledgerAlgorandService.verifyApp({ requireAppOpen: true });
            } catch (verifyError) {
              TransactionService.throwIfAborted(signal);
              console.warn(
                'Recovery: Failed to verify Algorand app on Ledger:',
                redactError(verifyError)
              );

              // If wrong app is open (BOLOS/other), only stop retrying if this is the last attempt
              // This allows the user time to open the Algorand app
              if (
                verifyError instanceof Error &&
                verifyError.message
                  .toLowerCase()
                  .includes('app is open instead')
              ) {
                if (attempt >= maxRetries) {
                  throw verifyError; // Stop retrying only on final attempt
                }
                // Otherwise continue to retry, giving user time to open the app
              }
            }
            TransactionService.throwIfAborted(signal);
          }

          // Small backoff before retrying sign
          const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
          await TransactionService.delay(delayMs);
        }

        TransactionService.throwIfAborted(signal);
        return await TransactionService.signTransaction(
          unsignedTxn,
          account,
          pin,
          callbacks,
          networkId,
          signal,
          opts
        );
      } catch (err) {
        // A cancellation is never relabelled as a retryable Ledger error.
        if (signal?.aborted) throw err;
        lastError = err;
        // Software-key auth failures (PIN required / invalid PIN) are NOT Ledger
        // errors and are NOT recoverable by reconnecting/verifying hardware.
        // Surface them immediately instead of running the Ledger retry loop and
        // relabeling them "unlock your Ledger device (Attempt N)" (PR6.1).
        if (isSoftwareAuthError(err)) {
          throw err instanceof Error ? err : new Error(String(err));
        }
        // A post-quantum refusal is decided before or at the key read, and a
        // retry would read the key again: surface it once, unchanged.
        if (isPostQuantumRefusal(err)) {
          throw err;
        }
        const friendly = toLedgerFriendlyError(err, { attemptCount: attempt });
        console.log('Ledger signing recovery friendly error', {
          attempt,
          code: friendly.code,
          retryable: friendly.retryable,
          message: friendly.message,
          originalName: friendly.original?.name,
          originalCode: (friendly.original as any)?.code,
        });
        if (friendly.code === 'LEDGER_USER_REJECTED') {
          const originalMessage = friendly.original?.message;
          const rejectionError = new LedgerUserRejectedError(
            'Transaction cancelled by user'
          );
          if (originalMessage && rejectionError.message !== originalMessage) {
            rejectionError.stack =
              friendly.original?.stack ?? rejectionError.stack;
          }
          throw rejectionError;
        }
        if (!friendly.retryable) {
          throw (
            friendly.original ??
            new Error(buildUserFacingLedgerMessage(friendly))
          );
        }
        if (attempt >= maxRetries) {
          throw new Error(buildUserFacingLedgerMessage(friendly));
        }
        attempt += 1;
        continue;
      }
    }

    // Should not reach here
    throw lastError instanceof Error
      ? lastError
      : new Error('Unknown signing failure');
  }

  /**
   * @param options - `signal` cancels; the post-quantum opt-in is the
   *   caller's, threaded to the signer: the send paths that support a Falcon
   *   signer pass it, and for every other caller a Falcon signer refuses
   *   before any key read. `beforeSign` is called once, after the build and
   *   before any signing, with the transactions that are then signed. It must
   *   be synchronous. `beforeSubmit` is awaited after signing, before the last
   *   cancel and network checks, so nothing was submitted while it runs. What
   *   either throws ends the send and reaches the caller as it is.
   */
  static async sendTransaction(
    params: TransactionParams,
    account: Pick<WalletAccount, 'address' | 'type'>,
    pin?: string,
    callbacks?: SignProgressCallbacks,
    options?: {
      signal?: AbortSignal;
      allowPostQuantum?: true;
      beforeSign?: (txns: algosdk.Transaction[]) => void;
      beforeSubmit?: () => Promise<void>;
      onSignedSubmit?: (
        resubmit: () => Promise<{ txId: string; confirmed: boolean }>
      ) => void;
    }
  ): Promise<{ txId: string; confirmed: boolean }> {
    // TASK-492: a send that straddles a wipe is not recorded after it.
    const wipeEpochAtStart = wipeEpoch();
    // The network the send is built for; it is submitted only while active.
    const sendNetworkId = params.networkId ?? getActiveNetworkId();
    let submitted = false;
    let refusedByCaller = false;
    try {
      const cacheKey = await TransactionService.transactionCacheKeyFor(params);

      // Build the transaction
      const unsignedTxn = await TransactionService.buildTransaction(params);

      // Nothing from here to the signature builds or changes a transaction.
      try {
        options?.beforeSign?.(
          'transactions' in unsignedTxn
            ? unsignedTxn.transactions
            : [unsignedTxn.txn]
        );
      } catch (error) {
        refusedByCaller = true;
        throw error;
      }

      // Sign the transaction with recovery-aware handling
      const signedTxnBlob =
        await TransactionService.signTransactionWithRecovery(
          unsignedTxn,
          account,
          pin,
          2,
          callbacks,
          params.networkId,
          options?.signal,
          { allowPostQuantum: options?.allowPostQuantum }
        );

      if (options?.beforeSubmit) {
        try {
          await options.beforeSubmit();
        } catch (error) {
          refusedByCaller = true;
          throw error;
        }
      }

      // Cancel stops the send up to here, never after it is issued.
      TransactionService.throwIfAborted(options?.signal);
      assertActiveNetwork(sendNetworkId);
      submitted = true;
      // Submit to network with basic retry
      callbacks?.onNetworkSubmit?.();
      // A retry sends the identical signed bytes and keeps the original transaction ID.
      const submit = async () => {
        assertActiveNetwork(sendNetworkId);
        // submitWithRetries returns { txId, confirmed }; propagate `confirmed` so
        // callers (and ultimately the UI) can distinguish a confirmed send from a
        // submitted-but-still-pending one.
        const { txId, confirmed } = await TransactionService.submitWithRetries(
          signedTxnBlob,
          sendNetworkId
        );
        // The transaction has been sent; a failing callback must not report it as failed.
        try {
          callbacks?.onNetworkConfirmed?.(txId, confirmed);
        } catch (error) {
          console.warn(
            '[TransactionService] onNetworkConfirmed callback failed',
            errorKind(error)
          );
        }

        // Record successful transaction for replay protection.
        // Pass the exact amount as a string so the tracker's identical-transaction
        // dedup stays precise for high-decimal amounts above Number.MAX_SAFE_INTEGER.
        await TransactionTracker.recordTransaction(
          txId,
          params.from,
          params.to,
          params.amount.toString(),
          wipeEpochAtStart
        );

        // Trigger balance refresh for affected accounts after successful transaction
        TransactionService.notifyTransactionSuccess(params.from, params.to);

        TransactionService.clearCachedTransaction(cacheKey);

        return { txId, confirmed };
      };
      options?.onSignedSubmit?.(submit);
      return await submit();
    } catch (error) {
      // The caller's own refusal goes back to it.
      if (refusedByCaller) throw error;
      // A failure after Cancel, before the send, is the cancellation's.
      if (!submitted && options?.signal?.aborted) throw error;
      // So is a network switch before the send, which keeps its own text.
      if (!submitted && error instanceof NetworkChangedError) throw error;
      const userRejected = isUserRejection(error);
      console.error('Failed to send transaction:', redactError(error));
      if (!userRejected) {
        try {
          TransactionService.notifyTransactionFailure(
            params.from,
            params.to,
            error instanceof Error ? error.message : String(error)
          );
        } catch {}
      }
      if (userRejected) {
        throw error instanceof LedgerUserRejectedError
          ? error
          : new LedgerUserRejectedError('Transaction cancelled by user');
      }
      throw new Error(
        `Transaction failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        { cause: error }
      );
    }
  }

  /**
   * `cost` is the cost of a contract token or NFT transfer when the caller is
   * already reading it. It must be for this same transfer and read fresh for
   * this send. Without it the cost is read here.
   */
  static async validateTransaction(
    params: TransactionParams,
    account: Pick<WalletAccount, 'address' | 'type'>,
    cost?: Promise<{ total: number | bigint }>
  ): Promise<string[]> {
    const errors: string[] = [];

    // Security validation (rate limits, replay protection, patterns)
    const securityErrors = await TransactionTracker.validateNewTransaction(
      params.from,
      params.to,
      params.amount.toString()
    );
    errors.push(...securityErrors);

    // Basic validation
    if (!algosdk.isValidAddress(params.from)) {
      errors.push('Invalid sender address');
    }

    if (!algosdk.isValidAddress(params.to)) {
      errors.push('Invalid recipient address');
    }

    if (publishesChatKey(params)) {
      errors.push(CHAT_REGISTRATION_REFUSED);
    }

    // Skip amount validation for ARC-72 NFT transfers and allow 0-amount VOI transactions
    if (
      params.assetType !== 'arc72' &&
      params.assetType !== 'voi' &&
      BigInt(params.amount) <= 0n
    ) {
      errors.push('Amount must be greater than 0');
    }

    if (BigInt(params.amount) < 0n) {
      errors.push('Amount cannot be negative');
    }

    // Dust attack protection
    if (params.assetId) {
      if (
        BigInt(params.amount) < BigInt(SECURITY_CONFIG.MIN_ASSET_TRANSACTION)
      ) {
        errors.push(
          `Minimum asset transaction amount is ${SECURITY_CONFIG.MIN_ASSET_TRANSACTION} units`
        );
      }
    } else if (TransactionService.determineAssetType(params) === 'voi') {
      if (BigInt(params.amount) < BigInt(SECURITY_CONFIG.MIN_VOI_TRANSACTION)) {
        errors.push(SECURITY_MESSAGES.DUST_ATTACK);
      }
    }

    // Maximum transaction amount check
    /*if (params.amount > SECURITY_CONFIG.MAX_TRANSACTION_VALUE) {
      errors.push(SECURITY_MESSAGES.AMOUNT_TOO_LARGE);
    }*/

    /*if (params.from === params.to) {
      errors.push('Cannot send to yourself');
    }*/

    // Check account balance
    try {
      // Use the network specified in params, or default to Voi mainnet
      const networkService = params.networkId
        ? NetworkService.getInstance(params.networkId)
        : NetworkService.getInstance();

      // Check account balance based on asset type
      const assetType = TransactionService.determineAssetType(params);

      if (assetType === 'arc200') {
        const accountBalance = await networkService.getAccountBalance(
          params.from
        );
        // Only for its failure: a fee that can't be read refuses the send.
        await networkService.estimateTransactionFee(params.from);

        // ARC-200 validation
        if (!params.contractId) {
          errors.push('Contract ID is required for ARC-200 transfers');
        } else {
          const arc200Asset = accountBalance.assets.find(
            (a) =>
              a.assetType === 'arc200' && a.contractId === params.contractId
          );
          if (!arc200Asset) {
            errors.push(
              accountBalance.tokensUnavailable
                ? "Couldn't check your balance of this token. Try again."
                : 'ARC-200 token not found in account'
            );
          } else if (compareBigInt(arc200Asset.amount, params.amount) < 0) {
            errors.push('Insufficient ARC-200 token balance');
          }
        }

        // Check if account has enough VOI for fees (and potentially MBR)
        try {
          const costEstimate = await (cost ??
            Arc200TransactionService.estimateArc200TransferCost({
              from: params.from,
              to: params.to,
              amount: params.amount,
              contractId: params.contractId || 0,
              networkId: params.networkId,
            }));

          TransactionService.appendNativeCostErrors(
            errors,
            accountBalance,
            BigInt(costEstimate.total),
            'Insufficient VOI balance for ARC-200 transfer fees and MBR'
          );
        } catch {
          errors.push('Failed to estimate ARC-200 transfer cost');
        }
      } else if (assetType === 'arc72') {
        const funds = await networkService.getAccountFunds(params.from);
        // Only for its failure: a fee that can't be read refuses the send.
        await networkService.estimateTransactionFee(params.from);

        // ARC-72 validation
        if (!params.contractId) {
          errors.push('Contract ID is required for ARC-72 transfers');
        }
        if (!params.tokenId) {
          errors.push('Token ID is required for ARC-72 transfers');
        }

        // For ARC-72, we need to verify the user owns this specific NFT
        // This would typically involve checking with MimirAPI or similar
        // For now, we'll do a basic contractId check
        if (params.contractId && params.tokenId) {
          // TODO: Add specific NFT ownership validation here
          // This could involve calling MimirAPI to verify ownership
        }

        // Check if account has enough VOI for fees (and potentially MBR)
        try {
          if (params.contractId && params.tokenId) {
            const costEstimate = await (cost ??
              Arc72TransactionService.estimateArc72TransferCost({
                from: params.from,
                to: params.to,
                tokenId: params.tokenId,
                contractId: params.contractId,
                networkId: params.networkId,
              }));

            TransactionService.appendNativeCostErrors(
              errors,
              funds,
              BigInt(costEstimate.total),
              'Insufficient VOI balance for ARC-72 transfer fees and MBR'
            );
          }
        } catch {
          errors.push('Failed to estimate ARC-72 transfer cost');
        }
      } else {
        await TransactionService.appendFundsValidation(
          errors,
          params,
          assetType,
          networkService
        );
      }
    } catch (error) {
      console.error('Failed to validate transaction:', redactError(error));
      errors.push('Failed to validate account balance');
    }

    await TransactionService.appendSigningValidation(
      errors,
      account,
      params.networkId
    );

    return errors;
  }

  /**
   * The balance checks of an ASA or native send. They ask the node about the
   * one asset being sent: a balance list omits held assets whose details have
   * not loaded, and loading it takes a lookup per token.
   */
  private static async appendFundsValidation(
    errors: string[],
    params: TransactionParams,
    assetType: 'asa' | 'voi',
    networkService: NetworkService
  ): Promise<void> {
    const assetId = assetType === 'asa' ? params.assetId : undefined;

    // Runs alongside the sender's reads. Its failure is kept as a value, so it
    // is handled even when those throw first.
    const recipientRead = assetId
      ? networkService.isOptedIn(params.to, assetId).then(
          (optedIn) => ({ optedIn }),
          (error: unknown) => ({ error })
        )
      : undefined;
    const [funds, fee] = await Promise.all([
      networkService.getAccountFunds(params.from, assetId),
      TransactionService.estimateTransferFee(params, assetType),
    ]);

    if (assetType === 'voi') {
      TransactionService.appendNativeCostErrors(
        errors,
        funds,
        BigInt(params.amount) + fee,
        'Insufficient VOI balance'
      );
      return;
    }

    if (funds.assetAmount === null) {
      errors.push('ASA not found in account');
    } else if (compareBigInt(funds.assetAmount, params.amount) < 0) {
      errors.push('Insufficient ASA balance');
    }

    // Check if recipient has opted in to receive this ASA
    const recipient = await recipientRead;
    if (assetId && recipient) {
      if ('error' in recipient) {
        console.warn(
          'Failed to check recipient ASA opt-in status:',
          redactError(recipient.error)
        );
        // Don't fail validation if we can't check - the network will reject it anyway
      } else if (!recipient.optedIn) {
        errors.push(
          await TransactionService.optInNeededMessage(assetId, networkService)
        );
      }
    }

    TransactionService.appendNativeCostErrors(
      errors,
      funds,
      fee,
      'Insufficient VOI balance for transaction fee'
    );
  }

  /**
   * The network refuses a send that leaves its sender below the account's
   * minimum balance, so the cost has to fit above it. In bigint throughout:
   * a large balance is never rounded.
   */
  private static appendNativeCostErrors(
    errors: string[],
    funds: Pick<AccountBalance, 'amount' | 'minBalance'>,
    cost: bigint,
    belowCostMessage: string
  ): void {
    const remaining = BigInt(funds.amount) - cost;
    if (remaining < 0n) {
      errors.push(belowCostMessage);
    }
    if (remaining < BigInt(funds.minBalance)) {
      errors.push('Transaction would violate minimum balance requirement');
    }
  }

  private static async optInNeededMessage(
    assetId: number,
    networkService: NetworkService
  ): Promise<string> {
    // Without the asset's details the message goes without its name.
    const assetInfo = await networkService
      .getAssetInfo(assetId)
      .catch(() => null);
    const asset = assetInfo
      ? `${
          safeDappText(assetInfo.params?.name) ||
          safeDappText(assetInfo.params?.unitName) ||
          `Asset ${assetId}`
        } (Asset ID: ${assetId})`
      : `Asset ID ${assetId}`;
    return (
      `Recipient must opt-in to receive ${asset}. ` +
      `The recipient needs to add this asset to their account before they can receive it.`
    );
  }

  static async estimateTransactionCost(params: TransactionParams): Promise<{
    fee: number;
    total: number | bigint;
  }> {
    try {
      const assetType = TransactionService.determineAssetType(params);

      // Handle ARC-72 NFT transfers
      if (assetType === 'arc72') {
        if (!params.contractId || !params.tokenId) {
          throw new Error(
            'Contract ID and Token ID are required for ARC-72 cost estimation'
          );
        }

        const arc72Estimate =
          await Arc72TransactionService.estimateArc72TransferCost({
            from: params.from,
            to: params.to,
            tokenId: params.tokenId,
            contractId: params.contractId,
            networkId: params.networkId,
          });

        return {
          fee: arc72Estimate.total, // Return total (including MBR) as the fee, matching ARC200 pattern
          total: arc72Estimate.total,
        };
      }

      // Handle ARC-200 transfers
      if (assetType === 'arc200') {
        if (!params.contractId) {
          throw new Error(
            'Contract ID is required for ARC-200 cost estimation'
          );
        }

        const arc200Estimate =
          await Arc200TransactionService.estimateArc200TransferCost({
            from: params.from,
            to: params.to,
            amount: params.amount,
            contractId: params.contractId,
            networkId: params.networkId,
          });

        return {
          fee: arc200Estimate.fee, // This now includes MBR if needed
          total: arc200Estimate.total,
        };
      }

      const fee = await TransactionService.estimateTransferFee(
        params,
        assetType
      );
      return {
        fee: Number(fee),
        total: params.assetId ? Number(fee) : BigInt(params.amount) + fee,
      };
    } catch (error) {
      console.error('Failed to estimate transaction cost:', redactError(error));
      throw new Error(
        `Cost estimation failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  private static async appendSigningValidation(
    errors: string[],
    account: Pick<WalletAccount, 'address' | 'type'>,
    networkId?: NetworkId
  ): Promise<void> {
    try {
      const info = await SecureKeyManager.getSigningInfo(
        account.address,
        networkId ?? NetworkService.getInstance().getCurrentNetworkId()
      );

      // If we can sign, no error
      if (info.canSign) return;

      // A post-quantum signer that can't sign has no Ledger fallback: say why
      // (Falcon unusable on this device, or a state this version can't sign).
      if (info.scheme === 'falcon') {
        const route = await SecureKeyManager.resolveSigningRoute(
          account.address,
          networkId ?? NetworkService.getInstance().getCurrentNetworkId()
        );
        errors.push(
          route.kind === 'unavailable'
            ? route.reason
            : POST_QUANTUM_UNAVAILABLE_COPY
        );
        return;
      }

      // If we cannot sign yet, check whether a Ledger signer exists for this account
      // (either the account itself is a Ledger account, or it is rekeyed to a Ledger account
      // present in the wallet). If a Ledger signer exists, do not block here —
      // the confirmation flow will handle device connection and signing.
      const candidateIds: string[] = [];
      const candidateAddresses: string[] = [];

      if (info.signingAccountId) candidateIds.push(info.signingAccountId);
      if (info.signingAddress) candidateAddresses.push(info.signingAddress);
      candidateAddresses.push(account.address);

      let hasLedgerSigner = false;

      // Try resolving by account ID first (authoritative if present)
      for (const id of candidateIds) {
        try {
          const ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(id, {
            lookupByAddress: false,
          });
          if (ledgerInfo) {
            hasLedgerSigner = true;
            break;
          }
        } catch {}
      }

      // Fallback: attempt resolution by address
      if (!hasLedgerSigner) {
        for (const addr of candidateAddresses) {
          try {
            const ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
              addr,
              {
                lookupByAddress: true,
              }
            );
            if (ledgerInfo) {
              hasLedgerSigner = true;
              break;
            }
          } catch {}
        }
      }

      if (!hasLedgerSigner) {
        errors.push(
          'You do not have the necessary signing authority for this account.'
        );
      }
    } catch {
      errors.push('Unable to verify signing authority. Please try again.');
    }
  }

  /**
   * Build a rekey transaction to change the authorizing address for an account
   * @param fromAddress - The account to be rekeyed
   * @param rekeyToAddress - The new authorizing address (must be in wallet)
   * @param note - Optional note for the transaction
   */
  /**
   * The record that signs as `address` once authority is handed to it: a
   * Ledger, an airgap signer, or a record whose own key reads, a retained
   * REKEYED key included (TASK-425 U3). Undefined when there is none.
   *
   * A post-quantum record qualifies only when the caller asks for a
   * post-quantum target, which only the upgrade does, and only once its key is
   * read back and re-derives its address (holdsUsableFalconKey).
   */
  private static async signsAfterRekey(
    address: string,
    accounts: readonly any[],
    postQuantumTarget?: true
  ): Promise<any | undefined> {
    const signer =
      accounts.find(
        (acc: any) =>
          acc.address === address &&
          (acc.type === AccountType.LEDGER ||
            acc.type === AccountType.REMOTE_SIGNER ||
            acc.type === 'ledger' ||
            acc.type === 'remote_signer')
      ) ?? (await findUsableOwnKey(address, accounts));
    if (signer || postQuantumTarget !== true) return signer;
    return TransactionService.usableFalconSigner(address, accounts);
  }

  /** The post-quantum record at `address`, only when its key reads back. */
  private static async usableFalconSigner(
    address: string,
    accounts: readonly any[]
  ): Promise<any | undefined> {
    const falcon = findFalconSigner(address, accounts);
    if (!falcon || falcon.address !== address) return undefined;
    return (await holdsUsableFalconKey(falcon)) ? falcon : undefined;
  }

  /**
   * Custody of the key that receives authority, read fresh. The builders run
   * it, since a confirm dialog or PIN wait can outlast the screen's checks
   * (TASK-425 U3 Codex confirm 2), and every rekey submission runs it again
   * just before submitting, since a Ledger approval or a QR round trip can
   * outlast the build (confirm 3). Submission is the last local step.
   */
  static async assertSignsAfterRekey(
    address: string,
    postQuantumTarget?: true
  ): Promise<void> {
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (
      !wallet ||
      !(await TransactionService.signsAfterRekey(
        address,
        wallet.accounts,
        postQuantumTarget
      ))
    ) {
      throw new Error(
        'The account receiving signing authority has no key in this wallet. Rekey cancelled.'
      );
    }
  }

  static async buildRekeyTransaction(params: {
    fromAddress: string;
    rekeyToAddress: string;
    note?: string;
    networkId?: NetworkId;
    postQuantumTarget?: true;
  }): Promise<UnsignedTransaction> {
    const epoch = wipeEpoch();
    await TransactionService.assertSignsAfterRekey(
      params.rekeyToAddress,
      params.postQuantumTarget
    );
    const cacheKey = await TransactionService.rekeyCacheKeyFor({
      fromAddress: params.fromAddress,
      rekeyToAddress: params.rekeyToAddress,
      note: params.note,
      networkId: params.networkId,
    });
    const cached = TransactionService.getCachedTransaction(cacheKey);
    if (cached && 'txn' in cached) {
      return cached as UnsignedTransaction;
    }

    try {
      const networkService = params.networkId
        ? NetworkService.getInstance(params.networkId)
        : NetworkService.getInstance();
      const fee = await senderFeeParams(
        networkService,
        params.fromAddress,
        params.networkId
      );

      if (!algosdk.isValidAddress(params.fromAddress)) {
        throw new Error('Invalid source address');
      }

      if (!algosdk.isValidAddress(params.rekeyToAddress)) {
        throw new Error('Invalid rekey target address');
      }

      if (params.fromAddress === params.rekeyToAddress) {
        throw new Error('Cannot rekey an account to itself');
      }

      // Create a payment transaction with amount 0 and rekey-to field
      const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: params.fromAddress,
        receiver: params.fromAddress, // Send to self
        amount: 0, // Zero amount
        note: params.note
          ? new Uint8Array(Buffer.from(params.note))
          : undefined,
        suggestedParams: fee.params,
        rekeyTo: params.rekeyToAddress, // This is the key field for rekeying
      });
      applyFalconPerByteFee(txn, fee);

      const txnBytes = algosdk.encodeUnsignedTransaction(txn);

      const result: UnsignedTransaction = {
        txn,
        txnBytes,
      };
      TransactionService.cacheTransaction(cacheKey, result, epoch);
      return result;
    } catch (error) {
      console.error('Failed to build rekey transaction:', redactError(error));
      throw new Error(
        `Rekey transaction build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Build a transaction to reverse a rekey (return authority to original address)
   * @param fromAddress - The rekeyed account
   * @param note - Optional note for the transaction
   */
  static async buildRekeyReverseTransaction(params: {
    fromAddress: string;
    note?: string;
    networkId?: NetworkId;
  }): Promise<UnsignedTransaction> {
    const epoch = wipeEpoch();
    await TransactionService.assertSignsAfterRekey(params.fromAddress);
    const cacheKey = await TransactionService.rekeyCacheKeyFor({
      fromAddress: params.fromAddress,
      note: params.note,
      reverse: true,
      networkId: params.networkId,
    });
    const cached = TransactionService.getCachedTransaction(cacheKey);
    if (cached && 'txn' in cached) {
      return cached as UnsignedTransaction;
    }

    try {
      const networkService = params.networkId
        ? NetworkService.getInstance(params.networkId)
        : NetworkService.getInstance();
      const fee = await senderFeeParams(
        networkService,
        params.fromAddress,
        params.networkId
      );

      if (!algosdk.isValidAddress(params.fromAddress)) {
        throw new Error('Invalid source address');
      }

      // For reverse rekey, we create a payment transaction that rekeys the account back to itself
      // This is valid for rekeyed accounts and effectively removes the rekey
      const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: params.fromAddress,
        receiver: params.fromAddress, // Send to self
        amount: 0, // Zero amount
        note: params.note
          ? new Uint8Array(Buffer.from(params.note))
          : undefined,
        suggestedParams: fee.params,
        rekeyTo: params.fromAddress, // Rekey back to the original address (this reverses the rekey)
      });
      applyFalconPerByteFee(txn, fee);

      const txnBytes = algosdk.encodeUnsignedTransaction(txn);

      const result: UnsignedTransaction = {
        txn,
        txnBytes,
      };
      TransactionService.cacheTransaction(cacheKey, result, epoch);
      return result;
    } catch (error) {
      console.error(
        'Failed to build rekey reverse transaction:',
        redactError(error)
      );
      throw new Error(
        `Rekey reverse transaction build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Build a verification transaction for airgap signer verification.
   * Creates a zero-amount self-payment that will NOT be submitted to the network.
   * Used to verify that an airgap device can sign for a given address before rekeying.
   *
   * @param signerAddress - The airgap signer address to verify
   * @param networkId - Optional network ID for suggested params
   */
  static async buildVerificationTransaction(params: {
    signerAddress: string;
    networkId?: NetworkId;
  }): Promise<UnsignedTransaction> {
    try {
      const networkService = params.networkId
        ? NetworkService.getInstance(params.networkId)
        : NetworkService.getInstance();
      const suggestedParams = await networkService.getSuggestedParams();

      if (!algosdk.isValidAddress(params.signerAddress)) {
        throw new Error('Invalid signer address');
      }

      // Create a zero-amount self-payment for verification purposes
      // This transaction will be signed by the airgap device but NOT submitted to the network
      const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: params.signerAddress,
        receiver: params.signerAddress, // Self-payment
        amount: 0,
        note: new Uint8Array(
          Buffer.from('Airgap signer verification - DO NOT SUBMIT')
        ),
        suggestedParams,
      });

      const txnBytes = algosdk.encodeUnsignedTransaction(txn);

      return {
        txn,
        txnBytes,
      };
    } catch (error) {
      console.error(
        'Failed to build verification transaction:',
        redactError(error)
      );
      throw new Error(
        `Verification transaction build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Validate a rekey transaction before building
   * @param fromAddress - The account to be rekeyed
   * @param rekeyToAddress - The target address for rekeying
   * @param wallet - The current wallet to check if target address is available
   * @param networkId - Optional network ID to validate on specific network
   */
  static async validateRekeyTransaction(
    fromAddress: string,
    rekeyToAddress: string,
    wallet: any,
    networkId?: NetworkId
  ): Promise<string[]> {
    const errors: string[] = [];

    try {
      // Basic address validation
      if (!algosdk.isValidAddress(fromAddress)) {
        errors.push('Invalid source address');
      }

      if (!algosdk.isValidAddress(rekeyToAddress)) {
        errors.push('Invalid target address');
      }

      // Get network service and check rekey status
      const networkService = networkId
        ? NetworkService.getInstance(networkId)
        : NetworkService.getInstance();
      const accountBalance =
        await networkService.getAccountBalance(fromAddress);
      // Every check below reads chain authority, so an unknown rekey state is
      // an error, never "not rekeyed" (TASK-425 U3 review).
      const rekeyInfo = accountBalance.rekeyInfo;
      if (
        !rekeyInfo ||
        rekeyInfo.unavailable ||
        (rekeyInfo.isRekeyed && !rekeyInfo.authAddress)
      ) {
        errors.push(
          "Couldn't check this account's rekey status on this network. Try again."
        );
        return errors;
      }
      const isCurrentlyRekeyed = rekeyInfo.isRekeyed;

      // Allow rekeying to self only if currently rekeyed (for reverse rekey)
      if (fromAddress === rekeyToAddress && !isCurrentlyRekeyed) {
        errors.push('Cannot rekey an account to itself');
      }

      // Authority passes to the target for good, so it must be able to sign as
      // itself afterwards: a Ledger, an airgap signer, or a record whose own key
      // reads, a retained REKEYED key included (TASK-425 U3).
      const signsAfterwards = (address: string) =>
        TransactionService.signsAfterRekey(address, wallet.accounts);

      if (fromAddress === rekeyToAddress) {
        // Removing a rekey returns authority to the account's own key, so that
        // key must be ours too, or the account is stranded (TASK-425 U3).
        if (isCurrentlyRekeyed && !(await signsAfterwards(fromAddress))) {
          errors.push(
            "Removing the rekey returns control to this account's own key, which is not in your wallet."
          );
        }
      } else {
        const targetAccount = await signsAfterwards(rekeyToAddress);

        if (!targetAccount) {
          errors.push(
            'Target address must be an account whose key you hold, a Ledger, or an airgap signer account in your wallet'
          );
        }

        if (
          targetAccount &&
          (targetAccount.type === AccountType.LEDGER ||
            targetAccount.type === 'ledger')
        ) {
          try {
            const ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
              targetAccount.id ?? targetAccount.address,
              { lookupByAddress: !targetAccount.id }
            );

            if (!ledgerInfo || !ledgerInfo.isDeviceAvailable) {
              errors.push(
                'Ledger device for the target account is not available. Connect it before rekeying.'
              );
            }
          } catch {
            errors.push(
              'Unable to verify Ledger device availability for the target account.'
            );
          }
        }
      }

      // Check if source account exists and is not already rekeyed to the same address
      const sourceAccount = wallet.accounts.find(
        (acc: any) => acc.address === fromAddress
      );
      if (!sourceAccount) {
        errors.push('Source account not found in wallet');
      } else if (sourceAccount.type === AccountType.FALCON) {
        // A post-quantum account is never rekeyed in this version, whoever
        // controls it.
        errors.push(POST_QUANTUM_REKEY_COPY);
      } else if (
        accountBalance.rekeyInfo?.isRekeyed &&
        accountBalance.rekeyInfo.authAddress === rekeyToAddress &&
        fromAddress !== rekeyToAddress // Allow reverse rekey to self
      ) {
        errors.push('Account is already rekeyed to this address');
      }

      // Get estimated fee for balance check
      const estimatedFee =
        await networkService.estimateTransactionFee(fromAddress);

      // If the source account is rekeyed on this network, verify we have the auth signer
      if (
        accountBalance.rekeyInfo?.isRekeyed &&
        accountBalance.rekeyInfo?.authAddress
      ) {
        const authAddress = accountBalance.rekeyInfo.authAddress;
        const authSigner =
          wallet.accounts.find(
            (acc: any) =>
              acc.address === authAddress &&
              (acc.type === AccountType.LEDGER ||
                acc.type === AccountType.REMOTE_SIGNER ||
                acc.type === 'ledger' ||
                acc.type === 'remote_signer')
          ) ??
          (await findOwnKeySigner(authAddress, wallet.accounts)) ??
          // A post-quantum key in this wallet whose key reads back signs the
          // rekey (removing it included); signing checks its opt-in and fee.
          (await TransactionService.usableFalconSigner(
            authAddress,
            wallet.accounts
          ));

        if (!authSigner) {
          // A record at that address that can't sign is named for what it is.
          const held = wallet.accounts.find(
            (acc: { address: string; type: AccountType }) =>
              acc.address === authAddress
          ) as { type: AccountType } | undefined;
          errors.push(
            held
              ? controllerCantSignCopy(authAddress, held.type)
              : `Account is rekeyed to ${authAddress.slice(0, 8)}... You need this controlling account in your wallet to perform any rekey operations.`
          );
        } else if (
          authSigner.type === AccountType.LEDGER ||
          authSigner.type === 'ledger'
        ) {
          // Verify Ledger device is available for the auth signer
          try {
            const ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
              authSigner.id ?? authSigner.address,
              { lookupByAddress: !authSigner.id }
            );

            if (!ledgerInfo || !ledgerInfo.isDeviceAvailable) {
              errors.push(
                'Ledger device for the controlling account is not available. Connect it before rekeying.'
              );
            }
          } catch {
            errors.push(
              'Unable to verify Ledger device availability for the controlling account.'
            );
          }
        }
        // Note: For REMOTE_SIGNER, we don't need to verify device availability here
        // The QR signing flow will handle that when the user scans the transaction
      } else if (sourceAccount && !accountBalance.rekeyInfo?.isRekeyed) {
        // Not rekeyed on this network: the source signs as itself. Settings no
        // longer refuses a WATCH record by type, so a source with no key of
        // its own stops here (TASK-425 U3).
        const signsAsItself =
          sourceAccount.type === AccountType.LEDGER ||
          sourceAccount.type === AccountType.REMOTE_SIGNER ||
          !!(await findOwnKeySigner(fromAddress, wallet.accounts));
        if (!signsAsItself) {
          errors.push(
            'This account is not rekeyed on this network and its key is not in your wallet, so it cannot sign a rekey.'
          );
        }
      }

      if (compareBigIntSafe(accountBalance.amount, estimatedFee) < 0) {
        errors.push('Insufficient balance to pay transaction fee');
      }

      // Check minimum balance requirement
      const remainingBalance = subtractBigIntSafe(
        accountBalance.amount,
        estimatedFee
      );
      if (compareBigIntSafe(remainingBalance, accountBalance.minBalance) < 0) {
        errors.push('Transaction would violate minimum balance requirement');
      }
    } catch (error) {
      console.error(
        'Failed to validate rekey transaction:',
        redactError(error)
      );
      errors.push('Failed to validate transaction requirements');
    }

    return errors;
  }

  /**
   * Send a rekey transaction
   * @param params - Rekey transaction parameters
   * @param account - The account initiating the rekey
   * @param pin - User's PIN for signing
   * @param callbacks - Progress callbacks for Ledger signing
   */
  static async sendRekeyTransaction(
    params: {
      fromAddress: string;
      rekeyToAddress: string;
      note?: string;
      networkId?: NetworkId;
      postQuantumTarget?: true;
    },
    account: Pick<WalletAccount, 'address'>,
    pin?: string,
    callbacks?: SignProgressCallbacks,
    options?: {
      signal?: AbortSignal;
      allowPostQuantum?: true;
      /**
       * Runs once the transaction is signed and its target re-checked, just
       * before it is submitted, with the signed transaction's id and last
       * valid round. A throw cancels the send with nothing submitted.
       */
      beforeSubmit?: (facts: {
        txId: string;
        lastValid: bigint;
      }) => Promise<void>;
    }
  ): Promise<{ txId: string; confirmed: boolean }> {
    // TASK-492: a send that straddles a wipe is not recorded after it.
    const wipeEpochAtStart = wipeEpoch();
    // The network the send is built for; it is submitted only while active.
    const sendNetworkId = params.networkId ?? getActiveNetworkId();
    let submitted = false;
    try {
      const cacheKey = await TransactionService.rekeyCacheKeyFor({
        fromAddress: params.fromAddress,
        rekeyToAddress: params.rekeyToAddress,
        note: params.note,
        networkId: params.networkId,
      });

      // Build the rekey transaction
      const unsignedTxn =
        await TransactionService.buildRekeyTransaction(params);

      // Sign the transaction with recovery-aware handling
      const signedTxnBlob =
        await TransactionService.signTransactionWithRecovery(
          unsignedTxn,
          account,
          pin,
          2,
          callbacks,
          params.networkId,
          options?.signal,
          { allowPostQuantum: options?.allowPostQuantum }
        );

      await TransactionService.assertSignsAfterRekey(
        params.rekeyToAddress,
        params.postQuantumTarget
      );
      // Cancel stops the send up to here, never after it is issued.
      TransactionService.throwIfAborted(options?.signal);
      if (options?.beforeSubmit) {
        const signed = algosdk.decodeSignedTransaction(
          signedTxnBlob as Uint8Array
        );
        await options.beforeSubmit({
          txId: signed.txn.txID(),
          lastValid: signed.txn.lastValid,
        });
      }
      assertActiveNetwork(sendNetworkId);
      submitted = true;
      // Submit to network with basic retry
      callbacks?.onNetworkSubmit?.();
      // submitWithRetries returns { txId, confirmed }; propagate `confirmed` so
      // callers (and ultimately the UI) can distinguish a confirmed send from a
      // submitted-but-still-pending one.
      const { txId, confirmed } = await TransactionService.submitWithRetries(
        signedTxnBlob,
        sendNetworkId
      );
      invalidateRekeyStatus();
      try {
        callbacks?.onNetworkConfirmed?.(txId, confirmed);
      } catch (error) {
        console.warn(
          '[TransactionService] onNetworkConfirmed callback failed',
          errorKind(error)
        );
      }

      // Record successful transaction
      await TransactionTracker.recordTransaction(
        txId,
        params.fromAddress,
        params.fromAddress, // Rekey transactions are to self
        '0', // Zero amount
        wipeEpochAtStart
      );

      // Trigger balance refresh
      TransactionService.notifyTransactionSuccess(
        params.fromAddress,
        params.fromAddress
      );

      TransactionService.clearCachedTransaction(cacheKey);

      return { txId, confirmed };
    } catch (error) {
      // A failure after Cancel, before the send, is the cancellation's.
      if (!submitted && options?.signal?.aborted) throw error;
      // So is a network switch before the send, which keeps its own text.
      if (!submitted && error instanceof NetworkChangedError) throw error;
      const userRejected = isUserRejection(error);
      console.error('Failed to send rekey transaction:', redactError(error));
      if (!userRejected) {
        try {
          TransactionService.notifyTransactionFailure(
            params.fromAddress,
            params.fromAddress,
            error instanceof Error ? error.message : String(error)
          );
        } catch {}
      }
      // The caller may need the original's type (a rejection that never
      // entered the pool, say): it travels as `cause`; the message and the
      // error type are as before.
      if (userRejected) {
        if (error instanceof LedgerUserRejectedError) throw error;
        const cancelled = new LedgerUserRejectedError(
          'Transaction cancelled by user'
        );
        cancelled.cause = error;
        throw cancelled;
      }
      const wrapped = new Error(
        `Rekey transaction failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
      wrapped.cause = error;
      throw wrapped;
    }
  }

  /**
   * Notify that a transaction succeeded - can be used to trigger balance refresh
   * This uses a simple event-based approach to avoid circular dependencies
   */
  private static notifyTransactionSuccess(
    fromAddress: string,
    toAddress: string
  ) {
    // Use a timeout to ensure transaction has propagated before refreshing
    setTimeout(() => {
      // Emit a custom event that the wallet store can listen to
      if (typeof document !== 'undefined') {
        const event = new CustomEvent('transactionSuccess', {
          detail: { fromAddress, toAddress },
        });
        document.dispatchEvent(event);
        return;
      }

      const store = useWalletStore.getState();
      const wallet = store.wallet;
      if (!wallet) {
        return;
      }

      const accountsToRefresh = wallet.accounts.filter(
        (account) =>
          account.address === fromAddress || account.address === toAddress
      );

      accountsToRefresh.forEach((account) => {
        void store
          .loadAccountBalance(account.id, true) // Force refresh after transaction success
          .catch((error) =>
            console.warn(
              'Failed to refresh balance after transaction success:',
              redactError(error)
            )
          );
      });
    }, 2000); // 2 second delay to allow transaction to propagate
  }

  /**
   * Notify that a transaction failed - can be used to drive UI fallbacks.
   */
  private static notifyTransactionFailure(
    fromAddress: string,
    toAddress: string,
    errorMessage: string
  ) {
    if (typeof document !== 'undefined') {
      const event = new CustomEvent('transactionFailed', {
        detail: { fromAddress, toAddress, errorMessage },
      });
      document.dispatchEvent(event);
    }
  }

  /**
   * Send a reverse rekey transaction (removes rekey and returns authority to original account)
   * @param params - Reverse rekey transaction parameters
   * @param account - The account initiating the reverse rekey
   * @param pin - User's PIN for signing
   * @param callbacks - Progress callbacks for Ledger signing
   */
  static async sendRekeyReverseTransaction(
    params: {
      fromAddress: string;
      note?: string;
      networkId?: NetworkId;
    },
    account: Pick<WalletAccount, 'address'>,
    pin?: string,
    callbacks?: SignProgressCallbacks,
    options?: { signal?: AbortSignal; allowPostQuantum?: true }
  ): Promise<{ txId: string; confirmed: boolean }> {
    // TASK-492: a send that straddles a wipe is not recorded after it.
    const wipeEpochAtStart = wipeEpoch();
    // The network the send is built for; it is submitted only while active.
    const sendNetworkId = params.networkId ?? getActiveNetworkId();
    let submitted = false;
    try {
      const cacheKey = await TransactionService.rekeyCacheKeyFor({
        fromAddress: params.fromAddress,
        note: params.note,
        reverse: true,
        networkId: params.networkId,
      });

      // Build the reverse rekey transaction
      const unsignedTxn =
        await TransactionService.buildRekeyReverseTransaction(params);

      // Sign the transaction with recovery-aware handling
      const signedTxnBlob =
        await TransactionService.signTransactionWithRecovery(
          unsignedTxn,
          account,
          pin,
          2,
          callbacks,
          params.networkId,
          options?.signal,
          { allowPostQuantum: options?.allowPostQuantum }
        );

      await TransactionService.assertSignsAfterRekey(params.fromAddress);
      // Cancel stops the send up to here, never after it is issued.
      TransactionService.throwIfAborted(options?.signal);
      assertActiveNetwork(sendNetworkId);
      submitted = true;
      // Submit to network with basic retry
      callbacks?.onNetworkSubmit?.();
      // submitWithRetries returns { txId, confirmed }; propagate `confirmed` so
      // callers (and ultimately the UI) can distinguish a confirmed send from a
      // submitted-but-still-pending one.
      const { txId, confirmed } = await TransactionService.submitWithRetries(
        signedTxnBlob,
        sendNetworkId
      );
      invalidateRekeyStatus();
      try {
        callbacks?.onNetworkConfirmed?.(txId, confirmed);
      } catch (error) {
        console.warn(
          '[TransactionService] onNetworkConfirmed callback failed',
          errorKind(error)
        );
      }

      // Record successful transaction
      await TransactionTracker.recordTransaction(
        txId,
        params.fromAddress,
        params.fromAddress, // Reverse rekey transactions are to self
        '0', // Zero amount
        wipeEpochAtStart
      );

      // Trigger balance refresh
      TransactionService.notifyTransactionSuccess(
        params.fromAddress,
        params.fromAddress
      );

      TransactionService.clearCachedTransaction(cacheKey);

      return { txId, confirmed };
    } catch (error) {
      // A failure after Cancel, before the send, is the cancellation's.
      if (!submitted && options?.signal?.aborted) throw error;
      // So is a network switch before the send, which keeps its own text.
      if (!submitted && error instanceof NetworkChangedError) throw error;
      const userRejected = isUserRejection(error);
      console.error(
        'Failed to send reverse rekey transaction:',
        redactError(error)
      );
      if (!userRejected) {
        try {
          TransactionService.notifyTransactionFailure(
            params.fromAddress,
            params.fromAddress,
            error instanceof Error ? error.message : String(error)
          );
        } catch {}
      }
      if (userRejected) {
        throw error instanceof LedgerUserRejectedError
          ? error
          : new LedgerUserRejectedError('Transaction cancelled by user');
      }
      throw new Error(
        `Reverse rekey transaction failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Submit and wait on the network the transaction was built for. The retry,
   * the already-submitted reconcile and the ambiguous-send end state all live
   * in NetworkService.submitTransaction, so every submit path shares them
   * (TASK-440 #8): a retry here would resend after an outcome it had already
   * classified.
   */
  private static async submitWithRetries(
    signedTxnBlob: Uint8Array | Uint8Array[],
    networkId?: NetworkId
  ): Promise<{ txId: string; confirmed: boolean }> {
    const networkService = networkId
      ? NetworkService.getInstance(networkId)
      : NetworkService.getInstance();
    return networkService.submitTransaction(signedTxnBlob);
  }

  /** The batch signer's cancellation text, so every path reports it alike. */
  private static throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new Error('Signing cancelled');
  }

  /** True when `signal` is aborted and `error` is the cancel it caused. */
  private static stoppedByAbort(error: unknown, signal?: AbortSignal): boolean {
    return (
      !!signal?.aborted &&
      error instanceof Error &&
      error.message === 'Signing cancelled'
    );
  }

  private static delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

// TASK-469: the cache holds the previous wallet's unsigned transactions and
// addresses; a wipe empties it.
registerWipeReset('transaction-cache', () => TransactionService.resetForWipe());
