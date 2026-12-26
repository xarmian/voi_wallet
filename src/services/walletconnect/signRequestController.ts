import { SIGNED_THEN_LAPSED_BATCH_MESSAGE } from '@/services/auth/transactionAuthController';
import { redactError } from '@/utils/logRedaction';
import { holdReleased } from '@/utils/holdRelease';
import { flowLapsedSince } from '@/services/auth/flowLapse';
import {
  RequestCoordinator,
  type ExitReason,
  type RequestRef,
} from './requestCoordinator';
import { requestRefFor, requestExpiryOf } from './requestRefs';
import { buildSignedSummary, type SignedSummary } from './signedSummary';
import { requestVerifyOf } from './verifyContext';
import type { DappVerify } from './types';
import algosdk from 'algosdk';
import {
  WalletConnectService,
  type WalletTransaction,
} from '@/services/walletconnect';
import { MultiAccountWalletService } from '@/services/wallet';
import type { AccountMetadata, WalletAccount } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import {
  assertActiveNetwork,
  getActiveNetworkId,
} from '@/services/network/activeNetwork';
import {
  getNetworkConfig,
  isNetworkAvailable,
} from '@/services/network/config';
import {
  ensureActiveNetwork,
  type NetworkGate,
} from '@/services/network/ensureActiveNetwork';
import {
  reviewGrant,
  walletConnectRequestKey,
} from '@/services/auth/reviewGrant';
import type { WalletConnectSessionBinding } from '@/services/transactions/unifiedSigner';
import {
  getNetworkNameByChainId,
  getNetworkByChainId,
  formatAccountAddress,
} from './utils';
import { resolveV1Chain } from './v1/config';
import { describeNetworkMismatch, findNetworkMismatch } from './networkCheck';
import { WalletConnectV1Connections } from './v1';
import {
  registerNavigationCallbacks,
  type CallbackNavigation,
  type EndDescription,
} from '@/services/navigation/callbackRegistry';

export class WalletConnectLoadError extends Error {
  constructor(
    message: string,
    public reason: ExitReason
  ) {
    super(message);
  }
}

export interface SigningReviewParams {
  transactions: string[];
  account: WalletAccount;
  chainId: string;
  networkId: NetworkId;
  title: string;
  callbackId: string;
  walletConnect: {
    ref: RequestRef;
    transactions: WalletTransaction[];
    binding: WalletConnectSessionBinding;
    requestKey: string;
    dapp: { name?: string; url?: string; icon?: string } | undefined;
    /** This request's own Verify result (v2 only); absent when it has none. */
    verify?: DappVerify;
  };
  /** The request's network isn't active: its review shows the row first. */
  networkGate?: NetworkGate;
}

/** Thrown by a surface's takeNext when the place the next request would be shown is gone. */
export class NavigationTargetGoneError extends Error {
  constructor() {
    super('navigation target gone');
  }
}

export interface TakenRequest {
  /** The request now shown, or null when none was waiting. */
  request: unknown | null;
  /** Requests still queued after it. */
  remaining: number;
}

export interface SignRequestSurface {
  /** Show the signing review for this request. */
  presentReview(params: SigningReviewParams): void;
  /** Show how this request ended, as its result. */
  presentError(title: string, message?: string): void;
  /** Adopt the callback's live navigation, falling back when undefined. */
  adoptNavigation(nav: CallbackNavigation | undefined): void;
  /**
   * Take and present the next waiting request through the surface's queue.
   * Throws NavigationTargetGoneError when it cannot be shown because its place
   * is gone (the request then stays queued). It never touches reviewGrant: the
   * controller decides whether a signing permission survives. `signed` is
   * present only when the signed answer reached the dApp.
   */
  takeNext(signed?: SignedSummary): Promise<TakenRequest>;
  /** Leave the finished request when no successor is waiting. */
  leave(): void;
}

