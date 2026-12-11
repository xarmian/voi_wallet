/**
 * A key lookup that no source could answer throws; null means a source
 * answered that there is no registration.
 */

const mockMimir = jest.fn();
let mockSupabaseEnabled = true;
jest.mock('@/services/supabase', () => ({
  getSupabaseClient: () => {
    if (!mockSupabaseEnabled) return null;
    const builder: Record<string, unknown> = {};
    for (const m of ['schema', 'from', 'select', 'eq', 'order', 'limit']) {
      builder[m] = () => builder;
    }
    builder.maybeSingle = () => mockMimir();
    return builder;
  },
}));

const mockIndexer = jest.fn();
const mockIndexerLimit = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getIndexerClient: () => ({
        lookupAccountTransactions: () => {
          const query: Record<string, unknown> = {
            txType: () => query,
            limit: (n: number) => {
              mockIndexerLimit(n);
              return query;
            },
            do: () => mockIndexer(),
          };
          return query;
        },
      }),
    }),
  },
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));

import { encodeBase64 } from 'tweetnacl-util';
import {
  clearAllKeyLookupCache,
  createKeyRegistrationNote,
  getMessagingPublicKey,
  isMessagingKeyRegistered,
  lookupMessagingKey,
  MessagingKeyUnavailableError,
} from '../keyRegistry';

const ADDRESS = 'A'.repeat(58);
const KEY = new Uint8Array(32).fill(7);
const MIMIR_ROW = {
  address: ADDRESS,
  messaging_public_key: encodeBase64(KEY),
  txid: 'TX',
  round: 5,
  timestamp: 1,
};
const payment = (id: string, note?: string) => ({
  id,
  sender: ADDRESS,
  paymentTransaction: { receiver: ADDRESS },
  confirmedRound: 9,
  roundTime: 1,
  note: note ? Buffer.from(note).toString('base64') : undefined,
});
const payments = (count: number) =>
  Array.from({ length: count }, (_, i) => payment(`P${i}`));

beforeEach(() => {
  clearAllKeyLookupCache();
  mockSupabaseEnabled = true;
  mockMimir.mockReset().mockRejectedValue(new Error('offline'));
  mockIndexer.mockReset().mockRejectedValue(new Error('offline'));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('no source could answer', () => {
  it.each([
    ['lookupMessagingKey', lookupMessagingKey],
    ['isMessagingKeyRegistered', isMessagingKeyRegistered],
    ['getMessagingPublicKey', getMessagingPublicKey],
  ])('%s throws, with a message for the user', async (_name, run) => {
    const error = await run(ADDRESS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MessagingKeyUnavailableError);
    expect((error as Error).message).toBe(
      "Couldn't check messaging status. Check your connection and try again."
    );
  });

  it('a Mimir query error counts as no answer', async () => {
    mockMimir.mockResolvedValue({ data: null, error: { message: 'refused' } });
    await expect(lookupMessagingKey(ADDRESS)).rejects.toBeInstanceOf(
      MessagingKeyUnavailableError
    );
  });

  it('the indexer alone failing throws', async () => {
    mockSupabaseEnabled = false;
    await expect(lookupMessagingKey(ADDRESS)).rejects.toBeInstanceOf(
      MessagingKeyUnavailableError
    );
  });

  it('logs no full address', async () => {
    mockIndexer.mockRejectedValue(new Error(`no answer for ${ADDRESS}`));
    await lookupMessagingKey(ADDRESS).catch(() => {});
    const logged = [
      ...jest.mocked(console.error).mock.calls,
      ...jest.mocked(console.warn).mock.calls,
    ].flat();
    expect(logged.length).toBeGreaterThan(0);
    for (const part of logged) {
      expect(typeof part).toBe('string');
      expect(part).not.toContain(ADDRESS);
    }
  });
});

describe('a source answered', () => {
  it('Mimir with no registration is null, with no indexer call', async () => {
    mockMimir.mockResolvedValue({ data: null, error: null });
    await expect(lookupMessagingKey(ADDRESS)).resolves.toBeNull();
    expect(mockIndexer).not.toHaveBeenCalled();
  });

  it.each([0, 49])(
    'Mimir failing and an indexer page of %i without one is null',
    async (count) => {
      mockIndexer.mockResolvedValue({ transactions: payments(count) });
      await expect(lookupMessagingKey(ADDRESS)).resolves.toBeNull();
      await expect(isMessagingKeyRegistered(ADDRESS)).resolves.toBe(false);
    }
  );
});

describe('a full indexer page', () => {
  it('without a registration throws: an older one may exist', async () => {
    mockIndexer.mockResolvedValue({ transactions: payments(50) });
    await expect(lookupMessagingKey(ADDRESS)).rejects.toBeInstanceOf(
      MessagingKeyUnavailableError
    );
    expect(mockIndexerLimit).toHaveBeenCalledWith(50);
  });

  it('with a registration returns it', async () => {
    mockIndexer.mockResolvedValue({
      transactions: [
        ...payments(49),
        payment('REG', createKeyRegistrationNote(KEY)),
      ],
    });
    await expect(lookupMessagingKey(ADDRESS)).resolves.toMatchObject({
      registrationTxId: 'REG',
    });
  });
});

describe('a failed lookup leaves the cache alone', () => {
  it.each([
    ['both sources fail', () => {}],
    [
      'the indexer page is full',
      () => mockIndexer.mockResolvedValue({ transactions: payments(50) }),
    ],
  ])('when %s', async (_name, fail) => {
    mockMimir.mockResolvedValueOnce({ data: MIMIR_ROW, error: null });
    const registration = await lookupMessagingKey(ADDRESS);
    expect(registration).toMatchObject({ registrationTxId: 'TX' });

    fail();
    await expect(lookupMessagingKey(ADDRESS, true)).rejects.toBeInstanceOf(
      MessagingKeyUnavailableError
    );
    await expect(lookupMessagingKey(ADDRESS)).resolves.toEqual(registration);
  });
});
