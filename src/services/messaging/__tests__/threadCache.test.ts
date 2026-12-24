import AsyncStorage from '@react-native-async-storage/async-storage';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import { secureStorage } from '@/platform';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { mockThreadStorage } from './mockThreadStorage';
import {
  clearThreadCache,
  forgetThreadCache,
  readThreadCache,
  saveMessage,
  writeThreadCache,
} from '../threadCache';
import type { Message, MessageThread } from '../types';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const items = mockThreadStorage();
const ROWS = '@messages/rows/A/';
const CHATS = ROWS + 'chats';
const OLD = '@messages/A';
const SYNC = '@messages/sync/A';
const KEY = 'voi_messages_key_A';

const disk = (): Record<string, string> => ({
  ...(AsyncStorage as unknown as Record<string, Record<string, string>>)
    .__INTERNAL_MOCK_STORAGE__,
});
const rowNames = () =>
  Object.keys(disk())
    .filter((name) => /\/rows\/A\/\d+$/.test(name))
    .sort();
/** The names that hold something else than in `before`. */
const changedSince = (before: Record<string, string>) => {
  const now = disk();
  return Object.keys({ ...before, ...now }).filter(
    (name) => before[name] !== now[name]
  );
};

// Three of these fill a row.
const LONG = 'x'.repeat(10_000);
const sent = (n: number, more: Partial<Message> = {}): Message => ({
  id: 'S' + n,
  threadId: 'FRIEND',
  direction: 'sent',
  content: `${n} ${LONG}`,
  timestamp: n * 1000,
  status: 'confirmed',
  ...more,
});
const received = (n: number, more: Partial<Message> = {}) =>
  sent(n, { id: 'R' + n, direction: 'received', sourceId: n, ...more });
const many = (count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => sent(from + i));
function threadsOf(messages: Message[]) {
  const threads: Record<string, MessageThread> = {};
  for (const message of [...messages].sort((a, b) => a.timestamp - b.timestamp))
    (threads[message.threadId] ??= {
      friendAddress: message.threadId,
      messages: [],
      unreadCount: 0,
      lastMessageTimestamp: 0,
    }).messages.push(message);
  for (const thread of Object.values(threads)) {
    thread.lastMessage = thread.messages[thread.messages.length - 1];
    thread.lastMessageTimestamp = thread.lastMessage.timestamp;
  }
  return threads;
}
/** Every saved message, by reading the account again. */
const load = async () =>
  Object.values((await readThreadCache('A'))!.threads).flatMap(
    ({ messages }) => messages
  );
const save = (messages: Message[]) =>
  writeThreadCache('A', threadsOf(messages));
/** An account that has these messages, and nothing else in storage. */
async function start(messages: Message[]) {
  await load();
  expect(await save(messages)).toBe(true);
}
const sealed = (value: unknown) => {
  const key = items.get(KEY) ?? encodeBase64(nacl.randomBytes(32));
  items.set(KEY, key);
  const nonce = nacl.randomBytes(24);
  const box = nacl.secretbox(
    new TextEncoder().encode(JSON.stringify(value)),
    nonce,
    decodeBase64(key)
  );
  return 'vmc1:' + encodeBase64(new Uint8Array([...nonce, ...box]));
};
const damage = (blob: string) =>
  blob.slice(0, 50) + (blob[50] === 'A' ? 'B' : 'A') + blob.slice(51);

type Method = 'getItem' | 'setItem' | 'removeItem' | 'multiRemove';
type Call = (...args: unknown[]) => Promise<unknown>;
let restores: (() => void)[] = [];
/** Runs `instead` for calls of `method`, which can go on to the real one. */
function intercept(
  method: Method,
  instead: (go: () => Promise<unknown>, name: string) => Promise<unknown>
) {
  const mock = AsyncStorage[method] as unknown as jest.Mock;
  const real = mock.getMockImplementation() as Call;
  mock.mockImplementation((...args: unknown[]) =>
    instead(() => real(...args), args[0] as string)
  );
  restores.push(() => mock.mockImplementation(real));
}
const undoIntercepts = () => {
  restores.reverse().forEach((restore) => restore());
  restores = [];
};
const TOO_BIG =
  'Row too big to fit into CursorWindow requiredPos=0, totalRows=1';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(undoIntercepts);

