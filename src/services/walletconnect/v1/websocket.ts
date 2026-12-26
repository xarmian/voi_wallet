/**
 * WebSocket Connection Manager for WalletConnect v1
 * Handles connection to the bridge server and message routing
 */

import {
  WalletConnectV1SocketMessage,
  WalletConnectV1MessageType,
} from './types';
import {
  WS_CONNECTION_TIMEOUT,
  WS_RECONNECT_DELAY,
  WS_MAX_RECONNECT_ATTEMPTS,
  WS_SUBSCRIBE_WAIT,
} from './config';

export type WebSocketMessageHandler = (payload: string) => void;
export type WebSocketErrorHandler = (error: Error) => void;
/** `tookMs` is the time from the creation of the socket to its open. */
export type WebSocketOpenHandler = (tookMs: number) => void;

/**
 * Why a connection is reopened:
 * - `check`: only a socket that is not open is opened again.
 * - `replace`: a socket that reads as open may be dead (a long background), so
 *   a second one is opened and takes over.
 * - `network`: as `replace`, and a socket still opening is replaced too: it was
 *   started on the network that is gone.
 */
export type ReopenReason = 'check' | 'replace' | 'network';

/**
 * One connection to a bridge. It normally holds one socket. While an open
 * socket is replaced it holds two: the old one stays in use until the new one
 * is open and subscribed, but ready() does not count it when it may be dead
 * (see resume). The handlers of any other socket do nothing.
 */
export class WalletConnectV1WebSocket {
  /** The socket in use. */
  private socket: WebSocket | null = null;
  /** The socket that takes over from `socket` once it is subscribed. */
  private opening: WebSocket | null = null;
  /** A socket that reads as open and may be dead: ready() does not count it. */
  private doubted: WebSocket | null = null;
  private bridgeUrl: string;
  private subscribedTopics: Set<string> = new Set();
  private reconnectAttempts = 0;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  // At most one socket is connecting at a time, so one timeout is enough.
  private connectionTimeout: ReturnType<typeof setTimeout> | null = null;
  private switchTimeout: ReturnType<typeof setTimeout> | null = null;
  // Callers of ready().
  private readyWaits = new Set<() => void>();
  // While set, no socket is opened.
  private paused = false;
  private ended = false;
  // Settles `connect()`: with the first open, the first failure, or destroy().
  private pendingConnect: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;

  // Event handlers
  private messageHandlers: Map<string, WebSocketMessageHandler> = new Map();
  private errorHandler: WebSocketErrorHandler | null = null;
  private openHandler: WebSocketOpenHandler | null = null;

  /**
   * Whether the bridge's normal closure (1000) of the socket in use is retried
   * like any other. When it is not, the next reopen() opens it again.
   */
  retryNormalClose = false;

  constructor(bridgeUrl: string) {
    // Convert HTTPS to WSS for WebSocket connection
    this.bridgeUrl = bridgeUrl
      .replace('https://', 'wss://')
      .replace('http://', 'ws://');
  }

  /**
   * Connect to the bridge server. Rejects when the first attempt fails; the
   * retries go on until destroy() is called or they are used up.
   */
  connect(): Promise<void> {
    if (this.ended) return Promise.reject(new Error('WebSocket closed'));
    return new Promise((resolve, reject) => {
      this.pendingConnect = { resolve, reject };
      if (!this.paused) this.openSocket();
    });
  }

  /**
   * Close the connection at once, after what was already sent on it, and open
   * no socket until resume().
   */
  pause(): void {
    if (this.ended || this.paused) return;
    this.paused = true;
    this.clearSocketTimers();
    this.clearReconnect();
    if (this.opening) this.letGo(this.opening);
    if (this.socket) this.letGo(this.socket);
  }

  /**
   * Open the connection again where needed: also without a pause(). With
   * `replace` and `network`, ready() waits for the socket that takes over.
   */
  resume(reason: ReopenReason = 'check'): void {
    this.paused = false;
    if (reason !== 'check') {
      // A socket that has opened and not taken over yet may be as dead by now
      // as the one before it. In the background the timer of its switch may
      // not run at all.
      if (this.isOpen(this.opening)) {
        this.clearSocketTimers();
        this.switchTo(this.opening);
      }
      this.doubted = this.socket;
    }
    this.reopen(reason);
  }

  /**
   * Resolves when a message can be sent, or when that can't be waited for: the
   * socket that was opening is lost, or none is opening. A paused connection is
   * waited for.
   */
  ready(): Promise<void> {
    const usable =
      this.isOpen(this.opening) ||
      (this.isOpen(this.socket) && this.socket !== this.doubted);
    const waits =
      !this.ended && !usable && (this.paused || this.connecting() !== null);
    if (!waits) return Promise.resolve();
    return new Promise((resolve) => this.readyWaits.add(resolve));
  }

