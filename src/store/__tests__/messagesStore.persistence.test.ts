import {
  forgetThreadCache,
  readThreadCache,
  writeThreadCache,
} from '@/services/messaging/threadCache';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Message, MessageThread } from '@/services/messaging/types';
import { PENDING_PLACEHOLDER_PREFIX } from '@/services/messaging/placeholders';
import { useMessagesStore } from '@/store/messagesStore';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockFetch = jest.fn();
const mockNewest = jest.fn();
const mockFetchChat = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    clearKeyCache: jest.fn(),
    isKeyRegistered: async () => true,
    getKeyRing: async () => ({
      current: { pk: 'K' },
      previous: [],
      registered: new Set(['K']),
      signaturePk: 'K',
      complete: true,
      revoked: false,
    }),
    fetchAllConversations: (...args: unknown[]) => mockFetch(...args),
    newestMessageId: () => mockNewest(),
    fetchMessages: async (_me: string, friend: string) => ({
      messages: await mockFetchChat(friend),
      confirmedIds: [],
    }),
  },
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: { isUnlocked: () => true },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      wallet: {
        activeAccountId: 'active',
        accounts: [{ id: 'active', address: 'ME' }],
      },
    }),
  },
}));

import { secureStorage } from '@/platform';

const items = mockThreadStorage();
const store = useMessagesStore.getState;
// Where older versions saved the whole history.
const historyKey = '@messages/ME';
const rowKey = '@messages/rows/ME/0';
const chatsKey = '@messages/rows/ME/chats';
const syncKey = '@messages/sync/ME';
const isRow = (key: string) => /^@messages\/rows\/ME\/\d+$/.test(key);
const rowKeys = async () => (await AsyncStorage.getAllKeys()).filter(isRow);
const writes = () =>
  jest.mocked(AsyncStorage.setItem).mock.calls.filter(([key]) => isRow(key));
const saved = async (): Promise<Record<string, MessageThread>> =>
  (await readThreadCache('ME'))!.threads;

const received = (n: number, threadId = 'A'): Message => ({
  id: threadId + n,
  threadId,
  direction: 'received',
  content: String(n),
  timestamp: n * 1000,
  status: 'confirmed',
  sourceId: n,
});
const history = (count: number, threadId = 'A') =>
  Array.from({ length: count }, (_, i) => received(i + 1, threadId));

async function poll(messages: Message[] = [], recheck = false) {
  const conversations = new Map<string, Message[]>();
  let maxId: number | null = null;
  for (const message of messages) {
    const rows = conversations.get(message.threadId) ?? [];
    rows.push(message);
    conversations.set(message.threadId, rows);
    if (message.sourceId != null)
      maxId = Math.max(maxId ?? 0, message.sourceId);
  }
  mockFetch.mockResolvedValueOnce({
    conversations,
    confirmedIds: [],
    failed: [],
    stop: 'complete',
    maxId,
  });
  jest.mocked(AsyncStorage.setItem).mockClear();
  await store().fetchAllThreads('ME', undefined, { recheck });
  expect(store().lastError).toBeNull();
}

async function reload() {
  useMessagesStore.setState({
    threads: {},
    currentUserAddress: null,
    syncState: { cursor: null },
  });
  await store().loadCachedThreads('ME');
}

beforeEach(async () => {
  await store().clearCache();
  await AsyncStorage.clear();
  mockFetch.mockReset();
  mockNewest.mockReset();
});

it('keeps the threads reference and skips the history write on an empty poll', async () => {
  await poll([received(1)]);
  expect(writes()).toHaveLength(1);
  const { threads } = store();
  await poll();
  expect(store().threads).toBe(threads);
  expect(writes()).toHaveLength(0);
});

it('reuses a thread when all its incoming messages are already confirmed', async () => {
  await poll([received(1)]);
  const { threads } = store();
  await poll([received(1)]);
  expect(store().threads).toBe(threads);
  expect(writes()).toHaveLength(0);
});

it('writes a changed thread once and preserves its untouched neighbor', async () => {
  await poll([received(1), received(2, 'B')]);
  const { B } = store().threads;
  await poll([received(3)]);
  expect(writes()).toHaveLength(1);
  expect(store().threads.B).toBe(B);
  expect((await saved()).A.messages).toHaveLength(2);
});

