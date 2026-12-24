import algosdk from 'algosdk';
import { errorKind } from '@/utils/logRedaction';
import { TransactionService, TransactionParams } from '@/services/transactions';
import type { WalletTransaction } from '@/services/walletconnect/types';
import {
  WalletAccount,
  AccountMetadata,
  AccountType,
  LedgerAccountError,
  LedgerDeviceNotConnectedError,
  LedgerAppNotOpenError,
  LedgerUserRejectedError,
  RemoteSignerRequiredError,
} from '@/types/wallet';
import { NetworkId, TransactionPendingError } from '@/types/network';
import type { NetworkService } from '@/services/network';
import {
  chainIdFor,
  findNetworkConfig,
  getNetworkConfig,
  networkByGenesisHashHex,
} from '@/services/network/config';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  assertActiveNetwork,
  getActiveNetworkId,
} from '@/services/network/activeNetwork';
import {
  FalconFeeTooLowError,
  FalconSigningCheckError,
  PostQuantumDappFeeError,
  PostQuantumFeeChangedError,
  PostQuantumSignerChangedError,
  PostQuantumUnsupportedError,
  WalletBuiltGroupExpiredError,
} from '@/services/secure/falcon/postQuantum';
import { isSmallOrderPublicKey, verifyEd25519 } from '@/utils/ed25519';
import { assertSignableKeyreg } from '@/utils/keyregSafety';
import {
  evaluateBatchEntryEligibility,
  type WalletConnectSessionBinding,
} from './batchEligibility';
import {
  applyFalconPerByteFee,
  falconMinimumFee,
  networkFeeQuote,
  senderFeeParams,
  surchargeOf,
  type FeeQuote,
} from './pqFees';
import { planPostQuantumFees } from './pqGroupFees';
import {
  consumeWalletBuiltGroup,
  falconSlotsBelowFloor,
  isLapsedWalletBuiltGroup,
} from './walletBuiltGroups';

/**
 * Error thrown when attempting to sign with a remote signer account directly.
 *
 * TASK-41: the canonical declaration now lives in `@/types/wallet` — it was
 * previously declared here AND in `remoteSigner/signingRouter.ts` with
 * incompatible constructors, so cross-module `instanceof` checks could fail.
 * Re-exported so existing import paths keep working.
 */
export { RemoteSignerRequiredError };

/** True for the error a signing stopped by its abort signal throws. */
function isSigningCancelled(error: unknown): boolean {
  return error instanceof Error && error.message === 'Signing cancelled';
}

/** Hardware routes require a sequential batch even when the reviewed account is rekeyed. */
export function signsSequentially(request: UnifiedTransactionRequest): boolean {
  return (
    request.account.type === AccountType.LEDGER ||
    request.walletConnectParams?.sequentialSigning === true
  );
}

/**
 * Resolve the network a DECODED transaction belongs to from its genesis hash.
 * Returns `null` for an absent, malformed, or unsupported genesis hash — the
 * caller must treat that as a rejection, never as "assume the active network".
 * Exported for tests only.
 */
export function networkFromGenesisHash(
  genesisHash: Uint8Array | undefined
): NetworkId | null {
  if (!genesisHash || genesisHash.length === 0) {
    return null;
  }
  // Every network the wallet knows, custom ones included (DR-7 binding).
  return (
    networkByGenesisHashHex(Buffer.from(genesisHash).toString('hex'))?.id ??
    null
  );
}

/**
 * Submit through NetworkService.submitTransaction, so an already-submitted or
 * ambiguous send is reconciled by txid rather than reported as a failure
 * (TASK-440 #8). Still pending afterwards throws the same "may still be
 * committed" TransactionPendingError waitForConfirmation does.
 */
async function submitAndConfirm(
  networkService: NetworkService,
  signedTxnBlob: Uint8Array
): Promise<string> {
  const { txId, confirmed } =
    await networkService.submitTransaction(signedTxnBlob);
  if (!confirmed) {
    throw new TransactionPendingError(txId);
  }
  return txId;
}

/**
 * DR-5 / DR-7 / DR-14 — re-exported from `batchEligibility`, where it now lives
 * alongside the eligibility rule the review screen shares with this signer.
 * Existing import paths are unchanged.
 */
export type { WalletConnectSessionBinding };

/**
 * Preflight decision for one batch entry, computed BEFORE any key is touched.
 *  - `sign`        — eligible; hand the decoded txn to SecureKeyManager.
 *  - `decline`     — ARC-0001 says return `null` in this slot (DR-1).
 *  - `passthrough` — a genuine, validly-authorized pre-signed blob (DR-8/DR-16).
 */
type BatchEntryPlan =
  | {
      action: 'sign';
      txn: algosdk.Transaction;
      sender: string;
      /** Signed with a Falcon (post-quantum) key. */
      falcon?: true;
    }
  | { action: 'decline' }
  | { action: 'passthrough'; value: string };

/**
 * Unified callback interface for ALL signing operations
 */
export interface UnifiedSigningCallbacks {
  // Authentication phase
  onAuthStart?: () => void;
  onAuthSuccess?: () => void;
  onAuthError?: (error: Error) => void;

  // Signing phase
  onSigningStart?: () => void;
  onLedgerPrompt?: (ctx: { index: number; total: number }) => void;
  onLedgerSigned?: (ctx: { index: number; total: number }) => void;
  onLedgerRejected?: (ctx: {
    index: number;
    total: number;
    error: Error;
  }) => void;

  // Network phase
  onNetworkSubmit?: () => void;
  onNetworkConfirmed?: (txId: string, confirmed?: boolean) => void;
  onNetworkError?: (error: Error) => void;

  // Completion
  onComplete?: (result: UnifiedSigningResult) => void;
  onError?: (error: Error) => void;
}

/**
 * Standard result interface for all signing operations
 */
export interface UnifiedSigningResult {
  success: boolean;
  transactionId?: string;
  transactionIds?: string[];
  /**
   * Whether the submitted transaction was confirmed within the round window.
   * `false` = submitted but still pending (NOT a failure); `undefined` = not
   * tracked on this path, treated as success by the UI for backward compat.
   */
  confirmed?: boolean;
  error?: Error;
  /**
   * DR-1 — ARC-0001 response array. For a batch, this is index-aligned with the
   * request and a `null` element means "the wallet DECLINED to sign this entry",
   * which is exactly what the standard requires. It is NOT a placeholder for the
   * unsigned bytes: returning raw unsigned bytes where a `SignedTxn` belongs is
   * the original `apaa` msgpack-decode failure this contract exists to prevent.
   * Every consumer that submits must guard the `null`s rather than submit them.
   */
  signedTransactions?: Uint8Array | Uint8Array[] | (string | null)[];
  /**
   * TASK-531: the flow-lapse epoch captured when a watched batch (no review
   * grant, signed one entry at a time) started signing. The caller that sends
   * checks it with `flowLapsedSince` right before the send. Unset when unwatched.
   */
  lapseEpoch?: number;
}

/**
 * Transaction types supported by the unified signer
 */
export type UnifiedTransactionType =
  | 'voi_transfer'
  | 'asa_transfer'
  | 'arc200_transfer'
  | 'arc72_transfer'
  | 'rekey'
  | 'rekey_reverse'
  | 'batch_transaction'
  | 'walletconnect_batch' // Deprecated: use batch_transaction instead
  | 'keyreg' // Key registration (go online/offline for consensus)
  | 'appl'; // Application call (smart contract interaction)

/**
 * Unified transaction request interface
 */
export interface UnifiedTransactionRequest {
  type: UnifiedTransactionType;
  /**
   * Signing account. Accepts the full `AccountMetadata` (the real runtime shape
   * passed by the in-app confirmation screens, which carries `type`/`authAddress`
   * for correct signer selection) as well as the legacy `WalletAccount` still
   * supplied by a couple of callers (AppCall/Keyreg confirm screens). The union
   * is behavior-preserving and keeps every existing caller type-safe.
   */
  account: AccountMetadata | WalletAccount;
  pin?: string;
  /** A request-scoped, authenticated WalletConnect signing capability. */
  reviewGrantKey?: string;

