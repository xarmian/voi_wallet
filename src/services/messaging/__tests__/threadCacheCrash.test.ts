/**
 * The saved copy of a sent message is the only one, so no interruption may lose
 * it. Each case is run again for every storage call it makes: that call fails,
 * once before it takes effect and once after, and then the app starts again
 * with only what is in storage.
 */
import nacl from 'tweetnacl';
import { encodeBase64 } from 'tweetnacl-util';
import type { Message, MessageThread } from '../types';

type Threads = Record<string, MessageThread>;
type Cache = typeof import('../threadCache');

let mockDisk: Record<string, string> = {};
let mockSecure: Record<string, string> = {};
let calls = 0;
let failAt = Infinity;
let failsAfter = false;

/** One storage call: it counts, and the one that is `failAt` fails. */
async function mockCall<T>(effect: () => T): Promise<T> {
  const fails = ++calls === failAt;
  if (fails && !failsAfter) throw new Error('stopped');
  const result = effect();
  if (fails) throw new Error('stopped');
  return result;
}
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: (key: string) => mockCall(() => mockDisk[key] ?? null),
    setItem: (key: string, value: string) =>
      mockCall(() => void (mockDisk[key] = value)),
    removeItem: (key: string) => mockCall(() => void delete mockDisk[key]),
    multiRemove: (keys: string[]) =>
      mockCall(() => keys.forEach((key) => delete mockDisk[key])),
    getAllKeys: () => mockCall(() => Object.keys(mockDisk)),
  },
}));
// The same encoding, but fast: every case loads the history several times.
jest.mock('tweetnacl-util', () => ({
  encodeBase64: (bytes: Uint8Array) => Buffer.from(bytes).toString('base64'),
  decodeBase64: (text: string) => new Uint8Array(Buffer.from(text, 'base64')),
}));
jest.mock('@/platform', () => ({
  crypto: {
    getRandomBytes: async (n: number) =>
      new Uint8Array(jest.requireActual('crypto').randomBytes(n)),
  },
  secureStorage: {
    getItem: (key: string) => mockCall(() => mockSecure[key] ?? null),
    setItem: (key: string, value: string) =>
      mockCall(() => void (mockSecure[key] = value)),
  },
}));

const LONG = 'x'.repeat(10_000);
const sent = (n: number, more: Partial<Message> = {}): Message => ({
  id: 'S' + n,
  threadId: n % 2 ? 'ANN' : 'BOB',
  direction: 'sent',
  content: `${n} ${LONG}`,
  timestamp: n * 1000,
  status: 'confirmed',
  ...more,
});
const threadsOf = (messages: Message[]): Threads => {
  const threads: Threads = {};
  for (const message of messages)
    (threads[message.threadId] ??= {
      friendAddress: message.threadId,
      messages: [],
      unreadCount: 0,
      lastMessageTimestamp: 0,
    }).messages.push(message);
  return threads;
};

/** The app starts: nothing is in memory. */
function restart(): Cache {
  let cache!: Cache;
  jest.isolateModules(() => {
    cache = require('../threadCache');
  });
  return cache;
}

/** What the store does with an account: load, migrate, and show each ID once. */
async function open({ readThreadCache, writeThreadCache }: Cache) {
  const cache = await readThreadCache('ME');
  if (!cache) return null;
  const byId = new Map<string, Message>();
  for (const { messages } of Object.values(cache.threads))
    for (const message of messages)
      if (!byId.has(message.id) || message.status === 'confirmed')
        byId.set(message.id, message);
  const messages = [...byId.values()];
  if (cache.legacy && !(await writeThreadCache('ME', threadsOf(messages))))
    return null;
  return messages;
}

const contents = (messages: Message[] | null) =>
  new Set(messages?.map(({ content }) => content));

/**
 * Run `change` on what `disk` holds, and stop it at every call. `held` was saved
 * before, and `added` counts only when the save was reported as good.
 */
async function stopEverywhere(
  disk: Record<string, string>,
  held: Message[],
  change?: (messages: Message[]) => Message[],
  added: Message[] = []
) {
  const secure = { ...mockSecure };
  for (let k = 1; ; k++) {
    mockDisk = { ...disk };
    mockSecure = { ...secure };
    const app = restart();
    const save = async () => {
      const messages = await open(app).catch(() => null);
      if (!messages || !change) return messages !== null;
      return app.writeThreadCache('ME', threadsOf(change(messages)));
    };
    calls = 0;
    failAt = k;
    const isSaved = await save();
    failAt = Infinity;
    if (calls < k) return k - 1;

    const stoppedDisk = { ...mockDisk };
    const stoppedSecure = { ...mockSecure };
    const seen = contents(await open(restart()));
    const lost = (isSaved ? [...held, ...added] : held)
      .filter(({ content }) => !seen.has(content))
      .map(({ id }) => id);
    expect({ k, lost }).toEqual({ k, lost: [] });
    // That load had no trouble, so it also finished the migration.
    expect(mockDisk).not.toHaveProperty(['@messages/ME']);

    // The app can also go on, and save again without a restart.
    mockDisk = stoppedDisk;
    mockSecure = stoppedSecure;
    expect(await save()).toBe(true);
    const kept = contents(await open(restart()));
    for (const { content } of [...held, ...added])
      expect(kept.has(content)).toBe(true);
  }
}

