/**
 * The WalletConnect v1 connections of the wallet, found by topic.
 *
 * Each connection is a `WalletConnectV1Client` of its own, with its own client
 * id, key and socket. Everything said to a dApp names the topic it was asked
 * on; a topic that is not here any more throws and reaches no other dApp.
 */

import { EventEmitter } from 'events';
import { AppState, type AppStateStatus } from 'react-native';
import { connectivity, isOffline } from '@/platform';
import type { ConnectivityState } from '@/platform/types';
import {
  registerWipeReset,
  wipeEpoch,
  wipedSince,
  wipeWindowClosed,
} from '@/services/wipe/gate';
import { WalletConnectV1Client } from './client';
import {
  isValidV1LinkTopic,
  V1_MAX_CONNECTIONS,
  V1_PAIRING_WAIT_MS,
  V1_REPLACE_AFTER_BACKGROUND_MS,
} from './config';
import {
  isValidV1SessionKey,
  sessionKeyWritesSettled,
  type V1SessionKey,
} from './sessionKeyStore';
import { loadStoredSessions } from './storedSessions';
import {
  WalletConnectV1Event,
  type WalletConnectV1SessionConfig,
  type WalletConnectV1SessionData,
} from './types';
import type { ReopenReason } from './websocket';

/**
 * What became of a pairing link: the connection is being made (or was there
 * already), another pairing is open, or the wallet has all the connections it
 * keeps.
 */
export type V1PairResult = 'connecting' | 'busy' | 'full';

export class WalletConnectV1Connections extends EventEmitter {
  private static instance: WalletConnectV1Connections | null = null;
  /** Approved connections, and at most one being paired. */
  private clients = new Map<string, WalletConnectV1Client>();
  private pairingTimer: ReturnType<typeof setTimeout> | null = null;
  private listening = false;
  private loaded = false;
  private loading: Promise<void> | null = null;
  // The storage part of a load, which a wipe waits for.
  private reading: Promise<void> | null = null;
  private backgroundSince: number | null = null;
  private network: { offline: boolean; type: string } | null = null;

  static getInstance(): WalletConnectV1Connections {
    if (!WalletConnectV1Connections.instance) {
      const instance = new WalletConnectV1Connections();
      WalletConnectV1Connections.instance = instance;
      registerWipeReset('walletconnect-v1', () => instance.resetForWipe());
    }
    return WalletConnectV1Connections.instance;
  }

  /**
   * Restore the stored connections, and keep them open from here on. Called
   * again it only retries a load that failed.
   */
  start(): void {
    void this.load();
    if (this.listening) return;
    this.listening = true;
    // A start in any other state counts as one in the background.
    if (AppState.currentState !== 'active') this.backgroundSince = Date.now();
    AppState.addEventListener('change', this.onAppState);
    connectivity.subscribe(this.onConnectivity);
  }

