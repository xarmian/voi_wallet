/**
 * WalletConnect v1 Client
 * One WalletConnect v1 connection: one topic, one key, one peer, one socket.
 */

import { MultiAccountWalletService } from '@/services/wallet';
import { resolveProposalEligibility } from '../utils';
import { EventEmitter } from 'events';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  WalletConnectV1SessionConfig,
  WalletConnectV1SessionData,
  WalletConnectV1SessionRequest,
  WalletConnectV1Event,
  AlgoSignTxnRequest,
  WalletConnectV1PersistedSession,
} from './types';
import { WalletConnectV1WebSocket, type ReopenReason } from './websocket';
import { generateClientId } from './crypto';
import {
  parseEncryptedPayload,
  decryptRequest,
  encryptResponse,
  isSessionRequest,
  isAlgoSignTxnRequest,
  isSessionEndedUpdate,
  createSessionApprovalResponse,
  createSessionUpdateMessage,
  createSignTxnResponse,
  createErrorResponse,
  parseSessionRequest,
  validateAlgoSignTxnRequest,
  extractTransactionsFromRequest,
  SESSION_ENDED_UPDATE,
  WC_ERROR_CODES,
} from './protocol';
import {
  DEFAULT_PEER_META,
  v1PeerMeta,
  v1ProposalChains,
  v1SessionChainId,
  WC_V1_SESSION_STORAGE_KEY,
} from './config';
import { redactError } from '@/utils/logRedaction';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { describePeerMethod } from './peerLabels';
import {
  putSessionKey,
  removeSessionKey,
  type V1SessionKey,
} from './sessionKeyStore';
import { deleteV1Session } from './sessionCleanup';

/**
 * A client serves one connection and is used once: `connect` may be called one
 * time, and a client that has ended does nothing more. Ending happens at once,
 * so whatever awaited meanwhile stops before it publishes, shows or stores
 * anything.
 */
export class WalletConnectV1Client extends EventEmitter {
  private config: WalletConnectV1SessionConfig | null = null;
  private socket: WalletConnectV1WebSocket | null = null;
  private sessionData: WalletConnectV1SessionData | null = null;
  private clientId: string | null = null;
  private handshakeId: number = 0;
  private handshakeTopic: string | null = null;
  private ended = false;
  // A client made before or during a wipe never stores anything after it.
  private readonly epoch = wipeEpoch();
  // The store and the disconnect in progress: a delete waits for the store, so
  // that it comes last, and a wipe waits for both.
  private storing: Promise<boolean> | null = null;
  private disconnecting: Promise<void> | null = null;

  /**
   * `openKeys` gives the keys of every open connection, for the one case where
   * the stored ones can't be read (see putSessionKey).
   */
  constructor(private readonly openKeys: () => V1SessionKey[] = () => []) {
    super();
  }

  /**
   * Open the connection: for a new pairing, or for the stored session
   * `restored`. A pairing whose bridge can't be reached ends and throws. A
   * restored connection stays, and its socket goes on trying.
   */
  async connect(
    config: WalletConnectV1SessionConfig,
    restored?: WalletConnectV1SessionData
  ): Promise<void> {
    if (this.config || this.ended) {
      throw new Error('Connection was already used');
    }
    this.config = config;

    try {
      if (restored) {
        // The dApp publishes to the stored client id.
        this.sessionData = restored;
        this.clientId = restored.clientId;
        this.handshakeId = restored.handshakeId;
        this.handshakeTopic = restored.handshakeTopic;
      } else {
        // Every connection has its own client id: the same one again would let
        // two dApps see that they talk to the same wallet.
        this.clientId = await generateClientId();
        this.assertOpen();
      }

      const socket = new WalletConnectV1WebSocket(config.bridge);
      this.socket = socket;
      socket.onError((error) => {
        console.error('WC v1 Client: The bridge can not be reached');
        this.failPairing(error);
      });
      this.listen(socket, config.topic);
      this.listen(socket, this.clientId);
      if (restored) {
        // Told once, when the wallet is back; a later reopen tells nothing.
        let told = false;
        socket.onOpen(() => {
          if (told) return;
          told = true;
          void this.tellOnline();
        });
      }

      // The handshake topic is dead after the approval, so a restored
      // connection subscribes to its client id only. Sent when the socket opens.
      void socket.subscribeToTopic(restored ? this.clientId : config.topic);
      await socket.connect();
    } catch (error) {
      if (restored) {
        console.warn('WC v1 Client: Restored connection is not open yet');
        return;
      }
      console.error('WC v1 Client: Connection failed');
      this.destroy();
      throw error;
    }
  }