it('retries a failed history write before advancing the cursor', async () => {
  await poll([received(1)]);
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('full'));
    await poll([received(2)]);
    expect(writes()).toHaveLength(1);
    expect(store().syncState.cursor).toBe(1);
    expect(JSON.parse((await AsyncStorage.getItem(syncKey))!).cursor).toBe(1);
    await poll([received(2)]);
    expect(writes()).toHaveLength(1);
    expect((await saved()).A.messages).toHaveLength(2);
    expect(store().syncState.cursor).toBe(2);
    expect(JSON.parse((await AsyncStorage.getItem(syncKey))!).cursor).toBe(2);
  } finally {
    error.mockRestore();
  }
});

it('stops the cursor when the second of several rows is not saved', async () => {
  await poll([received(1)]);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const set = jest.mocked(AsyncStorage.setItem);
  const real = set.getMockImplementation()!;
  set.mockImplementation((key, value) =>
    writes().length === 2 ? Promise.reject(Error('full')) : real(key, value)
  );
  const rows = oversized();
  await poll(rows);
  set.mockImplementation(real);
  expect(writes()).toHaveLength(2);
  expect(store().syncState.cursor).toBe(1);
  expect(JSON.parse((await AsyncStorage.getItem(syncKey))!).cursor).toBe(1);
  await poll(rows);
  expect(store().syncState.cursor).toBe(40);
  expect(Object.keys(await saved())).toEqual(FRIENDS);
});

it('writes an empty history again after clearing and adopting the same account', async () => {
  const chatWrites = () =>
    jest
      .mocked(AsyncStorage.setItem)
      .mock.calls.filter(([key]) => key === chatsKey);
  await poll();
  expect(chatWrites()).toHaveLength(1);
  await store().clearCache();
  expect(await AsyncStorage.getItem(chatsKey)).toBeNull();
  await store().loadCachedThreads('ME');
  await poll();
  expect(chatWrites()).toHaveLength(1);
});

it('saves every message of a long conversation while the history is small', async () => {
  const rows = history(250);
  const short = history(10, 'B');
  await poll([...rows].reverse().concat(short));
  const disk = await saved();
  expect(store().threads.A.messages).toEqual(rows);
  expect(disk.A.messages).toHaveLength(250);
  expect(disk.A).toEqual(store().threads.A);
  expect(disk.B).toEqual(store().threads.B);
  await poll();
  expect(writes()).toHaveLength(0);
});

it('keeps an older failed send in a long conversation', async () => {
  const failed: Message = {
    id: 'pending-retry',
    threadId: 'A',
    direction: 'sent',
    content: 'retry',
    timestamp: 0,
    status: 'failed',
  };
  await store().loadCachedThreads('ME');
  store().addMessage(failed);
  const rows = history(250);
  await poll(rows);
  const { messages } = (await saved()).A;
  expect(messages).toEqual([failed, ...rows]);
  expect(store().threads.A.messages).toHaveLength(251);
});

it('skips repeat writes while a long thread has a send that is not signed', async () => {
  await poll(history(250));
  store().addMessage({
    ...received(251),
    id: 'pending-local',
    direction: 'sent',
    status: 'pending',
  });
  await poll();
  // If the app stops now, nothing was sent.
  expect((await saved()).A.lastMessage).toMatchObject({
    id: 'pending-local',
    status: 'failed',
  });
  expect(store().threads.A.lastMessage?.status).toBe('pending');
  await poll();
  expect(writes()).toHaveLength(0);
});

it('recovers the greatest ingestion ID even when its message is the oldest', async () => {
  const rows = history(250);
  rows[0].sourceId = 500;
  await poll(rows);
  await AsyncStorage.removeItem(syncKey);
  await reload();
  expect(store().threads.A.messages).toHaveLength(250);
  // Other rows may never have been saved, so the sync starts over, and takes
  // what is held for history.
  expect(store().syncState).toEqual({ cursor: 0, keys: [], floor: 500 });
});

