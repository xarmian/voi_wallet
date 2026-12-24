/**
 * What a sync keeps, and how far it moves its cursor, when the keys are zeroed
 * by a lock, when some keys may be missing, and when a message is damaged. The
 * store, the messaging service and the crypto are real. The network, the
 * wallet and secure storage are faked.
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

let mockMe = '';
let mockFriend = '';
/** FRIEND's key is here too, so that the account can be rekeyed to it. */
let mockHasFriendKey = true;
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      wallet: {
        activeAccountId: 'me',
        accounts: [{ id: 'me', address: mockMe }],
      },
    }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: async () => ({
      accounts: [
        { id: 'me', address: mockMe, type: 'standard' },
        {
          id: 'friend',
          address: mockFriend,
          type: mockHasFriendKey ? 'standard' : 'watch',
        },
      ],
    }),
  },
}));
const mockGetPrivateKey = jest.fn();
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (id: string) => mockGetPrivateKey(id),
  },
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));

let mockRows: ReturnType<typeof rowOf>[] = [];
let mockMimirUp = true;
let mockDuringFetch: () => unknown = () => {};
/** Where each fetch from MIMIR started: after an id, or at the newest row. */
let mockFetches: (number | 'newest')[] = [];
const mockNewest = jest.fn();
jest.mock('@/services/supabase', () => ({
  getSupabaseClient: () => {
    let afterId: number | undefined;
    let beforeRound = Infinity;
    let limit = 0;
    const query: Record<string, unknown> = {};
    const clauses: Record<string, unknown[]> = {};
    for (const method of 'schema from select or order'.split(' '))
      query[method] = (...args: unknown[]) => {
        clauses[method] = args;
        return query;
      };
    query.gt = (_column: string, id: number) => ((afterId = id), query);
    query.lt = (_column: string, round: number) => (
      (beforeRound = round),
      query
    );
    query.limit = (rows: number) => {
      if (clauses.select[0] === 'id') return mockNewest(clauses, rows);
      limit = rows;
      return query;
    };
    query.then = async (resolve: (result: unknown) => void) => {
      const after = afterId;
      mockFetches.push(after ?? 'newest');
      await mockDuringFetch();
      const rows = mockRows
        .filter(({ round }) => round < beforeRound)
        .sort((a, b) => (after === undefined ? b.round - a.round : a.id - b.id))
        .filter(({ id }) => after === undefined || id > after);
      resolve(
        mockMimirUp
          ? { data: rows.slice(0, limit), error: null }
          : { data: null, error: { message: 'down' } }
      );
    };
    return query;
  },
}));

let mockRecords: unknown[] = [];
let mockRecordReads = 0;
let mockDuringRecords = () => {};
let mockIndexerUp = true;
let mockAuth: string | undefined;
type MockBounds = { maxRound: number; limit: number };
jest.mock('@/services/network', () => {
  const search = (answer: (bounds: MockBounds) => unknown[]) => () => {
    const query: Record<string, unknown> = {};
    const bounds: MockBounds = { maxRound: Infinity, limit: Infinity };
    for (const method of 'address addressRole notePrefix txType'.split(' '))
      query[method] = () => query;
    for (const bound of ['maxRound', 'limit'] as const)
      query[bound] = (value: number) => ((bounds[bound] = value), query);
    query.do = async () => {
      if (!mockIndexerUp) throw new Error('down');
      return { transactions: answer(bounds) };
    };
    return query;
  };
  const indexer = {
    searchForTransactions: search(() => {
      mockRecordReads++;
      mockDuringRecords();
      return mockRecords;
    }),
    lookupAccountTransactions: search(({ maxRound, limit }) =>
      mockRows
        .filter(({ round }) => round <= maxRound)
        .sort((a, b) => b.round - a.round)
        .slice(0, limit)
        .map(mockTxnOf)
    ),
  };
  const network = {
    getAccountRekeyInfo: async () => ({
      isRekeyed: !!mockAuth,
      authAddress: mockAuth,
    }),
    getIndexerClient: () => indexer,
  };
  return { NetworkService: { getInstance: () => network } };
});

import {
  forgetThreadCache,
  readThreadCache,
} from '@/services/messaging/threadCache';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { encodeBase64 } from 'tweetnacl-util';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import MessagingService from '@/services/messaging';
import * as messageCrypto from '@/services/messaging/crypto';
import {
  deriveChatKey,
  sealPrevious,
  type RingKey,
} from '@/services/messaging/chatKeys';
import {
  createMessageNoteV2,
  encryptMessageV2,
} from '@/services/messaging/crypto';
import {
  clearMessagingKeyCache,
  deriveSignatureKey,
} from '@/services/messaging/keyDerivation';
import { AppLockSignal } from '@/services/secure/appLockState';
import type { Message, MessageThread } from '@/services/messaging/types';
import { redactKeyName } from '@/services/wipe/allowList';
import { useMessagesStore } from '@/store/messagesStore';

const ME = makeAccount('store-key-ring:me');
const FRIEND = makeAccount('store-key-ring:friend');
const OTHER = makeAccount('store-key-ring:other');
const utf8 = (text: string) => new TextEncoder().encode(text);

const oldKey = deriveSignatureKey(ME.sk, ME.addr);
const newKey = deriveChatKey(ME.sk.slice(0, 32), 'ed25519', ME.addr);
/** A key this device knows only through the account's records. */
const carriedKey = deriveChatKey(FRIEND.sk.slice(0, 32), 'ed25519', ME.addr);

const rowOf = (id: number, from: typeof ME, to: typeof ME, note: string) => ({
  id,
  txid: `TX${id}`,
  sender: from.addr,
  receiver: to.addr,
  round: 10 + id,
  timestamp: 1_000 + id,
  version: 2,
  note,
});
const noteTo = async (key: RingKey, text: string, from = FRIEND) =>
  createMessageNoteV2(await encryptMessageV2(text, from.pk, key.publicKey));
const received = async (id: number, key: RingKey) =>
  rowOf(id, FRIEND, ME, await noteTo(key, `message ${id}`));
const mockTxnOf = (row: ReturnType<typeof rowOf>) => ({
  id: row.txid,
  sender: row.sender,
  note: utf8(row.note),
  paymentTransaction: { receiver: row.receiver },
  confirmedRound: BigInt(row.round),
  roundTime: row.timestamp,
  fee: 1_000n,
});
const recordOf = (round: number, note: string) => ({
  ...mockTxnOf(rowOf(round, ME, ME, note)),
  intraRoundOffset: 0,
});

mockThreadStorage();

const store = () => useMessagesStore.getState();
const sync = () => store().fetchAllThreads(ME.addr);
const shown = () => store().threads[FRIEND.addr]?.messages ?? [];
const texts = () => shown().map(({ content }) => content);
const SYNC_KEY = `@messages/sync/${ME.addr}`;
const savedSync = async () =>
  JSON.parse((await AsyncStorage.getItem(SYNC_KEY)) ?? 'null');
const savedCursor = async () => {
  const saved = await savedSync();
  return saved
    ? String(saved.cursor)
    : AsyncStorage.getItem(`@messages/committedid/${ME.addr}`);
};
const savedThread = async () =>
  (await readThreadCache(ME.addr))!.threads[FRIEND.addr];
const savedTexts = async () =>
  (await savedThread()).messages.map((message) => message.content);
const isRow = (key: string, address = ME.addr) =>
  key.startsWith(`@messages/rows/${address}/`);