  // For standard transfers (VOI/ASA/ARC200)
  transferParams?: TransactionParams;

  // For rekey operations
  rekeyParams?: {
    fromAddress: string;
    rekeyToAddress?: string; // undefined for reverse rekey
    note?: string;
    networkId?: NetworkId;
    /**
     * Upgrade the account to its own post-quantum key ('rekey' only). The
     * upgrade derives its target itself, so a request carrying one is refused.
     */
    postQuantumUpgrade?: { sourceAccountId: string };
  };

  // For WalletConnect batch signing
  walletConnectParams?: {
    transactions: WalletTransaction[];
    /**
     * The entries as the dApp sent them; absent means `transactions` are the
     * dApp's own. Set when the review added post-quantum fees: the signer
     * recomputes that plan from these and signs `transactions` only when they
     * equal it byte for byte.
     */
    dappTransactions?: WalletTransaction[];
    /**
     * Every account the review screen NAMED as a signer for this request.
     *
     * TASK-259 replaces DR-13's single `accountAddress` with the full list, so
     * an ARC-0001 group may legitimately span several session-approved accounts.
     * Eligibility still never outruns the UI: the screen builds this list from
     * `evaluateBatchEntryEligibility` and displays exactly it, and the signer
     * re-runs the same rule against exactly this list, so no entry can be signed
     * without having been shown. Order is irrelevant; duplicates are harmless.
     */
    reviewedSigners: string[];
    /**
     * The senders the review showed as signing with a Falcon (post-quantum)
     * key; absent means none. The signer refuses, before any fee quote or
     * key read, when its own Falcon signers at sign time are a different set.
     */
    reviewedPostQuantumSigners?: string[];
    /**
     * An in-app group the wallet built with fees it fixed for each signer
     * (see walletBuiltGroups.ts). Honoured only for bytes the builder
     * registered in memory on this network, once; without a registration
     * the request is treated as if it weren't set. With it, a Falcon sender
     * signs the group as built: no dApp fee plan, and each Falcon slot must
     * already pay falconMinimumFee. A request bound to a dApp session that
     * sets it is refused.
     */
    walletBuiltFees?: true;
    /**
     * Force sequential (one-at-a-time) signing.
     *
     * The parallel path is chosen from `request.account.type`, which only sees
     * the FIRST reviewed account and misses a sender whose on-chain rekey
     * authority is a Ledger. A hardware device cannot serve concurrent signature
     * requests, so the review screen — which has already resolved every signer's
     * route — sets this when any of them is device-backed. Purely an execution
     * concern: it can change how signatures are obtained, never which entries
     * are eligible.
     */
    sequentialSigning?: boolean;
    /**
     * Optional pre-decoded transactions, index-aligned ONE-TO-ONE with
     * `transactions`; `undefined` marks an entry the caller could not decode.
     * DR-9: the array is same-length and index-preserving by construction, so a
     * decode failure can never shift later entries onto the wrong bytes. A
     * cached entry is still only trusted when it re-encodes to the exact wire
     * bytes (see `planBatchEntry`).
     */
    decodedTransactions?: (algosdk.Transaction | undefined)[];
    /**
     * REQUIRED, deliberately with NO default.
     *
     * `null` declares an IN-APP batch that the wallet itself built (swap /
     * claim): there is no dApp session to bind to. A value binds the batch to a
     * WalletConnect session + chain and turns on the DR-5/DR-7/DR-14 checks.
     *
     * Making it required means a caller that forgets to thread the session
     * fails to COMPILE rather than silently getting the unbound path.
     */
    sessionBinding: WalletConnectSessionBinding | null;
  };

  // For key registration (go online/offline)
  keyregParams?: {
    address: string;
    voteKey?: Uint8Array;
    selectionKey?: Uint8Array;
    stateProofKey?: Uint8Array;
    voteFirst?: number;
    voteLast?: number;
    voteKeyDilution?: number;
    // true for going offline. There is deliberately no nonParticipation
    // field: on Algorand/Voi nonpart=true marks the account permanently
    // unable to go online again, and this wallet never sets it (TASK-439).
    goOffline?: boolean;
    fee?: number;
    note?: string;
    networkId?: NetworkId;
  };

  // For application calls
  applParams?: {
    senderAddress: string;
    appId: number;
    appArgs?: Uint8Array[];
    foreignApps?: number[];
    foreignAssets?: number[];
    accounts?: string[];
    boxes?: { appIndex: number; name: Uint8Array }[];
    fee?: number;
    note?: string;
    networkId?: NetworkId;
  };

  // Network ID for the transaction (optional, defaults to current network)
  networkId?: NetworkId;
}

/**
 * Unified Transaction Signer - Single service for ALL transaction signing
 */
export class UnifiedTransactionSigner {
  private static instance: UnifiedTransactionSigner | null = null;

  public static getInstance(): UnifiedTransactionSigner {
    if (!UnifiedTransactionSigner.instance) {
      UnifiedTransactionSigner.instance = new UnifiedTransactionSigner();
    }
    return UnifiedTransactionSigner.instance;
  }

  /**
   * Main entry point - sign any type of transaction with unified flow
   */
  async signTransaction(
    request: UnifiedTransactionRequest,
    callbacks?: UnifiedSigningCallbacks,
    options?: { signal?: AbortSignal }
  ): Promise<UnifiedSigningResult> {
    try {
      callbacks?.onAuthStart?.();

      // Validate request
      await this.validateRequest(request);

      callbacks?.onAuthSuccess?.();
      callbacks?.onSigningStart?.();

      // Route to appropriate signing method based on type
      let result: UnifiedSigningResult;

      switch (request.type) {
        case 'voi_transfer':
        case 'asa_transfer':
        case 'arc200_transfer':
        case 'arc72_transfer':
          result = await this.signStandardTransfer(
            request,
            callbacks,
            options?.signal
          );
          break;

        case 'rekey':
        case 'rekey_reverse':
          result = await this.signRekeyTransaction(
            request,
            callbacks,
            options?.signal
          );
          break;

        case 'batch_transaction':
        case 'walletconnect_batch':
          result = await this.signWalletConnectBatch(
            request,
            callbacks,
            options?.signal
          );
          break;

        case 'keyreg':
          result = await this.signKeyregTransaction(
            request,
            callbacks,
            options?.signal
          );
          break;

        case 'appl':
          result = await this.signApplTransaction(
            request,
            callbacks,
            options?.signal
          );
          break;

        default:
          throw new Error(`Unsupported transaction type: ${request.type}`);
      }

      try {
        callbacks?.onComplete?.(result);
      } catch (error) {
        console.warn(
          '[UnifiedSigner] onComplete callback failed',
          errorKind(error)
        );
      }
      return result;
    } catch (error) {
      const errorObj =
        error instanceof Error ? error : new Error(String(error));
      const failResult: UnifiedSigningResult = {
        success: false,
        error: errorObj,
      };

      callbacks?.onError?.(errorObj);
      callbacks?.onComplete?.(failResult);

      return failResult;
    }
  }

  /**
   * Sign standard transfers (VOI, ASA, ARC200)
   */
  private async signStandardTransfer(
    request: UnifiedTransactionRequest,
    callbacks?: UnifiedSigningCallbacks,
    signal?: AbortSignal
  ): Promise<UnifiedSigningResult> {
    if (!request.transferParams) {
      throw new Error('Transfer parameters required for standard transfers');
    }

    try {
      // Use existing TransactionService with unified callbacks
      const { txId, confirmed } = await TransactionService.sendTransaction(
        request.transferParams,
        request.account,
        request.pin,
        {
          onLedgerPrompt: callbacks?.onLedgerPrompt,
          onLedgerSigned: callbacks?.onLedgerSigned,
          onLedgerRejected: callbacks?.onLedgerRejected,
          onNetworkSubmit: callbacks?.onNetworkSubmit,
          onNetworkConfirmed: callbacks?.onNetworkConfirmed,
        },
        // A supported post-quantum path: the builders set the Falcon fee.
        { signal, allowPostQuantum: true }
      );

      return {
        success: true,
        transactionId: txId,
        confirmed,
      };
    } catch (error) {
      throw error;
    }
  }