// Android can't read back a row near 2 MB, and has a limit for all of them. A
// sealed row is ASCII, so its length is its size.
const MAX_ROW_LENGTH = 150_000;
const MAX_LENGTH = 1_400_000;
const FRIENDS = ['A', 'B', 'C', 'D', 'E', 'F'];
const ids = (messages: Message[]) => messages.map((m) => m.id);
const longHistory = (count: number, content: string, threadId = 'A') =>
  history(count, threadId).map((m) => ({ ...m, content }));
// About 2.4 MB, although no conversation is over 200 messages.
const oversized = (content = 'x'.repeat(10_000)) =>
  FRIENDS.flatMap((friend) => longHistory(40, content, friend));
async function expectWithinLimits(maxRowLength = MAX_ROW_LENGTH) {
  const rows = await AsyncStorage.multiGet(await rowKeys());
  const lengths = rows.map(([, value]) => value!.length);
  expect(Math.max(...lengths)).toBeLessThan(maxRowLength);
  expect(lengths.reduce((sum, length) => sum + length)).toBeLessThan(
    MAX_LENGTH
  );
}

it('saves fewer messages of every conversation when the history is too large', async () => {
  const rows = oversized();
  await poll(rows);
  // Each row once.
  expect(writes()).toHaveLength((await rowKeys()).length);
  await expectWithinLimits();
  const disk = await saved();
  expect(Object.keys(disk)).toEqual(FRIENDS);
  for (const friend of FRIENDS) {
    const all = ids(rows.filter((m) => m.threadId === friend));
    expect(ids(disk[friend].messages)).toEqual(all.slice(-10));
    expect(disk[friend].lastMessage?.id).toBe(all[39]);
    expect(ids(store().threads[friend].messages)).toEqual(all);
    expect(store().threads[friend].unreadCount).toBe(40);
  }
});

it.each([200, 100, 50, 25, 10, 1])(
  'keeps %i messages of a conversation when that is the most that fits',
  async (cap) => {
    // The last message is saved twice: in the list and as lastMessage.
    const content = 'x'.repeat(900_000 / (cap + 1));
    const rows = longHistory(cap * 3, content);
    await poll(rows);
    expect(ids((await saved()).A.messages)).toEqual(ids(rows.slice(-cap)));
    // A row can't be shorter than its one message, here up to 450,000.
    await expectWithinLimits(cap === 1 ? MAX_LENGTH : undefined);
  }
);

it('keeps the newest message of every conversation even if that is too large', async () => {
  const content = 'x'.repeat(300_000);
  await poll([...longHistory(2, content), ...longHistory(2, content, 'B')]);
  const disk = await saved();
  expect(ids(disk.A.messages)).toEqual(['A2']);
  expect(ids(disk.B.messages)).toEqual(['B2']);
});

it('keeps an older failed send and the greatest ingestion ID when the history is too large', async () => {
  const failed: Message = {
    id: 'pending-retry',
    threadId: 'A',
    direction: 'sent',
    content: 'retry',
    timestamp: 0,
    status: 'failed',
  };
  await store().loadCachedThreads('ME');
  store().addMessage(failed);
  const rows = oversized();
  rows[0].sourceId = 500;
  await poll(rows);
  const { A } = await saved();
  expect(ids(A.messages)).toEqual([failed.id, ...ids(rows.slice(30, 40))]);
  expect(A.trimmedMaxSourceId).toBe(500);
  await AsyncStorage.removeItem(syncKey);
  await reload();
  expect(store().syncState).toEqual({ cursor: 0, keys: [], floor: 500 });
});

// Only the receiver's keys open a message, so what the user wrote can't be
// read again from the chain.
const asSent = (message: Message): Message => ({
  ...message,
  direction: 'sent',
  sourceId: undefined,
});

it.each([
  ['long', () => history(250), 250],
  ['too large', oversized, 10],
])(
  'keeps every sent message of a conversation that is %s, also after a restart',
  async (_size, makeRows, kept) => {
    const rows = makeRows();
    const mine = [asSent(rows[0]), asSent(rows[5])];
    await store().loadCachedThreads('ME');
    mine.forEach((message) => store().addMessage(message));
    await poll(rows.filter((row) => mine.every(({ id }) => id !== row.id)));
    await reload();
    const chat = rows.filter((row) => row.threadId === 'A');
    const held = store().threads.A.messages;
    expect(held.filter((m) => m.direction === 'sent')).toMatchObject(
      mine.map(({ id, content }) => ({ id, content, direction: 'sent' }))
    );
    expect(ids(store().threads.A.messages)).toEqual(
      ids(chat).filter(
        (id, i) => i >= chat.length - kept || ids(mine).includes(id)
      )
    );
  }
);