/** The first row of the saved history. */
const savedThreads = () => AsyncStorage.getItem(`@messages/rows/${ME.addr}/0`);
/** What AuthContext does on a lock. */
const lock = () => {
  AppLockSignal.setUnlocked(false);
  clearMessagingKeyCache();
};
/** The app starts again, with only what was saved. */
const restart = () => {
  clearMessagingKeyCache();
  useMessagesStore.setState({
    threads: {},
    currentUserAddress: null,
    syncState: { cursor: null },
  });
  return store().loadCachedThreads(ME.addr);
};
/** The app starts with everything up to `cursor` read, and none as history. */
const startFrom = async (cursor: number) => {
  const state = { cursor, keys: [oldKey.pk], floor: 0 };
  await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(state));
  await restart();
};
/** The app starts with a cursor that an older version saved. */
const startFromOldCursor = async (cursor: number) => {
  await AsyncStorage.setItem(
    `@messages/committedid/${ME.addr}`,
    String(cursor)
  );
  await restart();
};
/**
 * The account moved from `carriedKey` to `newKey`, and carried the old one
 * unless `isCarried` is false.
 */
async function carryKey(isCarried = true) {
  const prev = await sealPrevious(carriedKey.secretKey, newKey.secretKey);
  mockRecords = [
    recordOf(1, `voi-msg-key:v1:${oldKey.pk}`),
    recordOf(2, `voi-msg-key:v1:${carriedKey.pk}`),
    ...registrationOf(newKey, ME, 3, isCarried ? prev : undefined),
  ];
}
/** A registration of `key`, signed by `auth`, in the two rounds from `round`. */
const registrationOf = (
  { pk }: RingKey,
  auth: typeof ME,
  round: number,
  prev?: object
) => {
  const v3 = { m: 'ed25519', pk, auth: auth.addr, prev };
  return [
    `voi-msg-key:v1:${pk}`,
    `voi-msg-key:v3:${encodeBase64(utf8(JSON.stringify(v3)))}`,
  ].map((note, i) => ({
    ...recordOf(round + i, note),
    authAddr: auth === ME ? undefined : auth.addr,
  }));
};
async function damaged(id: number) {
  const payload = await encryptMessageV2('x', FRIEND.pk, oldKey.publicKey);
  payload.c = encodeBase64(new Uint8Array(40));
  return rowOf(id, FRIEND, ME, createMessageNoteV2(payload));
}

let now: number;
beforeEach(async () => {
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(MessagingService, 'isKeyRegistered').mockResolvedValue(true);
  now = 1_000_000_000;
  mockMe = ME.addr;
  mockFriend = FRIEND.addr;
  mockAuth = undefined;
  mockHasFriendKey = true;
  mockFetches = [];
  mockNewest.mockReset().mockResolvedValue({ data: [{ id: 120 }] });
  mockRecordReads = 0;
  mockDuringRecords = () => {};
  mockGetPrivateKey.mockImplementation(async (id) =>
    (id === 'me' ? ME : FRIEND).sk.slice()
  );
  mockRows = [];
  mockRecords = [recordOf(1, `voi-msg-key:v1:${oldKey.pk}`)];
  mockMimirUp = mockIndexerUp = true;
  mockDuringFetch = () => {};
  AppLockSignal.setUnlocked(true);
  await AsyncStorage.clear();
  await restart();
});
afterEach(() => jest.restoreAllMocks());

describe('rechecking the saved message cursor', () => {
  const high = 9_000_000_000;
  const saved = { cursor: high, keys: [oldKey.pk], floor: high };
  const refresh = () =>
    store().fetchAllThreads(ME.addr, undefined, { recheck: true });
  beforeEach(async () => {
    await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(saved));
    await restart();
  });

  it('saves the rewind and clamps the unread floor before fetching new messages', async () => {
    mockRows = [await received(121, oldKey)];
    let before;
    mockDuringFetch = async () => {
      before = await savedSync();
    };
    await refresh();
    expect(mockNewest).toHaveBeenCalledTimes(1);
    expect(mockNewest).toHaveBeenCalledWith(
      {
        schema: ['voiwallet'],
        from: ['messages'],
        select: ['id'],
        or: [`sender.eq.${ME.addr},receiver.eq.${ME.addr}`],
        order: ['id', { ascending: false }],
      },
      1
    );
    expect(before).toEqual({ ...saved, cursor: 0, floor: 120 });
    expect(mockFetches).toEqual([0]);
    expect(texts()).toEqual(['message 121']);
    expect(store().threads[FRIEND.addr].unreadCount).toBe(1);
    expect(await savedSync()).toEqual({ ...saved, cursor: 121, floor: 120 });
  });

  it('polls from the saved cursor without checking the newest id', async () => {
    await sync();
    expect(mockNewest).not.toHaveBeenCalled();
    expect(mockFetches).toEqual([high]);
    expect(await savedSync()).toEqual(saved);
  });

  it('runs a refresh requested during a poll after that poll finishes', async () => {
    await Promise.all([sync(), refresh()]);
    expect(mockFetches).toEqual([high, 0]);
    expect(mockNewest).toHaveBeenCalledTimes(1);
  });

  it('discards a recheck if the wallet locks during the query', async () => {
    mockNewest.mockImplementationOnce(async () => {
      lock();
      return { data: [{ id: 120 }] };
    });
    await refresh();
    expect(mockFetches).toEqual([]);
    expect(await savedSync()).toEqual(saved);
  });

  it.each(['offline', 'empty'])(
    'keeps syncing when the newest id query is %s',
    async (result) => {
      if (result === 'offline')
        mockNewest.mockRejectedValueOnce(Error('offline'));
      else mockNewest.mockResolvedValueOnce({ data: [] });
      await refresh();
      expect(mockNewest).toHaveBeenCalledTimes(1);
      expect(mockFetches).toEqual([high]);
      expect(await savedSync()).toEqual(saved);
      expect(store().lastError).toBeNull();
    }
  );

  it('keeps a cursor below the newest id', async () => {
    const valid = { cursor: 100, keys: saved.keys, floor: 0 };
    await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(valid));
    await restart();
    await refresh();
    expect(mockNewest).toHaveBeenCalledTimes(1);
    expect(mockFetches).toEqual([100]);
    expect(await savedSync()).toEqual(valid);
  });

  it.each([
    ['a poll', sync, 121],
    ['a refresh', refresh, 120],
  ])(
    'counts new messages after %s with a state that has no floor',
    async (_name, read, floor) => {
      const { floor: _floor, ...old } = saved;
      await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(old));
      await restart();
      mockRows = [await received(120, oldKey), await received(121, oldKey)];
      await read();
      expect(texts()).toEqual(['message 120', 'message 121']);
      expect(await savedSync()).toEqual({ ...saved, cursor: 121, floor });
      await store().markThreadAsRead(FRIEND.addr, ME.addr);
      mockRows.push(await received(122, oldKey));
      await sync();
      expect(store().threads[FRIEND.addr].unreadCount).toBe(1);
    }
  );

  it('counts new messages when the last read after going back was empty', async () => {
    const { floor: _floor, ...old } = saved;
    await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(old));
    await restart();
    // Five full pages: the next read finds nothing.
    mockRows = unreadable(1, 500);
    await sync();
    expect(await savedSync()).toEqual({ ...saved, cursor: 500, floor: 500 });
    mockRows.push(await received(501, oldKey));
    await sync();
    expect(store().threads[FRIEND.addr].unreadCount).toBe(1);
  });

  it('leaves a lower unread floor alone when rewinding', async () => {
    await AsyncStorage.setItem(
      SYNC_KEY,
      JSON.stringify({ ...saved, floor: 80 })
    );
    await restart();
    await refresh();
    expect(await savedSync()).toEqual({ ...saved, cursor: 0, floor: 80 });
  });
});

