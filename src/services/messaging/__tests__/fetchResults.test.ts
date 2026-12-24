/**
 * What a fetch reports besides the messages it could read, from each source.
 * The crypto is real; the two sources are faked.
 */

let mockMimirRows: unknown[] | null = null;
jest.mock('@/services/supabase', () => ({
  getSupabaseClient: () => {
    if (!mockMimirRows) return null;
    const query: Record<string, unknown> = {};
    for (const method of 'schema from select or order limit gt'.split(' '))
      query[method] = () => query;
    query.then = (resolve: (result: unknown) => void) =>
      resolve({ data: mockMimirRows, error: null });
    return query;
  },
}));
let mockIndexerTxns: unknown[] = [];
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getIndexerClient: () => ({
        lookupAccountTransactions: () => {
          const query: Record<string, unknown> = {};
          for (const method of ['txType', 'limit']) query[method] = () => query;
          query.do = async () => ({ transactions: mockIndexerTxns });
          return query;
        },
      }),
    }),
  },
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/services/transactions/pqFees', () => ({}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {},
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));

import { randomBytes } from 'crypto';
import nacl from 'tweetnacl';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { crypto as platformCrypto } from '@/platform';
import { deriveChatKey, type KeyRing, type RingKey } from '../chatKeys';
import { createMessageNoteV2, encryptMessageV2 } from '../crypto';
import messagingService, { type UnreadableMessage } from '../index';

const ME = makeAccount('fetch-results:me');
const FRIEND = makeAccount('fetch-results:friend');
const OTHER = makeAccount('fetch-results:other');
const keyOf = ({ sk }: typeof ME) =>
  deriveChatKey(sk.slice(0, 32), 'ed25519', ME.addr);
const [CURRENT, PREVIOUS, MISSING] = [ME, FRIEND, OTHER].map(keyOf);
const RING: KeyRing = {
  accountAddress: ME.addr,
  authAddress: ME.addr,
  scheme: 'ed25519',
  current: CURRENT,
  previous: [PREVIOUS],
  complete: true,
  registered: new Set(),
  revoked: false,
};

type Row = [from: typeof ME, to: typeof ME, note: string, txid?: string];
const note = async (key: RingKey, text: string, author = FRIEND) =>
  createMessageNoteV2(await encryptMessageV2(text, author.pk, key.publicKey));
/** Serve `rows` from one source. The first is the newest, in round 99. */
const serve = (source: string, rows: Row[]) => {
  const at = rows.map(([from, to, text, txid], i) => ({
    id: txid ?? `TX${i}`,
    sender: from.addr,
    receiver: to.addr,
    round: 99 - i,
    time: 500 - i,
    text,
  }));
  mockMimirRows =
    source === 'MIMIR'
      ? at.map(({ id, time, text, ...row }) => ({
          ...row,
          id: 1_000 - row.round,
          txid: id,
          timestamp: time,
          version: 2,
          note: text,
        }))
      : null;
  mockIndexerTxns = at.map(({ id, sender, receiver, round, time, text }) => ({
    id,
    sender,
    paymentTransaction: { receiver },
    confirmedRound: BigInt(round),
    roundTime: time,
    fee: 1_500n,
    note: new TextEncoder().encode(text),
  }));
};
const ids = (list: { id: string }[]) => list.map(({ id }) => id);
const failedIds = (failed: UnreadableMessage[]) =>
  ids(failed.map(({ message }) => message));

const logs = (['log', 'warn', 'error'] as const).map((level) =>
  jest.spyOn(console, level).mockImplementation(() => {})
);
beforeEach(() => {
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
});