  /**
   * Load the stored connections if that hasn't been done. Resolves, never
   * rejects, when they are here or could not be read.
   */
  load(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    this.loading ??= this.restoreStored().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async restoreStored(): Promise<void> {
    await wipeWindowClosed();
    const epoch = wipeEpoch();
    try {
      const reading = loadStoredSessions(() => this.clients.keys());
      this.reading = reading.then(
        () => undefined,
        () => undefined
      );
      const sessions = await reading;
      if (wipedSince(epoch)) return;
      this.loaded = true;
      for (const session of sessions) this.restore(session);
      if (sessions.length > 0) this.emit(WalletConnectV1Event.CHANGED);
    } catch {
      // The keys of a locked iPhone, for one. Tried again on the next `active`.
      console.warn('WC v1: Stored connections could not be read yet');
    }
  }

  private restore(session: WalletConnectV1SessionData): void {
    const { handshakeTopic: topic, bridge, key } = session;
    if (this.clients.has(topic)) return;
    void this.add(topic).connect({ topic, version: '1', bridge, key }, session);
  }

  /**
   * Follow a pairing link. Throws when the link is not usable or its bridge
   * can't be reached. A link of an approved connection only wakes that one,
   * whatever key it carries.
   */
  async pair(config: WalletConnectV1SessionConfig): Promise<V1PairResult> {
    if (!isValidV1LinkTopic(config.topic) || !isValidV1SessionKey(config.key)) {
      throw new Error('Invalid WalletConnect v1 URI format');
    }
    const epoch = wipeEpoch();
    await this.load();
    if (wipedSince(epoch)) throw new Error('the wallet was wiped');

    if (this.wake(config.topic)) return 'connecting';
    // No await from here until the client is in the map, so of two links
    // followed at once only one pairs.
    // A connection that is still ending keeps its place.
    const clients = [...this.clients.values()];
    if (
      this.clients.has(config.topic) ||
      clients.some((client) => !client.getSessionData()?.connected)
    ) {
      return 'busy';
    }
    if (clients.length >= V1_MAX_CONNECTIONS) return 'full';

    const client = this.add(config.topic);
    this.pairingTimer = setTimeout(() => {
      this.pairingTimer = null;
      client.destroy();
      this.emit(WalletConnectV1Event.PAIRING_UNANSWERED, {
        topic: config.topic,
      });
    }, V1_PAIRING_WAIT_MS);
    await client.connect(config);
    return 'connecting';
  }

  private clearPairingTimer(): void {
    if (this.pairingTimer) clearTimeout(this.pairingTimer);
    this.pairingTimer = null;
  }

  private add(topic: string): WalletConnectV1Client {
    const client = new WalletConnectV1Client(this.openKeys);
    this.clients.set(topic, client);
    const isHeld = () => this.clients.get(topic) === client;
    const forward = (event: WalletConnectV1Event) =>
      client.on(event, (payload) => {
        if (isHeld()) this.emit(event, payload);
      });

    client.on(WalletConnectV1Event.SESSION_REQUEST, () => {
      if (isHeld()) this.clearPairingTimer();
    });
    forward(WalletConnectV1Event.SESSION_REQUEST);
    forward(WalletConnectV1Event.CALL_REQUEST);
    forward(WalletConnectV1Event.SESSION_ENDED);
    forward(WalletConnectV1Event.PAIRING_FAILED);
    client.on(WalletConnectV1Event.CLOSED, ({ wasApproved }) => {
      if (!isHeld()) return;
      this.clients.delete(topic);
      // The timer is the open pairing's, and only one is open at a time.
      if (wasApproved) this.emit(WalletConnectV1Event.CHANGED);
      else this.clearPairingTimer();
    });
    return client;
  }

  /** Whether `topic` is an approved connection; its socket is reopened. */
  wake(topic: string): boolean {
    const client = this.clients.get(topic);
    if (!client?.getOpenSession()) return false;
    client.reopen();
    return true;
  }

  /** Whether `topic` is an approved connection. */
  has(topic: string): boolean {
    return this.session(topic) !== null;
  }

  /** The approved connection on `topic`. */
  session(topic: string): WalletConnectV1SessionData | null {
    return this.clients.get(topic)?.getOpenSession() ?? null;
  }

  /** The approved connections, oldest first. */
  sessions(): WalletConnectV1SessionData[] {
    return [...this.clients.values()]
      .flatMap((client) => client.getOpenSession() ?? [])
      .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
  }

  private openKeys = (): V1SessionKey[] =>
    this.sessions().map(({ handshakeTopic: topic, key }) => ({ topic, key }));

  private client(topic: string): WalletConnectV1Client {
    const client = this.clients.get(topic);
    if (!client) throw new Error('Connection is no longer open');
    return client;
  }

  /**
   * The approved connection on `topic`. A pairing has no signing request to
   * answer: one that names its topic was asked on a connection before it.
   */
  private openClient(topic: string): WalletConnectV1Client {
    if (!this.has(topic)) throw new Error('Connection is no longer open');
    return this.client(topic);
  }

  /** Answer the session request `id` of the pairing on `topic`. */
  async approveSession(
    topic: string,
    id: number | string,
    accounts: string[],
    chain: string | undefined
  ): Promise<void> {
    await this.client(topic).approveSession(accounts, chain, id);
    this.emit(WalletConnectV1Event.CHANGED);
  }

  /** Decline the session request `id` on `topic`, which ends the connection. */
  async rejectSession(
    topic: string,
    id: number | string,
    message?: string
  ): Promise<void> {
    await this.client(topic).rejectSession(id, message);
  }

  /** Send the signatures for the signing request `id` asked on `topic`. */
  async approveRequest(
    topic: string,
    id: number,
    signedTxns: (string | null)[]
  ): Promise<void> {
    await this.openClient(topic).approveRequest(id, signedTxns);
  }

  /** Decline the signing request `id` asked on `topic`. */
  async rejectRequest(
    topic: string,
    id: number,
    reason?: string
  ): Promise<void> {
    await this.openClient(topic).rejectRequest(id, reason);
  }

  /** End the connection on `topic` and delete what is stored of it. */
  async disconnect(topic: string): Promise<void> {
    await this.openClient(topic).disconnect();
  }

  private onAppState = (state: AppStateStatus): void => {
    if (state === 'background') {
      this.backgroundSince ??= Date.now();
      return;
    }
    if (state !== 'active') return;
    void this.load();
    // Inactive alone (Face ID, the control center) leaves the sockets as is.
    if (this.backgroundSince === null) return;
    const away = Date.now() - this.backgroundSince;
    this.backgroundSince = null;
    this.reopenAll(
      away >= V1_REPLACE_AFTER_BACKGROUND_MS ? 'replace' : 'check'
    );
  };

  private onConnectivity = (state: ConnectivityState): void => {
    const before = this.network;
    const offline = isOffline(state);
    this.network = { offline, type: state.type };
    // The first event only says where things stand.
    if (!before || offline) return;
    if (before.offline || before.type !== state.type) {
      this.reopenAll('network');
    }
  };

  private reopenAll(reason: ReopenReason): void {
    for (const client of this.clients.values()) client.reopen(reason);
  }

  /**
   * End every connection at once, telling no dApp and leaving storage to the
   * wipe. Resolves, never rejects, when nothing here writes to it any more.
   */
  async resetForWipe(): Promise<void> {
    const clients = [...this.clients.values()];
    this.clients.clear();
    this.clearPairingTimer();
    clients.forEach((client) => client.destroy());
    this.emit(WalletConnectV1Event.CHANGED);
    await Promise.allSettled([
      this.reading,
      ...clients.map((client) => client.storageSettled()),
    ]);
    await sessionKeyWritesSettled();
  }
}