describe('a lock while messages are fetched', () => {
  it.each([null, 1])(
    'leaves a sync from cursor %s to be done again after unlocking',
    async (cursor) => {
      if (cursor) await startFrom(cursor);
      mockRows = [await received(2, oldKey), await received(3, oldKey)];
      mockDuringFetch = lock;
      await sync();
      expect(store()).toMatchObject({
        threads: {},
        syncState: { cursor },
        isLoading: false,
        lastError: null,
      });
      expect(await savedCursor()).toBe(cursor && String(cursor));
      expect(await savedThreads()).toBeNull();

      mockDuringFetch = () => {};
      AppLockSignal.setUnlocked(true);
      await sync();
      expect(texts()).toEqual(['message 2', 'message 3']);
      expect(await savedCursor()).toBe('3');
    }
  );

  it('changes nothing when one chat is being read', async () => {
    mockRows = [await received(2, oldKey)];
    await sync();
    const before = store().threads;
    const saved = await savedThreads();
    expect(before[FRIEND.addr].unreadCount).toBe(1);

    mockRows = [await received(1, oldKey)];
    mockDuringFetch = lock;
    await store().fetchThreadMessages(ME.addr, FRIEND.addr);
    expect(store()).toMatchObject({ isLoading: false, lastError: null });
    expect(store().threads).toBe(before);

    AppLockSignal.setUnlocked(true);
    expect(await store().fetchOlderMessages(ME.addr, FRIEND.addr, 12)).toEqual({
      hasMore: true,
      beforeRound: 12,
      isCutShort: true,
    });
    expect(store().threads).toBe(before);
    expect(await savedThreads()).toBe(saved);
  });
});

describe('a message that no key opens', () => {
  it('keeps the cursor back while a key may be missing, and is read once the key is here', async () => {
    await carryKey();
    await startFrom(1);
    mockRows = [await received(2, carriedKey), await received(3, oldKey)];
    mockIndexerUp = false;
    await sync();
    expect(texts()).toEqual(['message 3']);
    expect(store().syncState.cursor).toBe(1);
    expect(await savedCursor()).toBe('1');

    mockIndexerUp = true;
    now += 60_000;
    await sync();
    expect(texts()).toEqual(['message 2', 'message 3']);
    expect(await savedCursor()).toBe('3');
  });

  it('is not skipped by a restart after a first sync with a key missing', async () => {
    await carryKey();
    mockRows = [await received(1, carriedKey), await received(2, newKey)];
    mockRows.push(await received(3, oldKey));
    mockIndexerUp = false;
    await sync();
    expect(texts()).toContain('message 3');

    mockIndexerUp = true;
    await restart();
    expect(texts()).toContain('message 3');
    // So the next sync starts over, and not at the newest messages.
    expect(store().syncState.cursor).toBe(0);
    await sync();
    expect(texts()).toEqual(['message 1', 'message 2', 'message 3']);
    expect(await savedCursor()).toBe('3');
  });

  it('is passed when every key was tried, so one damaged message cannot stop a sync', async () => {
    await startFrom(1);
    mockRows = [await received(2, oldKey), await damaged(3)];
    mockRows.push(await received(4, oldKey));
    await sync();
    expect(texts()).toEqual(['message 2', 'message 4']);
    expect(store().syncState.cursor).toBe(4);
    expect(await savedCursor()).toBe('4');
  });
});

describe('an account with only the old registration', () => {
  const sources = [
    ['MIMIR, with the indexer up', true, true],
    ['MIMIR, with the indexer down', true, false],
    ['the indexer, with MIMIR down', false, true],
  ] as const;
  const reads = [
    ['a sync', sync],
    ['a chat', () => store().fetchThreadMessages(ME.addr, FRIEND.addr)],
    ['a page', () => store().fetchOlderMessages(ME.addr, FRIEND.addr, 99)],
  ] as const;

  it.each(
    sources.flatMap((s) => reads.map((r) => [r[0], s[0], s, r] as const))
  )(
    'reads the same messages as ever in %s from %s',
    async (_read, _source, [, mimirUp, indexerUp], [, read]) => {
      mockMimirUp = mimirUp;
      mockIndexerUp = indexerUp;
      const sentText = await noteTo(carriedKey, 'sent', ME);
      mockRows = [
        await received(2, oldKey),
        await received(1, oldKey),
        rowOf(3, ME, FRIEND, sentText),
        { ...(await received(4, oldKey)), version: 1, note: 'an old format' },
      ];
      await read();
      const message = (id: number) => ({
        id: `TX${id}`,
        threadId: FRIEND.addr,
        direction: 'received',
        content: `message ${id}`,
        timestamp: 1_000_000 + id * 1_000,
        status: 'confirmed',
        confirmedRound: 10 + id,
        // MIMIR gives none.
        fee: mimirUp ? undefined : 1_000,
      });
      expect(Object.keys(store().threads)).toEqual([FRIEND.addr]);
      expect(
        shown().map(({ sourceId: _sourceId, ...shownMessage }) => shownMessage)
      ).toEqual([message(1), message(2)]);
    }
  );
});

/** The unread count of the one chat. */
const unread = () => store().threads[FRIEND.addr]?.unreadCount;
/** How often a sync was sent back to the start, on disk. */
const rewinds = () =>
  jest
    .mocked(AsyncStorage.setItem)
    .mock.calls.filter(
      ([key, value]) => key === SYNC_KEY && JSON.parse(value).cursor === 0
    ).length;
const disk = (): Record<string, string> => ({
  ...(AsyncStorage as unknown as Record<string, Record<string, string>>)
    .__INTERNAL_MOCK_STORAGE__,
});
const readAgain = () => (now += 30 * 60_000);