  /**
   * Sign rekey transactions (rekey or reverse rekey) using unified signing flow
   */
  private async signRekeyTransaction(
    request: UnifiedTransactionRequest,
    callbacks?: UnifiedSigningCallbacks,
    signal?: AbortSignal
  ): Promise<UnifiedSigningResult> {
    if (!request.rekeyParams) {
      throw new Error('Rekey parameters required for rekey transactions');
    }

    try {
      let txId: string;
      let confirmed: boolean;

      if (request.type === 'rekey' && request.rekeyParams.postQuantumUpgrade) {
        // The upgrade creates and reads back its own target; the account's
        // own ed25519 key signs the rekey. Loaded on demand, as the auth
        // controller loads the transaction service: it pulls in the wallet
        // service.
        const { upgradeToPostQuantum } =
          await import('@/services/wallet/postQuantumUpgrade');
        ({ txId, confirmed } = await upgradeToPostQuantum({
          sourceAccountId:
            request.rekeyParams.postQuantumUpgrade.sourceAccountId,
          expectedSourceAddress: request.rekeyParams.fromAddress,
          networkId: this.upgradeNetworkId(request),
          pin: request.pin,
          signal,
          callbacks: {
            onLedgerPrompt: callbacks?.onLedgerPrompt,
            onLedgerSigned: callbacks?.onLedgerSigned,
            onLedgerRejected: callbacks?.onLedgerRejected,
            onNetworkSubmit: callbacks?.onNetworkSubmit,
            onNetworkConfirmed: callbacks?.onNetworkConfirmed,
          },
        }));
      } else if (request.type === 'rekey_reverse') {
        // Reverse rekey - return authority to original account
        ({ txId, confirmed } =
          await TransactionService.sendRekeyReverseTransaction(
            {
              fromAddress: request.rekeyParams.fromAddress,
              note: request.rekeyParams.note,
              networkId: request.rekeyParams.networkId || request.networkId,
            },
            { address: request.account.address },
            request.pin,
            {
              onLedgerPrompt: callbacks?.onLedgerPrompt,
              onLedgerSigned: callbacks?.onLedgerSigned,
              onLedgerRejected: callbacks?.onLedgerRejected,
              onNetworkSubmit: callbacks?.onNetworkSubmit,
              onNetworkConfirmed: callbacks?.onNetworkConfirmed,
            },
            { signal, allowPostQuantum: true }
          ));
      } else {
        // Standard rekey to another account
        if (!request.rekeyParams.rekeyToAddress) {
          throw new Error('Target rekey address required for rekey operation');
        }

        ({ txId, confirmed } = await TransactionService.sendRekeyTransaction(
          {
            fromAddress: request.rekeyParams.fromAddress,
            rekeyToAddress: request.rekeyParams.rekeyToAddress,
            note: request.rekeyParams.note,
            networkId: request.rekeyParams.networkId || request.networkId,
          },
          { address: request.account.address },
          request.pin,
          {
            onLedgerPrompt: callbacks?.onLedgerPrompt,
            onLedgerSigned: callbacks?.onLedgerSigned,
            onLedgerRejected: callbacks?.onLedgerRejected,
            onNetworkSubmit: callbacks?.onNetworkSubmit,
            onNetworkConfirmed: callbacks?.onNetworkConfirmed,
          },
          { signal, allowPostQuantum: true }
        ));
      }

      return {
        success: true,
        transactionId: txId,
        confirmed,
      };
    } catch (error) {
      throw error;
    }
  }

  /** The network a post-quantum upgrade runs on; it is never defaulted. */
  private upgradeNetworkId(request: UnifiedTransactionRequest): NetworkId {
    const networkId = request.rekeyParams?.networkId || request.networkId;
    if (!networkId) {
      throw new Error('A post-quantum upgrade needs its network');
    }
    return networkId;
  }