  private listen(socket: WalletConnectV1WebSocket, topic: string): void {
    socket.onTopicMessageWithMeta(topic, (payload, receivedOn) => {
      void this.handleMessage(payload, receivedOn);
    });
  }

  /** Open the socket again where needed (see ReopenReason). */
  reopen(reason?: ReopenReason): void {
    if (!this.ended) this.socket?.reopen(reason);
  }

  /**
   * Approve the session request `requestId` with accounts on `pickedChain`
   * (CAIP-2). Without a picked chain it goes through only when the request is
   * offered exactly one network.
   */
  async approveSession(
    accounts: string[],
    pickedChain: string | undefined,
    requestId: number | string
  ): Promise<void> {
    this.assertRequestHeld(requestId);
    if (!this.config || !this.socket || !this.clientId || !this.sessionData) {
      throw new Error('Client not connected');
    }
    const config = this.config;
    const socket = this.socket;
    const clientId = this.clientId;
    const pending = this.sessionData;

    try {
      const offered = v1ProposalChains(pending.chainId);
      const chain =
        pickedChain ?? (offered.length === 1 ? offered[0].chainId : null);
      const responseChainId =
        chain === null ? null : v1SessionChainId(pending.chainId, chain);
      if (chain === null || responseChainId === null)
        throw new Error('Unsupported v1 chain');
      const walletMeta = pending.clientMeta ?? DEFAULT_PEER_META;
      const selected = (
        await MultiAccountWalletService.getAllAccounts()
      ).filter((account) => accounts.includes(account.address));
      this.assertOpen();
      const eligibility = await resolveProposalEligibility(selected, [chain]);
      this.assertOpen();
      if (eligibility.some((result) => result.errorChains.length))
        console.error('Signing authority probe failed for v1 proposal');
      accounts = eligibility
        .filter((result) => result.eligibleChains.length)
        .map(({ account }) => account.address);
      if (!accounts.length) throw new Error('No signable accounts available');
      // The answer and the stored session carry the same chain id: the one the
      // dApp requested, unless the person picked another network for it.
      const response = createSessionApprovalResponse(
        this.handshakeId,
        true,
        responseChainId,
        accounts,
        walletMeta,
        clientId
      );

      // Encrypt and send response
      const encryptedResponse = await encryptResponse(response, config.key);
      this.assertOpen();

      // Subscribe to OUR clientId topic - this is where dApp will send algo_signTxn requests!
      // The dApp sends requests to this.peerId (which is OUR clientId from their perspective)
      await socket.subscribeToTopic(clientId);
      this.assertOpen();

      // WalletConnect v1 protocol: responses go to peerId topic ONLY
      // Per WalletConnect client source: _sendResponse uses this.peerId as topic
      // The dApp subscribes to its clientId (peerId) and listens there for responses
      socket.publishToTopic(pending.peerId, encryptedResponse);

      // Update session data
      this.sessionData = {
        ...pending,
        connected: true,
        accounts,
        chainId: responseChainId,
        clientId,
        clientMeta: walletMeta,
        updatedAt: Date.now(),
      };

      // Store session
      await this.storeSession();
    } catch (error) {
      console.error(
        'WC v1 Client: Failed to approve session',
        redactError(error)
      );
      throw error;
    }
  }

  /**
   * Reject the session request `requestId`, and end the connection whether or
   * not the answer could be sent. The dApp reads `message`; without one, that
   * the user rejected the session.
   */
  async rejectSession(
    requestId: number | string,
    message?: string
  ): Promise<void> {
    this.assertRequestHeld(requestId);
    if (!this.config || !this.socket || !this.clientId) {
      throw new Error('Client not connected');
    }
    const config = this.config;
    const socket = this.socket;
    // The dApp listens on its own client id (peerId) only, never on the
    // handshake topic, which is used just when its request named no client id.
    const responseTopic = this.sessionData?.peerId || config.topic;

    try {
      // Create rejection response
      const response = createSessionApprovalResponse(
        this.handshakeId,
        false,
        0,
        [],
        DEFAULT_PEER_META,
        this.clientId,
        message
      );

      // Encrypt and send response
      const encryptedResponse = await encryptResponse(response, config.key);
      this.assertOpen();
      socket.publishToTopic(responseTopic, encryptedResponse);
    } catch (error) {
      console.error(
        'WC v1 Client: Failed to reject session',
        redactError(error)
      );
      throw error;
    } finally {
      await this.disconnect();
    }
  }