describe('a key the account turns out to have', () => {
  /** Message 2 was passed before the key that opens it was known. */
  async function passMessage2() {
    mockRows = [await received(1, oldKey), await received(2, carriedKey)];
    mockRows.push(await received(3, oldKey));
    await sync();
    expect(texts()).toEqual(['message 1', 'message 3']);
    expect(await savedSync()).toEqual({
      cursor: 3,
      keys: [oldKey.pk],
      floor: 0,
    });
    await store().markThreadAsRead(FRIEND.addr, ME.addr);
    await carryKey();
    mockRows.push(await received(4, newKey));
    readAgain();
    mockFetches = [];
    jest.mocked(AsyncStorage.setItem).mockClear();
  }
  const all = [1, 2, 3, 4].map((id) => `message ${id}`);
  const synced = {
    cursor: 4,
    keys: [oldKey.pk, newKey.pk, carriedKey.pk],
    floor: 3,
  };

  it('brings back the earlier messages it opens, once, and as read', async () => {
    await passMessage2();
    await sync();
    expect(texts()).toEqual(all);
    expect(mockFetches).toEqual([0]);
    expect(await savedSync()).toEqual(synced);
    // Message 4 is new. Message 2 is history.
    expect(unread()).toBe(1);

    readAgain();
    await sync();
    expect(mockFetches).toEqual([0, 4]);
    expect(rewinds()).toBe(1);
  });

  it('goes back once and loses no message wherever the app stops, and an unread badge only between the rows and the chats row', async () => {
    await passMessage2();
    const disks = [disk()];
    const setItem = jest.mocked(AsyncStorage.setItem);
    const write = setItem.getMockImplementation()!;
    setItem.mockImplementation(async (...args) => {
      await write(...args);
      disks.push(disk());
    });
    await sync();
    setItem.mockImplementation(write);
    const cursors = disks.map((d) => d[SYNC_KEY] && JSON.parse(d[SYNC_KEY]));
    // The cursor goes back, the messages and the unread count are saved, and
    // only then the cursor moves on.
    expect(cursors.map(({ cursor }) => cursor)).toEqual([3, 0, 0, 0, 4]);

    for (const [i, saved] of disks.entries()) {
      await AsyncStorage.clear();
      await AsyncStorage.multiSet(Object.entries(saved));
      await restart();
      setItem.mockClear();
      await sync();
      expect(texts()).toEqual(all);
      // A crash between the rows and the chats row loses the badge.
      expect(unread()).toBe(i === 2 ? 0 : 1);
      expect(await savedSync()).toEqual(synced);
      expect(rewinds()).toBe(i === 0 ? 1 : 0);
    }
  });

  const other = async (address: string) => {
    mockMe = address;
    await store().loadCachedThreads(address);
  };
  it.each<[string, () => unknown, object]>([
    ['a lock', lock, synced],
    ['a clear', () => store().clearCache(), { ...synced, floor: 0 }],
    [
      'a switch to another account and back',
      () => other(FRIEND.addr).then(() => other(ME.addr)),
      synced,
    ],
    ['a second sync', sync, synced],
  ])(
    'comes back in the next sync after %s between going back and fetching',
    async (_event, happens, after) => {
      await passMessage2();
      let atFetch: unknown;
      mockDuringFetch = async () => {
        mockDuringFetch = () => {};
        atFetch = await savedSync();
        await happens();
      };
      await sync();
      expect(atFetch).toEqual({ ...synced, cursor: 0 });
      expect(store().isLoading).toBe(false);
      AppLockSignal.setUnlocked(true);
      await sync();
      expect(texts()).toEqual(all);
      expect(await savedSync()).toEqual({
        ...after,
        keys: expect.arrayContaining(synced.keys),
      });
      expect(rewinds()).toBe(1);
    }
  );

  it('is looked for once in a sync when a message fails', async () => {
    mockRows = [await received(1, oldKey)];
    await sync();
    await carryKey();
    mockRows.push(await received(2, carriedKey), await damaged(3));
    mockRows.push(await damaged(4));
    mockRecordReads = 0;
    await sync();
    expect(texts()).toEqual(['message 1', 'message 2']);
    expect(mockRecordReads).toBe(1);
    expect(await savedCursor()).toBe('4');
    await sync();
    expect(mockRecordReads).toBe(1);
  });

  it('is still looked for after a lock while the records are read', async () => {
    mockRows = [await received(1, oldKey)];
    await sync();
    const before = disk();
    await carryKey();
    mockRows.push(await received(2, carriedKey), await received(3, oldKey));
    mockDuringRecords = lock;
    await sync();
    expect(store()).toMatchObject({ isLoading: false, lastError: null });
    expect(disk()).toEqual(before);

    mockDuringRecords = () => {};
    AppLockSignal.setUnlocked(true);
    await sync();
    expect(texts()).toEqual(['message 1', 'message 2', 'message 3']);
  });

  it("changes nothing that is saved while the account's own key can't be read", async () => {
    mockRows = [await received(1, oldKey)];
    await sync();
    const saved = await savedSync();
    mockAuth = FRIEND.addr;
    mockRecords.push(...registrationOf(carriedKey, FRIEND, 2));
    mockGetPrivateKey.mockImplementation(async (id) => {
      if (id === 'me') throw new Error('unreadable');
      return FRIEND.sk.slice();
    });
    mockRows.push(await received(2, carriedKey), await received(3, oldKey));
    await sync();
    expect(texts()).toEqual(['message 1', 'message 2']);
    expect(await savedSync()).toEqual(saved);
  });

  it('opens what failed in a first sync, without going back', async () => {
    await store().fetchThreadMessages(ME.addr, FRIEND.addr);
    await carryKey();
    mockRows = [await received(2, carriedKey), await received(3, newKey)];
    mockFetches = [];
    await sync();
    expect(texts()).toEqual(['message 2', 'message 3']);
    expect(mockFetches).toEqual(['newest']);
    expect(await savedCursor()).toBe('3');
  });

  it('keeps the cursor back when it could not be looked for', async () => {
    await store().fetchThreadMessages(ME.addr, FRIEND.addr);
    await carryKey();
    mockRows = [await received(2, carriedKey), await received(3, oldKey)];
    mockIndexerUp = false;
    await sync();
    expect(texts()).toEqual(['message 3']);
    expect(await savedCursor()).toBe('0');

    mockIndexerUp = true;
    await restart();
    await sync();
    expect(texts()).toEqual(['message 2', 'message 3']);
  });

  it('does not hold the cursor back when it can never be recovered', async () => {
    await carryKey(false);
    await startFrom(1);
    mockRows = [await received(2, carriedKey), await received(3, newKey)];
    await sync();
    expect(texts()).toEqual(['message 3']);
    expect(await savedCursor()).toBe('3');
  });
});

describe('an account rekeyed away and back', () => {
  it('goes back only when a key returns that a message was passed without', async () => {
    const rekeyTo = async (auth?: typeof ME) => {
      mockAuth = auth?.addr;
      mockHasFriendKey = !!auth;
      mockFetches = [];
      await sync();
      return mockFetches[0];
    };
    mockRecords = [
      recordOf(1, `voi-msg-key:v1:${oldKey.pk}`),
      ...registrationOf(newKey, ME, 2),
    ];
    mockRows = [await received(1, newKey)];
    await sync();
    mockRecords.push(...registrationOf(carriedKey, FRIEND, 4));
    mockRows.push(await received(2, carriedKey));
    expect(await rekeyTo(FRIEND)).toBe(0);

    mockRows.push(await received(3, newKey));
    expect(await rekeyTo()).toBe(2);
    expect(await rekeyTo(FRIEND)).toBe(3);
    expect(await rekeyTo()).toBe(3);

    // An older app still sends to the key of the other auth address.
    mockRows.push(await received(4, carriedKey));
    expect(await rekeyTo()).toBe(3);
    expect(await rekeyTo(FRIEND)).toBe(0);
    expect(texts()).toHaveLength(4);
    expect(await rekeyTo()).toBe(4);
    expect(await rekeyTo(FRIEND)).toBe(4);
  });

  it('keeps reading what is sent to its earlier key, without going back', async () => {
    mockRecords = [
      recordOf(1, `voi-msg-key:v1:${oldKey.pk}`),
      ...registrationOf(newKey, ME, 2),
    ];
    mockRows = [await received(1, newKey)];
    await sync();
    mockAuth = FRIEND.addr;
    mockRows.push(await received(2, newKey), await received(3, oldKey));
    mockFetches = [];
    await sync();
    expect(texts()).toEqual(['message 1', 'message 2', 'message 3']);
    expect(mockFetches).toEqual([1]);
    expect(await savedCursor()).toBe('3');
  });

  it('keeps the cursor back while its earlier key is here but unread', async () => {
    mockRecords.push(...registrationOf(carriedKey, FRIEND, 2));
    await startFrom(1);
    mockRows = [await received(2, carriedKey), await received(3, oldKey)];
    const read = mockGetPrivateKey.getMockImplementation()!;
    mockGetPrivateKey.mockImplementation(async (id) => {
      if (id === 'friend') throw new Error('unreadable');
      return read(id);
    });
    await sync();
    expect(texts()).toEqual(['message 3']);
    expect(await savedCursor()).toBe('1');

    mockGetPrivateKey.mockImplementation(read);
    now += 60_000;
    await sync();
    expect(texts()).toEqual(['message 2', 'message 3']);
    expect(await savedCursor()).toBe('3');
  });
});

