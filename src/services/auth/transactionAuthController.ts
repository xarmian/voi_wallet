import { ReviewEndedError } from './ReviewEndedError';
import { useState } from 'react';
import algosdk from 'algosdk';
import {
  UnifiedTransactionSigner,
  UnifiedTransactionRequest,
  UnifiedSigningCallbacks,
  UnifiedSigningResult,
  signsSequentially,
} from '@/services/transactions/unifiedSigner';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { unlockVaultWithBiometrics } from '@/services/secure/biometricUnlock';
import {
  reviewGrant,
  walletConnectReviewDigest,
} from '@/services/auth/reviewGrant';
import {
  FLOW_LAPSE_TITLE,
  FLOW_STOPPED_BEFORE_SIGNED_MESSAGE,
  FLOW_WITHHELD_BEFORE_SEND_MESSAGE,
  flowLapsedSince,
  lapseEpoch,
  subscribeFlowLapse,
} from '@/services/auth/flowLapse';
import { AppLockSignal } from '@/services/secure/appLockState';
import { clearSessionSecurity } from '@/services/secure/sessionTeardown';
import { isSoftwareAuthError } from '@/services/secure/authErrors';
import { isUserRejection } from '@/services/auth/userRejection';
import { isNetworkFeeRaised } from '@/services/transactions/reviewedFee';
import { LedgerSigningInfo, WalletAccount, AccountType } from '@/types/wallet';
import {
  ledgerTransportService,
  LedgerDeviceInfo,
  type DiscoveryRelease,
} from '@/services/ledger/transport';
import {
  ledgerAlgorandService,
  LedgerAlgorandService,
} from '@/services/ledger/algorand';
import * as LocalAuthentication from 'expo-local-authentication';
import {
  RemoteSignerRequest,
  RemoteSignerResponse,
} from '@/types/remoteSigner';
import { RemoteSignerService } from '@/services/remoteSigner';
import { MultiAccountWalletService } from '@/services/wallet';
import { verifyRemoteSignerResponse } from '@/utils/signatureVerification';
import { NetworkId, TransactionRejectedError } from '@/types/network';
import {
  assertActiveNetwork,
  RequestNetworkMissingError,
  requireRequestNetwork,
} from '@/services/network/activeNetwork';
import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import { getRekeyStateStrict } from '@/store/walletStore';
import { errorKind, redactError } from '@/utils/logRedaction';

export const SIGNED_THEN_LAPSED_BATCH_MESSAGE =
  'Your approval ended after signing finished, so the signed result was not returned to the dApp. This wallet did not send anything. Check the dApp, then try again there if you still need it.';
const SIGNED_THEN_LAPSED_NON_BATCH_MESSAGE =
  "Your approval ended after signing finished, and this wallet can't tell whether the transaction was sent. Check your account or the dApp before you try again.";

export { ReviewEndedError } from './ReviewEndedError';

class WalletSecuritySettingsError extends ReviewEndedError {}

/**
 * Authentication states for transaction signing
 */
export type TransactionAuthState =
  'idle' | 'authenticating' | 'signing' | 'processing' | 'completed' | 'error';

/**
 * Ledger status during signing flow
 */
export type LedgerSigningStatus =
  | 'idle'
  | 'searching'
  | 'connecting'
  | 'app_required'
  | 'device_locked'
  | 'ready'
  | 'waiting_confirmation'
  | 'error';

/**
 * Remote signer status during QR signing flow
 */
export type RemoteSignerStatus =
  | 'idle'
  | 'displaying_request' // Showing QR code for signer to scan
  | 'waiting_signature' // Waiting for user to scan signed response
  | 'processing_response' // Processing the scanned response
  | 'error';

/**
 * Progress information during signing
 */
export interface SigningProgress {
  currentStep: number;
  totalSteps: number;
  message?: string;
}

/**
 * Authentication controller state
 */
export interface TransactionAuthState_Interface {
  // Overall state
  state: TransactionAuthState;
  error: Error | null;

  // Authentication
  requiresPin: boolean;
  requiresBiometric: boolean;
  biometricAvailable: boolean;
  pinAttempts: number;
  maxPinAttempts: number;
  isLocked: boolean;
  /** The last PIN entered could not be checked. Not an attempt. */
  pinUnreadable: boolean;

  // Ledger-specific
  isLedgerFlow: boolean;
  ledgerStatus: LedgerSigningStatus;
  ledgerDevice: LedgerDeviceInfo | null;
  ledgerError: string | null;

  // Remote signer-specific (QR-based air-gapped signing)
  isRemoteSignerFlow: boolean;
  remoteSignerStatus: RemoteSignerStatus;
  remoteSignerRequest: RemoteSignerRequest | null;
  remoteSignerError: string | null;

  // Progress tracking
  signingProgress: SigningProgress | null;

  // Result
  result: UnifiedSigningResult | null;
}

/** What one Ledger flow started: its connects' signal and discovery holds. */
interface LedgerFlowScope {
  abort: AbortController;
  releases: DiscoveryRelease[];
  // Advanced each time the flow releases its holds, so a hold whose start
  // began before a release is released when it lands.
  releaseEpoch: number;
}

/**
 * Unified Transaction Authentication Controller
 * Manages the complete authentication and signing flow for ALL transaction types
 */
export class TransactionAuthController {
  private startGate: (() => boolean) | null = null;

  public setStartGate(gate: (() => boolean) | null): void {
    this.startGate = gate;
  }

  private canStartAuth(): boolean {
    return this.startGate ? this.startGate() : true;
  }

  private unifiedSigner = UnifiedTransactionSigner.getInstance();
  private stateListeners: ((state: TransactionAuthState_Interface) => void)[] =
    [];
  private currentState: TransactionAuthState_Interface;
  private currentRequest: UnifiedTransactionRequest | null = null;
  private remoteBatchPlan: Awaited<
    ReturnType<UnifiedTransactionSigner['planBatch']>
  > | null = null;
  private ledgerSigningInfo: LedgerSigningInfo | null = null;
  // Tracks the device currently being connected during a Ledger flow; cleared on
  // reset(). Declared so the reset assignment type-checks.
  private connectingDeviceId: string | null = null;
  private connectionTimeout: NodeJS.Timeout | null = null;
  private ledgerCancelRequested: boolean = false;
  private cancelledFlowGeneration: number = 0;
  private activeFlowGeneration: number = 0;
  // WalletConnect batches use this flag for signing completion only; this
  // wallet returns signed bytes to the dApp and never broadcasts that batch.
  private hasSubmittedToNetwork: boolean = false;
  private pendingStartAfterReady: boolean = false;
  private pendingPinForStart: string | undefined;
  private hasStartedSigning: boolean = false;
  private startDeferredByCover = false;
  private ledgerListenersSetup: boolean = false;
  private ledgerListenerUnsubscribes: (() => void)[] = [];
  private ledgerVerificationCache: {
    deviceId: string;
    timestamp: number;
    verified: boolean;
  } | null = null;
  private isSigningInProgress: boolean = false;
  private userExplicitlyRejected: boolean = false;
  private signingAbortController: AbortController | null = null;
  // The current Ledger flow's own scope: every connect the flow starts runs on
  // its signal and every discovery hold it takes is kept in releases, so
  // ending the flow ends those connects and holds and no other caller's.
  private ledgerFlowScope: LedgerFlowScope | null = null;
  private signerRunToken: symbol | null = null;
  private reviewLapseUnsubscribe: (() => void) | null = null;
  private userCancelled = false;
  private deviceVerification: {
    deviceId: string;
    promise: Promise<void>;
  } | null = null;
  private ledgerRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private ledgerRecoveryReason: 'app_required' | 'device_locked' | null = null;
  private lastProgressUpdateTime: number = 0;
  private progressUpdateThrottleMs: number = 300; // Update progress max every 300ms

  constructor() {
    this.currentState = this.getInitialState();
  }

  private getInitialState(): TransactionAuthState_Interface {
    return {
      state: 'idle',
      error: null,
      requiresPin: true,
      requiresBiometric: false,
      biometricAvailable: false,
      pinAttempts: 0,
      maxPinAttempts: 5,
      isLocked: false,
      pinUnreadable: false,
      isLedgerFlow: false,
      ledgerStatus: 'idle',
      ledgerDevice: null,
      ledgerError: null,
      isRemoteSignerFlow: false,
      remoteSignerStatus: 'idle',
      remoteSignerRequest: null,
      remoteSignerError: null,
      signingProgress: null,
      result: null,
    };
  }

  /**
   * Subscribe to state changes
   */
  public subscribe(
    listener: (state: TransactionAuthState_Interface) => void
  ): () => void {
    this.stateListeners.push(listener);
    // Return unsubscribe function
    return () => {
      const index = this.stateListeners.indexOf(listener);
      if (index > -1) {
        this.stateListeners.splice(index, 1);
      }
    };
  }

  /**
   * Get current state
   */
  public getState(): TransactionAuthState_Interface {
    return { ...this.currentState };
  }

  /**
   * Update state and notify listeners
   */
  private updateState(updates: Partial<TransactionAuthState_Interface>): void {
    // Prevent any state changes after user has explicitly rejected (except setting error state for rejection)
    if (
      this.userExplicitlyRejected &&
      updates.state !== 'error' &&
      this.currentState.state === 'error'
    ) {
      if (__DEV__) {
        console.log(
          '🚫 BLOCKING state update - user has rejected transaction:',
          updates
        );
      }
      return;
    }

    const previous = this.currentState;
    const previousLedgerStatus = previous.ledgerStatus;
    const newState = { ...this.currentState, ...updates };
    const nextLedgerStatus = newState.ledgerStatus;

    // Check if state actually changed to avoid redundant updates
    const stateChanged =
      previous.state !== newState.state ||
      previous.ledgerStatus !== newState.ledgerStatus ||
      previous.ledgerError !== newState.ledgerError ||
      previous.error !== newState.error ||
      previous.isLedgerFlow !== newState.isLedgerFlow ||
      previous.isRemoteSignerFlow !== newState.isRemoteSignerFlow ||
      previous.remoteSignerStatus !== newState.remoteSignerStatus ||
      previous.remoteSignerRequest !== newState.remoteSignerRequest ||
      previous.remoteSignerError !== newState.remoteSignerError ||
      previous.pinUnreadable !== newState.pinUnreadable ||
      previous.requiresPin !== newState.requiresPin ||
      previous.requiresBiometric !== newState.requiresBiometric ||
      previous.biometricAvailable !== newState.biometricAvailable ||
      previous.result !== newState.result ||
      previous.signingProgress !== newState.signingProgress;

    if (!stateChanged) {
      return;
    }

    this.currentState = newState;
    if (__DEV__) {
      try {
        console.log('TransactionAuthController.updateState', {
          from: { state: previous.state, ledgerStatus: previous.ledgerStatus },
          to: {
            state: this.currentState.state,
            ledgerStatus: this.currentState.ledgerStatus,
          },
          error: (updates as any)?.error?.message ?? null,
          ledgerError: updates.ledgerError ?? null,
        });
      } catch {}
    }

    if (previousLedgerStatus !== nextLedgerStatus) {
      this.handleLedgerStatusChange(nextLedgerStatus);
    }

    for (const listener of Array.from(this.stateListeners)) {
      try {
        listener(this.currentState);
      } catch (error) {
        console.warn(
          '[TransactionAuthController] listener failed',
          errorKind(error)
        );
      }
    }
  }

  private handleLedgerStatusChange(status: LedgerSigningStatus): void {
    if (!this.currentState.isLedgerFlow) {
      this.cancelLedgerAutoRecovery();
      return;
    }

    if (status === 'app_required' || status === 'device_locked') {
      this.scheduleLedgerAutoRecovery(status);
    } else {
      this.cancelLedgerAutoRecovery();
    }
  }

  /**
   * Check if enough time has passed to allow a progress update (throttling)
   */
  private shouldUpdateProgress(currentIndex: number, total: number): boolean {
    const now = Date.now();
    const timeSinceLastUpdate = now - this.lastProgressUpdateTime;

    // Always update for first and last transaction
    if (currentIndex === 1 || currentIndex === total) {
      return true;
    }

    // Update every 3 transactions regardless of time
    if (currentIndex % 3 === 0) {
      return true;
    }

    // Or update if enough time has passed
    if (timeSinceLastUpdate >= this.progressUpdateThrottleMs) {
      return true;
    }

    return false;
  }

  private scheduleLedgerAutoRecovery(
    status: 'app_required' | 'device_locked'
  ): void {
    if (this.reviewFlowEnded) return;
    if (this.ledgerCancelRequested || this.userExplicitlyRejected) {
      return;
    }

    this.ledgerRecoveryReason = status;

    if (this.ledgerRecoveryTimer) {
      return;
    }

    const delay = status === 'device_locked' ? 1000 : 1500;
    this.ledgerRecoveryTimer = setTimeout(() => {
      this.runLedgerAutoRecovery().catch((error) => {
        if (__DEV__) {
          console.log('Ledger auto recovery loop error:', error);
        }
      });
    }, delay);
  }

