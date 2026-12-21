import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Message, MessageThread } from '@/services/messaging/types';
import { useMessagesStore } from '@/store/messagesStore';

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

const store = useMessagesStore.getState;
const historyKey = '@messages/ME';
const syncKey = '@messages/sync/ME';
const writes = () =>
  jest
    .mocked(AsyncStorage.setItem)
    .mock.calls.filter(([key]) => key === historyKey);
const saved = async (): Promise<Record<string, MessageThread>> =>
  JSON.parse((await AsyncStorage.getItem(historyKey)) ?? '{}');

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

it('saves the newest 200 messages and leaves short threads and session history intact', async () => {
  const rows = history(250);
  const short = history(10, 'B');
  await poll([...rows].reverse().concat(short));
  const disk = await saved();
  expect(store().threads.A.messages).toEqual(rows);
  expect(disk.A.messages).toHaveLength(200);
  expect(disk.A).toEqual({ ...store().threads.A, messages: rows.slice(-200) });
  expect(disk.B).toEqual(store().threads.B);
  await poll();
  expect(writes()).toHaveLength(0);
});

it('keeps an older failed send alongside the newest 200 messages', async () => {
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
  expect(messages).toHaveLength(201);
  expect(messages).toEqual([failed, ...rows.slice(-200)]);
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

it('recovers the greatest ingestion ID even when its timestamp falls outside the cap', async () => {
  const rows = history(250);
  rows[0].sourceId = 500;
  await poll(rows);
  const maxId = Math.max(...store().threads.A.messages.map((m) => m.sourceId!));
  await AsyncStorage.removeItem(syncKey);
  await reload();
  expect(store().threads.A.messages).toHaveLength(200);
  expect(store().syncState.cursor).toBe(maxId);
});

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