  private settleReady(): void {
    const waits = [...this.readyWaits];
    this.readyWaits.clear();
    waits.forEach((resolve) => resolve());
  }

  /** The socket that is opening, if there is one. */
  private connecting(): WebSocket | null {
    if (this.opening) return this.opening;
    return this.socket?.readyState === WebSocket.CONNECTING
      ? this.socket
      : null;
  }

  private clearReconnect(): void {
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = null;
  }

  /**
   * Open the connection again where needed (see ReopenReason). It starts the
   * count of retries anew and never opens a second socket while one is opening.
   */
  reopen(reason: ReopenReason = 'check'): void {
    if (this.ended || this.paused) return;
    this.reconnectAttempts = 0;
    this.clearReconnect();

    const connecting = this.connecting();
    if (connecting) {
      if (reason !== 'network') return;
      this.letGo(connecting);
    } else if (reason === 'check' && this.isOpen(this.socket)) {
      return;
    }
    this.openSocket();
  }

  private isOpen(ws: WebSocket | null): ws is WebSocket {
    return ws?.readyState === WebSocket.OPEN;
  }

  /** Whether `ws` is the socket in use or the one that takes over from it. */
  private isHeld(ws: WebSocket): boolean {
    return ws === this.socket || ws === this.opening;
  }

  /** Stop holding `ws`, so that its handlers do nothing, and close it. */
  private letGo(ws: WebSocket): void {
    if (ws === this.opening) this.opening = null;
    if (ws === this.socket) this.socket = null;
    ws.close();
  }

  private clearSocketTimers(): void {
    if (this.connectionTimeout) clearTimeout(this.connectionTimeout);
    if (this.switchTimeout) clearTimeout(this.switchTimeout);
    this.connectionTimeout = null;
    this.switchTimeout = null;
  }

  private settleConnect(error?: Error): void {
    const pending = this.pendingConnect;
    this.pendingConnect = null;
    if (error) pending?.reject(error);
    else pending?.resolve();
  }