  private cancelLedgerAutoRecovery(): void {
    if (this.ledgerRecoveryTimer) {
      clearTimeout(this.ledgerRecoveryTimer);
      this.ledgerRecoveryTimer = null;
    }
    this.ledgerRecoveryReason = null;
  }

  private async runLedgerAutoRecovery(): Promise<void> {
    if (this.reviewFlowEnded) return;
    this.ledgerRecoveryTimer = null;
    const reason = this.ledgerRecoveryReason;

    if (!reason) {
      return;
    }

    if (
      !this.currentState.isLedgerFlow ||
      this.ledgerCancelRequested ||
      this.userExplicitlyRejected ||
      this.activeFlowGeneration !== this.cancelledFlowGeneration
    ) {
      this.cancelLedgerAutoRecovery();
      return;
    }

    // The flow this check runs for; a cancel or reset during the verification
    // makes it stale.
    const generation = this.cancelledFlowGeneration;

    const device = this.currentState.ledgerDevice;
    if (!device) {
      this.scheduleLedgerAutoRecovery(reason);
      return;
    }

    try {
      await this.verifyLedgerDeviceReady(device, { skipIfSigning: true });
      if (generation !== this.cancelledFlowGeneration) return;
      this.updateState({
        ledgerStatus: 'ready',
        ledgerError: null,
      });
      this.releaseFlowDiscovery();
      await this.maybeStartSigningIfReady();
    } catch (error) {
      if (generation !== this.cancelledFlowGeneration) return;
      const errorMessage = this.sanitizeLedgerError(error);
      const lower = errorMessage.toLowerCase();

      if (
        lower.includes('device_locked') ||
        lower.includes('locked') ||
        lower.includes('pin') ||
        lower.includes('security status') ||
        lower.includes('0x5515')
      ) {
        if (
          this.currentState.ledgerStatus !== 'device_locked' ||
          this.currentState.ledgerError !==
            'Please unlock your Ledger device and try again'
        ) {
          this.updateState({
            state: 'authenticating',
            ledgerStatus: 'device_locked',
            ledgerError: 'Please unlock your Ledger device and try again',
          });
        }
        this.scheduleLedgerAutoRecovery('device_locked');
        return;
      }

      if (
        lower.includes('app_required') ||
        lower.includes('not ready') ||
        lower.includes('app') ||
        lower.includes('bolos') ||
        lower.includes('dashboard')
      ) {
        if (
          this.currentState.ledgerStatus !== 'app_required' ||
          this.currentState.ledgerError !==
            'Please open the Algorand app on your Ledger device'
        ) {
          this.updateState({
            state: 'authenticating',
            ledgerStatus: 'app_required',
            ledgerError: 'Please open the Algorand app on your Ledger device',
          });
        }
        this.scheduleLedgerAutoRecovery('app_required');
        return;
      }

      if (
        lower.includes('communication_error') ||
        lower.includes('not connected')
      ) {
        this.updateState({
          state: 'authenticating',
          ledgerStatus: 'connecting',
          ledgerError: errorMessage,
        });
        this.cancelLedgerAutoRecovery();
        return;
      }

      if (__DEV__) {
        console.log(
          'Ledger auto recovery encountered unexpected error:',
          errorMessage
        );
      }
      this.scheduleLedgerAutoRecovery(reason);
    }
  }

  /**
   * A signing outcome is a user rejection only by type, code or an exact known
   * message (see isUserRejection). A build or custody error that merely
   * contains rejection words is not a user rejection.
   */
  private isUserRejectedOutcome(error: unknown): boolean {
    return isUserRejection(error);
  }

  /**
   * Initialize signing flow for a transaction
   */
  public async initializeSigningFlow(
    request: UnifiedTransactionRequest
  ): Promise<void> {
    this.unsubscribeReviewLapse();
    this.cancelledFlowGeneration += 1; // invalidate any previous async callbacks
    this.signingAbortController?.abort();
    this.endLedgerFlowScope(); // end the previous flow's connects
    if (
      this.currentRequest?.reviewGrantKey !== request.reviewGrantKey ||
      !request.reviewGrantKey
    )
      this.endReviewCapability();
    this.reviewFlowEnded = false;
    this.userCancelled = false;
    this.reviewAuthorized = false;
    this.reviewSigningStarted = false;
    this.signerEnteredForRequest = false;
    this.signatureReceivedForRequest = false;
    this.currentRequest = request;
    this.remoteBatchPlan = null;
    this.activeFlowGeneration = this.cancelledFlowGeneration;
    const generation = this.cancelledFlowGeneration;
    this.hasSubmittedToNetwork = false;
    this.pendingStartAfterReady = false;
    this.pendingPinForStart = undefined;
    this.hasStartedSigning = false;
    this.startDeferredByCover = false;
    this.isSigningInProgress = false;
    this.ledgerCancelRequested = false; // Reset cancel flag for new flow
    this.ledgerVerificationCache = null; // Clear cache on new flow
    this.userExplicitlyRejected = false; // Reset rejection flag for new flow
    this.signingAbortController = null; // Clear any previous abort controller
    this.deviceVerification = null;
    this.cancelLedgerAutoRecovery();
    // Reset to a clean state first, but stay in 'idle' until we determine auth requirements
    this.updateState({
      state: 'idle',
      error: null,
      pinAttempts: 0,
      isLocked: false,
      pinUnreadable: false,
      signingProgress: null,
      result: null,
      // Reset flow-specific flags
      isLedgerFlow: false,
      isRemoteSignerFlow: false,
      remoteSignerStatus: 'idle',
      remoteSignerRequest: null,
      remoteSignerError: null,
    });

    try {
      // A request for a network that isn't active never reaches authentication.
      requireRequestNetwork(this.getRequestNetworkId());
      // Determine authentication requirements BEFORE transitioning to authenticating state
      // This ensures the correct flow flags are set before the UI renders
      await this.determineAuthRequirements(request.account);
      if (generation !== this.cancelledFlowGeneration) return;

      // Now transition to authenticating state with correct flow flags already set
      this.updateState({
        state: 'authenticating',
      });

      // Setup Ledger flow if needed
      if (this.currentState.isLedgerFlow) {
        await this.initializeLedgerFlow();
      }

      // Remote signers authorize on their own device; end local review permission
      // before creating the QR flow.
      if (this.currentState.isRemoteSignerFlow) {
        if (
          request.reviewGrantKey &&
          reviewGrant.isLockedSitting(request.reviewGrantKey)
        ) {
          this.settleReviewCapability();
          this.updateState({
            state: 'error',
            error: new ReviewEndedError(
              'This account signs on another device, so your wallet needs to be fully unlocked. Unlock your wallet, then start the request again.',
              'Approval ended'
            ),
          });
          return;
        }
        this.endReviewCapability();
        await this.initializeRemoteSignerFlow();
      }
    } catch (error) {
      if (generation !== this.cancelledFlowGeneration) return;
      const errorObj =
        error instanceof Error ? error : new Error(String(error));
      this.settleReviewCapability();
      this.updateState({
        state: 'error',
        error: errorObj,
      });
    }
  }

  /**
   * The network the request names, or null when it names none. There is no
   * fallback to the active network: a request without one is refused
   * (requireRequestNetwork), so the network check can never pass by default.
   */
  private getRequestNetworkId(): NetworkId | null {
    const request = this.currentRequest;
    return (
      request?.walletConnectParams?.sessionBinding?.networkId ??
      request?.transferParams?.networkId ??
      request?.rekeyParams?.networkId ??
      request?.keyregParams?.networkId ??
      request?.applParams?.networkId ??
      request?.networkId ??
      null
    );
  }

  /** The request's network; throws RequestNetworkMissingError if it has none. */
  private requestNetworkId(): NetworkId {
    const id = this.getRequestNetworkId();
    if (!id) throw new RequestNetworkMissingError();
    return id;
  }

  /**
   * Determine what type of authentication is required
   */
  private async determineAuthRequirements(
    account: Pick<WalletAccount, 'address' | 'type'>
  ): Promise<void> {
    try {
      // Check if biometric authentication is available and enabled
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();
      const biometricAvailable = hasHardware && isEnrolled;

      const signingInfo = await SecureKeyManager.getSigningInfo(
        account.address,
        this.requestNetworkId()
      );
      const allAccounts = await MultiAccountWalletService.getAllAccounts();
      const isRemoteSigner = allAccounts.some(
        (acc) =>
          acc.address === signingInfo.signingAddress &&
          acc.type === AccountType.REMOTE_SIGNER
      );

      if (isRemoteSigner) {
        this.updateState({
          requiresPin: false, // Remote signer handles its own auth
          requiresBiometric: false,
          biometricAvailable,
          isLedgerFlow: false,
          isRemoteSignerFlow: true,
          remoteSignerStatus: 'idle',
        });
        return;
      }

      // Check if this is a Ledger signing flow
      let isLedgerFlow = false;
      let ledgerInfo: LedgerSigningInfo | null = null;

      try {
        // Try to get Ledger signing info
        if (signingInfo.signingAccountId) {
          ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
            signingInfo.signingAccountId,
            { lookupByAddress: false }
          );
        }

        if (!ledgerInfo && signingInfo.signingAddress) {
          ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
            signingInfo.signingAddress
          );
        }

        if (!ledgerInfo) {
          ledgerInfo = await SecureKeyManager.getLedgerSigningInfo(
            account.address
          );
        }

        if (ledgerInfo) {
          isLedgerFlow = true;
          this.ledgerSigningInfo = ledgerInfo;
        }
      } catch {
        // Ledger info not available, continue with regular flow
      }

      // Every software-signing flow through this controller (WalletConnect review,
      // in-app send, swap, claim) requires PIN setup; Ledger and remote signers are exempt.
      // AuthContext's boot routing sends hasKeyBearingAccount && !hasPin to PIN-setup
      // resume or recovery, locked and unauthenticated, never Main, so a key that
      // exists at boot does not reach this check without a PIN. A software key can
      // still be added in a running session while no PIN exists (a backup holding
      // only keyless accounts restored and the app closed before PIN setup, then an
      // account added from Settings, which does not route through SecuritySetup);
      // the refusal fails safe there and the user is not told how to finish setup.
      const hasPin = isLedgerFlow
        ? await AccountSecureStorage.hasPin()
        : await this.requireSoftwarePin();

      // Biometric-to-sign for a SOFTWARE key is only viable when the IN-APP
      // biometric-unlock feature is enabled — that feature stores the convenience
      // secret that unwraps the key without the PIN (DOC-137 §3.3). OS-level
      // enrollment (`biometricAvailable`) is necessary but NOT sufficient: firing
      // Face ID without that stored secret makes getPrivateKey(pin=undefined)
      // throw "PIN required", which then fails 3× and mislabels a software wallet
      // with "unlock your Ledger" (the PR6.1 regression). So a user with Face ID
      // enrolled but the in-app feature OFF must go STRAIGHT to PIN.
      //
      // A LEDGER flow keeps OS-level biometric as a pure UI gate — the signing key
      // lives on the device, so there is no in-app secret to require; leaving that
      // path unchanged avoids any Ledger UX regression.
      let biometricUnlockEnabled = false;
      try {
        biometricUnlockEnabled =
          await AccountSecureStorage.isBiometricEnabled();
      } catch {
        biometricUnlockEnabled = false;
      }
      const canUseBiometric = isLedgerFlow
        ? biometricAvailable
        : biometricAvailable && biometricUnlockEnabled;