it('uses a fresh nonce on every write and a separate 32-byte key per account', async () => {
  await readThreadCache('A');
  await writeThreadCache('A', {});
  const first = (await AsyncStorage.getItem(CHATS))!;
  await clearThreadCache('A');
  await writeThreadCache('A', {});
  const second = (await AsyncStorage.getItem(CHATS))!;
  expect(first).toMatch(/^vmc1:/);
  expect(second).toMatch(/^vmc1:/);
  expect(decodeBase64(first.slice(5)).slice(0, 24)).not.toEqual(
    decodeBase64(second.slice(5)).slice(0, 24)
  );
  await readThreadCache('B');
  await writeThreadCache('B', {});
  expect(secureStorage.setItem).toHaveBeenCalledTimes(2);
  expect(decodeBase64(items.get('voi_messages_key_A')!)).toHaveLength(32);
  expect(items.get('voi_messages_key_A')).not.toBe(
    items.get('voi_messages_key_B')
  );
});

it('creates only one key for overlapping first writes', async () => {
  await readThreadCache('A');
  await Promise.all([writeThreadCache('A', {}), writeThreadCache('A', {})]);
  expect(secureStorage.setItem).toHaveBeenCalledTimes(1);
  expect((await readThreadCache('A'))?.threads).toEqual({});
  expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
});

describe('thread cache deadlines', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns false when a write never gets its key', async () => {
    await readThreadCache('stuck');
    jest
      .mocked(secureStorage.getItem)
      .mockReturnValueOnce(new Promise(() => {}));
    const saved = jest.fn();
    void writeThreadCache('stuck', {}).then(saved);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(saved).toHaveBeenCalledWith(false);
    expect(secureStorage.setItem).not.toHaveBeenCalled();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('returns unavailable on a stuck key read and bounds a queued removal', async () => {
    await AsyncStorage.setItem('@messages/locked', 'vmc1:rows');
    jest
      .mocked(secureStorage.getItem)
      .mockReturnValueOnce(new Promise(() => {}));
    const loaded = jest.fn();
    void readThreadCache('locked').then(loaded);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(loaded).toHaveBeenCalledWith(null);
    expect(secureStorage.getItem).toHaveBeenCalledWith(
      'voi_messages_key_locked'
    );
    const rejected = jest.fn();
    void forgetThreadCache('locked').catch(rejected);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(rejected).toHaveBeenCalledWith(expect.any(Error));
    expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
    expect(secureStorage.setItem).not.toHaveBeenCalled();
    expect(secureStorage.deleteItem).not.toHaveBeenCalled();
  });

  it('waits for a late key write before reading the key for the next write', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest
      .mocked(secureStorage.setItem)
      .mockImplementationOnce(async (name, key) => {
        await pending;
        items.set(name, key);
      });
    await readThreadCache('late');
    const first = jest.fn();
    void writeThreadCache('late', {}).then(first);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(first).toHaveBeenCalledWith(false);
    expect(secureStorage.setItem).toHaveBeenCalledTimes(1);
    const threads = threadsOf([sent(1, { threadId: 'B' })]);
    const second = writeThreadCache('late', threads);
    await jest.advanceTimersByTimeAsync(1);
    expect(secureStorage.getItem).toHaveBeenCalledTimes(1);
    release();
    await expect(second).resolves.toBe(true);
    expect(secureStorage.setItem).toHaveBeenCalledTimes(1);
    expect(items.has('voi_messages_key_late')).toBe(true);
    expect((await readThreadCache('late'))?.threads).toEqual(threads);
  });
});

it('remembers a reused key marker until the account is forgotten', async () => {
  const name = 'voi_messages_key_reused';
  const marker = '@messages/key/reused';
  const key = encodeBase64(new Uint8Array(32));
  items.set(name, key);
  await readThreadCache('reused');
  await writeThreadCache('reused', {});
  expect(await AsyncStorage.getItem(marker)).toBe('1');
  jest.clearAllMocks();
  await writeThreadCache('reused', threadsOf([sent(1)]));
  expect(AsyncStorage.setItem).toHaveBeenCalled();
  expect(AsyncStorage.getItem).not.toHaveBeenCalledWith(marker);
  expect(AsyncStorage.setItem).not.toHaveBeenCalledWith(marker, '1');
  await forgetThreadCache('reused');
  expect(await AsyncStorage.getItem(marker)).toBeNull();
  items.set(name, key);
  await readThreadCache('reused');
  await writeThreadCache('reused', {});
  expect(await AsyncStorage.getItem(marker)).toBe('1');
});

