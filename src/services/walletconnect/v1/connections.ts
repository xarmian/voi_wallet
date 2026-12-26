/**
 * The WalletConnect v1 connections of the wallet, found by topic.
 *
 * Each connection is a `WalletConnectV1Client` of its own, with its own client
 * id, key and socket. Everything said to a dApp names the topic it was asked
 * on; a topic that is not here any more throws and reaches no other dApp.
 */

import { EventEmitter } from 'events';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { connectivity, isOffline } from '@/platform';
import type { ConnectivityState } from '@/platform/types';
import {
  registerWipeReset,
  wipeEpoch,
  wipedSince,
  wipeWindowClosed,
} from '@/services/wipe/gate';
import { useRemoteSignerStore } from '@/store/remoteSignerStore';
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
  type V1PairingFailure,
  type V1PairingState,
  type WalletConnectV1SessionConfig,
  type WalletConnectV1SessionData,
} from './types';
import type { ReopenReason } from './websocket';

/**
 * What became of a pairing link: the connection is being made (or was there
 * already), a dApp waits for an answer to its session request, or the wallet
 * has all the connections it keeps.
 */
export type V1PairResult = 'connecting' | 'busy' | 'full';

// One object for each state, so that a snapshot changes only with the state.
const CONNECTING: V1PairingState = { phase: 'connecting' };
const FAILED: Record<V1PairingFailure, V1PairingState> = {
  unreachable: { phase: 'failed', reason: 'unreachable' },
  unanswered: { phase: 'failed', reason: 'unanswered' },
};

/** A followed link that has no session request yet. */
interface Pairing {
  /** Holds the session key: it stays in here, for `retryPairing`. */
  link: WalletConnectV1SessionConfig;
  /** Null once it has failed. */
  client: WalletConnectV1Client | null;
  timer: ReturnType<typeof setTimeout>;
  /** When the timer is due (ms). It stands still while the app is frozen. */
  dueAt: number;
}

/**
 * Whether the connections close their sockets while the app is in the
 * background. A page that is hidden goes on running.
 */
const closesInBackground = (): boolean => Platform.OS !== 'web';

const isSameLink = (
  a: WalletConnectV1SessionConfig,
  b: WalletConnectV1SessionConfig
): boolean => a.topic === b.topic && a.bridge === b.bridge && a.key === b.key;

/** The host of a website, or null when it can't be read. */
const hostOf = (url: unknown): string | null => {
  try {
    return new URL(String(url)).host || null;
  } catch {
    return null;
  }
};