export interface SignRequestControllerDeps {
  requestEvent: unknown;
  version?: number;
  surface: SignRequestSurface;
  coordinator?: RequestCoordinator;
}

export class SignRequestController {
  private rejecting = false;
  // An outcome in flight also owns the answer, so onDismiss cannot abandon it.
  private settled = false;
  private handedOff = false;
  private advanced = false;
  private switchingNetwork = false;
  private binding: WalletConnectSessionBinding | null = null;
  private reviewParams: SigningReviewParams | null = null;
  private readonly ref: RequestRef;
  private readonly requestKey: string;
  private readonly requestEvent: any;
  private readonly version: number | undefined;
  private readonly surface: SignRequestSurface;
  private readonly coordinator: RequestCoordinator;

  constructor(deps: SignRequestControllerDeps) {
    this.requestEvent = deps.requestEvent;
    this.version = deps.version;
    this.surface = deps.surface;
    this.coordinator = deps.coordinator ?? RequestCoordinator.getInstance();
    this.ref = requestRefFor(this.requestEvent, this.version === 1 ? 1 : 2);
    this.requestKey = walletConnectRequestKey(
      this.requestEvent?.topic ?? '',
      this.requestEvent?.id ?? ''
    );
  }

  leave(): void {
    // Once handed off, the signing screen's onDismiss decides instead.
    if (!this.handedOff) {
      reviewGrant.leave(this.requestKey);
      this.forgetIfAbandoned();
    }
  }

  dispose(): void {
    if (!this.handedOff) reviewGrant.leave(this.requestKey);
  }

  private settleExit = (reason: ExitReason) => {
    const { coordinator, ref } = this;
    this.settled = true;
    void coordinator.settle(ref, reason);
  };

  private forgetIfAbandoned = () => {
    if (!this.settled) this.settleExit('abandoned');
  };