beforeEach(() => {
  mockDisk = {};
  mockSecure = {};
  failAt = Infinity;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/** Storage with these messages in rows. */
async function inRows(messages: Message[]) {
  const app = restart();
  await open(app);
  expect(await app.writeThreadCache('ME', threadsOf(messages))).toBe(true);
  return { ...mockDisk };
}
const eight = Array.from({ length: 8 }, (_, i) => sent(i + 1));

describe.each([
  ['before', false],
  ['after', true],
])('a call that fails %s it takes effect', (_, after) => {
  beforeEach(() => {
    failsAfter = after;
  });

  it('loses nothing in a save that changes several rows', async () => {
    const disk = await inRows(eight);
    // Row 0 loses a retried send to the last row, row 1 has a new status.
    const change = (messages: Message[]) => [
      ...messages.map((m) =>
        m.id === 'S1'
          ? { ...m, id: 'TX1' }
          : m.id === 'S5'
            ? { ...m, status: 'failed' as const }
            : m
      ),
      ...(messages.some(({ id }) => id === 'S9') ? [] : [sent(9)]),
    ];
    expect(
      await stopEverywhere(disk, eight, change, [sent(9)])
    ).toBeGreaterThan(8);
  });

  it('loses nothing when the status changes of a message that two rows hold', async () => {
    const disk = await inRows(eight);
    disk['@messages/rows/ME/7'] = disk['@messages/rows/ME/0'];
    const change = (messages: Message[]) =>
      messages.map((m) =>
        m.id === 'S2' ? { ...m, status: 'pending' as const } : m
      );
    expect(await stopEverywhere(disk, eight, change)).toBeGreaterThan(8);
  });

  // Two rows can hold one message after a save that stopped halfway.
  it('never goes back to an older copy when one message is saved', async () => {
    const failed = sent(1, { id: 'pending-1', status: 'failed' });
    const held = eight.map((m) => (m.id === 'S1' ? failed : m));
    const disk = await inRows(held);
    disk['@messages/rows/ME/7'] = disk['@messages/rows/ME/0'];
    const signed = sent(1, {
      id: 'TX1',
      status: 'pending',
      localId: 'pending-1',
      lastValid: 9,
    });
    const secure = { ...mockSecure };
    let k = 0;
    let isWhole: boolean;
    do {
      mockDisk = { ...disk };
      mockSecure = { ...secure };
      const app = restart();
      await app.readThreadCache('ME');
      calls = 0;
      failAt = ++k;
      const isSaved = await app.saveMessage('ME', signed);
      failAt = Infinity;
      isWhole = calls < k;
      const { threads } = (await restart().readThreadCache('ME'))!;
      const messages = Object.values(threads).flatMap((t) => t.messages);
      expect(contents(messages)).toEqual(contents(eight));
      const states = messages.filter((m) => m.content === signed.content);
      // The older copy may be there too: a load shows the newer one.
      if (isSaved) expect(states.map(({ id }) => id)).toContain('TX1');
      if (isWhole) expect(states.map(({ id }) => id)).toEqual(['TX1']);
    } while (!isWhole);
    // The key, its marker, and the two rows.
    expect(k).toBe(5);
  });

  const old = JSON.stringify(threadsOf(eight));

  it('loses nothing in the migration of a plain old row', async () => {
    expect(
      await stopEverywhere({ '@messages/ME': old }, eight)
    ).toBeGreaterThan(8);
  });

  it('loses nothing in the migration of a sealed old row beside newer rows', async () => {
    const more = [sent(20), sent(21)];
    const disk = await inRows(more);
    const key = Buffer.from(mockSecure['voi_messages_key_ME'], 'base64');
    const nonce = nacl.randomBytes(24);
    const box = nacl.secretbox(
      new TextEncoder().encode(old),
      nonce,
      new Uint8Array(key)
    );
    disk['@messages/ME'] =
      'vmc1:' + encodeBase64(new Uint8Array([...nonce, ...box]));
    expect(await stopEverywhere(disk, [...eight, ...more])).toBeGreaterThan(8);
  });
});