export class WalletConnectV1Connections extends EventEmitter {
  private static instance: WalletConnectV1Connections | null = null;
  /** Approved connections, and at most one being paired. */
  private clients = new Map<string, WalletConnectV1Client>();
  /** Set exactly while `pairingState` is. */
  private pairing: Pairing | null = null;
  private pairingState: V1PairingState = null;
  private pairingListeners = new Set<() => void>();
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
  }

  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    // A start in any other state counts as one in the background.
    if (AppState.currentState !== 'active') this.backgroundSince = Date.now();
    AppState.addEventListener('change', this.onAppState);
    connectivity.subscribe(this.onConnectivity);
    useRemoteSignerStore.subscribe(
      ({ appMode }) => appMode,
      () => this.forgetAnswers()
    );
  }

  /**
   * Load the stored connections if that hasn't been done. Resolves, never
   * rejects, when they are here or could not be read.
   */
  load(): Promise<void> {
    // Before the first connection is made: one that is made while the app is
    // not in front opens its socket on `active`.
    this.listen();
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
   * Follow a pairing link. Throws when the link is not usable. It does not wait
   * for the bridge: `getPairing` says what becomes of the link. A link of an
   * approved connection only wakes that one, whatever key it carries.
   */
  async pair(config: WalletConnectV1SessionConfig): Promise<V1PairResult> {
    if (!isValidV1LinkTopic(config.topic) || !isValidV1SessionKey(config.key)) {
      throw new Error('Invalid WalletConnect v1 URI format');
    }
    const epoch = wipeEpoch();
    await this.load();
    if (wipedSince(epoch)) throw new Error('the wallet was wiped');

    if (this.wake(config.topic)) return 'connecting';
    // No await from here on, so of two links followed at once one pairs: the
    // last.
    const { pairing } = this;
    if (pairing?.client && isSameLink(pairing.link, config)) {
      // The app may be back from a long time away without having heard so.
      clearTimeout(pairing.timer);
      Object.assign(pairing, this.countDown(pairing.client));
      pairing.client.reopen();
      return 'connecting';
    }
    // A pairing without a session request gives way to this link. A connection
    // that is still ending keeps its place.
    const clients = [...this.clients].filter(
      ([, client]) => client !== pairing?.client
    );
    if (
      clients.some(
        ([topic, client]) =>
          topic === config.topic || !client.getSessionData()?.connected
      )
    ) {
      return 'busy';
    }
    if (clients.length >= V1_MAX_CONNECTIONS) return 'full';
    this.startPairing(config);
    return 'connecting';
  }

  /** What becomes of the link being followed, for useSyncExternalStore. */
  getPairing = (): V1PairingState => this.pairingState;

  subscribePairing = (listener: () => void): (() => void) => {
    this.pairingListeners.add(listener);
    return () => {
      this.pairingListeners.delete(listener);
    };
  };

  /** Follow the link of the failed pairing once more. */
  retryPairing(): void {
    if (this.pairing && !this.pairing.client)
      this.startPairing(this.pairing.link);
  }

  /** End the pairing and forget its link, also after it has failed. */
  cancelPairing(): void {
    this.dropPairing();
    this.showPairing(null);
  }

  private startPairing(link: WalletConnectV1SessionConfig): void {
    this.dropPairing();
    const client = this.add(link.topic);
    this.pairing = { link, client, ...this.countDown(client) };
    this.showPairing(CONNECTING);
    void client.connect(link);
  }

  /** The time `client` has for its pairing, from now on. */
  private countDown(
    client: WalletConnectV1Client
  ): Pick<Pairing, 'timer' | 'dueAt'> {
    const timer = setTimeout(
      () =>
        this.failPairing(
          client,
          client.isBridgeOpen() || this.isAway() ? 'unanswered' : 'unreachable'
        ),
      V1_PAIRING_WAIT_MS
    );
    return { timer, dueAt: Date.now() + V1_PAIRING_WAIT_MS };
  }

  /** Let go of the pairing: its link, its timer and its connection. */
  private dropPairing(): void {
    const { pairing } = this;
    this.pairing = null;
    if (!pairing) return;
    clearTimeout(pairing.timer);
    pairing.client?.destroy();
  }

  private failPairing(
    client: WalletConnectV1Client,
    reason: V1PairingFailure
  ): void {
    const { pairing } = this;
    if (pairing?.client !== client) return;
    clearTimeout(pairing.timer);
    pairing.client = null;
    client.destroy();
    this.showPairing(FAILED[reason]);
  }

  private showPairing(state: V1PairingState): void {
    if (state === this.pairingState) return;
    this.pairingState = state;
    this.pairingListeners.forEach((listener) => listener());
  }

  private add(topic: string): WalletConnectV1Client {
    const client = new WalletConnectV1Client(this.openKeys);
    if (this.isAway()) client.pause();
    this.clients.set(topic, client);
    const isHeld = () => this.clients.get(topic) === client;
    const forward = (event: WalletConnectV1Event) =>
      client.on(event, (payload) => {
        if (isHeld()) this.emit(event, payload);
      });

    client.on(WalletConnectV1Event.SESSION_REQUEST, () => {
      if (this.pairing?.client !== client) return;
      // From here on it is a connection that waits for the person's answer.
      clearTimeout(this.pairing.timer);
      this.pairing = null;
      this.showPairing(null);
    });
    forward(WalletConnectV1Event.SESSION_REQUEST);
    forward(WalletConnectV1Event.CALL_REQUEST);
    forward(WalletConnectV1Event.SESSION_ENDED);
    client.on(WalletConnectV1Event.PAIRING_FAILED, ({ reason }) =>
      this.failPairing(client, reason)
    );
    client.on(WalletConnectV1Event.CLOSED, ({ wasApproved }) => {
      if (!isHeld()) return;
      this.clients.delete(topic);
      if (wasApproved) this.emit(WalletConnectV1Event.CHANGED);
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

  /**
   * Keep the socket on `topic` open until an answer that is still being
   * prepared is out; the returned function ends that.
   */
  holdSocket(topic: string): () => void {
    return this.clients.get(topic)?.holdSocket() ?? (() => {});
  }

  /**
   * Send no earlier answer again to the website `siteUrl`, which has a newer
   * request, on whatever connection. A website that can't be read, here or
   * there, may be the same one. Without `siteUrl` it is every connection. The
   * v1 connection `askedOn` that the request came on has noted it already.
   */
  forgetAnswers(siteUrl?: string, askedOn?: string): void {
    const host = hostOf(siteUrl);
    for (const [topic, client] of this.clients) {
      if (topic === askedOn) continue;
      const own = hostOf(client.getSessionData()?.peerMeta?.url);
      if (!host || !own || own === host) client.noteNews();
    }
  }

  /** The app is not in front, and the sockets are closed then. */
  private isAway(): boolean {
    return closesInBackground() && AppState.currentState !== 'active';
  }

  private pauseAll = (): void => {
    if (!this.isAway()) return;
    for (const client of this.clients.values()) client.pause();
  };

  private resumeAll(): void {
    const { pairing } = this;
    if (pairing?.client && Date.now() >= pairing.dueAt)
      this.failPairing(pairing.client, 'unanswered');
    for (const client of this.clients.values()) client.resume();
  }

  private onAppState = (state: AppStateStatus): void => {
    if (state === 'background') {
      this.backgroundSince ??= Date.now();
      // After the other listeners of this event: a review that ends with it
      // holds the socket for its answer.
      queueMicrotask(this.pauseAll);
      return;
    }
    if (state !== 'active') return;
    void this.load();
    if (closesInBackground()) {
      this.resumeAll();
      return;
    }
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
    this.cancelPairing();
    clients.forEach((client) => client.destroy());
    this.emit(WalletConnectV1Event.CHANGED);
    await Promise.allSettled([
      this.reading,
      ...clients.map((client) => client.storageSettled()),
    ]);
    await sessionKeyWritesSettled();
  }
}