  start = async (): Promise<void> => {
    const { coordinator, ref, requestEvent, version, requestKey, surface } =
      this;
    try {
      const state = await coordinator.ensureOpen(
        ref,
        requestExpiryOf(requestEvent)
      );
      if (this.settled) return;
      // A close that lands while accounts load must end this request on the
      // surface, or it would wait on a review that never comes.
      let closedWhileLoading = false;
      const stopWatching =
        state === 'open'
          ? coordinator.subscribe(ref, () => {
              closedWhileLoading = true;
            })
          : () => {};
      if (state !== 'open') {
        this.settled = true;
        // The ending is the result's own text, not a toast beside it.
        if (state === 'expired' || state === 'handled') {
          surface.presentError(
            'Request ended',
            state === 'expired'
              ? 'Request expired. Try again in the dApp.'
              : 'Request already handled. Check the dApp before you try again.'
          );
        }
        await this.advanceAfterEnd();
        return;
      }
      // Load accounts
      let allAccounts: AccountMetadata[];
      try {
        allAccounts = await MultiAccountWalletService.getAllAccounts();
      } finally {
        stopWatching();
      }
      if (this.settled) return;
      if (closedWhileLoading) {
        this.settled = true;
        await this.advanceAfterEnd();
        return;
      }

      const eventParams = (requestEvent as any).params;
      if (!eventParams) {
        throw new WalletConnectLoadError(
          'Malformed request: missing params',
          'load-failed'
        );
      }

      const paramsWrapper = eventParams;
      const { request } = paramsWrapper;

      if (request.method === 'algo_signTxn') {
        // Support both WC param shapes: { txn: WalletTransaction[] } or [ WalletTransaction[] ]
        let txns: WalletTransaction[] | undefined;
        if (Array.isArray(request.params)) {
          txns = (request.params[0] as WalletTransaction[]) || [];
        } else if (request.params?.txn) {
          txns = request.params.txn as WalletTransaction[];
        }

        if (!txns || !Array.isArray(txns) || txns.length === 0) {
          throw new WalletConnectLoadError(
            'Malformed request: missing transactions array',
            'load-failed'
          );
        }

        // DR-7 / DR-11 / DR-14 — resolve the chain the REQUEST is scoped to.
        // This is deliberately the chain the dApp/session declares, never one
        // derived from the transaction bytes: deriving it from the bytes would
        // make the binding circular, and the signer's job is to verify that the
        // bytes match this chain.
        const requestChainId = paramsWrapper.chainId;
        let chainId: string;
        let chainNetworkId: NetworkId;

        if (version === 1) {
          const resolved = resolveV1Chain(Number(requestChainId));
          if (!resolved) {
            throw new WalletConnectLoadError(
              'This WalletConnect v1 session uses a network this wallet cannot ' +
                'identify (v1 sessions carry an ambiguous numeric chain id).',
              'load-failed'
            );
          }
          chainId = resolved.chainId;
          chainNetworkId = resolved.networkId;
        } else {
          if (typeof requestChainId !== 'string' || !requestChainId) {
            throw new WalletConnectLoadError(
              'Malformed request: missing chain id',
              'load-failed'
            );
          }
          const resolved = getNetworkByChainId(requestChainId);
          if (!resolved) {
            throw new WalletConnectLoadError(
              'This request targets a network this wallet does not support.',
              'unsupported-chain'
            );
          }
          chainId = requestChainId;
          chainNetworkId = resolved;
        }

        // DR-5 / DR-14 — the accounts the LIVE session approved for THIS chain,
        // as full CAIP-10 strings. Empty means absent / expired / disconnected /
        // topic-mismatched, which is a rejection: local accounts are never
        // substituted for the session's.
        const requestTopic = (requestEvent as any).topic as string | undefined;
        const approvedAccounts = requestTopic
          ? WalletConnectService.getInstance().getApprovedAccountsForChain(
              requestTopic,
              chainId
            )
          : [];

        if (approvedAccounts.length === 0) {
          throw new WalletConnectLoadError(
            'This dApp session has no approved account on ' +
              `${getNetworkNameByChainId(chainId)}. Reconnect the session and try again.`,
            'unsupported-accounts'
          );
        }

        const binding: WalletConnectSessionBinding = {
          topic: requestTopic!,
          chainId,
          networkId: chainNetworkId,
          approvedAccounts,
        };
        this.binding = binding;

        // DR-7: transactions for another network end the request here, before
        // anyone reviews it or enters a PIN. The signer checks them again.
        const mismatch = findNetworkMismatch(txns, chainNetworkId);
        if (mismatch) {
          throw new WalletConnectLoadError(
            describeNetworkMismatch(
              mismatch,
              chainNetworkId,
              version === 1 ? requestChainId : undefined
            ),
            'unsupported-chain'
          );
        }

        // Choose the account to review. DR-13 keeps signing eligibility narrow —
        // only the REVIEWED account signs — so this must pick an account that is
        // both ours and session-approved for this chain, rather than defaulting
        // to `allAccounts[0]` (which would review one account and then decline
        // every entry). The first eligible sender in the group wins; a group
        // whose first entry is a pool/logic-sig transaction still resolves to
        // the user's own account further down the list.
        let signingAccount: AccountMetadata | undefined;
        for (const wtxn of txns) {
          let senderAddress: string | null = null;
          try {
            const txn = algosdk.decodeUnsignedTransaction(
              Buffer.from(wtxn.txn, 'base64')
            );
            if (txn.sender?.publicKey) {
              senderAddress = algosdk.encodeAddress(txn.sender.publicKey);
            }
          } catch {
            // Pre-signed / undecodable entry — it names no signer of ours.
            continue;
          }

          if (!senderAddress) {
            continue;
          }
          if (
            !approvedAccounts.includes(
              formatAccountAddress(chainId, senderAddress)
            )
          ) {
            continue;
          }
          const match = allAccounts.find(
            (acc) => acc.address === senderAddress
          );
          if (match) {
            signingAccount = match;
            break;
          }
        }

        if (!signingAccount) {
          // No account this session approved on this chain is available to sign
          // (e.g. every account was removed after the session was approved).
          // Surface an explicit error rather than stranding the user on an
          // empty review screen or reviewing an account that cannot sign.
          throw new WalletConnectLoadError(
            'No account available to sign this request',
            'unsupported-accounts'
          );
        }

        // Register callbacks in the callback registry to avoid serialization warnings
        const callbackId = registerNavigationCallbacks({
          onSuccess: async (result, nav) => {
            surface.adoptNavigation(nav);
            // Leaving the app no longer ends the request: its answer goes out.
            const release = coordinator.holdConnection(ref);
            try {
              await this.handleWalletConnectSuccess(result);
            } finally {
              release();
            }
          },
          onReject: async (nav) => {
            surface.adoptNavigation(nav);
            await this.reject();
          },
          onSwitchNetwork: async (nav) => {
            surface.adoptNavigation(nav);
            await this.switchAndReview();
          },
          onEnd: async (reason, nav, shown) => {
            surface.adoptNavigation(nav);
            await this.endAndAdvance(reason, shown);
          },
          onDismiss: this.forgetIfAbandoned,
        });

        this.handedOff = true;
        // The review is for the request's network; another one being active
        // puts a switch-or-reject row in front of the review content.
        const activeNetworkId = getActiveNetworkId();
        const networkGate: NetworkGate | undefined =
          chainNetworkId === activeNetworkId
            ? undefined
            : {
                networkId: chainNetworkId,
                activeNetworkId,
                canSwitch: isNetworkAvailable(chainNetworkId),
              };
        // The request's own Verify result, never the proposal's or the session's.
        const verify = requestVerifyOf(requestEvent, version);
        const signingParams: SigningReviewParams = {
          // Display bytes. `walletConnect.transactions` below is the authority
          // for both review and signing; this stays index-aligned with it.
          transactions: txns.map((wtxn) => wtxn.txn),
          // Nav param is typed WalletAccount (legacy); the screen coerces it back
          // to AccountMetadata at runtime. Matches the existing cast pattern used
          // by the other callers of this route (e.g. SwapScreen).
          account: signingAccount as unknown as WalletAccount,
          chainId,
          networkId: chainNetworkId,
          title: 'WalletConnect Request',
          callbackId,
          // DR-15: the real ARC-0001 entries (signers / authAddr / msig) plus
          // the session + chain the signer must bind every entry to.
          walletConnect: {
            ref,
            transactions: txns,
            binding,
            requestKey,
            dapp: (() => {
              const metadata = WalletConnectService.getInstance()
                .getActiveSessions()
                .find(
                  (session) => session.topic === requestTopic
                )?.peerMetadata;
              return metadata
                ? {
                    name: metadata.name,
                    url: metadata.url,
                    icon: metadata.icons?.[0],
                  }
                : undefined;
            })(),
            ...(verify ? { verify } : {}),
          },
          ...(networkGate && { networkGate }),
        };
        this.reviewParams = signingParams;
        surface.presentReview(signingParams);
      } else {
        // The normal path (algo_signTxn) always navigates away to
        // UniversalTransactionSigning above; any other method has no review UI on
        // this screen, so fail explicitly instead of leaving a blank screen.
        throw new WalletConnectLoadError(
          `Unsupported request method: ${request.method}`,
          'unsupported-method'
        );
      }
    } catch (error) {
      reviewGrant.leave(requestKey);
      console.error('Failed to load transaction request:', redactError(error));
      const reason =
        error instanceof WalletConnectLoadError ? error.reason : 'load-failed';
      this.settleExit(reason);
      // Only our own fixed load-error copy reaches the result. An unsupported
      // method's text names the dApp's method, and any other error's text is
      // arbitrary, so both get fixed copy instead.
      if (
        error instanceof WalletConnectLoadError &&
        error.reason !== 'unsupported-method'
      )
        surface.presentError(error.message);
      else
        surface.presentError(
          "Couldn't open this request",
          error instanceof WalletConnectLoadError
            ? "This wallet can't handle this kind of request."
            : 'Try again in the dApp.'
        );
    }
  };