  /**
   * Sign WalletConnect batch transactions
   */
  private async signWalletConnectBatch(
    request: UnifiedTransactionRequest,
    callbacks?: UnifiedSigningCallbacks,
    signal?: AbortSignal
  ): Promise<UnifiedSigningResult> {
    try {
      if (!request.walletConnectParams) {
        throw new Error('WalletConnect parameters required for batch signing');
      }

      const params = request.walletConnectParams;
      const total = params.transactions.length;
      const plans = await this.planBatch(request);
      const boundNetworkId =
        params.sessionBinding?.networkId ?? request.networkId;

      // Track signing progress for each transaction. `null` = declined (DR-1).
      const signedTxns: (string | null)[] = [];
      // Post-quantum signing only for a batch bound to a dApp session or a
      // registered wallet-built group, and only for the entries planBatch
      // verified as Falcon; any other in-app batch with a post-quantum
      // signer was refused in planBatch.
      const pq =
        params.sessionBinding || params.walletBuiltFees
          ? ({ allowPostQuantum: true } as const)
          : undefined;

      // Ledger requires sequential signing (a hardware device cannot serve
      // concurrent requests). `request.account` only describes the FIRST
      // reviewed account, so a group whose other signer is rekeyed to a Ledger
      // would otherwise be signed in parallel: the review screen, which has
      // already resolved every signer's route, sets `sequentialSigning`.
      const signSequentially = signsSequentially(request);

      // For Ledger accounts: sign sequentially (hardware constraint)
      // For standard accounts: sign in parallel for better performance
      if (signSequentially) {
        // Sequential signing for Ledger
        for (let i = 0; i < plans.length; i++) {
          // After Cancel, no entry starts after the one the loop has entered. After
          // a lapse the same holds: the controller watches the grant of a request
          // that holds one, and a lock or background for a batch with no grant
          // (TASK-531). The entered entry can still reach the device; its
          // signature is discarded. After Cancel, only the device keeps asking.
          // After a lapse, the modal keeps showing the entered entry until the
          // device resolves.
          if (signal?.aborted) {
            return { success: false, error: new Error('Signing cancelled') };
          }
          callbacks?.onLedgerPrompt?.({ index: i + 1, total });

          const plan = plans[i];

          if (plan.action !== 'sign') {
            // Declined -> ARC-0001 `null`; genuine pre-signed -> verbatim.
            signedTxns.push(plan.action === 'passthrough' ? plan.value : null);
            callbacks?.onLedgerSigned?.({ index: i + 1, total });
            continue;
          }

          try {
            // Sign with the SENDER's key. The dApp-supplied `authAddr`/`signers`
            // are advisory hints for ELIGIBILITY only — never key selection: a
            // dApp must not be able to direct which of our keys signs, and rekey
            // authority is resolved from on-chain state, not from the request
            // (TASK-163). SecureKeyManager.signTransaction(txn, sender)
            // resolves any current rekey authority itself and signs with it
            // (emitting the correct sgnr) — identical to the non-rekeyed path.
            const signedTxnBlob = await SecureKeyManager.signTransaction(
              plan.txn,
              plan.sender,
              request.pin, // optional; controller supplies for software keys, undefined for Ledger
              boundNetworkId,
              signal,
              plan.falcon ? pq : undefined
            );

            signedTxns.push(Buffer.from(signedTxnBlob).toString('base64'));
            callbacks?.onLedgerSigned?.({ index: i + 1, total });
          } catch (error) {
            // The entry stopped on the abort (Cancel or a lapse), not on the
            // device: end as the pre-entry check does, so a lapse publishes
            // its own outcome. A rejection on the device is still reported.
            if (signal?.aborted && isSigningCancelled(error)) {
              return { success: false, error: new Error('Signing cancelled') };
            }
            const sanitizedError = this.sanitizeBLEError(error);
            callbacks?.onLedgerRejected?.({
              index: i + 1,
              total,
              error: sanitizedError,
            });
            throw sanitizedError;
          }
        }
      } else {
        if (signal?.aborted) {
          return { success: false, error: new Error('Signing cancelled') };
        }
        // Parallel signing for standard accounts (much faster!)
        callbacks?.onLedgerPrompt?.({ index: 1, total });

        // Falcon signatures run one at a time: each regenerates its secret
        // key in native code, and concurrent use of that module is not
        // known to be safe. ed25519 entries stay parallel. A queued Falcon
        // entry doesn't start after an earlier one failed, or after Cancel.
        let falconChain: Promise<unknown> = Promise.resolve();
        const signPlan = (
          plan: Extract<BatchEntryPlan, { action: 'sign' }>
        ): Promise<Uint8Array> => {
          const sign = () =>
            SecureKeyManager.signTransaction(
              plan.txn,
              plan.sender,
              request.pin,
              boundNetworkId,
              signal,
              plan.falcon ? pq : undefined
            );
          if (!plan.falcon) return sign();
          const run = falconChain.then(() => {
            if (signal?.aborted) throw new Error('Signing cancelled');
            return sign();
          });
          falconChain = run;
          return run;
        };

        const signingPromises = plans.map(
          async (plan, i): Promise<string | null> => {
            if (plan.action !== 'sign') {
              return plan.action === 'passthrough' ? plan.value : null;
            }

            try {
              // See the TASK-163 note on the Ledger branch above: the SENDER is
              // always the address handed to SecureKeyManager.
              const signedTxnBlob = await signPlan(plan);

              return Buffer.from(signedTxnBlob).toString('base64');
            } catch (error) {
              // An entry stopped by the abort is not a device rejection; the
              // batch ends as cancelled below.
              if (signal?.aborted && isSigningCancelled(error)) {
                throw new Error('Signing cancelled');
              }
              const sanitizedError = this.sanitizeBLEError(error);
              callbacks?.onLedgerRejected?.({
                index: i + 1,
                total,
                error: sanitizedError,
              });
              throw sanitizedError;
            }
          }
        );

        // Sign all transactions in parallel
        let results: (string | null)[];
        try {
          results = await Promise.all(signingPromises);
        } catch (error) {
          if (signal?.aborted && isSigningCancelled(error)) {
            return { success: false, error: new Error('Signing cancelled') };
          }
          throw error;
        }

        signedTxns.push(...results);

        // Report completion after all parallel signing is done
        callbacks?.onLedgerSigned?.({ index: total, total });
      }

      // Clear private key cache for security (cache is inside AccountSecureStorage)
      // Clear immediately rather than leaving cached keys in memory.
      const { AccountSecureStorage } =
        await import('@/services/secure/AccountSecureStorage');
      AccountSecureStorage.clearPrivateKeyCache();

      if (signal?.aborted) {
        return { success: false, error: new Error('Signing cancelled') };
      }

      // For WalletConnect this means all signatures are ready, not broadcast.
      // The signed bytes are returned to the dApp; this wallet sends no batch.
      callbacks?.onNetworkSubmit?.();

      return {
        success: true,
        signedTransactions: signedTxns,
      };
    } finally {
      // Clear the private key cache on every exit of the signer.
      // Parallel entries in flight after the first rejection are not awaited.
      // A straggler that re-caches a key after this clear leaves it in memory until
      // a 10%-sampled cleanup in getPrivateKey, an explicit clear, or a lock.
      // The 60 s TTL bounds reuse of a cached key, not how long it stays in memory.
      const { AccountSecureStorage } =
        await import('@/services/secure/AccountSecureStorage');
      AccountSecureStorage.clearPrivateKeyCache();
    }
  }

  /** Shared local/remote preflight; never touches keys or submits. */
  public async planBatch(
    request: UnifiedTransactionRequest
  ): Promise<BatchEntryPlan[]> {
    const params = request.walletConnectParams;
    if (!params) throw new Error('Batch transactions required');
    const binding = params.sessionBinding;

    // The network the batch is bound to. For a dApp request this is resolved
    // from the SESSION's chain; for an in-app batch it is the network the
    // caller built the group on. Threaded into SecureKeyManager so rekey
    // authority is resolved on the transaction's chain, not the active one.
    const boundNetworkId = binding?.networkId ?? request.networkId;

    // Wallet-built fees: never for a dApp request, and only for bytes the
    // builder registered on this network. The registration is taken here,
    // before anything else, so it serves one signing attempt.
    if (params.walletBuiltFees && (binding || params.dappTransactions)) {
      throw new Error(
        'A dApp request cannot be signed as a wallet-built group. Nothing was signed.'
      );
    }
    const builtBytes = params.transactions.map((wtxn) => wtxn.txn);
    const walletBuilt =
      params.walletBuiltFees === true &&
      consumeWalletBuiltGroup(builtBytes, boundNetworkId);
    // Bytes registered once, and since used, released or expired: a retry
    // of a review whose registration is gone.
    const walletBuiltLapsed =
      params.walletBuiltFees === true &&
      !walletBuilt &&
      isLapsedWalletBuiltGroup(builtBytes, boundNetworkId);

    // DR-5/DR-14 fail-closed guard: an absent / disconnected / topic-
    // mismatched session resolves to an EMPTY approved set. Reject the whole
    // request rather than silently declining every entry — and never
    // substitute the wallet's local accounts for the session's.
    const effectiveBinding = binding
      ? {
          ...binding,
          approvedAccounts: await this.revalidateBinding(binding),
        }
      : null;

    // ---------------------------------------------------------------------
    // PREFLIGHT (DR-2/5/7/8/13/14/16). Runs to completion BEFORE a single key
    // is touched, so one bad entry fails the WHOLE batch with no partial
    // signatures and no partially-signed response handed back to a dApp.
    // ---------------------------------------------------------------------

    // The entries as the dApp sent them. The post-quantum fee plan is
    // recomputed from these, never taken from the review.
    const dapp = params.dappTransactions ?? params.transactions;
    if (dapp.length !== params.transactions.length) {
      throw new PostQuantumFeeChangedError();
    }
    // The decoded cache describes `transactions`; it is used only when those
    // are the dApp's own entries.
    const dappParams =
      dapp === params.transactions
        ? params
        : { ...params, transactions: dapp, decodedTransactions: undefined };
    const planAll = (
      source: typeof params,
      unavailablePostQuantum: readonly string[] = []
    ) =>
      source.transactions.map((wtxn, index) =>
        this.planBatchEntry(
          wtxn,
          index,
          source,
          effectiveBinding,
          boundNetworkId,
          unavailablePostQuantum
        )
      );
    let plans = planAll(dappParams);

    // Post-quantum signers, from each sender's route on the bound network,
    // before any key.
    const { falcon, unavailable } = await this.postQuantumSenders(
      plans,
      boundNetworkId
    );
    // An in-app batch (a swap or claim group) can't drop one member: the
    // group would be incomplete. Refuse it whole, unless it is a registered
    // wallet-built group whose post-quantum signers can all sign here.
    if (
      (falcon.length > 0 || unavailable.length > 0) &&
      !effectiveBinding &&
      (!walletBuilt || unavailable.length > 0)
    ) {
      // A wallet-built group whose registration is gone: the review must be
      // built again, which is not the account's fault.
      if (walletBuiltLapsed && falcon.length > 0 && unavailable.length === 0)
        throw new WalletBuiltGroupExpiredError();
      throw new PostQuantumUnsupportedError();
    }
    // The Falcon signers must be the ones the review showed, before any fee
    // quote or key: a signer that became Falcon (a rekey) or stopped being
    // one (unavailable, or rekeyed away) since the review signs nothing.
    const reviewedFalcon = new Set(params.reviewedPostQuantumSigners ?? []);
    if (
      reviewedFalcon.size !== falcon.length ||
      falcon.some((sender) => !reviewedFalcon.has(sender))
    ) {
      throw new PostQuantumSignerChangedError();
    }
    // A post-quantum signer that can't sign here is declined (ARC-0001
    // `null`), by the same eligibility rule the review screen showed.
    if (unavailable.length > 0) {
      plans = planAll(dappParams, unavailable);
    }

    // A wallet-built group keeps the fees its builder fixed: no dApp fee
    // plan. Each Falcon slot must already pay the floor under a fresh quote,
    // checked before any key is read.
    if (walletBuilt) {
      if (falcon.length === 0) return plans;
      let quote: FeeQuote;
      try {
        const { NetworkService } = await import('@/services/network');
        quote = await networkFeeQuote(
          NetworkService.getInstance(boundNetworkId)
        );
      } catch {
        throw new FalconSigningCheckError(
          "Couldn't check the network fee. Go back and try again."
        );
      }
      const isFalconSlot = plans.map(
        (plan) => plan.action === 'sign' && falcon.includes(plan.sender)
      );
      const low = falconSlotsBelowFloor(
        plans.map((plan) => (plan.action === 'sign' ? plan.txn : undefined)),
        isFalconSlot,
        quote
      );
      if (low.length > 0) {
        const plan = plans[low[0]];
        const txn = plan.action === 'sign' ? plan.txn : undefined;
        throw new FalconFeeTooLowError(
          txn?.fee ?? 0n,
          txn ? falconMinimumFee(txn, quote) : 0n
        );
      }
      return plans.map((plan, i) =>
        plan.action === 'sign' && isFalconSlot[i]
          ? { ...plan, falcon: true as const }
          : plan
      );
    }

    // The Falcon fee plan from the dApp's bytes, these routes and a fresh fee
    // quote (none without a Falcon signer). The reviewed bytes must equal it
    // byte for byte: a changed network fee, or any other change, signs
    // nothing.
    let target = dapp;
    if (falcon.length > 0) {
      let quote: FeeQuote;
      try {
        const { NetworkService } = await import('@/services/network');
        quote = await networkFeeQuote(
          NetworkService.getInstance(boundNetworkId)
        );
      } catch {
        throw new FalconSigningCheckError(
          "Couldn't check the network fee. Try again in the dApp."
        );
      }
      const expected = planPostQuantumFees({
        transactions: dapp,
        slots: plans.map((plan) => ({
          signs: plan.action === 'sign',
          falcon: plan.action === 'sign' && falcon.includes(plan.sender),
        })),
        quote,
      });
      if (expected.kind === 'blocked') {
        throw new PostQuantumDappFeeError(expected.reason);
      }
      if (expected.kind === 'adjusted') {
        target = expected.transactions;
      }
    }
    if (target.some((wtxn, i) => wtxn.txn !== params.transactions[i].txn)) {
      throw new PostQuantumFeeChangedError();
    }
    if (target !== dapp) {
      plans = planAll(
        { ...params, transactions: target, decodedTransactions: undefined },
        unavailable
      );
    }
    if (falcon.length === 0) {
      return plans;
    }
    return plans.map((plan) =>
      plan.action === 'sign' && falcon.includes(plan.sender)
        ? { ...plan, falcon: true as const }
        : plan
    );
  }