describe('rows', () => {
  it('writes only the last row for a new message', async () => {
    const messages = many(8);
    await start(messages);
    expect(rowNames()).toEqual([0, 1, 2].map((n) => ROWS + n));
    const before = disk();
    messages.push(sent(9));
    await save(messages);
    expect(changedSince(before)).toEqual([ROWS + 2]);
    expect(await load()).toEqual(messages);
    // Nor anything for the same history, also after a load.
    const after = disk();
    jest.clearAllMocks();
    expect(await save(messages)).toBe(true);
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(secureStorage.getItem).not.toHaveBeenCalled();
    expect(changedSince(after)).toEqual([]);
  });

  it('keeps every row small, whatever the size of a chat', async () => {
    const content = 'あ'.repeat(1000);
    const messages = many(300).map((m) => ({ ...m, content }));
    await start(messages);
    const sizes = rowNames().map((name) => disk()[name].length);
    expect(sizes.length).toBeGreaterThan(9);
    expect(Math.max(...sizes)).toBeLessThan(150_000);
    expect(await load()).toEqual(messages);
  });

  it('puts a late message in the last row, and loads by time', async () => {
    const messages = many(8, 2);
    await start(messages);
    const before = disk();
    messages.unshift(sent(1));
    await save(messages);
    expect(changedSince(before)).toEqual([ROWS + 2]);
    expect(await load()).toEqual(messages);
  });

  it('removes a row that has nothing left, and does not use its number again', async () => {
    const messages = many(7);
    await start(messages);
    await save(messages.slice(0, 6));
    expect(rowNames()).toEqual([0, 1].map((n) => ROWS + n));
    await save(messages);
    expect(rowNames()).toEqual([0, 1, 3].map((n) => ROWS + n));
    expect(await load()).toEqual(messages);
  });

  it('writes the highest row first', async () => {
    const messages = many(8);
    await start(messages);
    // A retried send gets its transaction ID, so it is a new message.
    const [first, ...others] = messages;
    let writes = 0;
    intercept('setItem', async (go) => {
      if (++writes === 2) throw new Error('full');
      return go();
    });
    expect(await save([{ ...first, id: 'TX' }, ...others])).toBe(false);
    undoIntercepts();
    const contents = (await load()).map(({ content }) => content);
    expect(contents).toEqual(
      expect.arrayContaining(messages.map(({ content }) => content))
    );
  });

  it('never stores a value that iOS keeps in its list of keys', async () => {
    await start([]);
    const short = sent(1, { content: 'hi' });
    await save([short]);
    expect(Object.keys(disk())).toEqual(
      expect.arrayContaining([CHATS, ROWS + 0])
    );
    for (const name of [CHATS, ROWS + 0])
      expect(disk()[name].length).toBeGreaterThan(1024);
    expect(await load()).toEqual([short]);
  });

  it('names no friend in a storage key', async () => {
    await start([sent(1), received(2)]);
    expect(Object.keys(disk()).join(' ')).not.toContain('FRIEND');
  });

  it('returns false for an account that was not read', async () => {
    expect(await writeThreadCache('NEW', threadsOf(many(1)))).toBe(false);
    await readThreadCache('A');
    jest.mocked(secureStorage.getItem).mockRejectedValueOnce(Error('locked'));
    await AsyncStorage.setItem(OLD, 'vmc1:rows');
    expect(await readThreadCache('A')).toBeNull();
    expect(await save(many(1))).toBe(false);
    expect(rowNames()).toEqual([]);
  });

  it('seals everything again under a new key', async () => {
    const messages = many(8);
    await start(messages);
    await load();
    items.delete(KEY);
    messages.push(sent(9));
    expect(await save(messages)).toBe(true);
    expect(await load()).toEqual(messages);
  });

  it.each([
    ['a row', ROWS + 1],
    ['the chats row', CHATS],
  ])('fails the whole load when the read of %s fails once', async (_, bad) => {
    const messages = many(8);
    await start(messages);
    await AsyncStorage.setItem(SYNC, '{"cursor":7,"keys":["K"]}');
    // Not even a damaged row is touched.
    await AsyncStorage.setItem(ROWS + 7, damage(disk()[ROWS + 0]));
    const before = disk();
    let isLastRead = false;
    intercept('getItem', async (go, name) => {
      if (name === bad)
        throw new Error("Couldn't read row 0, col 0 from CursorWindow");
      const blob = await go();
      if (name === ROWS + 7) {
        await new Promise((done) => setTimeout(done, 20));
        isLastRead = true;
      }
      return blob;
    });
    await expect(readThreadCache('A')).rejects.toThrow('CursorWindow');
    // The next load must not start while these reads still run.
    expect(isLastRead).toBe(true);
    expect(await save([sent(9)])).toBe(false);
    expect(changedSince(before)).toEqual([]);
    undoIntercepts();
    expect(await load()).toEqual(messages);
  });

  it('sets a damaged row aside and keeps the others', async () => {
    const messages = many(8);
    await start(messages);
    await AsyncStorage.setItem(SYNC, '{"cursor":7,"keys":["K"],"floor":3}');
    const blob = damage(disk()[ROWS + 1]);
    await AsyncStorage.setItem(ROWS + 1, blob);
    const held = messages.filter((_, i) => i < 3 || i > 5);
    expect(await load()).toEqual(held);
    expect(disk()[ROWS + 'x1']).toBe(blob);
    expect(disk()).not.toHaveProperty([ROWS + 1]);
    // What was received in it is fetched again, and is not news.
    expect(JSON.parse(disk()[SYNC])).toEqual({ cursor: 0, keys: [], floor: 7 });

    await AsyncStorage.setItem(SYNC, '{"cursor":8,"keys":["K"]}');
    const before = disk();
    expect(await load()).toEqual(held);
    expect(changedSince(before)).toEqual([]);
  });

  it('goes back to the start before it moves a damaged row', async () => {
    await start(many(8));
    await AsyncStorage.setItem(SYNC, '{"cursor":7,"keys":["K"]}');
    await AsyncStorage.setItem(ROWS + 1, damage(disk()[ROWS + 1]));
    const before = disk();
    intercept('setItem', async (go, name) => {
      if (name === SYNC) throw new Error('full');
      return go();
    });
    await expect(readThreadCache('A')).rejects.toThrow('full');
    expect(changedSince(before)).toEqual([]);
  });

  it('writes the chats row again when it is damaged', async () => {
    const messages = many(2);
    await start(messages);
    await AsyncStorage.setItem(CHATS, damage(disk()[CHATS]));
    expect(await load()).toEqual(messages);
    const before = disk();
    expect(await save(messages)).toBe(true);
    expect(changedSince(before)).toEqual([CHATS]);
  });

  it('removes all rows and the sync state together when the key is gone', async () => {
    await start(many(8));
    await AsyncStorage.setItem(ROWS + 'x9', 'vmc1:');
    await AsyncStorage.setItem(SYNC, '{"cursor":7,"keys":["K"]}');
    items.delete(KEY);
    jest.clearAllMocks();
    expect(await load()).toEqual([]);
    expect(AsyncStorage.multiRemove).toHaveBeenCalledTimes(1);
    expect(Object.keys(disk())).toEqual(['@messages/key/A']);
  });

  /** A save of three rows that waits in the middle one until released. */
  async function saveHalfway(isCurrent: () => boolean) {
    await load();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const writing = new Promise<void>((resolve) => (reached = resolve));
    intercept('setItem', async (go, name) => {
      if (name === ROWS + 1) {
        reached();
        await held;
      }
      return go();
    });
    const saved = writeThreadCache('A', threadsOf(many(8)), isCurrent);
    await writing;
    return { saved, release };
  }

  it('finishes a save that has begun before the account is removed', async () => {
    let isCurrent = true;
    const { saved, release } = await saveHalfway(() => isCurrent);
    isCurrent = false;
    const forgotten = forgetThreadCache('A');
    release();
    expect(await saved).toBe(true);
    expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(
      CHATS,
      expect.anything()
    );
    await forgotten;
    expect(disk()).toEqual({});
    expect(await save(many(8))).toBe(false);
  });

  it('stops between rows when a wipe comes in between', async () => {
    const { saved, release } = await saveHalfway(() => true);
    openWipeWindow();
    runWipeResets();
    release();
    expect(await saved).toBe(false);
    closeWipeWindow();
    for (const name of [ROWS + 0, CHATS])
      expect(disk()).not.toHaveProperty([name]);
    expect(await save(many(8))).toBe(false);
  });

  it('does not begin a save for an account that is no longer current', async () => {
    await load();
    let isCurrent = true;
    jest.mocked(secureStorage.getItem).mockImplementationOnce(async () => {
      isCurrent = false;
      return null;
    });
    expect(
      await writeThreadCache('A', threadsOf(many(8)), () => isCurrent)
    ).toBe(false);
    expect(disk()).toEqual({});
  });
});

