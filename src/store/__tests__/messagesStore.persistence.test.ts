import {
  forgetThreadCache,
  readThreadCache,
  writeThreadCache,
} from '@/services/messaging/threadCache';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Message, MessageThread } from '@/services/messaging/types';
import {
  PENDING_PLACEHOLDER_PREFIX,
  useMessagesStore,
} from '@/store/messagesStore';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockFetch = jest.fn();
const mockNewest = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    clearKeyCache: jest.fn(),
    isKeyRegistered: async () => true,
    getKeyRing: async () => ({
      current: { pk: 'K' },
      previous: [],
      registered: new Set(['K']),
      complete: true,
      revoked: false,
    }),
    fetchAllConversations: (...args: unknown[]) => mockFetch(...args),
    newestMessageId: () => mockNewest(),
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
const historyKey = '@messages/ME';
const syncKey = '@messages/sync/ME';
const writes = () =>
  jest
    .mocked(AsyncStorage.setItem)
    .mock.calls.filter(([key]) => key === historyKey);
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

it('writes an empty history again after clearing and adopting the same account', async () => {
  await poll();
  expect(writes()).toHaveLength(1);
  await store().clearCache();
  expect(await AsyncStorage.getItem(historyKey)).toBeNull();
  await store().loadCachedThreads('ME');
  await poll();
  expect(writes()).toHaveLength(1);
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
  store().addPendingMessage(failed);
  const rows = history(250);
  await poll(rows);
  const { messages } = (await saved()).A;
  expect(messages).toEqual([failed, ...rows]);
  expect(store().threads.A.messages).toHaveLength(251);
});

it('skips repeat writes when filtering a memory-only send from a long thread', async () => {
  await poll(history(250));
  store().addPendingMessage({
    ...received(251),
    id: 'pending-local',
    direction: 'sent',
    status: 'pending',
  });
  await poll();
  expect((await saved()).A.lastMessage?.id).toBe('A250');
  await poll();
  expect(writes()).toHaveLength(0);
});

it('recovers the greatest ingestion ID even when its message is the oldest', async () => {
  const rows = history(250);
  rows[0].sourceId = 500;
  await poll(rows);
  const maxId = Math.max(...store().threads.A.messages.map((m) => m.sourceId!));
  await AsyncStorage.removeItem(syncKey);
  await reload();
  expect(store().threads.A.messages).toHaveLength(250);
  expect(store().syncState.cursor).toBe(maxId);
});

// Android can't read back a row near 2 MB. A sealed row is ASCII, so its
// length is its size.
const MAX_ROW_LENGTH = 1_400_000;
const FRIENDS = ['A', 'B', 'C', 'D', 'E', 'F'];
const ids = (messages: Message[]) => messages.map((m) => m.id);
const longHistory = (count: number, content: string, threadId = 'A') =>
  history(count, threadId).map((m) => ({ ...m, content }));
// About 2.4 MB, although no conversation is over 200 messages.
const oversized = (content = 'x'.repeat(10_000)) =>
  FRIENDS.flatMap((friend) => longHistory(40, content, friend));
const rowLength = async () => (await AsyncStorage.getItem(historyKey))!.length;

it('saves fewer messages of every conversation when the history is too large', async () => {
  const rows = oversized();
  await poll(rows);
  expect(writes()).toHaveLength(1);
  expect(await rowLength()).toBeLessThan(MAX_ROW_LENGTH);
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
    expect(await rowLength()).toBeLessThan(MAX_ROW_LENGTH);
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
  store().addPendingMessage(failed);
  const rows = oversized();
  rows[0].sourceId = 500;
  await poll(rows);
  const { A } = await saved();
  expect(ids(A.messages)).toEqual([failed.id, ...ids(rows.slice(30, 40))]);
  expect(A.trimmedMaxSourceId).toBe(500);
  await AsyncStorage.removeItem(syncKey);
  await reload();
  expect(store().syncState.cursor).toBe(500);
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
  expect(writes()).toHaveLength(1);
  await poll();
  expect(writes()).toHaveLength(0);
});