describe('the saved place', () => {
  it('is the start after a first sync that may miss a key, so none of many new messages is skipped', async () => {
    // A row every round. Only these are messages, because each takes a while.
    const ids = [10, 100, 170, 300];
    const rows = Array.from({ length: 300 }, (_, i) =>
      rowOf(i + 1, FRIEND, ME, 'not a message')
    );
    for (const id of ids) rows[id - 1] = await received(id, oldKey);
    mockRows = rows.slice(0, 150);
    mockIndexerUp = false;
    await sync();
    expect(texts()).toEqual(['message 100']);
    expect(mockFetches).toEqual(['newest']);
    expect(await savedSync()).toEqual({ cursor: 0, keys: [], floor: 150 });

    // Only the newest are read while a key may be missing, not all 150.
    mockFetches = [];
    await sync();
    expect(mockFetches).toEqual(['newest']);

    mockRows = rows;
    mockIndexerUp = true;
    await restart();
    await sync();
    expect(texts()).toEqual(ids.map((id) => `message ${id}`));
    expect(await savedCursor()).toBe('300');
    // Not message 10, which the first sync didn't reach.
    expect(unread()).toBe(3);
  });

  it('is saved before messages that it does not cover', async () => {
    mockRows = [await received(1, carriedKey), await received(2, oldKey)];
    mockIndexerUp = false;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('full'));
    await sync();
    expect(disk()).toEqual({});
    expect(store().threads).toEqual({});
  });

  it('counts as tried with the old key when an older version saved it', async () => {
    await startFromOldCursor(3);
    mockRows = [await received(1, oldKey), await received(4, oldKey)];
    mockFetches = [];
    await sync();
    expect(mockFetches).toEqual([0]);
    expect(await savedSync()).toEqual({
      cursor: 4,
      keys: [oldKey.pk],
      floor: 3,
    });
  });

  it('is the start when what was saved is damaged', async () => {
    mockRows = [await received(1, oldKey)];
    await sync();
    await AsyncStorage.setItem(SYNC_KEY, '{');
    await restart();
    expect(store().syncState).toEqual({ cursor: 0, keys: [], floor: 0 });
  });

  it('never passes messages that were not saved', async () => {
    await startFrom(1);
    mockRows = [await received(2, oldKey)];
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('full'));
    await sync();
    expect(texts()).toEqual(['message 2']);
    expect(store().syncState.cursor).toBe(1);
    expect(await savedCursor()).toBe('1');
    await sync();
    expect(await savedCursor()).toBe('2');
    expect(unread()).toBe(1);
  });

  it('is reported by a wipe without the address', () => {
    expect(redactKeyName(SYNC_KEY)).toMatch(/^@messages\/sync\/\w{6}…/);
  });

  it('goes with the messages when the cache is cleared', async () => {
    await startFrom(1);
    mockRows = [await received(2, oldKey)];
    await sync();
    await store().clearCache();
    expect(disk()).toEqual({ [`@messages/key/${ME.addr}`]: '1' });
    expect(store().syncState).toEqual({ cursor: null });
  });
});

/** Rows that show nothing, with the IDs from `first` to `last`. */
const unreadable = (first: number, last: number, from = FRIEND) =>
  Array.from({ length: last - first + 1 }, (_, i) =>
    rowOf(first + i, from, ME, 'not a message')
  );
const switchTo = async (address: string) => {
  mockMe = address;
  await store().loadCachedThreads(address);
};
const recover = async () => {
  mockDuringFetch = () => {};
  mockMimirUp = mockIndexerUp = true;
  AppLockSignal.setUnlocked(true);
  await switchTo(ME.addr);
};
const interruptions: [string, () => unknown][] = [
  ['a lock', lock],
  ['a failed request', () => (mockMimirUp = mockIndexerUp = false)],
  ['a switch to another account', () => switchTo(FRIEND.addr)],
];

describe('older messages', () => {
  const older = (beforeRound?: number) =>
    store().fetchOlderMessages(ME.addr, FRIEND.addr, beforeRound);
  /** Read on from the newest until there is no more. */
  const readAll = async () => {
    const positions = [Infinity];
    for (let hasMore = true; hasMore;) {
      const read = await older(positions.at(-1));
      ({ hasMore } = read);
      if (hasMore) expect(read.beforeRound).toBeLessThan(positions.at(-1)!);
      positions.push(read.beforeRound!);
    }
  };
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));

  it('are reached past pages where nothing can be read', async () => {
    mockRows = [await received(1, oldKey), ...unreadable(2, 160)];
    mockRows.push(await received(161, oldKey));
    const { beforeRound } = await older();
    expect(texts()).toEqual(['message 161']);
    mockFetches = [];
    const read = await older(beforeRound);
    expect(texts()).toEqual(['message 1', 'message 161']);
    expect(read).toMatchObject({ hasMore: true, isCutShort: false });
    expect(mockFetches).toHaveLength(3);
  });

  it('are looked for in a few pages at a time', async () => {
    mockRows = [await received(1, oldKey), ...unreadable(2, 300)];
    const read = await older();
    expect(texts()).toEqual([]);
    expect(read).toMatchObject({ hasMore: true, isCutShort: false });
    expect(mockFetches).toHaveLength(5);
    expect(store().threads).toEqual({});
    await older(read.beforeRound);
    expect(texts()).toEqual(['message 1']);
  });

  it('are all read when many are in one round, or a page ends inside one', async () => {
    mockRows = [await received(1, oldKey), ...unreadable(2, 200)];
    for (const id of [60, 120, 150, 152])
      mockRows[id - 1] = await received(id, oldKey);
    // Newest first: 48 rounds of one row, one of four, and one of 130.
    mockRows = mockRows.map((row) => ({
      ...row,
      round: row.id > 152 ? row.round : row.id > 148 ? 100 : 50,
    }));
    mockRows[0].round = 20;
    await readAll();
    expect(texts()).toEqual(
      [1, 60, 120, 150, 152].map((id) => `message ${id}`)
    );
  });

  it('end only when the source has no more', async () => {
    mockRows = [await received(1, oldKey), await received(2, oldKey)];
    const read = await older();
    expect(read).toMatchObject({ hasMore: true, isCutShort: false });
    expect(await older(read.beforeRound)).toMatchObject({ hasMore: false });
  });

  it('are not passed while a key that may open them is missing', async () => {
    await carryKey();
    mockRows = [
      await received(1, oldKey),
      await received(2, carriedKey),
      await received(3, oldKey),
    ];
    mockIndexerUp = false;
    const read = await older(50);
    // Message 2 is in round 12. Message 1 can be read, but it is below.
    expect(texts()).toEqual(['message 3']);
    expect(read).toEqual({ hasMore: true, beforeRound: 13, isCutShort: true });
    expect(await older(read.beforeRound)).toEqual(read);

    // A chat opened again reads on from its oldest message.
    await recover();
    clearMessagingKeyCache();
    await older(shown()[0].confirmedRound! + 1);
    expect(texts()).toEqual(['message 1', 'message 2', 'message 3']);
  });

  it("are found among the account's other payments when MIMIR is down", async () => {
    mockMimirUp = false;
    const other = makeAccount('store-key-ring:other');
    mockRows = [await received(1, oldKey), ...unreadable(2, 130, other)];
    mockRows.push(await received(131, oldKey));
    await readAll();
    expect(texts()).toEqual(['message 1', 'message 131']);
  });

  it.each(interruptions)(
    'can be read on from where %s stopped them',
    async (_event, happens) => {
      mockRows = [await received(1, oldKey), ...unreadable(2, 70)];
      mockDuringFetch = async () => {
        if (mockFetches.length === 2) await happens();
      };
      const read = await older();
      expect(texts()).toEqual([]);
      // Rounds 31 to 80 were read.
      expect(read).toEqual({
        hasMore: true,
        beforeRound: 32,
        isCutShort: true,
      });
      // It is no end while that lasts, either.
      expect(await older(read.beforeRound)).toEqual(read);

      await recover();
      mockFetches = [];
      await older(read.beforeRound);
      expect(texts()).toEqual(['message 1']);
      expect(mockFetches).toHaveLength(1);
    }
  );
});

