/**
 * Sending reads both accounts' chat keys from the network right before it
 * encrypts, whatever was looked up earlier. The indexer client and the record
 * rules are the real ones, over a fake server; the send itself is faked.
 */

interface RawTxn {
  id: string;
  sender: string;
  'auth-addr'?: string;
  'confirmed-round': number;
  'intra-round-offset': number;
  'tx-type': 'pay';
  'payment-transaction': { amount: number; receiver: string };
  note: string;
}
type Query = Record<string, string | undefined>;
type Page = { transactions: RawTxn[]; 'next-token'?: string };

const mockServe = jest.fn<Promise<Page>, [Query]>();
const mockRekeyInfo = jest.fn();
jest.mock('@/services/network', () => {
  const sdk = jest.requireActual<typeof import('algosdk')>('algosdk');
  const get = async (path: string, query: Query = {}) => {
    // The lookup on an account's own path names it there.
    const address = query.address ?? path.split('/')[3];
    const page = await mockServe({ ...query, address });
    const body = JSON.stringify({ 'current-round': 99, ...page });
    return { body: new TextEncoder().encode(body), status: 200, headers: {} };
  };
  const unused = async () => {
    throw new Error('Not a read');
  };
  const indexer = new sdk.Indexer({ get, post: unused, delete: unused });
  const service = {
    getIndexerClient: () => indexer,
    getAccountRekeyInfo: (...args: unknown[]) => mockRekeyInfo(...args),
  };
  return { NetworkService: { getInstance: () => service } };
});
const mockSendTransaction = jest.fn();
jest.mock('@/services/transactions', () => ({
  TransactionService: {
    sendTransaction: (...args: unknown[]) => mockSendTransaction(...args),
  },
}));
jest.mock('@/services/transactions/pqFees', () => ({}));
const mockGetPrivateKey = jest.fn();
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
  },
}));
const mockGetCurrentWallet = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getCurrentWallet: () => mockGetCurrentWallet() },
}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

import { randomBytes } from 'crypto';
import nacl from 'tweetnacl';
import { encodeBase64 } from 'tweetnacl-util';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { crypto as platformCrypto } from '@/platform';
import { AccountType } from '@/types/wallet';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';
import { decryptMessageV2, parseMessageNoteAny } from '../crypto';
import messagingService from '../index';
import {
  clearAllKeyLookupCache,
  createKeyRegistrationNote,
  isMessagingKeyRegistered,
  MessagingKeyUnavailableError,
} from '../keyRegistry';
import { ChatKeyOutOfDateError } from '../types';

const { addr: ME, sk } = makeAccount('fresh-check:me');
const FRIEND = makeAccount('fresh-check:friend').addr;
const NEW_AUTH = makeAccount('fresh-check:new-auth').addr;
const keyOf = (seed: number) =>
  nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(seed));
const [KEY_A, KEY_B] = [keyOf(1), keyOf(2)];
type Key = typeof KEY_A;

let ledger: RawTxn[];
let authOf: Record<string, string>;

const base64 = (text: string) => Buffer.from(text).toString('base64');
function post(address: string, note: string, auth = address) {
  const round = ledger.length + 1;
  ledger.unshift({
    id: `TX${round}`,
    sender: address,
    'auth-addr': auth === address ? undefined : auth,
    'confirmed-round': round,
    'intra-round-offset': 0,
    'tx-type': 'pay',
    'payment-transaction': { amount: 0, receiver: address },
    note: base64(note),
  });
}
const postV1 = (address: string, key: Key) =>
  post(address, createKeyRegistrationNote(key.publicKey));
function register(address: string, key: Key, auth = address) {
  postV1(address, key);
  const pk = encodeBase64(key.publicKey);
  const content = JSON.stringify({ m: 'ed25519', pk, auth });
  post(address, `voi-msg-key:v3:${base64(content)}`, auth);
}

/** Newest first, a page at a time. */
async function serveLedger(query: Query): Promise<Page> {
  const matches = ledger.filter(({ sender }) => sender === query.address);
  const from = Number(query.next ?? 0);
  const to = from + Number(query.limit);
  return {
    transactions: matches.slice(from, to),
    'next-token': from < matches.length ? String(to) : undefined,
  };
}
/** As `serveLedger`, but the search for `address` fails from page `page`. */
const failFor = (address: string, page: number) =>
  mockServe.mockImplementation(async (query) => {
    if (query.address === address && Number(query.next ?? 0) >= page * 200)
      throw new Error('offline');
    return serveLedger(query);
  });

const send = () =>
  messagingService
    .sendMessage({
      senderAddress: ME,
      recipientAddress: FRIEND,
      content: 'hello',
      maxFee: 1000n,
    })
    .catch((e: unknown) => e);