  /**
   * The senders of `plans` whose signer is post-quantum on `networkId`: a
   * falcon route (`falcon`), or a post-quantum signer that can't sign here
   * (`unavailable`). A lookup error fails the batch.
   */
  private async postQuantumSenders(
    plans: readonly BatchEntryPlan[],
    networkId: NetworkId | undefined
  ): Promise<{ falcon: string[]; unavailable: string[] }> {
    const senders = [
      ...new Set(
        plans.flatMap((plan) => (plan.action === 'sign' ? [plan.sender] : []))
      ),
    ];
    const routes = await Promise.all(
      senders.map((sender) =>
        SecureKeyManager.resolveSigningRoute(sender, networkId)
      )
    );
    return {
      falcon: senders.filter((_, i) => routes[i].kind === 'falcon'),
      unavailable: senders.filter((_, i) => {
        const route = routes[i];
        return route.kind === 'unavailable' && route.postQuantum === true;
      }),
    };
  }

  /**
   * DR-5 — re-resolve the session's approved accounts against the LIVE session,
   * immediately before preflight.
   *
   * The binding is snapshotted when the request screen loads, but the user then
   * reviews the group and authenticates, which can take minutes. In that window
   * the session can be disconnected, expire, or drop an account via
   * `session_update`. Trusting the snapshot would let the wallet sign against
   * authorization the dApp no longer holds.
   *
   * The result is the INTERSECTION of the snapshot and the live set, so it can
   * only ever shrink: an account the session gained after the review started was
   * never reviewed and must not become signable here either. An empty
   * intersection is a rejection of the whole request.
   */
  private async revalidateBinding(
    binding: WalletConnectSessionBinding
  ): Promise<string[]> {
    // Lazy import: keeps the in-app batch path free of the WalletConnect module
    // graph, and mirrors the existing dynamic-import pattern in this file.
    const { WalletConnectService } = await import('@/services/walletconnect');
    const service = WalletConnectService.getInstance();

    const live = service.getApprovedAccountsForChain(
      binding.topic,
      binding.chainId
    );

    const stillApproved = binding.approvedAccounts.filter((caipAccount) =>
      live.includes(caipAccount)
    );

    if (stillApproved.length === 0) {
      throw new Error(
        'This dApp session no longer approves an account on the requested ' +
          'network. Reconnect the session and try again.'
      );
    }

    return stillApproved;
  }

  /**
   * Preflight ONE batch entry. Never touches a key; either returns a plan or
   * THROWS, and a throw fails the entire batch (DR-7/DR-8).
   */
  private planBatchEntry(
    wtxn: WalletTransaction,
    index: number,
    params: NonNullable<UnifiedTransactionRequest['walletConnectParams']>,
    binding: WalletConnectSessionBinding | null,
    boundNetworkId: NetworkId | undefined,
    unavailablePostQuantumSenders: readonly string[] = []
  ): BatchEntryPlan {
    const txnBytes = Buffer.from(wtxn.txn, 'base64');

    // ARC-0001 metadata must be well formed before it is allowed to influence
    // anything. A malformed `signers` / `authAddr` is invalid input, and invalid
    // input fails the request rather than being interpreted charitably.
    this.assertWellFormedEntryMetadata(wtxn, index);

    // Reuse the caller's pre-decoded transactions ONLY when the cached entry
    // re-encodes to exactly the wire bytes of this entry. The cache is a
    // display-side optimization; an index-alignment check alone would let a
    // caller show one transaction and get a different one signed, so the bytes
    // that were reviewed and the object that gets signed are proven identical.
    const cache = params.decodedTransactions;
    let txn: algosdk.Transaction | null = null;

    if (cache && cache.length === params.transactions.length && cache[index]) {
      try {
        const reEncoded = Buffer.from(
          algosdk.encodeUnsignedTransaction(cache[index])
        );
        if (reEncoded.equals(txnBytes)) {
          txn = cache[index];
        }
      } catch {
        txn = null;
      }
    }

    if (!txn) {
      try {
        txn = algosdk.decodeUnsignedTransaction(txnBytes);
      } catch {
        txn = null;
      }
    }

    if (!txn || !txn.sender || !txn.sender.publicKey) {
      // Not a decodable unsigned transaction. DR-8/DR-16: ONLY a genuine,
      // validly-authorized pre-signed blob passes through unchanged. Malformed
      // bytes are rejected, never echoed back to the dApp.
      this.assertGenuinePreSigned(txnBytes, index, binding, boundNetworkId);
      return { action: 'passthrough', value: wtxn.txn };
    }

    // DR-7 (absorbs TASK-251): bind the bytes to a chain before anything else.
    this.assertChainBinding(txn, index, binding, boundNetworkId);

    // TASK-439: a dApp-supplied permanent non-participation keyreg refuses
    // the whole batch here, in preflight, before any key or Ledger is used.
    // SecureKeyManager.signTransaction re-checks at signing time.
    assertSignableKeyreg(txn);

    const txnSender = algosdk.encodeAddress(txn.sender.publicKey);

    const eligibility = evaluateBatchEntryEligibility({
      txnSender,
      wtxn,
      binding,
      reviewedSigners: params.reviewedSigners,
      unavailablePostQuantumSenders,
    });
    if (!eligibility.eligible) {
      return { action: 'decline' };
    }

    return { action: 'sign', txn, sender: txnSender };
  }