  /** Tell the dApp of a restored session that the wallet is back. */
  private async tellOnline(): Promise<void> {
    const { config, socket, sessionData } = this;
    if (!config || !socket || !sessionData) return;
    try {
      const encryptedUpdate = await encryptResponse(
        createSessionUpdateMessage({
          approved: true,
          chainId: sessionData.chainId,
          accounts: sessionData.accounts,
        }),
        config.key
      );
      if (this.ended) return;
      socket.publishToTopic(
        sessionData.peerId || config.topic,
        encryptedUpdate
      );
    } catch {
      console.error('WC v1 Client: Failed to send session update');
    }
  }

  /** Throws once the connection has ended. */
  private assertOpen(): void {
    if (this.ended) throw new Error('Connection is no longer open');
  }

  /**
   * Throws when the session request being answered is not the one this client
   * holds, before anything is read or awaited for the answer.
   */
  private assertRequestHeld(requestId: number | string): void {
    this.assertOpen();
    if (
      !this.sessionData ||
      String(this.sessionData.handshakeId) !== String(requestId)
    ) {
      throw new Error('Session request is no longer held');
    }
  }

  /**
   * Approve transaction signing request.
   *
   * DR-12: `signedTxns` is the ARC-0001 response array and admits `null` in the
   * slots the wallet declined to sign. Pass it straight through — filtering or
   * stringifying a null would break the dApp's positional reassembly of the
   * group (and reintroduce the `apaa` class of failure).
   */
  async approveRequest(
    requestId: number,
    signedTxns: (string | null)[]
  ): Promise<void> {
    this.assertOpen();
    if (!this.config || !this.socket || !this.sessionData?.connected) {
      throw new Error('Client not connected');
    }
    const { key, topic: pairingTopic } = this.config;
    const socket = this.socket;
    const responseTopic = this.sessionData.peerId || pairingTopic;

    try {
      const response = createSignTxnResponse(requestId, signedTxns);

      // Encrypt and send response to peerId topic
      const encryptedResponse = await encryptResponse(response, key);
      this.assertOpen();
      socket.publishToTopic(responseTopic, encryptedResponse);
    } catch (error) {
      console.error(
        'WC v1 Client: Failed to approve request',
        redactError(error)
      );
      throw error;
    }
  }

  /**
   * Reject transaction signing request
   */
  async rejectRequest(requestId: number, reason?: string): Promise<void> {
    this.assertOpen();
    if (!this.config || !this.socket) {
      throw new Error('Client not connected');
    }
    const { key, topic: pairingTopic } = this.config;
    const socket = this.socket;
    // Use peerId topic if we have session data, otherwise use handshake topic
    const responseTopic = this.sessionData?.peerId || pairingTopic;

    try {
      const response = createErrorResponse(
        requestId,
        WC_ERROR_CODES.USER_REJECTED,
        reason || 'User rejected the request'
      );

      // Encrypt and send response to appropriate topic
      const encryptedResponse = await encryptResponse(response, key);
      this.assertOpen();
      socket.publishToTopic(responseTopic, encryptedResponse);
    } catch (error) {
      console.error(
        'WC v1 Client: Failed to reject request',
        redactError(error)
      );
      throw error;
    }
  }

  /**
   * End the session: tell the dApp, close the socket and delete what is stored.
   * It never rejects, and a second call waits for the first.
   */
  disconnect(): Promise<void> {
    return this.endSession({ byDapp: false });
  }

  private endSession(options: { byDapp: boolean }): Promise<void> {
    if (!this.disconnecting) {
      this.disconnecting = this.ended
        ? Promise.resolve()
        : this.finishSession(options.byDapp);
    }
    return this.disconnecting;
  }

