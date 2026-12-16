import { AccountSecureStorage } from './AccountSecureStorage';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  AccountType,
  LedgerAccountMetadata,
  LedgerSigningInfo,
  LedgerDeviceNotConnectedError,
  LedgerAccountError,
  AuthenticationRequiredError,
} from '@/types/wallet';
import type { NetworkId } from '@/types/network';
import { getRekeyStateStrict } from '@/store/walletStore';
import { withLedgerActivity } from '@/services/ledger/activity';
import {
  WRONG_ACCOUNT_COPY,
  type LedgerAuthRequest,
} from '@/services/ledger/authRequest';
import { verifyEd25519 } from '@/utils/ed25519';
import { ledgerAlgorandService } from '@/services/ledger/algorand';
import { ledgerTransportService } from '@/services/ledger/transport';
import type { LedgerDeviceInfo } from '@/services/ledger/transport';
import algosdk, { Transaction } from 'algosdk';
import { keyKindOf, storedKeyVerdict } from '@/utils/keyIdentity';
import { NetworkService } from '@/services/network';
import nacl from 'tweetnacl';
import { AppLockSignal } from './appLockState';
import type { GroupApprovalReason } from './freshAuth';
import {
  classifyChange,
  listSigner,
} from '@/services/messaging/groups/changeShape';
import { parseList } from '@/services/messaging/groups/groupKeys';
import { classifyProposal } from '@/services/messaging/groups/proposalShape';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { sameBytes } from '@/services/transactions/groupAssembly';
import { findNetworkConfig, getNetworkConfig } from '@/services/network/config';
import {
  findFalconSigner,
  findOwnKeySigner,
} from '@/services/wallet/ownKeyCustody';
import { redactError } from '@/utils/logRedaction';
import { isUserRejection } from '@/services/auth/userRejection';
import { assertSignableKeyreg } from '@/utils/keyregSafety';
import {
  consumeFreshAuth,
  FreshAuthCapability,
  FreshAuthReason,
} from './freshAuth';
import {
  FALCON_FEE_MULTIPLIER,
  FalconFeeTooLowError,
  FalconSigningCheckError,
  isPostQuantumRecord,
  POST_QUANTUM_KEY_EXPORT_COPY,
  POST_QUANTUM_REKEY_COPY,
  POST_QUANTUM_REKEYED_ON_CHAIN_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
  PostQuantumUnsupportedError,
} from './falcon/postQuantum';
import { whenFalconReady } from './falcon/falconReady';
import {
  FALCON_ENTROPY_BYTES,
  FalconEntropyLengthError,
  FalconSelfCheckError,
  falconEntropyControls,
  falconSignatureFacts,
  signWithEntropy,
} from './falcon/falconKeys';

/**
 * Secure Key Manager - Simplified version using AccountSecureStorage
 * Provides compatibility layer for existing code
 */

export interface SecureKeyRequest {
  address: string;
  purpose: 'transaction' | 'export' | 'verification';
  metadata?: Record<string, any>;
}

/**
 * How a signature for one address will actually be produced, as resolved by
 * {@link SecureKeyManager.resolveSigningRoute}. `rekeyedTo` is the on-chain
 * auth address whenever the account is rekeyed on the queried network — it is
 * reported for display even on routes that do not use it.
 */
export type SigningRoute =
  | {
      kind: 'software';
      /** Address whose locally-held private key produces the signature. */
      signingAddress: string;
      rekeyedTo?: string;
    }
  | {
      kind: 'ledger';
      ledgerAccount: LedgerAccountMetadata;
      /** Address the device is asked to sign as. */
      signerAddress: string;
      /** True when the device is the account's on-chain rekey authority. */
      viaRekey: boolean;
      rekeyedTo?: string;
    }
  | {
      kind: 'falcon';
      /** The post-quantum (FALCON) record whose entropy signs. */
      signingAccountId: string;
      /** That record's address: the sender, or its on-chain auth address. */
      signingAddress: string;
      rekeyedTo?: string;
    }
  | {
      kind: 'unavailable';
      /** Message `signTransaction` throws for this address. */
      reason: string;
      /**
       * Set when the account, or the account it is rekeyed to, is a
       * post-quantum record: `signTransaction` throws
       * PostQuantumUnsupportedError, and no ed25519 code ever gets its key.
       */
      postQuantum?: true;
      rekeyedTo?: string;
    };

/**
 * Post-quantum signing is default-deny: a falcon route signs only for a caller
 * that passes this opt-in. The allow-list of callers is pinned by
 * postQuantumOptInAllowList.test.ts.
 */
export type PostQuantumSigningOptions = { allowPostQuantum?: true };

/** The network fee couldn't be read, so a Falcon fee can't be checked. */
const FEE_CHECK_FAILED_COPY = "Couldn't check the network fee. Try again.";

/** The base64 genesis hash of each network, for the falcon network check. */
function genesisHashOf(networkId: NetworkId): string | undefined {
  return findNetworkConfig(networkId)?.genesisHash;
}

/**
 * Throw the cancel error once `signal` is aborted. The message is the one
 * isUserRejection recognises, so a cancelled signing reads as a user cancel.
 */
function throwIfSigningAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Signing cancelled');
}

