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
  type V1PairingFailure,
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
  V1_REPEAT_WAIT_MS,
  V1_REPEAT_WITHIN_MS,
  V1_REPLACE_AFTER_BACKGROUND_MS,
  WC_V1_SESSION_STORAGE_KEY,
} from './config';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { describePeerMethod } from './peerLabels';
import {
  putSessionKey,
  removeSessionKey,
  type V1SessionKey,
} from './sessionKeyStore';
import { deleteV1Session } from './sessionCleanup';

/** The last answer that was published: an approval, or signatures. */
interface LastAnswer {
  topic: string;
  /** Encrypted, exactly as it was sent. */
  payload: string;
  sentAt: number;
  /** The app was in the background since: it is to be sent once more. */
  due: boolean;
}

/** Who the wallet is on a connection: an approval and an update say the same. */
const walletIdentity = ({
  clientId,
  clientMeta,
}: Pick<WalletConnectV1SessionData, 'clientId' | 'clientMeta'>) => ({
  peerId: clientId,
  peerMeta: clientMeta ?? DEFAULT_PEER_META,
});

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
  private ended = false;
  // Set by the one approval a connection can have. When that fails, the review
  // answers with a decline, which ends the connection.
  private approving = false;
  // Since when the app is in the background (ms): no socket is opened. It is
  // closed once nothing holds it for an answer.
  private pausedAt: number | null = null;
  private socketPaused = false;
  private holds = new Set<() => void>();
  // The requests that were refused here. One that the bridge kept comes again
  // on every join.
  private refused = new Set<string>();
  // In memory only: never stored, never logged.
  private lastAnswer: LastAnswer | null = null;
  private repeatTimer: ReturnType<typeof setTimeout> | null = null;
  // How long the last socket took to open (ms).
  private openTook = 0;
  // Every message that has arrived here, still encrypted. The bridge hands the
  // same bytes over again on a join, and a new message never has them.
  private arrived = new Set<string>();
  // Counts what is new from the website, here and on its other connections,
  // and holds what the count was at each request.
  private news = 0;
  private askedAt = new Map<string, number>();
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
   * `restored`. Resolves when the first socket has opened or failed. After a
   * failure the socket goes on trying: a pairing ends with PAIRING_FAILED when
   * that is over, and a restored connection stays.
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
      } else {
        // Every connection has its own client id: the same one again would let
        // two dApps see that they talk to the same wallet.
        this.clientId = await generateClientId();
        this.assertOpen();
      }

      const socket = new WalletConnectV1WebSocket(config.bridge);
      this.socket = socket;
      // A restored connection can wait for the next reopen(), a pairing can't.
      socket.retryNormalClose = !restored;
      socket.onError(() => {
        console.error('WC v1 Client: The bridge can not be reached');
        this.failPairing('unreachable');
      });
      this.listen(socket, config.topic);
      this.listen(socket, this.clientId);
      // Told once, when the wallet is back; a later reopen tells nothing.
      let told = !restored;
      socket.onOpen((tookMs) => {
        this.openTook = tookMs;
        this.waitToRepeat();
        if (told) return;
        told = true;
        void this.tellOnline();
      });

      // The handshake topic is dead after the approval, so a restored
      // connection subscribes to its client id only. Sent when the socket opens.
      socket.subscribeToTopic(restored ? this.clientId : config.topic);
      this.pauseSocket();
      await socket.connect();
    } catch {
      console.warn('WC v1 Client: Connection is not open yet');
      // Without a socket there is nothing that goes on trying.
      if (!this.socket) this.failPairing('unreachable');
    }
  }

  private listen(socket: WalletConnectV1WebSocket, topic: string): void {
    socket.onTopicMessage(topic, (payload) => {
      void this.handleMessage(payload);
    });
  }

  /** Whether the bridge is reached now. */
  isBridgeOpen(): boolean {
    return this.socket?.isConnected() === true;
  }

  /**
   * Open the socket again where needed (see ReopenReason). When the network it
   * was opened on is gone, an answer waits for the new socket. In the
   * background only that opens one, and only for a socket held for an answer.
   */
  reopen(reason?: ReopenReason): void {
    if (this.ended) return;
    if (reason === 'network') {
      if (!this.socketPaused) this.socket?.resume(reason);
    } else if (this.pausedAt === null) {
      this.socket?.reopen(reason);
    }
  }

  /**
   * The app goes to the background. A message given to a socket that is open
   * there is lost when the app is frozen or ended, while the bridge keeps what
   * is published without a socket. So the socket closes, at once or when the
   * answer that is being sent is out, and stays closed until resume().
   */
  pause(): void {
    // Only the first return counts.
    if (this.lastAnswer?.due) this.forgetAnswer();
    this.pausedAt ??= Date.now();
    this.pauseSocket();
  }

  /**
   * The app is back: open the socket again. One that was held open for a long
   * time may be dead, so another one takes over from it.
   */
  resume(): void {
    if (this.pausedAt === null) return;
    const reason = this.isLongPaused() ? 'replace' : 'check';
    this.pausedAt = null;
    this.socketPaused = false;
    if (this.ended) return;
    if (this.lastAnswer) this.lastAnswer.due = true;
    this.socket?.resume(reason);
    // A socket that stayed open does not open again.
    if (this.socket?.isNewestOpen()) this.waitToRepeat();
  }

  /** The answer to request `id` is out. With newer news it is not repeated. */
  private rememberAnswer(
    id: number | string,
    topic: string,
    payload: string
  ): void {
    this.forgetAnswer();
    if (this.askedAt.get(String(id)) !== this.news) return;
    this.lastAnswer = { topic, payload, sentAt: Date.now(), due: false };
  }

  /**
   * The website has something new: neither its last answer nor one to an
   * earlier request, still to be given, is sent again.
   */
  noteNews(): void {
    this.news += 1;
    this.forgetAnswer();
  }

  private forgetAnswer(): void {
    this.lastAnswer = null;
    this.clearRepeatTimer();
  }

  private clearRepeatTimer(): void {
    if (this.repeatTimer) clearTimeout(this.repeatTimer);
    this.repeatTimer = null;
  }

  /**
   * A socket is open: send the answer that is due after a wait. The bridge
   * hands over first what it kept, and a newer request in there comes before
   * the repeat, or the person could pay twice.
   */
  private waitToRepeat(): void {
    const answer = this.lastAnswer;
    if (!answer?.due) return;
    this.clearRepeatTimer();
    this.repeatTimer = setTimeout(
      () => {
        this.repeatTimer = null;
        this.repeatAnswer(answer);
      },
      Math.max(V1_REPEAT_WAIT_MS, this.openTook)
    );
  }

  /**
   * Publish `answer` once more, for a dApp whose connection was dead the first
   * time. A dApp that has it ignores it.
   */
  private repeatAnswer(answer: LastAnswer): void {
    if (this.lastAnswer !== answer || this.ended || this.pausedAt !== null)
      return;
    const age = Date.now() - answer.sentAt;
    if (age < 0 || age > V1_REPEAT_WITHIN_MS) {
      this.forgetAnswer();
      return;
    }
    // It stays due, for the next open.
    if (!this.socket?.isNewestOpen()) return;
    this.forgetAnswer();
    try {
      this.socket.publishToTopic(answer.topic, answer.payload);
    } catch {
      console.warn('WC v1 Client: Failed to send the last answer again');
    }
  }

  private isLongPaused(): boolean {
    return (
      this.pausedAt !== null &&
      Date.now() - this.pausedAt >= V1_REPLACE_AFTER_BACKGROUND_MS
    );
  }

  /** A connection that is ending closes its socket itself. */
  private pauseSocket(): void {
    if (this.pausedAt === null || this.holds.size > 0 || this.ended) return;
    this.socketPaused = true;
    this.socket?.pause();
  }

  /**
   * Keep the socket open for an answer, also when the app goes to the
   * background. The returned function, called when the answer is out or has
   * failed, ends that.
   */
  holdSocket(): () => void {
    const release = () => {
      if (this.holds.delete(release)) this.pauseSocket();
    };
    this.holds.add(release);
    return release;
  }

  /**
   * Resolves when an answer can be sent, or when that can't be waited for. A
   * refusal that finds the socket closed in the background waits for the
   * return.
   */
  private ready(socket: WalletConnectV1WebSocket): Promise<void> {
    // The app was frozen and goes on before it hears of its return: the socket
    // that was held may be dead.
    if (!this.socketPaused && this.isLongPaused()) {
      this.pausedAt = Date.now();
      socket.resume('replace');
    }
    return socket.ready();
  }

  /**
   * Throws when the socket is closed in the background. An approval does not
   * wait for the return, which may be much later: the wallet may be locked.
   */
  private assertNotAway(): void {
    if (this.socketPaused) throw new Error('WebSocket not connected');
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
    if (this.approving) throw new Error('Connection was already approved');
    this.approving = true;
    const config = this.config;
    const socket = this.socket;
    const clientId = this.clientId;
    const pending = this.sessionData;
    const release = this.holdSocket();

    try {
      this.assertNotAway();
      const offered = v1ProposalChains(pending.chainId);
      const chain =
        pickedChain ?? (offered.length === 1 ? offered[0].chainId : null);
      const responseChainId =
        chain === null ? null : v1SessionChainId(pending.chainId, chain);
      if (chain === null || responseChainId === null)
        throw new Error('Unsupported v1 chain');
      const { peerId, peerMeta } = walletIdentity({
        clientId,
        clientMeta: pending.clientMeta,
      });
      const selected = (
        await MultiAccountWalletService.getAllAccounts()
      ).filter((account) => accounts.includes(account.address));
      this.assertOpen();
      const eligibility = await resolveProposalEligibility(selected, [chain]);
      this.assertOpen();
      if (eligibility.some((result) => result.errorChains.length))
        console.error('Signing authority probe failed for v1 proposal');
      // An older wallet can hold two entries for one address: share it once.
      accounts = [
        ...new Set(
          eligibility
            .filter((result) => result.eligibleChains.length)
            .map(({ account }) => account.address)
        ),
      ];
      if (!accounts.length) throw new Error('No signable accounts available');
      // The answer and the stored session carry the same chain id: the one the
      // dApp requested, unless the person picked another network for it.
      const response = createSessionApprovalResponse(
        this.handshakeId,
        true,
        responseChainId,
        accounts,
        peerMeta,
        peerId
      );

      // Encrypt and send response
      const encryptedResponse = await encryptResponse(response, config.key);
      await this.ready(socket);
      this.assertOpen();

      // Subscribe to OUR clientId topic - this is where dApp will send algo_signTxn requests!
      // The dApp sends requests to this.peerId (which is OUR clientId from their perspective)
      // No timer may come between this and the answer: Android runs none while
      // the app is in the background.
      socket.subscribeToTopic(clientId);

      // WalletConnect v1 protocol: responses go to peerId topic ONLY
      // Per WalletConnect client source: _sendResponse uses this.peerId as topic
      // The dApp subscribes to its clientId (peerId) and listens there for responses
      socket.publishToTopic(pending.peerId, encryptedResponse);
      this.rememberAnswer(requestId, pending.peerId, encryptedResponse);
      // The one answer of a pairing is out, so nothing holds the socket any
      // more, not even the caller: what the dApp asks next is not to be lost
      // while the session is stored.
      this.holds.clear();
      this.pauseSocket();

      // Update session data
      this.sessionData = {
        ...pending,
        connected: true,
        accounts,
        chainId: responseChainId,
        clientId,
        clientMeta: peerMeta,
        updatedAt: Date.now(),
      };

      // Store session
      await this.storeSession();
    } catch (error) {
      console.error('WC v1 Client: Failed to approve session');
      throw error;
    } finally {
      release();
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
    const release = this.holdSocket();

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
      await this.ready(socket);
      this.assertOpen();
      socket.publishToTopic(responseTopic, encryptedResponse);
    } catch (error) {
      console.error('WC v1 Client: Failed to reject session');
      throw error;
    } finally {
      await this.disconnect();
      release();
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
          // An older version could store an address twice.
          accounts: [...new Set(sessionData.accounts)],
          ...walletIdentity(sessionData),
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
    const release = this.holdSocket();

    try {
      this.assertNotAway();
      const response = createSignTxnResponse(requestId, signedTxns);

      // Encrypt and send response to peerId topic
      const encryptedResponse = await encryptResponse(response, key);
      await this.ready(socket);
      this.assertOpen();
      socket.publishToTopic(responseTopic, encryptedResponse);
      this.rememberAnswer(requestId, responseTopic, encryptedResponse);
    } catch (error) {
      console.error('WC v1 Client: Failed to approve request');
      throw error;
    } finally {
      release();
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
    const release = this.holdSocket();

    try {
      const response = createErrorResponse(
        requestId,
        WC_ERROR_CODES.USER_REJECTED,
        reason || 'User rejected the request'
      );

      // Encrypt and send response to appropriate topic
      const encryptedResponse = await encryptResponse(response, key);
      await this.ready(socket);
      this.assertOpen();
      socket.publishToTopic(responseTopic, encryptedResponse);
    } catch (error) {
      console.error('WC v1 Client: Failed to reject request');
      throw error;
    } finally {
      release();
    }
  }

  /** Refuse a request that nobody is shown, once however often it comes. */
  private async refuse(id: number, reason: string): Promise<void> {
    const key = String(id);
    if (this.refused.has(key)) return;
    this.refused.add(key);
    try {
      await this.rejectRequest(id, reason);
    } catch (error) {
      this.refused.delete(key);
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
    this.forgetAnswer();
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
    this.forgetAnswer();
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
  private failPairing(reason: V1PairingFailure): void {
    if (this.ended || this.sessionData) return;
    this.emit(WalletConnectV1Event.PAIRING_FAILED, { reason });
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
    return this.sessionData?.connected === true && this.isBridgeOpen();
  }

  /**
   * Handle incoming message
   */
  private async handleMessage(payloadString: string): Promise<void> {
    try {
      if (!this.config) {
        console.error('WC v1 Client: No config available');
        return;
      }
      if (this.ended) return;

      // Before it is read: a repeat that is due must not go out meanwhile.
      const isNew = !this.arrived.has(payloadString);
      if (isNew) {
        this.arrived.add(payloadString);
        this.noteNews();
      }
      const { news } = this;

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
      if (isNew) this.askedAt.set(String(request.id), news);

      // Handle different request types
      if (isSessionRequest(request)) {
        // A connection serves its first session request only. Another network
        // or dApp needs a new link.
        if (this.sessionData) return;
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
        await this.refuse(request.id, `Unsupported method: ${request.method}`);
      }
    } catch {
      console.error('WC v1 Client: Failed to handle message');
      this.failPairing('unanswered');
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
    if (this.socket) this.socket.retryNormalClose = false;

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
      await this.refuse(request.id, 'Invalid request format');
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
   * secure storage.
   *
   * ORDERING IS LOAD-BEARING. The secure key is written FIRST and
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