  private async finishSession(byDapp: boolean): Promise<void> {
    // From here on nothing that still arrives is shown or answered.
    this.ended = true;
    const { config, socket, sessionData: session } = this;

    if (socket) {
      try {
        // Only an approved session has an end to tell the dApp about; a
        // declined proposal was already answered.
        if (!byDapp && config && session?.connected) {
          const encryptedUpdate = await encryptResponse(
            createSessionUpdateMessage(SESSION_ENDED_UPDATE),
            config.key
          );
          socket.publishToTopic(
            session.peerId || config.topic,
            encryptedUpdate
          );
        }
      } catch {
        // Best effort: the user's disconnect finishes without the dApp.
        console.error(
          'WC v1 Client: Failed to tell the dApp about the disconnect'
        );
      } finally {
        socket.destroy();
      }
    }

    // Only an approved session is stored. A store still running would write it
    // back after the delete, so the delete waits for it.
    if (config && session?.connected) {
      await this.storing;
      await deleteV1Session(config.topic);
    }

    this.socket = null;
    this.sessionData = null;
    if (byDapp && config) {
      this.emit(WalletConnectV1Event.SESSION_ENDED, { topic: config.topic });
    }
    this.emit(WalletConnectV1Event.CLOSED, {
      wasApproved: session?.connected === true,
    });
  }

  /**
   * End the connection at once, without telling the dApp or touching storage:
   * for a pairing that failed, and for a wipe, which removes the stored
   * sessions and their keys itself.
   */
  destroy(): void {
    const wasOpen = !this.ended;
    const wasApproved = this.sessionData?.connected === true;
    this.ended = true;
    this.socket?.destroy();
    this.socket = null;
    this.sessionData = null;
    if (wasOpen) this.emit(WalletConnectV1Event.CLOSED, { wasApproved });
  }

  /** Resolves, never rejects, when the storage work in progress has finished. */
  async storageSettled(): Promise<void> {
    await Promise.allSettled([this.storing, this.disconnecting]);
  }

  /** A pairing the dApp has not answered yet can't go on: say so and end it. */
  private failPairing(error: unknown): void {
    if (this.ended || this.sessionData || !this.config) return;
    const { topic } = this.config;
    this.emit(WalletConnectV1Event.PAIRING_FAILED, { topic, error });
    this.destroy();
  }

  /**
   * Get current session data
   */
  getSessionData(): WalletConnectV1SessionData | null {
    return this.sessionData;
  }

  /** The approved session, or null before the approval and once it has ended. */
  getOpenSession(): WalletConnectV1SessionData | null {
    return !this.ended && this.sessionData?.connected ? this.sessionData : null;
  }

  /**
   * Check if session is connected
   */
  isConnected(): boolean {
    return (
      this.sessionData?.connected === true &&
      this.socket?.isConnected() === true
    );
  }

  /**
   * Handle incoming message
   */
  private async handleMessage(
    payloadString: string,
    receivedOnTopic?: string
  ): Promise<void> {
    try {
      if (!this.config) {
        console.error('WC v1 Client: No config available');
        return;
      }
      if (this.ended) return;

      // Parse encrypted payload
      const encryptedPayload = parseEncryptedPayload(payloadString);
      if (!encryptedPayload) {
        console.error('WC v1 Client: Failed to parse encrypted payload');
        return;
      }

      // Decrypt request
      const request = await decryptRequest(encryptedPayload, this.config.key);
      if (!request) {
        // Silently ignore - could be a response message or invalid data
        return;
      }
      if (this.ended) return;

      // Handle different request types
      if (isSessionRequest(request)) {
        // A connection serves its first session request only. Another network
        // or dApp needs a new link.
        if (this.sessionData) return;
        // Store the topic we received this on - we'll respond on the same topic
        if (receivedOnTopic) {
          this.handshakeTopic = receivedOnTopic;
        }
        this.handleSessionRequest(request);
      } else if (isAlgoSignTxnRequest(request)) {
        await this.handleSignTxnRequest(request);
      } else if (isSessionEndedUpdate(request)) {
        // A proposal still awaiting an answer is not a session to end.
        if (this.sessionData?.connected) {
          await this.endSession({ byDapp: true });
        }
      } else {
        // `request.method` is arbitrary peer-controlled text. Pattern
        // redaction is NOT enough here: a peer can set `method` to the bare
        // session key, and bare hex is deliberately preserved by the redactor
        // (genesis hashes / txids). Truncation would not help either — a
        // truncated key is still leaked key material. So the value is only ever
        // echoed when it matches a KNOWN method name; anything else is reported
        // by length alone, which is all the diagnostics actually need.
        console.warn(
          'WC v1 Client: Unsupported method',
          describePeerMethod(request.method)
        );
        // Send error response for unsupported methods
        await this.rejectRequest(
          request.id,
          `Unsupported method: ${request.method}`
        );
      }
    } catch (error) {
      console.error('WC v1 Client: Failed to handle message');
      this.failPairing(error);
    }
  }