  /**
   * Validate the ARC-0001 metadata on one entry before it can influence
   * eligibility (Codex diff-review round 3).
   *
   * `signers` and `authAddr` are attacker-supplied strings. Left unvalidated,
   * `signers: ["not-an-address"], authAddr: "not-an-address"` would satisfy the
   * designation rule below purely because the two junk values match each other.
   * ARC-0001 treats invalid addresses as invalid input, so this fails the whole
   * request rather than interpreting nonsense charitably.
   */
  private assertWellFormedEntryMetadata(
    wtxn: WalletTransaction,
    index: number
  ): void {
    if (wtxn.signers !== undefined) {
      if (!Array.isArray(wtxn.signers)) {
        throw new Error(
          `Transaction ${index + 1} has a malformed "signers" field.`
        );
      }
      for (const signer of wtxn.signers) {
        if (typeof signer !== 'string' || !algosdk.isValidAddress(signer)) {
          throw new Error(
            `Transaction ${index + 1} lists an invalid address in "signers".`
          );
        }
      }
    }

    if (wtxn.authAddr !== undefined) {
      if (
        typeof wtxn.authAddr !== 'string' ||
        !algosdk.isValidAddress(wtxn.authAddr)
      ) {
        throw new Error(
          `Transaction ${index + 1} has an invalid "authAddr" address.`
        );
      }
    }
  }

  /**
   * DR-7 / TASK-251 — sign-time chain binding.
   *
   * Nothing between "a dApp handed us bytes" and `SecureKeyManager` used to
   * establish which chain those bytes were for. This asserts that the decoded
   * transaction's own genesis identity matches the network the batch is bound
   * to. An unmapped or absent genesis hash is a rejection, never a default to
   * the app's active network. One mismatched entry fails the WHOLE batch: a
   * partially-signed group returned to a dApp is its own failure mode.
   *
   * For an in-app batch with no declared network there is nothing to bind to
   * (the wallet built the group itself), so the check is skipped.
   */
  private assertChainBinding(
    txn: algosdk.Transaction,
    index: number,
    binding: WalletConnectSessionBinding | null,
    boundNetworkId: NetworkId | undefined
  ): void {
    if (!boundNetworkId) {
      return;
    }

    const expected = findNetworkConfig(boundNetworkId);
    if (!expected) {
      throw new Error(
        'Mixed or invalid network batch: this request targets a network this wallet does not support.'
      );
    }

    if (binding && chainIdFor(expected) !== binding.chainId) {
      // Defence in depth: the boundary is supposed to derive networkId FROM
      // chainId, so a disagreement means the handoff was tampered with.
      throw new Error(
        'Mixed or invalid network batch: the session chain and resolved network disagree.'
      );
    }

    const actual = networkFromGenesisHash(txn.genesisHash);
    if (!actual) {
      throw new Error(
        `Mixed or invalid network batch: transaction ${index + 1} carries no recognized network identity.`
      );
    }
    if (actual !== boundNetworkId) {
      throw new Error(
        `Mixed or invalid network batch: transaction ${index + 1} is for ` +
          `${getNetworkConfig(actual).name}, but this request is for ${expected.name}.`
      );
    }
    if (txn.genesisID && txn.genesisID !== expected.genesisId) {
      throw new Error(
        `Mixed or invalid network batch: transaction ${index + 1} declares genesis ID ` +
          `"${txn.genesisID}", which is not ${expected.name}.`
      );
    }
  }

  /**
   * DR-8 / DR-16 — classify before pass-through.
   *
   * `decodeSignedTransaction` only proves a msgpack wrapper parsed; it does not
   * prove a usable authorization exists. Require exactly one authorization form
   * and, for dApp-supplied bytes, verify it cryptographically against
   * `sgnr ?? sender`. Anything else is REJECTED rather than echoed back — an
   * echoed blob is submitted by the dApp and fails at algod, which is precisely
   * the class of bug this change exists to remove.
   *
   * The cryptographic verification is applied to SESSION-BOUND (dApp) bytes.
   * An in-app batch (swap / claim) gets the structural check only: those groups
   * are assembled by our own aggregator integrations and may legitimately carry
   * delegated logic-sigs that `LogicSig.verify` cannot validate offline (it does
   * not track the delegating public key when the sender differs).
   *
   * DELIBERATE DEVIATION FROM ARC-0001, per DR-8. The standard says `txn` MUST
   * hold canonical UNSIGNED bytes and that an already-signed companion belongs
   * in a separate `stxn` field paired with `signers: []`. In practice both our
   * own aggregator groups (`services/deflex/index.ts` puts logic-sig blobs
   * straight into `txn`) and a number of dApps use the `txn` slot for a
   * pre-signed group member and expect it echoed. Rejecting those outright
   * would break real groups, so the leniency stays — but it is gated on the
   * blob being a genuinely, verifiably authorized transaction rather than on it
   * merely failing to decode as unsigned, which is what used to happen.
   */
  private assertGenuinePreSigned(
    txnBytes: Uint8Array,
    index: number,
    binding: WalletConnectSessionBinding | null,
    boundNetworkId: NetworkId | undefined
  ): void {
    let stxn: algosdk.SignedTransaction;
    try {
      stxn = algosdk.decodeSignedTransaction(txnBytes);
    } catch {
      throw new Error(
        `Transaction ${index + 1} is neither a valid unsigned transaction nor a valid signed transaction.`
      );
    }

    // A pre-signed group member is still part of THIS request's chain.
    this.assertChainBinding(stxn.txn, index, binding, boundNetworkId);

    const forms = [stxn.sig, stxn.msig, stxn.lsig].filter(Boolean).length;
    if (forms !== 1) {
      throw new Error(
        `Transaction ${index + 1} claims to be pre-signed but carries no single valid authorization.`
      );
    }

    if (!binding) {
      return;
    }

    const authorizer = stxn.sgnr ?? stxn.txn.sender;
    let authorized: boolean;
    try {
      if (this.hasSmallOrderSigner(stxn, authorizer.publicKey)) {
        authorized = false;
      } else if (stxn.lsig) {
        authorized = stxn.lsig.verify(authorizer.publicKey);
      } else if (stxn.msig) {
        authorized = algosdk.verifyMultisig(
          stxn.txn.bytesToSign(),
          stxn.msig,
          authorizer.publicKey
        );
      } else {
        authorized = verifyEd25519(
          stxn.txn.bytesToSign(),
          stxn.sig!,
          authorizer.publicKey
        );
      }
    } catch {
      authorized = false;
    }

    if (!authorized) {
      throw new Error(
        `Transaction ${index + 1} claims to be pre-signed but its signature does not verify.`
      );
    }
  }

  /**
   * Whether a small-order key signed the multisig or logic-sig. algosdk checks
   * those signatures itself and accepts forged ones for such a key. A multisig
   * member that did not sign does not count.
   */
  private hasSmallOrderSigner(
    stxn: algosdk.SignedTransaction,
    authorizerKey: Uint8Array
  ): boolean {
    const { msig, lsig } = stxn;
    if (lsig?.sig && isSmallOrderPublicKey(authorizerKey)) {
      return true;
    }
    return [msig, lsig?.msig, lsig?.lmsig].some((multisig) =>
      multisig?.subsig.some(
        ({ pk, s }) => s !== undefined && isSmallOrderPublicKey(pk)
      )
    );
  }