it('measures the history in bytes, not characters', async () => {
  // 720,000 characters, but three times as many bytes.
  await poll(oversized('あ'.repeat(3_000)));
  expect(await rowLength()).toBeLessThan(MAX_ROW_LENGTH);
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
    expect(await rowLength()).toBeLessThan(MAX_ROW_LENGTH);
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
    if (key !== historyKey) return write(key, value);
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

it('displays and replaces legacy history in place', async () => {
  await AsyncStorage.setItem(historyKey, legacy);
  await reload();
  expect(store().threads.A.messages).toEqual([message]);
  expect(await AsyncStorage.getItem(historyKey)).toMatch(/^vmc1:/);
  expect(await AsyncStorage.getItem(historyKey)).not.toContain(body);
  expect(store().syncState.cursor).toBe(7);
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
        if (key !== historyKey) return real(key, value);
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
    expect(await AsyncStorage.getItem(historyKey)).toMatch(/^vmc1:/);
  }
);

it.each(['absent key', 'unknown format', 'failed authentication'])(
  'resets history and both cursors together for %s',
  async (problem) => {
    await poll([message]);
    await AsyncStorage.setItem(oldSyncKey, '5');
    if (problem === 'absent key') items.delete(keyName);
    if (problem === 'unknown format')
      await AsyncStorage.setItem(historyKey, 'vmc2:future');
    if (problem === 'failed authentication') {
      const blob = (await AsyncStorage.getItem(historyKey))!;
      await AsyncStorage.setItem(
        historyKey,
        blob.slice(0, 5) + (blob[5] === 'A' ? 'B' : 'A') + blob.slice(6)
      );
    }
    const original = items.get(keyName);
    jest.clearAllMocks();
    await reload();
    expect(AsyncStorage.multiRemove).toHaveBeenCalledTimes(1);
    expect(AsyncStorage.multiRemove).toHaveBeenCalledWith(
      expect.arrayContaining([historyKey, syncKey, oldSyncKey])
    );
    for (const key of [historyKey, syncKey, oldSyncKey])
      expect(await AsyncStorage.getItem(key)).toBeNull();
    expect(secureStorage.setItem).not.toHaveBeenCalled();
    expect(secureStorage.deleteItem).not.toHaveBeenCalled();
    expect(items.get(keyName)).toBe(original);
    expect(store().syncState.cursor).toBeNull();
    expect(store().threads).toEqual({});
  }
);

it('blocks writes and sync while the key is unreadable and retries adoption after unlock', async () => {
  await poll([message]);
  const original = await AsyncStorage.getItem(historyKey);
  const cursor = await AsyncStorage.getItem(syncKey);
  jest.clearAllMocks();
  jest
    .mocked(secureStorage.getItem)
    .mockRejectedValueOnce(Error('locked'))
    .mockRejectedValueOnce(Error('locked'));
  await reload();
  expect(store().syncState.cursor).toBeNull();
  store().addMessage(received(8));
  store().addPendingMessage(pending);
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
  expect(await AsyncStorage.getItem(historyKey)).toBe(original);
  expect(await AsyncStorage.getItem(syncKey)).toBe(cursor);
  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, received(8), pending]);
  expect(store().syncState.cursor).toBe(7);
});

it('merges unsaved sends after unlock and keeps a pending placeholder only in memory', async () => {
  await poll([message]);
  jest.mocked(secureStorage.getItem).mockRejectedValueOnce(Error('locked'));
  await reload();
  store().addMessage(sent);
  store().addPendingMessage(pending);
  const other = {
    ...pending,
    threadId: 'B',
    id: PENDING_PLACEHOLDER_PREFIX + '10',
  };
  store().addPendingMessage(other);
  store().failPendingMessage(other.id);

  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, sent, pending]);
  expect(store().threads.A.lastMessage).toEqual(pending);
  const failed = { ...other, status: 'failed' };
  expect(store().threads.B.messages).toEqual([failed]);
  const disk = await saved();
  expect(disk.A.messages).toEqual([message, sent]);
  expect(disk.A.lastMessage).toEqual(sent);
  expect(disk.B.messages).toEqual([failed]);
  store().settlePendingMessage(pending.id, 'tx9');
  expect(store().threads.A.lastMessage?.id).toBe('tx9');
});

it('keeps unsaved sends through repeated migration failures and filters placeholders on migration', async () => {
  await AsyncStorage.setItem(historyKey, legacy);
  jest
    .mocked(secureStorage.getItem)
    .mockRejectedValueOnce(Error('locked'))
    .mockRejectedValueOnce(Error('locked'));
  await reload();
  store().addMessage(sent);
  store().addPendingMessage(pending);
  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, sent, pending]);
  expect(await AsyncStorage.getItem(historyKey)).toBe(legacy);

  await store().loadCachedThreads('ME');
  expect(store().threads.A.messages).toEqual([message, sent, pending]);
  expect(await AsyncStorage.getItem(historyKey)).toMatch(/^vmc1:/);
  const disk = await saved();
  expect(disk.A.messages).toEqual([message, sent]);
  expect(disk.A.lastMessage).toEqual(sent);
});

it('keeps a send that fails while the retry is migrating legacy history', async () => {
  await AsyncStorage.setItem(historyKey, legacy);
  jest.mocked(secureStorage.getItem).mockRejectedValueOnce(Error('locked'));
  await reload();
  store().addPendingMessage(pending);
  jest.mocked(secureStorage.getItem).mockImplementationOnce(async () => {
    store().failPendingMessage(pending.id);
    return null;
  });
  await store().loadCachedThreads('ME');
  const failed = { ...pending, status: 'failed' };
  expect(store().threads.A.messages).toEqual([message, failed]);
  expect((await saved()).A.messages).toEqual([message, failed]);
});

it('keeps the previous cursor and blob if the key read throws during a write', async () => {
  await poll([message]);
  const original = await AsyncStorage.getItem(historyKey);
  jest.clearAllMocks();
  jest.mocked(secureStorage.getItem).mockRejectedValueOnce(Error('locked'));
  await poll([received(8)]);
  expect(secureStorage.setItem).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(0);
  expect(await AsyncStorage.getItem(historyKey)).toBe(original);
  expect(store().syncState.cursor).toBe(7);
});

it('cannot restore forgotten rows or their cursor when the address is added again', async () => {
  await poll([message]);
  await forgetThreadCache('ME');
  await store().loadCachedThreads('ME');
  expect(store().threads).toEqual({});
  expect(store().syncState.cursor).toBeNull();
  expect(await AsyncStorage.getItem(historyKey)).toBeNull();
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
  await store().clearCache();
  release(items.get(keyName)!);
  await saving;
  expect(await AsyncStorage.getItem(historyKey)).toBeNull();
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
    void writeThreadCache('ME', store().threads, current).then(saved);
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
    await store().clearCache();
    release(items.get(keyName)!);
    await readThreadCache('ME');
  }
  expect(await AsyncStorage.getItem(historyKey)).toBeNull();
  expect(await AsyncStorage.getItem(syncKey)).toBeNull();
});
