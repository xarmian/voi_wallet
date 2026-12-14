/**
 * Reading an account's chat key records and deciding which key is safe to
 * encrypt to. The indexer client is the real one, over a fake server, so field
 * names and value types are the client's own.
 */

interface RawTxn {
  id: string;
  sender: string;
  'auth-addr'?: string;
  'confirmed-round'?: number;
  'intra-round-offset'?: number;
  'tx-type': string;
  'payment-transaction'?: { amount: number; receiver: string };
  note: string;
}
type Query = Record<string, string | undefined>;
type Page = {
  transactions: RawTxn[];
  'next-token'?: string;
  'current-round'?: number;
};

const mockServe = jest.fn<Promise<Page>, [Query]>();
const mockRekeyInfo = jest.fn();
const mockGetInstance = jest.fn();
jest.mock('@/services/network', () => {
  const sdk = jest.requireActual<typeof import('algosdk')>('algosdk');
  const get = async (path: string, query: Query = {}) => {
    if (path !== '/v2/transactions') throw new Error(`Unexpected ${path}`);
    const page = await mockServe(query);
    const body = new TextEncoder().encode(
      JSON.stringify({ 'current-round': 99, ...page })
    );
    return { body, status: 200, headers: {} };
  };
  const unused = async () => {
    throw new Error('Not a read');
  };
  const indexer = new sdk.Indexer({ get, post: unused, delete: unused });
  return {
    NetworkService: {
      getInstance: (id: string) => {
        mockGetInstance(id);
        return {
          getIndexerClient: () => indexer,
          getAccountRekeyInfo: mockRekeyInfo,
        };
      },
    },
  };
});
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));

import { makeAccount } from '@/__tests__/fixtures/algorand';
import { encodeBase64 } from 'tweetnacl-util';
import {
  readAuthAddress,
  readChatKeyRecords,
  readChatKeyRecordsAt,
  readChatKeyState,
} from '../chatKeyRecords';
import {
  createKeyRegistrationNote,
  MessagingKeyUnavailableError,
} from '../keyRegistry';
import { messagingNetworkId } from '../messagingNetwork';
import { MESSAGING_REQUEST_TIMEOUT_MS } from '../requestDeadline';
import { signedPayment } from './signedPayment';

const bytes = (value: number, length = 32) =>
  new Uint8Array(length).fill(value);
const account = makeAccount('records:account');
const newAuth = makeAccount('records:auth');
const ACCOUNT = account.addr;
const NEW_AUTH = newAuth.addr;
const OTHER = makeAccount('records:other').addr;
const [KEY_A, KEY_B, KEY_C] = [bytes(10), bytes(11), bytes(12)];
const pkOf = (key: Uint8Array) => encodeBase64(key);
const base64 = (text: string) => Buffer.from(text).toString('base64');

let ledger: RawTxn[];
let nextRound: number;

/** Add a self-payment to the ledger, one round after the one before. */
function post(note: string, changes: Partial<RawTxn> = {}): RawTxn {
  const signer = changes['auth-addr'] === NEW_AUTH ? newAuth : account;
  const txn: RawTxn = {
    ...signedPayment(ACCOUNT, signer, note, nextRound++),
    ...changes,
  };
  ledger.unshift(txn);
  return txn;
}
const v3Note = (content: unknown) =>
  `voi-msg-key:v3:${base64(JSON.stringify(content))}`;
const v3Fields = (key: Uint8Array, auth = ACCOUNT) => ({
  m: 'ed25519',
  pk: pkOf(key),
  auth,
});
const postV1 = (key: Uint8Array, changes?: Partial<RawTxn>) =>
  post(createKeyRegistrationNote(key), changes);
const postV3 = (key: Uint8Array, changes?: Partial<RawTxn>) =>
  post(v3Note(v3Fields(key, changes?.['auth-addr'])), changes);
/** A registration as the app makes it: both versions, one signer. */
function register(key: Uint8Array, auth?: string): void {
  const signer = auth ? { 'auth-addr': auth } : {};
  postV1(key, signer);
  postV3(key, signer);
}

/** An indexer that applies the search it was given, newest first. */
async function serveLedger(query: Query): Promise<Page> {
  const prefix = Buffer.from(query['note-prefix'] ?? '', 'base64').toString();
  const matches = ledger.filter((txn) => {
    const sent = txn.sender === query.address;
    const received = txn['payment-transaction']?.receiver === query.address;
    const party = query['address-role'] === 'sender' ? sent : sent || received;
    return (
      party && Buffer.from(txn.note, 'base64').toString().startsWith(prefix)
    );
  });
  const from = Number(query.next ?? 0);
  const to = from + Number(query.limit ?? 1000);
  return {
    transactions: matches.slice(from, to),
    // The real indexer gives a token with every page that has rows.
    'next-token': from < matches.length ? String(to) : undefined,
  };
}

