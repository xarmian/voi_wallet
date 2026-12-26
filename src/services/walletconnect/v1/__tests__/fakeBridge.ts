// A bridge that routes by topic and a dApp that listens the way the reference
// client does, for tests that follow a message from the wallet to the dApp
// through the real client, websocket class and crypto.

import { decryptMessage, encryptMessage } from '../crypto';
import { WalletConnectV1Request, WalletConnectV1Response } from '../types';

/**
 * Relays a publish to the open sockets subscribed to its topic, once. As the
 * real bridge, it keeps a publish only when there is none, and then gives it to
 * every socket that subscribes later.
 */
export class FakeBridge {
  private readonly kept = new Map<string, string[]>();
  readonly sockets: FakeWebSocket[] = [];
  readonly log: { from: FakeWebSocket; entry: string }[] = [];
  /** While set, a new socket fails to open. */
  unreachable = false;
  /** While set, a new socket stays connecting until `open()` is called. */
  holding = false;

  receive(from: FakeWebSocket, data: string): void {
    const { topic, type } = JSON.parse(data) as { topic: string; type: string };
    if (type === 'sub') {
      from.topics.add(topic);
      const kept = [...(this.kept.get(topic) ?? [])];
      queueMicrotask(() => {
        for (const message of kept) {
          if (from.readyState === FakeWebSocket.OPEN)
            from.onmessage?.({ data: message });
        }
      });
      return;
    }
    this.log.push({ from, entry: `pub ${topic}` });
    const subscribers = this.sockets
      .filter((socket) => socket.readyState === FakeWebSocket.OPEN)
      .filter((socket) => socket.topics.has(topic));
    if (subscribers.length === 0)
      this.kept.set(topic, [...(this.kept.get(topic) ?? []), data]);
    subscribers.forEach((socket) => socket.onmessage?.({ data }));
  }
}

let bridge: FakeBridge;

export class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  readonly topics = new Set<string>();
  onopen: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;

  constructor() {
    const { unreachable, holding } = bridge;
    bridge.sockets.push(this);
    if (holding) return;
    queueMicrotask(() => {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      if (unreachable) {
        this.readyState = FakeWebSocket.CLOSED;
        this.onerror?.(new Error('Unreachable'));
        this.onclose?.({ code: 1006 });
        return;
      }
      this.open();
    });
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  send(data: string): void {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error('Not open');
    bridge.receive(this, data);
  }

  close(code = 1000): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    bridge.log.push({ from: this, entry: 'close' });
    this.onclose?.({ code });
  }
}

/** Puts a new bridge behind the global WebSocket until `restore` is called. */
export function installFakeBridge(): {
  bridge: FakeBridge;
  restore: () => void;
} {
  const target = globalThis as { WebSocket?: unknown };
  const original = target.WebSocket;
  bridge = new FakeBridge();
  target.WebSocket = FakeWebSocket;
  return {
    bridge,
    restore: () => {
      target.WebSocket = original;
    },
  };
}

/** Subscribes to its own client id only, as the reference client does. */
export class FakeDapp {
  readonly socket = new FakeWebSocket();
  /** The website it says it is. */
  site: string | undefined = 'https://dapp.example';
  private readonly inbox: Promise<string>[] = [];

  constructor(
    private readonly clientId: string,
    private readonly key: string
  ) {}

  async open(): Promise<void> {
    this.socket.onmessage = ({ data }) => {
      const { payload } = JSON.parse(data) as { payload: string };
      this.inbox.push(decryptMessage(JSON.parse(payload), this.key));
    };
    await new Promise<void>((resolve) => {
      this.socket.onopen = resolve;
    });
    this.socket.send(
      JSON.stringify({ topic: this.clientId, type: 'sub', payload: '' })
    );
  }

  async requestSession(
    topic: string,
    id: number,
    chainId: unknown = 416001
  ): Promise<void> {
    const send = await this.prepare(topic, {
      id,
      jsonrpc: '2.0',
      method: 'wc_sessionRequest',
      params: [
        {
          peerId: this.clientId,
          peerMeta: {
            name: 'dApp',
            description: null,
            url: this.site,
            icons: [],
          },
          chainId,
        },
      ],
    });
    send();
  }

  /** Encrypts a request now; the returned function publishes it at once. */
  async prepare(
    topic: string,
    request: WalletConnectV1Request
  ): Promise<() => void> {
    const payload = await encryptMessage(JSON.stringify(request), this.key);
    return () =>
      this.socket.send(
        JSON.stringify({ topic, type: 'pub', payload: JSON.stringify(payload) })
      );
  }

  async received(): Promise<
    (WalletConnectV1Request | WalletConnectV1Response)[]
  > {
    const messages = await Promise.all(this.inbox);
    return messages.map((message) => JSON.parse(message));
  }
}