it('keeps every sent message when it migrates a legacy history that is too large', async () => {
  const rows = longHistory(250, 'x'.repeat(10_000)).map((row, i) =>
    i < 20 ? asSent(row) : row
  );
  await AsyncStorage.setItem(
    historyKey,
    JSON.stringify({
      A: {
        friendAddress: 'A',
        messages: rows,
        lastMessageTimestamp: 0,
        unreadCount: 0,
      },
    })
  );
  await reload();
  expect(ids((await saved()).A.messages)).toEqual([
    ...ids(rows.slice(0, 20)),
    ...ids(rows.slice(-50)),
  ]);
});

it('skips repeat writes while the history is too large', async () => {
  await poll(oversized());
  expect((await saved()).A.messages.length).toBeLessThan(40);
  await poll();
  expect(writes()).toHaveLength(0);
  await poll([received(41)]);
  // Its row, and the row of the message that it took the place of.
  expect(writes()).toHaveLength(2);
  await poll();
  expect(writes()).toHaveLength(0);
});

it('measures the history in bytes, not characters', async () => {
  // 720,000 characters, but three times as many bytes.
  await poll(oversized('あ'.repeat(3_000)));
  await expectWithinLimits();
  expect(Object.keys(await saved())).toEqual(FRIENDS);
});

it.each([
  ['too large', oversized, 10],
  ['small but long', () => history(250), 250],
])(
  'migrates a legacy history that is %s within the limit and keeps all of it in memory',
  async (_size, makeRows, kept) => {
    const rows = makeRows();
    const threads: Record<string, MessageThread> = {};
    for (const message of rows) {
      const thread = (threads[message.threadId] ??= {
        friendAddress: message.threadId,
        messages: [],
        lastMessageTimestamp: 0,
        unreadCount: 0,
      });
      thread.messages.push(message);
    }
    await AsyncStorage.setItem(historyKey, JSON.stringify(threads));
    await reload();
    await expectWithinLimits();
    const disk = await saved();
    expect(Object.keys(disk)).toEqual(Object.keys(threads));
    for (const [friend, { messages }] of Object.entries(threads)) {
      expect(ids(disk[friend].messages)).toEqual(ids(messages.slice(-kept)));
      expect(ids(store().threads[friend].messages)).toEqual(ids(messages));
    }
    await poll();
    expect(writes()).toHaveLength(0);
  }
);

it('excludes older history from unread counts when a recheck drains from zero', async () => {
  await poll(history(250).slice(-200));
  await store().markThreadAsRead('A', 'ME');
  await reload();
  mockNewest.mockResolvedValueOnce(50);
  await poll(history(50), true);
  expect(mockFetch.mock.calls[1][3]).toBe(0);
  expect(store().threads.A.messages).toHaveLength(250);
  expect(store().threads.A.unreadCount).toBe(0);
  await poll([received(251)]);
  expect(store().threads.A.unreadCount).toBe(1);
});

it('does not skip a write issued while an earlier one is still landing', async () => {
  await poll([received(1)]);
  const before = store().threads;
  const setItem = jest.mocked(AsyncStorage.setItem);
  const write = setItem.getMockImplementation()!;
  // History writes land in issue order, as AsyncStorage runs them; the first
  // one is held until released.
  let release!: () => void;
  let tail: Promise<unknown> = new Promise<void>((resolve) => {
    release = resolve;
  });
  setItem.mockImplementation((key, value) => {
    if (!isRow(key)) return write(key, value);
    const landed = tail.then(() => write(key, value));
    tail = landed.catch(() => undefined);
    return landed;
  });
  try {
    store().addMessage(received(2));
    useMessagesStore.setState({ threads: before });
    mockFetch.mockResolvedValueOnce({
      conversations: new Map(),
      confirmedIds: [],
      failed: [],
      stop: 'complete',
      maxId: null,
    });
    const second = store().fetchAllThreads('ME');
    for (let i = 0; i < 50; i++) await Promise.resolve();
    release();
    await second;
    await tail;
    expect(store().threads).toBe(before);
    expect((await saved()).A.messages.map((m) => m.id)).toEqual(['A1']);
  } finally {
    setItem.mockImplementation(write);
  }
});

