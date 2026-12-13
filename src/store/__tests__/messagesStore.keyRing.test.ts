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
      accounts: [{ id: 'me', address: mockMe, type: 'standard' }],
    }),
  },
}));
const mockGetPrivateKey = jest.fn();
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { getPrivateKey: () => mockGetPrivateKey() },
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));

let mockRows: ReturnType<typeof rowOf>[] = [];
let mockMimirUp = true;
let mockDuringFetch = () => {};
jest.mock('@/services/supabase', () => ({
  getSupabaseClient: () => {
    let afterId = 0;
    const query: Record<string, unknown> = {};
    for (const method of 'schema from select or order limit lt'.split(' '))
      query[method] = () => query;
    query.gt = (_column: string, id: number) => ((afterId = id), query);
    query.then = (resolve: (result: unknown) => void) => {
      mockDuringFetch();
      resolve(
        mockMimirUp
          ? { data: mockRows.filter(({ id }) => id > afterId), error: null }
          : { data: null, error: { message: 'down' } }
      );
    };
    return query;
  },
}));

let mockRecords: unknown[] = [];
let mockIndexerUp = true;
jest.mock('@/services/network', () => {
  const search = (answer: () => unknown[]) => () => {
    const query: Record<string, unknown> = {};
    const methods = 'address addressRole notePrefix limit txType maxRound';
    for (const method of methods.split(' ')) query[method] = () => query;
    query.do = async () => {
      if (!mockIndexerUp) throw new Error('down');
      return { transactions: answer() };
    };
    return query;
  };
  const indexer = {
    searchForTransactions: search(() => mockRecords),
    lookupAccountTransactions: search(() => mockRows.map(mockTxnOf)),
  };
  const network = {
    getAccountRekeyInfo: async () => ({ isRekeyed: false }),
    getIndexerClient: () => indexer,
  };
  return { NetworkService: { getInstance: () => network } };
});

import { randomBytes } from 'crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { encodeBase64 } from 'tweetnacl-util';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { crypto as platformCrypto } from '@/platform';
import MessagingService from '@/services/messaging';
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
import { useMessagesStore } from '@/store/messagesStore';

const ME = makeAccount('store-key-ring:me');
const FRIEND = makeAccount('store-key-ring:friend');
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

const store = () => useMessagesStore.getState();
const sync = () => store().fetchAllThreads(ME.addr);
const shown = () => store().threads[FRIEND.addr]?.messages ?? [];
const texts = () => shown().map(({ content }) => content);
const savedCursor = () =>
  AsyncStorage.getItem(`@messages/committedid/${ME.addr}`);
const savedThreads = () => AsyncStorage.getItem(`@messages/${ME.addr}`);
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
    committedId: null,
  });
  return store().loadCachedThreads(ME.addr);
};
const startFrom = async (cursor: number) => {
  await AsyncStorage.setItem(
    `@messages/committedid/${ME.addr}`,
    String(cursor)
  );
  await restart();
};
/** The account moved from `carriedKey` to `newKey`, and carried the old one. */
async function carryKey() {
  const prev = await sealPrevious(carriedKey.secretKey, newKey.secretKey);
  const v3 = { m: 'ed25519', pk: newKey.pk, auth: ME.addr, prev };
  mockRecords = [
    recordOf(1, `voi-msg-key:v1:${carriedKey.pk}`),
    recordOf(2, `voi-msg-key:v1:${newKey.pk}`),
    recordOf(3, `voi-msg-key:v3:${encodeBase64(utf8(JSON.stringify(v3)))}`),
  ];
}

let now: number;
beforeEach(async () => {
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(MessagingService, 'isKeyRegistered').mockResolvedValue(true);
  now = 1_000_000_000;
  mockMe = ME.addr;
  mockGetPrivateKey.mockImplementation(async () => ME.sk.slice());
  mockRows = [];
  mockRecords = [recordOf(1, `voi-msg-key:v1:${oldKey.pk}`)];
  mockMimirUp = mockIndexerUp = true;
  mockDuringFetch = () => {};
  AppLockSignal.setUnlocked(true);
  await AsyncStorage.clear();
  await restart();
});
afterEach(() => jest.restoreAllMocks());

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
        committedId: cursor,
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
    expect(store().committedId).toBe(1);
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
    expect(store().committedId).toBeNull();
    await sync();
    expect(texts()).toEqual(['message 1', 'message 2', 'message 3']);
    expect(await savedCursor()).toBe('3');
  });

  it('is passed when every key was tried, so one damaged message cannot stop a sync', async () => {
    await startFrom(1);
    const payload = await encryptMessageV2('x', FRIEND.pk, oldKey.publicKey);
    payload.c = encodeBase64(new Uint8Array(40));
    const damaged = rowOf(3, FRIEND, ME, createMessageNoteV2(payload));
    mockRows = [await received(2, oldKey), damaged, await received(4, oldKey)];
    await sync();
    expect(texts()).toEqual(['message 2', 'message 4']);
    expect(store().committedId).toBe(4);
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
        fee: 1_000,
      });
      expect(Object.keys(store().threads)).toEqual([FRIEND.addr]);
      expect(
        shown().map(({ sourceId: _sourceId, ...shownMessage }) => shownMessage)
      ).toEqual([message(1), message(2)]);
    }
  );
});