  /**
   * TASK-425: the network each signing path below signs on, so a pre-signing
   * route check resolves the same route the signer will.
   */
  private signingNetworkId(
    request: UnifiedTransactionRequest
  ): NetworkId | undefined {
    switch (request.type) {
      case 'voi_transfer':
      case 'asa_transfer':
      case 'arc200_transfer':
      case 'arc72_transfer':
        return request.transferParams?.networkId;
      case 'rekey':
      case 'rekey_reverse':
        return request.rekeyParams?.networkId || request.networkId;
      case 'batch_transaction':
      case 'walletconnect_batch':
        return (
          request.walletConnectParams?.sessionBinding?.networkId ??
          request.networkId
        );
      case 'keyreg':
        return request.keyregParams?.networkId || request.networkId;
      case 'appl':
        return request.applParams?.networkId || request.networkId;
      default:
        return request.networkId;
    }
  }

  /**
   * Validate the unified transaction request
   */
  private async validateRequest(
    request: UnifiedTransactionRequest
  ): Promise<void> {
    if (!request.account) {
      throw new Error('Account is required');
    }

    if (!request.type) {
      throw new Error('Transaction type is required');
    }

    // Check for REMOTE_SIGNER accounts - these cannot be signed directly
    if (request.account.type === AccountType.REMOTE_SIGNER) {
      throw new RemoteSignerRequiredError({
        accountAddress: request.account.address,
        message:
          'This account uses remote signing via QR codes. ' +
          'Please use the remote signer flow instead of direct signing.',
      });
    }

    // TASK-425: a persisted WATCH account can still sign when it is rekeyed
    // on chain to a key we hold, so ask the signer's own route resolution for
    // the network this request signs on, instead of refusing by type. A WATCH
    // that isn't rekeyed, or whose auth key we don't hold, still stops here.
    if (request.account.type === AccountType.WATCH) {
      const route = await SecureKeyManager.resolveSigningRoute(
        request.account.address,
        this.signingNetworkId(request)
      );
      if (route.kind === 'unavailable') {
        throw new Error(route.reason);
      }
      if (route.kind === 'remote-signer') {
        throw new RemoteSignerRequiredError({
          accountAddress: request.account.address,
          message:
            'An airgap signer signs for this account. Use QR-based signing instead.',
        });
      }
    }

    // Type-specific validation
    switch (request.type) {
      case 'voi_transfer':
      case 'asa_transfer':
      case 'arc200_transfer':
      case 'arc72_transfer':
        if (!request.transferParams) {
          throw new Error(
            'Transfer parameters required for transfer transactions'
          );
        }
        break;

      case 'rekey':
      case 'rekey_reverse':
        if (!request.rekeyParams) {
          throw new Error('Rekey parameters required for rekey transactions');
        }
        if (request.rekeyParams.postQuantumUpgrade) {
          if (request.type !== 'rekey') {
            throw new Error('A post-quantum upgrade is a rekey');
          }
          if (request.rekeyParams.rekeyToAddress !== undefined) {
            throw new Error(
              'A post-quantum upgrade derives its own target; none may be given'
            );
          }
          if (request.rekeyParams.fromAddress !== request.account.address) {
            throw new Error('Rekey source does not match the signing account');
          }
          break;
        }
        if (request.type === 'rekey' && !request.rekeyParams.rekeyToAddress) {
          throw new Error('Target rekey address required for standard rekey');
        }
        break;

      case 'batch_transaction':
      case 'walletconnect_batch':
        if (!request.walletConnectParams) {
          throw new Error('Batch parameters required for batch signing');
        }
        break;

      case 'keyreg':
        if (!request.keyregParams) {
          throw new Error(
            'Keyreg parameters required for key registration transactions'
          );
        }
        // TASK-425: the account checked above is the one that signs.
        if (request.keyregParams.address !== request.account.address) {
          throw new Error('Keyreg sender does not match the signing account');
        }
        break;

      case 'appl':
        if (!request.applParams) {
          throw new Error(
            'Application parameters required for app call transactions'
          );
        }
        if (!request.applParams.appId) {
          throw new Error('Application ID required for app call transactions');
        }
        // TASK-425: the account checked above is the one that signs.
        if (request.applParams.senderAddress !== request.account.address) {
          throw new Error('App call sender does not match the signing account');
        }
        break;
    }
  }

  /**
   * Estimate transaction cost for any transaction type
   */
  async estimateTransactionCost(request: UnifiedTransactionRequest): Promise<{
    fee: number;
    total: number | bigint;
  }> {
    switch (request.type) {
      case 'voi_transfer':
      case 'asa_transfer':
      case 'arc200_transfer':
      case 'arc72_transfer':
        if (!request.transferParams) {
          throw new Error('Transfer parameters required');
        }
        return await TransactionService.estimateTransactionCost(
          request.transferParams
        );

      case 'rekey':
      case 'rekey_reverse':
        // Rekey transactions have minimal cost (just network fee)
        const fee = 1000; // Standard Algorand fee in microAlgos
        return { fee, total: fee };

      case 'batch_transaction':
      case 'walletconnect_batch':
        if (!request.walletConnectParams) {
          throw new Error('Batch parameters required');
        }
        // Estimate based on number of transactions
        const transactionCount =
          request.walletConnectParams.transactions.length;
        const batchFee = 1000 * transactionCount; // Base fee per transaction
        return { fee: batchFee, total: batchFee };

      default:
        throw new Error(
          `Cost estimation not supported for transaction type: ${request.type}`
        );
    }
  }