      this.updateState({
        requiresPin: hasPin,
        requiresBiometric: canUseBiometric && hasPin, // convenience gate; PIN is always the fallback
        biometricAvailable: canUseBiometric,
        isLedgerFlow,
        isRemoteSignerFlow: false,
        ledgerDevice: isLedgerFlow ? this.getCurrentLedgerDevice() : null,
        ledgerStatus: isLedgerFlow ? 'idle' : 'idle', // Start as idle, will be set to searching when signing starts
      });
    } catch (error) {
      if (error instanceof WalletSecuritySettingsError) throw error;
      throw new Error(
        `Failed to determine auth requirements: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  private async requireSoftwarePin(): Promise<true> {
    let hasPin: boolean;
    try {
      hasPin = await AccountSecureStorage.hasPin();
    } catch {
      throw new WalletSecuritySettingsError(
        "Couldn't read your wallet security settings. Try again."
      );
    }
    if (hasPin !== true) {
      throw new WalletSecuritySettingsError(
        'Wallet setup is not finished. Finish setup, then try the request again.'
      );
    }
    return true;
  }

  /** No ambient-network fallback is allowed for a scoped signing permission. */
  private getReviewDigest(): string | null {
    const request = this.currentRequest;
    const params = request?.walletConnectParams;
    if (!params) return null;
    return walletConnectReviewDigest({
      requestNetworkId: request?.networkId,
      sessionBindingNetworkId: params.sessionBinding?.networkId,
      transactions: params.transactions,
      reviewedSigners: params.reviewedSigners,
    });
  }

  /** The current Ledger flow's scope, created on first use. */
  private ledgerScope(): LedgerFlowScope {
    if (!this.ledgerFlowScope) {
      this.ledgerFlowScope = {
        abort: new AbortController(),
        releases: [],
        releaseEpoch: 0,
      };
    }
    return this.ledgerFlowScope;
  }

  /**
   * Hold BLE and USB discovery for the current flow. A hold that lands after
   * its flow's scope ended, or after the flow released its holds, is released
   * at once.
   */
  private async acquireFlowDiscovery(): Promise<void> {
    const scope = this.ledgerScope();
    const epoch = scope.releaseEpoch;
    const release = await ledgerTransportService.startDiscovery({
      ble: true,
      usb: true,
    });
    if (this.ledgerFlowScope === scope && scope.releaseEpoch === epoch) {
      scope.releases.push(release);
    } else {
      release();
    }
  }

  /** Release the current flow's discovery holds, leaving its connects. */
  private releaseFlowDiscovery(): void {
    if (this.ledgerFlowScope) this.releaseScopeDiscovery(this.ledgerFlowScope);
  }

  /** Release every hold a scope keeps; one that throws does not stop the rest. */
  private releaseScopeDiscovery(scope: LedgerFlowScope): void {
    scope.releaseEpoch += 1;
    for (const release of scope.releases.splice(0)) {
      try {
        release();
      } catch (releaseError) {
        if (__DEV__) {
          console.warn(
            'Failed to release Ledger discovery',
            redactError(releaseError)
          );
        }
      }
    }
  }

  /**
   * End the current Ledger flow's scope: abort the connects it started, then
   * release the discovery it holds.
   */
  private endLedgerFlowScope(): void {
    const scope = this.ledgerFlowScope;
    if (!scope) return;
    this.ledgerFlowScope = null;
    scope.abort.abort();
    this.releaseScopeDiscovery(scope);
  }

  /**
   * Initialize Ledger flow
   */
  private async initializeLedgerFlow(): Promise<void> {
    if (this.reviewFlowEnded) return;
    // All signed (and sent, outside a batch): the device is not needed.
    if (this.hasSubmittedToNetwork) return;
    if (!this.ledgerSigningInfo) return;

    // The flow this run belongs to. cancel() and resetAfterDismiss() both
    // advance cancelledFlowGeneration, so a mismatch after an await means the
    // flow was cancelled meanwhile, even if a reset has since cleared
    // ledgerCancelRequested.
    const generation = this.cancelledFlowGeneration;
    // Connects this run starts end when the flow does.
    const { signal } = this.ledgerScope().abort;

    // Always start with searching - don't assume device is ready
    this.updateState({ ledgerStatus: 'searching' });
    this.ledgerCancelRequested = false;

    // Proactively start discovery for both BLE and USB so WalletConnect can pick up devices turning on later
    try {
      await this.acquireFlowDiscovery();
    } catch {}
    // A cancel or cleanup() during discovery ended this flow. Register no
    // listeners or timeout for it: cleanup()'s teardown has already run, so
    // nothing would remove them.
    if (generation !== this.cancelledFlowGeneration) return;

    try {
      // Listen for device connection events first
      this.setupLedgerEventListeners();

      // Start connection timeout
      this.startLedgerConnectionTimeout();

      // Check if Ledger device is actually connected AND responsive
      const persistedDevice = this.getCurrentLedgerDevice();
      const connectedDevice =
        persistedDevice && persistedDevice.connected
          ? persistedDevice
          : (() => {
              const active = ledgerTransportService.getConnectedDevice();
              if (active && active.id === this.ledgerSigningInfo!.deviceId) {
                return active;
              }
              return null;
            })();
      let isDeviceReady = false;
      let readinessError: unknown;

      if (connectedDevice && connectedDevice.connected) {
        // Device appears connected, but verify it's actually responsive
        try {
          // Try to verify the device is actually on and has the Algorand app available
          // This will throw if device is off or app isn't open
          await this.verifyLedgerDeviceReady(connectedDevice, {
            skipIfSigning: true,
          });
          isDeviceReady = true;
        } catch (verifyError) {
          if (this.reviewFlowEnded) return;
          // A connection event may have started signing during verification.
          if (this.hasStartedSigning || this.isSigningInProgress) return;
          if (__DEV__) {
            console.log('Device connected but not responsive:', verifyError);
          }
          readinessError = verifyError;
        }
      }

      if (
        this.ledgerCancelRequested ||
        generation !== this.cancelledFlowGeneration
      ) {
        return; // aborted
      }
      if (isDeviceReady && connectedDevice) {
        this.updateState({
          ledgerDevice: connectedDevice,
          ledgerStatus: 'ready',
        });
        // Stop active discovery once ready
        this.releaseFlowDiscovery();
        await this.maybeStartSigningIfReady();
      } else {
        // Try to find and connect to the device
        const devices = ledgerTransportService.getDevices();
        const targetDevice = devices.find(
          (d) => d.id === this.ledgerSigningInfo!.deviceId
        );

        if (
          this.ledgerCancelRequested ||
          generation !== this.cancelledFlowGeneration
        ) {
          return; // aborted
        }
        if (targetDevice) {
          this.updateState({
            ledgerDevice: targetDevice,
            ledgerStatus: 'connecting',
          });

          const needsConnection = !targetDevice.connected;
          if (needsConnection || readinessError !== undefined) {
            try {
              if (!needsConnection) throw readinessError;
              await ledgerTransportService.connect(targetDevice.id, {
                transportType: targetDevice.type,
                signal,
              });
              if (
                this.ledgerCancelRequested ||
                generation !== this.cancelledFlowGeneration
              ) {
                return; // aborted after connect
              }
              // After connecting, verify it's ready using the freshly connected device
              const connectedNow = ledgerTransportService.getConnectedDevice();
              if (!connectedNow) {
                throw new Error('Device not connected');
              }
              await this.verifyLedgerDeviceReady(connectedNow, {
                skipIfSigning: true,
              });
              if (generation !== this.cancelledFlowGeneration) {
                return; // aborted during verification
              }
              this.updateState({ ledgerStatus: 'ready' });
              this.releaseFlowDiscovery();
              await this.maybeStartSigningIfReady();
            } catch (connectError) {
              if (
                this.ledgerCancelRequested ||
                generation !== this.cancelledFlowGeneration
              ) {
                return; // aborted
              }
              const errorMessage = this.sanitizeLedgerError(connectError);
              const lower = errorMessage.toLowerCase();

              // Handle specific error types from device verification
              if (
                lower.includes('device_locked') ||
                lower.includes('locked') ||
                lower.includes('pin') ||
                lower.includes('security status') ||
                lower.includes('0x5515')
              ) {
                this.updateState({
                  state: 'authenticating',
                  ledgerStatus: 'device_locked',
                  ledgerError: 'Please unlock your Ledger device and try again',
                });
                return;
              }

              if (
                lower.includes('app_required') ||
                lower.includes('not ready') ||
                lower.includes('app') ||
                lower.includes('bolos') ||
                lower.includes('dashboard')
              ) {
                this.updateState({
                  state: 'authenticating',
                  ledgerStatus: 'app_required',
                  ledgerError:
                    'Please open the Algorand app on your Ledger device',
                });
                return;
              }

              if (
                lower.includes('communication_error') ||
                lower.includes('not connected')
              ) {
                this.updateState({
                  state: 'authenticating',
                  ledgerStatus: 'connecting',
                  ledgerError: errorMessage,
                });
                return;
              }
              if (__DEV__) {
                console.error('Ledger connection failed:', errorMessage);
              }
              if (lower.includes('suppressed')) {
                this.updateState({
                  state: 'authenticating',
                  ledgerStatus: 'connecting',
                  ledgerError: 'Waiting before retrying connection...',
                });
                return;
              }
              if (needsConnection && lower.includes('cancel')) {
                // Do not enter error state on cancel; revert to authenticating so retry works
                this.updateState({
                  state: 'authenticating',
                  // Immediately attempt to reconnect again
                  ledgerStatus: 'connecting',
                  ledgerError: null,
                });
                // Kick another connect attempt to keep trying
                try {
                  if (generation !== this.cancelledFlowGeneration) {
                    return; // aborted
                  }
                  await ledgerTransportService.connect(targetDevice.id, {
                    transportType: targetDevice.type,
                    signal,
                  });
                  if (generation !== this.cancelledFlowGeneration) {
                    return; // aborted during the retry connect
                  }
                  const connectedNow =
                    ledgerTransportService.getConnectedDevice();
                  if (connectedNow) {
                    await this.verifyLedgerDeviceReady(connectedNow, {
                      skipIfSigning: true,
                    });
                    if (generation !== this.cancelledFlowGeneration) {
                      return; // aborted during verification
                    }
                    this.updateState({ ledgerStatus: 'ready' });
                    await this.maybeStartSigningIfReady();
                  }
                } catch {}
                return;
              } else {
                // During pre-submit, never show hard error; keep trying
                this.updateState({
                  state: 'authenticating',
                  ledgerStatus: 'connecting',
                  ledgerError: errorMessage,
                });
              }
            }
          }
        } else {
          // Keep searching; do not show error while waiting
          this.updateState({
            state: 'authenticating',
            ledgerStatus: 'searching',
            ledgerError:
              'Ledger device not found. Please ensure it is connected and unlocked.',
          });
        }
      }
    } catch (error) {
      if (generation !== this.cancelledFlowGeneration) {
        return; // aborted
      }
      const message = this.sanitizeLedgerError(error);
      if (message.toLowerCase().includes('cancel')) {
        // Return to authenticating on cancel
        this.updateState({
          state: 'authenticating',
          ledgerStatus: 'searching',
          ledgerError: null,
        });
      } else {
        // Keep trying; avoid error while waiting
        this.updateState({
          state: 'authenticating',
          ledgerStatus: 'connecting',
          ledgerError: message,
        });
      }
    }
  }

  /**
   * Verify that a Ledger device is actually ready to sign
   */
  private async verifyLedgerDeviceReady(
    device: LedgerDeviceInfo,
    options: { skipIfSigning?: boolean } = {}
  ): Promise<void> {
    if (__DEV__) {
      console.log('🔍 verifyLedgerDeviceReady:', {
        deviceId: device.id,
        skipIfSigning: options.skipIfSigning,
        isSigningInProgress: this.isSigningInProgress,
        shouldSkip: options.skipIfSigning && this.isSigningInProgress,
      });
    }

    // Avoid race conditions by skipping verification during active signing
    if (options.skipIfSigning && this.isSigningInProgress) {
      if (__DEV__) {
        console.log('✅ SKIPPING verification - signing in progress');
      }
      return;
    }

    // Also skip if user has explicitly rejected to avoid confusion
    if (this.userExplicitlyRejected) {
      if (__DEV__) {
        console.log('✅ SKIPPING verification - user has rejected transaction');
      }
      return;
    }

    // Skip if the current flow has been cancelled to prevent late callbacks
    if (this.activeFlowGeneration !== this.cancelledFlowGeneration) {
      if (__DEV__) {
        console.log('✅ SKIPPING verification - flow has been cancelled');
      }
      return;
    }

    const running = this.deviceVerification;
    if (running) {
      if (running.deviceId === device.id) return running.promise;

      // Wait for the transport, then check this device independently.
      const generation = this.cancelledFlowGeneration;
      await running.promise.catch(() => {});
      if (generation !== this.cancelledFlowGeneration) return;
      return this.verifyLedgerDeviceReady(device, options);
    }

    // Check cache first to avoid redundant verification calls
    const now = Date.now();
    const cacheValid =
      this.ledgerVerificationCache &&
      this.ledgerVerificationCache.deviceId === device.id &&
      now - this.ledgerVerificationCache.timestamp < 5000 && // Reduced to 5 second cache
      this.ledgerVerificationCache.verified;

    if (cacheValid) {
      if (__DEV__) {
        console.log('Using cached device verification result');
      }
      return;
    }

    const check = {
      deviceId: device.id,
      promise: this.checkLedgerDevice(device, now),
    };
    this.deviceVerification = check;
    try {
      await check.promise;
    } finally {
      if (this.deviceVerification === check) this.deviceVerification = null;
    }
  }

  private async checkLedgerDevice(
    device: LedgerDeviceInfo,
    now: number
  ): Promise<void> {
    const generation = this.cancelledFlowGeneration;
    try {
      if (!device.connected) {
        throw new Error('Device not connected');
      }

      // Use the ledger service to check signing status

      // Check if signing is in progress at the Ledger service level to prevent race conditions
      if (LedgerAlgorandService.isCurrentlySigningTransaction()) {
        if (__DEV__) {
          console.log(
            '✅ SKIPPING device verification - Ledger service is signing transaction'
          );
        }
        return;
      }

      // Try to verify the app - this will throw specific errors for different states
      await ledgerAlgorandService.verifyApp({ requireAppOpen: true });
      if (generation !== this.cancelledFlowGeneration) return;

      // Cache successful verification
      this.ledgerVerificationCache = {
        deviceId: device.id,
        timestamp: now,
        verified: true,
      };

      if (__DEV__) {
        console.log('Ledger device verified and ready for signing');
      }
    } catch (error) {
      if (__DEV__) {
        console.log('🚨 Ledger device verification failed during signing!', {
          error: error,
          isSigningInProgress: this.isSigningInProgress,
          currentState: this.currentState.state,
          stack: new Error().stack?.split('\n').slice(1, 6),
        });
      }

      // Clear cache on error
      if (generation === this.cancelledFlowGeneration) {
        this.ledgerVerificationCache = null;
      }

      // Check for specific error types to provide better state management
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const lowerMessage = errorMessage.toLowerCase();

      if (
        lowerMessage.includes('locked') ||
        lowerMessage.includes('pin') ||
        lowerMessage.includes('0x5515')
      ) {
        throw new Error('DEVICE_LOCKED');
      }

      if (
        lowerMessage.includes('app') ||
        lowerMessage.includes('not open') ||
        lowerMessage.includes('bolos') ||
        lowerMessage.includes('dashboard')
      ) {
        throw new Error('APP_REQUIRED');
      }

      if (
        lowerMessage.includes('not connected') ||
        lowerMessage.includes('communication') ||
        lowerMessage.includes('race')
      ) {
        throw new Error('COMMUNICATION_ERROR');
      }

      // Generic error
      throw new Error(`Device is not ready: ${errorMessage}`);
    }
  }

  /**
   * Setup Ledger event listeners
   */
  private setupLedgerEventListeners(): void {
    if (this.ledgerListenersSetup) return;
    this.ledgerListenersSetup = true;
    const onConnected = async (device: LedgerDeviceInfo) => {
      // All signed (and sent, outside a batch): the device is not needed.
      if (this.hasSubmittedToNetwork) return;
      if (this.reviewFlowEnded) return;
      if (
        device.id !== this.ledgerSigningInfo?.deviceId ||
        this.activeFlowGeneration !== this.cancelledFlowGeneration ||
        this.userExplicitlyRejected
      ) {
        return;
      }
      this.clearLedgerConnectionTimeout();
      // The flow this event is handled for; a cancel or reset during the
      // verification makes it stale.
      const generation = this.cancelledFlowGeneration;
      // Verify actual readiness before advertising 'ready' to UI
      try {
        const connectedNow = ledgerTransportService.getConnectedDevice();
        if (!connectedNow) throw new Error('Device not connected');
        await this.verifyLedgerDeviceReady(connectedNow, {
          skipIfSigning: true,
        });
        if (generation !== this.cancelledFlowGeneration) return;
        this.updateState({
          ledgerDevice: connectedNow,
          ledgerStatus: 'ready',
          ledgerError: null,
        });
        await this.maybeStartSigningIfReady();
      } catch (err) {
        if (generation !== this.cancelledFlowGeneration) return;
        const errorMessage = this.sanitizeLedgerError(err);
        const lower = errorMessage.toLowerCase();

        if (
          lower.includes('device_locked') ||
          lower.includes('locked') ||
          lower.includes('pin') ||
          lower.includes('security status') ||
          lower.includes('0x5515')
        ) {
          this.updateState({
            ledgerDevice: device,
            ledgerStatus: 'device_locked',
            ledgerError: 'Please unlock your Ledger device and try again',
          });
        } else if (
          lower.includes('app_required') ||
          lower.includes('not ready') ||
          lower.includes('app') ||
          lower.includes('bolos') ||
          lower.includes('dashboard')
        ) {
          this.updateState({
            ledgerDevice: device,
            ledgerStatus: 'app_required',
            ledgerError: 'Please open the Algorand app on your Ledger device',
          });
        } else if (
          lower.includes('communication_error') ||
          lower.includes('not connected')
        ) {
          this.updateState({
            ledgerDevice: device,
            ledgerStatus: 'connecting',
            ledgerError: errorMessage,
          });
        } else {
          this.updateState({
            ledgerDevice: device,
            ledgerStatus: 'error',
            ledgerError: errorMessage,
          });
        }
      }
    };

    const onDisconnected = () => {
      // All signed (and sent, outside a batch): the device is not needed.
      if (this.hasSubmittedToNetwork) return;
      if (!this.currentState.isLedgerFlow) {
        return;
      }
      // During auth/signing before network submit, treat as transient and keep trying
      if (
        (this.currentState.state === 'authenticating' ||
          this.currentState.state === 'signing') &&
        !this.hasSubmittedToNetwork
      ) {
        this.updateState({
          ledgerDevice: null,
          ledgerStatus: 'connecting',
          ledgerError: 'Ledger device disconnected',
        });
        return;
      }
      // Otherwise show error
      this.updateState({
        ledgerDevice: null,
        ledgerStatus: 'error',
        ledgerError: 'Ledger device disconnected',
      });
    };

    const onDeviceDiscovered = async (info: LedgerDeviceInfo) => {
      // All signed (and sent, outside a batch): the device is not needed.
      if (this.hasSubmittedToNetwork) return;
      if (this.reviewFlowEnded) return;
      if (
        !this.currentState.isLedgerFlow ||
        this.userExplicitlyRejected ||
        this.activeFlowGeneration !== this.cancelledFlowGeneration
      )
        return;
      // If we already have a device or we're not authenticating, ignore
      if (
        this.currentState.ledgerDevice ||
        this.currentState.state !== 'authenticating'
      )
        return;

      // If a specific deviceId is known, only react to that one
      if (
        this.ledgerSigningInfo?.deviceId &&
        info.id !== this.ledgerSigningInfo.deviceId
      )
        return;

      // The flow that adopts this device. The listener is registered once per
      // controller and outlives flows, so the flow is captured when the event
      // is handled; a cancel or reset during the connect makes it stale.
      const generation = this.cancelledFlowGeneration;
      const { signal } = this.ledgerScope().abort;

      // Adopt discovered device and attempt connect
      this.updateState({
        ledgerDevice: info,
        ledgerStatus: 'connecting',
        ledgerError: null,
      });
      try {
        await ledgerTransportService.connect(info.id, {
          transportType: info.type,
          signal,
        });
        if (generation !== this.cancelledFlowGeneration) return;
        const connectedNow = ledgerTransportService.getConnectedDevice();
        if (!connectedNow) throw new Error('Device not connected');
        await this.verifyLedgerDeviceReady(connectedNow, {
          skipIfSigning: true,
        });
        if (generation !== this.cancelledFlowGeneration) return;
        this.updateState({ ledgerStatus: 'ready' });
        await this.maybeStartSigningIfReady();
      } catch (err) {
        if (generation !== this.cancelledFlowGeneration) return;
        const errorMessage = this.sanitizeLedgerError(err);
        const msg = errorMessage.toLowerCase();

        if (
          msg.includes('device_locked') ||
          msg.includes('locked') ||
          msg.includes('pin') ||
          msg.includes('security status') ||
          msg.includes('0x5515')
        ) {
          this.updateState({
            ledgerStatus: 'device_locked',
            ledgerError: 'Please unlock your Ledger device and try again',
            state: 'authenticating',
          });
        } else if (
          msg.includes('app_required') ||
          msg.includes('not ready') ||
          msg.includes('app') ||
          msg.includes('bolos') ||
          msg.includes('dashboard')
        ) {
          this.updateState({
            ledgerStatus: 'app_required',
            state: 'authenticating',
            ledgerError: 'Please open the Algorand app on your Ledger device',
          });
        } else if (
          msg.includes('communication_error') ||
          msg.includes('not connected')
        ) {
          this.updateState({
            ledgerStatus: 'connecting',
            state: 'authenticating',
            ledgerError: errorMessage,
          });
        } else if (!msg.includes('cancel')) {
          this.updateState({
            ledgerStatus: 'error',
            state: 'authenticating',
            ledgerError: errorMessage,
          });
        }
      }
    };

    // React to device updates (e.g., after unlocking or opening app)
    const onDeviceUpdated = async (info: LedgerDeviceInfo) => {
      // All signed (and sent, outside a batch): the device is not needed.
      if (this.hasSubmittedToNetwork) return;
      if (this.reviewFlowEnded) return;
      if (
        !this.currentState.isLedgerFlow ||
        this.userExplicitlyRejected ||
        this.activeFlowGeneration !== this.cancelledFlowGeneration
      )
        return;
      if (
        this.ledgerSigningInfo?.deviceId &&
        info.id !== this.ledgerSigningInfo.deviceId
      )
        return;
      if (
        this.currentState.ledgerStatus === 'device_locked' ||
        this.currentState.ledgerStatus === 'app_required' ||
        this.currentState.ledgerStatus === 'error'
      ) {
        // The flow this event is handled for; a cancel or reset during the
        // verification makes it stale.
        const generation = this.cancelledFlowGeneration;
        try {
          const connectedNow = ledgerTransportService.getConnectedDevice();
          if (!connectedNow) return;
          await this.verifyLedgerDeviceReady(connectedNow, {
            skipIfSigning: true,
          });
          if (generation !== this.cancelledFlowGeneration) return;
          this.updateState({ ledgerStatus: 'ready', ledgerError: null });
          await this.maybeStartSigningIfReady();
        } catch {}
      }
    };

    this.ledgerListenerUnsubscribes.push(
      ledgerTransportService.on('connected', onConnected),
      ledgerTransportService.on('disconnected', onDisconnected),
      ledgerTransportService.on('deviceDiscovered', onDeviceDiscovered),
      ledgerTransportService.on('deviceUpdated', onDeviceUpdated)
    );
  }

  private teardownLedgerEventListeners(): void {
    const unsubscribes = this.ledgerListenerUnsubscribes;
    this.ledgerListenerUnsubscribes = [];
    this.ledgerListenersSetup = false;

    for (const unsubscribe of unsubscribes) {
      if (typeof unsubscribe !== 'function') continue;
      try {
        unsubscribe();
      } catch {
        // One failed unsubscribe must not prevent the remaining cleanup.
      }
    }
  }

  /**
   * Get current Ledger device if available (but don't assume it's ready)
   */
  private getCurrentLedgerDevice(): LedgerDeviceInfo | null {
    // Look for known device but don't assume it's connected/ready
    if (this.ledgerSigningInfo) {
      // Check connected device as fallback
      const connectedDevice = ledgerTransportService.getConnectedDevice();
      if (
        connectedDevice &&
        connectedDevice.id === this.ledgerSigningInfo.deviceId
      ) {
        return connectedDevice;
      }

      const devices = ledgerTransportService.getDevices();
      const knownDevice = devices.find(
        (d) => d.id === this.ledgerSigningInfo!.deviceId
      );

      if (knownDevice) {
        return knownDevice;
      }
    }

    return null;
  }

  /**
   * Start Ledger connection timeout
   */
  private startLedgerConnectionTimeout(): void {
    // Disable hard timeout; continuous retry until user cancels
    this.clearLedgerConnectionTimeout();
  }

  /**
   * Clear Ledger connection timeout
   */
  private clearLedgerConnectionTimeout(): void {
    if (this.connectionTimeout) {
      clearTimeout(this.connectionTimeout);
      this.connectionTimeout = null;
    }
  }

  /**
   * Authenticate with PIN
   */
  public async authenticateWithPin(pin: string): Promise<boolean> {
    if (this.currentState.isLocked) {
      throw new Error(
        'Authentication is locked due to too many failed attempts'
      );
    }

    const generation = this.cancelledFlowGeneration;
    this.updateState({ pinUnreadable: false });
    try {
      const check = await AccountSecureStorage.checkPin(pin);
      if (generation !== this.cancelledFlowGeneration) return false;

      if (check === 'unreadable') {
        this.updateState({ pinUnreadable: true });
        return false;
      }
      if (check === 'verified') {
        this.reviewFlowEnded = false;
        // Reset attempts and proceed with signing
        // If ledger flow, wait until device is ready to start signing
        if (
          this.currentState.isLedgerFlow &&
          this.currentState.ledgerStatus !== 'ready'
        ) {
          this.pendingStartAfterReady = true;
          this.pendingPinForStart = pin;
          // Surface app_required/connecting messaging
          await this.ensureLedgerDeviceReady();
          return true;
        }

        this.updateState({
          pinAttempts: 0,
          pinUnreadable: false,
          state: 'signing',
        });
        await this.startSigning(pin);
        return true;
      } else {
        // Increment attempts
        const newAttempts = this.currentState.pinAttempts + 1;
        const isLocked = newAttempts >= this.currentState.maxPinAttempts;

        this.updateState({
          pinAttempts: newAttempts,
          isLocked,
          error: new Error(
            `Incorrect PIN. ${this.currentState.maxPinAttempts - newAttempts} attempts remaining.`
          ),
        });

        if (isLocked) {
          // Lock for 30 seconds
          setTimeout(() => {
            this.updateState({
              isLocked: false,
              pinAttempts: 0,
              pinUnreadable: false,
              error: null,
            });
          }, 30000);
        }

        return false;
      }
    } catch (error) {
      this.updateState({
        state: 'error',
        error:
          error instanceof Error ? error : new Error('PIN verification failed'),
      });
      return false;
    }
  }

  /**
   * Authenticate with biometrics
   */
  public async authenticateWithBiometrics(
    prompt = 'Authenticate to sign transaction'
  ): Promise<boolean> {
    if (!this.currentState.biometricAvailable) {
      throw new Error('Biometric authentication not available');
    }
    if (!this.canStartAuth()) return false;

    try {
      // LEDGER: biometric is a pure UI gate — the signing key lives on the
      // device, so a bare OS prompt is sufficient (no in-app secret / vault to
      // unlock). Unchanged from prior behavior.
      if (this.currentState.isLedgerFlow) {
        const result = await LocalAuthentication.authenticateAsync({
          promptMessage: prompt,
          fallbackLabel: 'Use PIN',
          cancelLabel: 'Cancel',
          requireConfirmation: true,
        });

        if (!result.success) {
          return false;
        }
        this.reviewFlowEnded = false;

        if (this.currentState.ledgerStatus !== 'ready') {
          this.pendingStartAfterReady = true;
          this.pendingPinForStart = undefined;
          await this.ensureLedgerDeviceReady();
          return true;
        }
        this.updateState({ state: 'signing' });
        await this.startSigning();
        return true;
      }

      // SOFTWARE key: the biometric prompt must UNWRAP the convenience secret and
      // populate SessionKeyVault (DOC-137 §3.3), so the pin=undefined signing path
      // can derive at-rest wrap keys for v2 keys (PR4/PR5). A bare OS prompt would
      // authenticate but leave the vault empty, so a v2 key would fail to decrypt.
      // unlockVaultWithBiometrics owns the OS prompt (the auth-gated read IS the
      // prompt) AND the invariant that an enrollment-change invalidation falls
      // back to PIN, NEVER the mnemonic (HT-133).
      const wasLocked = !AppLockSignal.isUnlocked();
      const generation = this.cancelledFlowGeneration;
      const outcome = await unlockVaultWithBiometrics(prompt);
      if (generation !== this.cancelledFlowGeneration) {
        if (!AppLockSignal.isUnlocked()) clearSessionSecurity();
        return false;
      }

      if (outcome.status === 'unlocked') {
        this.reviewFlowEnded = false;
        this.updateState({ state: 'signing' });
        try {
          await this.startSigning();
        } finally {
          if (wasLocked && !AppLockSignal.isUnlocked()) clearSessionSecurity();
        }
        return true;
      }

      if (outcome.status === 'invalidated') {
        // Enrollment change / no longer enabled: unlockVaultWithBiometrics has
        // cleared the persisted biometric flag. Reflect that in the modal so the
        // fingerprint button disappears and only PIN entry remains (otherwise the
        // button lingers and silently re-returns 'invalidated'). Fall back to PIN
        // — NEVER the mnemonic (THE INVARIANT, HT-133).
        this.updateState({
          requiresBiometric: false,
          biometricAvailable: false,
        });
        return false;
      }

      // 'cancelled' (declined / OS auth failure): biometrics stays enabled, so
      // keep the fingerprint button for a retry and fall back to PIN this attempt.
      // Stay in 'authenticating' so the PIN pad remains; never the mnemonic.
      return false;
    } catch (error) {
      this.updateState({
        state: 'error',
        error:
          error instanceof Error
            ? error
            : new Error('Biometric authentication failed'),
      });
      return false;
    }
  }

  /**
   * Start the actual signing process
   */
  private reviewFlowEnded = false;
  private reviewAuthorized = false;
  private reviewSigningStarted = false;
  private signerEnteredForRequest = false;
  private signatureReceivedForRequest = false;

  public hasEnteredSigner(): boolean {
    return this.signerEnteredForRequest;
  }

  public hasReceivedSignature(): boolean {
    return this.signatureReceivedForRequest;
  }

  private endReviewCapability(): void {
    const key = this.currentRequest?.reviewGrantKey;
    if (this.currentRequest) this.currentRequest.reviewGrantKey = undefined;
    this.reviewAuthorized = false;
    this.reviewSigningStarted = false;
    if (key) {
      this.reviewFlowEnded = true;
      this.hasStartedSigning = false;
      reviewGrant.leave(key);
    }
  }

  public get wasUserCancelled(): boolean {
    return this.userCancelled;
  }

  public clearUserCancellation(): void {
    this.userCancelled = false;
  }

  public hasEndedReviewFlow(): boolean {
    return this.reviewFlowEnded;
  }

  private settleReviewCapability(): void {
    const key = this.currentRequest?.reviewGrantKey;
    if (this.currentRequest) this.currentRequest.reviewGrantKey = undefined;
    this.reviewAuthorized = false;
    this.reviewSigningStarted = false;
    if (key) {
      this.reviewFlowEnded = true;
      this.hasStartedSigning = false;
      this.cancelLedgerAutoRecovery();
      this.endLedgerFlowScope();
      reviewGrant.settle(key);
    }
  }

  public async authenticateWithReviewGrant(key: string): Promise<boolean> {
    if (!this.canStartAuth()) return false;
    if (
      this.currentState.state !== 'authenticating' ||
      this.reviewAuthorized ||
      this.currentRequest?.reviewGrantKey !== key
    )
      return false;
    const digest = this.getReviewDigest();
    if (digest === null || !reviewGrant.consume(key, digest)) {
      this.settleReviewCapability();
      this.updateState({
        state: 'error',
        error: new ReviewEndedError(
          'Unlock to review this request again.',
          'Approval ended'
        ),
      });
      return false;
    }
    this.reviewAuthorized = true;
    if (
      this.currentState.isLedgerFlow &&
      this.currentState.ledgerStatus !== 'ready'
    ) {
      this.pendingStartAfterReady = true;
      await this.ensureLedgerDeviceReady();
      return true;
    }
    await this.startSigning();
    return true;
  }

  private unsubscribeReviewLapse(): void {
    const unsubscribe = this.reviewLapseUnsubscribe;
    this.reviewLapseUnsubscribe = null;
    unsubscribe?.();
  }

  private refuseWhileSignerAlive(): boolean {
    if (!this.signerRunToken) return false;
    this.settleReviewCapability();
    this.updateState({
      state: 'error',
      result: null,
      error: new ReviewEndedError(
        'Your Ledger is still finishing the previous request. Wait for it to stop, then start the request again.',
        'Ledger busy'
      ),
    });
    return true;
  }

  private deferSigning(pin?: string): void {
    this.hasStartedSigning = false;
    // A refused start means the app is covered. If a biometric unlock finished
    // after the lock and refilled the session vault (wasLocked was read before
    // the prompt, so its finally would skip the clear), a lock must still drop
    // the session key material.
    if (!AppLockSignal.isUnlocked()) clearSessionSecurity();
    if (this.currentRequest?.reviewGrantKey) {
      this.settleReviewCapability();
      this.updateState({
        state: 'error',
        error: new ReviewEndedError(
          'Unlock to review this request again.',
          'Approval ended'
        ),
      });
      return;
    }
    if (this.currentState.state === 'signing') {
      this.updateState({ state: 'authenticating' });
    }
    if (this.currentState.isLedgerFlow) {
      this.startDeferredByCover = true;
      this.pendingStartAfterReady = true;
      this.pendingPinForStart = pin;
    }
  }

  public async resumeDeferredStart(): Promise<void> {
    if (!this.startDeferredByCover) return;
    this.startDeferredByCover = false;
    await this.maybeStartSigningIfReady();
  }

  private async startSigning(pin?: string): Promise<void> {
    if (!this.currentRequest) {
      throw new Error('No transaction request to sign');
    }

    const flowGeneration = this.cancelledFlowGeneration;
    const request = this.currentRequest;
    const reviewKey = request.reviewGrantKey;
    const lockedReview = !!reviewKey && reviewGrant.isLockedSitting(reviewKey);
    const isWalletConnect = !!request.walletConnectParams?.sessionBinding;
    const signedThenLapsedBatchMessage = SIGNED_THEN_LAPSED_BATCH_MESSAGE;
    // A batch that signs one entry at a time and holds no review grant is
    // watched for a lock or background (TASK-531). The epoch is captured before
    // the first await, so a lapse before the watch is installed still counts.
    const flowWatched =
      !reviewKey &&
      signsSequentially(request) &&
      (request.type === 'batch_transaction' ||
        request.type === 'walletconnect_batch');
    const epochAtStart = flowWatched ? lapseEpoch() : undefined;
    let flowLapsed = false;
    let flowLapseError: ReviewEndedError | null = null;
    // "Signed" here is the batch signer's onNetworkSubmit: every entry signed and
    // nothing sent. A WalletConnect batch keeps its existing texts.
    const flowLapseOutcome = () =>
      (flowLapseError ??= new ReviewEndedError(
        this.hasSubmittedToNetwork
          ? isWalletConnect
            ? signedThenLapsedBatchMessage
            : FLOW_WITHHELD_BEFORE_SEND_MESSAGE
          : isWalletConnect
            ? 'Your approval ended before signing finished. Try again in the dApp.'
            : FLOW_STOPPED_BEFORE_SIGNED_MESSAGE,
        FLOW_LAPSE_TITLE
      ));

    if (reviewKey && this.reviewSigningStarted) return;
    if (this.refuseWhileSignerAlive()) return;
    // A switch since the flow started ends it before any key is read.
    try {
      requireRequestNetwork(this.getRequestNetworkId());
    } catch (error) {
      this.settleReviewCapability();
      this.updateState({ state: 'error', error: error as Error });
      return;
    }
    if (
      !this.currentState.isLedgerFlow &&
      !this.currentState.isRemoteSignerFlow
    ) {
      try {
        await this.requireSoftwarePin();
      } catch (error) {
        if (flowGeneration !== this.cancelledFlowGeneration) return;
        // PIN-presence validation failed before entering the signer or reading keys.
        this.settleReviewCapability();
        this.updateState({ state: 'error', error: error as Error });
        return;
      }
    }
    if (flowGeneration !== this.cancelledFlowGeneration) return;
    // Checked again after the last await before the signer: a switch while the
    // PIN check ran ends the flow too. Nothing below awaits until the signer.
    try {
      requireRequestNetwork(this.getRequestNetworkId());
    } catch (error) {
      this.settleReviewCapability();
      this.updateState({ state: 'error', error: error as Error });
      return;
    }
    const digest = reviewKey ? this.getReviewDigest() : null;
    if (
      reviewKey &&
      (!this.reviewAuthorized ||
        digest === null ||
        !reviewGrant.isConsumedFor(reviewKey, digest))
    ) {
      this.settleReviewCapability();
      this.updateState({
        state: 'error',
        error: new ReviewEndedError(
          'Unlock to review this request again.',
          'Approval ended'
        ),
      });
      return;
    }
    if (reviewKey && this.reviewSigningStarted) return;

    if (this.refuseWhileSignerAlive()) return;

    if (!this.canStartAuth()) {
      this.deferSigning(pin);
      return;
    }

    // Update request with PIN if provided
    if (pin) {
      this.currentRequest.pin = pin;
    }

    let signerFinished = false;
    const runToken = Symbol('signer run');
    try {
      this.isSigningInProgress = true;
      this.signingAbortController = new AbortController(); // Create abort controller for this signing session
      this.lastProgressUpdateTime = 0; // Reset throttle timer for new signing session
      this.updateState({ state: 'signing' });

      // onError ends the permission before the signer's following onComplete.
      // Preserve whether it had already lapsed so that failure stays E2.
      let reviewEndedOnError = false;
      let reviewLapseOnError: ReturnType<typeof reviewGrant.endReason> = null;
      const callbacks: UnifiedSigningCallbacks = {
        onSigningStart: () => {
          if (signerFinished || flowGeneration !== this.cancelledFlowGeneration)
            return;
          this.isSigningInProgress = true;
          this.updateState({ state: 'signing' });
        },

        onLedgerPrompt: (ctx) => {
          if (signerFinished || flowGeneration !== this.cancelledFlowGeneration)
            return;
          // Throttle progress updates to reduce re-renders
          if (this.shouldUpdateProgress(ctx.index, ctx.total)) {
            // If we're getting a prompt callback, the device is ready for confirmation
            this.updateState({
              ledgerStatus: 'waiting_confirmation',
              signingProgress: {
                currentStep: ctx.index,
                totalSteps: ctx.total,
                message: `Confirm transaction ${ctx.index} of ${ctx.total} on your Ledger device`,
              },
            });
            this.lastProgressUpdateTime = Date.now();
          }
        },

        onLedgerSigned: (ctx) => {
          if (signerFinished || flowGeneration !== this.cancelledFlowGeneration)
            return;
          // Throttle progress updates to reduce re-renders
          if (this.shouldUpdateProgress(ctx.index, ctx.total)) {
            this.updateState({
              signingProgress: {
                currentStep: ctx.index,
                totalSteps: ctx.total,
                message: `Transaction ${ctx.index} of ${ctx.total} signed`,
              },
            });
            this.lastProgressUpdateTime = Date.now();
          }
        },

        onLedgerRejected: (ctx) => {
          if (signerFinished || flowGeneration !== this.cancelledFlowGeneration)
            return;
          const errorMessage = ctx.error?.message || 'Unknown error';
          const lower = errorMessage.toLowerCase();

          // User explicitly rejected - STOP the signing process completely
          if (this.isUserRejectedOutcome(ctx.error)) {
            if (__DEV__) {
              console.log(
                '🚫 User explicitly rejected transaction in onLedgerRejected'
              );
            }
            this.isSigningInProgress = false;
            this.userExplicitlyRejected = true;
            this.cancel(); // Full stop
            return;
          }

          // Handle specific error types during signing
          if (
            lower.includes('locked') ||
            lower.includes('pin') ||
            lower.includes('0x5515')
          ) {
            this.updateState({
              state: 'authenticating',
              ledgerStatus: 'device_locked',
              ledgerError: 'Please unlock your Ledger device and try again',
              error: null,
            });
          } else if (
            lower.includes('race') ||
            lower.includes('pending') ||
            lower.includes('communication')
          ) {
            // Race condition errors during signing - don't change state, let signing continue
            return;
          } else if (
            lower.includes('app') ||
            lower.includes('not open') ||
            lower.includes('bolos') ||
            lower.includes('dashboard')
          ) {
            this.updateState({
              state: 'authenticating',
              ledgerStatus: 'app_required',
              ledgerError: 'Please open the Algorand app on your Ledger device',
              error: null,
            });
          } else {
            this.updateState({
              state: 'authenticating',
              ledgerStatus: 'error',
              ledgerError: `Transaction rejected on Ledger device: ${errorMessage}`,
              error: null,
            });
          }
        },

        onNetworkSubmit: () => {
          if (signerFinished || flowGeneration !== this.cancelledFlowGeneration)
            return;
          this.hasSubmittedToNetwork = true;
          this.updateState({
            state: 'processing',
            signingProgress: null,
          });
        },

        onNetworkConfirmed: (txId, confirmed) => {
          if (signerFinished || flowGeneration !== this.cancelledFlowGeneration)
            return;
          this.isSigningInProgress = false;
          this.updateState({
            state: 'completed',
            ledgerStatus: this.currentState.isLedgerFlow ? 'ready' : 'idle',
            result: {
              success: true,
              transactionId: txId,
              // Propagate submit-vs-confirm so the result screen can show a
              // pending state instead of a false "Transaction Sent!". Undefined
              // stays backward-compatible (treated as confirmed success).
              confirmed,
            },
          });
        },

        onError: (error) => {
          if (signerFinished || flowGeneration !== this.cancelledFlowGeneration)
            return;
          if (reviewKey) {
            reviewLapseOnError = reviewGrant.isValid(reviewKey)
              ? null
              : reviewGrant.endReason(reviewKey);
            reviewEndedOnError = true;
            this.settleReviewCapability();
          }
          this.isSigningInProgress = false;
          if (reviewLapseOnError !== null) {
            this.updateState({
              state: 'error',
              result: null,
              error: new ReviewEndedError(
                this.hasSubmittedToNetwork
                  ? request.type === 'batch_transaction'
                    ? signedThenLapsedBatchMessage
                    : SIGNED_THEN_LAPSED_NON_BATCH_MESSAGE
                  : this.hasEnteredSigner()
                    ? isWalletConnect
                      ? 'Your approval ended before signing finished. Try again in the dApp.'
                      : 'Your approval ended before signing finished. Start the request again.'
                    : 'Unlock to review this request again.',
                this.hasEnteredSigner() ? 'Request ended' : 'Approval ended'
              ),
            });
            return;
          }
          if (flowLapsed) {
            this.updateState({
              state: 'error',
              result: null,
              error: flowLapseOutcome(),
            });
            return;
          }
          if (lockedReview) {
            this.updateState({ state: 'error', result: null, error });
            return;
          }
          const message = this.sanitizeLedgerError(error);
          const lower = message.toLowerCase();
          if (__DEV__) {
            console.log('🚫 Signing onError', message, {
              hasSubmitted: this.hasSubmittedToNetwork,
            });
          }

          // User explicitly rejected - STOP completely
          // After the send no user rejection is possible, so rejection text is the node's.
          if (
            !this.hasSubmittedToNetwork &&
            this.isUserRejectedOutcome(error)
          ) {
            if (__DEV__) {
              console.log(
                '🚫 User rejected transaction in onError - calling cancel'
              );
            }
            this.userExplicitlyRejected = true;
            this.cancel();
            return;
          }

          if (this.hasSubmittedToNetwork) {
            this.updateState({
              state: 'error',
              error: error instanceof Error ? error : new Error(String(error)),
            });
          } else if (isNetworkFeeRaised(error)) {
            // The device is not at fault: end the flow, so the screen can
            // return for a new review.
            this.updateState({
              state: 'error',
              ledgerStatus: 'idle',
              ledgerError: null,
              error: error as Error,
            });
          } else if (!this.currentState.isLedgerFlow) {
            // SOFTWARE (non-Ledger) signing error before submit — NEVER route
            // through the Ledger "unlock your device" messaging (PR6.1); a
            // software wallet has no Ledger. A software-auth failure returns the
            // user to PIN entry; any other pre-submit error surfaces plainly.
            if (isSoftwareAuthError(error)) {
              this.updateState({
                state: 'authenticating',
                ledgerError: null,
                error: new Error(
                  'Enter your PIN to authorize this transaction.'
                ),
              });
            } else {
              this.updateState({
                state: 'error',
                error:
                  error instanceof Error ? error : new Error(String(error)),
              });
            }
          } else {
            // Handle specific error types during signing
            if (
              lower.includes('locked') ||
              lower.includes('pin') ||
              lower.includes('0x5515')
            ) {
              this.updateState({
                state: 'authenticating',
                ledgerStatus: 'device_locked',
                ledgerError: 'Please unlock your Ledger device and try again',
                error: null,
              });
            } else if (
              lower.includes('race') ||
              lower.includes('pending') ||
              lower.includes('communication')
            ) {
              // A capability attempt has ended; leave an ordinary Ledger retry.
              if (reviewKey) {
                this.updateState({
                  state: 'authenticating',
                  ledgerStatus: 'error',
                  ledgerError: message,
                  error: null,
                });
              }
              return;
            } else if (
              lower.includes('app') ||
              lower.includes('not open') ||
              lower.includes('bolos') ||
              lower.includes('dashboard')
            ) {
              this.updateState({
                state: 'authenticating',
                ledgerStatus: 'app_required',
                ledgerError:
                  'Please open the Algorand app on your Ledger device',
                error: null,
              });
            } else {
              this.updateState({
                state: 'authenticating',
                ledgerStatus: 'error',
                ledgerError: message,
                error: null,
              });
            }
          }
        },

        onComplete: (result) => {
          if (signerFinished || flowGeneration !== this.cancelledFlowGeneration)
            return;
          if (result.signedTransactions?.length)
            this.signatureReceivedForRequest = true;
          signerFinished = true;
          if (
            reviewKey &&
            (reviewEndedOnError
              ? reviewLapseOnError !== null
              : !reviewGrant.isValid(reviewKey))
          ) {
            this.isSigningInProgress = false;
            this.settleReviewCapability();
            // E3e: signed, then lapsed.
            // The row "submitted, then lapsed" is NOT APPLICABLE: a capability
            // only reaches a WalletConnect algo_signTxn request (the screen sets
            // reviewGrantKey only when walletConnect is present; grants are minted
            // only for WalletConnect queue keys; Swap and Claim never carry one);
            // algo_signAndPostTxn has no handler; the batch signer's onNetworkSubmit
            // (unifiedSigner.ts, signWalletConnectBatch) fires after signing with no
            // broadcast behind it; the sign controller's success handler
            // only answers the dApp.
            this.updateState({
              state: 'error',
              result: null,
              signingProgress: null,
              error: new ReviewEndedError(
                this.hasSubmittedToNetwork
                  ? request.type === 'batch_transaction'
                    ? signedThenLapsedBatchMessage
                    : SIGNED_THEN_LAPSED_NON_BATCH_MESSAGE
                  : this.hasEnteredSigner()
                    ? isWalletConnect
                      ? 'Your approval ended before signing finished. Try again in the dApp.'
                      : 'Your approval ended before signing finished. Start the request again.'
                    : 'Unlock to review this request again.',
                this.hasEnteredSigner() ? 'Request ended' : 'Approval ended'
              ),
            });
            return;
          }
          this.isSigningInProgress = false;
          if (flowLapsed) {
            // A watched flow that lapsed delivers nothing; its caller sends nothing.
            this.updateState({
              state: 'error',
              result: null,
              signingProgress: null,
              error: flowLapseOutcome(),
            });
            return;
          }
          if (__DEV__) {
            console.log('Signing onComplete', {
              success: result.success,
              hasSubmitted: this.hasSubmittedToNetwork,
            });
          }
          if (!result.success && !this.hasSubmittedToNetwork) {
            // A failed signer cannot deliver an answer under this permission.
            this.settleReviewCapability();
            if (lockedReview) {
              this.updateState({
                state: 'error',
                result: null,
                error:
                  result.error ?? new Error('Signing failed before submission'),
              });
              return;
            }
            if (
              !this.currentState.isLedgerFlow ||
              isNetworkFeeRaised(result.error)
            ) {
              // SOFTWARE flow, or a fee to review again: the signer calls
              // onError and then onComplete in the same tick, so listeners that
              // batch updates see only the state published here. A software-auth failure returns to PIN entry; any
              // other failure ends the flow in 'error', which the auth modal
              // reports to its screen. Never Ledger-shape it (PR6.1).
              if (isSoftwareAuthError(result.error)) {
                this.updateState({
                  state: 'authenticating',
                  ledgerStatus: 'idle',
                  ledgerError: null,
                  error: new Error(
                    'Enter your PIN to authorize this transaction.'
                  ),
                });
                return;
              }
              this.updateState({
                state: 'error',
                result: null,
                ledgerStatus: 'idle',
                ledgerError: null,
                signingProgress: null,
                error:
                  result.error ?? new Error('Signing failed before submission'),
              });
              return;
            }
            this.updateState({
              state: 'authenticating',
              ledgerStatus: 'error',
              ledgerError:
                result.error?.message || 'Signing failed before submission',
              result,
              error: null,
            });
            return;
          }
          this.settleReviewCapability();
          this.updateState({
            // The caller checks this epoch right before it sends (TASK-531).
            result:
              flowWatched && result.success
                ? { ...result, lapseEpoch: epochAtStart }
                : result,
            state: result.success ? 'completed' : 'error',
            ledgerStatus:
              this.currentState.isLedgerFlow && result.success
                ? 'ready'
                : this.currentState.ledgerStatus, // Fix final state
            error: result.error || null,
          });
        },
      };

      // Crossing into the signer permanently spends this attempt's permission.
      if (reviewKey) {
        if (!reviewGrant.pauseIdle(reviewKey)) {
          this.unsubscribeReviewLapse();
          this.isSigningInProgress = false;
          this.settleReviewCapability();
          this.updateState({
            state: 'error',
            error: new ReviewEndedError(
              'Unlock to review this request again.',
              'Approval ended'
            ),
          });
          return;
        }
        this.reviewSigningStarted = true;
        // This block runs only for a request that holds a review capability. Cancel
        // and a lapse abort the Ledger loop before its next entry. A batch with no
        // grant is watched by the flow-lapse block below; a non-batch request
        // with no grant has no watch, so a lock or background does not abort it.
        // For software, the pre-parallel check sees Cancel and cleanup, not a lapse.
        // A software lapse only withholds delivery via onComplete's grant re-check;
        // the window between pauseIdle and the parallel branch is not covered.
        if (signsSequentially(request)) {
          this.reviewLapseUnsubscribe = reviewGrant.subscribe(() => {
            // Keep the outcome callback live so it publishes the lapse's own text.
            if (
              !reviewGrant.isValid(reviewKey) &&
              this.signingAbortController &&
              !this.signingAbortController.signal.aborted
            ) {
              this.signingAbortController.abort();
            }
          });
        }
      }
      if (flowWatched) {
        // Same slot as the grant watch, so every exit that ends one ends this.
        // Abort without bumping the generation, as the grant watch does: the
        // outcome callback stays live and publishes the lapse's own text.
        const abortController = this.signingAbortController;
        const markLapsed = () => {
          flowLapsed = true;
          if (!abortController.signal.aborted) abortController.abort();
        };
        this.reviewLapseUnsubscribe = subscribeFlowLapse(markLapsed);
        if (flowLapsedSince(epochAtStart)) markLapsed();
      }
      this.signerRunToken = runToken;
      try {
        this.signerEnteredForRequest = true;
        await this.unifiedSigner.signTransaction(request, callbacks, {
          signal: this.signingAbortController.signal,
        });
      } finally {
        signerFinished = true;
        if (this.signerRunToken === runToken) {
          this.unsubscribeReviewLapse();
          this.signerRunToken = null;
        }
      }
    } catch (error) {
      // Reachable only through a throwing callback; the signer resolves its own failures.
      if (flowGeneration !== this.cancelledFlowGeneration) return;
      this.isSigningInProgress = false;
      const reviewLapsed =
        !!request.reviewGrantKey &&
        !!reviewKey &&
        !reviewGrant.isValid(reviewKey);
      this.settleReviewCapability();
      if (reviewLapsed) {
        this.updateState({
          state: 'error',
          result: null,
          error: new ReviewEndedError(
            this.hasSubmittedToNetwork
              ? request.type === 'batch_transaction'
                ? signedThenLapsedBatchMessage
                : SIGNED_THEN_LAPSED_NON_BATCH_MESSAGE
              : this.hasEnteredSigner()
                ? isWalletConnect
                  ? 'Your approval ended before signing finished. Try again in the dApp.'
                  : 'Your approval ended before signing finished. Start the request again.'
                : 'Unlock to review this request again.',
            this.hasEnteredSigner() ? 'Request ended' : 'Approval ended'
          ),
        });
        return;
      }
      if (flowLapsed) {
        // A watched flow that lapsed ends here; it never re-arms a start.
        this.updateState({
          state: 'error',
          result: null,
          error: flowLapseOutcome(),
        });
        return;
      }
      if (lockedReview) {
        this.updateState({
          state: 'error',
          error: error instanceof Error ? error : new Error(String(error)),
        });
        return;
      }
      const message = this.sanitizeLedgerError(error);
      const lower = message.toLowerCase();

      // SOFTWARE (non-Ledger) flows must never enter the Ledger reconnect/retry
      // path or show "unlock your Ledger" (PR6.1). Handle plainly: a software-auth
      // failure returns to PIN entry, a user cancel returns to authenticating, and
      // anything else is a real signing error. After the send neither prompt
      // reopens: a PIN entered there would sign and send again.
      if (!this.currentState.isLedgerFlow) {
        if (!this.hasSubmittedToNetwork && isSoftwareAuthError(error)) {
          this.updateState({
            state: 'authenticating',
            ledgerError: null,
            error: new Error('Enter your PIN to authorize this transaction.'),
          });
        } else if (
          !this.hasSubmittedToNetwork &&
          this.isUserRejectedOutcome(error)
        ) {
          this.updateState({
            state: 'authenticating',
            ledgerStatus: 'idle',
            ledgerError: null,
          });
        } else {
          this.updateState({
            state: 'error',
            error: error instanceof Error ? error : new Error(String(error)),
          });
        }
        return;
      }

      const prepareForRetry = async (
        status: LedgerSigningStatus,
        ledgerError: string,
        options: { restartDiscovery?: boolean } = {}
      ) => {
        if (this.ledgerCancelRequested || this.userExplicitlyRejected) {
          return;
        }
        // A send already issued is never signed again. End in 'error', as
        // onError does after a submit, so the flow does not sit on a spinner.
        if (this.hasSubmittedToNetwork) {
          this.updateState({
            state: 'error',
            error: error instanceof Error ? error : new Error(String(error)),
          });
          return;
        }
        // Allow the flow to resume once the device becomes ready again
        this.pendingStartAfterReady = true;
        this.pendingPinForStart =
          this.currentRequest?.pin ?? this.pendingPinForStart;
        this.hasStartedSigning = false;

        const shouldRestartDiscovery =
          status === 'connecting' || options.restartDiscovery === true;

        if (shouldRestartDiscovery) {
          // Ensure discovery continues so we detect the Ledger coming back online
          void this.acquireFlowDiscovery().catch((startError) => {
            if (__DEV__) {
              console.warn(
                'Failed to (re)start Ledger discovery during retry preparation',
                redactError(startError)
              );
            }
          });
        }

        this.updateState({
          state: 'authenticating',
          ledgerStatus: status,
          ledgerError,
          error: null,
        });

        if (options.restartDiscovery) {
          void this.initializeLedgerFlow().catch((initError) => {
            if (__DEV__) {
              console.error(
                'Failed to restart Ledger discovery after signing error',
                redactError(initError)
              );
            }
          });
        }

        await this.ensureLedgerDeviceReady();
      };

      if (!this.hasSubmittedToNetwork && this.isUserRejectedOutcome(error)) {
        // User cancelled during signing; return to authenticating so they can retry
        this.updateState({
          state: 'authenticating',
          ledgerStatus: this.currentState.isLedgerFlow ? 'searching' : 'idle',
          ledgerError: null,
        });
        return;
      }

      if (
        lower.includes('device_locked') ||
        lower.includes('locked') ||
        lower.includes('unlock') ||
        lower.includes('0x5515')
      ) {
        await prepareForRetry(
          'device_locked',
          'Please unlock your Ledger device and try again'
        );
        return;
      }

      if (
        lower.includes('app_required') ||
        lower.includes('not ready') ||
        lower.includes('app') ||
        lower.includes('bolos') ||
        lower.includes('dashboard')
      ) {
        await prepareForRetry(
          'app_required',
          'Please open the Algorand app on your Ledger device'
        );
        return;
      }

      if (
        lower.includes('communication') ||
        lower.includes('not connected') ||
        lower.includes('not found') ||
        lower.includes('disconnected')
      ) {
        await prepareForRetry('connecting', message, {
          restartDiscovery: true,
        });
        return;
      }

      const errorObj =
        error instanceof Error ? error : new Error(String(error));
      this.updateState({
        state: 'error',
        error: errorObj,
      });
    }
  }

  /**
   * If Ledger is ready and we have a pending start (or this is a Ledger flow without PIN requirement), start signing once.
   */
  private async maybeStartSigningIfReady(): Promise<void> {
    if (this.reviewFlowEnded) return;
    if (!this.currentState.isLedgerFlow) return;
    if (this.currentRequest?.reviewGrantKey && !this.reviewAuthorized) return;
    if (this.currentState.ledgerStatus !== 'ready') return;
    if (this.hasStartedSigning) return;
    // A send already issued is never signed again; a new flow resets the flag.
    if (this.hasSubmittedToNetwork) return;

    // CRITICAL: Don't restart signing if user cancelled or rejected
    if (this.ledgerCancelRequested || this.userExplicitlyRejected) {
      return;
    }

    // Don't restart if flow generation has been cancelled
    if (this.activeFlowGeneration !== this.cancelledFlowGeneration) {
      return;
    }

    // Prefer pending pin if set; otherwise proceed without pin
    const pin = this.pendingPinForStart;
    this.pendingStartAfterReady = false;
    this.pendingPinForStart = undefined;
    this.hasStartedSigning = true;

    await this.startSigning(pin);
  }

  /**
   * Ensure the current Ledger device (if any) is ready. Safe against null device.
   */
  private async ensureLedgerDeviceReady(): Promise<void> {
    if (this.reviewFlowEnded) return;
    const device = this.currentState.ledgerDevice;
    if (
      !device ||
      this.userExplicitlyRejected ||
      this.activeFlowGeneration !== this.cancelledFlowGeneration
    ) {
      return;
    }

    // The flow this check runs for. A cancel or reset during the verification
    // makes it stale, and like the check above this returns quietly: callers
    // do not sign after it returns.
    const generation = this.cancelledFlowGeneration;

    try {
      await this.verifyLedgerDeviceReady(device, { skipIfSigning: true });
      if (generation !== this.cancelledFlowGeneration) return;
      this.updateState({ ledgerStatus: 'ready', ledgerError: null });
      await this.maybeStartSigningIfReady();
    } catch (err) {
      if (generation !== this.cancelledFlowGeneration) return;
      const errorMessage = this.sanitizeLedgerError(err);
      const lower = errorMessage.toLowerCase();

      if (
        lower.includes('device_locked') ||
        lower.includes('locked') ||
        lower.includes('pin') ||
        lower.includes('security status') ||
        lower.includes('0x5515')
      ) {
        this.updateState({
          state: 'authenticating',
          ledgerStatus: 'device_locked',
          ledgerError: 'Please unlock your Ledger device and try again',
        });
      } else if (
        lower.includes('app_required') ||
        lower.includes('not ready') ||
        lower.includes('app') ||
        lower.includes('bolos') ||
        lower.includes('dashboard')
      ) {
        this.updateState({
          state: 'authenticating',
          ledgerStatus: 'app_required',
          ledgerError: 'Please open the Algorand app on your Ledger device',
        });
      } else if (
        lower.includes('communication_error') ||
        lower.includes('not connected')
      ) {
        this.updateState({
          state: 'authenticating',
          ledgerStatus: 'connecting',
          ledgerError: errorMessage,
        });
        this.pendingStartAfterReady = true;
        this.hasStartedSigning = false;
      } else {
        this.updateState({
          state: 'authenticating',
          ledgerStatus: 'error',
          ledgerError: errorMessage,
        });
      }
    }
  }

  /**
   * Cancel the current signing process
   */
  public cancel(options: { byUser?: boolean } = {}): void {
    this.unsubscribeReviewLapse();
    this.userCancelled = options.byUser === true;
    this.clearLedgerConnectionTimeout();
    this.ledgerCancelRequested = true;
    this.isSigningInProgress = false;
    this.ledgerVerificationCache = null; // Clear cache on cancel
    this.cancelLedgerAutoRecovery();

    // Abort any active signing process
    if (this.signingAbortController) {
      this.signingAbortController.abort();
      this.signingAbortController = null;
    }

    // invalidate current flow; any late async callbacks will be ignored
    this.cancelledFlowGeneration += 1;
    this.startDeferredByCover = false;
    this.endLedgerFlowScope();
    this.remoteBatchPlan = null;
    this.endReviewCapability();
    this.currentRequest = null;
    this.ledgerSigningInfo = null;

    // If user explicitly rejected, don't reset to idle state to prevent restart
    if (this.userExplicitlyRejected) {
      this.updateState({
        ...this.getInitialState(),
        state: 'error',
        error: new Error('Transaction cancelled by user'),
      });
    } else {
      this.updateState(this.getInitialState());
    }
  }

  /**
   * Reset controller state after the modal has been dismissed.
   * Ensures subsequent transactions can start fresh even after an error.
   */
  public resetAfterDismiss(): void {
    this.unsubscribeReviewLapse();
    this.userCancelled = false;
    this.clearLedgerConnectionTimeout();
    this.ledgerCancelRequested = false;
    this.userExplicitlyRejected = false;
    this.isSigningInProgress = false;
    this.pendingStartAfterReady = false;
    this.pendingPinForStart = undefined;
    this.hasStartedSigning = false;
    this.startDeferredByCover = false;
    this.hasSubmittedToNetwork = false;
    this.ledgerVerificationCache = null;
    this.deviceVerification = null;
    this.cancelLedgerAutoRecovery();

    if (this.signingAbortController) {
      this.signingAbortController.abort();
      this.signingAbortController = null;
    }
    this.endLedgerFlowScope();

    this.remoteBatchPlan = null;
    this.endReviewCapability();
    this.currentRequest = null;
    this.ledgerSigningInfo = null;
    this.connectingDeviceId = null;

    // Invalidate any in-flight callbacks
    this.cancelledFlowGeneration += 1;
    this.activeFlowGeneration = this.cancelledFlowGeneration;

    // Reset state back to idle and notify listeners
    const initialState = this.getInitialState();
    this.updateState(initialState);
  }

  /**
   * Retry Ledger connection
   */
  public async retryLedgerConnection(): Promise<void> {
    if (!this.currentState.isLedgerFlow) return;
    // All signed (and sent, outside a batch): the device is not needed.
    if (this.hasSubmittedToNetwork) return;

    this.updateState({
      ledgerStatus: 'searching',
      ledgerError: null,
    });

    await this.initializeLedgerFlow();
  }

  /**
   * Sanitize Ledger connection errors to prevent BLE crashes
   */
  private sanitizeLedgerError(error: unknown): string {
    if (error instanceof TransactionRejectedError) return error.message;
    if (isUserRejection(error)) return 'Transaction cancelled by user';
    if (!error) {
      return 'Unknown connection error occurred';
    }

    if (typeof error === 'string') {
      return error || 'Connection failed';
    }

    if (error instanceof Error) {
      const message = error.message || 'Connection failed';
      const lower = message.toLowerCase();

      if (lower.includes('timeout')) {
        return 'Connection timeout. Please ensure your Ledger device is unlocked and the Algorand app is open.';
      }
      if (lower.includes('ble')) {
        return 'Bluetooth connection failed. Please ensure your Ledger device is connected and unlocked.';
      }
      if (lower.includes('not found') || lower.includes('not connected')) {
        return 'Ledger device not connected. Please connect your device and try again.';
      }

      return message;
    }

    // Fallback for any other error types
    try {
      return JSON.stringify(error);
    } catch {
      return 'Failed to connect to Ledger device. Please check your connection and try again.';
    }
  }

  // ============ Remote Signer Flow Methods ============

  /**
   * Initialize remote signer flow - creates the signing request
   */
  private async initializeRemoteSignerFlow(): Promise<void> {
    if (!this.currentRequest) {
      throw new Error('No transaction request available');
    }

    // TASK-418: a replaced or cancelled flow must not publish its plan or
    // results onto the next one. Every await below re-checks the generation.
    const generation = this.cancelledFlowGeneration;
    const isStale = () => generation !== this.cancelledFlowGeneration;

    try {
      this.updateState({
        state: 'signing',
        remoteSignerStatus: 'displaying_request',
      });

      // Build the unsigned transactions based on request type
      const built: Parameters<typeof this.buildUnsignedTransactions>[0] = {};
      const unsignedTxns = await this.buildUnsignedTransactions(built);
      if (isStale()) return;
      this.remoteBatchPlan = built.batchPlan ?? null;

      if (this.remoteBatchPlan && unsignedTxns.length === 0) {
        this.updateState({
          state: 'completed',
          remoteSignerStatus: 'idle',
          result: {
            success: true,
            signedTransactions: this.remoteBatchPlan.map((plan) =>
              plan.action === 'passthrough' ? plan.value : null
            ),
          },
        });
        return;
      }
      const networkId = this.requestNetworkId();
      // The signer belongs to each transaction's own sender, and a group can
      // have several. A failed lookup ends the flow: no signer is guessed.
      const senders = unsignedTxns.map((txn) => txn.sender.toString());
      const distinctSenders = [...new Set(senders)];
      const rekeys = await Promise.all(
        distinctSenders.map((sender) => getRekeyStateStrict(sender, networkId))
      );
      if (isStale()) return;
      const authAddresses = senders.map(
        (sender) => rekeys[distinctSenders.indexOf(sender)].authAddress
      );

      // Create the remote signer request
      const signerRequest = await RemoteSignerService.createSigningRequest(
        unsignedTxns,
        // signer addresses - use auth address for rekeyed accounts
        senders.map((sender, index) => authAddresses[index] ?? sender),
        {
          networkId,
          authAddresses,
          description: this.getTransactionDescription(),
        }
      );

      if (isStale()) return;
      this.signerEnteredForRequest = true;
      this.updateState({
        remoteSignerRequest: signerRequest,
        remoteSignerStatus: 'displaying_request',
      });
    } catch (error) {
      if (isStale()) return;
      const errorMessage =
        error instanceof Error
          ? error.message
          : 'Failed to create signing request';
      this.updateState({
        state: 'error',
        remoteSignerStatus: 'error',
        remoteSignerError: errorMessage,
        error: new Error(errorMessage),
      });
    }
  }

  /**
   * Build unsigned transactions from the current request
   */
  private async buildUnsignedTransactions(
    out: {
      batchPlan?: Awaited<ReturnType<UnifiedTransactionSigner['planBatch']>>;
    } = {}
  ): Promise<algosdk.Transaction[]> {
    if (!this.currentRequest) {
      throw new Error('No transaction request available');
    }

    const { TransactionService } = await import('@/services/transactions');

    switch (this.currentRequest.type) {
      case 'voi_transfer':
      case 'asa_transfer':
      case 'arc200_transfer':
      case 'arc72_transfer':
        if (!this.currentRequest.transferParams) {
          throw new Error('Transfer parameters required');
        }
        const txnResult = await TransactionService.buildTransaction(
          this.currentRequest.transferParams
        );
        // Handle both single transaction and transaction group
        if ('transactions' in txnResult) {
          return txnResult.transactions;
        }
        return [txnResult.txn];

      case 'rekey':
        if (!this.currentRequest.rekeyParams) {
          throw new Error('Rekey parameters required');
        }
        const rekeyTxn = await TransactionService.buildRekeyTransaction({
          fromAddress: this.currentRequest.rekeyParams.fromAddress,
          rekeyToAddress:
            this.currentRequest.rekeyParams.rekeyToAddress ||
            this.currentRequest.rekeyParams.fromAddress,
          networkId: this.currentRequest.rekeyParams.networkId,
          note: this.currentRequest.rekeyParams.note,
        });
        return [rekeyTxn.txn];

      case 'rekey_reverse':
        if (!this.currentRequest.rekeyParams) {
          throw new Error('Rekey parameters required');
        }
        const reverseRekeyTxn =
          await TransactionService.buildRekeyReverseTransaction({
            fromAddress: this.currentRequest.rekeyParams.fromAddress,
            networkId: this.currentRequest.rekeyParams.networkId,
            note: this.currentRequest.rekeyParams.note,
          });
        return [reverseRekeyTxn.txn];

      case 'batch_transaction':
      case 'walletconnect_batch':
        // The plan is published by the caller only if the flow is still
        // current (TASK-418): a stale planning call must not overwrite it.
        out.batchPlan = await this.unifiedSigner.planBatch(this.currentRequest);
        return out.batchPlan.flatMap((plan) =>
          plan.action === 'sign' ? [plan.txn] : []
        );

      default:
        throw new Error(
          `Unsupported transaction type for remote signing: ${this.currentRequest.type}`
        );
    }
  }

  /**
   * Get a human-readable description of the transaction
   */
  private getTransactionDescription(): string {
    if (!this.currentRequest) return 'Transaction';

    switch (this.currentRequest.type) {
      case 'voi_transfer':
        return 'VOI Transfer';
      case 'asa_transfer':
        return 'Asset Transfer';
      case 'arc200_transfer':
        return 'ARC-200 Token Transfer';
      case 'arc72_transfer':
        return 'NFT Transfer';
      case 'rekey':
        return 'Account Rekey';
      case 'rekey_reverse':
        return 'Rekey Reversal';
      case 'batch_transaction':
      case 'walletconnect_batch':
        return 'dApp Transaction';
      default:
        return 'Transaction';
    }
  }

  /**
   * Called when user is ready to scan the signed response
   */
  public startRemoteSignerScan(): void {
    if (!this.currentState.isRemoteSignerFlow) return;

    this.updateState({
      remoteSignerStatus: 'waiting_signature',
    });
  }

  /**
   * Process a scanned remote signer response
   */
  public async processRemoteSignerResponse(
    response: RemoteSignerResponse
  ): Promise<void> {
    if (
      !this.currentState.isRemoteSignerFlow ||
      !this.currentState.remoteSignerRequest
    ) {
      throw new Error('No active remote signer flow');
    }

    const request = this.currentState.remoteSignerRequest;
    const transactionRequest = this.currentRequest;
    const requestType = transactionRequest?.type;
    const batchPlan = this.remoteBatchPlan;
    const generation = this.cancelledFlowGeneration;
    const isStale = () => generation !== this.cancelledFlowGeneration;

    this.updateState({
      remoteSignerStatus: 'processing_response',
    });

    try {
      if (isStale()) return;

      // Validate the response matches our request
      if (response.id !== request.id) {
        throw new Error('Response does not match the pending request');
      }

      // Check if signing was rejected
      if (!response.ok) {
        const errorMessage = response.err?.m || 'Signing was rejected';
        throw new Error(errorMessage);
      }

      // Strict envelope validation BEFORE any blob is mapped to a request txn:
      // plain `res` object, unchanged protocol version, and an exact 0..n-1
      // permutation of bounded, canonical-base64 blobs over the request txns.
      const envelope = RemoteSignerService.validateResponse(response, request);
      if (!envelope.valid) {
        throw new Error(
          `Invalid signed response: ${envelope.error ?? 'envelope validation failed'}`
        );
      }
      // Signature bytes are present; verification below still fails closed.
      this.signatureReceivedForRequest = true;

      // Content-bind + network-correct signature verification (FAIL CLOSED):
      // every returned txn must byte-equal the exact txn the wallet built AND be
      // signed by the sender's network-correct auth key, which must be a paired
      // remote signer. Auth addresses are resolved on the REQUEST's network
      // (never the single global authAddress on wallet metadata, which is
      // overwritten by whichever network's balance loaded last).
      const { NetworkService } = await import('@/services/network');
      if (isStale()) return;
      const netService = NetworkService.getInstance(request.net as NetworkId);
      const allAccounts = await MultiAccountWalletService.getAllAccounts();
      if (isStale()) return;
      const pairedRemoteSigners = new Set(
        allAccounts
          .filter((acc) => acc.type === AccountType.REMOTE_SIGNER)
          .map((acc) => acc.address)
      );

      const verification = await verifyRemoteSignerResponse(request, response, {
        resolveExpectedSigner: async (sender) => {
          const info = await netService.getAccountRekeyInfo(sender, true);
          if (isStale()) throw new Error('Stale signing response');
          return info.isRekeyed && info.authAddress ? info.authAddress : sender;
        },
        isPairedRemoteSigner: (address) => pairedRemoteSigners.has(address),
      });
      if (isStale()) return;
      if (!verification.valid) {
        throw new Error(
          `Signed response verification failed: ${verification.error ?? 'unknown reason'}`
        );
      }

      // Extract signed transactions (envelope + signatures already verified).
      const signedTxns =
        RemoteSignerService.extractSignedTransactions(response);

      if (!signedTxns || signedTxns.length === 0) {
        throw new Error('No signed transactions in response');
      }

      if (
        requestType === 'batch_transaction' ||
        requestType === 'walletconnect_batch'
      ) {
        // Batch callers own submission. Return the same ARC-0001 shape as
        // local signing, restoring declined/passthrough slots in request order.
        const signatures = signedTxns.map((txn) =>
          Buffer.from(txn).toString('base64')
        );
        let index = 0;
        const signedTransactions = batchPlan!.map((plan) =>
          plan.action === 'sign'
            ? signatures[index++]
            : plan.action === 'passthrough'
              ? plan.value
              : null
        );
        this.updateState({
          state: 'completed',
          remoteSignerStatus: 'idle',
          result: { success: true, signedTransactions },
        });
        return;
      }

      // Submit to network
      this.updateState({ state: 'processing' });
      if (isStale()) return;

      // Submit on the REQUEST's network (the same instance verification used),
      // NOT the globally-active one — if the user switched networks during the
      // QR exchange, the global instance would submit to the wrong chain a
      // response we verified against request.net.
      const networkService = netService;

      // Loaded before the submit: a failed load must not report a sent payment
      // as failed.
      const { TransactionService } = await import('@/services/transactions');
      if (isStale()) return;

      // A QR round trip can outlast the builder's custody check, so the key
      // receiving authority is checked again right before submitting
      // (TASK-425 U3 Codex confirm 3).
      if (requestType === 'rekey' || requestType === 'rekey_reverse') {
        const rekey = transactionRequest?.rekeyParams;
        const receiver =
          requestType === 'rekey' ? rekey?.rekeyToAddress : rekey?.fromAddress;
        if (!receiver) throw new Error('Rekey parameters missing');
        await TransactionService.assertSignsAfterRekey(receiver);
        if (isStale()) return;
      }

      // Submitted only on the active network: a switch during the QR round
      // trip ends the flow with nothing sent.
      assertActiveNetwork(request.net as NetworkId);
      requireRequestNetwork(this.getRequestNetworkId());

      // Submit the signed transactions
      const { txId: transactionId, confirmed } =
        await networkService.submitTransaction(
          signedTxns.length === 1 ? signedTxns[0] : signedTxns
        );
      // Before the stale check: it was sent even if the flow has closed.
      TransactionService.forgetSubmittedTransaction(transactionId);

      if (requestType === 'rekey' || requestType === 'rekey_reverse') {
        invalidateRekeyStatus();
      }
      if (isStale()) return;

      // Success! `confirmed === false` means the tx was submitted but not yet
      // confirmed within the round window (pending, not failed); the result
      // screen surfaces this as a distinct pending state.
      const successResult: UnifiedSigningResult = {
        success: true,
        transactionId,
        confirmed,
        signedTransactions: signedTxns,
      };

      this.updateState({
        state: 'completed',
        remoteSignerStatus: 'idle',
        result: successResult,
      });
    } catch (error) {
      if (isStale()) return;
      const errorMessage =
        error instanceof Error
          ? error.message
          : 'Failed to process signed response';
      this.updateState({
        state: 'error',
        remoteSignerStatus: 'error',
        remoteSignerError: errorMessage,
        error: new Error(errorMessage),
      });
    }
  }

  /**
   * Cancel the remote signer flow
   */
  public cancelRemoteSignerFlow(): void {
    if (!this.currentState.isRemoteSignerFlow) return;

    this.cancelledFlowGeneration += 1;
    this.remoteBatchPlan = null;
    this.userExplicitlyRejected = true;
    this.updateState({
      state: 'error',
      remoteSignerStatus: 'idle',
      remoteSignerRequest: null,
      error: new Error('Remote signing cancelled by user'),
    });
  }

  /**
   * Get the current remote signer request (for displaying QR code)
   */
  public getRemoteSignerRequest(): RemoteSignerRequest | null {
    return this.currentState.remoteSignerRequest;
  }

  // ============ End Remote Signer Flow Methods ============

  /**
   * Clean up resources
   */
  public cleanup(): void {
    this.unsubscribeReviewLapse();
    this.userCancelled = false;
    this.cancelledFlowGeneration += 1;
    this.clearLedgerConnectionTimeout();

    // Abort any active signing process
    if (this.signingAbortController) {
      this.signingAbortController.abort();
      this.signingAbortController = null;
    }
    this.endLedgerFlowScope();
    this.teardownLedgerEventListeners();

    this.isSigningInProgress = false;
    this.stateListeners.length = 0;
    this.remoteBatchPlan = null;
    this.endReviewCapability();
    this.currentRequest = null;
    this.ledgerSigningInfo = null;
    this.userExplicitlyRejected = false;
    this.updateState(this.getInitialState());
  }
}

// Export hook for React components to use the controller
export const useTransactionAuthController = () => {
  const [controller] = useState(() => new TransactionAuthController());
  return controller;
};