describe('saved message IDs', () => {
  const id = '5NKU6RDMVUZNGRMMILGTX47ODXOWJYMQOZU2LM4H2N2I4A25XIHA';
  const twice =
    'GVHEWVJWKJCE2VSVLJHEOUSNJVEUYR2ULA2DOT2ELBHVOSSZJVIU6WSVGJGE2NCIGJHDESJUIEZDKWCJJBAQ';
  const pending = {
    id,
    threadId: FRIEND.addr,
    direction: 'sent',
    content: 'hello',
    timestamp: 1_001_000,
    status: 'pending',
  };
  const save = (messages: unknown[]) =>
    AsyncStorage.setItem(
      `@messages/${ME.addr}`,
      JSON.stringify({
        [FRIEND.addr]: {
          friendAddress: FRIEND.addr,
          messages,
          lastMessage: messages[messages.length - 1],
          lastMessageTimestamp: pending.timestamp,
          unreadCount: 0,
        },
      })
    );

  it('loads both copies of a received message as one and saves it once', async () => {
    const message = { ...pending, direction: 'received', status: 'confirmed' };
    const historyWrites = () =>
      jest
        .mocked(AsyncStorage.setItem)
        .mock.calls.filter(([key]) => isRow(key) && !key.endsWith('/chats'));
    await save([{ ...message, id: twice }, message]);
    jest.mocked(AsyncStorage.setItem).mockClear();
    await restart();
    expect(shown()).toEqual([message]);
    expect((await savedThread()).messages).toEqual([message]);
    expect(historyWrites()).toHaveLength(1);
    await restart();
    expect(shown()).toEqual([message]);
    expect(historyWrites()).toHaveLength(1);
  });

  it.each(['first', 'last'])(
    'takes the position of the %s copy for history, also after a second start',
    async (holder) => {
      const message = {
        ...pending,
        direction: 'received',
        status: 'confirmed',
      };
      const copies = [message, { ...message, id: twice, sourceId: 5 }];
      await save(holder === 'first' ? copies.reverse() : copies);
      for (let start = 0; start < 2; start++) {
        await restart();
        expect(shown()).toEqual([{ ...message, sourceId: 5 }]);
        expect(store().syncState).toEqual({ cursor: 0, keys: [], floor: 5 });
      }
    }
  );

  it('keeps the confirmed copy when it follows a pending send', async () => {
    const confirmed = { ...pending, status: 'confirmed', confirmedRound: 11 };
    await save([pending, { ...confirmed, id: twice }]);
    await restart();
    expect(shown()).toEqual([confirmed]);
  });

  it.each([
    [id, twice],
    [twice, id],
  ])('confirms a saved send with ID %s on fetch', async (saved, txid) => {
    await save([{ ...pending, id: saved }]);
    await restart();
    mockRows = [
      { ...rowOf(1, ME, FRIEND, await noteTo(carriedKey, 'hello', ME)), txid },
    ];
    await store().fetchThreadMessages(ME.addr, FRIEND.addr);
    expect(shown()).toEqual([{ ...pending, status: 'confirmed' }]);
  });

  it('leaves placeholder IDs and other strings alone', async () => {
    const messages = [
      { ...pending, id: 'pending-1', status: 'failed' },
      { ...pending, id: 'TX1' },
      { ...pending, id: 'A'.repeat(84) },
    ];
    await save(messages);
    await restart();
    expect(shown()).toEqual(messages);
  });
});

describe('a sent message that was not confirmed in time', () => {
  const reads: [string, () => Promise<unknown>][] = [
    ['a sync', sync],
    ['a chat', () => store().fetchThreadMessages(ME.addr, FRIEND.addr)],
    ['a page', () => store().fetchOlderMessages(ME.addr, FRIEND.addr)],
  ];
  const held = (id: number, message: Partial<Message> = {}) =>
    store().addMessage({
      id: `TX${id}`,
      threadId: FRIEND.addr,
      direction: 'sent',
      content: `message ${id}`,
      timestamp: 1_000_000 + id * 1_000,
      status: 'pending',
      fee: 1_000,
      ...message,
    });
  const statuses = (thread: MessageThread) =>
    thread.messages.map(({ id, status }) => [id, status]);
  const sentRow = async (id: number) =>
    rowOf(id, ME, FRIEND, await noteTo(carriedKey, `message ${id}`, ME));

  it.each(
    reads.flatMap(([name, read]) =>
      [true, false].map((mimirUp) => [name, mimirUp, read] as const)
    )
  )(
    'is confirmed by %s that shows nothing new (MIMIR up: %s)',
    async (_name, mimirUp, read) => {
      mockMimirUp = mimirUp;
      held(1, { fee: 3_000 });
      // The chain has these two as well, but they aren't waiting for it.
      held(2, { status: 'failed' });
      held(3, { direction: 'received' });
      held(4);
      held(5);
      mockRows = await Promise.all([1, 2, 3, 5].map(sentRow));
      // Confirming is nothing new to show, so a page reads on to the end.
      const end = { hasMore: false };
      expect((await read()) ?? end).toMatchObject(end);

      const expected = [
        ['TX1', 'confirmed'],
        ['TX2', 'failed'],
        ['TX3', 'pending'],
        ['TX4', 'pending'],
        ['TX5', 'confirmed'],
      ];
      const thread = store().threads[FRIEND.addr];
      expect(statuses(thread)).toEqual(expected);
      expect(thread.lastMessage).toBe(thread.messages[4]);
      // It keeps the fee it was sent with.
      expect(thread.messages[0].fee).toBe(3_000);
      const saved = await savedThread();
      expect(statuses(saved)).toEqual(expected);
      expect(saved.lastMessage?.status).toBe('confirmed');
    }
  );

  it.each(reads)(
    'is confirmed by %s that shows new messages too',
    async (_name, read) => {
      held(1);
      mockRows = [await sentRow(1), await received(2, oldKey)];
      await read();
      expect(shown().map(({ id, status }) => [id, status])).toEqual([
        ['TX1', 'confirmed'],
        ['TX2', 'confirmed'],
      ]);
    }
  );
});

describe('a sync of a long history', () => {
  /** Readable: 10, 510 and 1010, one in each part that is read. */
  const all = ['message 10', 'message 510', 'message 1010'];
  /** What runs when the second part is asked for. */
  let atSecondPart: () => unknown;
  beforeEach(async () => {
    mockRows = unreadable(1, 1_100);
    for (const id of [10, 510, 1_010])
      mockRows[id - 1] = await received(id, oldKey);
    await startFrom(0);
    mockFetches = [];
    mockDuringFetch = async () => {
      if (mockFetches.length === 6) await atSecondPart();
    };
  });

  it('shows and saves each part as it comes, and goes on to the end', async () => {
    let then: unknown[] = [];
    atSecondPart = async () => {
      then = [texts(), store().isLoading];
      then.push(await savedCursor(), await savedTexts());
    };
    await sync();
    expect(then).toEqual([['message 10'], true, '500', ['message 10']]);
    expect(mockFetches).toEqual(
      Array.from({ length: 12 }, (_, page) => page * 100)
    );
    expect(texts()).toEqual(all);
    expect(await savedCursor()).toBe('1100');
    expect(store()).toMatchObject({ isLoading: false, lastError: null });
  });

  it.each(interruptions)(
    'goes on from the second part after %s',
    async (event, happens) => {
      atSecondPart = happens;
      await sync();
      expect(store().isLoading).toBe(false);
      expect(store().lastError).toBe(
        event === 'a failed request' ? 'down' : null
      );
      expect(await savedCursor()).toBe('500');
      expect(await savedTexts()).toEqual(['message 10']);
      expect(
        Object.keys(disk()).filter((key) => isRow(key, FRIEND.addr))
      ).toEqual([]);

      await recover();
      expect(texts()).toEqual(all.slice(0, 1));
      mockFetches = [];
      await sync();
      expect(mockFetches[0]).toBe(500);
      expect(texts()).toEqual(all);
    }
  );

  it('goes on from the second part after a restart', async () => {
    let saved: Record<string, string> = {};
    atSecondPart = () => (saved = disk());
    await sync();
    await AsyncStorage.clear();
    await AsyncStorage.multiSet(Object.entries(saved));
    await restart();
    expect(texts()).toEqual(all.slice(0, 1));
    mockFetches = [];
    await sync();
    expect(mockFetches[0]).toBe(500);
    expect(texts()).toEqual(all);
  });

  it("stops at a part that can't be saved", async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('full'));
    await sync();
    expect(mockFetches).toHaveLength(5);
    expect(store()).toMatchObject({
      isLoading: false,
      syncState: { cursor: 0 },
    });
    expect(await savedCursor()).toBe('0');
  });

  it('asks for nothing more after a lock while a part is saved', async () => {
    const setItem = jest.mocked(AsyncStorage.setItem);
    const write = setItem.getMockImplementation()!;
    setItem.mockImplementation(async (...args) => {
      await write(...args);
      if (args[0] === SYNC_KEY) lock();
    });
    await sync();
    setItem.mockImplementation(write);
    expect(mockFetches).toHaveLength(5);
    expect(await savedCursor()).toBe('500');
    expect(store().isLoading).toBe(false);
  });

  it('stays at a part that a key may be missing for', async () => {
    await store().fetchThreadMessages(ME.addr, FRIEND.addr);
    mockRows[599] = await damaged(600);
    mockIndexerUp = false;
    mockFetches = [];
    mockDuringFetch = () => {};
    await sync();
    expect(mockFetches).toHaveLength(10);
    expect(texts()).toEqual(all.slice(0, 2));
    expect(await savedCursor()).toBe('500');
  });

  it('looks for a missing key once, and goes back once for it', async () => {
    await sync();
    await carryKey();
    mockRows[19] = await received(20, carriedKey);
    for (const id of [1_110, 1_610])
      mockRows.push(...unreadable(id - 9, id - 1), await damaged(id));
    mockRows.push(...unreadable(1_111, 1_600));
    readAgain();
    clearMessagingKeyCache();
    mockRecordReads = 0;
    jest.mocked(AsyncStorage.setItem).mockClear();
    await sync();
    expect(rewinds()).toBe(1);
    // One for the new ring, and one for what failed.
    expect(mockRecordReads).toBe(2);
    expect(texts()).toEqual([all[0], 'message 20', ...all.slice(1)]);
    expect(await savedCursor()).toBe('1610');
  });
});

