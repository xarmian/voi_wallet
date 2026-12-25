// A wallet with real v1 connections (manager, client, socket class and crypto)
// on a fake bridge, and dApps that pair with it. The stores are fakeStorage's.

import { AppState, type AppStateStatus } from 'react-native';
import { WC_V1_SESSION_KEY_SLOT, WC_V1_SESSION_STORAGE_KEY } from '../config';
import { WalletConnectV1Connections } from '../connections';
import { WalletConnectV1Event, type V1PairingState } from '../types';
import { FakeBridge, FakeDapp, FakeWebSocket } from './fakeBridge';
import { rows, secure } from './fakeStorage';

export const BRIDGE = 'https://bridge.example';
export const rowKey = (topic: string) =>
  `${WC_V1_SESSION_STORAGE_KEY}:${topic}`;
/** A placeholder key for each number: right in shape, and no real one. */
export const keyOf = (n: number) =>
  (0x10 + n).toString(16).padStart(2, '0').repeat(32);
export const linkTo = (topic: string, key: string) => ({
  topic,
  version: '1',
  bridge: BRIDGE,
  key,
});

export const storedKeys = (): { topic: string; key: string }[] =>
  JSON.parse(secure.get(WC_V1_SESSION_KEY_SLOT) ?? '[]');
export const storedTopics = () =>
  [...rows.keys()].map((name) => name.slice(rowKey('').length));

export const storedRow = (
  topic: string,
  over: Record<string, unknown> = {}
) => ({
  connected: true,
  accounts: ['ADDR'],
  chainId: 416001,
  bridge: BRIDGE,
  clientId: `wallet-${topic}`,
  clientMeta: null,
  peerId: `dapp-${topic}`,
  peerMeta: null,
  handshakeId: 1,
  handshakeTopic: topic,
  updatedAt: 1000,
  ...over,
});
/** Stores approved sessions as `topic: key`, the first the oldest. */
export const store = (sessions: Record<string, string>) => {
  Object.keys(sessions).forEach((topic, i) =>
    rows.set(rowKey(topic), JSON.stringify(storedRow(topic, { updatedAt: i })))
  );
  secure.set(
    WC_V1_SESSION_KEY_SLOT,
    JSON.stringify(
      Object.entries(sessions).map(([topic, key]) => ({ topic, key }))
    )
  );
};

/** Lets everything that waits on no timer of its own finish. */
export const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((done) => setTimeout(done, 0));
};

export const signRequest = (id: number, txn = 'opaque') => ({
  id,
  jsonrpc: '2.0' as const,
  method: 'algo_signTxn',
  params: [[{ txn }]],
});
export const ENDED_UPDATE = expect.objectContaining({
  method: 'wc_sessionUpdate',
  params: [expect.objectContaining({ approved: false })],
});
export const ONLINE_UPDATE = expect.objectContaining({
  method: 'wc_sessionUpdate',
  params: [expect.objectContaining({ approved: true })],
});
export const APPROVAL = expect.objectContaining({
  result: expect.objectContaining({ approved: true }),
});

export const CONNECTING: V1PairingState = { phase: 'connecting' };
export const UNREACHABLE: V1PairingState = {
  phase: 'failed',
  reason: 'unreachable',
};
export const UNANSWERED: V1PairingState = {
  phase: 'failed',
  reason: 'unanswered',
};

export class Wallet {
  readonly dappSockets: FakeWebSocket[] = [];
  readonly proposals: { topic: string; id: number }[] = [];
  readonly requests: { topic: string; id: number }[] = [];
  readonly ended: unknown[] = [];
  /** Every state of the followed link that was published, in order. */
  readonly pairings: V1PairingState[] = [];
  changes = 0;

  constructor(
    readonly bridge: FakeBridge,
    readonly connections = new WalletConnectV1Connections()
  ) {
    connections.on(WalletConnectV1Event.SESSION_REQUEST, (e) =>
      this.proposals.push(e)
    );
    connections.on(WalletConnectV1Event.CALL_REQUEST, (e) =>
      this.requests.push(e)
    );
    connections.on(WalletConnectV1Event.SESSION_ENDED, (e) =>
      this.ended.push(e)
    );
    connections.subscribePairing(() =>
      this.pairings.push(connections.getPairing())
    );
    connections.on(WalletConnectV1Event.CHANGED, () => {
      this.changes += 1;
    });
  }

  /** Every socket the wallet made, also the closed ones. */
  sockets(): FakeWebSocket[] {
    return this.bridge.sockets.filter(
      (socket) => !this.dappSockets.includes(socket)
    );
  }

  openSockets(): FakeWebSocket[] {
    return this.sockets().filter(
      ({ readyState }) => readyState !== FakeWebSocket.CLOSED
    );
  }

  /** The topics listed as connected. */
  topics(): string[] {
    return this.connections
      .sessions()
      .map(({ handshakeTopic }) => handshakeTopic);
  }

  async dapp(id: string, key: string): Promise<FakeDapp> {
    const dapp = new FakeDapp(id, key);
    this.dappSockets.push(dapp.socket);
    await dapp.open();
    return dapp;
  }

  /** Follows a link to a new dApp, up to its session request. */
  async pair(topic: string, key: string, id: number): Promise<FakeDapp> {
    const dapp = await this.dapp(`dapp-${topic}`, key);
    expect(await this.connections.pair(linkTo(topic, key))).toBe('connecting');
    await this.propose(dapp, topic, id);
    return dapp;
  }

  async propose(dapp: FakeDapp, topic: string, id: number): Promise<void> {
    const proposed = new Promise((resolve) =>
      this.connections.once(WalletConnectV1Event.SESSION_REQUEST, resolve)
    );
    await dapp.requestSession(topic, id);
    await proposed;
  }

  async approve(topic: string, id: number): Promise<void> {
    await this.connections.approveSession(topic, id, ['ADDR'], undefined);
  }

  /** As `pair`, then approves; `walletId` is what the dApp publishes to. */
  async connect(topic: string, key: string, id = 1) {
    const dapp = await this.pair(topic, key, id);
    await this.approve(topic, id);
    const socket = this.openSockets().slice(-1)[0];
    const walletId = this.connections.session(topic)!.clientId;
    return { dapp, socket, walletId };
  }

  /**
   * The process ends and a new one begins, over the same stores: the sockets
   * close without a word, and nothing of the old one acts any more.
   */
  async restart(): Promise<Wallet> {
    this.sockets().forEach((socket) => {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      socket.close(1006);
    });
    await this.connections.resetForWipe();
    appListeners.clear();
    const next = new Wallet(this.bridge);
    next.dappSockets.push(...this.dappSockets);
    return next;
  }

  async close(): Promise<void> {
    await this.connections.resetForWipe();
    this.bridge.sockets.forEach((socket) => socket.close());
  }
}

const appListeners = new Set<(next: AppStateStatus) => void>();
/** Puts AppState under the test's control, as `initial`. */
export const controlAppState = (initial: AppStateStatus): void => {
  appListeners.clear();
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    writable: true,
    value: initial,
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _event: string,
    listener: (next: AppStateStatus) => void
  ) => {
    appListeners.add(listener);
    return { remove: () => appListeners.delete(listener) };
  }) as unknown as typeof AppState.addEventListener);
};
export const appState = (next: AppStateStatus): void => {
  (AppState as { currentState: AppStateStatus }).currentState = next;
  [...appListeners].forEach((listener) => listener(next));
};