  private handleWalletConnectSuccess = async (result: any) => {
    const { coordinator, ref, requestEvent, version, surface } = this;
    // Reserve this outcome while recording and publishing the signed response.
    this.settled = true;
    if (result?.signedTransactions) {
      let won: boolean;
      try {
        won = await coordinator.decide(ref, 'approved');
      } catch {
        await coordinator.sendError(ref, 'lapsed');
        this.settled = true;
        surface.presentError(
          'Request ended',
          'Your approval could not be recorded, so nothing was sent to the dApp. Try again in the dApp.'
        );
        return;
      }
      if (!won) {
        surface.presentError('Request ended', SIGNED_THEN_LAPSED_BATCH_MESSAGE);
        reviewGrant.revoke();
        if (!this.rejecting) {
          this.rejecting = true;
          await this.advanceAfterEnd();
        }
        return;
      }
      // A request with no review grant that locked or went to the background
      // after signing answers 'lapsed' and returns nothing (TASK-531). No await
      // between this check and the response call.
      if (flowLapsedSince(result.lapseEpoch)) {
        await coordinator.sendError(ref, 'lapsed');
        surface.presentError('Request ended', SIGNED_THEN_LAPSED_BATCH_MESSAGE);
        reviewGrant.revoke();
        if (!this.rejecting) {
          this.rejecting = true;
          await this.advanceAfterEnd();
        }
        return;
      }
      // Signatures go back only while the request's network is active. No
      // await between this check and the response call either.
      const networkChanged = this.networkChangedSinceReview();
      if (networkChanged) {
        await coordinator.sendError(ref, 'lapsed');
        surface.presentError('Request ended', networkChanged.message);
        reviewGrant.revoke();
        if (!this.rejecting) {
          this.rejecting = true;
          await this.advanceAfterEnd();
        }
        return;
      }
      let responseSent = false;
      try {
        // Use v1 client for v1 requests, otherwise use v2
        if (version === 1) {
          // Handle v1 response
          await WalletConnectV1Connections.getInstance().approveRequest(
            (requestEvent as any).topic,
            (requestEvent as any).id,
            result.signedTransactions
          );
        } else {
          // Handle v2 response
          const wcService = WalletConnectService.getInstance();
          await wcService.respondToRequest(
            (requestEvent as any).topic,
            (requestEvent as any).id,
            result.signedTransactions
          );
        }
        responseSent = true;
        this.rejecting = true;

        // What the answer carried, read from its own bytes once it was sent.
        // Synchronous and never throws.
        const summary = buildSignedSummary({
          signed: result.signedTransactions,
          reviewed: result.reviewed,
          networkId: this.binding!.networkId,
        });
        // The answer is out. Leave the screen only once the finger is off the
        // hold button, or the person's next tap would be lost.
        await holdReleased();
        await this.advanceAfterEnd(summary);
      } catch (error) {
        if (!responseSent) {
          await coordinator.sendError(ref, 'lapsed');
        }
        reviewGrant.revoke();
        console.error(
          'Failed to respond to WalletConnect:',
          redactError(error)
        );
        // Fixed copy: transport error text never reaches the result.
        if (responseSent) surface.presentError('Request ended');
        else
          surface.presentError(
            "Couldn't send to the dApp",
            'The signed result could not be sent to the dApp. Check the dApp, then try again there if you still need it.'
          );
      }
    } else {
      // Handle signing failure: nothing was sent to the dApp.
      this.settleExit('sign-failed');
      reviewGrant.revoke();
      surface.presentError(
        'Signing failed',
        "Couldn't sign. Nothing was sent to the dApp. Try again in the dApp."
      );
    }
  };