/**
 * Once `signal` is aborted, rethrow a failure as the cancel (a cancelled
 * connect rejects with 'Connection cancelled'). A rejection on the device, or
 * the cancel itself, is rethrown unchanged, so a device reject still reads as
 * the user's own reject.
 */
function rethrowIfSigningAborted(error: unknown, signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (isUserRejection(error)) throw error;
  throw new Error('Signing cancelled');
}

export class SecureKeyManager {
  static async signLedgerChatAuth(
    ledger: LedgerAccountMetadata,
    request: LedgerAuthRequest,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    throwIfSigningAborted(signal);
    return withLedgerActivity('chat-key', ledger.deviceId, async () => {
      await this.ensureLedgerDeviceReady(ledger, signal);
      throwIfSigningAborted(signal);
      if (!AppLockSignal.isUnlocked()) throw Error('Your wallet is locked');
      return ledgerAlgorandService.signAuthRequest(request);
    });
  }

  static async signGroupApproval(
    {
      txns,
      group,
      groupSigner,
      change,
      current,
      threshold,
      signers,
      signer,
      networkId,
      reason,
      signal,
    }: {
      txns: readonly Transaction[];
      group: string;
      groupSigner: string;
      change?: Uint8Array;
      current?: Uint8Array;
      threshold: number;
      signers: readonly string[];
      signer: string;
      networkId: NetworkId;
      reason: GroupApprovalReason;
      signal?: AbortSignal;
    },
    cap: FreshAuthCapability,
    pin?: string
  ): Promise<Uint8Array[]> {
    consumeFreshAuth(cap, reason);
    const changing = change !== undefined;
    if (
      changing
        ? reason !== 'approve_group_change' && reason !== 'propose_group_change'
        : reason !== 'approve_group_payment' &&
          reason !== 'propose_group_payment'
    )
      throw Error(
        changing
          ? 'Invalid reason for a change'
          : 'Invalid reason for a payment'
      );
    const next = changing ? Uint8Array.from(change) : undefined;
    const prior = current && Uint8Array.from(current);
    if (networkId !== messagingNetworkId()) throw Error('Wrong network');
    const config = getNetworkConfig(networkId);
    const genesisHash = algosdk.base64ToBytes(config.genesisHash);
    // Keep a private copy across the fee, wallet and key reads.
    const bytes = txns.map((tx) => Uint8Array.from(tx.toByte()));
    const copies = bytes.map((raw) => algosdk.decodeUnsignedTransaction(raw));
    if (
      copies.some(
        (tx) =>
          tx.genesisID !== config.genesisId ||
          !sameBytes(tx.genesisHash, genesisHash)
      )
    )
      throw Error('Wrong network genesis');
    if (!signers.includes(signer) || new Set(signers).size !== signers.length)
      throw Error('Invalid group signer');
    if (copies.some((tx) => tx.sender.toString() !== group))
      throw Error('Invalid group sender');
    if (
      algosdk
        .multisigAddress({ version: 1, threshold, addrs: [...signers] })
        .toString() !== groupSigner
    )
      throw Error('Invalid group signer');
    if (next) {
      const list = prior && parseList(prior);
      if (
        !list ||
        list.threshold !== threshold ||
        list.members.length !== signers.length ||
        list.members.some((m, i) => m.signer !== signers[i]) ||
        listSigner(list) !== groupSigner
      )
        throw Error('Invalid current list');
      if (bytes.length !== 1) throw Error('Unsupported group change');
    } else if (copies.some((tx) => tx.rekeyTo))
      throw Error('Payment cannot rekey');
    const { minFee } =
      await NetworkService.getInstance(networkId).getSuggestedParams();
    const ctx = {
      group,
      genesisID: config.genesisId,
      genesisHash,
      minFee: BigInt(minFee),
    };
    const view = next
      ? classifyChange(bytes[0], next, { ...ctx, groupSigner, current: prior! })
      : classifyProposal(bytes, ctx);
    if (view.kind === 'unsupported')
      throw Error(
        next ? 'Unsupported group change' : 'Unsupported group payment'
      );
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    const record = wallet?.accounts.find((a) => a.address === signer);
    if (record?.type === AccountType.LEDGER)
      return this.signGroupApprovalWithLedger(view.txns, record, signal);
    if (
      !record ||
      record.type !== AccountType.STANDARD ||
      isPostQuantumRecord(record)
    )
      throw Error('A standard software key is required');
    function check() {
      if (!AppLockSignal.isUnlocked()) throw Error('Wallet locked');
      throwIfSigningAborted(signal);
    }
    check();
    const sk = await this.getPrivateKey(
      { address: signer, purpose: 'transaction' },
      pin
    );
    try {
      check();
      if (sk.length !== 64) throw Error('Invalid signing key');
      const derived = nacl.sign.keyPair.fromSeed(sk.subarray(0, 32));
      try {
        if (
          !nacl.verify(derived.secretKey, sk) ||
          algosdk.encodeAddress(derived.publicKey) !== signer
        )
          throw Error('Signing key mismatch');
      } finally {
        derived.secretKey.fill(0);
      }
      return view.txns.map((txn) => nacl.sign.detached(txn.bytesToSign(), sk));
    } finally {
      sk.fill(0);
    }
  }