describe('clearThreadCache', () => {
  it('leaves an account that can be saved', async () => {
    await start(many(8));
    await clearThreadCache('A');
    expect(Object.keys(disk())).toEqual(['@messages/key/A']);
    expect(await save([sent(9)])).toBe(true);
    expect(await load()).toEqual([sent(9)]);
  });

  it('leaves nothing to write over when the removal failed', async () => {
    const messages = many(2);
    await start(messages);
    intercept('multiRemove', async () => {
      throw new Error('busy');
    });
    await expect(clearThreadCache('A')).rejects.toThrow('busy');
    undoIntercepts();
    expect(await save([sent(9)])).toBe(false);
    expect(await load()).toEqual(messages);
  });

  it('leaves nothing that can be saved when a wipe came in between', async () => {
    await start(many(2));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    intercept('multiRemove', async (go) => {
      await held;
      return go();
    });
    const cleared = clearThreadCache('A');
    openWipeWindow();
    runWipeResets();
    release();
    await cleared;
    closeWipeWindow();
    expect(await save([sent(9)])).toBe(false);
  });
});

describe('the old single row', () => {
  const formats: [string, (value: unknown) => string][] = [
    ['plain', JSON.stringify],
    ['sealed', sealed],
  ];
  const chat = [sent(1), received(2), sent(3, { status: 'failed' })];

  it.each(formats)('is replaced by rows when it is %s', async (_, format) => {
    await AsyncStorage.setItem(OLD, format(threadsOf(chat)));
    const cache = (await readThreadCache('A'))!;
    expect(cache).toEqual({ threads: threadsOf(chat), legacy: true });
    expect(await writeThreadCache('A', cache.threads)).toBe(true);
    expect(disk()).not.toHaveProperty([OLD]);
    expect(await readThreadCache('A')).toEqual({
      threads: threadsOf(chat),
      legacy: false,
    });
  });

  it('is folded in when an older build wrote it beside the rows', async () => {
    await start(chat);
    const threads = threadsOf([received(2), sent(4)]);
    threads.FRIEND.unreadCount = 5;
    await AsyncStorage.setItem(OLD, sealed(threads));
    const cache = (await readThreadCache('A'))!;
    expect(cache.legacy).toBe(true);
    expect(cache.threads.FRIEND.unreadCount).toBe(5);
    expect(await save([...chat, sent(4)])).toBe(true);
    expect(disk()).not.toHaveProperty([OLD]);
    expect(await load()).toEqual([...chat, sent(4)]);
  });

  it('stays until the new rows read back', async () => {
    const old = JSON.stringify(threadsOf(chat));
    await AsyncStorage.setItem(OLD, old);
    await load();
    intercept('getItem', async (go, name) => {
      const blob = (await go()) as string;
      return name === ROWS + 0 ? damage(blob) : blob;
    });
    expect(await save(chat)).toBe(false);
    expect(disk()[OLD]).toBe(old);
  });

  it('stays when a row reads back without one of its messages', async () => {
    const old = JSON.stringify(threadsOf(chat));
    await AsyncStorage.setItem(OLD, old);
    await load();
    intercept('getItem', async (go, name) =>
      name === ROWS + 0
        ? sealed(chat.filter(({ direction }) => direction === 'sent'))
        : go()
    );
    expect(await save(chat)).toBe(false);
    expect(disk()[OLD]).toBe(old);
  });

  it.each<[string, Message, boolean]>([
    ['a sent message', sent(1), false],
    ['an unconfirmed message', received(2, { status: 'pending' }), false],
    ['a confirmed received message', received(2), true],
    [
      'a send that was only in memory',
      sent(2, { id: 'pending-2', status: 'pending' }),
      true,
    ],
  ])(
    'is checked itself: without %s the write returns the right answer',
    async (_, missing, isReplaced) => {
      const old = JSON.stringify(threadsOf([missing, sent(3)]));
      await AsyncStorage.setItem(OLD, old);
      await load();
      expect(await save([sent(3)])).toBe(isReplaced);
      expect(disk()[OLD]).toBe(isReplaced ? undefined : old);
    }
  );

  it('is checked for what a message says, by its normalized ID', async () => {
    const id = '5NKU6RDMVUZNGRMMILGTX47ODXOWJYMQOZU2LM4H2N2I4A25XIHA';
    const twice =
      'GVHEWVJWKJCE2VSVLJHEOUSNJVEUYR2ULA2DOT2ELBHVOSSZJVIU6WSVGJGE2NCIGJHDESJUIEZDKWCJJBAQ';
    const old = JSON.stringify(threadsOf([sent(1, { id: twice })]));
    await AsyncStorage.setItem(OLD, old);
    await load();
    expect(await save([sent(1, { id, content: 'other' })])).toBe(false);
    expect(disk()[OLD]).toBe(old);
    expect(await save([sent(1, { id })])).toBe(true);
    expect(disk()).not.toHaveProperty([OLD]);
  });

  it('is left as it is when it is too big to read, and chat goes on', async () => {
    const old = sealed(threadsOf(chat));
    await AsyncStorage.setItem(OLD, old);
    await AsyncStorage.setItem(SYNC, '{"cursor":7,"keys":["K"]}');
    intercept('getItem', async (go, name) => {
      if (name === OLD) throw new Error(TOO_BIG);
      return go();
    });
    expect(await readThreadCache('A')).toEqual({ threads: {}, legacy: false });
    expect(JSON.parse(disk()[SYNC])).toEqual({ cursor: 0, keys: [], floor: 7 });
    expect(await save([sent(8)])).toBe(true);
    await AsyncStorage.setItem(SYNC, '{"cursor":8,"keys":["K"]}');
    // After a restart too, and it goes back only once.
    expect(await load()).toEqual([sent(8)]);
    expect(await save([sent(8), sent(9)])).toBe(true);
    expect(await load()).toEqual([sent(8), sent(9)]);
    expect(disk()[SYNC]).toBe('{"cursor":8,"keys":["K"]}');
    expect(disk()[OLD]).toBe(old);
  });

  it('is waited for when its read fails for another reason', async () => {
    await start(chat);
    await AsyncStorage.setItem(OLD, sealed(threadsOf([sent(4)])));
    await AsyncStorage.setItem(ROWS + 5, damage(disk()[ROWS + 0]));
    await AsyncStorage.setItem(SYNC, '{"cursor":7,"keys":["K"]}');
    const before = disk();
    intercept('getItem', async (go, name) => {
      if (name === OLD)
        throw new Error("Couldn't read row 0, col 0 from CursorWindow");
      return go();
    });
    await expect(readThreadCache('A')).rejects.toThrow('CursorWindow');
    expect(await save([sent(9)])).toBe(false);
    expect(changedSince(before)).toEqual([]);
    undoIntercepts();
    expect(await load()).toEqual([...chat, sent(4)]);
  });
});