describe('a first sync that is saved in several rows', () => {
  // Three of these fill a row.
  const content = 'x'.repeat(10_000);
  const server = Array.from({ length: 12 }, (_, i) => ({
    ...received(i + 1, i % 2 ? 'A' : 'B'),
    content,
  }));
  /** One sync from wherever the store is, with what the server has for it. */
  async function syncOnce() {
    mockFetch.mockImplementation(async (_me, _ring, _limit, afterId = 0) => {
      const conversations = new Map<string, Message[]>();
      const rows = server.filter(({ sourceId }) => sourceId! > afterId);
      for (const row of rows)
        conversations.set(row.threadId, [
          ...(conversations.get(row.threadId) ?? []),
          row,
        ]);
      const maxId = rows.length ? 12 : null;
      const rest = { confirmedIds: [], failed: [], stop: 'complete', maxId };
      return { conversations, ...rest };
    });
    await store().fetchAllThreads('ME');
    expect(store().lastError).toBeNull();
  }
  const disk = async () =>
    (await AsyncStorage.multiGet(await AsyncStorage.getAllKeys())) as [
      string,
      string,
    ][];

  it.each([
    ['at once', []],
    ['after one chat was opened', ['A']],
  ])('misses no message, wherever the app stops: %s', async (_, opened) => {
    await store().loadCachedThreads('ME');
    for (const friend of opened) {
      // Read by its chat, a message has no ingestion ID.
      mockFetchChat.mockResolvedValueOnce(
        server
          .filter(({ threadId }) => threadId === friend)
          .map(({ sourceId: _sourceId, ...row }) => row)
      );
      await store().fetchThreadMessages('ME', friend);
    }
    const disks = [await disk()];
    const set = jest.mocked(AsyncStorage.setItem);
    const real = set.getMockImplementation()!;
    set.mockImplementation(async (...args) => {
      await real(...args);
      disks.push(await disk());
    });
    await syncOnce();
    set.mockImplementation(real);
    expect(await rowKeys()).toHaveLength(4);
    const stopped = disks.filter((saved) =>
      saved.every(([key]) => key !== syncKey)
    );
    expect(stopped.length).toBeGreaterThan(3);

    for (const saved of stopped) {
      await AsyncStorage.clear();
      await AsyncStorage.multiSet(saved);
      await reload();
      await syncOnce();
      const { A, B } = store().threads;
      const rows = saved.filter(([key]) => isRow(key)).length;
      expect({ rows, A: ids(A.messages), B: ids(B.messages) }).toEqual({
        rows,
        A: ids(server.filter(({ threadId }) => threadId === 'A')),
        B: ids(server.filter(({ threadId }) => threadId === 'B')),
      });
      expect(store().syncState.cursor).toBe(12);
    }
  });
});

const body = 'private message 📨 from a friend';
const message = { ...received(7), content: body };
const sent: Message = {
  id: 'tx8',
  threadId: 'A',
  direction: 'sent',
  content: 'reply',
  timestamp: 8000,
  status: 'confirmed',
};
const pending: Message = {
  ...sent,
  id: PENDING_PLACEHOLDER_PREFIX + '9',
  timestamp: 9000,
  status: 'pending',
};
const keyName = 'voi_messages_key_ME';
const oldSyncKey = '@messages/committedid/ME';
const legacy = JSON.stringify({
  A: {
    friendAddress: 'A',
    messages: [message],
    lastMessage: message,
    lastMessageTimestamp: message.timestamp,
    unreadCount: 1,
  },
});

it('loads an empty account without creating a data key', async () => {
  await reload();
  expect(store().threads).toEqual({});
  expect(secureStorage.setItem).not.toHaveBeenCalled();
});