const state = () => readChatKeyState(ACCOUNT, { fresh: true });

beforeEach(() => {
  ledger = [];
  nextRound = 1;
  mockServe.mockReset().mockImplementation(serveLedger);
  mockRekeyInfo.mockReset().mockResolvedValue({ isRekeyed: false });
});

describe('readChatKeyRecords', () => {
  it('searches the messaging network for what the account sent', async () => {
    await expect(readChatKeyRecords(ACCOUNT)).resolves.toEqual({
      v1: [],
      v3: [],
    });
    expect(mockGetInstance).toHaveBeenCalledWith(messagingNetworkId());
    expect(mockServe).toHaveBeenCalledTimes(1);
    expect(mockServe.mock.calls[0][0]).toMatchObject({
      address: ACCOUNT,
      'address-role': 'sender',
      'note-prefix': base64('voi-msg-key:'),
    });
  });

  it('returns both versions, with rounds as numbers', async () => {
    const prev = {
      n: encodeBase64(bytes(1, 24)),
      c: encodeBase64(bytes(2, 48)),
    };
    const signer = { 'auth-addr': NEW_AUTH };
    const first = postV1(KEY_A, signer);
    const fields = { m: 'falcon1024', pk: pkOf(KEY_A), auth: NEW_AUTH, prev };
    const second = post(v3Note({ ...fields, later: 'ignored' }), {
      ...signer,
      'intra-round-offset': 7,
    });
    await expect(readChatKeyRecords(ACCOUNT)).resolves.toEqual({
      v1: [{ pk: pkOf(KEY_A), round: 1, intra: 0, txId: first.id }],
      v3: [{ ...fields, round: 2, intra: 7, txId: second.id }],
    });
  });

  it('orders by round, then position in the block, newest first', async () => {
    const at = (id: string, round: number, intra: number) => ({
      id,
      'confirmed-round': round,
      'intra-round-offset': intra,
    });
    for (const place of [
      at('C', 20, 3),
      at('A', 100, 1),
      at('D', 9, 9),
      at('B', 20, 10),
    ]) {
      postV1(KEY_A, place);
      postV3(KEY_A, place);
    }
    const { v1, v3 } = await readChatKeyRecords(ACCOUNT);
    expect(v1.map(({ txId }) => txId)).toEqual(['A', 'B', 'C', 'D']);
    expect(v3.map(({ txId }) => txId)).toEqual(['A', 'B', 'C', 'D']);
  });

  const good = v3Fields(KEY_A);
  it.each<[string, string, Partial<RawTxn>?]>([
    [
      'the signer is not the named auth address',
      v3Note(good),
      { 'auth-addr': NEW_AUTH },
    ],
    [
      'it names an auth address that did not sign',
      v3Note(v3Fields(KEY_A, NEW_AUTH)),
    ],
    [
      'it pays someone else',
      v3Note(good),
      { 'payment-transaction': { amount: 0, receiver: OTHER } },
    ],
    [
      'it is not a payment',
      v3Note(good),
      { 'tx-type': 'appl', 'payment-transaction': undefined },
    ],
    ['the scheme is missing', v3Note({ ...good, m: undefined })],
    ['the public key is short', v3Note({ ...good, pk: 'AAAA' })],
    ['the public key is not text', v3Note({ ...good, pk: 7 })],
    ['the content is null', v3Note(null)],
    ['the content is not JSON', `voi-msg-key:v3:${base64('{')}`],
    ['the content is not base64', 'voi-msg-key:v3:%%%'],
    ['the version is unknown', v3Note(good).replace('v3', 'v4')],
  ])('ignores a v3 record when %s', async (_name, note, changes = {}) => {
    post(note, changes);
    await expect(readChatKeyRecords(ACCOUNT)).resolves.toEqual({
      v1: [],
      v3: [],
    });
  });

  it('ignores a v1 record that is malformed or not a self-payment', async () => {
    post('voi-msg-key:v1:AAAA');
    post('voi-msg-key:v1:%%%');
    postV1(KEY_A, { 'payment-transaction': { amount: 0, receiver: OTHER } });
    expect((await readChatKeyRecords(ACCOUNT)).v1).toEqual([]);
  });

  it('is unaffected by many matching notes sent by others', async () => {
    register(KEY_A);
    const junk = postV1(KEY_B, { sender: OTHER });
    for (let i = 1; i < 20_000; i++)
      ledger.unshift({
        ...junk,
        id: `junk-${i}`,
        'confirmed-round': nextRound++,
      });
    await expect(state()).resolves.toMatchObject({
      kind: 'current',
      publicKey: KEY_A,
    });
  });

  it('ignores a transaction sent by someone else', async () => {
    postV1(KEY_B, { sender: OTHER });
    postV3(KEY_B, { sender: OTHER });
    mockServe.mockResolvedValueOnce({ transactions: ledger });
    await expect(readChatKeyRecords(ACCOUNT)).resolves.toEqual({
      v1: [],
      v3: [],
    });
  });
});