describe('saveMessage', () => {
  const local = (n: number, more: Partial<Message> = {}) =>
    sent(n, { id: 'pending-' + n, status: 'failed', ...more });
  const signed = (n: number, more: Partial<Message> = {}) =>
    sent(n, {
      id: 'TX' + n,
      status: 'pending',
      localId: 'pending-' + n,
      lastValid: 100,
      ...more,
    });
  /** The JSON of every message in a row, in its order. */
  const rowOf = (name: string): string[] => {
    const bytes = decodeBase64(disk()[name].slice(5));
    const plain = nacl.secretbox.open(
      bytes.slice(24),
      bytes.slice(0, 24),
      decodeBase64(items.get(KEY)!)
    )!;
    return JSON.parse(new TextDecoder().decode(plain)).map((m: Message) =>
      JSON.stringify(m)
    );
  };

  it('swaps the message in its row, and changes nothing else', async () => {
    await start([sent(1), local(2), sent(3), ...many(5, 4)]);
    const before = disk();
    const row = rowOf(ROWS + 0);
    jest.mocked(AsyncStorage.setItem).mockClear();
    expect(await saveMessage('A', signed(2))).toBe(true);
    expect(changedSince(before)).toEqual([ROWS + 0]);
    expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
    expect(rowOf(ROWS + 0)).toEqual([
      row[0],
      JSON.stringify(signed(2)),
      ...row.slice(2),
    ]);
    // And back, under its first ID.
    expect(await saveMessage('A', local(2))).toBe(true);
    expect(rowOf(ROWS + 0)).toEqual(row);
    // The same again needs no write.
    jest.mocked(AsyncStorage.setItem).mockClear();
    expect(await saveMessage('A', local(2))).toBe(true);
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('puts a new message in the last row, or a new one when that is full', async () => {
    await start(many(2));
    expect(await saveMessage('A', sent(3))).toBe(true);
    expect(rowNames()).toEqual([ROWS + 0]);
    expect(await saveMessage('A', sent(4))).toBe(true);
    expect(rowNames()).toEqual([ROWS + 0, ROWS + 1]);
    expect(rowOf(ROWS + 1)).toEqual([JSON.stringify(sent(4))]);
    expect((await load()).map(({ id }) => id)).toEqual([
      'S1',
      'S2',
      'S3',
      'S4',
    ]);
  });

  it('saves the first message of an account, with its key and marker', async () => {
    await load();
    expect(await saveMessage('A', sent(1))).toBe(true);
    expect(await AsyncStorage.getItem('@messages/key/A')).toBe('1');
    expect(await load()).toEqual([sent(1)]);
  });

  it('keeps the chats apart: the same ID in another chat is another message', async () => {
    const other = local(1, { threadId: 'ELSE' });
    await start([other]);
    await saveMessage('A', signed(1));
    expect((await load()).map(({ id }) => id).sort()).toEqual([
      'TX1',
      'pending-1',
    ]);
  });

  it('keeps a confirmed copy', async () => {
    const done = signed(1, { status: 'confirmed', lastValid: undefined });
    await start([done]);
    for (const late of [signed(1), local(1)])
      expect(await saveMessage('A', late)).toBe(true);
    expect((await load()).map(({ status }) => status)).toEqual(['confirmed']);
  });

  it('saves nothing in a history that is not loaded', async () => {
    expect(await saveMessage('NEVER', sent(1))).toBe(false);
    await start(many(1));
    await forgetThreadCache('A');
    expect(await saveMessage('A', sent(2))).toBe(false);
    await load();
    const saving = saveMessage('A', sent(2));
    runWipeResets();
    expect(await saving).toBe(false);
    expect(await saveMessage('A', sent(2))).toBe(false);
    expect(rowNames()).toEqual([]);
  });

  it('answers no when a wipe comes during its write', async () => {
    await start(many(1));
    intercept('setItem', async (go) => {
      await go();
      runWipeResets();
    });
    expect(await saveMessage('A', sent(2))).toBe(false);
  });

  it('answers no when the write fails, and writes it again the next time', async () => {
    await start([local(1)]);
    intercept('setItem', () => Promise.reject(new Error('full')));
    expect(await saveMessage('A', signed(1))).toBe(false);
    undoIntercepts();
    expect(await load()).toEqual([local(1)]);

    intercept('setItem', () => Promise.reject(new Error('full')));
    expect(await saveMessage('A', signed(1))).toBe(false);
    undoIntercepts();
    expect(await saveMessage('A', signed(1))).toBe(true);
    expect(await load()).toEqual([signed(1)]);
  });

  it('seals every row again when the key is gone, the highest first', async () => {
    const messages = many(8);
    await start(messages);
    items.delete(KEY);
    const written: string[] = [];
    intercept('setItem', async (go, name) => {
      written.push(name);
      return go();
    });
    expect(await saveMessage('A', sent(1, { content: 'new' }))).toBe(true);
    expect(written).toEqual(['@messages/key/A', ROWS + 2, ROWS + 1, ROWS + 0]);
    expect((await load()).map(({ id }) => id)).toEqual(
      messages.map(({ id }) => id)
    );
  });

  // A whole save moves a message whose ID changed to the last row. If it stops
  // in between, the lower row on disk may be the only one that has it.
  it('does not write a row that lost a message to one that is not saved', async () => {
    await start(many(8));
    const moved = many(8).map((m) => (m.id === 'S1' ? { ...m, id: 'TX' } : m));
    intercept('setItem', () => Promise.reject(new Error('full')));
    expect(await save(moved)).toBe(false);
    undoIntercepts();
    const written: string[] = [];
    intercept('setItem', async (go, name) => {
      written.push(name);
      return go();
    });
    expect(await saveMessage('A', sent(2, { content: 'new' }))).toBe(true);
    expect(written).toEqual([ROWS + 2, ROWS + 0]);
    expect((await load()).map(({ content }) => content.slice(0, 2))).toContain(
      '1 '
    );
  });

  it('counts a retried message of the old row as held', async () => {
    await AsyncStorage.setItem(OLD, JSON.stringify(threadsOf([local(1)])));
    await readThreadCache('A');
    expect(await saveMessage('A', signed(1))).toBe(true);
    expect(disk()).toHaveProperty([OLD]);
    expect(await save([signed(1)])).toBe(true);
    expect(disk()).not.toHaveProperty([OLD]);
    expect(await load()).toEqual([signed(1)]);
  });
});

describe('the limit on a long history', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** A phone that takes `ms` for each value, one after the other. */
  const slowDown = (ms: number) => {
    let last: Promise<unknown> = Promise.resolve();
    for (const method of ['getItem', 'setItem'] as const)
      intercept(method, (go) => {
        last = last.then(() => new Promise((done) => setTimeout(done, ms)));
        return last.then(go);
      });
  };
  const messages = many(30);
  // Within the limit for a few calls in a row, but not for a tenth of them all.
  const SLOW = 0.3 * WRITE_TIMEOUT_MS;

  it('is on standing still: a slow load and migration both finish', async () => {
    await AsyncStorage.setItem(OLD, JSON.stringify(threadsOf(messages)));
    slowDown(SLOW);
    const migrated = jest.fn();
    void readThreadCache('A')
      .then((cache) => writeThreadCache('A', cache!.threads))
      .then(migrated);
    await jest.advanceTimersByTimeAsync(40 * SLOW);
    expect(migrated).toHaveBeenCalledWith(true);
    expect(rowNames()).toHaveLength(10);
    const loaded = jest.fn();
    void load().then(loaded);
    await jest.advanceTimersByTimeAsync(20 * SLOW);
    expect(loaded).toHaveBeenCalledWith(messages);
  });

  it('is not used up by a long healthy job in front', async () => {
    await start(messages);
    slowDown(SLOW);
    const read = jest.fn();
    const saved = jest.fn();
    void readThreadCache('A').then(read);
    void save([...messages, sent(31)]).then(saved);
    await jest.advanceTimersByTimeAsync(8 * SLOW);
    expect(read).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(12 * SLOW);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({}));
    expect(saved).toHaveBeenCalledWith(true);
  });

  it('is still on one call that hangs, and on what is queued behind it', async () => {
    await start(messages);
    intercept('getItem', (go, name) =>
      name === ROWS + 4 ? new Promise(() => {}) : go()
    );
    const read = jest.fn();
    const forgotten = jest.fn();
    void readThreadCache('A').then(read);
    void forgetThreadCache('A').catch(forgotten);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS - 1);
    expect(read).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledWith(null);
    expect(forgotten).toHaveBeenCalledWith(expect.any(Error));
  });
});