it('saves ciphertext, skips unchanged rows and restores the same threads on adoption', async () => {
  await poll([message]);
  const threads = store().threads;
  expect(writes()).toHaveLength(1);
  expect(writes()[0][1]).toMatch(/^vmc1:/);
  expect(writes()[0][1]).not.toContain(body);
  await poll([message]);
  expect(writes()).toHaveLength(0);
  await reload();
  expect(store().threads).toEqual(threads);
  expect(store().syncState.cursor).toBe(7);
});

it('displays legacy history and replaces it with rows', async () => {
  await AsyncStorage.setItem(historyKey, legacy);
  await reload();
  expect(store().threads.A.messages).toEqual([message]);
  expect(await AsyncStorage.getItem(historyKey)).toBeNull();
  expect(await AsyncStorage.getItem(rowKey)).toMatch(/^vmc1:/);
  expect(await AsyncStorage.getItem(rowKey)).not.toContain(body);
  expect(store().syncState).toEqual({ cursor: 0, keys: [], floor: 7 });
});

it.each(['write', 'key read'])(
  'leaves legacy history readable after a failed %s and retries on the next load',
  async (failure) => {
    await AsyncStorage.setItem(historyKey, legacy);
    if (failure === 'key read') {
      jest.mocked(secureStorage.getItem).mockRejectedValueOnce(Error('locked'));
    } else {
      const set = jest.mocked(AsyncStorage.setItem);
      const real = set.getMockImplementation()!;
      set.mockImplementation((key, value) => {
        if (!isRow(key)) return real(key, value);
        set.mockImplementation(real);
        return Promise.reject(Error('full'));
      });
    }
    jest.mocked(AsyncStorage.setItem).mockClear();
    await reload();
    expect(store().threads.A.messages).toEqual([message]);
    expect(await AsyncStorage.getItem(historyKey)).toBe(legacy);
    if (failure === 'key read') {
      expect(secureStorage.setItem).not.toHaveBeenCalled();
      expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    }
    await store().loadCachedThreads('ME');
    expect(await AsyncStorage.getItem(historyKey)).toBeNull();
    expect(await AsyncStorage.getItem(rowKey)).toMatch(/^vmc1:/);
  }
);

it('resets history and both cursors together when the key is gone', async () => {
  await poll([message]);
  await AsyncStorage.setItem(oldSyncKey, '5');
  items.delete(keyName);
  jest.clearAllMocks();
  await reload();
  expect(AsyncStorage.multiRemove).toHaveBeenCalledTimes(1);
  expect(AsyncStorage.multiRemove).toHaveBeenCalledWith(
    expect.arrayContaining([rowKey, chatsKey, syncKey, oldSyncKey])
  );
  for (const key of [rowKey, chatsKey, syncKey, oldSyncKey])
    expect(await AsyncStorage.getItem(key)).toBeNull();
  expect(secureStorage.setItem).not.toHaveBeenCalled();
  expect(secureStorage.deleteItem).not.toHaveBeenCalled();
  expect(items.has(keyName)).toBe(false);
  expect(store().syncState.cursor).toBeNull();
  expect(store().threads).toEqual({});
});

it.each([
  ['an old row of an unknown format', historyKey, 'vmc2:future'],
  ['an old row that fails authentication', historyKey, 'vmc1:AAAA'],
  ['a row that fails authentication', rowKey, 'vmc1:AAAA'],
])(
  'keeps %s, and syncs from the start without counting it as news',
  async (_, key, blob) => {
    await poll([message]);
    if (key === historyKey) await AsyncStorage.multiRemove([rowKey, chatsKey]);
    await AsyncStorage.setItem(key, blob);
    const original = items.get(keyName);
    jest.clearAllMocks();
    await reload();
    // Nothing is removed but the name that a damaged row had.
    expect(
      jest.mocked(AsyncStorage.multiRemove).mock.calls.flatMap(([keys]) => keys)
    ).toEqual(key === rowKey ? [rowKey] : []);
    const kept = key === rowKey ? '@messages/rows/ME/x0' : historyKey;
    expect(await AsyncStorage.getItem(kept)).toBe(blob);
    expect(items.get(keyName)).toBe(original);
    expect(store().threads).toEqual({});
    expect(store().syncState).toEqual({ cursor: 0, keys: [], floor: 7 });
    await poll([message]);
    expect(store().threads.A.messages).toEqual([message]);
    expect(store().threads.A.unreadCount).toBe(0);
    expect(await AsyncStorage.getItem(kept)).toBe(blob);
  }
);