describe.each(['MIMIR', 'the indexer'])('from %s', (source) => {
  beforeEach(async () => {
    serve(source, [
      [FRIEND, ME, await note(CURRENT, 'with the current key')],
      [FRIEND, ME, await note(PREVIOUS, 'with a previous key')],
      [FRIEND, ME, await note(MISSING, 'with no key here')],
      [ME, FRIEND, await note(MISSING, 'sent', ME)],
      [FRIEND, ME, await note(CURRENT, 'signed by someone else', OTHER)],
      [FRIEND, ME, 'not a message'],
    ]);
  });
  afterEach(() => {
    // A message that can't be read is reported, not logged.
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it('a chat reports what failed, what was sent, and what it covered', async () => {
    const { messages, failed, ...covered } =
      await messagingService.fetchMessages(ME.addr, FRIEND.addr, RING);
    expect(messages.map(({ content }) => content)).toEqual([
      'with a previous key',
      'with the current key',
    ]);
    expect(failed).toEqual([
      {
        message: {
          id: 'TX2',
          threadId: FRIEND.addr,
          direction: 'received',
          timestamp: 498_000,
          status: 'confirmed',
          confirmedRound: 97,
          // MIMIR gives no fee, and what it was can't be told from here.
          fee: source === 'MIMIR' ? undefined : 1_500,
        },
        payload: expect.objectContaining({ v: 2, epk: expect.any(String) }),
      },
    ]);
    // Counts every row, also those that hold no message.
    expect(covered).toEqual({
      fetched: 6,
      oldestRound: 94,
      confirmedIds: ['TX3'],
    });
  });

  it('a sync reports what failed and what was sent', async () => {
    const { conversations, failed, confirmedIds, stop, maxId } =
      await messagingService.fetchAllConversations(ME.addr, RING);
    expect([...conversations.keys()]).toEqual([FRIEND.addr]);
    expect(ids(conversations.get(FRIEND.addr)!)).toEqual(['TX1', 'TX0']);
    expect(failedIds(failed)).toEqual(['TX2']);
    expect(confirmedIds).toEqual(['TX3']);
    expect(stop).toBe('complete');
    expect(maxId).toBe(source === 'MIMIR' ? 906 : null);
    // Only a sync gives its rows the id that the cursor counts in.
    const sourceIds = [...conversations.values()].flat().map((m) => m.sourceId);
    expect(sourceIds).toEqual(
      source === 'MIMIR' ? [902, 901] : [undefined, undefined]
    );
    const chat = await messagingService.fetchMessages(
      ME.addr,
      FRIEND.addr,
      RING
    );
    expect(chat.messages.some((m) => 'sourceId' in m)).toBe(false);
  });

  it('a sync with no cursor says when the newest messages may not be all', async () => {
    // Six rows, of which two are shown.
    const stopAt = async (limit: number, afterId?: number) =>
      (
        await messagingService.fetchAllConversations(
          ME.addr,
          RING,
          limit,
          afterId
        )
      ).stop;
    expect(await stopAt(7)).toBe('complete');
    expect(await stopAt(6)).toBe(
      source === 'MIMIR' ? 'newest-window' : 'complete'
    );
    expect(await stopAt(7, 0)).toBe('complete');
  });

  it('a note to yourself is both read and confirmed', async () => {
    serve(source, [[ME, ME, await note(CURRENT, 'to me', ME)]]);
    const { conversations, confirmedIds } =
      await messagingService.fetchAllConversations(ME.addr, RING);
    expect(conversations.get(ME.addr)).toEqual([
      expect.objectContaining({ content: 'to me', direction: 'sent' }),
    ]);
    expect(confirmedIds).toEqual(['TX0']);
  });
});

const txid = '5NKU6RDMVUZNGRMMILGTX47ODXOWJYMQOZU2LM4H2N2I4A25XIHA';
const twice =
  'GVHEWVJWKJCE2VSVLJHEOUSNJVEUYR2ULA2DOT2ELBHVOSSZJVIU6WSVGJGE2NCIGJHDESJUIEZDKWCJJBAQ';
it.each([twice, txid])(
  'uses the chain ID for both the message and confirmation when MIMIR returns %s',
  async (id) => {
    serve('MIMIR', [[ME, ME, await note(CURRENT, 'to me', ME), id]]);
    const { messages, confirmedIds } = await messagingService.fetchMessages(
      ME.addr,
      ME.addr,
      RING
    );
    expect([ids(messages), confirmedIds]).toEqual([[txid], [txid]]);
  }
);

it('a chat from the indexer also counts the payments of others it looked through', async () => {
  serve('the indexer', [
    [FRIEND, ME, await note(CURRENT, 'hello')],
    [OTHER, ME, await note(CURRENT, 'from another chat', OTHER)],
  ]);
  const result = await messagingService.fetchMessages(
    ME.addr,
    FRIEND.addr,
    RING
  );
  expect(ids(result.messages)).toEqual(['TX0']);
  expect(result).toMatchObject({ fetched: 2, oldestRound: 98 });
});

describe('a sync over many messages', () => {
  const tries = jest.spyOn(nacl.secretbox, 'open');
  const publicKeys = jest.spyOn(nacl.scalarMult, 'base');
  const syncRows = (held?: Set<string>) =>
    messagingService.fetchAllConversations(ME.addr, RING, 100, 0, held);

  it.each(['MIMIR', 'the indexer'])(
    'from %s leaves out the ones already held, and still confirms sent ones',
    async (source) => {
      serve(source, [
        [FRIEND, ME, await note(CURRENT, 'held')],
        [FRIEND, ME, await note(MISSING, 'held, read with a key now gone')],
        [ME, FRIEND, await note(MISSING, 'sent', ME)],
        [FRIEND, ME, await note(CURRENT, 'new')],
      ]);
      tries.mockClear();
      const result = await syncRows(new Set(['TX0', 'TX1', 'TX2']));
      expect(ids([...result.conversations.values()].flat())).toEqual(['TX3']);
      expect(result).toMatchObject({ failed: [], confirmedIds: ['TX2'] });
      expect(tries).toHaveBeenCalledTimes(1);
    }
  );

  it('works out no public key again', async () => {
    serve('MIMIR', [[FRIEND, ME, await note(PREVIOUS, 'hello')]]);
    publicKeys.mockClear();
    const { conversations } = await syncRows();
    expect(conversations.size).toBe(1);
    expect(publicKeys).not.toHaveBeenCalled();
    // The ring's own copy is still there for the next message.
    expect(PREVIOUS.publicKey.some((byte) => byte !== 0)).toBe(true);
  });

  it('lets other work run in between', async () => {
    const text = await note(CURRENT, 'hello');
    serve(
      'MIMIR',
      Array.from({ length: 20 }, () => [FRIEND, ME, text])
    );
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => (now += 10));
    const seen: number[] = [];
    tries.mockClear();
    const timer = setInterval(() => seen.push(tries.mock.calls.length), 0);
    await syncRows();
    clearInterval(timer);
    clock.mockRestore();
    expect(tries).toHaveBeenCalledTimes(20);
    expect(seen.filter((count) => count > 0 && count < 20)).not.toEqual([]);
  });
});