  private openSocket(): void {
    this.clearSocketTimers();
    const createdAt = Date.now();
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.bridgeUrl);
    } catch {
      console.error('WC v1 WebSocket: Failed to create socket');
      const error = new Error('WebSocket error');
      this.settleConnect(error);
      this.settleReady();
      // No retry follows. An open socket that was to be replaced stays in use.
      if (!this.isOpen(this.socket)) this.errorHandler?.(error);
      return;
    }

    // A socket that still reads as open stays in use until this one is ready.
    const inUse = this.socket;
    if (inUse?.readyState === WebSocket.OPEN) {
      this.opening = ws;
    } else {
      this.socket = ws;
      inUse?.close();
    }

    let established = false;

    this.connectionTimeout = setTimeout(() => {
      if (!this.isHeld(ws)) return;
      console.error('WC v1 WebSocket: Connection timeout');
      this.lost(ws, new Error('WebSocket connection timeout'));
    }, WS_CONNECTION_TIMEOUT);

    ws.onopen = () => {
      if (!this.isHeld(ws)) return;
      this.clearSocketTimers();
      established = true;
      this.reconnectAttempts = 0;
      this.subscribedTopics.forEach((topic) => this.sendSubscribe(ws, topic));
      if (ws === this.opening) {
        this.switchTimeout = setTimeout(
          () => this.switchTo(ws),
          WS_SUBSCRIBE_WAIT
        );
      }
      this.settleConnect();
      this.settleReady();
      this.openHandler?.(Date.now() - createdAt);
    };

    ws.onmessage = (event) => {
      if (!this.isHeld(ws)) return;
      this.handleMessage(event.data);
    };

    ws.onerror = () => {
      if (!this.isHeld(ws)) return;
      if (established) {
        console.warn(
          'WC v1 WebSocket: Error after established connection, awaiting close'
        );
        return;
      }
      console.error('WC v1 WebSocket: Error establishing connection');
      this.lost(ws, new Error('WebSocket error'));
    };

    ws.onclose = (event) => {
      if (!this.isHeld(ws)) return;
      this.lost(
        ws,
        new Error('WebSocket closed'),
        event.code !== 1000 || ws === this.opening || this.retryNormalClose
      );
    };
  }

  /** The new socket is subscribed: it takes over and the old one is closed. */
  private switchTo(ws: WebSocket): void {
    this.switchTimeout = null;
    if (ws !== this.opening) return;
    const old = this.socket;
    this.socket = ws;
    this.opening = null;
    old?.close();
  }

  /** A held socket failed to open, timed out or closed. */
  private lost(ws: WebSocket, error: Error, retry = true): void {
    // While another socket takes over, the old one closing changes nothing.
    if (ws === this.socket && this.opening) {
      this.letGo(ws);
      return;
    }
    this.clearSocketTimers();
    this.letGo(ws);
    if (this.socket) this.letGo(this.socket);
    if (retry) this.scheduleReconnect();
    this.settleConnect(error);
    this.settleReady();
  }

  /**
   * Close the connection for good and forget its handlers, topics and timers.
   */
  destroy(): void {
    this.ended = true;
    this.clearSocketTimers();
    this.clearReconnect();
    if (this.opening) this.letGo(this.opening);
    if (this.socket) this.letGo(this.socket);
    this.messageHandlers.clear();
    this.subscribedTopics.clear();
    this.errorHandler = null;
    this.openHandler = null;
    this.settleConnect(new Error('WebSocket closed'));
    this.settleReady();
  }

  /**
   * Subscribe to a topic on the bridge, now on every open socket and again on
   * every socket that opens later. What is published after it on the same
   * socket reaches the bridge after it, so there is nothing to wait for.
   */
  subscribeToTopic(topic: string): void {
    if (this.ended) return;
    this.subscribedTopics.add(topic);
    [this.socket, this.opening].forEach((ws) => {
      if (this.isOpen(ws)) this.sendSubscribe(ws, topic);
    });
  }

  private sendSubscribe(ws: WebSocket, topic: string): void {
    const message: WalletConnectV1SocketMessage = {
      topic,
      type: WalletConnectV1MessageType.SUB,
      payload: '',
      silent: false, // Try without silent flag - maybe bridge ignores silent subs
    };
    ws.send(JSON.stringify(message));
  }

  /**
   * Publish a message to a topic, on the newest open socket: while a socket is
   * being replaced, the old one may read as open and be dead.
   */
  publishToTopic(topic: string, payload: string): void {
    const ws = this.isOpen(this.opening) ? this.opening : this.socket;
    if (!this.isOpen(ws)) {
      console.error('WC v1 WebSocket: Cannot publish, not connected');
      throw new Error('WebSocket not connected');
    }

    const message: WalletConnectV1SocketMessage = {
      topic,
      type: WalletConnectV1MessageType.PUB,
      payload,
      silent: true,
    };
    ws.send(JSON.stringify(message));
  }

  /**
   * Register the message handler of a topic
   */
  onTopicMessage(topic: string, handler: WebSocketMessageHandler): void {
    this.messageHandlers.set(topic, handler);
  }

  /**
   * Register the handler called when the connection is not tried any more: the
   * retries are used up, or a socket can't be made
   */
  onError(handler: WebSocketErrorHandler): void {
    this.errorHandler = handler;
  }

  /**
   * Register the handler called each time a socket has opened
   */
  onOpen(handler: WebSocketOpenHandler): void {
    this.openHandler = handler;
  }

  /**
   * Check if currently connected
   */
  isConnected(): boolean {
    return this.isOpen(this.socket) || this.isOpen(this.opening);
  }

  /**
   * Whether the newest socket is open. While one that may be dead is being
   * replaced, that is the one that takes over.
   */
  isNewestOpen(): boolean {
    const newest = this.opening ?? this.socket;
    return this.isOpen(newest) && newest !== this.doubted;
  }

  /**
   * Handle incoming WebSocket message
   */
  private handleMessage(data: string): void {
    try {
      const message = JSON.parse(data) as WalletConnectV1SocketMessage;

      // Handle acknowledgments
      if (message.type === WalletConnectV1MessageType.ACK) {
        return;
      }

      // Route message to topic handler
      if (message.topic && message.payload) {
        const handler = this.messageHandlers.get(message.topic);
        if (handler) {
          handler(message.payload);
        } else {
          // `message.topic` is peer-supplied and must not be echoed (a peer
          // can put anything there, including a session key). The number of
          // registered handlers is the part that actually diagnoses this:
          // zero means we never subscribed, non-zero means a topic mismatch.
          console.warn('WC v1 WebSocket: No handler for topic', {
            registeredHandlers: this.messageHandlers.size,
          });
        }
      }
    } catch {
      console.error('WC v1 WebSocket: Failed to parse message');
    }
  }

  /** Schedule the one retry after a lost socket, or give up. */
  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= WS_MAX_RECONNECT_ATTEMPTS) {
      console.error('WC v1 WebSocket: Max reconnection attempts reached');
      this.errorHandler?.(
        new Error('Failed to reconnect after maximum attempts')
      );
      return;
    }

    this.reconnectAttempts++;
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      this.openSocket();
    }, WS_RECONNECT_DELAY * this.reconnectAttempts);
  }
}