it.each([
  ['a row', rowKey],
  ['the chats row', chatsKey],
])(
  'shows everything after a load that failed because the read of %s failed once',
  async (_, key) => {
    await poll([received(1), received(2), received(3, 'B')]);
    const get = jest.mocked(AsyncStorage.getItem);
    const real = get.getMockImplementation()!;
    get.mockImplementation((name, ...rest) => {
      if (name !== key) return real(name, ...rest);
      get.mockImplementation(real);
      return Promise.reject(
        Error("Couldn't read row 0, col 0 from CursorWindow")
      );
    });
    await expect(reload()).rejects.toThrow('CursorWindow');
    expect(store().currentUserAddress).toBeNull();
    await poll([received(4, 'B')]);
    const { A, B } = store().threads;
    expect(ids(A.messages)).toEqual(['A1', 'A2']);
    expect(ids(B.messages)).toEqual(['B3', 'B4']);
    expect([A.unreadCount, B.unreadCount]).toEqual([2, 2]);
    await reload();
    expect(store().threads).toEqual({ A, B });
  }
);

it('takes the cursor of an older version for the start of what is news', async () => {
  await AsyncStorage.setItem(historyKey, 'vmc1:too big');
  await AsyncStorage.setItem(oldSyncKey, '60');
  const get = jest.mocked(AsyncStorage.getItem);
  const real = get.getMockImplementation()!;
  get.mockImplementation((name, ...rest) =>
    name === historyKey
      ? Promise.reject(Error('Row too big to fit into CursorWindow'))
      : real(name, ...rest)
  );
  try {
    await reload();
    expect(JSON.parse((await AsyncStorage.getItem(syncKey))!)).toEqual({
      cursor: 0,
      keys: [],
      floor: 60,
    });
    await poll([received(59), received(60), received(61)]);
    expect(store().threads.A.messages).toHaveLength(3);
    expect(store().threads.A.unreadCount).toBe(1);
  } finally {
    get.mockImplementation(real);
  }
});

it('blocks writes and sync while the key is unreadable and retries adoption after unlock', async () => {
  await poll([message]);
  const original = await AsyncStorage.getItem(rowKey);
  const cursor = await AsyncStorage.getItem(syncKey);
  jest.clearAllMocks();
  jest
    .mocked(secureStorage.getItem)
    .mockRejectedValueOnce(Error('locked'))
    .mockRejectedValueOnce(Error('locked'));
  await reload();
  expect(store().syncState.cursor).toBeNull();
  store().addMessage(received(8));
  store().addMessage(pending);
  await store().markThreadAsRead('A', 'ME');
  store().toggleShowHiddenThreads();
  const threads = store().threads;
  await store().fetchAllThreads('ME');
  expect(store().threads).toBe(threads);
  expect(store().threads.A.messages).toEqual([received(8), pending]);
  expect(store().showHiddenThreads).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
  expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
  expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(secureStorage.setItem).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem(rowKey)).toBe(original);
  expect(await AsyncStorage.getItem(syncKey)).toBe(cursor);
  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, received(8), pending]);
  expect(store().syncState.cursor).toBe(7);
});

it('merges unsaved sends after unlock, and saves one that is not signed as failed', async () => {
  await poll([message]);
  jest.mocked(secureStorage.getItem).mockRejectedValueOnce(Error('locked'));
  await reload();
  store().addMessage(sent);
  store().addMessage(pending);
  const other = {
    ...pending,
    threadId: 'B',
    id: PENDING_PLACEHOLDER_PREFIX + '10',
  };
  const failed = { ...other, status: 'failed' as const };
  store().addMessage(failed);

  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, sent, pending]);
  expect(store().threads.A.lastMessage).toEqual(pending);
  expect(store().threads.B.messages).toEqual([failed]);
  const disk = await saved();
  const unsigned = { ...pending, status: 'failed' };
  expect(disk.A.messages).toEqual([message, sent, unsigned]);
  expect(disk.A.lastMessage).toEqual(unsigned);
  expect(disk.B.messages).toEqual([failed]);
});