const messageFromOther = async () =>
  rowOf(1, OTHER, ME, await noteTo(oldKey, 'message 1', OTHER));

describe('the first sync of an account with more messages than one page', () => {
  /** OTHER wrote once, before everything that FRIEND did. */
  const setUp = async () => {
    mockRows = [await messageFromOther(), ...unreadable(2, 250)];
    for (const id of [20, 200]) mockRows[id - 1] = await received(id, oldKey);
  };
  const fromOther = () => store().threads[OTHER.addr];
  const all = ['message 20', 'message 200'];
  const expectAllRead = async () => {
    expect(texts()).toEqual(all);
    expect(fromOther()?.messages).toMatchObject([{ content: 'message 1' }]);
    // What the newest page doesn't show is history.
    expect(fromOther().unreadCount).toBe(0);
    expect(store().syncState.cursor).toBe(250);
    expect(await savedCursor()).toBe('250');
  };
  /** Runs `then` when the first page after the newest one is asked for. */
  const atHistory = (then: () => unknown) => {
    mockDuringFetch = async () => {
      if (mockFetches.length === 2) await then();
    };
  };

  it('shows the newest page, then reads every older message once', async () => {
    // To the key that is tried first, because each of these takes a while.
    const note = await noteTo(newKey, 'hello');
    mockRows = [await messageFromOther()];
    for (let id = 2; id <= 250; id++)
      mockRows.push(rowOf(id, FRIEND, ME, note));
    const decrypt = jest.spyOn(messageCrypto, 'decryptMessageV2');
    let then: unknown;
    atHistory(async () => {
      then = {
        shown: shown().map(({ sourceId }) => sourceId),
        chats: Object.keys(store().threads),
        saved: await savedSync(),
        catchingUp: store().catchingUpAddress,
      };
    });
    await sync();
    expect(then).toEqual({
      shown: Array.from({ length: 100 }, (_, i) => 151 + i),
      chats: [FRIEND.addr],
      saved: { cursor: 0, keys: [oldKey.pk], floor: 250 },
      catchingUp: ME.addr,
    });
    expect(mockFetches).toEqual(['newest', 0, 100, 200]);
    expect(shown().map(({ sourceId }) => sourceId)).toEqual(
      Array.from({ length: 249 }, (_, i) => 2 + i)
    );
    expect(fromOther()?.messages).toMatchObject([{ content: 'message 1' }]);
    // Each was opened once, although the newest ones were fetched twice.
    const opened = decrypt.mock.results.filter(({ type }) => type === 'return');
    expect(opened).toHaveLength(250);
    expect([unread(), fromOther().unreadCount]).toEqual([100, 0]);
    expect(await savedSync()).toEqual({
      cursor: 250,
      keys: [oldKey.pk],
      floor: 250,
    });
    expect(store().catchingUpAddress).toBeNull();
  });

  it.each([
    [99, ['newest'], 0],
    [100, ['newest', 0, 100], 100],
  ])('with %i messages in all, asks for %j', async (count, fetches, floor) => {
    mockRows = unreadable(1, count);
    await sync();
    expect(mockFetches).toEqual(fetches);
    expect(await savedSync()).toEqual({
      cursor: count,
      keys: [oldKey.pk],
      floor,
    });
    mockFetches = [];
    await restart();
    await sync();
    expect(mockFetches).toEqual([count]);
  });

  it.each(interruptions)(
    'reads the rest after %s between the newest page and the older ones',
    async (_event, happens) => {
      await setUp();
      atHistory(happens);
      await sync();
      expect(await savedCursor()).toBe('0');
      await recover();
      expect(texts()).toEqual(['message 200']);
      mockFetches = [];
      await sync();
      expect(mockFetches[0]).toBe(0);
      await expectAllRead();
    }
  );

  it('reads everything when the newest page could not be saved at first', async () => {
    await setUp();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('full'));
    await sync();
    expect(mockFetches).toEqual(['newest']);
    expect(await savedSync()).toBeNull();
    await sync();
    await expectAllRead();
  });

  it('reads everything wherever the app stops', async () => {
    await setUp();
    const disks = [disk()];
    const setItem = jest.mocked(AsyncStorage.setItem);
    const write = setItem.getMockImplementation()!;
    setItem.mockImplementation(async (...args) => {
      await write(...args);
      disks.push(disk());
    });
    await sync();
    setItem.mockImplementation(write);
    await expectAllRead();
    const cursors = disks.map((d) => d[SYNC_KEY] && JSON.parse(d[SYNC_KEY]));
    expect(new Set(cursors.map((saved) => saved?.cursor))).toEqual(
      new Set([undefined, 0, 250])
    );
    for (const saved of disks) {
      await AsyncStorage.clear();
      await AsyncStorage.multiSet(Object.entries(saved));
      await restart();
      await sync();
      await expectAllRead();
    }
  });

  it.each([null, 1])(
    'reads only the newest page from cursor %s while a key may be missing',
    async (cursor) => {
      await setUp();
      if (cursor) await startFromOldCursor(cursor);
      mockIndexerUp = false;
      for (let i = 0; i < 2; i++) {
        mockFetches = [];
        await sync();
        expect(mockFetches).toEqual(['newest']);
        expect(await savedCursor()).toBe(String(cursor ?? 0));
      }
      mockIndexerUp = true;
      now += 60_000;
      mockFetches = [];
      await sync();
      await sync();
      expect(mockFetches).toEqual([0, 100, 200, 250]);
      await expectAllRead();
    }
  );

  it('scrolling back finds what a history that is not read yet left out', async () => {
    mockRows = unreadable(1, 700);
    for (const id of [20, 550, 690])
      mockRows[id - 1] = await received(id, oldKey);
    mockDuringFetch = () => {
      if (mockFetches.at(-1) === 500) lock();
    };
    await sync();
    await recover();
    expect(texts()).toEqual(['message 20', 'message 690']);
    const { hasMore } = await store().fetchOlderMessages(
      ME.addr,
      FRIEND.addr,
      undefined
    );
    expect(hasMore).toBe(true);
    expect(texts()).toEqual(['message 20', 'message 550', 'message 690']);
  });

  it('counts only the newest page as unread after MIMIR and the keys were both missing', async () => {
    await setUp();
    mockMimirUp = false;
    mockDuringRecords = () => {
      throw new Error('down');
    };
    await sync();
    expect(texts()).toEqual(['message 200']);
    expect(await savedSync()).toBeNull();

    mockMimirUp = true;
    mockDuringRecords = () => {};
    now += 60_000;
    await sync();
    await expectAllRead();
    expect(unread()).toBe(1);
  });

  it('saves no cursor from the indexer, and reads everything once MIMIR is back', async () => {
    await setUp();
    mockMimirUp = false;
    await sync();
    expect(mockFetches).toEqual(['newest']);
    expect(texts()).toEqual(['message 200']);
    expect(await savedSync()).toBeNull();

    mockMimirUp = true;
    await sync();
    await expectAllRead();
  });

  it('stays at the start when the indexer has to stand in for the older ones', async () => {
    await setUp();
    atHistory(() => (mockMimirUp = false));
    await sync();
    expect(mockFetches).toEqual(['newest', 0]);
    expect(await savedCursor()).toBe('0');

    mockMimirUp = true;
    await sync();
    await expectAllRead();
  });
});