  reject = async (): Promise<void> => {
    await this.endAndAdvance('declined');
  };

  /** The error when the request's network is no longer the active one. */
  private networkChangedSinceReview(): Error | null {
    try {
      if (!this.binding) throw new Error('Request has no network binding');
      assertActiveNetwork(this.binding.networkId);
      return null;
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  /**
   * Switch and review: make the request's network active, then present the
   * review without the row. A failed switch keeps the row with its error, so
   * Reject stays available. Nothing is presented once the request has ended.
   * The target is the request's own binding, not the gate it was presented
   * with: the screen shows the row whenever another network becomes active.
   */
  private switchAndReview = async (): Promise<void> => {
    const params = this.reviewParams;
    const networkId = this.binding?.networkId;
    if (
      !params ||
      !networkId ||
      !isNetworkAvailable(networkId) ||
      this.settled ||
      this.switchingNetwork
    )
      return;
    this.switchingNetwork = true;
    let error: string | undefined;
    try {
      await ensureActiveNetwork(networkId);
    } catch (switchError) {
      console.warn(
        'Network switch for a request failed:',
        redactError(switchError)
      );
      error = `Couldn't switch to ${getNetworkConfig(networkId).name}. Try again, or reject the request.`;
    } finally {
      this.switchingNetwork = false;
    }
    if (this.settled || this.reviewParams !== params) return;
    this.reviewParams = error
      ? {
          ...params,
          networkGate: {
            networkId,
            activeNetworkId: getActiveNetworkId(),
            canSwitch: true,
            error,
          },
        }
      : { ...params, networkGate: undefined };
    this.surface.presentReview(this.reviewParams);
  };

  // Keep the guard set through removal: coordinator echoes and later ends do
  // not take a second queued request, even after the first advance completes.
  // `shown` is the review's description of the ending, shown as the result.
  // It goes on the card in the same turn as the close, not after the dApp is
  // answered: that answer can take a relay round trip, and the person may
  // leave the card meanwhile.
  private endAndAdvance = async (
    reason: ExitReason = 'declined',
    shown?: EndDescription
  ) => {
    const { coordinator, ref } = this;
    if (this.rejecting) return;
    this.rejecting = true;
    this.settled = true;
    const settling = coordinator.settle(ref, reason);
    if (shown) this.surface.presentError(shown.title, shown.message);
    await settling;
    await this.advanceAfterEnd();
  };

  /**
   * Take the next queued request through the surface and decide what happens
   * to this request's signing permission. A normal unlock mints one permission
   * per request waiting at that moment; a gate unlock covers only its own
   * request. Leaving this request ends only its own permission. A failed take
   * revokes, because the sitting can no longer be trusted to match the queue.
   * The error still propagates, except when the target is gone.
   */
  private takeNextRequest = async (
    signed?: SignedSummary
  ): Promise<'advanced' | 'empty' | 'target-gone'> => {
    const { surface, requestKey } = this;
    let taken: TakenRequest;
    try {
      taken = await surface.takeNext(signed);
      if (!taken.request) reviewGrant.leave(requestKey);
    } catch (error) {
      reviewGrant.revoke();
      if (error instanceof NavigationTargetGoneError) return 'target-gone';
      throw error;
    }
    return taken.request ? 'advanced' : 'empty';
  };

  /** `signed` is present only when the signed answer reached the dApp. */
  private advanceAfterEnd = async (signed?: SignedSummary) => {
    const { surface } = this;
    if (this.advanced) return;
    this.advanced = true;
    const nextRequest = await this.takeNextRequest(signed);
    if (nextRequest === 'target-gone') return;
    if (nextRequest === 'empty') {
      surface.leave();
    }
  };
}