  private static async signGroupApprovalWithLedger(
    txns: readonly Transaction[],
    ledger: LedgerAccountMetadata,
    signal?: AbortSignal
  ): Promise<Uint8Array[]> {
    const check = () => {
      if (!AppLockSignal.isUnlocked()) throw Error('Wallet locked');
      throwIfSigningAborted(signal);
    };
    check();
    const pk = algosdk.decodeAddress(ledger.address).publicKey;
    return withLedgerActivity('sign', ledger.deviceId, async () => {
      await this.ensureLedgerDeviceReady(ledger, signal);
      const signatures: Uint8Array[] = [];
      for (const transaction of txns) {
        check();
        const { signature } = await ledgerAlgorandService.signTransaction({
          transaction,
          derivationIndex: ledger.derivationIndex,
        });
        if (!verifyEd25519(transaction.bytesToSign(), signature, pk))
          throw new LedgerAccountError(
            WRONG_ACCOUNT_COPY,
            'LEDGER_WRONG_ACCOUNT'
          );
        signatures.push(signature);
      }
      check();
      return signatures;
    });
  }

  /**
   * Get private key for specific address using biometric/PIN authentication
   * Uses our new AccountSecureStorage system
   */
  static async getPrivateKey(
    request: SecureKeyRequest,
    pin?: string
  ): Promise<Uint8Array> {
    try {
      // Find the account by address
      const wallet = await MultiAccountWalletService.getCurrentWallet();
      if (!wallet) {
        throw new Error('No wallet found');
      }

      const account = wallet.accounts.find(
        (acc) => acc.address === request.address
      );
      if (!account) {
        throw new Error('Account not found');
      }
      // A post-quantum record's slot holds Falcon entropy, which every caller
      // of this method would use as an ed25519 key.
      if (isPostQuantumRecord(account)) {
        throw new PostQuantumUnsupportedError();
      }

      // Get private key using AccountSecureStorage (handles authentication and caching internally)
      return await AccountSecureStorage.getPrivateKey(account.id, pin);
    } catch (error) {
      if (error instanceof PostQuantumUnsupportedError) {
        throw error;
      }
      // Preserve auth-required failures (PIN required / invalid PIN) as-is so the
      // upstream recovery wrapper and the auth controller can recognize them and
      // route to PIN entry — NOT retry them as a "recoverable Ledger error" and
      // mislabel a software wallet with "unlock your Ledger device" (PR6.1).
      if (error instanceof AuthenticationRequiredError) {
        throw error;
      }
      throw new Error(
        `Failed to retrieve private key: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * TASK-259 — the signing route {@link signTransaction} will take for one
   * address, resolved WITHOUT touching a key.
   *
   * It exists so the WalletConnect review screen can name the account that will
   * actually sign each entry, and its signing method, from the SAME resolution
   * the signer performs — rather than a second, drifting copy. Displayed signer
   * and actual signer therefore cannot diverge.
   */
  static async resolveSigningRoute(
    address: string,
    networkId?: import('@/types/network').NetworkId
  ): Promise<SigningRoute> {
    // Find the account by address
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (!wallet) {
      return { kind: 'unavailable', reason: 'No wallet found' };
    }

    const account = wallet.accounts.find((acc) => acc.address === address);
    if (!account) {
      return { kind: 'unavailable', reason: 'Account not found' };
    }

    // Determine which address to use for signing
    let signingAddress = address;

    // Check network-specific rekey status
    // Skip timestamp lookup for performance - we only need to know IF rekeyed and the auth address
    const networkService = NetworkService.getInstance(networkId);
    const rekeyInfo = await networkService.getAccountRekeyInfo(address, true); // skipTimestamp = true
    const rekeyedTo = rekeyInfo.isRekeyed ? rekeyInfo.authAddress : undefined;

    // A post-quantum record signs only as itself. This version never rekeys
    // one, so a rekey on chain is a state it didn't make, and it doesn't sign
    // for it. Its entropy never reaches the Ledger or own-key lookups below.
    if (isPostQuantumRecord(account)) {
      if (rekeyInfo.isRekeyed) {
        return {
          kind: 'unavailable',
          reason: POST_QUANTUM_REKEYED_ON_CHAIN_COPY,
          postQuantum: true,
          rekeyedTo,
        };
      }
      return this.falconRoute(account.id, account.address);
    }

    // If account is rekeyed on this network, use the auth address for signing
    if (rekeyInfo.isRekeyed && rekeyInfo.authAddress) {
      signingAddress = rekeyInfo.authAddress;

      // Rekeyed to a post-quantum record: found BEFORE the Ledger and own-key
      // lookups, so a Falcon signer's entropy never reaches ed25519 code.
      const falconSigner = findFalconSigner(signingAddress, wallet.accounts);
      if (falconSigner) {
        return this.falconRoute(
          falconSigner.id,
          falconSigner.address,
          rekeyedTo
        );
      }

      // Find the signing account in our wallet: a Ledger, or a record whose own
      // key we hold, a retained REKEYED key included (TASK-425 U3).
      const signingAccount =
        wallet.accounts.find(
          (acc) =>
            acc.address.toUpperCase() === signingAddress.toUpperCase() &&
            acc.type === AccountType.LEDGER
        ) ?? (await findOwnKeySigner(signingAddress, wallet.accounts));

      if (!signingAccount) {
        return {
          kind: 'unavailable',
          reason:
            'Cannot sign transactions for this rekeyed account - signing key not available',
          rekeyedTo,
        };
      }

      // If the signing account is a Ledger account, sign using Ledger
      if (signingAccount.type === AccountType.LEDGER) {
        return {
          kind: 'ledger',
          ledgerAccount: signingAccount as LedgerAccountMetadata,
          signerAddress: signingAddress,
          viaRekey: true,
          rekeyedTo,
        };
      }

      // Standard auth account: its key signs, and it returns HERE rather than
      // falling through to the account-type checks below.
      //
      // Falling through used to matter for exactly one case, and it was wrong:
      // a LEDGER account rekeyed on chain to a standard account we hold reached
      // the direct-Ledger branch and was signed by its own device as the old
      // sender. The network requires the CURRENT rekey authority's signature
      // (emitted with `sgnr`), so those bytes could never validate — and the
      // review screen would have named the device rather than the real signer.
      // (Codex diff-review, TASK-259 P1.)
      return { kind: 'software', signingAddress, rekeyedTo };
    }

    // For watch-only accounts that aren't rekeyed, we can't sign
    if (account.type === AccountType.WATCH && !rekeyInfo.isRekeyed) {
      return {
        kind: 'unavailable',
        reason: 'Cannot sign transactions for watch-only accounts',
      };
    }

    // Handle Ledger accounts.
    //
    // NOTE the pre-existing ordering this deliberately preserves: a LEDGER
    // account that is rekeyed on chain to a STANDARD account we hold reaches
    // here (the rekey branch above only returns early for a Ledger auth
    // account) and is signed by its own device rather than by the rekey
    // authority. `rekeyedTo` is reported regardless so the review screen can
    // surface the rekey even in that case.
    if (account.type === AccountType.LEDGER) {
      return {
        kind: 'ledger',
        ledgerAccount: account as LedgerAccountMetadata,
        signerAddress: address,
        viaRekey: false,
        rekeyedTo,
      };
    }

    return { kind: 'software', signingAddress, rekeyedTo };
  }

  /**
   * The falcon route for a post-quantum signer, or unavailable (post-quantum)
   * when Falcon can't run on this device: the self-test failed or the native
   * module is missing. Only a falcon route awaits the self-test.
   */
  private static async falconRoute(
    signingAccountId: string,
    signingAddress: string,
    rekeyedTo?: string
  ): Promise<SigningRoute> {
    const rekey = rekeyedTo ? { rekeyedTo } : {};
    if (!(await whenFalconReady())) {
      return {
        kind: 'unavailable',
        reason: POST_QUANTUM_UNAVAILABLE_COPY,
        postQuantum: true,
        ...rekey,
      };
    }
    return { kind: 'falcon', signingAccountId, signingAddress, ...rekey };
  }

  /**
   * Sign transaction with secure key access
   * Handles rekeyed accounts by using the auth address's private key
   * @param networkId - Optional network ID to check network-specific rekey status
   * @param signal - Optional cancel signal. On a Ledger route, once it is
   *   aborted no device connect and no device signature is started, a device
   *   connect this call is awaiting is cancelled, and the call rejects with
   *   'Signing cancelled'. A device signature already under way is not
   *   stopped here.
   * @param opts - A falcon route signs only with the post-quantum opt-in, which
   *   only the supported paths pass. Without it, or for a fee below
   *   FALCON_FEE_MULTIPLIER x the network minimum fee, the call refuses before
   *   any key is read. The Ledger and ed25519 routes ignore it.
   */
  static async signTransaction(
    transaction: any,
    address: string,
    pin?: string,
    networkId?: import('@/types/network').NetworkId,
    signal?: AbortSignal,
    opts?: PostQuantumSigningOptions
  ): Promise<Uint8Array> {
    let privateKey: Uint8Array | null = null;

    try {
      // TASK-439: never sign a permanent non-participation keyreg, whoever
      // built it (WalletConnect, a remote-signer request, any caller). Checked
      // before the route so no key is loaded and no Ledger is prompted.
      if (transaction) {
        assertSignableKeyreg(transaction);
      }

      const route = await this.resolveSigningRoute(address, networkId);

      if (route.kind === 'unavailable') {
        if (route.postQuantum) {
          throw new PostQuantumUnsupportedError(route.reason);
        }
        throw new Error(route.reason);
      }

      // Before both Ledger branches: a Falcon signer's entropy never reaches
      // ed25519 or Ledger code.
      if (route.kind === 'falcon') {
        return await this.signFalcon(transaction, route, pin, networkId, opts);
      }

      // Rekeyed to a Ledger auth account.
      if (route.kind === 'ledger' && route.viaRekey) {
        try {
          throwIfSigningAborted(signal);
          return await withLedgerActivity(
            'sign',
            route.ledgerAccount.deviceId,
            async () => {
              await this.ensureLedgerDeviceReady(route.ledgerAccount, signal);

              if (!transaction) {
                throw new Error('Transaction is null or undefined');
              }

              // No await between this check and the device request.
              throwIfSigningAborted(signal);
              const result = await ledgerAlgorandService.signTransaction({
                transaction: transaction as Transaction | Uint8Array,
                derivationIndex: route.ledgerAccount.derivationIndex,
                signerAddress: route.signerAddress,
              });
              return result.signedTransaction;
            }
          );
        } catch (error) {
          rethrowIfSigningAborted(error, signal);
          throw error;
        }
      }

      // Handle Ledger accounts
      if (route.kind === 'ledger') {
        try {
          throwIfSigningAborted(signal);
          // Attempt to ensure the device is ready; if not connected, this will try to discover and connect.
          return await withLedgerActivity(
            'sign',
            route.ledgerAccount.deviceId,
            async () => {
              await this.ensureLedgerDeviceReady(route.ledgerAccount, signal);

              if (!transaction) {
                throw new Error('Transaction is null or undefined');
              }

              // No await between this check and the device request.
              throwIfSigningAborted(signal);
              const result = await ledgerAlgorandService.signTransaction({
                transaction: transaction as Transaction | Uint8Array,
                derivationIndex: route.ledgerAccount.derivationIndex,
                signerAddress: route.signerAddress,
              });

              return result.signedTransaction;
            }
          );
        } catch (error) {
          console.error('Ledger Signing Error:', redactError(error));

          // A cancelled signing surfaces as the cancel, never as a device
          // failure.
          rethrowIfSigningAborted(error, signal);
          // Normalize to LedgerAccountError for unexpected issues; known types propagate
          if (error instanceof LedgerDeviceNotConnectedError) {
            throw error;
          }
          if (error instanceof LedgerAccountError) {
            throw error;
          }
          throw new LedgerAccountError(
            `Failed to sign transaction with Ledger device: ${error instanceof Error ? error.message : 'Unknown error'}`
          );
        }
      }

      // Get the private key for the signing address
      privateKey = await this.getPrivateKey(
        {
          address: route.signingAddress,
          purpose: 'transaction',
        },
        pin
      );

      const signedTxn = algosdk.signTransaction(transaction, privateKey);
      return signedTxn.blob;
    } finally {
      // Clear private key from memory
      if (privateKey) {
        privateKey.fill(0);
        privateKey = null as any;
      }
      // Force garbage collection in development to clear any remaining references
      if (__DEV__ && global.gc) {
        global.gc();
      }
    }
  }

  /**
   * Signs on a falcon route. In order, each refusal before any key is read:
   * the opt-in, a decoded transaction, a rekey of the record itself (refused
   * before signFalcon's own network and fee lookups; the route's rekey-status
   * read in resolveSigningRoute has already run), the network (the
   * transaction's genesis hash must be the queried network's), and the fee
   * floor against that network's minimum fee. Then the record's entropy is read through
   * AccountSecureStorage (this.getPrivateKey refuses a post-quantum record: it
   * is the ed25519 key path), checked against the record's address, signed,
   * and the output checked against the RECORD: the stored salt, the address F,
   * and sgnr set exactly when the sender isn't F. The entropy is zeroed in
   * `finally`. Never logs entropy, keys, signatures or the PIN.
   */
  private static async signFalcon(
    transaction: unknown,
    route: Extract<SigningRoute, { kind: 'falcon' }>,
    pin: string | undefined,
    networkId: NetworkId | undefined,
    opts: PostQuantumSigningOptions | undefined
  ): Promise<Uint8Array> {
    if (!opts?.allowPostQuantum) {
      throw new PostQuantumUnsupportedError();
    }
    if (!(transaction instanceof algosdk.Transaction)) {
      throw new FalconSigningCheckError(
        'A post-quantum signature needs a decoded transaction'
      );
    }
    // This version never rekeys a post-quantum record: once one is rekeyed on
    // chain its route reads unavailable, so nothing here could sign for it
    // again, undo included. The record's own transaction with any rekeyTo is
    // refused, whatever the caller. (An account rekeyed TO the record is a
    // different sender and keeps its path.)
    if (
      transaction.rekeyTo !== undefined &&
      transaction.sender.toString() === route.signingAddress
    ) {
      throw new PostQuantumUnsupportedError(POST_QUANTUM_REKEY_COPY);
    }

    const networkService = NetworkService.getInstance(networkId);
    const queried = networkService.getCurrentNetworkId();
    const expectedGenesis = genesisHashOf(queried);
    const genesis = transaction.genesisHash
      ? Buffer.from(transaction.genesisHash).toString('base64')
      : undefined;
    if (!expectedGenesis || genesis !== expectedGenesis) {
      throw new FalconSigningCheckError(
        'This transaction is for a different network than the one it is being signed on.'
      );
    }

    let minFee: bigint;
    try {
      minFee = BigInt((await networkService.getSuggestedParams()).minFee);
    } catch {
      throw new FalconSigningCheckError(FEE_CHECK_FAILED_COPY);
    }
    if (minFee <= 0n) {
      throw new FalconSigningCheckError(FEE_CHECK_FAILED_COPY);
    }
    const required = FALCON_FEE_MULTIPLIER * minFee;
    if (transaction.fee < required) {
      throw new FalconFeeTooLowError(transaction.fee, required);
    }

    const wallet = await MultiAccountWalletService.getCurrentWallet();
    const record = wallet?.accounts.find(
      (acc) => acc.id === route.signingAccountId
    );
    if (
      !record ||
      record.type !== AccountType.FALCON ||
      record.address !== route.signingAddress
    ) {
      throw new FalconSigningCheckError(
        'The post-quantum signing account is no longer here'
      );
    }

    let entropy: Uint8Array | null = null;
    try {
      entropy = await AccountSecureStorage.getPrivateKey(record.id, pin);
      if (
        !(entropy instanceof Uint8Array) ||
        entropy.length !== FALCON_ENTROPY_BYTES
      ) {
        throw new FalconEntropyLengthError(entropy);
      }
      if (!falconEntropyControls(entropy, record.address)) {
        throw new FalconSelfCheckError('address');
      }
      const signed = await signWithEntropy(entropy, transaction);

      const facts = falconSignatureFacts(signed);
      if (facts.salt !== record.salt) {
        throw new FalconSelfCheckError('salt');
      }
      if (facts.address !== record.address) {
        throw new FalconSelfCheckError('address');
      }
      const senderIsSigner = transaction.sender.toString() === record.address;
      if (
        senderIsSigner
          ? facts.sgnr !== undefined
          : facts.sgnr !== record.address
      ) {
        throw new FalconSelfCheckError('sgnr');
      }
      return signed;
    } finally {
      if (entropy instanceof Uint8Array) entropy.fill(0);
      entropy = null;
    }
  }

  /**
   * Get signing information for an account
   * Returns the actual address that will be used for signing and whether signing is possible
   * @param address - The account address to check
   * @param networkId - The request network used to resolve signing authority
   */
  static async getSigningInfo(
    address: string,
    networkId: import('@/types/network').NetworkId
  ): Promise<{
    canSign: boolean;
    signingAddress: string;
    signingAccountId?: string;
    isRekeyed: boolean;
    authAddress?: string;
    /**
     * The signature this account's signer produces. A falcon signer can sign
     * in-app only through the opted-in paths, so a consumer that hands the
     * signature to someone else (WalletConnect) must exclude it.
     */
    scheme: 'ed25519' | 'falcon';
  }> {
    const rekey = await getRekeyStateStrict(address, networkId);
    try {
      const wallet = await MultiAccountWalletService.getCurrentWallet();
      if (!wallet) {
        return {
          canSign: false,
          signingAddress: address,
          isRekeyed: false,
          scheme: 'ed25519',
        };
      }

      const account = wallet.accounts.find((acc) => acc.address === address);
      if (!account) {
        return {
          canSign: false,
          signingAddress: address,
          isRekeyed: false,
          scheme: 'ed25519',
        };
      }

      // A post-quantum signer: the record itself, or the record an account is
      // rekeyed to. canSign follows the signing route (Falcon readiness, and a
      // post-quantum record rekeyed on chain can't sign).
      if (
        isPostQuantumRecord(account) ||
        (rekey.isRekeyed &&
          rekey.authAddress &&
          findFalconSigner(rekey.authAddress, wallet.accounts))
      ) {
        const route = await this.resolveSigningRoute(address, networkId);
        return {
          canSign: route.kind === 'falcon',
          signingAddress:
            route.kind === 'falcon'
              ? route.signingAddress
              : (rekey.authAddress ?? address),
          signingAccountId:
            route.kind === 'falcon' ? route.signingAccountId : undefined,
          isRekeyed: rekey.isRekeyed,
          authAddress: rekey.authAddress,
          scheme: 'falcon',
        };
      }

      if (!rekey.isRekeyed && account.type === AccountType.STANDARD) {
        return {
          canSign: true,
          signingAddress: address,
          signingAccountId: account.id,
          isRekeyed: false,
          scheme: 'ed25519',
        };
      }

      if (!rekey.isRekeyed && account.type === AccountType.LEDGER) {
        // User can sign with Ledger accounts regardless of current connection state.
        // Connection will be handled just-in-time during signing.
        return {
          canSign: true,
          signingAddress: address,
          signingAccountId: account.id,
          isRekeyed: false,
          scheme: 'ed25519',
        };
      }

      // A REKEYED record can come from ANOTHER network's rekey (the persisted
      // type is network-agnostic), and its original key is retained (TASK-419).
      // When the request network reports no rekey, that key signs, exactly as
      // resolveSigningRoute does.
      if (
        !rekey.isRekeyed &&
        account.type === AccountType.REKEYED &&
        (await AccountSecureStorage.probeSecretPresenceStrict(account.id))
      ) {
        return {
          canSign: true,
          signingAddress: address,
          signingAccountId: account.id,
          isRekeyed: false,
          scheme: 'ed25519',
        };
      }

      const signingAddress = rekey.authAddress ?? address;
      const signer =
        wallet.accounts.find(
          (acc) =>
            acc.address === signingAddress &&
            [AccountType.LEDGER, AccountType.REMOTE_SIGNER].includes(acc.type)
        ) ?? (await findOwnKeySigner(signingAddress, wallet.accounts));
      return {
        canSign: rekey.canSign,
        signingAddress,
        signingAccountId: signer?.id,
        isRekeyed: rekey.isRekeyed,
        authAddress: rekey.authAddress,
        scheme: 'ed25519',
      };
    } catch (error) {
      console.error('Failed to get signing info:', redactError(error));
      throw error;
    }
  }

  static async getLedgerSigningInfo(
    identifier: string,
    options: { lookupByAddress?: boolean } = {}
  ): Promise<LedgerSigningInfo> {
    const { lookupByAddress = true } = options;

    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    let account = wallet.accounts.find((acc) => acc.id === identifier);
    if (!account && lookupByAddress) {
      account = wallet.accounts.find((acc) => acc.address === identifier);
    }

    if (!account) {
      throw new LedgerAccountError(
        'Ledger account not found',
        'LEDGER_ACCOUNT_NOT_FOUND'
      );
    }

    if (account.type !== AccountType.LEDGER) {
      throw new LedgerAccountError(
        'Account is not Ledger-controlled',
        'LEDGER_ACCOUNT_TYPE_MISMATCH'
      );
    }

    const ledgerAccount = account as LedgerAccountMetadata;
    const connectedDevice = ledgerTransportService.getConnectedDevice();
    const isDeviceConnected =
      !!connectedDevice && connectedDevice.id === ledgerAccount.deviceId;

    const availableDevice = isDeviceConnected
      ? connectedDevice
      : ledgerTransportService
          .getDevices()
          .find((device) => device.id === ledgerAccount.deviceId);

    const isDeviceAvailable = !!availableDevice;

    return {
      accountId: ledgerAccount.id,
      address: ledgerAccount.address,
      deviceId: ledgerAccount.deviceId,
      deviceName: ledgerAccount.deviceName,
      derivationIndex: ledgerAccount.derivationIndex,
      derivationPath: ledgerAccount.derivationPath,
      isDeviceConnected,
      isDeviceAvailable,
      requiresConnection: true,
      transportType: availableDevice?.type,
      lastDeviceConnection: ledgerAccount.lastDeviceConnection,
    };
  }

  /**
   * Check if wallet has accounts (compatibility method)
   */
  static async hasEncryptedMnemonic(): Promise<boolean> {
    try {
      const wallet = await MultiAccountWalletService.getCurrentWallet();
      return wallet !== null && wallet.accounts.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Bring the account's Ledger to a connected, verified state. Every await is
   * followed by a check of `signal`. The discovery wait and the connect run on
   * `signal` themselves, so an abort that lands while either runs ends that
   * call alone and leaves any other caller's connect running.
   */
  private static async ensureLedgerDeviceReady(
    account: LedgerAccountMetadata,
    signal?: AbortSignal
  ): Promise<void> {
    const connectedDevice = ledgerTransportService.getConnectedDevice();
    if (connectedDevice && connectedDevice.id === account.deviceId) {
      await MultiAccountWalletService.updateLedgerAccountDevice(
        account.id,
        connectedDevice
      );
      throwIfSigningAborted(signal);

      // Skip app verification during active signing to avoid race conditions
      // The signing process will handle any app verification errors appropriately
      try {
        await ledgerAlgorandService.verifyApp({ requireAppOpen: true });
      } catch (error) {
        throwIfSigningAborted(signal);
        // If verification fails due to race condition during signing, continue anyway
        // The signing process will handle and report the actual error
        const message =
          error instanceof Error ? error.message.toLowerCase() : '';
        if (
          message.includes('race') ||
          message.includes('pending') ||
          message.includes('communication')
        ) {
          console.log(
            '⏭️ Skipping app verification due to race condition during signing'
          );
          return;
        }
        throw error;
      }
      throwIfSigningAborted(signal);
      return;
    }

    let deviceInfo: LedgerDeviceInfo | undefined = ledgerTransportService
      .getDevices()
      .find((device) => device.id === account.deviceId);

    // Always initialize to ensure discovery is configured and persisted devices are loaded
    await ledgerTransportService.initialize();
    throwIfSigningAborted(signal);

    // If we have a persisted record but the device is not currently connected,
    // actively wait for it to be discovered (powered on and in range) before attempting connect.
    let discoveredNow = false;
    if (!deviceInfo || !deviceInfo.connected) {
      // Refresh view of devices after initialize
      deviceInfo = ledgerTransportService
        .getDevices()
        .find((device) => device.id === account.deviceId);

      if (!deviceInfo || !deviceInfo.connected) {
        // Begin active discovery and wait until it appears
        const discovered = await ledgerTransportService.waitForDevice(
          account.deviceId,
          15000,
          signal
        );
        throwIfSigningAborted(signal);
        if (discovered) {
          deviceInfo = discovered;
          discoveredNow = true;
        }
      }
    }

    if (!deviceInfo) {
      throw new LedgerDeviceNotConnectedError(
        'Ledger device not found. Please power on your Ledger and open the Algorand app.'
      );
    }

    // If the device was not discovered during this attempt and is not already connected,
    // do not attempt a blind connect against only a persisted record.
    if (!deviceInfo.connected && !discoveredNow) {
      throw new LedgerDeviceNotConnectedError(
        'Ledger device is not available. Ensure it is powered on, unlocked, and the Algorand app is open.'
      );
    }

    // Attempt a connect (for newly discovered or connected devices). It runs
    // on this signing's signal, so an abort while it runs cancels it.
    throwIfSigningAborted(signal);
    await ledgerTransportService.connect(deviceInfo.id, {
      transportType: deviceInfo.type,
      signal,
    });
    throwIfSigningAborted(signal);

    const refreshedDevice = ledgerTransportService.getConnectedDevice();
    if (!refreshedDevice || refreshedDevice.id !== account.deviceId) {
      throw new LedgerDeviceNotConnectedError(
        'Unable to connect to the Ledger device. Ensure it is unlocked and the Algorand app is open.'
      );
    }

    await MultiAccountWalletService.updateLedgerAccountDevice(
      account.id,
      refreshedDevice
    );
    throwIfSigningAborted(signal);

    // Skip app verification during active signing to avoid race conditions
    try {
      await ledgerAlgorandService.verifyApp({ requireAppOpen: true });
    } catch (error) {
      throwIfSigningAborted(signal);
      // If verification fails due to race condition during signing, continue anyway
      const message = error instanceof Error ? error.message.toLowerCase() : '';
      if (
        message.includes('race') ||
        message.includes('pending') ||
        message.includes('communication')
      ) {
        console.log(
          '⏭️ Skipping app verification due to race condition during signing'
        );
        return;
      }
      throw error;
    }
    throwIfSigningAborted(signal);
  }

  /**
   * Get mnemonic for specific address from account metadata (when wallet is unlocked)
   * This is much simpler than going through private key decryption
   */
  static async revealMnemonic(
    address: string,
    cap: FreshAuthCapability,
    reason: FreshAuthReason = 'reveal_recovery_phrase'
  ): Promise<string> {
    consumeFreshAuth(cap, reason);
    return this.readMnemonicUnchecked(address);
  }

  /**
   * TASK-504: the recovery phrase for ONE wallet record, read from the secret
   * under that record's own id. revealMnemonic re-resolves the FIRST record with
   * an address, so with duplicate entries (TASK-423) it can read another
   * record's key; a backup that probed one record must export that record's.
   * The fresh-auth capability is consumed first and its failure propagates as
   * is (it is a session state, never a key problem); every read failure after
   * that throws.
   */
  static async revealMnemonicForRecord(
    account: { id: string; address: string; type: AccountType },
    cap: FreshAuthCapability,
    reason: FreshAuthReason = 'export_backup'
  ): Promise<string> {
    consumeFreshAuth(cap, reason);
    return this.phraseFromStoredKey(account);
  }

  /**
   * The phrase for the key under `account.id`, read the way the record's TYPE
   * says it is stored (never decided by the key's length): a 64-byte ed25519
   * key gives its 25 words, a post-quantum record's 32 bytes of entropy give
   * theirs. Only a key that derives the record's own address gives a phrase;
   * a mismatched key would show a plausible but WRONG phrase. The key is
   * zeroed on every path.
   */
  private static async phraseFromStoredKey(account: {
    id: string;
    address: string;
    type: AccountType;
  }): Promise<string> {
    const kind = keyKindOf(account.type);
    if (kind === 'falcon' && !(await whenFalconReady())) {
      throw new Error(POST_QUANTUM_UNAVAILABLE_COPY);
    }
    let privateKey: Uint8Array | null = null;
    try {
      privateKey = await AccountSecureStorage.getPrivateKey(account.id);
      if (storedKeyVerdict(kind, privateKey, account.address) !== 'match') {
        throw new Error('The stored key does not match this account');
      }
      return kind === 'falcon'
        ? algosdk.mnemonicFromSeed(privateKey)
        : algosdk.secretKeyToMnemonic(privateKey);
    } finally {
      if (privateKey) privateKey.fill(0);
    }
  }

  static async revealPrivateKey(
    accountId: string,
    cap: FreshAuthCapability
  ): Promise<Uint8Array> {
    // A post-quantum key exported as a raw private key would import elsewhere
    // as a different ed25519 account, so it is never exported this way. The
    // refusal comes before the approval is used: it reads no key, and the
    // approval stays good for an export that is allowed. The record is found
    // first with the strict read: a wallet that can't be read, or an id that
    // isn't in it, refuses the export (the type can't be known, so no key is
    // read).
    const wallet = await MultiAccountWalletService.getCurrentWalletConfirmed();
    const record = wallet?.accounts.find((acc) => acc.id === accountId);
    if (!record) {
      throw new Error('Account not found in this wallet');
    }
    if (isPostQuantumRecord(record)) {
      throw new PostQuantumUnsupportedError(POST_QUANTUM_KEY_EXPORT_COPY);
    }
    consumeFreshAuth(cap, 'export_private_key');
    return AccountSecureStorage.getPrivateKey(accountId);
  }

  private static async readMnemonicUnchecked(address: string): Promise<string> {
    try {
      // Find the account by address
      const wallet = await MultiAccountWalletService.getCurrentWallet();
      if (!wallet) {
        throw new Error('No wallet found');
      }

      const account = wallet.accounts.find((acc) => acc.address === address);
      if (!account) {
        throw new Error('Account not found');
      }

      // Retrieval, rather than ownership metadata, proves a REKEYED key exists.
      if (
        account.type !== 'standard' &&
        account.type !== 'watch' &&
        account.type !== 'rekeyed' &&
        account.type !== 'falcon'
      ) {
        throw new Error('This account type does not have a recovery phrase');
      }

      // A post-quantum record carries no stored phrase: it is always derived
      // from the 32 bytes in its slot.
      if (account.type === AccountType.FALCON) {
        return await this.phraseFromStoredKey(account);
      }

      const standardAccount =
        account as import('@/types/wallet').StandardAccountMetadata;

      const storedMnemonic = standardAccount.mnemonic?.trim();
      if (account.type !== 'rekeyed' && storedMnemonic) {
        return storedMnemonic;
      }

      // Never show a phrase for a key that isn't this account's own.
      return await this.phraseFromStoredKey(account);
    } catch (error) {
      throw new Error(
        `Failed to retrieve recovery phrase: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }
}