describe('a sync state that an older version saved', () => {
  it.each([
    ['with its keys', SYNC_KEY, { cursor: 250, keys: [oldKey.pk] }],
    ['as only a cursor', `@messages/committedid/${ME.addr}`, 250],
  ])('%s goes back once, for history', async (_name, key, state) => {
    mockRows = [await received(100, oldKey), await received(250, oldKey)];
    await sync();
    await store().markThreadAsRead(FRIEND.addr, ME.addr);
    await AsyncStorage.removeItem(SYNC_KEY);
    await AsyncStorage.setItem(key, JSON.stringify(state));
    mockRows.push(await messageFromOther(), await received(150, oldKey));
    await restart();
    jest.mocked(AsyncStorage.setItem).mockClear();
    mockFetches = [];

    await sync();
    expect(mockFetches).toEqual([0]);
    expect(texts()).toEqual(['message 100', 'message 150', 'message 250']);
    expect(store().threads[OTHER.addr]?.messages).toHaveLength(1);
    expect(store().getTotalUnreadCount()).toBe(0);
    expect(await savedSync()).toEqual({
      cursor: 250,
      keys: [oldKey.pk],
      floor: 250,
    });

    mockRows.push(await received(251, oldKey));
    await sync();
    await restart();
    await sync();
    expect(mockFetches).toEqual([0, 250, 251]);
    expect(rewinds()).toBe(1);
    expect(unread()).toBe(1);
  });
});

describe('a chat opened again', () => {
  const open = (friend = FRIEND) =>
    store().fetchThreadMessages(ME.addr, friend.addr);
  /** The texts of the messages decrypted from here on. */
  const decryptions = () => {
    const { mock } = jest.spyOn(messageCrypto, 'decryptMessageV2');
    return () => {
      const opened = mock.results.filter(({ type }) => type === 'return');
      return opened.map(({ value }) => value);
    };
  };
  const statuses = (friend: typeof ME) =>
    store().threads[friend.addr].messages.map(({ id, status }) => [id, status]);

  it.each([
    ['MIMIR', true],
    ['the indexer', false],
  ])('decrypts only what is new from %s', async (_source, mimirUp) => {
    mockMimirUp = mimirUp;
    const [first, second, late, last] = await Promise.all(
      [1, 2, 3, 4].map((id) => received(id, oldKey))
    );
    mockRows = [first, second, last];
    await open();
    const all = ['message 1', 'message 2', 'message 4'];
    expect(texts()).toEqual(all);
    const before = shown();

    const decrypted = decryptions();
    await open();
    expect(messageCrypto.decryptMessageV2).not.toHaveBeenCalled();
    expect(shown()).toEqual(before);

    // Indexed after a message that is newer than it.
    mockRows.push(late);
    await open();
    expect(decrypted()).toEqual(['message 3']);
    expect(texts()).toEqual([...all.slice(0, 2), 'message 3', all[2]]);
    expect(await savedTexts()).toEqual(texts());
    expect(store()).toMatchObject({ isLoading: false, lastError: null });
  });

  it.each([
    ['received', FRIEND],
    ['self-sent', ME],
  ])(
    'still confirms %s and sent messages that are not confirmed yet',
    async (_kind, friend) => {
      const row = async (id: number) =>
        rowOf(id, friend, ME, await noteTo(oldKey, `message ${id}`, friend));
      mockRows = [await row(1)];
      await open(friend);
      const local = { ...store().threads[friend.addr].messages[0] };
      delete local.confirmedRound;
      const add = (id: number, message: Partial<Message>) =>
        store().addMessage({
          ...local,
          id: `TX${id}`,
          content: `message ${id}`,
          timestamp: 1_000_000 + id * 1_000,
          ...message,
        });
      add(2, { status: 'pending' });
      add(3, { status: 'failed' });
      add(4, { status: 'pending', direction: 'sent' });
      mockRows.push(await row(2), await row(3));
      mockRows.push(
        rowOf(4, ME, friend, await noteTo(carriedKey, 'message 4', ME))
      );
      const decrypted = decryptions();
      await open(friend);
      expect(statuses(friend)).toEqual(
        [1, 2, 3, 4].map((id) => [`TX${id}`, 'confirmed'])
      );
      expect(decrypted().sort()).toEqual(['message 2', 'message 3']);
    }
  );

  it.each<[string, () => unknown]>([
    ['its history was cleared', () => forgetThreadCache(ME.addr)],
    [
      'the account was switched away and back without its last save',
      async () => {
        await AsyncStorage.multiRemove(
          Object.keys(disk()).filter((key) => isRow(key))
        );
        await switchTo(FRIEND.addr);
      },
    ],
  ])('holds every message when %s during the fetch', async (_event, loses) => {
    mockRows = [await received(1, oldKey), await received(2, oldKey)];
    await open();
    mockRows.push(await received(3, oldKey));
    mockFetches = [];
    const loading: boolean[] = [];
    mockDuringFetch = async () => {
      mockDuringFetch = () => loading.push(store().isLoading);
      await loses();
      await switchTo(ME.addr);
      expect(shown()).toEqual([]);
    };
    await open();
    expect(texts()).toEqual(['message 1', 'message 2', 'message 3']);
    expect(await savedTexts()).toEqual(texts());
    expect(mockFetches).toEqual(['newest', 'newest']);
    expect(loading).toEqual([true]);
    expect(store()).toMatchObject({ isLoading: false, lastError: null });
  });

  it('asks for its newest messages, wherever the sync is, and takes no sync position from them', async () => {
    mockRows = [await received(1, oldKey)];
    await sync();
    const { syncState } = store();
    expect(syncState.cursor).toBe(1);
    mockRows.push(...unreadable(2, 60), await received(61, oldKey));
    mockFetches = [];
    const fetchMessages = jest.spyOn(MessagingService, 'fetchMessages');
    await open();
    expect(mockFetches).toEqual(['newest']);
    const { messages, fetched } = await fetchMessages.mock.results[0].value;
    expect(fetched).toBe(50);
    expect(messages).toMatchObject([{ id: 'TX61', content: 'message 61' }]);
    expect(messages[0]).not.toHaveProperty('sourceId');
    expect(shown().map(({ sourceId }) => sourceId)).toEqual([1, undefined]);
    expect(store().syncState).toBe(syncState);
  });
});