it('keeps unsaved sends through repeated migration failures', async () => {
  await AsyncStorage.setItem(historyKey, legacy);
  jest
    .mocked(secureStorage.getItem)
    .mockRejectedValueOnce(Error('locked'))
    .mockRejectedValueOnce(Error('locked'));
  await reload();
  store().addMessage(sent);
  store().addMessage(pending);
  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, sent, pending]);
  expect(await AsyncStorage.getItem(historyKey)).toBe(legacy);

  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, sent, pending]);
  expect(await AsyncStorage.getItem(historyKey)).toBeNull();
  const disk = await saved();
  expect(disk.A.messages).toEqual([
    message,
    sent,
    { ...pending, status: 'failed' },
  ]);
});

it('keeps a send that fails while the retry is migrating legacy history', async () => {
  await AsyncStorage.setItem(historyKey, legacy);
  jest.mocked(secureStorage.getItem).mockRejectedValueOnce(Error('locked'));
  await reload();
  store().addMessage(pending);
  const failed: Message = { ...pending, status: 'failed' };
  jest.mocked(secureStorage.getItem).mockImplementationOnce(async () => {
    const { A } = store().threads;
    useMessagesStore.setState({
      threads: { A: { ...A, messages: [failed], lastMessage: failed } },
    });
    return null;
  });
  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, failed]);
  expect((await saved()).A.messages).toEqual([message, failed]);
});

it('keeps the previous cursor and blob if the key read throws during a write', async () => {
  await poll([message]);
  const original = await AsyncStorage.getItem(rowKey);
  jest.clearAllMocks();
  jest.mocked(secureStorage.getItem).mockRejectedValueOnce(Error('locked'));
  await poll([received(8)]);
  expect(secureStorage.setItem).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(0);
  expect(await AsyncStorage.getItem(rowKey)).toBe(original);
  expect(store().syncState.cursor).toBe(7);
});

it('cannot restore forgotten rows or their cursor when the address is added again', async () => {
  await poll([message]);
  await forgetThreadCache('ME');
  await store().loadCachedThreads('ME');
  expect(store().threads).toEqual({});
  expect(store().syncState.cursor).toBeNull();
  expect(await rowKeys()).toEqual([]);
  expect(await AsyncStorage.getItem('@messages/key/ME')).toBeNull();
  expect(items.has(keyName)).toBe(false);
});

it('drops a pending history write if the cache is cleared during the key read', async () => {
  await poll([message]);
  let release!: (key: string) => void;
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  let reached!: () => void;
  const reading = new Promise<void>((resolve) => {
    reached = resolve;
  });
  jest.mocked(secureStorage.getItem).mockImplementationOnce(() => {
    reached();
    return pending;
  });
  const saving = poll([received(8)]);
  await reading;
  const cleared = store().clearCache();
  release(items.get(keyName)!);
  await cleared;
  await saving;
  expect(await rowKeys()).toEqual([]);
  expect(await AsyncStorage.getItem(syncKey)).toBeNull();
});

it('finishes sync without advancing the cursor behind a stuck key read', async () => {
  await poll([message]);
  let release!: (key: string) => void;
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  jest.useFakeTimers();
  try {
    jest.mocked(secureStorage.getItem).mockReturnValueOnce(pending);
    const saved = jest.fn();
    const current = () => store().currentUserAddress === 'ME';
    const { threads } = store();
    const changed = { ...threads, B: threads.A };
    void writeThreadCache('ME', changed, current).then(saved);
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    expect(saved).toHaveBeenCalledWith(false);
    for (const id of [8, 9]) {
      const finished = jest.fn();
      void poll([received(id)]).then(finished);
      await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
      expect(finished).toHaveBeenCalledTimes(1);
      expect(store().syncState.cursor).toBe(7);
      expect(writes()).toHaveLength(0);
    }
    expect(mockFetch).toHaveBeenCalledTimes(3);
  } finally {
    jest.useRealTimers();
    const cleared = store().clearCache();
    release(items.get(keyName)!);
    await cleared;
    await readThreadCache('ME');
  }
  expect(await rowKeys()).toEqual([]);
  expect(await AsyncStorage.getItem(syncKey)).toBeNull();
});