/** What `key` reads in the message that was sent, or null. */
function sentMessageFor(key: Key): string | null {
  expect(mockSendTransaction).toHaveBeenCalledTimes(1);
  const [{ note }] = mockSendTransaction.mock.calls[0];
  const parsed = parseMessageNoteAny(base64(note));
  if (parsed?.version !== 2) throw new Error('Not a chat message');
  try {
    return decryptMessageV2(parsed.payload, key.secretKey, key.publicKey);
  } catch {
    return null;
  }
}
function expectNothingSent(error: unknown) {
  expect(mockSendTransaction).not.toHaveBeenCalled();
  expect(mockGetPrivateKey).not.toHaveBeenCalled();
  expect(toUnsettledTransactionAlert(error)).toBeUndefined();
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
  clearAllKeyLookupCache();
  ledger = [];
  authOf = {};
  mockServe.mockReset().mockImplementation(serveLedger);
  // Without `fresh`, the answer is the one cached before any rekey.
  mockRekeyInfo.mockImplementation(
    async (address: string, _skipTimestamp: boolean, fresh: boolean) =>
      fresh && authOf[address]
        ? { isRekeyed: true, authAddress: authOf[address] }
        : { isRekeyed: false }
  );
  mockSendTransaction.mockResolvedValue({ txId: 'TX', confirmed: true });
  mockGetPrivateKey.mockImplementation(async () => sk.slice());
  mockGetCurrentWallet.mockResolvedValue({
    accounts: [{ id: 'me', address: ME, type: AccountType.STANDARD }],
  });
});
afterEach(() => jest.restoreAllMocks());

describe.each([
  ['sender', ME, FRIEND],
  ['recipient', FRIEND, ME],
] as const)('the %s', (party, address, other) => {
  beforeEach(() => register(other, KEY_B));

  const expectOutOfDate = async () => {
    const error = await send();
    expectNothingSent(error);
    expect(error).toBeInstanceOf(ChatKeyOutOfDateError);
    expect((error as ChatKeyOutOfDateError).party).toBe(party);
  };
  const expectUnavailable = async () => {
    const error = await send();
    expectNothingSent(error);
    expect(error).toBeInstanceOf(MessagingKeyUnavailableError);
  };

  it('rekeyed after its key was looked up: nothing is sent', async () => {
    register(address, KEY_A);
    await expect(isMessagingKeyRegistered(address)).resolves.toBe(true);
    authOf[address] = NEW_AUTH;
    await expectOutOfDate();
  });

  it('rekeyed and registered again: the message is sent', async () => {
    register(address, KEY_B);
    authOf[address] = NEW_AUTH;
    register(address, KEY_A, NEW_AUTH);
    await send();
    expect(sentMessageFor(party === 'sender' ? KEY_B : KEY_A)).toBe('hello');
  });

  it('has a newer v1 key that no v3 record names: nothing is sent', async () => {
    register(address, KEY_A);
    postV1(address, KEY_B);
    await expectOutOfDate();
  });

  it('has only a v1 key: its auth address is not needed', async () => {
    postV1(address, KEY_A);
    mockRekeyInfo.mockImplementation(async (of: string) => {
      if (of === address) throw new Error('offline');
      return { isRekeyed: false };
    });
    await send();
    expect(sentMessageFor(party === 'sender' ? KEY_B : KEY_A)).toBe('hello');
  });

  it('has no key: nothing is sent', async () => {
    const error = await send();
    expectNothingSent(error);
    expect((error as Error).message).toMatch(
      party === 'sender' ? /^You must register/ : /^Recipient has not/
    );
  });

  it('has records that could not be read: nothing is sent', async () => {
    register(address, KEY_A);
    await isMessagingKeyRegistered(address);
    failFor(address, 0);
    await expectUnavailable();
  });

  it('has an auth address that could not be read: nothing is sent', async () => {
    register(address, KEY_A);
    mockRekeyInfo.mockImplementation(async (of: string) => ({
      isRekeyed: false,
      unavailable: of === address,
    }));
    await expectUnavailable();
  });

  describe('has its only v3 record on the second page', () => {
    beforeEach(() => {
      register(address, KEY_A);
      for (let i = 0; i < 250; i++) postV1(address, KEY_A);
    });

    it('which is found: its auth address is checked', async () => {
      authOf[address] = NEW_AUTH;
      await expectOutOfDate();
    });

    it('which fails to load: nothing is sent', async () => {
      failFor(address, 1);
      await expectUnavailable();
    });
  });
});

it('encrypts to a key registered after the last lookup', async () => {
  register(ME, KEY_B);
  register(FRIEND, KEY_A);
  await expect(isMessagingKeyRegistered(FRIEND)).resolves.toBe(true);
  register(FRIEND, KEY_B);

  await send();
  expect(sentMessageFor(KEY_B)).toBe('hello');
  expect(sentMessageFor(KEY_A)).toBeNull();
});

it('reads no stored key itself', async () => {
  register(ME, KEY_B);
  register(FRIEND, KEY_A);
  await send();
  expect(sentMessageFor(KEY_A)).toBe('hello');
  expect(mockGetPrivateKey).not.toHaveBeenCalled();
});