  /**
   * Handle session request
   */
  private handleSessionRequest(request: WalletConnectV1SessionRequest): void {
    const { peerId, peerMeta, chainId } = parseSessionRequest(request);
    const { topic, bridge, key } = this.config!;

    this.handshakeId = request.id;
    this.sessionData = {
      connected: false,
      accounts: [],
      chainId,
      bridge,
      key,
      clientId: this.clientId!,
      clientMeta: v1PeerMeta(chainId),
      peerId,
      peerMeta,
      handshakeId: request.id,
      handshakeTopic: topic,
    };

    // Emit session_request event for UI to handle
    this.emit(WalletConnectV1Event.SESSION_REQUEST, {
      topic,
      id: request.id,
      peerMeta,
      chainId,
    });
  }

  /**
   * Handle algo_signTxn request (ARC-25)
   */
  private async handleSignTxnRequest(
    request: AlgoSignTxnRequest
  ): Promise<void> {
    // Before the approval the dApp has no accounts to ask for.
    const session = this.sessionData;
    if (!session?.connected) return;

    if (!validateAlgoSignTxnRequest(request)) {
      console.error('WC v1 Client: Invalid algo_signTxn request');
      await this.rejectRequest(request.id, 'Invalid request format');
      return;
    }

    const transactions = extractTransactionsFromRequest(request);

    // Emit call_request event for UI to handle
    this.emit(WalletConnectV1Event.CALL_REQUEST, {
      topic: this.config!.topic,
      chainId: session.chainId,
      id: request.id,
      method: request.method,
      params: transactions,
    });
  }

  /** Resolves, never rejects, to whether the session was stored. */
  private storeSession(): Promise<boolean> {
    this.storing = this.writeSession();
    return this.storing;
  }

  /**
   * Persist the session: routing metadata to AsyncStorage, the symmetric key to
   * secure storage (PLAN-260).
   *
   * ORDERING IS LOAD-BEARING (DR-5/DR-5a). The secure key is written FIRST and
   * the metadata SECOND, so the metadata row is the commit record — a crash
   * between the two leaves an orphaned key with no pointer, never a pointer to a
   * key that was never written.
   *
   * If the metadata write then fails, the key is removed again, when this call
   * added it. The keys of other connections, which may have been written
   * meanwhile, stay.
   */
  private async writeSession(): Promise<boolean> {
    if (!this.sessionData || !this.config) {
      return false;
    }
    const { topic } = this.config;
    const { key, ...metadata } = this.sessionData;
    const persisted: WalletConnectV1PersistedSession = metadata;
    let added = false;

    try {
      added = await putSessionKey(topic, key, this.epoch, this.openKeys);
      // An end meanwhile: a disconnect deletes the key after this, and a wipe
      // has deleted the slot.
      if (this.ended || wipedSince(this.epoch)) return false;
      await AsyncStorage.setItem(
        `${WC_V1_SESSION_STORAGE_KEY}:${topic}`,
        JSON.stringify(persisted)
      );
      if (wipedSince(this.epoch)) {
        await deleteV1Session(topic);
        return false;
      }
      return true;
    } catch {
      console.error('WC v1 Client: Failed to store session');
      // After a wipe has started, also when deleting the slot failed.
      if (added || wipedSince(this.epoch)) {
        try {
          await removeSessionKey(topic);
        } catch {
          console.error('WC v1 Client: Failed to roll back session key');
        }
      }
      return false;
    }
  }
}