describe('a search of more than one page', () => {
  // Newer notes that match the search, enough to fill the first page.
  const junk = Array.from({ length: 250 }, (_, i) =>
    signedPayment(ACCOUNT, account, 'voi-msg-key:v3:junk', 252 - i)
  );
  beforeEach(() => {
    register(KEY_A);
    ledger.unshift(...junk);
  });

  it('finds the only valid records on the second page', async () => {
    const { v1, v3 } = await readChatKeyRecords(ACCOUNT);
    expect(v1).toHaveLength(1);
    expect(v3).toHaveLength(1);
    await expect(state()).resolves.toMatchObject({ kind: 'current' });
  });

  it.each([
    ['rises', [90, 95], 90n],
    ['falls', [95, 90], 90n],
  ])(
    'is complete to the lowest round when the round %s between pages',
    async (_name, rounds, lowest) => {
      mockServe.mockImplementation(async (query) => ({
        ...(await serveLedger(query)),
        'current-round': rounds[query.next ? 1 : 0],
      }));
      const { records, round } = await readChatKeyRecordsAt(ACCOUNT);
      expect(round).toBe(lowest);
      expect(records).toEqual(await readChatKeyRecords(ACCOUNT));
    }
  );

  it('throws when the second page fails to load', async () => {
    for (const read of [readChatKeyRecords, state]) {
      mockServe
        .mockImplementationOnce(serveLedger)
        .mockRejectedValueOnce(new Error('offline'));
      await expect(read(ACCOUNT)).rejects.toBeInstanceOf(
        MessagingKeyUnavailableError
      );
    }
  });

  it('throws when the second page never answers', async () => {
    jest.useFakeTimers();
    try {
      mockServe
        .mockImplementationOnce(serveLedger)
        .mockReturnValueOnce(new Promise(() => {}));
      const read = expect(readChatKeyRecords(ACCOUNT)).rejects.toBeInstanceOf(
        MessagingKeyUnavailableError
      );
      await jest.advanceTimersByTimeAsync(MESSAGING_REQUEST_TIMEOUT_MS);
      await read;
      expect(mockServe).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('throws when the pages go round in a loop', async () => {
    const tokens = ['1', '2'];
    mockServe.mockImplementation(async () => {
      tokens.push(tokens.shift()!);
      return { transactions: [], 'next-token': tokens[0] };
    });
    await expect(readChatKeyRecords(ACCOUNT)).rejects.toBeInstanceOf(
      MessagingKeyUnavailableError
    );
    expect(mockServe).toHaveBeenCalledTimes(3);
  });

  it('throws when the pages never end', async () => {
    let page = 0;
    mockServe.mockImplementation(async () => ({
      transactions: [],
      'next-token': String(++page),
    }));
    await expect(readChatKeyRecords(ACCOUNT)).rejects.toBeInstanceOf(
      MessagingKeyUnavailableError
    );
    expect(page).toBeLessThanOrEqual(100);
  });
});

it.each(['confirmed-round', 'intra-round-offset'] as const)(
  'throws when a record has no %s, so it cannot be ordered',
  async (field) => {
    postV1(KEY_A, { [field]: undefined });
    await expect(readChatKeyRecords(ACCOUNT)).rejects.toBeInstanceOf(
      MessagingKeyUnavailableError
    );
  }
);

describe('readAuthAddress', () => {
  it('is the account itself when it is not rekeyed', async () => {
    await expect(readAuthAddress(ACCOUNT)).resolves.toBe(ACCOUNT);
    expect(mockGetInstance).toHaveBeenLastCalledWith(messagingNetworkId());
    expect(mockRekeyInfo).toHaveBeenLastCalledWith(ACCOUNT, true, false);
  });

  it('is the address the account is rekeyed to, read fresh on request', async () => {
    mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: NEW_AUTH });
    await expect(readAuthAddress(ACCOUNT, { fresh: true })).resolves.toBe(
      NEW_AUTH
    );
    expect(mockRekeyInfo).toHaveBeenLastCalledWith(ACCOUNT, true, true);
  });

  it('throws when the rekey state could not be read', async () => {
    const failures = [
      () => mockRekeyInfo.mockRejectedValueOnce(new Error('offline')),
      () =>
        mockRekeyInfo.mockResolvedValueOnce({
          isRekeyed: false,
          unavailable: true,
        }),
      () => mockRekeyInfo.mockResolvedValueOnce({ isRekeyed: true }),
    ];
    for (const fail of failures) {
      fail();
      await expect(readAuthAddress(ACCOUNT)).rejects.toBeInstanceOf(
        MessagingKeyUnavailableError
      );
    }
  });
});

describe('readChatKeyState', () => {
  const rekey = () =>
    mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: NEW_AUTH });

  it('is none without any record', async () => {
    await expect(state()).resolves.toEqual({ kind: 'none' });
  });

  it.each<[string, object]>([
    ['a scheme this version does not know', { m: 'later' }],
    ['a previous secret that is not an object', { prev: 'x' }],
    [
      'a previous secret that is cut short',
      { prev: { n: encodeBase64(bytes(1, 24)), c: 'AAAA' } },
    ],
  ])('still checks the auth address with %s', async (_name, changes) => {
    postV1(KEY_A);
    post(v3Note({ ...v3Fields(KEY_A), ...changes }));
    const { v3 } = await readChatKeyRecords(ACCOUNT);
    expect(v3).toHaveLength(1);
    expect(v3[0].prev).toBeUndefined();
    await expect(state()).resolves.toMatchObject({ kind: 'current' });
    rekey();
    await expect(state()).resolves.toEqual({ kind: 'out-of-date' });
  });

  it('is v1-only without a valid v3 record, also after a rekey', async () => {
    postV1(KEY_A);
    postV1(KEY_B);
    rekey();
    await expect(state()).resolves.toEqual({
      kind: 'v1-only',
      publicKey: KEY_B,
    });
  });

  it('does not read the auth address for a v1-only account', async () => {
    postV1(KEY_A);
    mockRekeyInfo.mockRejectedValue(new Error('offline'));
    await expect(state()).resolves.toMatchObject({ kind: 'v1-only' });
    expect(mockRekeyInfo).not.toHaveBeenCalled();
  });

  it('is current when the newest key came from the current auth key', async () => {
    register(KEY_A);
    await expect(state()).resolves.toEqual({
      kind: 'current',
      publicKey: KEY_A,
      authAddress: ACCOUNT,
      signerKind: 'ed25519',
    });
    register(KEY_B, NEW_AUTH);
    rekey();
    await expect(state()).resolves.toEqual({
      kind: 'current',
      publicKey: KEY_B,
      authAddress: NEW_AUTH,
      signerKind: 'ed25519',
    });
  });

  it('is out of date after a rekey, until the account registers', async () => {
    register(KEY_A);
    rekey();
    await expect(state()).resolves.toEqual({ kind: 'out-of-date' });
  });

  it('keeps the key of the current auth key over a newer one from another', async () => {
    register(KEY_A);
    register(KEY_B, NEW_AUTH);
    await expect(state()).resolves.toMatchObject({
      kind: 'current',
      publicKey: KEY_A,
    });
    register(KEY_A);
    await expect(state()).resolves.toMatchObject({
      kind: 'current',
      publicKey: KEY_A,
    });
  });

  it('is current when only an older v1 record has another key', async () => {
    postV1(KEY_B);
    register(KEY_A);
    await expect(state()).resolves.toMatchObject({
      kind: 'current',
      publicKey: KEY_A,
    });
  });

  it('is out of date when the newest v1 key has no v3 record', async () => {
    register(KEY_A);
    postV1(KEY_B);
    await expect(state()).resolves.toEqual({ kind: 'out-of-date' });
  });

  it('is current with a v3 record and no v1 key at all', async () => {
    postV3(KEY_A);
    await expect(state()).resolves.toMatchObject({
      kind: 'current',
      publicKey: KEY_A,
    });
  });

  it.each<[string, () => void]>([
    ['a forged auth address', () => post(v3Note(v3Fields(KEY_C, NEW_AUTH)))],
    [
      'a different public key',
      () => post(v3Note({ ...v3Fields(KEY_C), pk: 'AAAA' })),
    ],
    ['a malformed note', () => post('voi-msg-key:v3:junk')],
  ])(
    'with %s in the newest v3 record, falls back only if no v3 record was ever valid',
    async (_name, postInvalid) => {
      postV1(KEY_C);
      postInvalid();
      await expect(state()).resolves.toEqual({
        kind: 'v1-only',
        publicKey: KEY_C,
      });

      ledger = [];
      register(KEY_A);
      postV1(KEY_C);
      postInvalid();
      await expect(state()).resolves.toEqual({ kind: 'out-of-date' });
    }
  );

  it('throws when a v3 record exists and the auth address cannot be read', async () => {
    register(KEY_A);
    mockRekeyInfo.mockResolvedValue({ isRekeyed: false, unavailable: true });
    await expect(state()).rejects.toBeInstanceOf(MessagingKeyUnavailableError);
  });

  it('reads the auth address fresh only when asked to', async () => {
    register(KEY_A);
    for (const fresh of [true, false]) {
      await readChatKeyState(ACCOUNT, { fresh });
      expect(mockRekeyInfo).toHaveBeenLastCalledWith(ACCOUNT, true, fresh);
    }
  });
});