  /**
   * Validate transaction before signing (without PIN)
   */
  async validateTransaction(
    request: UnifiedTransactionRequest
  ): Promise<string[]> {
    const errors: string[] = [];

    try {
      await this.validateRequest(request);

      // Type-specific validation
      switch (request.type) {
        case 'voi_transfer':
        case 'asa_transfer':
        case 'arc200_transfer':
        case 'arc72_transfer':
          if (request.transferParams) {
            const validationErrors =
              await TransactionService.validateTransaction(
                request.transferParams,
                request.account
              );
            errors.push(...validationErrors);
          }
          break;

        case 'rekey':
          if (request.rekeyParams && request.rekeyParams.rekeyToAddress) {
            // We would need to pass wallet instance for full validation
            // For now, just basic validation
            if (
              request.rekeyParams.fromAddress ===
              request.rekeyParams.rekeyToAddress
            ) {
              errors.push('Cannot rekey an account to itself');
            }
          }
          break;

        case 'rekey_reverse':
          // Basic validation for reverse rekey
          break;

        case 'batch_transaction':
        case 'walletconnect_batch':
          if (request.walletConnectParams) {
            if (request.walletConnectParams.transactions.length === 0) {
              errors.push('No transactions to sign');
            }
          }
          break;
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }

    return errors;
  }

  /**
   * Sign key registration transaction (go online/offline)
   */
  private async signKeyregTransaction(
    request: UnifiedTransactionRequest,
    callbacks?: UnifiedSigningCallbacks,
    signal?: AbortSignal
  ): Promise<UnifiedSigningResult> {
    if (!request.keyregParams) {
      throw new Error('Keyreg parameters required');
    }

    try {
      const networkId = request.keyregParams.networkId || request.networkId;
      // The network the transaction is built for; submitted only while active.
      const submitNetworkId = networkId ?? getActiveNetworkId();
      const { NetworkService } = await import('@/services/network');
      const networkService = NetworkService.getInstance(submitNetworkId);
      const fee = await senderFeeParams(
        networkService,
        request.keyregParams.address,
        networkId
      );
      // A requested fee is flat; a post-quantum signer adds its surcharge.
      const suggestedParams: algosdk.SuggestedParams = request.keyregParams.fee
        ? {
            ...fee.params,
            flatFee: true,
            fee: BigInt(request.keyregParams.fee) + surchargeOf(fee),
          }
        : fee.params;

      // Build keyreg transaction
      let txn: algosdk.Transaction;

      if (request.keyregParams.goOffline) {
        // Go offline: a keyreg with no participation fields at all. Never
        // nonParticipation: true, which is irreversible (TASK-439). Any keys
        // on the request are dropped, not forwarded.
        txn = algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
          sender: request.keyregParams.address,
          suggestedParams,
          note: request.keyregParams.note
            ? new Uint8Array(Buffer.from(request.keyregParams.note))
            : undefined,
        });
      } else {
        // Go online with participation keys. Without them algosdk would
        // build an offline keyreg, so a request that didn't say goOffline
        // must not reach the chain as one.
        if (
          !request.keyregParams.voteKey ||
          !request.keyregParams.selectionKey ||
          !request.keyregParams.stateProofKey
        ) {
          throw new Error(
            'Online key registration requires vote, selection and state proof keys'
          );
        }
        txn = algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
          sender: request.keyregParams.address,
          voteKey: request.keyregParams.voteKey,
          selectionKey: request.keyregParams.selectionKey,
          stateProofKey: request.keyregParams.stateProofKey,
          voteFirst: request.keyregParams.voteFirst,
          voteLast: request.keyregParams.voteLast,
          voteKeyDilution: request.keyregParams.voteKeyDilution,
          suggestedParams,
          note: request.keyregParams.note
            ? new Uint8Array(Buffer.from(request.keyregParams.note))
            : undefined,
        });
      }

      applyFalconPerByteFee(txn, fee);

      callbacks?.onLedgerPrompt?.({ index: 1, total: 1 });

      // Sign the transaction
      // TASK-425: resolve the signing route on the network the txn was
      // built for and is submitted to, not the app's active network. A
      // supported post-quantum path (the fee above is built for it).
      const signedTxnBlob = await SecureKeyManager.signTransaction(
        txn,
        request.keyregParams.address,
        request.pin,
        networkId,
        signal,
        { allowPostQuantum: true }
      );

      callbacks?.onLedgerSigned?.({ index: 1, total: 1 });
      // Cancel stops the send up to here, never after it is issued.
      if (signal?.aborted) throw new Error('Signing cancelled');
      assertActiveNetwork(submitNetworkId);
      callbacks?.onNetworkSubmit?.();

      const txId = await submitAndConfirm(networkService, signedTxnBlob);

      // The transaction has been sent; a failing callback must not report it as failed.
      try {
        callbacks?.onNetworkConfirmed?.(txId);
      } catch (error) {
        console.warn(
          '[UnifiedSigner] onNetworkConfirmed callback failed',
          errorKind(error)
        );
      }

      return {
        success: true,
        transactionId: txId,
      };
    } catch (error) {
      throw error;
    }
  }

  /**
   * Sign application call transaction
   */
  private async signApplTransaction(
    request: UnifiedTransactionRequest,
    callbacks?: UnifiedSigningCallbacks,
    signal?: AbortSignal
  ): Promise<UnifiedSigningResult> {
    if (!request.applParams) {
      throw new Error('Application parameters required');
    }

    try {
      const networkId = request.applParams.networkId || request.networkId;
      // The network the transaction is built for; submitted only while active.
      const submitNetworkId = networkId ?? getActiveNetworkId();
      const { NetworkService } = await import('@/services/network');
      const networkService = NetworkService.getInstance(submitNetworkId);
      const fee = await senderFeeParams(
        networkService,
        request.applParams.senderAddress,
        networkId
      );
      // A requested fee is flat; a post-quantum signer adds its surcharge.
      const suggestedParams: algosdk.SuggestedParams = request.applParams.fee
        ? {
            ...fee.params,
            flatFee: true,
            fee: BigInt(request.applParams.fee) + surchargeOf(fee),
          }
        : fee.params;

      // Build application call transaction
      const txn = algosdk.makeApplicationNoOpTxnFromObject({
        sender: request.applParams.senderAddress,
        appIndex: request.applParams.appId,
        appArgs: request.applParams.appArgs,
        foreignApps: request.applParams.foreignApps,
        foreignAssets: request.applParams.foreignAssets,
        accounts: request.applParams.accounts,
        boxes: request.applParams.boxes,
        suggestedParams,
        note: request.applParams.note
          ? new Uint8Array(Buffer.from(request.applParams.note))
          : undefined,
      });

      applyFalconPerByteFee(txn, fee);

      callbacks?.onLedgerPrompt?.({ index: 1, total: 1 });

      // Sign the transaction
      // TASK-425: resolve the signing route on the network the txn was
      // built for and is submitted to, not the app's active network. A
      // supported post-quantum path (the fee above is built for it).
      const signedTxnBlob = await SecureKeyManager.signTransaction(
        txn,
        request.applParams.senderAddress,
        request.pin,
        networkId,
        signal,
        { allowPostQuantum: true }
      );

      callbacks?.onLedgerSigned?.({ index: 1, total: 1 });
      // Cancel stops the send up to here, never after it is issued.
      if (signal?.aborted) throw new Error('Signing cancelled');
      assertActiveNetwork(submitNetworkId);
      callbacks?.onNetworkSubmit?.();

      const txId = await submitAndConfirm(networkService, signedTxnBlob);

      try {
        callbacks?.onNetworkConfirmed?.(txId);
      } catch (error) {
        console.warn(
          '[UnifiedSigner] onNetworkConfirmed callback failed',
          errorKind(error)
        );
      }

      return {
        success: true,
        transactionId: txId,
      };
    } catch (error) {
      throw error;
    }
  }

  /**
   * Sanitize BLE/Ledger related errors to stable, user-friendly Error objects
   */
  private sanitizeBLEError(error: unknown): Error {
    if (!error) {
      return new Error('Unknown signing error occurred');
    }

    if (typeof error === 'string') {
      return new Error(error || 'Signing failed');
    }

    if (error instanceof LedgerDeviceNotConnectedError) {
      return new LedgerDeviceNotConnectedError(
        'Ledger device not connected. Please connect your device and try again.'
      );
    }

    if (error instanceof LedgerAppNotOpenError) {
      return new LedgerAppNotOpenError(
        'Please open the Algorand app on your Ledger device.'
      );
    }

    if (error instanceof LedgerUserRejectedError) {
      return error;
    }

    if (error instanceof LedgerAccountError) {
      return error;
    }

    // A refusal by account type, not a device problem: keep it as it is.
    if (error instanceof PostQuantumUnsupportedError) {
      return error;
    }

    // Post-quantum fee and signing checks, refused before any key was read:
    // their own messages, and their classes for the review's fee alert.
    if (
      error instanceof FalconFeeTooLowError ||
      error instanceof FalconSigningCheckError ||
      error instanceof PostQuantumFeeChangedError ||
      error instanceof PostQuantumSignerChangedError ||
      error instanceof PostQuantumDappFeeError
    ) {
      return error;
    }

    if (error instanceof Error) {
      const message = error.message || 'Signing failed';
      const lower = message.toLowerCase();

      if (lower.includes('timeout')) {
        return new Error(
          'Connection timeout. Please ensure your Ledger device is unlocked and the Algorand app is open.'
        );
      }
      if (lower.includes('ble')) {
        return new Error(
          'Bluetooth connection failed. Please ensure your Ledger device is connected and unlocked.'
        );
      }
      if (lower.includes('not connected') || lower.includes('not found')) {
        return new LedgerDeviceNotConnectedError(
          'Ledger device not connected. Please connect your device and try again.'
        );
      }

      return new Error(message);
    }

    try {
      return new Error(JSON.stringify(error));
    } catch {
      return new Error('Signing failed');
    }
  }
}

// Export singleton instance
export const unifiedSigner = UnifiedTransactionSigner.getInstance();
